import { prisma } from '@/server/lib/prisma';
import { createLogger } from '@/server/lib/logger';

const log = createLogger('agenda-cierres');

/**
 * Los días que la doctora cerró su agenda, y las citas que hay que mover por
 * eso.
 *
 * NO es un bloqueo (`Blackout`): un bloqueo cierra el centro entero, y aquí el
 * centro sigue abierto. Ese día la auxiliar y enfermería atienden como siempre;
 * lo que se cierra es solo lo que hace la doctora (ver `quienAtiende`).
 *
 * Vive en la tabla de ajustes y no en una tabla propia para no tener que migrar
 * la base: son pocas filas, se leen por prefijo y cada una es un día o una
 * cita.
 *
 *   · `agenda:cerrado-doctora:2026-10-17` → el día está cerrado para ella.
 *   · `agenda:por-mover:<citaId>`         → a ese paciente se le pidió
 *     escoger otro día. Se borra sola cuando la cita se mueve o se cancela.
 */

const PREFIJO_CERRADO = 'agenda:cerrado-doctora:';
const PREFIJO_POR_MOVER = 'agenda:por-mover:';

export interface DiaCerrado {
  dia: string;
  motivo: string | null;
  creado: number;
}

export interface PorMover {
  /** El día cerrado del que viene la cita. */
  dia: string;
  creado: number;
  /**
   * Si el aviso le llegó. Con `false` la cita sigue marcada —que no le llegue
   * el recordatorio de un día que ya no es— pero volver a cerrar el día lo
   * reintenta. Las marcas viejas no lo traen: cuentan como avisadas.
   */
  avisado?: boolean;
  /**
   * Por qué hay que moverla. Sin esto, porque la doctora cerró el día;
   * «cierre», porque cayó en un bloqueo de la agenda (30/12, ver
   * `citasEnBloqueo.ts`); «equipo», porque alguien del equipo le dijo al bot «reagenda» (1/11);
   * «paciente», porque contestó al recordatorio que no podrá ir y que escribe
   * después para reprogramarla (6/11, (nombre)). En ese caso `dia` es el de la
   * propia cita, no un día cerrado.
   */
  motivo?: 'festivo' | 'equipo' | 'paciente' | 'cierre';
  /**
   * Cuándo se le mandó el SEGUNDO aviso porque no contestó el primero (3/11).
   * Uno solo: ver `agenda/segundoAviso.ts`.
   */
  segundoAviso?: number;
}

function leerJson<T>(valor: string): T | null {
  try {
    return JSON.parse(valor) as T;
  } catch {
    return null;
  }
}

async function guardar(clave: string, valor: unknown): Promise<void> {
  const value = JSON.stringify(valor);
  await prisma.setting.upsert({ where: { key: clave }, create: { key: clave, value }, update: { value } });
}

/* ------------------------------------------------------------------ *
 * Días cerrados
 * ------------------------------------------------------------------ */

/**
 * Los días cerrados entre dos fechas (YYYY-MM-DD, las dos incluidas).
 *
 * Nunca lanza: si la base falla, se devuelve vacío y la agenda se comporta como
 * antes de que existiera esto. Es preferible a dejar sin horarios a todo el
 * mundo por un fallo de lectura.
 */
export async function diasCerradosDeLaDoctora(desde: string, hasta: string): Promise<Set<string>> {
  try {
    const filas = await prisma.setting.findMany({
      where: { key: { gte: `${PREFIJO_CERRADO}${desde}`, lte: `${PREFIJO_CERRADO}${hasta}` } },
      select: { key: true },
    });
    return new Set(filas.map((f) => f.key.slice(PREFIJO_CERRADO.length)));
  } catch (fallo) {
    log.warn('no se pudieron leer los días cerrados de la doctora', {
      detalle: String(fallo).slice(0, 150),
    });
    return new Set();
  }
}

export async function estaCerradoParaLaDoctora(dia: string): Promise<boolean> {
  return (await diasCerradosDeLaDoctora(dia, dia)).has(dia);
}

/** Los días cerrados de hoy en adelante, en orden. */
export async function proximosDiasCerrados(hoy: string): Promise<DiaCerrado[]> {
  /* Por prefijo y filtrando aquí: comparar con un carácter alto depende de la intercalación de la base. */
  const filas = await prisma.setting.findMany({
    where: { key: { startsWith: PREFIJO_CERRADO } },
    orderBy: { key: 'asc' },
  });
  return filas
    .filter((f) => f.key.slice(PREFIJO_CERRADO.length) >= hoy)
    .map((f) => {
      const v = leerJson<Omit<DiaCerrado, 'dia'>>(f.value);
      return { dia: f.key.slice(PREFIJO_CERRADO.length), motivo: v?.motivo ?? null, creado: v?.creado ?? 0 };
    });
}

