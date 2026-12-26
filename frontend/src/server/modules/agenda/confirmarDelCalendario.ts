import { conLinea, lineaDelMedico, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { AppointmentStatus } from '@prisma/client';
import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { createLogger } from '@/server/lib/logger';
import { NOTA_DEL_CALENDARIO } from '@/lib/citaDelCalendario';
import {
  buildConfirmationText,
  buildValoracionVirtualText,
  sendAppointmentConfirmation,
  sendValoracionVirtual,
} from '@/server/services/whatsapp';
import { esValoracionVirtual } from '@/lib/valoracionVirtual';
import { registrarRecordatorio } from '@/server/modules/whatsapp/salidaDelPanel';
import { marcasPorMover } from './cierres';
import { citasEnFestivoSinRecordatorio } from './festivosMarcas';
import { horaFueraDeAtencion } from '@/server/services/importarCalendario';

const log = createLogger('confirmar-calendario');

/**
 * LA CONFIRMACIÓN DE LAS CITAS QUE SE ANOTARON EN GOOGLE CALENDAR (11/11).
 *
 * Una cita agendada desde el panel, la web o el bot le manda al paciente la
 * confirmación en el acto (`createBooking`). Las que se escriben en el
 * calendario («Cita: …») entran solas cada hora, pero NO mandaban nada:
 * (nombre) Ramos se agendó el 16/10 para el 20/11 y en un mes no recibió ni un
 * mensaje, hasta que escribió preguntando «¿para cuándo es mi cita?». El
 * dueño: «que cuando las citas vengan desde el calendario se les envíe una
 * confirmación, como si las hubieran hecho desde el sistema, y luego el
 * recordatorio normal».
 *
 * Así que en cada pasada del calendario (solo de día, ver la ruta del cron)
 * se manda la confirmación —la misma plantilla que al agendar— a las citas
 * traídas del calendario que todavía no la tienen. La marca es la misma
 * columna que usa `createBooking` (`whatsappConfirmationSentAt`), y se pone
 * ANTES de mandar: dos pasadas cruzadas no le mandan dos. Si Meta no la
 * acepta, se quita y la pasada siguiente lo reintenta, hasta tres veces.
 *
 * Quedan fuera: las que ya pasaron, las que ya tienen recordatorio (ese ya
 * le dijo todo), las que no tienen teléfono, las que están por reprogramar
 * (día cerrado o festivo), las canceladas y las de una hora en que no se
 * atiende (una «2:00» que era de la tarde), hasta que la corrijan.
 */

/** Cuántas por pasada: la primera vez sale el atraso de semanas; no de golpe. */
const POR_PASADA = 25;
const INTENTOS = 3;
const PREFIJO_FALLOS = 'calendario:confirmacion-fallos:';

export async function confirmarCitasDelCalendario(ahora = new Date()): Promise<string> {
  const candidatas = await prisma.appointment.findMany({
    where: {
      message: { startsWith: NOTA_DEL_CALENDARIO },
      whatsappConfirmationSentAt: null,
      whatsappReminderSentAt: null,
      startsAt: { gt: ahora },
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
      NOT: { contactPhone: '' },
    },
    orderBy: { startsAt: 'asc' },
    take: POR_PASADA * 2,
    include: { service: { select: { name: true, professionalId: true } } },
  });
  if (!candidatas.length) return 'ninguna por confirmar';

  const [porMover, enFestivo, fallos] = await Promise.all([
    marcasPorMover(candidatas.map((c) => c.id)).catch(() => new Map<string, unknown>()),
    citasEnFestivoSinRecordatorio(candidatas).catch(() => new Set<string>()),
    prisma.setting
      .findMany({ where: { key: { in: candidatas.map((c) => `${PREFIJO_FALLOS}${c.id}`) } } })
      .then((filas) => new Map(filas.map((f) => [f.key.slice(PREFIJO_FALLOS.length), Number(f.value) || 0])))
      .catch(() => new Map<string, number>()),
  ]);

  let enviadas = 0;
  let intentadas = 0;
  for (const cita of candidatas) {
    if (intentadas >= POR_PASADA) break;
    if (porMover.has(cita.id) || enFestivo.has(cita.id)) continue;
    /* A las 2:00 a. m. no hay citas: la hora está mal escrita y la confirmación espera (12/11, (nombre)). */
    if (horaFueraDeAtencion(cita.startsAt)) continue;
    if ((fallos.get(cita.id) ?? 0) >= INTENTOS) continue;

    const marca = new Date();
    const { count } = await prisma.appointment.updateMany({
      where: { id: cita.id, whatsappConfirmationSentAt: null },
      data: { whatsappConfirmationSentAt: marca },
    });
    if (count !== 1) continue;
    intentadas += 1;

    const datos = {
      contactName: cita.contactName,
      contactPhone: cita.contactPhone,
      serviceName: cita.service.name,
      startsAt: cita.startsAt,
      manageToken: cita.manageToken,
    };
    /* La valoración virtual lleva sus instrucciones, no «lo esperamos en la sede» (13/11). */
    const virtual = esValoracionVirtual(cita.service.name);
    /* Por el WhatsApp del médico de la cita (26/12). */
    const linea = await lineaDelMedico(cita.service.professionalId);
    const envio = await conLinea(linea, () => (virtual ? sendValoracionVirtual(datos) : sendAppointmentConfirmation(datos))).catch((fallo: unknown) => ({
      sent: false,
      reason: String(fallo).slice(0, 160),
      messageId: undefined,
    }));

    if (!envio.sent) {
      log.warn('no salió la confirmación de una cita del calendario', { cita: cita.id, razon: envio.reason });
      await prisma.appointment
        .updateMany({ where: { id: cita.id, whatsappConfirmationSentAt: marca }, data: { whatsappConfirmationSentAt: null } })
        .catch(() => {});
      const veces = String((fallos.get(cita.id) ?? 0) + 1);
      await prisma.setting
        .upsert({
          where: { key: `${PREFIJO_FALLOS}${cita.id}` },
          create: { key: `${PREFIJO_FALLOS}${cita.id}`, value: veces },
          update: { value: veces },
        })
        .catch(() => {});
      continue;
    }

    await registrarRecordatorio({
      telefono: cita.contactPhone,
      toPhoneId: linea.phoneId || phoneIdActual(),
      texto: virtual ? buildValoracionVirtualText(datos) : buildConfirmationText(datos),
      messageId: envio.messageId ?? null,
      citaId: cita.id,
      ahora: marca,
      origen: virtual ? 'valoracion-virtual' : 'confirmacion',
    });
    enviadas += 1;
  }

  return `confirmaciones de citas del calendario: ${enviadas}/${intentadas}`;
}
