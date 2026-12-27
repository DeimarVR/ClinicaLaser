import { enLaLineaDeLaConversacion, filtroDeLinea, hayVariasLineas, lineaActual } from '@/server/modules/whatsapp/lineas';
import { parteHumana } from '@/lib/motivoEscalado';
import { exigirQueSeaSuyo } from '@/server/modules/medicos/medicos.service';
import { z } from 'zod';
import {
  CLASE_DEL_RECORDATORIO,
  CLASE_DEL_EQUIPO,
  CLASE_DEL_AVISO_AL_EQUIPO,
  FORMA_DE_CLAVE_DE_CONVERSACION,
  PORQUE_NO_SE_PUEDE_ESCRIBIR,
  calcularVentana,
  esDelPanel,
  esNuestra,
  telefonoDeLaConversacion,
  esImportada,
} from '@/lib/conversacionWhatsapp';
import { env, whatsappConfigured } from '@/server/config/env';
import { toZonedDateKey } from '@/server/lib/datetime';
import { HttpError } from '@/server/lib/httpError';
import { prisma } from '@/server/lib/prisma';
import { sendText } from '@/server/services/whatsapp';
import { body, requireAuth, route } from '@/server/http';
import {
  citaDeLaConversacionSchema,
  crearCitaDeLaConversacion,
  enlazarCitaConLaConversacion,
} from '@/server/modules/whatsapp/citaDeLaConversacion';
import {
  avisoDeSalida,
  registrarSalidaDelPanel,
} from '@/server/modules/whatsapp/salidaDelPanel';
import { conversacion } from '@/server/modules/whatsapp/webhook.service';
import { acusesDeLosMensajes, motivoDelFallo } from '@/server/modules/whatsapp/acuses';
import { avisosDeLasFilas } from '@/server/modules/whatsapp/avisosDeLaConversacion';
import { archivosDeLasFilas } from '@/server/modules/whatsapp/archivosDelChat';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/*
 * Aquí había un `createLogger('whatsapp-panel')`. Ya no hace falta: lo único que
 * escribía en el log de esta ruta eran los dos fallos de después del envío, y
 * esos los anota ahora `registrarSalidaDelPanel`, con el prefijo
 * «(whatsapp-salida)», que es el que hay que buscar en Vercel.
 */

/**
 * Una conversación entera, el botón de «ya la atendí» y la caja para contestar.
 *
 * El resumen de la lista no alcanza para atender nada: el motivo del escalado
 * dice QUÉ hacer, pero para hacerlo hay que leer lo que la persona escribió de
 * verdad. Y hace falta especialmente cuando el bot se equivocó, porque el
 * número vive en la Cloud API de Meta y no se puede abrir desde un celular: lo
 * guardado es el único sitio donde queda qué dijo el paciente.
 *
 * Y ahora también se CONTESTA desde aquí, con `POST`. Antes la única salida era
 * un enlace `wa.me`, que tiene dos problemas: saca a quien atiende del panel
 * hacia su WhatsApp personal —así el centro contesta desde un número que no es
 * el suyo— y, sobre todo, NO EXISTE para los pacientes de los que Meta no nos
 * da el teléfono. `wa.me/CO.1145…` lleva a una página de error. Para esos
 * pacientes, que son la mitad de los nuevos, el panel no tenía ninguna forma de
 * contestar.
 *
 * El teléfono SÍ va en la dirección; el texto de los mensajes NO, ni aquí ni
 * en la pantalla. Un mensaje de WhatsApp al centro trae datos de salud —«me
 * salieron ronchas», «estoy en embarazo»— y la barra de direcciones se queda
 * en el historial del navegador del mostrador, que es un equipo compartido y
 * que autocompleta después a cualquiera. Ya pasó en este proyecto con el
 * motivo de una cita (ver `rutaDeLaAccion` en `src/lib/accionDelAsistente.ts`).
 * Por eso el texto que escribe recepción viaja en el CUERPO del `POST` y no
 * como parámetro, igual que el resto del panel.
 */

/**
 * Cuántos mensajes se traen de una conversación.
 *
 * Más generoso que el tope del bot —que son 6 turnos de contexto— porque aquí
 * lee una persona: lo que necesita es entender el hilo completo del día, no
 * ahorrar palabras para un modelo.
 */
const CUANTOS = 200;

