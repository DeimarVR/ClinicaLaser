import { CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO } from '@/lib/conversacionWhatsapp';
import { env } from '@/server/config/env';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { filtroDeLinea, phoneIdActual } from './lineas';

const log = createLogger('whatsapp-salida');

/**
 * Dónde queda guardado lo que el centro le manda a un paciente desde el panel.
 *
 * ESTE ARCHIVO EXISTE POR LA MIGRACIÓN QUE VIENE. El bloque que escribe la fila
 * de salida está hoy copiado dentro del `POST` de
 * `api/whatsapp/conversaciones/[telefono]/route.ts`, con su explicación entera, y
 * la ruta de plantillas necesitaba exactamente lo mismo. Copiarlo otra vez habría
 * dejado dos sitios donde escribir una salida; con la tercera forma de contestar
 * —una respuesta automática, un reenvío— serían tres. Y hay una migración
 * pendiente que cambia precisamente esto: en cuanto `whatsapp_messages` tenga
 * `direction`, `authorId` y `outboundText` de verdad, una fila de salida deja de
 * ser un `kind` especial con el texto en `replyText`.
 *
 * Así que la regla es: TODO lo que sale del panel pasa por aquí, y la migración
 * es un cambio en este archivo. Cuando se pueda tocar la ruta del `POST` de
 * texto, su bloque se borra y llama a esta función; mientras exista, es la única
 * copia que queda y está anotada en los dos lados.
 *
 * Por qué una fila propia y no el `replyText` del último mensaje entrante, que es
 * la otra salida posible con el schema de hoy: escribir ahí PISA lo que contestó
 * el bot —borra historial, y justo el que explica por qué hubo que escalar— y
 * hace imposible mandar dos mensajes seguidos, porque el segundo se comería el
 * primero. La fila propia no destruye nada y deja el hilo legible en orden. Lo
 * que cuesta es que todo lo que lee esta tabla tenga que saber distinguirla, y de
 * eso se encarga `esDelPanel`.
 */

export interface SalidaDelPanel {
  /** La clave de la conversación: un teléfono o un BSUID, tal como está en la tabla. */
  clave: string;
  /** El BSUID, si la conversación tiene uno. Se copia igual que en las filas entrantes. */
  bsuid: string | null;
  /** A cuál de nuestros números escribió el paciente. */
  toPhoneId: string;
  /** Lo que se le mandó, en texto legible por una persona. */
  texto: string;
  /**
   * Quién lo mandó: el `sub` del token de sesión. Nulo cuando lo escribió el
   * médico desde su celular (coexistencia): ahí no hay usuario del panel.
   */
  usuarioId: string | null;
  /** El `wamid` que devolvió Meta, si lo devolvió. */
  messageId: string | null;
  /**
   * De dónde salió, para el `raw`.
   *
   * `panel` es la caja de texto libre; `panel-plantilla` es uno de los tres
   * botones de plantilla aprobada. Se distinguen porque el día que haya que
   * migrar estas filas a columnas de verdad hará falta saber cuáles eran
   * plantillas —el texto que guardamos de una plantilla es nuestra versión de lo
   * que Meta compuso, no necesariamente carácter por carácter lo que llegó—.
   */
  origen: 'panel' | 'panel-plantilla' | 'celular';
  /** Qué plantilla fue, cuando lo fue. Nulo en el texto libre. */
  plantilla?: string | null;
  /**
   * La cita que se acabó de agendar en este mismo envío, si se agendó alguna.
   *
   * Va en la fila de salida ADEMÁS de quedar marcada en el último mensaje
   * entrante (eso lo hace `enlazarCitaConLaConversacion`, antes del envío). No
   * es redundancia por si una falla: las dos dicen cosas distintas y las dos se
   * leen. La del mensaje entrante dice «esta conversación produjo esta cita» y
   * es la que sostiene la banda verde del panel aunque el envío fracase; esta
   * dice «este mensaje nuestro es el que se la anunció», que es lo que hace que
   * el `GET` —que se queda con el `appointmentId` más NUEVO de la conversación—
   * siga apuntando a la cita correcta cuando se agendan dos seguidas en el
   * mismo chat.
   */
  citaId?: string | null;
  /** El mismo instante para la fila y para la firma de atendida. */
  ahora: Date;
}

