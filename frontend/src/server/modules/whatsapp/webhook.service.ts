import { createHmac, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { createLogger } from '@/server/lib/logger';
import { acusesDe, guardarAcuses, type Acuse } from './acuses';
import { filtroDeLinea } from './lineas';

const log = createLogger('whatsapp-webhook');

/**
 * La puerta de entrada de WhatsApp.
 *
 * Hasta ahora el sistema solo ENVIABA (`src/server/services/whatsapp.ts`).
 * Esto es la otra mitad: lo que Meta llama cuando un paciente escribe al
 * número del centro.
 *
 * Tres cosas y nada más, en este orden:
 *
 *   1. Comprobar que el mensaje viene de Meta.
 *   2. Entender qué llegó.
 *   3. Guardarlo.
 *
 * Contestar NO es trabajo de este archivo. Se guarda primero y se responde
 * después, aunque el paciente espere un segundo más, porque un mensaje guardado
 * se puede contestar tarde y uno perdido no se puede contestar nunca. Y porque
 * el número vive en la Cloud API: no se puede abrir desde un celular, así que
 * si el bot se equivoca, lo guardado es lo único que queda para saber qué dijo
 * la persona de verdad.
 */

// ---------------------------------------------------------------------------
// 1. ¿Viene de Meta?
// ---------------------------------------------------------------------------

/** ¿Hay con qué comprobar la firma? Sin esto la ruta no acepta nada. */
export function webhookConfigurado(): boolean {
  return Boolean(env.WHATSAPP_APP_SECRET);
}

/**
 * Comprueba la firma `X-Hub-Signature-256`.
 *
 * Meta firma el cuerpo con el secreto de la aplicación. La comprobación se hace
 * sobre el TEXTO CRUDO, byte por byte: si se parsea el JSON y se vuelve a
 * serializar, el resultado casi nunca es idéntico (el orden de las claves, los
 * espacios, los acentos escapados) y la firma deja de cuadrar aunque el mensaje
 * sea legítimo. Por eso la ruta lee `await req.text()` y nunca `req.json()`.
 *
 * La comparación es en tiempo constante. Con un `===` normal, el tiempo que
 * tarda en fallar revela cuántos caracteres iniciales eran correctos, y con
 * suficientes intentos eso permite adivinar una firma válida.
 */
export function firmaValida(cuerpoCrudo: string, cabecera: string | null): boolean {
  if (!env.WHATSAPP_APP_SECRET || !cabecera) return false;

  // Meta la manda como "sha256=<hex>".
  const recibida = cabecera.startsWith('sha256=') ? cabecera.slice(7) : cabecera;

  /*
   * DOS APPS PUEDEN FIRMAR (26/12): la del centro, y la de Solventra para el
   * número que se conectó con coexistencia —ese número le avisa a SU app, y
   * Meta firma con el secreto de esa app—. Se prueban las dos; vale la que
   * cuadre. Sin la segunda configurada, es exactamente lo de antes.
   */
  const secretos = [env.WHATSAPP_APP_SECRET, env.WHATSAPP_PROVEEDOR_APP_SECRET].filter((x): x is string => Boolean(x));
  return secretos.some((secreto) => {
    const esperada = createHmac('sha256', secreto).update(cuerpoCrudo, 'utf8').digest('hex');

    // `timingSafeEqual` revienta si los tamaños no coinciden, y ese tamaño no es
    // secreto: se compara antes para no convertir una firma corta en un error 500.
    if (recibida.length !== esperada.length) return false;

    try {
      return timingSafeEqual(Buffer.from(recibida, 'hex'), Buffer.from(esperada, 'hex'));
    } catch {
      // Hex inválido: no es una firma, es basura.
      return false;
    }
  });
}

/**
 * El saludo inicial. Meta llama una sola vez con GET al dar de alta el webhook
 * y espera recibir `hub.challenge` DE VUELTA, en texto pelado.
 *
 * Devuelve el reto si la contraseña coincide, o null si no.
 */
export function retoDeVerificacion(params: URLSearchParams): string | null {
  const esperado = env.WHATSAPP_VERIFY_TOKEN;
  if (!esperado) return null;

  if (params.get('hub.mode') !== 'subscribe') return null;
  if (params.get('hub.verify_token') !== esperado) return null;

  return params.get('hub.challenge');
}

// ---------------------------------------------------------------------------
// 2. ¿Qué llegó?
// ---------------------------------------------------------------------------

export interface MensajeEntrante {
  wamid: string;
  /** El teléfono si Meta lo dio; si no, el BSUID. Es la clave de la conversación. */
  fromPhone: string;
  /** El BSUID, siempre que Meta lo mande. Con esto se contesta si no hay teléfono. */
  fromUserId: string | null;
  toPhoneId: string;
  kind: string;
  body: string | null;
  profileName: string | null;
  sentAt: Date;
  raw: Prisma.InputJsonValue;
}

/** La forma de lo que manda Meta, solo en las partes que se usan. */
interface Carga {
  entry?: Array<{
    changes?: Array<{
      field?: string;
      value?: {
        metadata?: { phone_number_id?: string };
        /*
         * `wa_id` —el teléfono— pasó a ser OPCIONAL, y `user_id` —el BSUID— es
         * el que viene siempre. Es el mismo cambio que en `messages`.
         */
        contacts?: Array<{ wa_id?: string; user_id?: string; profile?: { name?: string } }>;
        messages?: Array<Record<string, unknown>>;
        statuses?: Array<Record<string, unknown>>;
      };
    }>;
  }>;
}

/**
 * Saca el texto del mensaje, venga por donde venga.
 *
 * Un «sí» puede llegar de cuatro formas distintas según cómo lo haya tocado la
 * persona: escrito a mano, como botón de una plantilla, como opción de una
 * lista, o como pie de una foto. Para el bot los cuatro son lo mismo, así que
 * se normalizan aquí y no en el intérprete.
 */
export function textoDelMensaje(m: Record<string, unknown>): string | null {
  const dentro = <T>(clave: string): T | undefined => m[clave] as T | undefined;

  const texto = dentro<{ body?: string }>('text')?.body;
  if (texto) return texto;

  // Botón de respuesta rápida de una plantilla.
  const boton = dentro<{ text?: string }>('button')?.text;
  if (boton) return boton;

  // Botones y listas interactivas.
  const interactivo = dentro<{
    button_reply?: { title?: string };
    list_reply?: { title?: string };
  }>('interactive');
  const elegido = interactivo?.button_reply?.title ?? interactivo?.list_reply?.title;
  if (elegido) return elegido;

  /*
   * Una REACCIÓN (👍, ❤️ sobre un mensaje) llega como un mensaje más. Se
   * guarda el emoji para que el panel diga «Reaccionó 👍»; el bot no la
   * contesta (ver `esReaccion` en el bot). Quitar la reacción llega sin emoji.
   */
  const reaccion = dentro<{ emoji?: string }>('reaction');
  if (reaccion) return reaccion.emoji?.trim() || null;

  /*
   * EDITÓ UN MENSAJE (29/12, con el celular del doctor conectado): Meta manda el
   * texto nuevo dentro de `edit.message`. Se lee ese; sin esto el panel decía
   * «algo que no sabemos leer» y el bot lo habría tomado por una foto.
   */
  const editado = dentro<{ message?: Record<string, unknown> }>('edit')?.message;
  if (editado) return textoDelMensaje(editado);

  // Foto o documento con pie de foto.
  for (const clave of ['image', 'video', 'document', 'audio'] as const) {
    const pie = dentro<{ caption?: string }>(clave)?.caption;
    if (pie) return pie;
  }

  return null;
}

export interface Interpretado {
  mensajes: MensajeEntrante[];
  /** Cuántos acuses (entregado, leído, falló) traía la carga. */
  estados: number;
  /** Los acuses, para guardarlos aparte (ver `acuses.ts`). */
  acuses: Acuse[];
}

/**
 * Convierte la carga de Meta en una lista plana de mensajes.
 *
 * Los `statuses` —«entregado», «leído», «falló»— NO entran al buzón: no son
 * mensajes de nadie, y el bot contestaría a sus propios acuses. Pero ya no se
 * tiran: van aparte, a `acuses.ts`. Tirarlos fue lo que ocultó durante días
 * que ningún recordatorio llegaba.
 *
 * Nada de esto lanza excepciones por un campo raro: Meta añade tipos de mensaje
 * cada tanto, y un formato nuevo que no se sabe leer tiene que quedar guardado
 * en crudo, no tumbar la petición entera y perderse.
 */
/**
 * Quita el carácter NUL de todos los textos. Postgres no lo admite ni en `text`
 * ni en `jsonb`: un mensaje con uno hacía fallar el guardado, Meta reintentaba el
 * lote entero durante días y los mensajes de detrás no se guardaban nunca.
 */
export function sinNulos<T>(valor: T): T {
  if (typeof valor === 'string') return valor.replace(/\u0000/g, '') as T;
  if (Array.isArray(valor)) return valor.map(sinNulos) as T;
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, sinNulos(v)])) as T;
  }
  return valor;
}

