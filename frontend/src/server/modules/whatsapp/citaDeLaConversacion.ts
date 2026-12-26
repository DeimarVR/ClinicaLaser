import { filtroDeLinea } from './lineas';
import { AppointmentSource } from '@prisma/client';
import { z } from 'zod';
import { esNuestra } from '@/lib/conversacionWhatsapp';
import { env } from '@/server/config/env';
import { parseZonedDateTime } from '@/server/lib/datetime';
import { HttpError } from '@/server/lib/httpError';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { createBooking } from '@/server/modules/appointments/appointments.service';

const log = createLogger('whatsapp-cita');

/**
 * Agendar una cita desde la conversación de WhatsApp, antes de contestarle.
 *
 * POR QUÉ EXISTE ESTO. Los tres botones de «Contestar desde el panel» escriben
 * el mensaje con huecos cuando la conversación no tiene cita
 * —`[DÍA Y HORA DE LA CITA]`, `[TRATAMIENTO]`…— y recepción los rellenaba a
 * mano. Rellenarlos a mano escribe el texto pero NO crea nada: el paciente
 * recibía «su cita es el martes a las 10» y en la agenda de la doctora no había
 * ninguna cita el martes a las 10. Ese es exactamente el fallo que este archivo
 * viene a cerrar: si recepción elige una hora, la cita se CREA.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * EL ORDEN ES LA MITAD DEL DISEÑO, y va en el servidor a propósito.
 *
 * Primero se crea la cita, y solo si queda creada se manda el mensaje. Al
 * revés —mandar y luego agendar— el peor caso es que la cita falle (el horario
 * se cerró, alguien se adelantó, se cayó la base) con la hora ya prometida por
 * WhatsApp. Un WhatsApp no se puede retirar; una cita que no se creó se vuelve
 * a intentar.
 *
 * Y está AQUÍ, en el servidor, y no encadenado en el navegador llamando a
 * `POST /api/appointments` y después al envío. Tres motivos, y el tercero es el
 * que decide:
 *
 *   1. Un orden que vive en el navegador se rompe con un `await` mal puesto y
 *      nadie se entera hasta que un paciente recibe una hora que no existe.
 *      Puesto aquí, no hay forma de invertirlo desde fuera.
 *
 *   2. Así se puede probar. El orden es lo único que de verdad hay que
 *      garantizar, y en el navegador no hay prueba que lo compruebe.
 *
 *   3. `POST /api/appointments` MANDA EL MENSAJE AUTOMÁTICO de confirmación:
 *      no pasa `avisarAlPaciente`, así que vale `true` por defecto. Usarla aquí
 *      le habría llegado al paciente DOS mensajes seguidos diciendo lo mismo
 *      con palabras distintas —el automático y el que acaba de escribir
 *      recepción—, que es el mismo problema que el bot ya documenta en
 *      `avisarAlPaciente`. Hay que apagarlo, y esa ruta no tiene por dónde.
 *
 * Lo que NO se reimplementa es la creación: se llama a `createBooking`, el
 * mismo servicio que usan esa ruta, la reserva pública y el bot. Por ahí pasan
 * la comprobación de solapes (`assertSlotIsFree`), el `manageToken`, el evento
 * de Google Calendar y el estado PENDIENTE que enciende la campana del panel.
 * Un `prisma.appointment.create` suelto se habría saltado los cuatro.
 */

/**
 * Los datos de la cita que manda la pantalla.
 *
 * La fecha va PARTIDA en `fecha` + `hora`, en hora de la clínica, igual que en
 * `POST /api/appointments` y por el mismo motivo: si el navegador construyera
 * el instante con `new Date('2026-09-01T09:30')` usaría SU zona, y basta un
 * portátil con la zona mal puesta —o a alguien revisando el panel de viaje—
 * para que la cita quede corrida respecto de lo que dice el mensaje.
 */
