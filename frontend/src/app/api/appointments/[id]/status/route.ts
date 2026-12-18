import { AppointmentStatus } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireAuth, route } from '@/server/http';
import { assertSlotIsFree } from '@/server/services/availability';
import { quitarMarcaPorMover } from '@/server/modules/agenda/cierres';
import { cancelByToken } from '@/server/modules/appointments/appointments.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const statusSchema = z.object({ status: z.nativeEnum(AppointmentStatus) });

const VIVAS: AppointmentStatus[] = [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA];

export const PATCH = route<{ params: { id: string } }>(async (req, { params }) => {
  requireAuth(req);
  const { status } = await body(req, statusSchema);

  const cita = await prisma.appointment.findUnique({
    where: { id: params.id },
    select: {
      status: true,
      startsAt: true,
      endsAt: true,
      patientId: true,
      contactPhone: true,
      manageToken: true,
      service: { select: { name: true } },
    },
  });
  if (!cita) throw HttpError.notFound('Cita no encontrada');

  /*
   * Revivir una cita cancelada es agendarla otra vez, y pasa por las mismas
   * reglas: el horario libre, los días que la doctora cerró y los domingos solo
   * para trasplantes. Antes se podía revivir una valoración en domingo.
   */
  if (!VIVAS.includes(cita.status) && VIVAS.includes(status)) {
    await assertSlotIsFree(cita.startsAt, cita.endsAt, {
      desdeElPanel: true,
      servicio: cita.service.name,
      paciente: { patientId: cita.patientId, telefono: cita.contactPhone },
    });
  }

  /*
   * CANCELAR desde el selector pasa por el mismo sitio que el bot y el enlace:
   * borra el evento de Google, apunta la hora de la cancelación (de ahí sale
   * el aviso de «¿la reagendamos?») y quita la marca de «por mover». Antes
   * solo cambiaba el estado y el evento se quedaba en el calendario.
   */
  if (status === AppointmentStatus.CANCELADA && VIVAS.includes(cita.status) && cita.manageToken) {
    return cancelByToken(cita.manageToken);
  }

  const actualizada = await prisma.appointment.update({ where: { id: params.id }, data: { status } });

  /* Cancelada, atendida o perdida: ya no está «por mover» (ver `doctora.ts`). */
  if (!VIVAS.includes(status)) await quitarMarcaPorMover(params.id);

  return actualizada;
});
