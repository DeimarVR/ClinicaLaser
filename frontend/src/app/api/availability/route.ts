import { z } from 'zod';
import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { toZonedDateKey } from '@/server/lib/datetime';
import { MAX_ADVANCE_DAYS, getAvailability } from '@/server/services/availability';
import { query, requireAuth, route } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * La misma disponibilidad que ve el paciente, pero para el panel.
 *
 * Se separa de `/api/public/availability` por una razón concreta: aquella
 * exige que el tratamiento esté **publicado**, porque nadie puede reservar por
 * internet algo que la clínica todavía no muestra. Dentro del panel eso no
 * aplica —el centro agenda controles de tratamientos que nunca saldrán en la
 * web— y con el filtro puesto la ficha se quedaba sin horarios sin explicar
 * por qué.
 *
 * Lo que NO cambia es el cálculo: los mismos huecos, los mismos motivos de
 * ocupado. Un control agendado desde aquí compite por el mismo hueco que una
 * reserva de la web, así que tienen que verlo igual.
 */
const consultaSchema = z.object({
  serviceId: z.string().min(1),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato de fecha esperado: AAAA-MM-DD')
    .optional(),
  days: z.coerce.number().int().min(1).max(31).default(1),
});

export const GET = route(async (req) => {
  requireAuth(req);
  const q = query(req, consultaSchema);

  const servicio = await prisma.service.findFirst({
    where: { OR: [{ id: q.serviceId }, { slug: q.serviceId }], active: true },
  });
  if (!servicio) throw HttpError.notFound('Tratamiento no encontrado');

  return {
    service: { id: servicio.id, name: servicio.name, durationMin: servicio.durationMin },
    timezone: env.CLINIC_TIMEZONE,
    maxAdvanceDays: MAX_ADVANCE_DAYS,
    days: await getAvailability({
      fromDate: q.from ?? toZonedDateKey(new Date(), env.CLINIC_TIMEZONE),
      days: q.days,
      durationMin: servicio.durationMin,
      servicio: servicio.name,
      // Esta ruta ya exige sesión: quien la consulta trabaja en el centro y
      // agenda con el paciente delante. Sin esto, la cita de dentro de una
      // hora salía apagada y el control a tres meses no salía en absoluto.
      desdeElPanel: true,
    }),
  };
});