export async function cerrarDiaDeLaDoctora(dia: string, motivo: string | null): Promise<void> {
  /* Volver a cerrarlo (para reintentar avisos) no borra el motivo de la primera vez. */
  const antes = await prisma.setting.findUnique({ where: { key: `${PREFIJO_CERRADO}${dia}` } });
  const previo = antes ? leerJson<Omit<DiaCerrado, 'dia'>>(antes.value) : null;
  await guardar(`${PREFIJO_CERRADO}${dia}`, {
    motivo: motivo ?? previo?.motivo ?? null,
    creado: previo?.creado ?? Date.now(),
  });
}

/** Devuelve si de verdad estaba cerrado. */
export async function abrirDiaDeLaDoctora(dia: string): Promise<boolean> {
  const { count } = await prisma.setting.deleteMany({ where: { key: `${PREFIJO_CERRADO}${dia}` } });
  return count > 0;
}

/* ------------------------------------------------------------------ *
 * Citas por mover
 * ------------------------------------------------------------------ */

export async function marcarPorMover(
  citaId: string,
  dia: string,
  avisado: boolean,
  motivo?: PorMover['motivo'],
): Promise<void> {
  await guardar(`${PREFIJO_POR_MOVER}${citaId}`, {
    dia,
    creado: Date.now(),
    avisado,
    ...(motivo ? { motivo } : {}),
  } satisfies PorMover);
}

/**
 * Se quita al mover o cancelar la cita. Nunca lanza: lo llama el servicio de
 * citas y una marca que no se pudo borrar no puede tumbar un reagendamiento.
 */
export async function quitarMarcaPorMover(citaId: string): Promise<void> {
  await prisma.setting
    .deleteMany({ where: { key: `${PREFIJO_POR_MOVER}${citaId}` } })
    .catch((fallo) =>
      log.warn('no se pudo quitar la marca de cita por mover', { detalle: String(fallo).slice(0, 150) }),
    );
}

/** Las marcas de un grupo de citas: id → marca. */
export async function marcasPorMover(citaIds: string[]): Promise<Map<string, PorMover>> {
  if (!citaIds.length) return new Map();
  const filas = await prisma.setting.findMany({
    where: { key: { in: citaIds.map((id) => `${PREFIJO_POR_MOVER}${id}`) } },
  });
  const mapa = new Map<string, PorMover>();
  for (const f of filas) {
    const v = leerJson<PorMover>(f.value);
    if (v) mapa.set(f.key.slice(PREFIJO_POR_MOVER.length), v);
  }
  return mapa;
}

/** Las citas de un día cerrado que siguen esperando que el paciente escoja. */
export async function porMoverDelDia(dia: string): Promise<string[]> {
  const filas = await prisma.setting.findMany({ where: { key: { startsWith: PREFIJO_POR_MOVER } } });
  return filas
    .filter((f) => leerJson<PorMover>(f.value)?.dia === dia)
    .map((f) => f.key.slice(PREFIJO_POR_MOVER.length));
}

/** Todas las marcas: id de la cita → marca. Para la tarea del segundo aviso. */
export async function todasLasMarcasPorMover(): Promise<Map<string, PorMover>> {
  const filas = await prisma.setting.findMany({ where: { key: { startsWith: PREFIJO_POR_MOVER } } });
  const mapa = new Map<string, PorMover>();
  for (const f of filas) {
    const v = leerJson<PorMover>(f.value);
    if (v) mapa.set(f.key.slice(PREFIJO_POR_MOVER.length), v);
  }
  return mapa;
}

/**
 * Anota que salió el segundo aviso SIN tocar lo demás de la marca: `creado`
 * sigue siendo el del primero. Si la marca ya no está (la cita se movió en el
 * entretanto), no la revive.
 */
export async function anotarSegundoAviso(citaId: string, cuando = Date.now()): Promise<void> {
  const clave = `${PREFIJO_POR_MOVER}${citaId}`;
  const fila = await prisma.setting.findUnique({ where: { key: clave } });
  const marca = fila ? leerJson<PorMover>(fila.value) : null;
  if (!marca) return;
  await prisma.setting.update({ where: { key: clave }, data: { value: JSON.stringify({ ...marca, segundoAviso: cuando }) } });
}