export const citaDeLaConversacionSchema = z.object({
  serviceId: z.string().min(1, 'Elige el tratamiento'),
  contactName: z.string().trim().min(2, 'Escribe el nombre del paciente'),
  /**
   * EL TELÉFONO ES OBLIGATORIO, Y AQUÍ ESTÁ EL PORQUÉ.
   *
   * La mitad de estas conversaciones no tienen número: Meta manda un BSUID
   * («CO.1349…») en vez del teléfono y el `GET` lo dice con `esBsuid: true` y
   * `telefonoReal: null`. La tentación es dejar la cita sin teléfono, o meter
   * el BSUID en el campo. Las dos están descartadas, y no por gusto:
   *
   *   · `Appointment.contactPhone` es `String` NO NULO en el schema, así que
   *     una cita sin teléfono no se puede ni guardar. No es una regla que se
   *     pueda relajar desde aquí: cambiarla es una migración, y el schema está
   *     fuera de este cambio.
   *
   *   · El BSUID no es un teléfono. Metido en esa columna se convierte en un
   *     número de aspecto creíble que recepción puede copiar y marcar, y en un
   *     `wa.me` roto — es literalmente el bug que esta pantalla acabó de
   *     arreglar («+1145287538227545»). Y `normalizePhone` lo dejaría pasar:
   *     «CO.1349…» tiene dígitos de sobra.
   *
   * Así que cuando no hay número, se PIDE. La pantalla lo rellena solo con el
   * teléfono de la conversación cuando lo hay, o con el de la ficha del
   * paciente que se eligió en el buscador, y solo queda vacío cuando no
   * tenemos ninguno de los dos: ahí hay que preguntárselo al paciente por el
   * propio chat. Sin él no se agenda, y la pantalla lo dice en vez de agendar
   * una cita a la que nadie puede llamar.
   */
  contactPhone: z
    .string()
    .trim()
    .min(7, 'Hace falta un teléfono para agendar: pídeselo por el chat'),
  contactEmail: z.string().email('Ese correo no es válido').optional().or(z.literal('')),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Elige la fecha de la cita'),
  hora: z.string().regex(/^\d{2}:\d{2}$/, 'Elige la hora de la cita'),
  /** La ficha del paciente, si recepción eligió una del buscador. */
  patientId: z.string().min(1).optional(),
});

export type CitaDeLaConversacion = z.infer<typeof citaDeLaConversacionSchema>;

/**
 * Crea la cita y devuelve su id.
 *
 * Lanza —y no devuelve un fallo blando— a propósito: quien llama tiene que
 * parar. Todo lo que puede salir mal aquí es algo que el mostrador puede
 * entender y arreglar, y `createBooking` y `assertSlotIsFree` ya traen el
 * mensaje escrito para una persona («ese horario ya está ocupado», «ese día no
 * hay atención»). Se dejan subir tal cual en vez de traducirlos a «no se pudo
 * agendar», que no dice qué hacer.
 */
export async function crearCitaDeLaConversacion(
  datos: CitaDeLaConversacion,
): Promise<{ id: string; startsAt: Date }> {
  let startsAt: Date;
  try {
    startsAt = parseZonedDateTime(datos.fecha, datos.hora, env.CLINIC_TIMEZONE);
  } catch {
    throw HttpError.badRequest('La fecha y la hora de la cita no son válidas');
  }

  const reserva = await createBooking({
    serviceId: datos.serviceId,
    contactName: datos.contactName,
    contactPhone: datos.contactPhone,
    contactEmail: datos.contactEmail || undefined,
    patientId: datos.patientId,
    startsAt,
    /*
     * De dónde salió: WHATSAPP, igual que las del bot. La agenda la pinta y
     * `source` es lo único que después permite saber cuántas citas entran por
     * el chat, que es el número con el que el dueño decide si esto sirve.
     * PRESENCIAL sería mentira: el paciente no está en el mostrador.
     */
    source: AppointmentSource.WHATSAPP,
    /*
     * `desdeElPanel: true`, como el alta de cita del panel y por el mismo
     * motivo: quien agenda trabaja en el centro y puede poner una cita para
     * dentro de un rato o fuera del horario publicado. El cruce con otra cita
     * se sigue comprobando igual, que es lo único que de verdad importa.
     *
     * Y hay un motivo más fuerte que la comodidad: la grilla de horas de esta
     * pantalla es `SelectorHueco`, que consulta `/api/availability`, y esa ruta
     * también pide los huecos `desdeElPanel`. Con `false` aquí, la grilla
     * ofrecería horas que la creación rechazaría — recepción elegiría una hora
     * verde y el sistema le diría que no.
     */
    desdeElPanel: true,
    /*
     * NO se manda el mensaje automático de confirmación. La conversación está
     * abierta y lo siguiente que pasa es que sale el texto que escribió
     * recepción, a ese mismo chat. Con el aviso puesto, al paciente le llegan
     * dos mensajes seguidos sobre la misma cita redactados distinto, y el
     * segundo se lee como si fuera otra cita. Es la misma decisión que toma el
     * bot cuando agenda dentro de una conversación de WhatsApp.
     */
    avisarAlPaciente: false,
  });

  log.info('cita creada desde la conversación de WhatsApp', {
    cita: reserva.appointment.id,
    estado: reserva.appointment.status,
  });

  return { id: reserva.appointment.id, startsAt: reserva.appointment.startsAt };
}

