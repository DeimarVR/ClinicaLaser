export async function crearEvento() { return null; }
export async function actualizarEvento() { return null; }
export async function borrarEvento() { return null; }

/* Nombres reales que importan los módulos del servidor. Sin ellos, esbuild deja
 * `calendar.createEvent` en undefined y `createBooking` revienta con un
 * TypeError DESPUÉS de haber escrito la cita. */
export async function createEvent() { return null; }
/** Lo que se le pidió cambiar a cada evento queda en `__eventosActualizados`, para las pruebas. */
export async function updateEvent(id?: string, input?: unknown) {
  const g = globalThis as { __eventosActualizados?: Array<{ id?: string; input?: unknown }> };
  (g.__eventosActualizados ??= []).push({ id, input });
  return null;
}
export async function deleteEvent() { return true; }
export async function getBusyIntervals(): Promise<Array<{ start: Date; end: Date }>> {
  return ((globalThis as Record<string, unknown>).__ocupadoFreebusy as Array<{ start: Date; end: Date }>) ?? [];
}
/** Las pruebas ponen aquí los eventos de Google; `null` simula que no se pudieron leer. */
export async function ocupadosDelCalendario(): Promise<Array<{ id: string; start: Date; end: Date }> | null> {
  const g = globalThis as Record<string, unknown>;
  return g.__eventosDeGoogle === undefined ? [] : (g.__eventosDeGoogle as Array<{ id: string; start: Date; end: Date }> | null);
}
/** `__googleConectado = true` simula el calendario conectado desde el panel (el permiso en la base). */
export async function getStatus() {
  const conectado = Boolean((globalThis as Record<string, unknown>).__googleConectado);
  return { configured: conectado, connected: conectado, calendarId: '', timezone: 'America/Bogota', lastRefreshedAt: null, lastError: null };
}
/** Las pruebas de «Traer del calendario» ponen aquí sus eventos; las demás no ven ninguno. */
export async function listarEventos() { return (globalThis as { __eventosDelCalendario?: unknown[] }).__eventosDelCalendario ?? []; }
export async function listarCalendarios() { return []; }
export function buildAuthUrl() { return ''; }
export async function handleOAuthCallback() { return undefined; }

export const googleCalendar = {};
export default googleCalendar;
