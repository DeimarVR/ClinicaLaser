/**
 * Las citas que se trajeron de Google Calendar (las que se anotaron allá sin
 * conexión). Se reconocen por la nota con la que entran, que escribe
 * `importarCalendario.ts` con esta misma constante.
 *
 * 22/10, el dueño: «cuando traemos citas del calendario no podemos ver cuáles
 * fueron». La agenda las marca, y las de las últimas 24 horas, como nuevas.
 */
export const NOTA_DEL_CALENDARIO = 'Agendada desde Google Calendar sin conexión.';

/** Cuánto se marca como «nueva» una cita recién traída. */
const RECIENTE_MS = 24 * 60 * 60_000;

export function vinoDelCalendario(nota: string | null | undefined): boolean {
  return Boolean(nota?.startsWith(NOTA_DEL_CALENDARIO));
}

export function recienTraida(
  cita: { message: string | null; createdAt?: string | null },
  ahora: number = Date.now(),
): boolean {
  if (!vinoDelCalendario(cita.message) || !cita.createdAt) return false;
  const creada = new Date(cita.createdAt).getTime();
  return Number.isFinite(creada) && ahora - creada >= 0 && ahora - creada < RECIENTE_MS;
}
