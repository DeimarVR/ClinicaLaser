import { prisma } from '@/server/lib/prisma';
import { createLogger } from '@/server/lib/logger';

const log = createLogger('whatsapp-acuses');

/**
 * Los ACUSES de Meta: si un mensaje nuestro se entregó, se leyó o falló.
 *
 * Antes se descartaban, y eso costó caro: el 10/10 un paciente dijo que no le
 * había llegado nada mientras el panel decía que sí. El panel solo sabía que
 * Meta había ACEPTADO el envío; que después no lo entregara —faltaba el método
 * de pago de la cuenta— llegaba en un acuse que se tiraba. Durante días ningún
 * recordatorio llegó y nada lo mostraba.
 *
 * Se guardan en la tabla de ajustes (sin migrar la base), uno por mensaje:
 * `wa:acuse:<wamid>` → el estado más avanzado y, si falló, por qué.
 */

const PREFIJO = 'wa:acuse:';
/** Cuánto se guardan. Para mirar un caso de hace un mes sobra. */
const VIDA_MS = 45 * 86_400_000;

export type EstadoDeEntrega = 'sent' | 'delivered' | 'read' | 'failed';

export interface ErrorDeMeta {
  codigo: number | null;
  titulo: string | null;
  detalle: string | null;
}

export interface Acuse {
  wamid: string;
  estado: EstadoDeEntrega;
  en: number;
  errores: ErrorDeMeta[];
}

/** Un acuse que llega tarde no puede deshacer uno más avanzado. */
const ORDEN: Record<EstadoDeEntrega, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

/** Lee los `statuses` de una carga de Meta. No lanza con campos raros. */
export function acusesDe(statuses: Array<Record<string, unknown>> | undefined): Acuse[] {
  const lista: Acuse[] = [];
  for (const s of statuses ?? []) {
    const wamid = typeof s.id === 'string' ? s.id : '';
    const estado = typeof s.status === 'string' ? s.status : '';
    if (!wamid || !(estado in ORDEN)) continue;
    const ts = Number(s.timestamp);
    const errores = Array.isArray(s.errors)
      ? (s.errors as Array<Record<string, unknown>>).map((e) => ({
          codigo: typeof e.code === 'number' ? e.code : Number(e.code) || null,
          titulo: typeof e.title === 'string' ? e.title : null,
          detalle:
            typeof (e.error_data as { details?: unknown } | undefined)?.details === 'string'
              ? ((e.error_data as { details: string }).details)
              : typeof e.message === 'string'
                ? e.message
                : null,
        }))
      : [];
    lista.push({
      wamid,
      estado: estado as EstadoDeEntrega,
      en: Number.isFinite(ts) && ts > 0 ? ts * 1000 : Date.now(),
      errores,
    });
  }
  return lista;
}

/**
 * Guarda los acuses. Nunca lanza: un acuse que no se guarda no puede hacer
 * que Meta reintente el webhook entero (y con él los mensajes).
 */
export async function guardarAcuses(acuses: Acuse[]): Promise<void> {
  for (const acuse of acuses) {
    try {
      if (acuse.estado === 'failed') {
        // Al log también: es lo primero que se mira cuando «no le llegó».
        log.warn('Meta NO entregó un mensaje', {
          wamid: acuse.wamid.slice(-12),
          errores: acuse.errores,
        });
      }
      const clave = `${PREFIJO}${acuse.wamid}`;
      const previo = await prisma.setting.findUnique({ where: { key: clave } });
      if (previo) {
        const antes = JSON.parse(previo.value) as Acuse;
        if (ORDEN[antes.estado] >= ORDEN[acuse.estado]) continue;
      }
      const value = JSON.stringify(acuse);
      await prisma.setting.upsert({ where: { key: clave }, create: { key: clave, value }, update: { value } });
    } catch (fallo) {
      log.warn('no se pudo guardar un acuse', { detalle: String(fallo).slice(0, 150) });
    }
  }
  if (acuses.length && Math.random() < 0.05) {
    await prisma.setting
      .deleteMany({ where: { key: { startsWith: PREFIJO }, updatedAt: { lt: new Date(Date.now() - VIDA_MS) } } })
      .catch(() => {});
  }
}

/** Los acuses de unos mensajes: wamid → acuse. Nunca lanza. */
export async function acusesDeLosMensajes(wamids: string[]): Promise<Map<string, Acuse>> {
  const mapa = new Map<string, Acuse>();
  if (!wamids.length) return mapa;
  try {
    const filas = await prisma.setting.findMany({
      where: { key: { in: wamids.map((w) => `${PREFIJO}${w}`) } },
    });
    for (const f of filas) {
      try {
        mapa.set(f.key.slice(PREFIJO.length), JSON.parse(f.value) as Acuse);
      } catch {
        /* una fila rota no tumba la conversación */
      }
    }
  } catch (fallo) {
    log.warn('no se pudieron leer los acuses', { detalle: String(fallo).slice(0, 150) });
  }
  return mapa;
}

/**
 * Lo que se le dice a recepción cuando Meta no entregó. Los códigos más
 * comunes, en palabras; el resto con el título que manda Meta.
 */
export function motivoDelFallo(errores: ErrorDeMeta[]): string {
  const e = errores[0];
  if (!e) return 'Meta no dio el motivo';
  switch (e.codigo) {
    case 131042:
      return 'problema con el método de pago de la cuenta de WhatsApp';
    case 131047:
      return 'pasaron más de 24 h desde que el paciente escribió: hay que usar una plantilla';
    case 131026:
      return 'el número no puede recibirlo (no tiene WhatsApp, lo tiene desactualizado o bloqueó al centro)';
    case 131049:
      return 'Meta lo frenó para no saturar al paciente con mensajes de empresas';
    case 131050:
      return 'el paciente pidió no recibir mensajes de marketing';
    case 131051:
      return 'tipo de mensaje no admitido';
    case 132000:
    case 132012:
      return 'los datos no encajan con la plantilla aprobada';
    case 132001:
      return 'la plantilla no existe o no está aprobada en ese idioma';
    case 132015:
    case 132016:
      return 'la plantilla está pausada o desactivada en Meta';
    case 131031:
      return 'la cuenta de WhatsApp está bloqueada';
    default:
      return [e.codigo ? `código ${e.codigo}` : null, e.detalle ?? e.titulo].filter(Boolean).join(': ') ||
        'Meta no dio el motivo';
  }
}