export function interpretar(carga: unknown): Interpretado {
  const datos = (carga ?? {}) as Carga;
  const mensajes: MensajeEntrante[] = [];
  const acuses: Acuse[] = [];
  let estados = 0;

  for (const entrada of datos.entry ?? []) {
    for (const cambio of entrada.changes ?? []) {
      const valor = cambio.value;
      if (!valor) continue;

      estados += valor.statuses?.length ?? 0;
      acuses.push(...acusesDe(valor.statuses));

      /*
       * Qué llegó, en CLAVES y nada más.
       *
       * Esto se añadió después de pasar media tarde a ciegas: el log decía
       * «mensaje sin id o sin remitente, descartado» y no había forma de saber
       * qué nos había mandado Meta, porque lo que no se entiende se tira sin
       * dejar rastro. Un webhook que descarta en silencio es un webhook que no
       * se puede depurar.
       *
       * Van los NOMBRES de los campos, nunca su contenido: así se ve si Meta
       * manda `messages`, `message_echoes`, `statuses` o algo que no sabemos
       * leer, sin que el texto de un paciente acabe en los logs de Vercel —que
       * es justo lo que se comparte cuando se depura algo.
       */
      log.info('cambio recibido', {
        campo: cambio.field ?? '(sin campo)',
        claves: Object.keys(valor).join(','),
        mensajes: valor.messages?.length ?? 0,
        estados: valor.statuses?.length ?? 0,
      });

      const telefonoNuestro = valor.metadata?.phone_number_id ?? '';

      /*
       * El nombre del perfil viene en `contacts`, en paralelo a `messages`, y
       * se cruzan por `wa_id`. Es como la persona se llama a sí misma en
       * WhatsApp: sirve para saludar, NO para identificar a un paciente.
       */
      const nombres = new Map<string, string>();
      for (const contacto of valor.contacts ?? []) {
        const nombre = contacto.profile?.name;
        if (!nombre) continue;
        // Se indexa por los dos: el mensaje puede venir con teléfono o con BSUID.
        if (contacto.wa_id) nombres.set(contacto.wa_id, nombre);
        if (contacto.user_id) nombres.set(contacto.user_id, nombre);
      }

      for (const m of valor.messages ?? []) {
        const wamid = typeof m.id === 'string' ? m.id : '';
        /*
         * De quién viene, y esto cambió debajo de los pies en abril de 2026.
         *
         * Meta dejó de mandar SIEMPRE el teléfono (`from`). Ahora lo manda solo
         * si hubo trato con ese paciente en los últimos 30 días desde ESE número
         * del centro; si no, manda únicamente `from_user_id`, un identificador
         * opaco que ellos llaman BSUID y que vale solo dentro de este portafolio.
         *
         * Esto nos tuvo medio día con el bot mudo: el primer mensaje a un número
         * recién conectado nunca cumple la condición de los 30 días —no hay
         * historial que valga—, así que llegaba sin `from`, nuestro código lo
         * daba por inválido y lo tiraba. En el log solo quedaba «mensaje sin id
         * o sin remitente».
         *
         * Los dos conviven: el mismo paciente puede llegar hoy con BSUID y
         * mañana, después de que le contestemos, con teléfono. Así que el BSUID
         * es el identificador de verdad y el teléfono es un dato de más que a
         * veces está.
         */
        const bsuid = typeof m.from_user_id === 'string' ? m.from_user_id : '';
        const telefono = typeof m.from === 'string' ? m.from : '';
        const de = telefono || bsuid;
        // Sin identificador no hay forma de evitar duplicados, y sin remitente
        // no hay a quién contestar. Cualquiera de las dos cosas lo invalida.
        if (!wamid || !de) {
          /*
           * Se dice QUÉ faltaba y qué campos traía, no solo que se descartó.
           *
           * La versión muda de este aviso nos costó una tarde: se veía el
           * mensaje descartado y no había manera de saber si Meta mandaba otro
           * formato, si era un eco de nuestros propios mensajes o si el campo
           * suscrito no era el que creíamos. Con las claves delante se sabe en
           * un vistazo, y siguen sin salir ni el texto ni el teléfono.
           */
          log.warn('mensaje sin id o sin remitente, descartado', {
            tieneId: Boolean(wamid),
            tieneRemitente: Boolean(de),
            tipo: typeof m.type === 'string' ? m.type : '(sin tipo)',
            claves: Object.keys(m).join(','),
          });
          continue;
        }

        mensajes.push({
          wamid,
          fromPhone: de,
          fromUserId: bsuid || null,
          toPhoneId: telefonoNuestro,
          kind: typeof m.type === 'string' ? m.type : 'desconocido',
          body: textoDelMensaje(m),
          profileName: nombres.get(de) ?? null,
          sentAt: fechaDeMeta(m.timestamp),
          raw: m as Prisma.InputJsonValue,
        });
      }
    }
  }

  return { mensajes, estados, acuses };
}