/**
 * La clave de la conversación, tal como está en la columna `fromPhone`: o un
 * teléfono (solo dígitos, con indicativo y sin «+») o un BSUID.
 *
 * AQUÍ ESTABA EL BUG QUE DEJABA LA BANDEJA INSERVIBLE. El patrón era
 * `/^\d{8,15}$/`, o sea solo dígitos, y desde que Meta dejó de mandar siempre
 * el teléfono una buena parte de las conversaciones se agrupa por un BSUID
 * —«CO.1145287538227545»—, que no son solo dígitos. A esas, esta ruta
 * contestaba 422 antes de mirar nada: «Leer la conversación» moría con un error
 * de validación y «Ya la atendí» también, así que ni se podía leer lo que había
 * dicho el paciente ni sacarlo de la bandeja. Quedaba ahí para siempre.
 *
 * El patrón sale de `src/lib/conversacionWhatsapp.ts` para que la pantalla
 * valide con lo mismo y no vuelvan a desincronizarse.
 *
 * NO se usa `normalizePhone` a propósito. Ese ayudante arregla lo que escribe
 * una persona en el mostrador («300 111 2233»), y aquí el valor no lo escribe
 * nadie: viene de la propia tabla, a través de un enlace de la lista. Pasarlo
 * por el normalizador solo abriría la puerta a que una dirección a mano
 * «coincida» con una conversación que no es la que dice.
 */
const claveSchema = z
  .string()
  .regex(FORMA_DE_CLAVE_DE_CONVERSACION, 'La conversación no tiene el formato esperado');

const atenderSchema = z.object({ atendida: z.boolean() });

/**
 * El texto que escribe recepción.
 *
 * El tope son los 4096 caracteres que acepta un mensaje de texto de la Cloud
 * API. Pasarse no da un error claro de Meta: devuelve un 400 genérico, así que
 * se corta aquí para poder decir qué pasó.
 */
const enviarSchema = z.object({
  texto: z.string().trim().min(1, 'Escribe el mensaje antes de enviarlo').max(4096),
  /**
   * La cita que hay que AGENDAR antes de mandar este mensaje, si hay que
   * agendar alguna.
   *
   * Es la pieza que convierte «escribir que la cita es el martes a las 10» en
   * «que la cita exista el martes a las 10». Va en el mismo `POST` que el texto
   * y no en una llamada aparte del navegador para que el orden —primero la
   * cita, después el mensaje— no dependa de dos peticiones encadenadas en el
   * mostrador; el porqué completo está en `citaDeLaConversacion.ts`.
   *
   * Opcional porque la mayoría de las respuestas del panel no agendan nada:
   * una pregunta de precios, un «ya le aviso a la doctora», o la confirmación
   * de una cita que YA está en la agenda porque se agendó por teléfono. En
   * todos esos casos no viene y la ruta se comporta exactamente como antes.
   */
  cita: citaDeLaConversacionSchema.optional(),
});

type Contexto = { params: { telefono: string } };

/** Nombre de quien atendió, para no enseñar un cuid en pantalla. */
async function nombresDe(ids: string[]): Promise<Map<string, string>> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Map();

  const usuarios = await prisma.user.findMany({
    where: { id: { in: unicos } },
    select: { id: true, fullName: true },
  });

  return new Map(usuarios.map((usuario) => [usuario.id, usuario.fullName]));
}

/**
 * La firma que hay ahora mismo en esta conversación: quién la atendió y
 * cuándo, si alguien lo hizo.
 *
 * Se vuelve a leer de la base cada vez, en vez de mirar lo que se leyó al
 * entrar: el caso que importa es justo el de dos personas marcando a la vez, y
 * ahí lo leído antes de escribir ya no es verdad.
 */
async function firmaDe(clave: string): Promise<{ por: string | null; en: Date | null }> {
  const mensajes = await prisma.whatsappMessage.findMany({
    where: { ...(await filtroDeLinea()), fromPhone: clave, needsHuman: true, humanHandledAt: { not: null } },
    select: { humanHandledAt: true, humanHandledById: true },
    orderBy: { humanHandledAt: 'desc' },
    take: 1,
  });

  const firmado = mensajes[0];
  if (!firmado) return { por: null, en: null };

  const nombres = await nombresDe(firmado.humanHandledById ? [firmado.humanHandledById] : []);
  return {
    por: firmado.humanHandledById ? (nombres.get(firmado.humanHandledById) ?? null) : null,
    en: firmado.humanHandledAt,
  };
}

/** Una fila de la tabla, en lo que hace falta aquí para resolver el destino. */
interface FilaDeDestino {
  kind: string;
  fromUserId: string | null;
  toPhoneId: string;
  sentAt: Date;
}

