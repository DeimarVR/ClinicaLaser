import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { env } from '@/server/config/env';
import { addDays, parseZonedDateTime, toZonedDateKey } from '@/server/lib/datetime';
import { getHoursByDay } from '@/server/services/availability';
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
  requireAuth(req);
  const { desde, hasta } = query(req, consulta);
  if (hasta < desde) throw new HttpError(400, 'La fecha final va antes de la inicial');

  const zona = env.CLINIC_TIMEZONE;
  const inicio = parseZonedDateTime(desde, '00:00', zona);
  const fin = parseZonedDateTime(toZonedDateKey(addDays(parseZonedDateTime(hasta, '12:00', zona), 1), zona), '00:00', zona);
  if (fin.getTime() - inicio.getTime() > 45 * 86_400_000) {
    throw new HttpError(400, 'Pide como mucho 45 días a la vez');
  }

  const [horario, bloqueos, cerrados] = await Promise.all([
    getHoursByDay(),
    prisma.blackout.findMany({
      where: { startsAt: { lt: fin }, endsAt: { gt: inicio } },
      orderBy: { startsAt: 'asc' },
      select: { id: true, startsAt: true, endsAt: true, reason: true },
    }),
    diasCerradosDeLaDoctora(desde, hasta),
  ]);

  return {
    zona,
    horario,
    bloqueos,
    cerradosDoctora: [...cerrados].sort(),
    festivos: festivosEntre(desde, hasta),
  };
});