/** Meta manda la hora en segundos desde 1970, y como TEXTO. */
export function fechaDeMeta(valor: unknown): Date {
  const segundos = Number(valor);
  if (!Number.isFinite(segundos) || segundos <= 0) return new Date();
  return new Date(segundos * 1000);
}

// ---------------------------------------------------------------------------
// 3. Guardar
// ---------------------------------------------------------------------------

export interface Guardado {
  nuevos: MensajeEntrante[];
  repetidos: number;
}

/**
 * Guarda los mensajes y devuelve SOLO los que no estaban.
 *
 * Meta reenvía el mismo mensaje cuando el webhook tarda, responde con error o
 * simplemente le parece. El `wamid` es único en la tabla, así que el segundo
 * intento choca y se descarta aquí: sin esto, una respuesta lenta se convierte
 * en tres mensajes repetidos y en tres respuestas del bot al paciente.
 *
 * Se insertan de uno en uno y no con `createMany` por eso mismo: hace falta
 * saber CUÁLES son nuevos para contestar solo a esos, y `createMany` únicamente
 * dice cuántos entraron.
 */
export async function guardar(mensajes: MensajeEntrante[]): Promise<Guardado> {
  const nuevos: MensajeEntrante[] = [];
  let repetidos = 0;

  for (const mensaje of mensajes) {
    try {
      await prisma.whatsappMessage.create({ data: mensaje });
      nuevos.push(mensaje);
    } catch (fallo) {
      const esRepetido =
        fallo instanceof Prisma.PrismaClientKnownRequestError && fallo.code === 'P2002';
      if (!esRepetido) throw fallo;
      repetidos += 1;
    }
  }

  return { nuevos, repetidos };
}