/**
 * A quién se le contesta y hasta cuándo se le puede contestar.
 *
 * Esto es lo mismo que decide el bot en `telefonoReal` (ver
 * `src/server/modules/bot/whatsapp.ts`), y se calca a propósito en vez de
 * inventar otro criterio: si el panel y el bot resolvieran el destino de dos
 * maneras distintas, un paciente podría recibir la respuesta del bot y no la de
 * recepción, o al revés, y nadie sabría por qué.
 *
 * El BSUID se busca en TODAS las filas y no solo en la última: Meta no lo manda
 * en cada llamada, igual que no manda el nombre del perfil, y quedarse con el
 * de la fila más nueva deja el destino en nulo cuando la última entrega venía
 * sin él.
 *
 * `ultimoDelPaciente` SE SALTA LAS FILAS DEL PANEL. Es el detalle del que
 * depende todo el cálculo de la ventana: contestar no reabre la ventana de
 * Meta, y si nuestras propias respuestas contaran, la primera dejaría la
 * ventana abierta otras 24 horas y el panel invitaría a escribir mensajes que
 * Meta rechaza.
 */
function destinoDe(clave: string, filas: FilaDeDestino[]) {
  const bsuid = filas.find((fila) => fila.fromUserId)?.fromUserId ?? null;
  const telefono = telefonoDeLaConversacion(clave, bsuid);

  /* Ver `esNuestra`: el recordatorio es nuestro y no reabre la ventana. */
  const delPaciente = filas.filter((fila) => !esNuestra(fila.kind) && !esImportada(fila.kind));
  const ultimoDelPaciente = delPaciente.length
    ? delPaciente.reduce((a, b) => (a.sentAt > b.sentAt ? a : b)).sentAt
    : null;

  return {
    /** El teléfono si lo hay. `null` cuando lo único que tenemos es el BSUID. */
    telefono,
    bsuid,
    /** Para que la pantalla sepa que NO debe enseñar número ni enlace wa.me. */
    esBsuid: telefono === null,
    ultimoDelPaciente,
    /**
     * A cuál de nuestros números escribió, para firmar la fila de salida.
     *
     * Se busca el primero que no esté vacío en vez de tomar `filas[0]`: esta
     * función la llaman el `GET` —con las filas de la más vieja a la más
     * nueva— y el `POST` —al contrario—, y depender del orden sería una trampa
     * esperando a que alguien cambie uno de los dos.
     */
    toPhoneId: filas.find((fila) => fila.toPhoneId)?.toPhoneId ?? '',
  };
}

/**
 * ¿Esa cita la agendó el bot? Sí cuando cuelga de un mensaje DEL PACIENTE que
 * no lleva la marca de recepción (`citaDelPanel`, la pone
 * `enlazarCitaConLaConversacion`). Se mira en TODA la conversación, no solo en
 * los últimos mensajes que enseña el hilo: así dice lo mismo que la lista.
 */
async function laAgendoElBot(clave: string, citaId: string): Promise<boolean> {
  const filas = await prisma.whatsappMessage.findMany({
    where: { ...(await filtroDeLinea()), fromPhone: clave, appointmentId: citaId },
    select: { kind: true, raw: true },
  });
  return filas.some((fila) => {
    const raw = fila.raw as { citaDelPanel?: unknown } | null;
    return !esNuestra(fila.kind) && raw?.citaDelPanel !== citaId;
  });
}

