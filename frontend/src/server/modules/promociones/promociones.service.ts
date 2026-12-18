import { randomBytes } from 'node:crypto';
import { prisma } from '@/server/lib/prisma';
import { createLogger } from '@/server/lib/logger';
import { PORCENTAJE_MAXIMO, estaVigente, type Promocion } from '@/lib/promociones';
import { hoyEnLaClinica } from '../asistente/lenguaje';

const log = createLogger('promociones');

/**
 * Dónde viven las promociones: en la tabla de ajustes, una fila por promoción
 * (`promo:<id>`). Como los cierres de agenda, para no migrar la base: son
 * pocas, se leen todas de una y caducan solas.
 */
const PREFIJO = 'promo:';

/** Lo más largo que puede durar una: un año. Una promoción eterna es un precio nuevo. */
const DIAS_MAXIMOS = 366;

function dias(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000);
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/**
 * ¿Es una fecha que existe? `Date.parse` acepta «2026-11-31» (la corre al 1 de
 * diciembre), y así llegó a decirse «hasta el 31 de noviembre». Se rearma y se
 * compara con lo escrito.
 */
export function esFechaReal(dia: string): boolean {
  if (!FECHA.test(dia)) return false;
  const [a, m, d] = dia.split('-').map(Number);
  const real = new Date(Date.UTC(a, m - 1, d));
  return real.getUTCFullYear() === a && real.getUTCMonth() === m - 1 && real.getUTCDate() === d;
}

/** Una fila rota o a medias no entra: con un `null` en la lista se caía el formulario de la factura. */
function esPromocion(v: unknown): v is Promocion {
  const p = v as Promocion | null;
  return (
    !!p &&
    typeof p === 'object' &&
    typeof p.id === 'string' &&
    typeof p.porcentaje === 'number' &&
    typeof p.desde === 'string' &&
    typeof p.hasta === 'string'
  );
}

export class PromocionInvalida extends Error {}

export async function todasLasPromociones(): Promise<Promocion[]> {
  const filas = await prisma.setting.findMany({ where: { key: { startsWith: PREFIJO } } });
  const lista: Promocion[] = [];
  for (const f of filas) {
    try {
      const v: unknown = JSON.parse(f.value);
      if (esPromocion(v)) lista.push(v);
    } catch {
      // Una fila rota no tumba las demás.
    }
  }
  return (await conNombresAlDia(lista)).sort((a, b) => a.desde.localeCompare(b.desde) || a.creado - b.creado);
}

/**
 * El nombre del tratamiento tal como está HOY en el catálogo (se guarda el id):
 * si lo renombran, la factura lo sigue reconociendo. Y si lo borraron, la
 * promoción ya no aplica a nada y no se muestra.
 */
async function conNombresAlDia(lista: Promocion[]): Promise<Array<Promocion & { publicado?: boolean }>> {
  const ids = [...new Set(lista.map((p) => p.servicioId).filter((id): id is string => Boolean(id)))];
  if (!ids.length) return lista;
  const servicios = await prisma.service.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, active: true, published: true },
  });
  const porId = new Map(servicios.map((s) => [s.id, s]));
  return lista
    .filter((p) => !p.servicioId || porId.get(p.servicioId)?.active)
    .map((p) => {
      const s = p.servicioId ? porId.get(p.servicioId) : undefined;
      return s ? { ...p, servicio: s.name, publicado: s.published } : p;
    });
}

/**
 * Las que valen HOY (o el día que se diga), para contárselas a los pacientes:
 * sin las de tratamientos que no están publicados en la web. Nunca lanza: sin
 * promociones, el bot sigue igual.
 */
export async function promocionesVigentes(dia = hoyEnLaClinica()): Promise<Promocion[]> {
  try {
    return (await todasLasPromociones()).filter(
      (p) => estaVigente(p, dia) && (p as { publicado?: boolean }).publicado !== false,
    );
  } catch (fallo) {
    log.warn('no se pudieron leer las promociones', { detalle: String(fallo).slice(0, 150) });
    return [];
  }
}

/** Las vigentes y las que todavía no empiezan. */
export async function promocionesDeAquiEnAdelante(hoy = hoyEnLaClinica()): Promise<Promocion[]> {
  return (await todasLasPromociones()).filter((p) => p.hasta >= hoy);
}

export function validarPromocion(datos: {
  porcentaje: number;
  desde: string;
  hasta: string;
  hoy?: string;
}): string | null {
  const hoy = datos.hoy ?? hoyEnLaClinica();
  if (!Number.isInteger(datos.porcentaje) || datos.porcentaje < 1 || datos.porcentaje > PORCENTAJE_MAXIMO) {
    return `El porcentaje tiene que ser un número entero entre 1 y ${PORCENTAJE_MAXIMO}.`;
  }
  if (!esFechaReal(datos.desde) || !esFechaReal(datos.hasta)) {
    return 'Esa fecha no existe o no se entendió.';
  }
  if (datos.hasta < hoy) return 'La fecha de fin ya pasó.';
  if (datos.hasta < datos.desde) return 'La fecha de fin es antes que la de inicio.';
  if (dias(datos.desde, datos.hasta) > DIAS_MAXIMOS) return 'Una promoción puede durar como mucho un año.';
  return null;
}

export async function crearPromocion(datos: {
  servicioId: string | null;
  servicio: string | null;
  porcentaje: number;
  desde: string;
  hasta: string;
  creadoPor: string | null;
}): Promise<Promocion> {
  const problema = validarPromocion(datos);
  if (problema) throw new PromocionInvalida(problema);

  const promo: Promocion = {
    id: randomBytes(5).toString('hex'),
    servicioId: datos.servicioId,
    servicio: datos.servicio,
    porcentaje: datos.porcentaje,
    desde: datos.desde,
    hasta: datos.hasta,
    creado: Date.now(),
    creadoPor: datos.creadoPor,
  };
  await prisma.setting.create({ data: { key: `${PREFIJO}${promo.id}`, value: JSON.stringify(promo) } });

  /* De paso se borran las que terminaron hace más de 90 días. */
  const viejas = (await todasLasPromociones()).filter((p) => dias(p.hasta, hoyEnLaClinica()) > 90);
  if (viejas.length) {
    await prisma.setting
      .deleteMany({ where: { key: { in: viejas.map((p) => `${PREFIJO}${p.id}`) } } })
      .catch(() => {});
  }
  log.info('promoción creada', { servicio: promo.servicio ?? 'todos', porcentaje: promo.porcentaje });
  return promo;
}

/** Termina una promoción (la borra). Devuelve si existía. */
export async function terminarPromocion(id: string): Promise<boolean> {
  const { count } = await prisma.setting.deleteMany({ where: { key: `${PREFIJO}${id}` } });
  return count > 0;
}