/**
 * Lo que puede pasar al recibir. Cada caso es un miembro aparte y no un solo
 * objeto con `resultado: 'a' | 'b' | 'c'`: así TypeScript sabe que donde
 * `resultado` es `'ok'` existen `nuevos` y los demás campos, y donde no, no.
 */
export type Recepcion =
  | { resultado: 'ok'; nuevos: MensajeEntrante[]; repetidos: number; estados: number }
  | { resultado: 'sin-configurar' }
  | { resultado: 'firma-invalida' }
  | { resultado: 'json-invalido' };

/**
 * Todo junto: comprueba, interpreta y guarda.
 *
 * Lo que devuelve es lo que la ruta necesita para decidir el código de estado,
 * y lo que el bot necesitará cuando se conecte: la lista de mensajes nuevos.
 */
export async function recibir(cuerpoCrudo: string, firma: string | null): Promise<Recepcion> {
  if (!webhookConfigurado()) return { resultado: 'sin-configurar' };
  if (!firmaValida(cuerpoCrudo, firma)) return { resultado: 'firma-invalida' };

  let carga: unknown;
  try {
    carga = sinNulos(JSON.parse(cuerpoCrudo));
  } catch {
    return { resultado: 'json-invalido' };
  }

  const { mensajes, estados, acuses } = interpretar(carga);
  const { nuevos, repetidos } = await guardar(mensajes);
  await guardarAcuses(acuses);

  /*
   * Lo propio de un número con coexistencia (26/12): lo que el médico escribió
   * desde su celular, el historial de sus chats y sus contactos. Llega por el
   * mismo webhook con otros campos. Si falla la base, falla la entrega y Meta
   * reintenta: todo se guarda con el `wamid` de Meta, así que reintentar no
   * duplica.
   */
  const { procesarCoexistencia } = await import('./coexistencia');
  await procesarCoexistencia(carga);

  /*
   * Un aviso al equipo que Meta no entregó por las 24 h (131047): se reintenta
   * con la plantilla. Solo actúa si ese wamid es un aviso nuestro al equipo.
   * Import dinámico para no cruzar el webhook con el bot al cargar.
   */
  const sinVentana = acuses.filter((a) => a.estado === 'failed' && a.errores.some((e) => e.codigo === 131047));
  if (sinVentana.length) {
    const { reenviarAvisoConPlantilla } = await import('../bot/equipo');
    for (const a of sinVentana) await reenviarAvisoConPlantilla(a.wamid);
  }

  return { resultado: 'ok', nuevos, repetidos, estados };
}