export const GET = route<Contexto>(async (req, { params }) =>
  /* En la línea de la conversación (26/12): con dos números, cada chat es de uno. */
  enLaLineaDeLaConversacion(params.telefono, async (claveSinLinea) => {
  const sesion = requireAuth(req);
  if (await hayVariasLineas()) await exigirQueSeaSuyo(sesion, lineaActual()?.medicoId);
  const clave = claveSchema.parse(claveSinLinea);

  /*
   * Se reutiliza `conversacion()` del servicio del webhook, que es donde vive
   * la consulta: la pantalla no tiene por qué saber cómo se ordenan estos
   * mensajes. Lo que devuelve viene del más nuevo al más viejo —así se piden
   * los últimos N— y aquí se le da la vuelta, porque una conversación se lee
   * en el orden en que se dijo.
   */
  const filas = (await conversacion(clave, CUANTOS)).reverse();

  if (filas.length === 0) throw HttpError.notFound('No hay ninguna conversación con ese número');

  const destino = destinoDe(clave, filas);
  const ventana = calcularVentana(destino.ultimoDelPaciente);

  const nombres = await nombresDe(
    filas.map((fila) => fila.humanHandledById).filter((id): id is string => !!id),
  );
  /* Si Meta entregó lo que mandamos nosotros (ver `acuses.ts`). */
  const acuses = await acusesDeLosMensajes(
    filas.filter((fila) => esNuestra(fila.kind)).map((fila) => fila.wamid),
  );

  /*
   * Lo último que no sea nulo, recorriendo del final hacia atrás: el nombre
   * del perfil no viene en todas las llamadas de Meta y la cita queda anotada
   * en el mensaje con el que se agendó, que casi nunca es el último.
   */
  const ultimo = <T>(elegir: (fila: (typeof filas)[number]) => T | null | undefined): T | null => {
    for (let i = filas.length - 1; i >= 0; i -= 1) {
      const valor = elegir(filas[i]);
      if (valor !== null && valor !== undefined) return valor;
    }
    return null;
  };

  const sinAtender = filas.filter((fila) => fila.needsHuman && !fila.humanHandledAt);
  const ultimoEscalado = sinAtender[sinAtender.length - 1];
  const citaId = ultimo((fila) => fila.appointmentId);

  /* Los avisos de cita, como tarjeta y con lo que de verdad le llegó (ver `avisosDeCita.ts`). */
  /* Lo que mandó el paciente que no es texto: comprobantes, fotos, documentos. */
  const archivos = await archivosDeLasFilas(filas.map((f) => f.wamid));
  const avisos = await avisosDeLasFilas(
    filas.filter((fila) => esNuestra(fila.kind)),
    citaId,
  );

  const cita = citaId
    ? await prisma.appointment.findUnique({
        where: { id: citaId },
        select: {
          id: true,
          startsAt: true,
          status: true,
          contactName: true,
          service: { select: { name: true } },
        },
      })
    : null;

  return {
    /**
     * La CLAVE de la conversación, que es lo que va en la dirección. Puede ser
     * un teléfono o un BSUID; se sigue llamando `telefono` porque es el nombre
     * que usa la ruta y la pantalla, pero no se puede enseñar tal cual.
     */
    telefono: clave,
    /**
     * El teléfono DE VERDAD, o `null`.
     *
     * Es el campo que arregla el bug de la pantalla: antes la bandeja pintaba
     * la clave con `formatPhone` y un BSUID salía como «+1145287538227545», un
     * número que no existe, con un enlace `wa.me` que lleva a una página rota.
     * Ahora el servidor dice explícitamente si hay número o no, y la pantalla
     * no tiene que adivinarlo del aspecto del valor.
     */
    telefonoReal: destino.telefono,
    /* Con dos números, de qué médico es este chat (26/12). */
    linea: (await hayVariasLineas()) ? (lineaActual()?.etiqueta ?? null) : null,
    esBsuid: destino.esBsuid,
    nombre: ultimo((fila) => fila.profileName),
    pendiente: sinAtender.length > 0,
    /* El motivo del escalado más reciente: es la instrucción para recepción. */
    motivo: parteHumana(ultimoEscalado?.needsHumanReason),
    /**
     * La ventana de 24 h de Meta, calculada en el servidor.
     *
     * Va calculada aquí y no en el navegador porque el reloj del equipo del
     * mostrador no es de fiar —y porque el `POST` la vuelve a comprobar con
     * este mismo criterio, así que lo que se enseña y lo que se permite tienen
     * que salir del mismo sitio—.
     */
    ventana,
    /*
     * Una entrada por MENSAJE, con lo que dijo la persona y lo que le contestó
     * el bot dentro de la misma entrada; la pantalla los pinta uno debajo del
     * otro y el hilo se lee alternado.
     *
     * No se devuelve una lista plana de turnos («persona», «bot», «persona»)
     * como la que arma `historialDe` para el modelo, porque aquí cada mensaje
     * trae además su propio estado —si está escalado, por qué, quién lo
     * atendió— y eso pertenece a lo que escribió la persona, no al turno. En
     * una lista plana habría que repetirlo o perderlo.
     *
     * El `raw` de Meta y el `toPhoneId` se quedan en el servidor. El primero
     * es la carga entera del mensaje —el mismo texto otra vez, más metadatos
     * de la cuenta— y mandarlo al navegador solo engordaría la respuesta con
     * datos de pacientes que la pantalla no pinta en ningún sitio.
     */
    mensajes: filas.map((fila) => ({
      id: fila.id,
      tipo: fila.kind,
      /**
       * Si esta fila la escribió una persona del centro desde el panel.
       *
       * Va como booleano y no se deja que la pantalla compare el `tipo` con la
       * cadena «panel»: el día que esto sea una columna de verdad —está en la
       * propuesta de migración— cambia el servidor y la pantalla no se entera.
       */
      delPanel: esDelPanel(fila.kind),
      /**
       * Si la fila la escribimos NOSOTROS, sea desde el panel o automática.
       *
       * `delPanel` decide la FIRMA de la respuesta («Contestó (nombre)»); esto
       * decide si se pinta la burbuja del paciente. Son dos cosas distintas y
       * confundirlas tenía un síntoma concreto: el recordatorio automático no
       * es del panel, así que el hilo pintaba «Mandó algo que no sabemos leer
       * (recordatorio)» del lado del paciente, encima de nuestro propio
       * mensaje, para todas las citas del día siguiente.
       */
      esNuestra: esNuestra(fila.kind),
      /** Si la escribió la tarea diaria y no una persona. Cambia la firma. */
      esRecordatorio: fila.kind === CLASE_DEL_RECORDATORIO,
      /** La respuesta del equipo que el bot le reenvió al paciente. */
      esDelEquipo: fila.kind === CLASE_DEL_EQUIPO,
      /** Lo escribió una persona del centro en el celular, antes de pasar el número al sistema. */
      esHistorial: esImportada(fila.kind),
      /** El aviso que el bot le mandó a esta persona del equipo (24/10). */
      esAvisoAlEquipo: fila.kind === CLASE_DEL_AVISO_AL_EQUIPO,
      /** Lo que escribió la persona. Nulo en un audio o una foto sin pie. */
      texto: fila.body,
      /** La foto, el documento o el audio que mandó, si se guardó (ver `archivosDelChat.ts`). */
      archivo: archivos.get(fila.wamid) ?? null,
      /** Lo que se le contestó: el bot, o recepción si `delPanel`. */
      respuesta: fila.replyText,
      enviadoEn: fila.sentAt,
      necesitaPersona: fila.needsHuman,
      motivo: parteHumana(fila.needsHumanReason),
      atendidoEn: fila.humanHandledAt,
      atendidoPor: fila.humanHandledById
        ? (nombres.get(fila.humanHandledById) ?? null)
        : /* Lo que el médico escribió en su WhatsApp Business (coexistencia, 26/12). */
          (fila.raw as { origen?: unknown } | null)?.origen === 'celular'
          ? 'desde el celular del médico'
          : null,
      /**
       * Solo en lo nuestro: si Meta lo entregó, lo leyeron o falló (y por qué).
       * Nulo si no ha llegado ningún acuse, que no es lo mismo que entregado.
       */
      /** Si la fila es un aviso de cita: se pinta como tarjeta y no como burbuja. */
      aviso: (() => {
        const a = avisos.get(fila.id);
        return a ? { ...a, quien: esDelPanel(fila.kind) ? 'panel' : 'automatico' } : null;
      })(),
      entrega: (() => {
        const acuse = esNuestra(fila.kind) ? acuses.get(fila.wamid) : undefined;
        if (!acuse) return null;
        return {
          estado: acuse.estado,
          en: new Date(acuse.en),
          motivo: acuse.estado === 'failed' ? motivoDelFallo(acuse.errores) : null,
        };
      })(),
    })),
    cita: cita
      ? {
          id: cita.id,
          // En la zona de la clínica: la agenda del panel se abre por día.
          dia: toZonedDateKey(cita.startsAt, env.CLINIC_TIMEZONE),
          cuando: cita.startsAt,
          estado: cita.status,
          paciente: cita.contactName,
          tratamiento: cita.service.name,
          /*
           * Solo si la cita cuelga de un mensaje DEL PACIENTE. El recordatorio
           * también la lleva, y sin esto el hilo decía «El bot agendó…» de una
           * cita que puso recepción.
           */
          agendoElBot: await laAgendoElBot(clave, cita.id),
        }
      : null,
  };
  }),
);

