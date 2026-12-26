import { conLinea, lineaDeLaCita, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { AppointmentStatus } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireAuth, route } from '@/server/http';
import { assertSlotIsFree } from '@/server/services/availability';
import { quitarMarcaPorMover } from '@/server/modules/agenda/cierres';
import { cancelByToken } from '@/server/modules/appointments/appointments.service';
import { esValoracionVirtual } from '@/lib/valoracionVirtual';
import { sendCitaVirtual, buildCitaVirtualText } from '@/server/services/whatsapp';
import { registrarRecordatorio } from '@/server/modules/whatsapp/salidaDelPanel';
import { env } from '@/server/config/env';
import { createLogger } from '@/server/lib/logger';

const log = createLogger('citas:estado');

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
      contactName: true,
      meetLink: true,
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

  /*
   * LA VIRTUAL, AL CONFIRMARLA (23/12): ya pagó y recepción vio el
   * comprobante, así que ahora sí le llega el enlace de Meet. Nunca tumba el
   * cambio de estado: si el WhatsApp falla, la cita queda confirmada igual y se
   * avisa en la respuesta.
   */
  let enlaceEnviado: boolean | null = null;
  if (
    status === AppointmentStatus.CONFIRMADA &&
    cita.status === AppointmentStatus.PENDIENTE &&
    cita.meetLink &&
    esValoracionVirtual(cita.service.name)
  ) {
    const datos = {
      contactName: cita.contactName,
      contactPhone: cita.contactPhone,
      serviceName: cita.service.name,
      startsAt: cita.startsAt,
      manageToken: cita.manageToken ?? '',
      meetLink: cita.meetLink,
    };
    /* Por el WhatsApp del médico de la cita (26/12). */
    const linea = await lineaDeLaCita(params.id);
    const envio = await conLinea(linea, () => sendCitaVirtual(datos)).catch((fallo: unknown) => {
      log.warn('no salió el enlace de la cita virtual', { cita: params.id, fallo: String(fallo).slice(0, 160) });
      return { sent: false as const, messageId: undefined };
    });
    enlaceEnviado = envio.sent;
    if (envio.sent) {
      await registrarRecordatorio({
        telefono: cita.contactPhone,
        toPhoneId: linea.phoneId || phoneIdActual(),
        texto: buildCitaVirtualText(datos),
        messageId: envio.messageId ?? null,
        citaId: params.id,
        ahora: new Date(),
        origen: 'valoracion-virtual',
      }).catch(() => {});
    }
  }

  /* Cancelada, atendida o perdida: ya no está «por mover» (ver `doctora.ts`). */
  if (!VIVAS.includes(status)) await quitarMarcaPorMover(params.id);

  return enlaceEnviado === null ? actualizada : { ...actualizada, enlaceEnviado };
});