// ---------------------------------------------------------------------------
// El buzón, para cuando se conecte el bot y para el panel
// ---------------------------------------------------------------------------

/**
 * AQUÍ VIVÍAN `sinAtender()` y `marcarAtendido()`, y se han borrado.
 *
 * Son de antes del bot, de cuando «pendiente» quería decir `handledAt IS NULL`:
 * lo que había entrado y nadie había mirado. Desde que el bot contesta, él
 * sella `handledAt` en TODO lo que entra —también en lo que escala—, así que
 * esa consulta devuelve siempre cero y «no hay nada pendiente» pasó a ser
 * mentira: justo las conversaciones que necesitan a una persona son las que ya
 * están selladas.
 *
 * Lo pendiente de verdad es `needsHuman = true AND humanHandledAt IS NULL`, y
 * así lo consultan las dos pantallas que lo enseñan
 * (`/api/whatsapp/conversaciones` y la de un número). Estas dos funciones no
 * las llamaba nadie en producción: eran una definición caducada esperando a que
 * alguien la usara de buena fe y dejara el buzón del mostrador en blanco.
 */

/** La conversación con un número, para leerla desde el panel. */
export async function conversacion(fromPhone: string, limite = 50) {
  return prisma.whatsappMessage.findMany({
    /* Con dos líneas, solo el chat de la línea en la que se está (26/12). */
    where: { ...(await filtroDeLinea()), fromPhone },
    orderBy: { sentAt: 'desc' },
    take: limite,
  });
}