/**
 * «Ya la atendí», y su vuelta atrás.
 *
 * Marca la CONVERSACIÓN y no un mensaje: lo que recepción resuelve al llamar
 * por teléfono es el asunto completo, y dejar dos de los tres mensajes
 * escalados sin marcar haría que la conversación volviera a aparecer como
 * pendiente al minuto siguiente.
 *
 * Es PATCH y lleva `atendida` en el cuerpo, igual que los mensajes de
 * contacto: el mismo gesto sirve para marcar y para devolver a la bandeja.
 * Deshacer existe por lo mismo que allí —marcar por error es tocar el botón
 * equivocado— y porque aquí lo que desaparecería de la vista es una paciente
 * esperando respuesta.
 *
 * Idempotente: pedirlo dos veces no cambia nada la segunda vez. Y si entre
 * medias lo marcó otra persona, NO se le pisa la firma y se contesta quién fue
 * y cuándo: dos personas en el mostrador tocando el mismo botón es lo normal
 * un sábado, y «lo atendió Ivonne hace dos minutos» evita la llamada repetida
 * al mismo paciente.
 */
export const PATCH = route<Contexto>(async (req, { params }) =>
  /* En la línea de la conversación (26/12): con dos números, cada chat es de uno. */
  enLaLineaDeLaConversacion(params.telefono, async (claveSinLinea) => {
  const usuario = requireAuth(req);
  if (await hayVariasLineas()) await exigirQueSeaSuyo(usuario, lineaActual()?.medicoId);
  const clave = claveSchema.parse(claveSinLinea);
  const { atendida } = await body(req, atenderSchema);

  const escalados = await prisma.whatsappMessage.findMany({
    where: { ...(await filtroDeLinea()), fromPhone: clave, needsHuman: true },
    select: { id: true, humanHandledAt: true, humanHandledById: true },
    orderBy: { sentAt: 'desc' },
  });

  if (escalados.length === 0) {
    /*
     * Dos casos distintos con el mismo síntoma, y conviene distinguirlos: o el
     * número no ha escrito nunca, o ha escrito y el bot lo resolvió él solo.
     * En el segundo no hay nada que marcar porque no hay nada pendiente, y
     * decir «no encontrado» sonaría a que se perdió la conversación.
     */
    const existe = await prisma.whatsappMessage.count({ where: { ...(await filtroDeLinea()), fromPhone: clave } });
    if (existe === 0) throw HttpError.notFound('No hay ninguna conversación con ese número');

    throw HttpError.unprocessable(
      'Esta conversación no la escaló el bot: no hay nada pendiente que marcar.',
    );
  }

  if (atendida) {
    const pendientes = escalados.filter((mensaje) => !mensaje.humanHandledAt);

    if (pendientes.length === 0) {
      const { por, en } = await firmaDe(clave);
      return { ok: true, marcados: 0, yaEstaba: true, atendidaPor: por, atendidaEn: en };
    }

    /*
     * El `humanHandledAt: null` del filtro es lo que hace esto seguro entre
     * dos personas a la vez. Entre leer la lista de arriba y escribir aquí
     * puede colarse otra sesión; con la condición puesta en el UPDATE, la
     * segunda escritura no pisa nada y devuelve cero filas, y eso se contesta
     * como «ya estaba» con el nombre de quien llegó primero. Sin ella, la
     * segunda sobrescribiría la firma y el registro diría que lo atendió quien
     * solo llegó tarde.
     */
    const ahora = new Date();
    const { count } = await prisma.whatsappMessage.updateMany({
      where: { ...(await filtroDeLinea()), fromPhone: clave, needsHuman: true, humanHandledAt: null },
      data: { humanHandledAt: ahora, humanHandledById: usuario.sub },
    });

    if (count === 0) {
      const { por, en } = await firmaDe(clave);
      return { ok: true, marcados: 0, yaEstaba: true, atendidaPor: por, atendidaEn: en };
    }

    return {
      ok: true,
      marcados: count,
      yaEstaba: false,
      atendidaPor: usuario.fullName,
      atendidaEn: ahora,
    };
  }

  /*
   * Devolverla a la bandeja. Se permite aunque la hubiera marcado otra
   * persona —y se dice quién era— porque el movimiento es hacia el lado
   * seguro: la conversación vuelve a estar a la vista y nadie se queda sin
   * respuesta por este botón. Lo contrario, impedirlo, dejaría una
   * conversación enterrada hasta que volviera al mostrador quien la marcó.
   */
  const { por, en } = await firmaDe(clave);

  const { count } = await prisma.whatsappMessage.updateMany({
    where: { ...(await filtroDeLinea()), fromPhone: clave, needsHuman: true, humanHandledAt: { not: null } },
    data: { humanHandledAt: null, humanHandledById: null },
  });

  return { ok: true, marcados: count, yaEstaba: false, atendidaPor: por, atendidaEn: en };
  }),
);