export interface ResultadoDeSalida {
  /** Falso solo si Meta aceptó el mensaje y la base no lo pudo registrar. */
  guardado: boolean;
  /**
   * Falso solo si Meta aceptó el mensaje y la base no pudo sacar la conversación
   * de la bandeja.
   *
   * Es un segundo booleano y no el mismo que `guardado` porque son dos
   * escrituras distintas, pueden fallar por separado, y lo que tiene que hacer
   * quien atiende es distinto en cada caso: una pide anotar el mensaje en otro
   * sitio, la otra pide NO volver a contestarlo aunque siga apareciendo.
   */
  atendida: boolean;
  /** Cuántos mensajes escalados se marcaron como atendidos de paso. */
  marcados: number;
}

/**
 * Guarda la fila de salida y marca la conversación como atendida.
 *
 * Las dos cosas juntas y en este orden porque son una sola: CONTESTAR ES
 * ATENDER. Obligar a darle además al botón de «ya la atendí» garantiza que la
 * bandeja se llene de conversaciones ya resueltas —nadie se acuerda del segundo
 * botón— y eso vacía de sentido el contador de «esperan a una persona», que es
 * el único número de esa pantalla que importa.
 *
 * Se llama DESPUÉS de que Meta haya aceptado el mensaje, nunca antes. Al revés,
 * un fallo al enviar dejaría una fila diciendo que se contestó algo que no salió,
 * y recepción daría por atendido a un paciente que no recibió nada.
 *
 * Y si el guardado falla, NO se lanza: el mensaje ya llegó al paciente. Fallar
 * aquí con un error haría que recepción lo volviera a escribir y el paciente lo
 * recibiría dos veces. Se anota, se devuelve `guardado: false` para que la ruta
 * lo avise en pantalla, y se sigue.
 */
export async function registrarSalidaDelPanel(
  salida: SalidaDelPanel,
): Promise<ResultadoDeSalida> {
  const { clave, ahora, usuarioId } = salida;

  let guardado = true;
  try {
    await prisma.whatsappMessage.create({
      data: {
        /*
         * El `wamid` de Meta cuando lo hay: es lo que hace esta fila reconocible
         * en los acuses de recibo y, de paso, lo que impide que un doble clic
         * guarde el mismo mensaje dos veces. Sin él se inventa uno con el
         * instante, que al menos no choca con nada.
         */
        wamid: salida.messageId ?? `${salida.origen}.${ahora.getTime()}.${clave}`,
        fromPhone: clave,
        /*
         * El BSUID se copia igual que en las filas entrantes. Importa: la regla
         * para saber que no hay teléfono es `fromPhone === fromUserId`, y una
         * fila nuestra con el BSUID en nulo rompería esa regla justo en las
         * conversaciones que la necesitan.
         */
        fromUserId: salida.bsuid,
        toPhoneId: salida.toPhoneId,
        kind: CLASE_DEL_PANEL,
        /* El paciente no dijo nada: esta fila no es un mensaje entrante. */
        body: null,
        replyText: salida.texto,
        sentAt: ahora,
        /*
         * `handledAt` se pone a propósito: `rezagadosDe` en el bot busca filas
         * con `handledAt` en nulo para recogerlas y contestarlas, y una fila
         * nuestra sin marcar haría que el bot le escribiera al paciente una
         * respuesta a nuestro propio mensaje.
         */
        handledAt: ahora,
        needsHuman: false,
        /*
         * La cita que anuncia este mensaje, igual que la escribe el bot cuando
         * agenda. `undefined` y no `null` cuando no hay ninguna: `null`
         * también se guardaría bien, pero decir explícitamente «esta fila no
         * tiene cita» y «no se pasó el dato» con el mismo valor es lo que hace
         * que un día alguien borre un enganche sin querer.
         */
        appointmentId: salida.citaId ?? undefined,
        /*
         * Quién contestó, en la misma columna con la que se firma «ya la
         * atendí». Así el nombre sale solo en el hilo —la pantalla ya resuelve
         * `humanHandledById` a nombre— sin añadir ninguna columna.
         */
        humanHandledAt: ahora,
        humanHandledById: usuarioId,
        /*
         * `raw` es obligatorio en el modelo y no hay carga de Meta que poner:
         * esta fila no vino de un webhook. Se guarda de dónde salió, que es lo
         * honesto y además sirve para encontrarlas después si hace falta
         * migrarlas a una columna de verdad.
         */
        raw: {
          origen: salida.origen,
          usuarioId,
          messageId: salida.messageId,
          ...(salida.plantilla ? { plantilla: salida.plantilla } : {}),
        },
      },
    });
  } catch (fallo) {
    guardado = false;
    log.error('el mensaje salió pero no se pudo guardar', {
      origen: salida.origen,
      detalle: String(fallo).slice(0, 200),
    });
  }

  /*
   * El `humanHandledAt: null` del filtro es lo que hace esto seguro entre dos
   * personas a la vez. Entre leer la conversación y escribir aquí puede colarse
   * otra sesión; con la condición puesta en el UPDATE, la segunda escritura no
   * pisa nada y devuelve cero filas. Sin ella, la segunda sobrescribiría la firma
   * y el registro diría que lo atendió quien solo llegó tarde.
   *
   * Y VA EN UN `try` POR LO MISMO QUE EL `create` DE ARRIBA, que es la parte que
   * faltaba: a esta altura Meta ya aceptó el mensaje y el paciente lo tiene en el
   * teléfono. Un fallo de base aquí subía como excepción, la ruta contestaba un
   * 500, el mostrador leía «no se envió» y lo volvía a escribir: el paciente
   * recibía el mismo mensaje dos veces. Mandar un WhatsApp no se puede deshacer;
   * no marcar una conversación como atendida sí, con el botón de al lado.
   *
   * Dicho de otra forma: después del envío NINGUNA escritura puede convertirse en
   * un error de la respuesta. Lo único que puede pasar es que la respuesta diga
   * qué quedó a medias.
   */
  let atendida = true;
  let marcados = 0;
  try {
    const { count } = await prisma.whatsappMessage.updateMany({
      /* Solo en la línea en la que se contestó: el mismo paciente puede tener otro chat con el otro médico. */
      where: { ...(await filtroDeLinea()), fromPhone: clave, needsHuman: true, humanHandledAt: null },
      data: { humanHandledAt: ahora, humanHandledById: usuarioId },
    });
    marcados = count;
  } catch (fallo) {
    atendida = false;
    log.error('el mensaje salió pero no se pudo marcar la conversación como atendida', {
      origen: salida.origen,
      detalle: String(fallo).slice(0, 200),
    });
  }

  return { guardado, atendida, marcados };
}

