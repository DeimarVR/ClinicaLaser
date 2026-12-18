import { AppointmentStatus } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { esElMismoNombre } from '@/server/modules/patients/busqueda.service';

/** Cuánto pueden diferir las dos horas para ser la misma cita. */
const MISMA_CITA_MS = 30 * 60_000;

/**
 * LA MISMA CITA, AGENDADA DOS VECES (17/11, (nombre) Mazzillo). En el centro
 * una persona la agendó en el panel y otra la escribió en el calendario, y
 * entraron las dos. Esto busca una cita viva (pendiente o confirmada) de la
 * MISMA persona a esa hora (±30 min) y la usan la importación del calendario y
 * `createBooking` para no crear la segunda.
 *
 * Por el nombre, escrito como sea («liliana mazzillo» o «(nombre) Mazzillo»), o
 * por el de su ficha. Por el celular no: en un mismo celular puede haber media
 * familia agendada a la misma hora.
 */
export async function citaQueYaEstaba(inicio: Date, nombre: string): Promise<{ id: string } | null> {
  const cerca = await prisma.appointment.findMany({
    where: {
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
      startsAt: { gte: new Date(inicio.getTime() - MISMA_CITA_MS), lte: new Date(inicio.getTime() + MISMA_CITA_MS) },
    },
    select: { id: true, contactName: true, patient: { select: { fullName: true } } },
  });
  const igual = cerca.find(
    (c) => esElMismoNombre(c.contactName, nombre) || (c.patient !== null && esElMismoNombre(c.patient.fullName, nombre)),
  );
  return igual ? { id: igual.id } : null;
}
