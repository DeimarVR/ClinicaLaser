import { conLinea, lineaDeLaCita, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { AppointmentStatus } from '@prisma/client';
import { z } from 'zod';
import { env, whatsappConfigured } from '@/server/config/env';
import { HttpError } from '@/server/lib/httpError';
import { formatLongEs, ventanaDeManana } from '@/server/lib/datetime';
import { prisma } from '@/server/lib/prisma';
import { body, requireAuth, route } from '@/server/http';
import { sendTemplate } from '@/server/services/whatsapp';
import { textoDeLaPlantilla } from '@/lib/avisosDeCita';
import { registrarRecordatorio } from '@/server/modules/whatsapp/salidaDelPanel';
import { primerNombre } from '@/lib/mensajesCita';
import { marcasPorMover } from '@/server/modules/agenda/cierres';
import { citasEnFestivoSinRecordatorio } from '@/server/modules/agenda/festivosMarcas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const marcaSchema = z.object({ enviado: z.boolean() });

/** Marca a mano que el recordatorio ya se mandó (lo usa la lista de mañana). */
export const PATCH = route<{ params: { id: string } }>(async (req, { params }) => {
  requireAuth(req);
  const { enviado } = await body(req, marcaSchema);

  const cita = await prisma.appointment.update({
    where: { id: params.id },
    data: { whatsappReminderSentAt: enviado ? new Date() : null },
    select: { id: true, whatsappReminderSentAt: true },
  });

  return cita;
});

/** Un segundo clic no manda dos recordatorios iguales. */
const ENTRE_ENVIOS_MS = 2 * 60_000;

/**
 * EL BOT LE PIDE AL PACIENTE QUE CONFIRME SU CITA, desde la agenda.
 *
 * El botón de la lista de citas abría el WhatsApp de quien estuviera en el
 * computador, con el texto escrito: lo mandaba esa persona desde SU número, y
 * la respuesta del paciente («sí, voy») le llegaba a ella y no al bot. Ahora lo
 * manda el número del centro, queda en la conversación del panel, y el «sí» lo
 * recoge el bot y confirma ESA cita (ver `citaDelUltimoAviso`).
 *
 * Qué plantilla, por orden:
 *   1. la de «confirmar asistencia», si está aprobada: sirve para cualquier día;
 *   2. si la cita es MAÑANA, el recordatorio (dice «tu cita de mañana»: otro
 *      día sería mentira);
 *   3. si no, la confirmación de la cita, con su fecha y hora.
 *
 * Solo con plantilla: fuera de las 24 h, que es lo normal en un aviso, Meta no
 * entrega texto libre. Mejor decirlo que «mandarlo» y que no llegue.
 */
export const POST = route<{ params: { id: string } }>(async (req, { params }) => {
  requireAuth(req);

  if (!whatsappConfigured) {
    throw HttpError.serviceUnavailable('El WhatsApp del centro no está configurado en el panel.');
  }

  const cita = await prisma.appointment.findUnique({
    where: { id: params.id },
    include: { service: { select: { name: true } } },
  });
  if (!cita) throw HttpError.notFound('Esa cita ya no existe.');
  if (cita.status !== AppointmentStatus.PENDIENTE && cita.status !== AppointmentStatus.CONFIRMADA) {
    throw HttpError.unprocessable('Esa cita ya no está vigente: no hay nada que confirmar.');
  }
  if (cita.startsAt.getTime() <= Date.now()) {
    throw HttpError.unprocessable('Esa cita ya pasó.');
  }
  if (cita.whatsappReminderSentAt && Date.now() - cita.whatsappReminderSentAt.getTime() < ENTRE_ENVIOS_MS) {
    throw HttpError.conflict('Ya se le mandó hace un momento. Espera a ver si contesta.');
  }
  /*
   * Una cita POR REPROGRAMAR no se confirma (3/11): al paciente se le pidió
   * escoger otro día porque ese no se atiende, y un «confirme su cita del 5»
   * encima lo haría venir. Lo mismo el recordatorio automático (`jobs.ts`).
   */
  if ((await marcasPorMover([cita.id])).has(cita.id)) {
    throw HttpError.conflict(
      'Esa cita está por reprogramar: al paciente ya se le pidió escoger otro día. Muévela cuando conteste.',
    );
  }
  if ((await citasEnFestivoSinRecordatorio([cita])).has(cita.id)) {
    throw HttpError.conflict('Esa cita cae en un día festivo y el centro no atiende. Muévela a otro día.');
  }

  const { desde, hasta } = ventanaDeManana(env.CLINIC_TIMEZONE);
  const esManana = cita.startsAt >= desde && cita.startsAt < hasta;
  const eleccion: { tipo: 'confirmar-asistencia' | 'recordatorio' | 'confirmacion'; plantilla?: string } =
    env.WHATSAPP_TEMPLATE_CONFIRMAR_ASISTENCIA
      ? { tipo: 'confirmar-asistencia', plantilla: env.WHATSAPP_TEMPLATE_CONFIRMAR_ASISTENCIA }
      : esManana
        ? { tipo: 'recordatorio', plantilla: env.WHATSAPP_TEMPLATE_REMINDER }
        : { tipo: 'confirmacion', plantilla: env.WHATSAPP_TEMPLATE_CONFIRMATION };
  if (!eleccion.plantilla) {
    throw HttpError.serviceUnavailable(
      `Falta configurar la plantilla de ${eleccion.tipo === 'recordatorio' ? 'recordatorio' : 'confirmación'} ` +
        'en Vercel. Sin ella Meta no entrega el mensaje a quien no ha escrito en las últimas 24 horas.',
    );
  }

  const variables = [
    primerNombre(cita.contactName),
    cita.service.name,
    formatLongEs(cita.startsAt, env.CLINIC_TIMEZONE),
  ];
  /*
   * Se aparta antes de mandar (6/11): el recordatorio automático ahora corre
   * cada hora, y un clic justo mientras pasa le mandaría dos. Si el envío
   * falla, la cita vuelve a quedar como estaba.
   */
  const ahora = new Date();
  const { count } = await prisma.appointment.updateMany({
    where: { id: cita.id, whatsappReminderSentAt: cita.whatsappReminderSentAt },
    data: { whatsappReminderSentAt: ahora },
  });
  if (count !== 1) throw HttpError.conflict('Se le acaba de mandar. Espera a ver si contesta.');
  const devolver = () =>
    prisma.appointment
      .updateMany({ where: { id: cita.id, whatsappReminderSentAt: ahora }, data: { whatsappReminderSentAt: cita.whatsappReminderSentAt } })
      .catch(() => {});
  /* Por el WhatsApp del médico de la cita (26/12). */
  const linea = await lineaDeLaCita(cita.id);
  const plantilla = eleccion.plantilla;
  const envio = await conLinea(linea, () =>
    sendTemplate(cita.contactPhone, plantilla, variables, { sufijoDelBoton: cita.manageToken }),
  ).catch(async (fallo: unknown) => {
    await devolver();
    throw fallo;
  });
  if (!envio.sent) {
    await devolver();
    throw new HttpError(502, `Meta no aceptó el mensaje: ${envio.reason}`, 'plantilla_rechazada');
  }

  // En la conversación: ahí se ve si Meta lo entregó, y el bot sabe a qué contesta el «sí».
  await registrarRecordatorio({
    telefono: cita.contactPhone,
    toPhoneId: linea.phoneId || phoneIdActual(),
    texto:
      textoDeLaPlantilla(eleccion.tipo, {
        nombre: variables[0],
        servicio: variables[1],
        cuando: variables[2],
      }) ?? variables.join(' · '),
    messageId: envio.messageId ?? null,
    citaId: cita.id,
    ahora,
    origen: eleccion.tipo,
  });

  return { ok: true, enviadoEn: ahora, telefono: cita.contactPhone, tipo: eleccion.tipo };
});