/**
 * Contestarle al paciente desde el panel, por la Cloud API.
 *
 * Es lo que faltaba para que esta pantalla sirviera de algo con los pacientes
 * sin teléfono. El enlace `wa.me` que había antes solo funciona si Meta nos dio
 * el número, y además saca a quien atiende hacia su WhatsApp personal: el
 * paciente recibe un mensaje del celular de la recepcionista y no del número
 * del centro, y la respuesta no queda en ningún sitio.
 *
 * El orden de las operaciones es deliberado y es el mismo que usa el bot en
 * `src/server/modules/bot/whatsapp.ts`: primero se COMPRUEBA, después se ENVÍA,
 * y solo al final se escribe en la base.
 *
 * 1. Comprobar la ventana ANTES de llamar a Meta. Fuera de las 24 h la llamada
 *    está condenada, y gastarla solo sirve para que recepción vea un error de
 *    Meta en inglés en vez de la explicación de qué pasa y qué hacer.
 *
 * 2. Enviar antes de guardar. Al revés, un fallo al guardar dejaría una fila
 *    diciendo que se contestó algo que no salió, y recepción daría por
 *    atendido a un paciente que no recibió nada. En el orden bueno el peor
 *    caso es el contrario: el mensaje llegó y no quedó registrado, que es un
 *    hueco en el historial pero no una mentira sobre lo que pasó —y encima se
 *    avisa en la respuesta, para que quien atiende sepa que tiene que
 *    anotarlo—.
 *
 * 3. Y AHORA, CUANDO VIENE UNA CITA: AGENDAR ANTES DE ENVIAR. El paso se mete
 *    entre la comprobación de la ventana y la llamada a Meta, y ahí está la
 *    única razón por la que existe este cambio: si la cita falla —el horario se
 *    cerró, alguien se adelantó, se cayó la base— no sale ningún mensaje y se
 *    dice por qué. Al revés, el paciente tendría por escrito una hora que no
 *    existe en la agenda y un WhatsApp no se puede retirar.
 *
 *    Si el envío falla DESPUÉS, la cita se queda: está en la agenda, es
 *    correcta, y borrarla por un fallo de Meta sería tirar lo único que salió
 *    bien. Lo que hace la respuesta entonces es decirlo con todas las letras
 *    —`cita.creada: true` dentro de un 502— para que la pantalla pueda separar
 *    qué quedó hecho de qué no.
 */