/** El aviso para la pantalla cuando el mensaje salió pero no quedó registrado. */
export const AVISO_NO_GUARDADO =
  'El mensaje se envió, pero no quedó registrado en la conversación. Anótalo donde haga falta.';

/**
 * El aviso para cuando el mensaje salió y la conversación se quedó en la bandeja.
 *
 * Dice explícitamente lo único que NO hay que hacer, porque es justo lo que
 * invita a hacer la pantalla: la conversación sigue ahí marcada como pendiente, y
 * quien la abra después —o la misma persona dentro de un rato— la va a contestar
 * otra vez sin saber que ya se contestó.
 */
export const AVISO_NO_ATENDIDA =
  'El mensaje se envió, pero la conversación no se pudo marcar como atendida: va a seguir ' +
  'apareciendo en la bandeja. NO la vuelvas a contestar; usa «Ya la atendí» más tarde.';

/**
 * El aviso que le toca a este resultado, o `null` si todo salió bien.
 *
 * Los dos avisos se JUNTAN en vez de quedarse con el primero: los dos fallos son
 * de la misma tabla, así que lo normal es que ocurran los dos a la vez —y cada
 * uno obliga a quien atiende a hacer una cosa distinta—. Está aquí y no en cada
 * ruta para que el texto que lee el mostrador sea el mismo venga de la caja de
 * texto libre o de un botón de plantilla.
 */
export function avisoDeSalida(resultado: ResultadoDeSalida): string | null {
  const avisos: string[] = [];
  if (!resultado.guardado) avisos.push(AVISO_NO_GUARDADO);
  if (!resultado.atendida) avisos.push(AVISO_NO_ATENDIDA);
  return avisos.length > 0 ? avisos.join(' ') : null;
}

/* ------------------------------------------------------------------ *
 * El recordatorio automático
 * ------------------------------------------------------------------ */

export interface RecordatorioEnviado {
  /** El teléfono al que se mandó: es la clave de la conversación. */
  telefono: string;
  /** A cuál de nuestros números respondería el paciente. */
  toPhoneId: string;
  /** El texto legible de lo que se mandó, como lo leería una persona. */
  texto: string;
  /** El `wamid` que devolvió Meta, si lo devolvió. */
  messageId: string | null;
  /** La cita que este recordatorio anuncia. Null en el de saldo pendiente (23/12). */
  citaId: string | null;
  ahora: Date;
  /**
   * Qué aviso fue. La confirmación que sale al crear la cita también se
   * escribe en la conversación: si no, el panel no la mostraba, no había hilo
   * donde pulsar «Recordarle la cita» y no se podía ver si Meta la entregó.
   */
  origen?:
    | 'recordatorio'
    | 'confirmacion'
    | 'reenganche'
    | 'confirmar-asistencia'
    | 'valoracion-virtual'
    | 'saldo-pendiente';
}

