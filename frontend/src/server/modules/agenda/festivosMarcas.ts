import { env } from '@/server/config/env';
import { toZonedDateKey } from '@/server/lib/datetime';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { festivoDe, type Festivo } from '@/lib/festivos';
import { primerNombre } from '@/lib/mensajesCita';

const log = createLogger('agenda-festivos');

/**
 * Las citas que el equipo agendó EN UN FESTIVO sabiéndolo (31/10). Aparte de
 * `festivos.ts` para que la puedan usar el agendado y la importación sin
 * arrastrar el bot (ver ese archivo).
 */
export const PREFIJO_A_PROPOSITO = 'agenda:festivo-a-proposito:';

/**
 * La cita la agendó el equipo en un festivo, sabiéndolo (desde el panel o en
 * el calendario de Google). Nunca lanza.
 */
export async function marcarAgendadaEnFestivo(citaId: string, startsAt: Date): Promise<void> {
  const festivo = festivoDe(toZonedDateKey(startsAt, env.CLINIC_TIMEZONE));
  if (!festivo) return;
  const key = `${PREFIJO_A_PROPOSITO}${citaId}`;
  const value = JSON.stringify({ festivo: festivo.fecha, creado: Date.now() });
  await prisma.setting
    .upsert({ where: { key }, create: { key, value }, update: { value } })
    .catch((fallo) => log.warn('no se pudo marcar la cita agendada en festivo', { detalle: String(fallo).slice(0, 150) }));
}

/**
 * ¿Esta cita NO debe llevar recordatorio por caer en festivo? Las agendadas a
 * propósito sí lo llevan. Nunca lanza.
 */
export async function citasEnFestivoSinRecordatorio(citas: Array<{ id: string; startsAt: Date }>): Promise<Set<string>> {
  const enFestivo = citas.filter((c) => festivoDe(toZonedDateKey(c.startsAt, env.CLINIC_TIMEZONE)));
  if (!enFestivo.length) return new Set();
  const aProposito = await prisma.setting
    .findMany({
      where: { key: { in: enFestivo.map((c) => `${PREFIJO_A_PROPOSITO}${c.id}`) } },
      select: { key: true },
    })
    .catch(() => []);
  const abiertas = new Set(aProposito.map((a) => a.key.slice(PREFIJO_A_PROPOSITO.length)));
  return new Set(enFestivo.filter((c) => !abiertas.has(c.id)).map((c) => c.id));
}

/** El texto que se le manda. El mismo que dice la plantilla, para el panel. */
export function textoDelFestivo(nombre: string, servicio: string, cuando: string, festivo: Festivo): string {
  const saludo = primerNombre(nombre) ? `Hola ${primerNombre(nombre)}` : 'Hola';
  return (
    `${saludo}, le saludamos de ${env.CLINIC_NAME}. Su cita de ${servicio} del ${cuando} cae en día ` +
    `festivo (${festivo.nombre}) y ese día el centro no atiende. Le ofrecemos disculpas. Por favor ` +
    'respóndanos por este chat qué día y hora le quedan mejor y con gusto se la reagendamos.'
  );
}