export const POST = route<Contexto>(async (req, { params }) =>
  /* En la línea de la conversación (26/12): con dos números, cada chat es de uno. */
  enLaLineaDeLaConversacion(params.telefono, async (claveSinLinea) => {
  const usuario = requireAuth(req);
  if (await hayVariasLineas()) await exigirQueSeaSuyo(usuario, lineaActual()?.medicoId);
  const clave = claveSchema.parse(claveSinLinea);
  const { texto, cita } = await body(req, enviarSchema);

  /*
   * Sin credenciales de la Cloud API, `sendText` devuelve `sent: false` con el
   * motivo «WhatsApp Cloud API no configurada», y eso NO es un rechazo de
   * Meta: es que falta el token en el despliegue. Dicho como un error de Meta
   * manda a recepción a mirar el número del paciente cuando lo que hay que
   * hacer es entrar en Integraciones. Se separa antes de intentar nada.
   */
  if (!whatsappConfigured) {
    throw HttpError.serviceUnavailable(
      'El panel no tiene configurada la Cloud API de WhatsApp, así que no puede enviar ' +
        'mensajes. Revísalo en Integraciones (faltan WHATSAPP_PHONE_NUMBER_ID o ' +
        'WHATSAPP_ACCESS_TOKEN).',
    );
  }

  const filas = await prisma.whatsappMessage.findMany({
    where: { ...(await filtroDeLinea()), fromPhone: clave },
    select: { kind: true, fromUserId: true, toPhoneId: true, sentAt: true },
    orderBy: { sentAt: 'desc' },
    take: CUANTOS,
  });

  if (filas.length === 0) throw HttpError.notFound('No hay ninguna conversación con ese número');

  const destino = destinoDe(clave, filas);
  const ventana = calcularVentana(destino.ultimoDelPaciente);

  /*
   * La ventana se comprueba AQUÍ y no solo en la pantalla. No es desconfianza
   * de quien atiende: el panel se deja abierto horas en el mostrador, y una
   * conversación que estaba a diez minutos de cerrarse cuando se abrió el hilo
   * ya no lo está cuando por fin se escribe la respuesta. El botón seguiría
   * activo con los datos de entonces.
   */
  if (!ventana.abierta) {
    throw HttpError.unprocessable(PORQUE_NO_SE_PUEDE_ESCRIBIR, {
      ventana,
      /* Para que la pantalla pueda ofrecer lo que sí se puede hacer. */
      telefonoReal: destino.telefono,
    });
  }

  /*
   * ───── LA CITA, ANTES DE TOCAR A META ─────
   *
   * `crearCitaDeLaConversacion` LANZA si no se puede agendar, y eso corta la
   * ruta aquí mismo con el motivo ya escrito para el mostrador («ese horario ya
   * está ocupado», «el tratamiento seleccionado no está disponible»). Nada se
   * ha enviado todavía, así que el peor caso es que recepción elija otra hora.
   *
   * El enganche a la conversación va JUNTO a la creación y no después del
   * envío: en cuanto la cita existe, esta conversación la produjo, y eso es
   * verdad aunque Meta rechace el mensaje medio segundo después. Así la banda
   * verde «agendó…» y los botones de plantilla tienen de dónde sacar los datos
   * incluso en el camino malo. No lanza nunca; el porqué está en su archivo.
   */
  const citaCreada = cita ? await crearCitaDeLaConversacion(cita) : null;
  if (citaCreada) await enlazarCitaConLaConversacion(clave, citaCreada.id);

  /*
   * El destino se arma igual que en el bot: con teléfono va por `to`, y si solo
   * tenemos el BSUID va por `recipient`. Lo decide `sendText`; aquí solo se le
   * dan las dos piezas sin mentirle, que es justo lo que hace la constante
   * `telefonoReal` del bot.
   */
  const envio = await sendText({ telefono: destino.telefono, userId: destino.bsuid }, texto);

  if (!envio.sent) {
    /*
     * El motivo de Meta se devuelve TAL CUAL y no se traduce a «no se pudo
     * enviar». Es el único texto que dice qué arreglar —un token caducado, un
     * número bloqueado, un 429— y es el mismo criterio que ya usa `getStatus`
     * para el aviso de Integraciones: antes el error se guardaba con
     * `recordTokenError` y no se enseñaba en ninguna parte, así que un envío
     * fallido se veía exactamente igual que uno que salió bien.
     *
     * 502 y no 500: el que falló fue Meta, no esta ruta. Y nada se ha escrito
     * en la base, así que la conversación sigue pendiente y a la vista.
     *
     * SALVO LA CITA, cuando venía una. A esta altura ya está creada y
     * enganchada, y se QUEDA: está en la agenda y es correcta, y borrarla por
     * un fallo de Meta sería tirar lo único que salió bien de la operación. Lo
     * que no se puede es callarlo, porque lo que haría recepción al leer «no se
     * envió» es empezar de cero y agendar la misma cita dos veces. Así que el
     * mensaje de error dice las dos mitades en el orden en que hay que
     * entenderlas: qué quedó hecho, qué no, y qué NO hay que repetir.
     */
    throw new HttpError(
      502,
      citaCreada
        ? 'La cita SÍ quedó agendada y ya está en la agenda, pero el mensaje NO salió: ' +
          `Meta lo rechazó (${envio.reason}). No la vuelvas a agendar; vuelve a intentar ` +
          'solo el envío, o avísale por otro medio.'
        : `Meta rechazó el mensaje: ${envio.reason}`,
      'envio_rechazado',
      /*
       * Para que la pantalla pueda separar las dos mitades sin tener que leer
       * el texto del error, que es lo que la obligaría a buscar palabras dentro
       * de un mensaje escrito para una persona.
       */
      citaCreada ? { citaCreada: true, citaId: citaCreada.id } : undefined,
    );
  }

  const ahora = new Date();

  /*
   * La fila de salida y el «ya la atendí», en la función compartida.
   *
   * Aquí había una COPIA de ese bloque, con su explicación entera, porque la
   * ruta de plantillas necesitaba lo mismo y se sacó a `salidaDelPanel.ts`
   * dejando esta sin tocar. Ahora llama a la compartida, que es lo que ese
   * archivo pide en su propio comentario: dos copias de la forma de escribir una
   * salida significan dos sitios donde arreglar cada cosa, y este cambio es
   * justamente el ejemplo —el fallo que se está corrigiendo (una escritura de
   * después del envío que subía como 500) estaba en LAS DOS—.
   *
   * El porqué de guardar una fila propia con `kind = 'panel'` en vez de pisar el
   * `replyText` del último mensaje entrante está documentado allí, junto con la
   * migración pendiente que lo volvería innecesario.
   */
  const salida = await registrarSalidaDelPanel({
    clave,
    bsuid: destino.bsuid,
    toPhoneId: destino.toPhoneId,
    texto,
    usuarioId: usuario.sub,
    messageId: envio.messageId ?? null,
    origen: 'panel',
    citaId: citaCreada?.id ?? null,
    ahora,
  });

  return {
    ok: true,
    enviado: true,
    messageId: envio.messageId ?? null,
    /** Falso solo si Meta aceptó el mensaje y la base no lo pudo registrar. */
    guardado: salida.guardado,
    /** Falso si Meta aceptó el mensaje y la base no pudo sacarla de la bandeja. */
    atendida: salida.atendida,
    aviso: avisoDeSalida(salida),
    atendidaPor: usuario.fullName,
    atendidaEn: ahora,
    marcados: salida.marcados,
    ventana,
    /**
     * La cita que se agendó de paso, o `null` si este envío no agendaba nada.
     *
     * Se devuelve para que la pantalla pueda confirmarlo en voz alta —«quedó
     * agendada Y le llegó el mensaje»—. Sin esto la única señal de que la cita
     * se creó sería que la banda verde apareciera al refrescarse el hilo, y una
     * señal que tarda quince segundos en llegar no es una confirmación: es una
     * duda.
     */
    cita: citaCreada ? { id: citaCreada.id, cuando: citaCreada.startsAt } : null,
  };
  }),
);