/**
 * Engancha la cita a la conversación, como lo hace el bot.
 *
 * El bot escribe el `appointmentId` en las filas del mensaje con el que agendó
 * (ver `marcar` en `src/server/modules/bot/whatsapp.ts`), y de ahí lo lee el
 * `GET` de la conversación para enseñar la banda verde «el bot agendó…» y para
 * que los tres botones de plantilla tengan nombre, tratamiento y fecha. Si una
 * cita agendada desde aquí no quedara enganchada, esta pantalla seguiría
 * diciendo que la conversación no tiene cita justo después de haberla creado:
 * los botones de plantilla seguirían apagados y los de texto seguirían
 * escribiendo huecos.
 *
 * SE LLAMA ANTES DEL ENVÍO, y eso es deliberado. El enganche no afirma que el
 * mensaje salió: afirma que esta conversación produjo esa cita, y eso es cierto
 * en el momento en que la cita existe. Puesto después del envío, un fallo de
 * Meta dejaría la cita creada y la conversación sin rastro de ella —lo peor de
 * los dos mundos: la cita está en la agenda y la pantalla desde la que se creó
 * no la encuentra—.
 *
 * NO LANZA NUNCA. Es anotación, no la operación: si falla, la cita sigue
 * existiendo y se puede ver en la agenda. Tumbar el envío por esto haría que
 * recepción lo reintentara y acabara con dos citas.
 *
 * Se marca la última fila ENTRANTE y no la última de todas: una fila del panel
 * es una respuesta nuestra, y pisarle el `appointmentId` reescribiría a qué
 * cita se refería un mensaje que ya salió. La entrante más nueva es, además, el
 * mensaje que recepción está contestando: la misma fila que marcaría el bot.
 */
export async function enlazarCitaConLaConversacion(
  clave: string,
  citaId: string,
): Promise<boolean> {
  try {
    const filas = await prisma.whatsappMessage.findMany({
      where: { ...(await filtroDeLinea()), fromPhone: clave },
      select: { id: true, kind: true, raw: true },
      orderBy: { sentAt: 'desc' },
      take: 50,
    });

    /*
     * `esNuestra`: con `esDelPanel`, la fila del recordatorio pasaba por «el
     * último mensaje entrante» y se le reescribía el `appointmentId`. El
     * mensaje que anunció una cita acababa diciendo que anunció otra.
     */
    const entrante = filas.find((fila) => !esNuestra(fila.kind));
    if (!entrante) return false;

    /*
     * Con la marca de que la puso RECEPCIÓN: la cita cuelga de un mensaje del
     * paciente, igual que las que agenda el bot, y sin esto el panel decía «El
     * bot agendó…» de una cita que agendó una persona.
     */
    const raw =
      entrante.raw && typeof entrante.raw === 'object' && !Array.isArray(entrante.raw)
        ? (entrante.raw as Record<string, unknown>)
        : {};
    await prisma.whatsappMessage.update({
      where: { id: entrante.id },
      data: { appointmentId: citaId, raw: { ...raw, citaDelPanel: citaId } as never },
    });
    return true;
  } catch (fallo) {
    log.error('la cita se creó pero no se pudo enganchar a la conversación', {
      cita: citaId,
      detalle: String(fallo).slice(0, 200),
    });
    return false;
  }
}
