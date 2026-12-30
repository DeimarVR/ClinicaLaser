import { conLinea, lineaDeLaCita, lineaDelMedico, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { marcasPorMover } from '@/server/modules/agenda/cierres';
import { AppointmentStatus } from '@prisma/client';
import { prisma } from './lib/prisma';
import { createLogger } from './lib/logger';
import { ventanaDeManana } from './lib/datetime';
import { env } from './config/env';
import { refreshAccessToken, syncPosts } from './services/instagram';
import {
  buildReminderText,
  buildWinBackText,
  sendAppointmentReminder,
  buildCitaVirtualText,
  sendWinBack,
} from './services/whatsapp';
import { registrarRecordatorio } from './modules/whatsapp/salidaDelPanel';
import { marcarAvisadas, paraReenganchar } from './modules/appointments/reenganche.service';
import { horaFueraDeAtencion, importarSiSePuede } from './services/importarCalendario';
import { avisarCitasEnFestivo } from './modules/agenda/festivos';
import { avisarCitasEnBloqueo } from './modules/agenda/citasEnBloqueo';
import { citasEnFestivoSinRecordatorio } from './modules/agenda/festivosMarcas';
import { sobraElRecordatorio } from './modules/appointments/recordatorioDeMas';
import { unirLasRepetidas } from './modules/patients/unir.service';
import { tandaDelDia } from './modules/pacientesAnteriores/campana.service';

const log = createLogger('cron');

/**
 * Renovación del token de Instagram.
 *
 * Este es el trabajo que evita que el feed "se caiga" cada 60 días. La función
 * decide sola si toca renovar, así que correrla a diario es barato y seguro.
 */
export async function runInstagramTokenRefresh(): Promise<string> {
  const result = await refreshAccessToken();
  return result.refreshed
    ? `token renovado hasta ${result.expiresAt?.toISOString()}`
    : `token sin cambios: ${result.reason}`;
}

export async function runInstagramSync(): Promise<string> {
  const result = await syncPosts(12);
  return result.message;
}

/**
 * Recordatorio por WhatsApp a los pacientes con cita al día siguiente.
 *
 * Es idempotente por diseño: solo toma las citas con `whatsappReminderSentAt`
 * en nulo y sella la marca al enviar. Vercel avisa de que una tarea puede
 * ejecutarse dos veces o ninguna, así que esto importa: si se repite, no
 * duplica mensajes; si se salta un día, al siguiente recupera lo pendiente.
 */
export async function runAppointmentReminders(): Promise<string> {
  // El día de mañana en el calendario de la clínica. NO «dentro de 24 horas»:
  // ver `ventanaDeManana`, que es la misma que usa la pantalla del panel.
  const { desde, hasta } = ventanaDeManana(env.CLINIC_TIMEZONE);
  const appointments = await prisma.appointment.findMany({
    where: {
      startsAt: { gte: desde, lt: hasta },
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
      whatsappReminderSentAt: null,
    },
    include: { service: true },
  });

  if (appointments.length === 0) return 'sin recordatorios pendientes';

  /*
   * Las citas de un día que la doctora cerró NO llevan recordatorio: al
   * paciente ya se le escribió que esa cita se pasa a otro día, y un «le
   * recordamos su cita de mañana» encima lo haría venir a una cita que no hay.
   */
  const porMover = await marcasPorMover(appointments.map((a) => a.id)).catch(
    () => new Map<string, unknown>(),
  );
  /*
   * Ni las de un FESTIVO (31/10): ese día no se atiende. Las que el equipo
   * agendó a propósito en uno sí lo llevan (ver `festivosMarcas.ts`).
   */
  const enFestivo = await citasEnFestivoSinRecordatorio(appointments).catch(() => new Set<string>());

  let sent = 0;
  for (const appointment of appointments) {
    if (porMover.has(appointment.id) || enFestivo.has(appointment.id)) continue;
    /* Ni a las 2:00 a. m.: es una hora mal escrita en el calendario (12/11, (nombre)). Sale en el panel como pendiente. */
    if (horaFueraDeAtencion(appointment.startsAt)) continue;
    /* Ni a quien hoy recibió la confirmación y ya dijo que viene (18/11, (nombre)): ver `sobraElRecordatorio`. */
    if (sobraElRecordatorio(appointment, env.CLINIC_TIMEZONE)) continue;
    /*
     * SE APARTA ANTES DE MANDAR (6/11). Ahora esto corre también en la pasada
     * de cada hora, y la de las 9 a. m. cae en la misma hora que la tarea
     * diaria: las dos podían leer la cita sin marca y mandarle dos veces el
     * mismo recordatorio. Solo la que logra poner la marca la manda; si el
     * envío falla, la marca se quita y la pasada siguiente lo reintenta.
     */
    const apartada = new Date();
    const { count } = await prisma.appointment.updateMany({
      where: { id: appointment.id, whatsappReminderSentAt: null },
      data: { whatsappReminderSentAt: apartada },
    });
    if (count !== 1) continue;
    /* Por el WhatsApp del médico de la cita (26/12). */
    const linea = await lineaDelMedico(appointment.service.professionalId);
    const result = await conLinea(linea, () => sendAppointmentReminder({
      contactName: appointment.contactName,
      contactPhone: appointment.contactPhone,
      serviceName: appointment.service.name,
      startsAt: appointment.startsAt,
      manageToken: appointment.manageToken,
      /* La virtual: la víspera le llega otra vez el enlace de Meet (23/12). */
      meetLink: appointment.meetLink,
    })).catch((fallo: unknown) => ({ sent: false, reason: String(fallo).slice(0, 160), messageId: undefined }));

    if (!result.sent) {
      log.warn('no salió el recordatorio: se reintenta en la próxima pasada', {
        cita: appointment.id,
        razon: result.reason,
      });
      await prisma.appointment
        .updateMany({
          where: { id: appointment.id, whatsappReminderSentAt: apartada },
          data: { whatsappReminderSentAt: null },
        })
        .catch(() => {});
    }
    if (result.sent) {
      const ahora = apartada;

      /*
       * Y el recordatorio queda escrito en la conversación.
       *
       * Esto es lo que convierte el recordatorio en una conversación en vez de
       * en un mensaje suelto: cuando el paciente conteste «sí», el bot verá a
       * qué contesta. Sin esta fila recibía un «sí» que llegaba de la nada.
       *
       * Va DESPUÉS de sellar la marca y no antes: si la fila fallara, el
       * recordatorio no se repite mañana —el paciente ya lo tiene— y lo único
       * que se pierde es el contexto. Al revés, un fallo aquí dejaría la cita
       * sin sellar y mañana recibiría el mismo recordatorio otra vez.
       *
       * Se guarda el texto que escribe `buildReminderText`, que es nuestra
       * versión legible de lo que Meta compuso con la plantilla. No es carácter
       * por carácter lo que leyó el paciente, y da igual para lo que sirve:
       * decir de qué cita se está hablando.
       */
      await registrarRecordatorio({
        telefono: appointment.contactPhone,
        toPhoneId: linea.phoneId || phoneIdActual(),
        texto: (appointment.meetLink ? buildCitaVirtualText : buildReminderText)({
          contactName: appointment.contactName,
          contactPhone: appointment.contactPhone,
          serviceName: appointment.service.name,
          startsAt: appointment.startsAt,
          manageToken: appointment.manageToken,
          meetLink: appointment.meetLink,
        }),
        messageId: result.messageId ?? null,
        citaId: appointment.id,
        ahora,
      });

      sent += 1;
    }
  }

  return `recordatorios enviados: ${sent}/${appointments.length}`;
}

/**
 * EL AVISO A QUIEN CANCELÓ Y NO VOLVIÓ, a los siete días y una sola vez.
 *
 * Quién entra y por qué lo decide `paraReenganchar`, que es el mismo sitio del
 * que lee la lista del panel: dos consultas distintas para la misma pregunta
 * acaban en recepción llamando a quien ya recibió el mensaje.
 *
 * Aquí solo se decide qué hacer con cada uno, y hay dos caminos:
 *
 *   · CON plantilla aprobada en Meta (`WHATSAPP_TEMPLATE_REENGANCHE`): sale el
 *     WhatsApp y la cita queda marcada. Marcada SOLO si salió: si Meta lo
 *     rechaza y se marcara igual, esa persona se quedaría sin aviso y sin
 *     aparecer en la lista del panel, que es el peor de los dos fallos
 *     posibles —desaparece de los dos sitios a la vez—.
 *
 *   · SIN plantilla: no se manda nada y NO se marca nada. Siguen saliendo en
 *     el panel, que es donde recepción los ve y los llama. Esto no es un
 *     apaño temporal: es lo que hace que la función sirva desde el primer día
 *     sin esperar a que Meta apruebe una plantilla nueva.
 *
 * Se marcan TODAS las canceladas de esa persona, no solo la que se nombró en
 * el mensaje: quien canceló tres citas de un plan recibe un mensaje, no tres.
 */
export async function runWinBack(): Promise<string> {
  const candidatos = await paraReenganchar();
  if (candidatos.length === 0) return 'nadie por reenganchar';

  if (!env.WHATSAPP_TEMPLATE_REENGANCHE) {
    return `${candidatos.length} por reenganchar, en el panel: sin plantilla aprobada no se manda`;
  }

  let enviados = 0;
  for (const quien of candidatos) {
    const linea = await lineaDeLaCita(quien.citaId);
    const salida = await conLinea(linea, () =>
      sendWinBack({
        contactName: quien.nombre,
        contactPhone: quien.telefono,
        serviceName: quien.tratamiento,
        startsAt: quien.cuandoEra,
        manageToken: quien.manageToken,
      }),
    );

    if (!salida.sent) {
      log.warn('no se pudo mandar el reenganche', { cita: quien.citaId, razon: salida.reason });
      continue;
    }

    const ahora = new Date();
    await marcarAvisadas(quien.telefono, ahora);
    /*
     * Y queda escrito en la conversación, igual que el recordatorio: cuando la
     * persona conteste «sí, cuándo hay», el bot tiene que ver a qué contesta.
     * Sin la fila, recibe un «sí» que llega de la nada.
     */
    await registrarRecordatorio({
      telefono: quien.telefono,
      toPhoneId: linea.phoneId || phoneIdActual(),
      texto: buildWinBackText({ contactName: quien.nombre, serviceName: quien.tratamiento }),
      messageId: salida.messageId ?? null,
      citaId: quien.citaId,
      ahora,
      origen: 'reenganche',
    });
    enviados += 1;
  }

  return `reenganches enviados: ${enviados}/${candidatos.length}`;
}

/**
 * Las tres tareas, en una sola pasada diaria.
 *
 * Van juntas porque el plan Hobby de Vercel solo admite una ejecución al día
 * por tarea y un número muy corto de tareas; separarlas en tres no cabría.
 * En Pro se pueden partir y darle al feed una cadencia horaria como tenía con
 * node-cron.
 *
 * Cada tarea se aísla: que Instagram falle no puede impedir que salgan los
 * recordatorios de las citas de mañana.
 */
export async function runDailyJobs(): Promise<Record<string, string>> {
  const salida: Record<string, string> = {};

  for (const [nombre, tarea] of [
    ['instagramToken', runInstagramTokenRefresh],
    ['instagramSync', runInstagramSync],
    // Va ANTES de los recordatorios a propósito: una cita anotada ayer en el
    // calendario sin señal tiene que existir en el sistema antes de que se
    // decida a quién avisarle mañana.
    ['importarCalendario', importarSiSePuede],
    // Antes de los recordatorios: una cita en festivo queda marcada por mover.
    ['festivos', () => avisarCitasEnFestivo()],
    // Igual con las que quedaron dentro de un bloqueo de la agenda (30/12).
    ['citasEnBloqueo', () => avisarCitasEnBloqueo()],
    ['recordatorios', runAppointmentReminders],
    /*
     * El reenganche va el ÚLTIMO de todos, y el orden importa: los
     * recordatorios son de una cita que es mañana y no pueden quedarse sin
     * mandar porque esto se demore o falle. Lo de aquí puede esperar a
     * mañana sin que nadie se quede plantado.
     */
    ['reenganche', runWinBack],
    /* Las fichas repetidas del mismo celular, unidas solas (24/11, ver `unirLasRepetidas`). */
    ['fichasRepetidas', async () => `unidas ${(await unirLasRepetidas(100)).unidas}`],
    /*
     * El saludo a los pacientes anteriores de la doctora, de últimas: es lo
     * único de la lista que puede esperar a mañana sin que nadie pierda nada.
     * La tarea corre a las 9 a. m. de Pasto, buena hora para que contesten.
     */
    ['pacientesAnteriores', tandaDelDia],
  ] as const) {
    try {
      salida[nombre] = await tarea();
    } catch (error) {
      log.error(`La tarea "${nombre}" falló`, error);
      salida[nombre] = `error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  return salida;
}
