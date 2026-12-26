import { dondeCitaDe, filtroDeMedico } from '@/server/modules/medicos/medicos.service';
import { marcasPorMover } from '@/server/modules/agenda/cierres';
import { AppointmentStatus } from '@prisma/client';
import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { ventanaDeManana } from '@/server/lib/datetime';
import { requireAuth, route } from '@/server/http';
import { sobraElRecordatorio } from '@/server/modules/appointments/recordatorioDeMas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Las citas de MAÑANA, para avisarle hoy a cada paciente.
 *
 * Es la misma ventana que usa la tarea automática de la madrugada, y a
 * propósito: las dos escriben y leen `whatsappReminderSentAt`, así que si algún
 * día la API de WhatsApp queda funcionando, lo que se mandó a mano no se manda
 * dos veces, y lo que la tarea alcanzó a mandar aparece aquí ya marcado.
 *
 * Mañana y no hoy: un recordatorio sirve para que la persona reorganice su día,
 * y eso solo se puede hacer con un día de por medio. Avisar la misma mañana
 * llega tarde para todo menos para cancelar.
 */
export const GET = route(async (req) => {
  const deEseMedico = await dondeCitaDe(await filtroDeMedico(req, requireAuth(req)));

  // La ventana la calcula `ventanaDeManana`, compartida con la tarea
  // automática: si cada una la calculara por su lado podrían dejar de
  // coincidir y esta pantalla mostraría un día distinto del que se avisa solo.
  const { desde, hasta, clave } = ventanaDeManana(env.CLINIC_TIMEZONE);

  const todas = await prisma.appointment.findMany({
    where: {
      ...deEseMedico,
      startsAt: { gte: desde, lt: hasta },
      // Una cita cancelada no lleva recordatorio, y una que ya se atendió
      // tampoco: solo las que de verdad van a ocurrir.
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
    },
    orderBy: { startsAt: 'asc' },
    select: {
      id: true,
      contactName: true,
      contactPhone: true,
      startsAt: true,
      status: true,
      whatsappReminderSentAt: true,
      whatsappConfirmationSentAt: true,
      service: { select: { id: true, name: true } },
      patient: { select: { id: true, fullName: true } },
    },
  });

  /*
   * Fuera las de un día que la doctora cerró: al paciente ya se le pidió
   * escoger otro día, y recordarle la de mañana lo haría venir. Igual que la
   * tarea automática.
   */
  const porMover = await marcasPorMover(todas.map((c) => c.id)).catch(() => new Map<string, unknown>());
  /*
   * `yaConfirmoHoy`: le llegó hoy la confirmación y ya dijo que viene, así que
   * el recordatorio no sale (ver `sobraElRecordatorio`). En la pantalla se ve
   * como confirmada, sin el botón de enviarle el recordatorio.
   */
  const items = todas
    .filter((c) => !porMover.has(c.id))
    .map(({ whatsappConfirmationSentAt, ...c }) => ({
      ...c,
      yaConfirmoHoy: sobraElRecordatorio({ status: c.status, whatsappConfirmationSentAt }, env.CLINIC_TIMEZONE),
    }));

  return {
    items,
    /** Cuántas faltan por avisar: es el número del menú. */
    /* Sin contar las que hoy recibieron la confirmación y ya dijeron que vienen (ver `sobraElRecordatorio`). */
    pendientes: items.filter((cita) => !cita.whatsappReminderSentAt && !cita.yaConfirmoHoy).length,
    /** Para poder escribir «mañana, viernes 11» sin recalcularlo en el navegador. */
    fecha: clave,
  };
});
