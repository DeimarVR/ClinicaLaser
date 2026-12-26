import { dondeCitaDe, filtroDeMedico } from '@/server/modules/medicos/medicos.service';
import { AppointmentStatus } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { env } from '@/server/config/env';
import { addDays, parseZonedDateTime, toZonedDateKey } from '@/server/lib/datetime';
import { requireAuth, route } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Resumen para el tablero del panel. */
export const GET = route(async (req) => {
  const deEseMedico = await dondeCitaDe(await filtroDeMedico(req, requireAuth(req)));

  const now = new Date();

  /**
   * «Hoy» es el día del calendario de la CLÍNICA, no el del servidor.
   *
   * Esto era `setHours(0, 0, 0, 0)`, que recorta a medianoche en la zona del
   * proceso — y en Vercel el proceso corre en UTC. La ventana real iba de las
   * 19:00 de ayer a las 19:00 de hoy en Pasto: a partir de esa hora la tarjeta
   * «Citas de hoy» del tablero contaba ya las de MAÑANA, y una cita de las 19:30
   * no entraba nunca en «hoy». Con el fin de semana pasaba lo mismo.
   */
  const zona = env.CLINIC_TIMEZONE;
  const startOfToday = parseZonedDateTime(toZonedDateKey(now, zona), '00:00', zona);

  /**
   * Cada corte se ancla a la medianoche del día que toca en vez de sumarle
   * 86.400.000 ms por día: donde se cambia la hora un día dura 23 o 25 horas y
   * el corte se correría. Colombia no la cambia, así que aquí no se vería nunca;
   * cuesta una línea evitarlo.
   */
  const medianocheEn = (dias: number) =>
    parseZonedDateTime(toZonedDateKey(addDays(startOfToday, dias), zona), '00:00', zona);

  const endOfToday = medianocheEn(1);
  const endOfWeek = medianocheEn(7);

  const [today, week, pending, upcoming, sinTelefono] = await Promise.all([
    prisma.appointment.count({
      where: {
        ...deEseMedico,
        startsAt: { gte: startOfToday, lt: endOfToday },
        status: { notIn: [AppointmentStatus.CANCELADA] },
      },
    }),
    prisma.appointment.count({
      where: {
        ...deEseMedico,
        startsAt: { gte: startOfToday, lt: endOfWeek },
        status: { notIn: [AppointmentStatus.CANCELADA] },
      },
    }),
    prisma.appointment.count({ where: { ...deEseMedico, status: AppointmentStatus.PENDIENTE } }),
    prisma.appointment.findMany({
      where: { ...deEseMedico, startsAt: { gte: now }, status: { notIn: [AppointmentStatus.CANCELADA] } },
      include: { service: { select: { name: true } } },
      orderBy: { startsAt: 'asc' },
      take: 6,
    }),
    /*
     * LAS CITAS SIN TELÉFONO (11/11, el dueño): «que en el tablero salga una
     * alerta cuando un paciente no tiene teléfono y no se le puede enviar el
     * mensaje». (nombre) Ramos entró del calendario sin número y en un mes no le
     * llegó ni la confirmación ni nada. Las próximas, sin cancelar.
     */
    prisma.appointment.findMany({
      where: {
        ...deEseMedico,
        startsAt: { gte: now },
        status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
        contactPhone: '',
      },
      select: {
        id: true,
        contactName: true,
        startsAt: true,
        patientId: true,
        service: { select: { name: true } },
      },
      orderBy: { startsAt: 'asc' },
      take: 50,
    }),
  ]);

  return { today, week, pending, upcoming, sinTelefono };
});
