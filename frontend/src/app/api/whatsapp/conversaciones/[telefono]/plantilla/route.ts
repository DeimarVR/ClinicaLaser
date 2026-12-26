import { enLaLineaDeLaConversacion, filtroDeLinea, hayVariasLineas, lineaActual } from '@/server/modules/whatsapp/lineas';
import { exigirQueSeaSuyo } from '@/server/modules/medicos/medicos.service';
import { z } from 'zod';
import {
  FORMA_DE_CLAVE_DE_CONVERSACION,
  comoSeLlamaElEstado,
  destinoDeConversacion,
  esCitaVigente,
} from '@/lib/conversacionWhatsapp';
import { primerNombre } from '@/lib/mensajesCita';
import {
  CLAVES_DE_PLANTILLA,
  PLANTILLAS,
  porqueFaltaLaPlantilla,
  resumenDeLaPlantilla,
} from '@/lib/plantillasWhatsapp';
import { env, whatsappConfigured } from '@/server/config/env';
import { formatLongEs, ventanaDeManana } from '@/server/lib/datetime';
import { HttpError } from '@/server/lib/httpError';
import { prisma } from '@/server/lib/prisma';
import { plantillasLlevanBoton, sendTemplate } from '@/server/services/whatsapp';
import { body, requireAuth, route } from '@/server/http';
import {
  avisoDeSalida,
  registrarSalidaDelPanel,
} from '@/server/modules/whatsapp/salidaDelPanel';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Mandarle a un paciente uno de los tres avisos de cita con una PLANTILLA
 * aprobada de Meta.
 *
 * POR QUÉ HACE FALTA UNA RUTA APARTE, y no un parámetro del `POST` de texto.
 *
 * Meta solo acepta texto libre durante las 24 horas siguientes al último mensaje
 * del paciente. Pasadas esas 24 horas la única cosa que deja entregar es una
 * plantilla aprobada, con su texto fijo y sus huecos. Y ese es justo el caso de
 * casi todos los avisos de cita: una cita se confirma el mismo día que se agenda
 * —que puede ser una semana después de que el paciente escribiera— y se recuerda
 * la víspera. Dentro de la ventana el aviso casi nunca cae.
 *
 * Eso convierte al `POST` de texto en una trampa fuera de la ventana: un botón
 * que rellena la caja y un envío que Meta rechaza siempre. Esta ruta es la otra
 * mitad, y el detalle que la define es que NO TIENE EL GUARDIA DE LA VENTANA. No
 * es un olvido ni una puerta de atrás: con la ventana cerrada, la plantilla sí
 * se puede enviar. Comprobar la ventana aquí dejaría el panel sin ninguna forma
 * de avisar de una cita, que es lo que había antes.
 *
 * Dentro de la ventana TAMBIÉN se permite. Una plantilla es legal a cualquier
 * hora, y prohibirla con la ventana abierta solo serviría para que un botón
 * dejara de funcionar según el reloj sin que nadie entendiera por qué.
 *
 * Lo que sí está cerrado a conciencia es QUÉ se puede mandar:
 *
 * · La plantilla sale de una lista de TRES y nada más. El navegador manda una
 *   clave nuestra —«confirmacion»— y el servidor decide qué plantilla de Meta es
 *   eso. Si el nombre viajara suelto desde el navegador, cualquiera con sesión en
 *   el panel podría disparar cualquier plantilla de la cuenta, incluidas las de
 *   marketing: se cobran, y mandar marketing a quien no lo pidió hunde la
 *   calificación del número del centro, que es la que decide cuántos mensajes al
 *   día deja mandar Meta.
 *
 * · Las tres variables las rellena el SERVIDOR con la cita de la conversación.
 *   El navegador no manda ni el nombre, ni el tratamiento, ni la fecha. Si los
 *   mandara, el aviso podría decirle a un paciente una hora que no es la de su
 *   cita —un error de dedo en el mostrador, o una pestaña con datos viejos— y el
 *   paciente llegaría el día equivocado. Con la cita leída de la base, lo que
 *   dice el aviso es lo que dice la agenda, siempre.
 *
 * · Sin cita asociada no hay envío. Aquí NO vale lo que vale en los botones de
 *   texto libre, que rellenan una plantilla con huecos para completar a mano: una
 *   plantilla de Meta no se puede leer antes de mandarla ni corregir después, así
 *   que un hueco sin rellenar le llegaría tal cual al paciente. Se contesta con
 *   una explicación y la pantalla apaga los botones.
 */

