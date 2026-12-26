import { AppointmentStatus, type Prisma } from '@prisma/client';
import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';

/**
 * LOS QUE CANCELARON Y NO HAN VUELTO.
 *
 * ------------------------------------------------------------------------
 * Qué problema resuelve
 * ------------------------------------------------------------------------
 *
 * Una cita cancelada desaparecía de la agenda y ahí se acababa todo. Nadie
 * volvía a mirar esa fila, y con ella se iba el dato que importa: que esa
 * persona quería hacerse algo concreto —una mesoterapia, un diagnóstico— y
 * dejó de venir. El centro lo pidió con esas palabras: avisarles a la semana,
 * nombrando el tratamiento que tenían, por si quieren otro día.
 *
 * ------------------------------------------------------------------------
 * Las cuatro condiciones, y por qué cada una
 * ------------------------------------------------------------------------
 *
 *   1. CANCELADA y con `cancelledAt` puesto. Lo segundo no sobra: las citas
 *      canceladas antes de que existiera esa columna no tienen fecha, y sin
 *      fecha no hay «hace siete días» que valga. Quedan fuera para siempre, y
 *      está bien: el día que esto se encendió no se le escribió a nadie por
 *      una cancelación de hace medio año.
 *
 *   2. Que hayan pasado los días. `REENGANCHE_DIAS`, siete por defecto.
 *
 *   3. Que NO se le haya avisado ya. Es lo que hace que esto sea un
 *      recordatorio y no una insistencia: una vez por cita y nunca más.
 *
 *   4. Y la que de verdad evita el ridículo: que esa persona NO tenga ninguna
 *      otra cita viva. Quien canceló el martes y agendó el miércoles no
 *      canceló nada en la práctica, y preguntarle si quiere reagendar lo que
 *      ya tiene agendado es la clase de mensaje que hace que un centro parezca
 *      un robot. Se mira por TELÉFONO y no por ficha porque media agenda del
 *      bot no tiene ficha creada: el teléfono es lo único que hay siempre.
 *
 * Devuelve lo mismo para los dos que lo usan —la tarea diaria que manda el
 * WhatsApp y la lista del panel— a propósito: si cada uno buscara por su
 * cuenta, el día que se cambie una condición una de las dos se queda vieja y
 * recepción llamaría a quien ya recibió el mensaje.
 */
export interface ParaReenganchar {
  citaId: string;
  nombre: string;
  telefono: string;
  tratamiento: string;
  /** Cuándo era la cita que canceló. */
  cuandoEra: Date;
  cancelledAt: Date;
  manageToken: string;
  /** La ficha, si la tiene. El panel la usa para abrirla de un clic. */
  pacienteId: string | null;
}

/** Hasta cuándo se mira hacia atrás. Más allá, el mensaje llega de un extraño. */
const NO_MAS_VIEJAS_QUE_DIAS = 60;

export async function paraReenganchar(ahora = new Date(), soloDe: Prisma.AppointmentWhereInput = {}): Promise<ParaReenganchar[]> {
  const UN_DIA = 86_400_000;
  const haceLosDias = new Date(ahora.getTime() - env.REENGANCHE_DIAS * UN_DIA);
  const elLimite = new Date(ahora.getTime() - NO_MAS_VIEJAS_QUE_DIAS * UN_DIA);

  const canceladas = await prisma.appointment.findMany({
    where: {
      ...soloDe,
      status: AppointmentStatus.CANCELADA,
      cancelledAt: { not: null, lte: haceLosDias, gte: elLimite },
      whatsappWinBackSentAt: null,
    },
    orderBy: { cancelledAt: 'asc' },
    select: {
      id: true,
      contactName: true,
      contactPhone: true,
      startsAt: true,
      cancelledAt: true,
      manageToken: true,
      patientId: true,
      service: { select: { name: true } },
    },
  });

  if (!canceladas.length) return [];

  /*
   * Quién tiene una cita viva, en UNA consulta y no una por paciente.
   *
   * Con cuatro canceladas da igual; el día que el centro lleve un año abierto
   * son cuatrocientas, y cuatrocientas consultas dentro de una tarea que corre
   * en Vercel es como se agota el tiempo de la función y no sale ningún aviso.
   */
  const telefonos = [...new Set(canceladas.map((c) => c.contactPhone))];
  const vivas = await prisma.appointment.findMany({
    where: {
      contactPhone: { in: telefonos },
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
    },
    select: { contactPhone: true },
  });
  const yaTieneCita = new Set(vivas.map((v) => v.contactPhone));

  /*
   * LA CANCELADA QUE ERA UNA COPIA (17/11). Una cita agendada dos veces (en el
   * panel y en el calendario) se arregla cancelando la copia; a la semana, esa
   * copia no puede disparar «vimos que canceló su cita»: la otra, la de verdad,
   * se hizo. Si ese mismo número tiene ese mismo día otra cita que NO se
   * canceló, la cancelada no cuenta.
   */
  const UN_DIA_MS = 86_400_000;
  const desdeCualquiera = new Date(Math.min(...canceladas.map((c) => c.startsAt.getTime())) - UN_DIA_MS);
  const hastaCualquiera = new Date(Math.max(...canceladas.map((c) => c.startsAt.getTime())) + UN_DIA_MS);
  const noCanceladas = await prisma.appointment.findMany({
    where: {
      contactPhone: { in: telefonos },
      status: { not: AppointmentStatus.CANCELADA },
      startsAt: { gte: desdeCualquiera, lte: hastaCualquiera },
    },
    select: { contactPhone: true, startsAt: true },
  });
  const eraUnaCopia = (c: { contactPhone: string; startsAt: Date }) =>
    noCanceladas.some(
      (o) => o.contactPhone === c.contactPhone && Math.abs(o.startsAt.getTime() - c.startsAt.getTime()) < UN_DIA_MS / 2,
    );

  /*
   * Y uno por persona: quien canceló tres citas el mismo día —pasa, cuando se
   * cancela un plan entero— recibe UN mensaje, no tres. Se queda la más
   * reciente, que es la que mejor representa lo que quería hacerse.
   *
   * Las otras se marcan igual cuando se manda, en la tarea: ver `jobs.ts`.
   */
  const porPersona = new Map<string, ParaReenganchar>();
  for (const cita of canceladas) {
    if (yaTieneCita.has(cita.contactPhone) || eraUnaCopia(cita)) continue;
    porPersona.set(cita.contactPhone, {
      citaId: cita.id,
      nombre: cita.contactName,
      telefono: cita.contactPhone,
      tratamiento: cita.service.name,
      cuandoEra: cita.startsAt,
      cancelledAt: cita.cancelledAt!,
      manageToken: cita.manageToken,
      pacienteId: cita.patientId,
    });
  }

  return [...porPersona.values()];
}

/**
 * Las otras citas canceladas de esa misma persona que también quedan avisadas.
 *
 * Si no se marcaran, mañana entraría la segunda de las tres que canceló y le
 * llegaría el mismo mensaje otra vez. «Una vez» quiere decir una vez por
 * persona, no una por fila.
 */
export function marcarAvisadas(telefono: string, cuando: Date) {
  return prisma.appointment.updateMany({
    where: {
      contactPhone: telefono,
      status: AppointmentStatus.CANCELADA,
      whatsappWinBackSentAt: null,
    },
    data: { whatsappWinBackSentAt: cuando },
  });
}