/**
 * DEJA ESCRITO EN LA CONVERSACIÓN EL RECORDATORIO QUE SE ACABA DE MANDAR.
 *
 * Por qué hace falta, que no es obvio: el recordatorio salía por fuera del
 * chat —la tarea diaria llama al servicio de WhatsApp y nada más—, así que en
 * la bandeja no aparecía, y el bot tampoco lo veía. Cuando el paciente
 * contestaba «sí», el bot recibía un «sí» que llegaba de la nada. Y un «sí»
 * sin contexto no es nada: no se puede confirmar una cita con eso.
 *
 * Con la fila puesta, la conversación que el modelo lee dice «[bot] (nombre), le
 * recordamos su cita de Valoración capilar mañana a las 3:00 p. m.» seguido de
 * «[paciente] sí», y ahí ya no hay ambigüedad. Y recepción ve en el hilo lo
 * mismo que vio el paciente, que hasta ahora tenía que suponerlo.
 *
 * Tres detalles que parecen de fontanería y no lo son:
 *
 *   · `kind` es `recordatorio` y NO `panel`. Ver `CLASE_DEL_RECORDATORIO`: con
 *     la clase del panel, el bot creería que hay una persona atendiendo y se
 *     callaría tres horas, justo las de después del recordatorio.
 *   · `handledAt` va puesto, como en las filas del panel: si no, el bot
 *     recogería esta fila como un mensaje pendiente y le contestaría a nuestro
 *     propio recordatorio.
 *   · NO se tocan los `needsHuman` de la conversación. Eso lo hace el panel
 *     cuando una persona contesta, porque significa «ya está atendido»; un
 *     recordatorio automático no atiende nada, y marcarlo haría desaparecer de
 *     la bandeja un caso que sigue esperando.
 *
 * Nunca lanza: a esta altura el WhatsApp ya está en el teléfono del paciente y
 * no se puede deshacer. Si la fila no se guarda, se anota en el log y la tarea
 * sigue con el siguiente; lo que se pierde es contexto, no el mensaje.
 */
export async function registrarRecordatorio(datos: RecordatorioEnviado): Promise<boolean> {
  try {
    await prisma.whatsappMessage.create({
      data: {
        /*
         * SIN LA HORA DENTRO, y eso es lo que lo hace idempotente.
         *
         * Cuando Meta no devuelve identificador hay que inventar uno, porque la
         * columna es única y obligatoria. Con la hora dentro, cada intento
         * fabricaba una clave distinta y dos pasadas del cron dejaban dos filas
         * del mismo recordatorio en la conversación: el paciente ve un mensaje
         * y el panel enseña dos. Con la cita a secas, el segundo intento choca
         * contra el índice único, lo recoge el `catch` de abajo y queda en el
         * registro en vez de en la pantalla. Un recordatorio por cita, que es
         * lo que hay.
         */
        wamid: datos.messageId ?? `${datos.origen ?? 'recordatorio'}.${datos.citaId ?? datos.ahora.getTime()}`,
        fromPhone: datos.telefono,
        fromUserId: null,
        /*
         * Con respaldo, aunque quien llama ya manda el de la configuración.
         *
         * `toPhoneId` es por dónde CONTESTA el panel: es el número del centro
         * desde el que salió el mensaje. Si esta fila fuera la única de la
         * conversación —un recordatorio al que el paciente todavía no ha
         * respondido, que es lo normal— y entrara vacía, el panel se quedaría
         * sin saber por dónde escribirle. Hoy no puede pasar, porque sin ese
         * id el envío ni sale y no se llega aquí; el respaldo está para que
         * siga sin poder pasar el día que el envío cambie de camino.
         */
        toPhoneId: datos.toPhoneId || phoneIdActual(),
        kind: CLASE_DEL_RECORDATORIO,
        /* El paciente no dijo nada: esta fila no es un mensaje entrante. */
        body: null,
        replyText: datos.texto,
        sentAt: datos.ahora,
        handledAt: datos.ahora,
        needsHuman: false,
        appointmentId: datos.citaId,
        raw: { origen: datos.origen ?? 'recordatorio', messageId: datos.messageId, citaId: datos.citaId },
      },
    });
    return true;
  } catch (fallo) {
    log.error('el recordatorio salió pero no se pudo guardar en la conversación', {
      cita: datos.citaId,
      detalle: String(fallo).slice(0, 200),
    });
    return false;
  }
}
