import { AppointmentStatus } from '@prisma/client';
import { env } from '@/server/config/env';
import { toZonedDateKey } from '@/server/lib/datetime';
import { prisma } from '@/server/lib/prisma';
import {
  ultimoDiaDelControlDeLaAuxiliar,
  esCirugiaDeTrasplante,
  esControlDeTrasplante,
  soloLaDoctora,
} from '@/lib/quienAtiende';

/**
 * ¿Esta cita la tiene que hacer la doctora?
 *
 * Para casi todo basta el nombre del servicio (`soloLaDoctora`). La excepción
 * es el control de trasplante: los primeros días después de operarse los
 * puede hacer la auxiliar (CONTROL_TRASPLANTE_AUXILIAR_HASTA_DIA), y después
 * la doctora. Eso solo se sabe
 * mirando cuándo fue el trasplante de ESE paciente: su última cita de
 * trasplante (no cancelada) antes del control, por su ficha o por su número.
 *
 * Si no se encuentra el trasplante —se operó antes de que existiera el
 * sistema, o la cita se guardó con otro número— cuenta como de la doctora.
 * Mover un control de más es una molestia; dejar a alguien esperando a una
 * doctora que no está es peor.
 */
export async function laHaceLaDoctora(cita: {
  servicio: string;
  startsAt: Date;
  patientId?: string | null;
  telefono?: string | null;
}): Promise<boolean> {
  if (!esControlDeTrasplante(cita.servicio)) return soloLaDoctora(cita.servicio);
  const dias = await diasDesdeElTrasplante(cita);
  return dias === null || dias > ultimoDiaDelControlDeLaAuxiliar();
}

async function diasDesdeElTrasplante(cita: {
  startsAt: Date;
  patientId?: string | null;
  telefono?: string | null;
}): Promise<number | null> {
  const quien = [
    ...(cita.patientId ? [{ patientId: cita.patientId }] : []),
    ...(cita.telefono ? [{ contactPhone: cita.telefono }] : []),
  ];
  if (!quien.length) return null;

  try {
    const anteriores = await prisma.appointment.findMany({
      where: {
        startsAt: { lt: cita.startsAt },
        // Ni cancelado ni «no vino»: un trasplante que no se hizo no cuenta.
        status: { notIn: [AppointmentStatus.CANCELADA, AppointmentStatus.NO_ASISTIO] },
        AND: [
          { OR: quien },
          {
            OR: [
              { service: { name: { contains: 'rasplante', mode: 'insensitive' } } },
              { service: { name: { contains: 'ransplante', mode: 'insensitive' } } },
            ],
          },
        ],
      },
      orderBy: { startsAt: 'desc' },
      take: 10,
      select: { startsAt: true, service: { select: { name: true } } },
    });
    const trasplante = anteriores.find((a) => esCirugiaDeTrasplante(a.service.name));
    if (!trasplante) return null;

    // Días de calendario en la zona del centro, no bloques de 24 horas.
    const zona = env.CLINIC_TIMEZONE;
    const dia = (d: Date) => Date.parse(`${toZonedDateKey(d, zona)}T00:00:00Z`);
    return Math.round((dia(cita.startsAt) - dia(trasplante.startsAt)) / 86_400_000);
  } catch {
    return null;
  }
}