/** Las mismas 200 filas que lee el `GET`: basta y sobra para resolver el destino. */
const CUANTOS = 200;

/**
 * La clave de la conversación: un teléfono o un BSUID.
 *
 * El patrón sale de `src/lib/conversacionWhatsapp.ts`, el mismo que usan el `GET`
 * y el `POST`. Que estuvieran desincronizados es exactamente el bug que dejó la
 * bandeja inservible para las conversaciones sin teléfono.
 */
const claveSchema = z
  .string()
  .regex(FORMA_DE_CLAVE_DE_CONVERSACION, 'La conversación no tiene el formato esperado');

/**
 * Lo único que manda el navegador: cuál de los tres avisos.
 *
 * `z.enum` sobre la lista compartida y no un `z.string()`: así la lista cerrada
 * es la misma que pintan los botones, y añadir una cuarta plantilla es tocar un
 * solo archivo.
 */
const enviarSchema = z.object({
  plantilla: z.enum(CLAVES_DE_PLANTILLA, {
    errorMap: () => ({
      message:
        'Desde el panel solo se pueden mandar los tres avisos de cita: ' +
        'confirmación, recordatorio o reagendamiento.',
    }),
  }),
});

type Contexto = { params: { telefono: string } };

export const POST = route<Contexto>(async (req, { params }) =>
  /* En la línea de la conversación (26/12): con dos números, cada chat es de uno. */
  enLaLineaDeLaConversacion(params.telefono, async (claveSinLinea) => {
  const usuario = requireAuth(req);
  if (await hayVariasLineas()) await exigirQueSeaSuyo(usuario, lineaActual()?.medicoId);
  const clave = claveSchema.parse(claveSinLinea);
  const { plantilla } = await body(req, enviarSchema);
  const definicion = PLANTILLAS[plantilla];

  /*
   * Sin credenciales de la Cloud API no se intenta nada, y se dice que es un
   * problema del despliegue y no de Meta. Mismo criterio que el `POST` de texto:
   * un «Meta rechazó el mensaje» manda a recepción a mirar el número del paciente
   * cuando lo que hay que hacer es entrar en Integraciones.
   */
  if (!whatsappConfigured) {
    throw HttpError.serviceUnavailable(
      'El panel no tiene configurada la Cloud API de WhatsApp, así que no puede enviar ' +
        'mensajes. Revísalo en Integraciones (faltan WHATSAPP_PHONE_NUMBER_ID o ' +
        'WHATSAPP_ACCESS_TOKEN).',
    );
  }

  /*
   * El nombre de la plantilla en Meta. Se comprueba ANTES de leer la base: si
   * falta la variable no hay nada que mandar, y gastar dos consultas para acabar
   * diciendo «falta una variable de entorno» no sirve de nada.
   *
   * Y es 503 y no 500: el panel funciona, lo que falta es un dato del despliegue.
   * Un 500 con la pila de errores dejaría a recepción creyendo que el sistema se
   * rompió, cuando lo que hay que hacer es escribir un campo en Vercel.
   */
  const nombreEnMeta = env[definicion.variableDeEntorno];
  if (!nombreEnMeta) {
    throw HttpError.serviceUnavailable(porqueFaltaLaPlantilla(plantilla));
  }

  /*
   * Se piden solo las columnas que hacen falta para resolver el destino y
   * encontrar la cita. En concreto NO se trae el `raw`, que es la carga entera de
   * Meta de cada mensaje: doscientas de esas son megas de datos de pacientes
   * leídos para nada.
   */
  const filas = await prisma.whatsappMessage.findMany({
    where: { ...(await filtroDeLinea()), fromPhone: clave },
    select: {
      kind: true,
      fromUserId: true,
      toPhoneId: true,
      sentAt: true,
      appointmentId: true,
    },
    orderBy: { sentAt: 'desc' },
    take: CUANTOS,
  });

  if (filas.length === 0) throw HttpError.notFound('No hay ninguna conversación con ese número');

  /*
   * El destino se resuelve con la función compartida: con teléfono va por `to` y
   * sin teléfono por `recipient` con el BSUID. Es el MISMO criterio que el `POST`
   * de texto y que el bot, y está en un solo sitio para que no puedan separarse.
   */
  const destino = destinoDeConversacion(clave, filas);

  /*
   * La cita de la conversación: el último `appointmentId` que no sea nulo.
   *
   * Las filas vienen de la más nueva a la más vieja, así que el primer valor que
   * aparezca es el último que se anotó. Se busca en TODAS y no en la fila más
   * reciente porque la cita queda apuntada en el mensaje con el que se agendó,
   * que casi nunca es el último de la conversación: después de agendar la persona
   * sigue escribiendo «gracias», «perfecto», y esas filas no llevan cita.
   */
  const citaId = filas.find((fila) => fila.appointmentId)?.appointmentId ?? null;

  const cita = citaId
    ? await prisma.appointment.findUnique({
        where: { id: citaId },
        select: {
          id: true,
          startsAt: true,
          status: true,
          contactName: true,
          /*
           * El `manageToken` es el sufijo del botón de URL dinámica de la
           * plantilla, y antes esta ruta no lo leía porque la plantilla no tenía
           * botón: con tres variables de texto bastaba.
           *
           * Se pide aquí y no en otra consulta porque es una columna más de la
           * cita que ya estamos leyendo — y porque pedirla aparte dejaría la
           * puerta abierta a mandar la plantilla con la cita de una consulta y el
           * token de otra.
           */
          manageToken: true,
          service: { select: { name: true } },
        },
      })
    : null;

  if (!cita) {
    /*
     * Dos situaciones con el mismo síntoma y conviene distinguirlas, porque lo
     * que recepción tiene que hacer es distinto: si no hay `appointmentId`, esta
     * conversación nunca tuvo cita y el aviso hay que mandarlo desde la agenda;
     * si lo hay pero la cita no existe, alguien la borró y el aviso ya no tiene
     * sentido.
     */
    throw HttpError.unprocessable(
      citaId
        ? 'La cita de esta conversación ya no existe: alguien la borró. No hay de qué avisar.'
        : 'Esta conversación no tiene ninguna cita asociada, y un aviso de cita no se puede ' +
            'mandar sin saber el tratamiento ni el día. Agenda la cita primero (o mándale el ' +
            'aviso desde la agenda, que es donde está la cita).',
      { sinCita: true },
    );
  }

  /*
   * LA CITA EXISTE PERO YA NO ESTÁ VIGENTE: cancelada, «no asistió», o ya
   * atendida. No se manda nada.
   *
   * Esta comprobación va AQUÍ, en el servidor, y no solo en la pantalla —que
   * también apaga los botones—, por el motivo de siempre: el panel se queda
   * abierto horas en el mostrador, y la cita se puede cancelar desde la agenda,
   * desde el enlace que tiene el paciente o desde otro computador mientras esta
   * pantalla sigue enseñando lo de hace un rato. El botón seguiría encendido
   * con los datos de entonces.
   *
   * Y aquí pesa más que en el texto libre, porque una plantilla no se puede
   * revisar antes de que salga ni retirar después: el paciente recibiría la
   * confirmación de una cita que ya no existe.
   */
  if (!esCitaVigente(cita.status)) {
    throw HttpError.unprocessable(
      `La cita de esta conversación está ${comoSeLlamaElEstado(cita.status)}, así que este aviso ` +
        'ya no tiene sentido. Si se va a volver a atender, agenda la cita nueva y avísale desde ahí.',
      { citaNoVigente: true, estado: cita.status },
    );
  }

  /*
   * Las tres variables de la plantilla, EN ESTE ORDEN: nombre, tratamiento, y la
   * fecha y la hora escritas. Es el orden con el que las tres plantillas están
   * dadas de alta en Meta ({{1}}, {{2}}, {{3}}), y cambiarlo aquí no daría ningún
   * error: le llegaría al paciente un mensaje diciendo que su tratamiento se
   * llama «(nombre)».
   *
   * Sale todo de los mismos ayudantes que usa el envío automático
   * (`sendAppointmentConfirmation` y compañía): `primerNombre` para el nombre y
   * `formatLongEs` para la fecha. Es deliberado — un paciente que recibió el
   * recordatorio automático el mes pasado y este desde el panel hoy tiene que
   * leer exactamente el mismo mensaje.
   */
  /*
   * El recordatorio dice «te recordamos tu cita DE MAÑANA»: mandado para otro
   * día, le diría al paciente una fecha falsa. Para otra fecha está «Confirmar
   * la cita», que dice el día y la hora sin más.
   */
  if (plantilla === 'recordatorio') {
    const { desde, hasta } = ventanaDeManana(env.CLINIC_TIMEZONE);
    if (cita.startsAt < desde || cita.startsAt >= hasta) {
      throw HttpError.unprocessable(
        'El recordatorio dice «tu cita de mañana», y esta cita no es mañana. Usa «Confirmar la ' +
          'cita», que le manda el día y la hora.',
        { noEsManana: true },
      );
    }
  }

  const variables = [
    primerNombre(cita.contactName),
    cita.service.name,
    formatLongEs(cita.startsAt, env.CLINIC_TIMEZONE),
  ];

  /*
   * Una cita SIN `manageToken` con el interruptor del botón encendido.
   *
   * No se puede mandar, y es mejor decirlo aquí que dejar que lo diga Meta. Con
   * `WHATSAPP_TEMPLATES_CON_BOTON` encendida la plantilla de Meta tiene un botón
   * con un `{{1}}`, y una plantilla con un hueco a la que se le manda el hueco
   * vacío la rechaza Meta por número de parámetros: el envío devolvería un 502
   * con el texto crudo de Meta hablando de «parameter count mismatch», que en el
   * mostrador no se puede hacer nada con eso.
   *
   * La otra salida sería mandarla sin el componente del botón. No vale: es el
   * mismo rechazo de Meta por el otro lado, y aunque lo aceptara, le llegaría al
   * paciente un botón «Confirmar mi cita» que abre `…/cita/` sin token, o sea un
   * «No encontramos esa cita». Un botón que no funciona es peor que no mandar el
   * aviso, porque el paciente se queda convencido de haber contestado.
   *
   * En la práctica esto no debería pasar nunca: `manageToken` es NOT NULL y
   * `@unique` en el esquema, y lo ponen las dos únicas vías que crean citas
   * (`appointments.service.ts` y la importación del calendario) con
   * `tokenDeEnlace()`. Está por si alguna fila antigua o importada a mano se
   * quedó con la cadena vacía, que es el único valor falso que la columna admite.
   *
   * Y 422 y no 503: no falta nada del despliegue ni de Meta, es ESTA cita la que
   * no se puede avisar. Se dice qué hacer en su lugar, que es lo que necesita
   * quien está en el mostrador con el paciente al teléfono.
   */
  if (plantillasLlevanBoton() && !cita.manageToken) {
    throw HttpError.unprocessable(
      'Esta cita no tiene el enlace de gestión que lleva el botón de la plantilla, así que ' +
        'el aviso no se puede mandar: le llegaría un botón «Confirmar mi cita» que no abre ' +
        'nada. Vuelve a agendarla desde la agenda para que se le genere el enlace, o avísale ' +
        'con un mensaje escrito si la conversación está abierta.',
      { sinEnlaceDeGestion: true },
    );
  }

  const envio = await sendTemplate(
    { telefono: destino.telefono, userId: destino.bsuid },
    nombreEnMeta,
    variables,
    /*
     * El sufijo del botón: el `manageToken` a secas, SIN el dominio ni el
     * `/cita/` delante. Esa parte la pone la propia plantilla en Meta, y mandarla
     * aquí también haría un enlace con el dominio escrito dos veces.
     *
     * Se pasa siempre, encendido o apagado el interruptor: con él apagado
     * `sendTemplate` lo ignora y el cuerpo sale idéntico al de antes. Así esta
     * ruta no tiene que mirar la variable para enviar —solo para el aviso de
     * arriba, donde la respuesta cambia de verdad—.
     */
    { sufijoDelBoton: cita.manageToken },
  );

  if (!envio.sent) {
    /*
     * El motivo de Meta tal cual, igual que en el `POST` de texto: es el único
     * texto que dice qué arreglar. Y aquí hay un motivo propio y frecuente que
     * conviene reconocer en el mensaje: una plantilla «en revisión» o rechazada
     * se responde con un error de Meta, no con un silencio, y eso es lo que hay
     * que poder leer en el mostrador.
     *
     * 502 y no 500: el que falló fue Meta. Y nada se ha escrito en la base, así
     * que la conversación sigue pendiente y a la vista.
     */
    throw new HttpError(
      502,
      `Meta no aceptó la plantilla «${nombreEnMeta}»: ${envio.reason}. ` +
        'Si la plantilla está todavía en revisión o fue rechazada, hay que mirarlo en el ' +
        'panel de Meta (WhatsApp Manager › Plantillas de mensajes).',
      'plantilla_rechazada',
    );
  }

  const ahora = new Date();
  const resumen = resumenDeLaPlantilla(plantilla, nombreEnMeta, variables);

  /*
   * La fila de salida y el «ya la atendí», en la función compartida. Todo lo que
   * sale del panel se guarda por ahí: es lo que hace que la migración pendiente
   * —`direction`, `authorId`, `outboundText`— sea un cambio en un sitio.
   */
  const salida = await registrarSalidaDelPanel({
    clave,
    bsuid: destino.bsuid,
    toPhoneId: destino.toPhoneId,
    texto: resumen,
    usuarioId: usuario.sub,
    messageId: envio.messageId ?? null,
    origen: 'panel-plantilla',
    plantilla: nombreEnMeta,
    /* De qué cita habla: un «sí» del paciente a este aviso confirma ESTA (ver `citaDelUltimoAviso`). */
    citaId: cita.id,
    ahora,
  });
  if (plantilla === 'recordatorio') {
    await prisma.appointment
      .update({ where: { id: cita.id }, data: { whatsappReminderSentAt: ahora } })
      .catch(() => {});
  }

  return {
    ok: true,
    enviado: true,
    /** Cuál de los tres avisos salió, para que la pantalla lo diga en voz alta. */
    plantilla,
    nombreEnMeta,
    /** Lo que quedó escrito en el hilo. */
    resumen,
    messageId: envio.messageId ?? null,
    /** Falso solo si Meta aceptó el aviso y la base no lo pudo registrar. */
    guardado: salida.guardado,
    /** Falso si Meta aceptó el aviso y la base no pudo sacarla de la bandeja. */
    atendida: salida.atendida,
    /*
     * El aviso lo redacta `avisoDeSalida` y no esta ruta: es el mismo texto que
     * ve el mostrador cuando falla lo mismo mandando texto libre, y dos redaccio-
     * nes parecidas para el mismo problema son dos formas de no reconocerlo.
     */
    aviso: avisoDeSalida(salida),
    atendidaPor: usuario.fullName,
    atendidaEn: ahora,
    marcados: salida.marcados,
  };
  }),
);
