import { NextResponse, type NextRequest } from 'next/server';
import { importarSiSePuede } from '@/server/services/importarCalendario';
import { avisarCitasEnFestivo } from '@/server/modules/agenda/festivos';
import { avisarCitasEnBloqueo } from '@/server/modules/agenda/citasEnBloqueo';
import { mandarSegundosAvisos } from '@/server/modules/agenda/segundoAviso';
import { createLogger } from '@/server/lib/logger';
import { env } from '@/server/config/env';
import { runAppointmentReminders } from '@/server/jobs';
import { retomarLasQueEsperan } from '@/server/modules/bot/whatsapp';
import { unirLasRepetidas } from '@/server/modules/patients/unir.service';
import { confirmarCitasDelCalendario } from '@/server/modules/agenda/confirmarDelCalendario';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const log = createLogger('cron-calendario');

/**
 * TRAER LAS CITAS DE GOOGLE CALENDAR SOLAS, VARIAS VECES AL DÍA (29/10).
 *
 * El botón «Traer del calendario» seguía ahí, pero en el centro no lo tocaba
 * nadie, y las citas anotadas en el calendario se quedaban fuera del sistema
 * —sin recordatorio— hasta la tarea de la mañana siguiente. Ahora Vercel llama
 * a esta ruta CADA HORA de 6 a.m. a 11 p.m. de Colombia (3/11; antes eran cuatro
 * veces al día), además de la tarea diaria (ver `vercel.json`). De noche no se
 * trae: nadie anota citas a esa hora y la de las 6 recoge lo que haya.
 *
 * Cada horario es una tarea aparte (`/api/cron/calendario/1`, `/2`…): en el plan
 * Hobby de Vercel una tarea solo puede correr una vez al día, pero se pueden
 * tener muchas. El `turno` solo distingue una de otra; no cambia nada.
 *
 * Traer es idempotente (cada cita guarda el id de su evento), así que si Vercel
 * la llama dos veces o se cruza con el botón, no duplica nada (y si dos pasadas
 * corren justo a la vez, la segunda borra la cita que le sobra: ver
 * `crearCitaImportada`). Mismo candado que
 * la tarea diaria: sin CRON_SECRET, 401 y no hace nada.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const secreto = process.env.CRON_SECRET;
  if (!secreto || req.headers.get('authorization') !== `Bearer ${secreto}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const resultado = await importarSiSePuede();
  log.info('citas traídas del calendario', { resultado });
  /*
   * Y LA CONFIRMACIÓN de las que entraron del calendario (11/11): la misma que
   * recibe quien agenda desde el sistema. Solo de día; las de la noche salen
   * en la primera pasada de la mañana. Ver `agenda/confirmarDelCalendario.ts`.
   */
  const confirmaciones = esHoraDeEscribirle(new Date())
    ? await confirmarCitasDelCalendario().catch((fallo: unknown) => `error: ${String(fallo).slice(0, 120)}`)
    : 'fuera de horario: no se le escribe a nadie a esta hora';
  log.info('confirmaciones de citas del calendario', { confirmaciones });
  /*
   * Y las citas en FESTIVO (1/11): una cita recién traída que caiga en uno se
   * avisa en la misma pasada, y la que no se pudo avisar se reintenta aquí en
   * vez de esperar a la mañana siguiente (ver `agenda/festivos.ts`).
   */
  const festivos = esHoraDeEscribirle(new Date())
    ? await avisarCitasEnFestivo().catch((fallo: unknown) => `error: ${String(fallo).slice(0, 120)}`)
    : 'fuera de horario: no se le escribe a nadie a esta hora';
  log.info('citas en festivo', { festivos });
  /* Y las que quedaron dentro de un bloqueo de la agenda (30/12): ver `citasEnBloqueo.ts`. */
  const enBloqueo = esHoraDeEscribirle(new Date())
    ? await avisarCitasEnBloqueo().catch((fallo: unknown) => `error: ${String(fallo).slice(0, 120)}`)
    : 'fuera de horario: no se le escribe a nadie a esta hora';
  log.info('citas en días bloqueados', { enBloqueo });
  /*
   * Y el SEGUNDO aviso (3/11) a quien no contestó el de reprogramar: con la
   * pasada de cada hora sale en cuanto se cumple el plazo, y solo de día.
   */
  const segundosAvisos = esHoraDeEscribirle(new Date())
    ? await mandarSegundosAvisos()
    : 'fuera de horario: no se le escribe a nadie a esta hora';
  log.info('segundos avisos', { segundosAvisos });
  /*
   * Y LOS RECORDATORIOS DE MAÑANA (6/11). Salían una sola vez, con la tarea
   * diaria de las 9-10 a. m.: la cita que se agendaba o se traía del calendario
   * después de esa hora se quedaba sin recordatorio, y quedaba en la lista de
   * «Recordatorios» para mandarla a mano. Ahora cada pasada manda los que
   * falten. No repite: solo toma las citas sin `whatsappReminderSentAt`. Desde
   * las 9 (antes el paciente aún no ha recibido el de la tarea diaria) hasta
   * las 8 p. m.
   */
  const recordatorios = esHoraDeRecordar(new Date())
    ? await runAppointmentReminders().catch((fallo: unknown) => `error: ${String(fallo).slice(0, 120)}`)
    : 'fuera de horario de recordatorios';
  log.info('recordatorios de mañana', { recordatorios });
  /*
   * Y LAS CONVERSACIONES QUE NADIE DEL CENTRO TERMINÓ (23/11): si recepción
   * contestó desde el panel y después no volvió a escribir en 5 horas, el bot
   * contesta lo que el paciente dejó. Solo de día. Ver `retomarLasQueEsperan`.
   */
  const retomadas = esHoraDeEscribirle(new Date())
    ? await retomarLasQueEsperan().catch((fallo: unknown) => `error: ${String(fallo).slice(0, 120)}`)
    : 'fuera de horario: no se le escribe a nadie a esta hora';
  log.info('conversaciones retomadas por el bot', { retomadas });
  /*
   * Y LAS FICHAS REPETIDAS (24/11): mismo celular y la misma persona escrita de
   * otra forma se unen solas, sin perder nada. No le escribe a nadie, así que
   * corre a cualquier hora. Ver `unirLasRepetidas`.
   */
  const fichasUnidas = await unirLasRepetidas()
    .then((r) => (r.unidas ? `unidas ${r.unidas}: ${r.detalle.slice(0, 10).join('; ')}` : 'ninguna repetida'))
    .catch((fallo: unknown) => `error: ${String(fallo).slice(0, 120)}`);
  log.info('fichas repetidas', { fichasUnidas });
  return NextResponse.json({ ok: true, importarCalendario: resultado, confirmaciones, festivos, enBloqueo, segundosAvisos, recordatorios, retomadas, fichasUnidas });
}

/**
 * Con la pasada cada hora, la de las 10 y las 11 de la noche también correría
 * el aviso de festivos: al paciente no se le escribe de noche. Solo de 7 a.m. a
 * 8 p.m. de Colombia; lo que quede pendiente sale en la pasada de la mañana.
 */
function esHoraDeEscribirle(ahora: Date): boolean {
  const hora = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: env.CLINIC_TIMEZONE, hour: 'numeric', hourCycle: 'h23' }).format(ahora),
  );
  return hora >= 7 && hora < 21;
}

/** De 9 a. m. a 8 p. m. de Colombia: la tarea diaria manda los primeros entre las 9 y las 10. */
function esHoraDeRecordar(ahora: Date): boolean {
  const hora = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: env.CLINIC_TIMEZONE, hour: 'numeric', hourCycle: 'h23' }).format(ahora),
  );
  return hora >= 9 && hora < 20;
}
