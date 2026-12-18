import { prisma } from '@/server/lib/prisma';

/**
 * QUIÉN DIJO QUE ES, recordado entre conversaciones (3/11).
 *
 * (nombre) confirmó a las 9:14 a. m. que era ella («¿Es usted (nombre), con cédula
 * terminada en 4401?» — «Sí») y a las 7:25 p. m., en la conversación de la
 * noche, el bot se lo volvió a preguntar dos veces y le pidió los cuatro
 * dígitos. La memoria de la conversación se corta a las tres horas de
 * silencio; esto no: se guarda por número durante treinta días.
 *
 * Solo se recuerda el sí a una pregunta CON la terminación de la cédula: esa
 * pregunta solo se hace cuando ya se sabe quién escribe (ver `ficha.ts`), así
 * que el sí identifica. Un sí a «¿es usted (nombre)?» sin terminación es cortesía
 * y no se guarda.
 */
const PREFIJO = 'bot:quien-es:';
const VIDA_MS = 30 * 24 * 60 * 60_000;

export interface QuienEs {
  nombre: string;
  conTerminacion: boolean;
}

export async function guardarQuienEs(clave: string | undefined, quien: QuienEs): Promise<void> {
  if (!clave || !quien.conTerminacion) return;
  const value = JSON.stringify({ ...quien, creado: Date.now() });
  await prisma.setting
    .upsert({ where: { key: `${PREFIJO}${clave}` }, create: { key: `${PREFIJO}${clave}`, value }, update: { value } })
    .catch(() => {});
}

export async function leerQuienEs(clave: string | undefined): Promise<QuienEs | null> {
  if (!clave) return null;
  try {
    const fila = await prisma.setting.findUnique({ where: { key: `${PREFIJO}${clave}` } });
    if (!fila) return null;
    const v = JSON.parse(fila.value) as QuienEs & { creado?: number };
    if (!v?.nombre || !v.creado || Date.now() - v.creado > VIDA_MS) return null;
    return { nombre: v.nombre, conTerminacion: Boolean(v.conTerminacion) };
  } catch {
    return null;
  }
}

/**
 * QUIÉN DIJO QUE NO ES (7/12, (nombre)). Al «¿Usted es (nombre), con cédula
 * terminada en 5502?» contestó «No, soy (nombre) (nombre)»; dos días después el
 * bot lo saludó «Gracias por avisar, (nombre)» y le volvió a preguntar si era
 * (nombre). Se guarda por número, treinta días, como el sí.
 */
const PREFIJO_NO = 'bot:no-es:';

export async function guardarQuienNoEs(clave: string | undefined, nombres: string[]): Promise<void> {
  if (!clave || !nombres.length) return;
  const antes = await leerQuienNoEs(clave);
  const todos = [...new Set([...antes, ...nombres.map((n) => n.trim()).filter(Boolean)])].slice(-6);
  const value = JSON.stringify({ nombres: todos, creado: Date.now() });
  await prisma.setting
    .upsert({ where: { key: `${PREFIJO_NO}${clave}` }, create: { key: `${PREFIJO_NO}${clave}`, value }, update: { value } })
    .catch(() => {});
}

export async function leerQuienNoEs(clave: string | undefined): Promise<string[]> {
  if (!clave) return [];
  try {
    const fila = await prisma.setting.findUnique({ where: { key: `${PREFIJO_NO}${clave}` } });
    if (!fila) return [];
    const v = JSON.parse(fila.value) as { nombres?: string[]; creado?: number };
    if (!Array.isArray(v?.nombres) || !v.creado || Date.now() - v.creado > VIDA_MS) return [];
    return v.nombres.filter((n) => typeof n === 'string');
  } catch {
    return [];
  }
}

/** ¿Ese nombre es uno de los que dijo que no es? Compara el primer nombre, sin tildes. */
export function esUnoQueNoEs(nombre: string | null | undefined, noEs: string[] | undefined): boolean {
  const primero = (t: string) =>
    t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().split(/\s+/)[0] ?? '';
  const p = primero(String(nombre ?? ''));
  return Boolean(p) && (noEs ?? []).some((n) => primero(n) === p);
}
