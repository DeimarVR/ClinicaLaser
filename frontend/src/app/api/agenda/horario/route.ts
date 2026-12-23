import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { env } from '@/server/config/env';
import { addDays, parseZonedDateTime, toZonedDateKey } from '@/server/lib/datetime';
import { getHoursByDay, horarioDe } from '@/server/services/availability';
import { filtroDeMedico, listarMedicos, medicoPorId, type HorarioDelDia } from '@/server/modules/medicos/medicos.service';
import { diasCerradosDeLaDoctora } from '@/server/modules/agenda/cierres';
import { festivosEntre } from '@/lib/festivos';
import { HttpError } from '@/server/lib/httpError';
import { query, requireAuth, route } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const clave = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato AAAA-MM-DD');

const consulta = z.object({ desde: clave, hasta: clave });

/**
 * Lo que necesita el calendario de Citas para pintar una semana (27/10):
 *
 * - el HORARIO del centro por día de la semana, para saber qué horas mostrar y
 *   cuáles rayar como cerradas. Es el mismo que usan la web y el panel para
 *   ofrecer horas (`getHoursByDay`): si el calendario usara otro, una hora se
 *   vería abierta y al tocarla no se podría agendar;
 * - los BLOQUEOS (`Blackout`: festivos, vacaciones) que tocan la semana;
 * - los días que la DOCTORA cerró su agenda, que se marcan en la cabecera;
 * - los FESTIVOS de Colombia (31/10): el bot y la web no los ofrecen, y el
 *   panel los avisa pero deja agendar (ver `festivos.ts`).
 *
 * Las citas no van aquí: salen de `/api/appointments` con `from`/`to`, como
 * siempre.
 */
export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  const { desde, hasta } = query(req, consulta);
  const medicoId = await filtroDeMedico(req, sesion);
  if (hasta < desde) throw new HttpError(400, 'La fecha final va antes de la inicial');

  const zona = env.CLINIC_TIMEZONE;
  const inicio = parseZonedDateTime(desde, '00:00', zona);
  const fin = parseZonedDateTime(toZonedDateKey(addDays(parseZonedDateTime(hasta, '12:00', zona), 1), zona), '00:00', zona);
  if (fin.getTime() - inicio.getTime() > 45 * 86_400_000) {
    throw new HttpError(400, 'Pide como mucho 45 días a la vez');
  }

  const [horario, bloqueos, cerrados] = await Promise.all([
    horarioDeLaVista(medicoId),
    prisma.blackout.findMany({
      where: { startsAt: { lt: fin }, endsAt: { gt: inicio } },
      orderBy: { startsAt: 'asc' },
      select: { id: true, startsAt: true, endsAt: true, reason: true },
    }),
    diasCerradosDeLaDoctora(desde, hasta),
  ]);
  /* Los días cerrados salen del calendario de Google: solo valen para quien lo usa. */
  const usaGoogle = medicoId ? ((await medicoPorId(medicoId))?.usesGoogleCalendar ?? true) : true;

  return {
    zona,
    horario,
    bloqueos,
    cerradosDoctora: usaGoogle ? [...cerrados].sort() : [],
    festivos: festivosEntre(desde, hasta),
  };
});

/**
 * El horario que pinta la agenda (23/12). Con un médico elegido, el suyo. Con
 * «Todos», la unión de los dos: abre con el que abre primero, cierra con el que
 * cierra último y solo raya la pausa del mediodía si ninguno atiende en ella.
 */
async function horarioDeLaVista(medicoId: string | null): Promise<Record<number, HorarioDelDia | undefined>> {
  if (medicoId) return horarioDe(await medicoPorId(medicoId), false);
  const medicos = await listarMedicos();
  const conHorario = medicos.filter((m) => m.horario);
  if (conHorario.length === 0) return getHoursByDay();
  const unido: Record<number, HorarioDelDia | undefined> = {};
  for (let dia = 0; dia < 7; dia += 1) {
    const delDia = conHorario.map((m) => m.horario?.[dia]).filter((h): h is HorarioDelDia => Boolean(h));
    if (delDia.length === 0) continue;
    const open = delDia.map((h) => h.open).sort()[0];
    const close = delDia.map((h) => h.close).sort().reverse()[0];
    // La pausa común: todos la tienen y se cruzan.
    const conPausa = delDia.every((h) => h.breakStart && h.breakEnd) && delDia.length === conHorario.length;
    let breakStart: string | undefined;
    let breakEnd: string | undefined;
    if (conPausa) {
      breakStart = delDia.map((h) => h.breakStart as string).sort().reverse()[0];
      breakEnd = delDia.map((h) => h.breakEnd as string).sort()[0];
      if (breakStart >= breakEnd) breakStart = breakEnd = undefined;
    }
    unido[dia] = { open, close, ...(breakStart && breakEnd ? { breakStart, breakEnd } : {}) };
  }
  return unido;
}
