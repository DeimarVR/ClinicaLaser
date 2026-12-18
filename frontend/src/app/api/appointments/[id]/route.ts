import { Role } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import * as service from '@/server/modules/appointments/appointments.service';
import { requireRole, route } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const DELETE = route<{ params: { id: string } }>(async (req, { params }) => {
  requireRole(req, Role.ADMIN, Role.RECEPCION);

  const appointment = await prisma.appointment.findUnique({ where: { id: params.id } });
  if (appointment) {
    await service.cancelByToken(appointment.manageToken, 'Cancelada desde el panel');
  }

  return { message: 'Cita cancelada' };
});
