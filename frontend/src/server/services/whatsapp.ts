import { env, whatsappConfigured } from '../config/env';
import { createLogger } from '../lib/logger';
import { buildWhatsAppLink, normalizePhone } from '../lib/phone';
import { formatLongEs } from '../lib/datetime';
import { textoValoracionVirtual } from '@/lib/valoracionVirtual';
import {
  fechaEnPalabras,
  horaEnPalabras,
  textoConfirmacionCita,
  textoRecordatorioCita,
  whatsappEnPalabras,
} from '@/lib/mensajesCita';
import { getToken, recordTokenError } from './tokenStore';
import { conexionDe } from '../modules/whatsapp/conexiones';
import { numerosDeLosMedicos, phoneIdDeSalida, tokenDeLaLinea, whatsappDelCentro } from '../modules/whatsapp/lineas';

const log = createLogger('whatsapp');

/**
 * WhatsApp funciona en dos niveles y ambos están implementados:
 *
 *  1. Enlaces wa.me — no requieren token ni aprobación de Meta. Es lo que usan
 *     el botón flotante de la web y los enlaces "escríbenos". Siempre funciona.
 *
 *  2. WhatsApp Cloud API — envía confirmaciones y recordatorios automáticos.
 *     Necesita WHATSAPP_PHONE_NUMBER_ID y WHATSAPP_ACCESS_TOKEN. Si no están,
 *     los envíos se registran en el log y la reserva continúa sin problema.
 */

export interface SendResult {
  sent: boolean;
  reason: string;
  messageId?: string;
  /** Enlace de respaldo para que la recepción escriba manualmente. */
  fallbackLink: string;
}

async function callCloudApi(payload: Record<string, unknown>, porElNumero?: string): Promise<{ id?: string }> {
  /* Por la línea fijada (la del médico de la conversación o de la cita); sin ninguna, la de la doctora. */
  const phoneId = porElNumero || (await phoneIdDeSalida());
  const url = `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${phoneId}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      /* Un número conectado con coexistencia habla con su propio token (ver `tokenDeLaLinea`). */
      Authorization: `Bearer ${await tokenDeLaLinea(phoneId)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
    // Sin tope, una Meta lenta se comía los 60 s de la función y Vercel la cortaba.
    signal: AbortSignal.timeout(20_000),
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`WhatsApp Cloud API: ${text.slice(0, 300)} (HTTP ${response.status})`);
  }

  const data = JSON.parse(text) as { messages?: Array<{ id: string }> };
  return { id: data.messages?.[0]?.id };
}

/**
 * A quién se le manda. Un teléfono, o un BSUID, o las dos cosas.
 *
 * Desde abril de 2026 hay pacientes de los que Meta NO nos da el teléfono: solo
 * un identificador opaco con alcance de portafolio, el BSUID. A esos se les
 * contesta con `recipient` en vez de con `to`, y meter el BSUID en `to` falla.
 *
 * Se admiten los dos a la vez a propósito, porque así llega del webhook y
 * porque Meta define la precedencia: si van los dos, manda el teléfono.
 */
export interface Destino {
  /** Teléfono del paciente, si lo tenemos. */
  telefono?: string | null;
  /** BSUID, el identificador que da Meta cuando no da el teléfono. */
  userId?: string | null;
}

/**
 * Traduce un destino a los campos que entiende la Cloud API.
 *
 * Con teléfono va `to`; sin teléfono va `recipient` con el BSUID. `recipient_type`
 * sigue siendo `individual` en los dos casos —no existe ningún «user_id» ahí,
 * que es el error fácil de cometer leyendo el cambio por encima—.
 */
function paraQuien(destino: Destino): { campos: Record<string, unknown>; etiqueta: string } | null {
  const telefono = destino.telefono ? normalizePhone(destino.telefono) : '';
  if (telefono) {
    // En los logs, solo los últimos 4 dígitos: el teléfono de un paciente es un dato suyo.
    return { campos: { recipient_type: 'individual', to: telefono }, etiqueta: `…${telefono.slice(-4)}` };
  }
  if (destino.userId) {
    return {
      campos: { recipient_type: 'individual', recipient: destino.userId },
      etiqueta: `usuario ${destino.userId.slice(0, 12)}…`,
    };
  }
  return null;
}

/** Acepta un teléfono suelto o un destino completo. Lo primero es lo de siempre. */
function comoDestino(to: string | Destino): Destino {
  return typeof to === 'string' ? { telefono: to } : to;
}

/**
 * Anota en la base el último error de Meta, y NUNCA se convierte en el error que
 * sube.
 *
 * ESTO ERA UN BUG DE VERDAD, y es el que dejó la pantalla de WhatsApp del panel
 * contestando «Ocurrió un error inesperado. Intenta de nuevo.».
 *
 * El `catch` de `sendText` hacía `await recordTokenError(...)` a pelo. Eso es
 * una ESCRITURA EN BASE DE DATOS dentro del manejador de un error, o sea el
 * sitio donde menos se puede dar por hecho que algo funciona: si esa escritura
 * fallaba —la tabla `integration_tokens` sin migrar, la base sin conexiones
 * libres, un corte— la excepción nueva se escapaba del catch y se llevaba por
 * delante la vieja. Y la vieja era la buena: era el motivo de Meta, el único
 * texto que dice qué arreglar («el token caducó», «ese número no está en la
 * lista»).
 *
 * Así que un envío que se podía explicar en una línea salía por la API como un
 * 500 sin explicación, y el motivo real no quedaba en ningún sitio porque la
 * función que lo guardaba era justamente la que había fallado.
 *
 * El arreglo no es «que no falle»: es que su fallo NO PUEDA TAPAR NADA. Dejar
 * constancia del error es un extra —sirve para el aviso rojo de Integraciones—,
 * nunca una condición para poder contestar qué pasó.
 */
async function anotarElUltimoFallo(mensaje: string): Promise<void> {
  try {
    await recordTokenError('whatsapp', mensaje);
  } catch (fallo) {
    /*
     * Al log y se sigue. Se recorta porque un error de Prisma trae la consulta
     * entera detrás y lo que hace falta aquí es saber que la anotación no se
     * pudo hacer, no leerse las tripas del cliente.
     */
    log.error('no se pudo anotar en la base el último error de WhatsApp', {
      detalle: String(fallo).slice(0, 300),
    });
  }
}

/**
 * Envía texto libre. Solo permitido dentro de la ventana de 24 h de Meta.
 *
 * NO LANZA NUNCA, y eso es parte de su contrato, no una casualidad: todo lo que
 * puede ir mal sale por `sent: false` con el motivo en `reason`. Quien llama
 * decide qué hacer con el motivo —el panel lo enseña tal cual, el bot lo anota—,
 * y para eso tiene que llegarle.
 *
 * Se dice aquí porque dejó de ser verdad una vez y costó un 500 en producción:
 * la escritura de `recordTokenError` dentro del `catch` podía fallar y la
 * excepción salía por encima de la respuesta, tapando el motivo de Meta. Está
 * explicado en `anotarElUltimoFallo`.
 */
export async function sendText(to: string | Destino, body: string): Promise<SendResult> {
  const destino = comoDestino(to);
  const quien = paraQuien(destino);

  /*
   * El enlace de respaldo solo se puede armar con un teléfono: `wa.me` no sabe
   * nada de BSUIDs. Cuando no hay teléfono se devuelve vacío, y quien lo use
   * tiene que contar con eso en vez de enseñar un enlace roto.
   */
  const fallbackLink = destino.telefono ? buildWhatsAppLink(normalizePhone(destino.telefono), body) : '';

  if (!quien) {
    log.error('Envío sin destinatario: ni teléfono ni identificador de usuario');
    return { sent: false, reason: 'No hay a quién enviarle', fallbackLink };
  }

  if (!whatsappConfigured) {
    // Sin el enlace: lleva el teléfono y el mensaje entero del paciente.
    log.info('Envío omitido (Cloud API sin configurar)');
    return { sent: false, reason: 'WhatsApp Cloud API no configurada', fallbackLink };
  }

  try {
    const result = await callCloudApi({
      ...quien.campos,
      type: 'text',
      text: { preview_url: true, body },
    });
    log.info(`Mensaje enviado a ${quien.etiqueta}`);
    return { sent: true, reason: 'Enviado', messageId: result.id, fallbackLink };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error('Falló el envío', message);
    await anotarElUltimoFallo(message);
    return { sent: false, reason: message, fallbackLink };
  }
}

/* ------------------------------------------------------------------ *
 * Archivos: fotos, videos, documentos y audios
 * ------------------------------------------------------------------ */

export type TipoDeArchivo = 'image' | 'video' | 'document' | 'audio';

/** Qué clase de mensaje de WhatsApp le toca a un tipo de archivo. */
export function tipoDeArchivo(contentType: string): TipoDeArchivo {
  const tipo = contentType.split(';')[0].trim().toLowerCase();
  if (tipo === 'image/jpeg' || tipo === 'image/png') return 'image';
  if (tipo === 'video/mp4' || tipo === 'video/3gpp') return 'video';
  if (tipo.startsWith('audio/')) return 'audio';
  return 'document';
}

/** ¿La dirección es de un servidor de Meta? Solo a esos se les manda el token. */
export function esDeMeta(direccion: string): boolean {
  try {
    const u = new URL(direccion);
    return (
      u.protocol === 'https:' &&
      /(^|\.)(fbsbx\.com|whatsapp\.net|facebook\.com|fbcdn\.net)$/.test(u.hostname)
    );
  } catch {
    return false;
  }
}

const grafo = (ruta: string) => `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${ruta}`;

/**
 * Baja de Meta un archivo que mandó un paciente. Son dos pasos: el id del
 * archivo da una URL de un solo uso, y esa URL se baja con el mismo token. La
 * URL caduca en minutos, por eso se baja en cuanto llega y se guarda en el
 * bucket (ver `archivosDelChat.ts`). Lanza si algo falla: quien llama decide.
 */
export async function descargarDeMeta(
  mediaId: string,
  topeBytes = 16 * 1024 * 1024,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  /* El archivo es de la cuenta de la línea en la que se está: con coexistencia, la del médico. */
  const auth = { Authorization: `Bearer ${await tokenDeLaLinea()}` };
  const info = await fetch(grafo(encodeURIComponent(mediaId)), { headers: auth, signal: AbortSignal.timeout(15_000) });
  if (!info.ok) throw new Error(`Meta no dio el archivo ${mediaId} (HTTP ${info.status})`);
  const { url, mime_type, file_size } = (await info.json()) as {
    url?: string;
    mime_type?: string;
    file_size?: number | string;
  };
  if (!url) throw new Error('Meta no devolvió la dirección del archivo');
  // Antes se bajaba entero (Meta deja documentos de 100 MB) y DESPUÉS se miraba el tamaño.
  if (Number(file_size) > topeBytes) throw new Error(`El archivo pesa ${file_size} bytes: no se guarda`);
  // El token de Meta solo viaja a un servidor de Meta.
  if (!esDeMeta(url)) throw new Error('Meta devolvió una dirección de archivo que no es suya');
  const archivo = await fetch(url, { headers: auth, signal: AbortSignal.timeout(30_000) });
  if (!archivo.ok) throw new Error(`No se pudo bajar el archivo de Meta (HTTP ${archivo.status})`);
  return {
    bytes: new Uint8Array(await archivo.arrayBuffer()),
    contentType: mime_type ?? archivo.headers.get('content-type') ?? 'application/octet-stream',
  };
}

/**
 * Sube un archivo a Meta para poder mandarlo. Devuelve el id, que vale unos
 * treinta días (quien llama puede guardarlo para no subirlo cada vez).
 */
export async function subirAMeta(bytes: Uint8Array, contentType: string, nombre: string): Promise<string> {
  const formulario = new FormData();
  formulario.append('messaging_product', 'whatsapp');
  formulario.append('type', contentType);
  formulario.append('file', new Blob([new Uint8Array(bytes)], { type: contentType }), nombre);
  const phoneId = await phoneIdDeSalida();
  const respuesta = await fetch(grafo(`${phoneId}/media`), {
    method: 'POST',
    headers: { Authorization: `Bearer ${await tokenDeLaLinea(phoneId)}` },
    body: formulario,
    signal: AbortSignal.timeout(30_000),
  });
  const texto = await respuesta.text();
  if (!respuesta.ok) throw new Error(`Meta no aceptó el archivo: ${texto.slice(0, 200)} (HTTP ${respuesta.status})`);
  const { id } = JSON.parse(texto) as { id?: string };
  if (!id) throw new Error('Meta no devolvió el id del archivo');
  return id;
}

/**
 * Manda un archivo ya subido a Meta. Como `sendText`, NO LANZA: todo sale por
 * `sent: false` con el motivo. Igual que el texto libre, solo llega dentro de
 * la ventana de 24 horas.
 */
export async function sendMedia(
  to: string | Destino,
  archivo: { tipo: TipoDeArchivo; mediaId: string; pie?: string; nombre?: string },
): Promise<SendResult> {
  const destino = comoDestino(to);
  const quien = paraQuien(destino);
  if (!quien) return { sent: false, reason: 'No hay a quién enviarle', fallbackLink: '' };
  if (!whatsappConfigured) return { sent: false, reason: 'WhatsApp Cloud API no configurada', fallbackLink: '' };
  try {
    const cuerpo: Record<string, unknown> = { id: archivo.mediaId };
    // Los audios no llevan pie de foto; los documentos llevan además su nombre.
    if (archivo.pie && archivo.tipo !== 'audio') cuerpo.caption = archivo.pie.slice(0, 1000);
    if (archivo.tipo === 'document' && archivo.nombre) cuerpo.filename = archivo.nombre;
    const result = await callCloudApi({ ...quien.campos, type: archivo.tipo, [archivo.tipo]: cuerpo });
    log.info(`Archivo (${archivo.tipo}) enviado a ${quien.etiqueta}`);
    return { sent: true, reason: 'Enviado', messageId: result.id, fallbackLink: '' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error('Falló el envío de un archivo', message);
    return { sent: false, reason: message, fallbackLink: '' };
  }
}

/**
 * Lo que se le puede pedir a un envío de plantilla, aparte de las variables.
 *
 * Es un objeto y no dos parámetros sueltos porque el cuarto argumento de
 * `sendTemplate` ya era el idioma. Se admiten las dos formas —una cadena sigue
 * significando el idioma— por el mismo motivo que `to` admite un teléfono
 * suelto o un `Destino` entero: la firma vieja no deja de valer y ninguna
 * llamada que ya funcionaba tiene que tocarse para añadir esto.
 */
export interface OpcionesDePlantilla {
  /** El código de idioma con el que la plantilla está dada de alta en Meta. */
  idioma?: string;
  /**
   * El sufijo del BOTÓN de URL dinámica de la plantilla.
   *
   * Para los tres avisos de cita es el `manageToken` A SECAS, nunca la URL
   * entera: la base (`https://clinilaser.vercel.app/cita/`) la pone la propia
   * plantilla en Meta y aquí solo va lo que se le pega detrás. Mandar la URL
   * completa no da ningún error — le llega al paciente un enlace con el dominio
   * repetido dos veces, que no abre nada.
   *
   * Que valga como trozo de dirección web no es casualidad ni hay que
   * comprobarlo aquí: `tokenDeEnlace` (`server/lib/tokens.ts`) lo saca de
   * `randomBytes(24).toString('base64url')`, y `base64url` existe justamente
   * para eso — su alfabeto es `A-Z a-z 0-9 - _` y nada más, sin los `+`, `/` ni
   * `=` del base64 normal, que son los que habría que escapar. Tampoco hay
   * saltos de línea, tabuladores ni espacios, que son los caracteres por los que
   * Meta rechaza un sufijo.
   *
   * Pasarlo NO basta para que salga el botón: hace falta además que
   * `WHATSAPP_TEMPLATES_CON_BOTON` esté encendida. Ver `plantillasLlevanBoton`.
   */
  sufijoDelBoton?: string | null;
}

/** Acepta el idioma suelto —como antes— o el objeto de opciones completo. */
function comoOpciones(opciones?: string | OpcionesDePlantilla): OpcionesDePlantilla {
  return typeof opciones === 'string' ? { idioma: opciones } : (opciones ?? {});
}

/**
 * ¿Las plantillas de Meta ya tienen el botón de URL dinámica?
 *
 * La explicación larga de por qué esto es una variable de entorno y no una
 * constante está en `WHATSAPP_TEMPLATES_CON_BOTON`, en `server/config/env.ts`.
 * En corto: el código y las plantillas de Meta no pueden cambiar en el mismo
 * minuto, y Meta rechaza el envío tanto si falta el parámetro del botón como si
 * sobra, así que hace falta algo que se encienda cuando las dos mitades encajen.
 *
 * Se exporta porque quien manda una plantilla necesita saberlo ANTES de llamar:
 * con el interruptor encendido, una plantilla sin su sufijo es un envío que Meta
 * va a rechazar, y eso se puede explicar mucho mejor antes de intentarlo que
 * traduciendo después el error de Meta. Lo usa la ruta de plantillas del panel.
 */
export function plantillasLlevanBoton(): boolean {
  return Boolean(env.WHATSAPP_TEMPLATES_CON_BOTON);
}

/**
 * Plantillas que se están reemplazando en Meta (28/12): la vieja → la nueva.
 *
 * Editar una plantilla la deja en revisión, y mientras tanto no sale: con el
 * recordatorio eso son las citas de mañana sin avisar. Por eso la versión de
 * usted se creó aparte: se intenta esa y, si Meta todavía no la aprueba, va la
 * de siempre.
 */
export const VERSION_NUEVA: Record<string, string> = { recordatorio_cita: 'recordatorio_cita_usted' };

/**
 * ¿Falló por la plantilla (1320xx) o por la forma de pago (131042)? Meta la
 * rechazó sin mandarla. Con cualquier otro fallo, repetir podría mandarla dos veces.
 */
const esDeLaPlantilla = (error: unknown) => /\b(1320\d\d|131042)\b/.test(String(error));

/**
 * Envía una plantilla aprobada. Es lo correcto para el primer contacto,
 * porque fuera de la ventana de 24 h Meta solo acepta plantillas.
 */
export async function sendTemplate(
  to: string | Destino,
  templateName: string,
  variables: string[],
  opciones: string | OpcionesDePlantilla = {},
): Promise<SendResult> {
  const { idioma: languageCode = 'es', sufijoDelBoton } = comoOpciones(opciones);
  const destino = comoDestino(to);
  const quien = paraQuien(destino);
  const fallbackLink = destino.telefono
    ? buildWhatsAppLink(normalizePhone(destino.telefono), variables.join(' · '))
    : '';

  if (!quien) {
    log.error('Plantilla sin destinatario: ni teléfono ni identificador de usuario');
    return { sent: false, reason: 'No hay a quién enviarle', fallbackLink };
  }

  if (!whatsappConfigured) {
    return { sent: false, reason: 'WhatsApp Cloud API no configurada', fallbackLink };
  }

  /*
   * Los componentes de la plantilla, en una lista que se va llenando.
   *
   * Se arma así y no con un literal con condicionales dentro para que la
   * garantía importante sea estructural y no haya que confiar en leerla: con el
   * interruptor apagado el `if` del botón no entra, la lista queda con el
   * componente de cuerpo y nada más, y `components` sale EXACTAMENTE igual que
   * antes de que esta función supiera lo que es un botón —misma forma, mismo
   * orden, y `undefined` cuando no hay variables—. El camino viejo no se
   * reconstruye con otro código: es el mismo código con una rama menos.
   */
  const componentes: Array<Record<string, unknown>> = [];

  if (variables.length) {
    componentes.push({
      type: 'body',
      parameters: variables.map((text) => ({ type: 'text', text })),
    });
  }

  /*
   * El componente del botón de URL dinámica.
   *
   * `index: '0'` es el número del botón DENTRO de la plantilla, no el número de
   * parámetro: las tres plantillas llevan un solo botón, así que siempre es el
   * cero. Va como cadena porque es lo que pide la Cloud API, que aquí no acepta
   * un número aunque lo parezca.
   *
   * `sub_type: 'url'` lo distingue de un botón de respuesta rápida, que lleva
   * otra forma y otro parámetro. Y el botón tiene UN único parámetro, el sufijo,
   * porque la plantilla tiene un solo `{{1}}` en su URL.
   *
   * Las dos condiciones son necesarias y ninguna sobra: sin interruptor es que
   * las plantillas de Meta todavía no tienen botón, y sin sufijo es que quien
   * llama no tenía token que mandar. En los dos casos mandar el componente haría
   * que Meta rechazara el envío entero por número de parámetros.
   */
  if (sufijoDelBoton && plantillasLlevanBoton()) {
    componentes.push({
      type: 'button',
      sub_type: 'url',
      index: '0',
      parameters: [{ type: 'text', text: sufijoDelBoton }],
    });
  }

  const mandar = (nombre: string, porElNumero?: string) =>
    callCloudApi({
      /*
       * Las plantillas también van por `recipient` cuando no hay teléfono.
       * Las de utilidad y las de marketing funcionan con BSUID; las únicas que
       * NO son las de autenticación de un toque y de código copiable, que
       * exigen teléfono sí o sí. Aquí no mandamos de esas.
       */
      ...quien.campos,
      type: 'template',
      template: {
        name: nombre,
        language: { code: languageCode },
        components: componentes.length ? componentes : undefined,
      },
    }, porElNumero);

  /* La versión nueva y, si Meta no la tiene aprobada, la de siempre. */
  const mandarLaQueSirva = async (porElNumero?: string) => {
    const nueva = VERSION_NUEVA[templateName];
    if (!nueva) return mandar(templateName, porElNumero);
    try {
      return await mandar(nueva, porElNumero);
    } catch (error) {
      if (!esDeLaPlantilla(error)) throw error;
      return mandar(templateName, porElNumero);
    }
  };

  try {
    let result: { id?: string };
    try {
      result = await mandarLaQueSirva();
    } catch (error) {
      /*
       * Un número recién conectado desde el celular tiene su propia cuenta, y
       * Meta tarda en aprobarle las plantillas (o le falta la forma de pago).
       * Mientras tanto el aviso sale por el número del centro, como salía antes
       * de conectarlo: peor es que el paciente se quede sin recordatorio.
       */
      const delCentro = env.WHATSAPP_PHONE_NUMBER_ID;
      const deSalida = await phoneIdDeSalida();
      if (!delCentro || deSalida === delCentro || !(await conexionDe(deSalida)) || !esDeLaPlantilla(error)) throw error;
      log.warn('la plantilla no sale por el número del médico; va por el del centro', { plantilla: templateName });
      try {
        result = await mandarLaQueSirva(delCentro);
      } catch {
        /* Si tampoco sale por ahí, el motivo que sirve es el del número del médico. */
        throw error;
      }
    }
    return { sent: true, reason: 'Plantilla enviada', messageId: result.id, fallbackLink };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error('Falló el envío de plantilla', message);
    /*
     * Una plantilla que falla también se anota, que antes no se hacía.
     *
     * Es la misma información y el mismo sitio donde se lee —el aviso rojo de
     * Integraciones, que sale de `getStatus`—, y las plantillas son justo los
     * envíos que nadie mira en el momento: la confirmación y el recordatorio
     * salen de una tarea programada, sin nadie delante. Si el token caduca, lo
     * primero que falla son estos, y hasta ahora no dejaban rastro en ninguna
     * pantalla: solo en el log, donde no mira nadie del centro.
     *
     * Va por el mismo ayudante blindado, así que esta anotación tampoco puede
     * convertir «la plantilla no está aprobada» en un error sin explicación.
     */
    await anotarElUltimoFallo(message);
    return { sent: false, reason: message, fallbackLink };
  }
}

// ---------------------------------------------------------------------------
// Mensajes del negocio
// ---------------------------------------------------------------------------

export interface AppointmentMessageData {
  contactName: string;
  contactPhone: string;
  serviceName: string;
  startsAt: Date;
  manageToken: string;
  /** El enlace de Meet de una cita virtual (23/12). */
  meetLink?: string | null;
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

/** Los datos del mensaje, resueltos desde el entorno del servidor. */
function datosDelMensaje(data: AppointmentMessageData) {
  return {
    centro: env.CLINIC_NAME,
    sede: env.CLINIC_ADDRESS,
    cuando: fechaEnPalabras(data.startsAt, env.CLINIC_TIMEZONE),
    whatsapp: whatsappEnPalabras(whatsappDelCentro()),
  };
}

export function buildConfirmationText(data: AppointmentMessageData): string {
  return textoConfirmacionCita(datosDelMensaje(data));
}

/** Lo que recibe quien agenda una valoración virtual (ver `lib/valoracionVirtual.ts`). */
export function buildValoracionVirtualText(data: AppointmentMessageData): string {
  const datos = datosDelMensaje(data);
  return textoValoracionVirtual({ cuando: datos.cuando, whatsapp: datos.whatsapp });
}

/**
 * LA VALORACIÓN VIRTUAL, EN LUGAR DE LA CONFIRMACIÓN (13/11). Con plantilla si
 * la hay —una cita del calendario se agenda sin que el paciente haya escrito,
 * y fuera de las 24 h Meta no entrega texto suelto—; si no, texto suelto.
 */
export async function sendValoracionVirtual(data: AppointmentMessageData): Promise<SendResult> {
  if (whatsappConfigured && env.WHATSAPP_TEMPLATE_VALORACION_VIRTUAL) {
    const datos = datosDelMensaje(data);
    const conPlantilla = await sendTemplate(data.contactPhone, env.WHATSAPP_TEMPLATE_VALORACION_VIRTUAL, [datos.cuando, datos.whatsapp]);
    if (conPlantilla.sent) return conPlantilla;
    /* Mientras Meta la revisa, el texto suelto: llega si el paciente escribió en las últimas 24 h. */
  }
  return sendText(data.contactPhone, buildValoracionVirtualText(data));
}

/**
 * LA CITA VIRTUAL POR GOOGLE MEET (23/12). La doctora hace la valoración virtual
 * por videollamada: al confirmarla (ya pagada) y la víspera, al paciente le
 * llega el enlace. Sin enlace no hay nada que mandar: se cae a las
 * instrucciones de siempre.
 */
export function buildCitaVirtualText(data: AppointmentMessageData): string {
  const datos = datosDelMensaje(data);
  return [
    `Hola ${firstName(data.contactName)}, su cita virtual con ${datos.centro} es el ${datos.cuando} y se hace por videollamada de Google Meet.`,
    '',
    `A la hora de la cita entre con este enlace: ${data.meetLink ?? ''}`,
    '',
    'Busque un lugar bien iluminado y tenga el cabello seco, limpio y sin productos. Si necesita cambiar la cita, respóndanos por aquí.',
  ].join('\n');
}

export async function sendCitaVirtual(data: AppointmentMessageData): Promise<SendResult> {
  if (!data.meetLink) return sendValoracionVirtual(data);
  if (whatsappConfigured && env.WHATSAPP_TEMPLATE_CITA_VIRTUAL) {
    const datos = datosDelMensaje(data);
    const conPlantilla = await sendTemplate(data.contactPhone, env.WHATSAPP_TEMPLATE_CITA_VIRTUAL, [
      firstName(data.contactName),
      datos.cuando,
      data.meetLink,
    ]);
    /* Mientras Meta la revisa, el texto suelto: llega si el paciente escribió en las últimas 24 h. */
    if (conPlantilla.sent) return conPlantilla;
  }
  return sendText(data.contactPhone, buildCitaVirtualText(data));
}

/** «$80.000», como se escribe la plata en Colombia. */
export function pesos(valor: number): string {
  return `$${Math.round(valor).toLocaleString('es-CO').replace(/,/g, '.')}`;
}

/**
 * LA VALORACIÓN SE PAGA ANTES (23/12). Lo pidió la doctora: $80.000 la primera
 * vez, por transferencia, y se descuenta si inicia un tratamiento capilar. La
 * cita queda apartada SIN CONFIRMAR; el paciente manda la foto del comprobante
 * y recepción la confirma. Las cuentas NO van en el mensaje: el paciente
 * responde y se las da el bot (están en las preguntas del centro) o el equipo.
 */
export function buildValoracionPagoText(data: AppointmentMessageData, precio: number): string {
  const datos = datosDelMensaje(data);
  return [
    `Hola ${firstName(data.contactName)}, le escribimos de ${datos.centro}. Su valoración quedó apartada para el ${datos.cuando}.`,
    '',
    `Para confirmarla, la valoración tiene un valor de ${pesos(precio)} y se paga antes de la cita por transferencia. Si inicia un tratamiento capilar, ese valor se le descuenta.`,
    '',
    'Responda este mensaje y le enviamos los datos de las cuentas. Cuando haga el pago, envíenos por aquí la foto del comprobante y le confirmamos la cita.',
  ].join('\n');
}

export async function sendValoracionPago(data: AppointmentMessageData, precio: number): Promise<SendResult> {
  if (whatsappConfigured && env.WHATSAPP_TEMPLATE_VALORACION_PAGO) {
    const datos = datosDelMensaje(data);
    const conPlantilla = await sendTemplate(data.contactPhone, env.WHATSAPP_TEMPLATE_VALORACION_PAGO, [
      firstName(data.contactName),
      datos.cuando,
      pesos(precio),
    ]);
    if (conPlantilla.sent) return conPlantilla;
  }
  return sendText(data.contactPhone, buildValoracionPagoText(data, precio));
}

/** EL SALDO PENDIENTE (23/12), con el botón de «Por cobrar». */
export interface SaldoPendienteData {
  contactName: string;
  contactPhone: string;
  saldo: number;
  concepto: string;
}

export function buildSaldoPendienteText(data: SaldoPendienteData): string {
  return [
    `Hola ${firstName(data.contactName)}, le escribimos de ${env.CLINIC_NAME}. Le recordamos que tiene un saldo pendiente de ${pesos(data.saldo)} por ${data.concepto}.`,
    '',
    'Si ya hizo el pago, envíenos por este chat la foto del comprobante. Si tiene alguna duda, respóndanos por aquí y con gusto le ayudamos.',
  ].join('\n');
}

export async function sendSaldoPendiente(data: SaldoPendienteData): Promise<SendResult> {
  if (whatsappConfigured && env.WHATSAPP_TEMPLATE_SALDO_PENDIENTE) {
    const conPlantilla = await sendTemplate(data.contactPhone, env.WHATSAPP_TEMPLATE_SALDO_PENDIENTE, [
      firstName(data.contactName),
      pesos(data.saldo),
      data.concepto,
    ]);
    if (conPlantilla.sent) return conPlantilla;
  }
  return sendText(data.contactPhone, buildSaldoPendienteText(data));
}

/**
 * El mensaje de la víspera: recuerda, dice dónde es y pide respuesta.
 *
 * Lleva la sede y el WhatsApp igual que la confirmación, porque desde que se
 * juntaron los dos mensajes en uno este es el único que recibe el paciente el
 * día antes. Sale de la misma plantilla que usa el panel: el texto tiene que
 * ser idéntico salga por donde salga.
 */
export function buildReminderText(data: AppointmentMessageData): string {
  const datos = datosDelMensaje(data);
  return textoRecordatorioCita({
    centro: datos.centro,
    hora: horaEnPalabras(data.startsAt, env.CLINIC_TIMEZONE),
    sede: datos.sede,
    whatsapp: datos.whatsapp,
  });
}

/** Aviso al paciente de que su seguimiento tiene una sesión nueva registrada. */
export function buildSessionUpdateText(
  patientName: string,
  sessionNumber: number,
  totalSessions: number,
  publicToken: string,
): string {
  return [
    `Hola ${firstName(patientName)}, ya registramos su sesión ${sessionNumber} de ${totalSessions} 💚`,
    ``,
    `Vea sus fotos de avance, las indicaciones de cuidado en casa y su próxima cita aquí:`,
    `${env.PUBLIC_WEB_URL}/seguimiento/${publicToken}`,
    ``,
    `Este enlace es personal, no lo comparta.`,
  ].join('\n');
}

export async function sendAppointmentConfirmation(
  data: AppointmentMessageData,
): Promise<SendResult> {
  const text = buildConfirmationText(data);

  // Fuera de la ventana de 24 h Meta exige plantilla, así que si hay una
  // configurada se usa esa; si no, se intenta texto libre.
  if (whatsappConfigured && env.WHATSAPP_TEMPLATE_CONFIRMATION) {
    const conPlantilla = await sendTemplate(
      data.contactPhone,
      env.WHATSAPP_TEMPLATE_CONFIRMATION,
      [
        firstName(data.contactName),
        data.serviceName,
        formatLongEs(data.startsAt, env.CLINIC_TIMEZONE),
      ],
      /*
       * El token va SIEMPRE, encendido o apagado el interruptor. Quien decide si
       * acaba en el envío es `sendTemplate`, y está hecho así a propósito:
       * repartir esa decisión por las tres funciones de aviso sería tener tres
       * sitios donde olvidarla el día que se encienda la variable.
       */
      { sufijoDelBoton: data.manageToken },
    );
    if (conPlantilla.sent) return conPlantilla;
    /* Mientras Meta la revisa, el texto suelto: llega si el paciente escribió en las últimas 24 h. */
  }

  return sendText(data.contactPhone, text);
}

/**
 * Aviso al paciente de que su cita cambió de hora.
 *
 * Va con plantilla por el mismo motivo que la confirmación y el recordatorio, y
 * aquí el motivo pesa MÁS que en los otros dos: una cita se reprograma días
 * después de que el paciente escribiera, así que la ventana de 24 horas está
 * cerrada casi siempre y Meta rechaza el texto libre.
 *
 * Esto estaba mandándose como texto suelto y el fallo se tragaba en un
 * `.catch()`: la cita se movía, el paciente no se enteraba, y en el panel no
 * quedaba ni rastro de que el aviso no había salido. El peor de los tres
 * mensajes al paciente para dejarlo al azar.
 */
export async function sendAppointmentReschedule(
  data: AppointmentMessageData,
): Promise<SendResult> {
  if (whatsappConfigured && env.WHATSAPP_TEMPLATE_RESCHEDULE) {
    const conPlantilla = await sendTemplate(
      data.contactPhone,
      env.WHATSAPP_TEMPLATE_RESCHEDULE,
      [
        firstName(data.contactName),
        data.serviceName,
        formatLongEs(data.startsAt, env.CLINIC_TIMEZONE),
      ],
      /*
       * Aquí el botón es el que más falta hace de los tres. Una cita que se mueve
       * cambia de estado a PENDIENTE —lo hace `reschedule` en el servicio de
       * citas—, así que el paciente tiene que volver a confirmar; sin botón ni
       * enlace, el aviso le cuenta el cambio y no le deja decir si le sirve.
       */
      { sufijoDelBoton: data.manageToken },
    );
    if (conPlantilla.sent) return conPlantilla;
    /* Mientras Meta la revisa, el texto suelto: llega si el paciente escribió en las últimas 24 h. */
  }
  /*
   * Sin plantilla configurada se intenta en texto libre, que es lo que había
   * antes: dentro de la ventana funciona y fuera de ella falla. Es un respaldo,
   * no el camino bueno; el camino bueno es poner WHATSAPP_TEMPLATE_RESCHEDULE.
   */
  return sendText(data.contactPhone, buildRescheduleText(data));
}

/** El texto de respaldo, para cuando no hay plantilla aprobada todavía. */
export function buildRescheduleText(data: AppointmentMessageData): string {
  return [
    `Hola ${firstName(data.contactName)}, reprogramamos su cita en ${env.CLINIC_NAME}.`,
    '',
    `🧴 ${data.serviceName}`,
    `📅 Nueva fecha: ${formatLongEs(data.startsAt, env.CLINIC_TIMEZONE)}`,
    '',
    `${env.PUBLIC_WEB_URL}/cita/${data.manageToken}`,
  ].join('\n');
}

export async function sendAppointmentReminder(
  data: AppointmentMessageData,
): Promise<SendResult> {
  /* La virtual no tiene sede: la víspera le llega otra vez el enlace de Meet (23/12). */
  if (data.meetLink) return sendCitaVirtual(data);
  if (whatsappConfigured && env.WHATSAPP_TEMPLATE_REMINDER) {
    return sendTemplate(
      data.contactPhone,
      env.WHATSAPP_TEMPLATE_REMINDER,
      [
        firstName(data.contactName),
        data.serviceName,
        formatLongEs(data.startsAt, env.CLINIC_TIMEZONE),
      ],
      { sufijoDelBoton: data.manageToken },
    );
  }
  return sendText(data.contactPhone, buildReminderText(data));
}

/**
 * EL AVISO DE «CANCELÓ SU CITA, ¿LA REAGENDAMOS?», a la semana y una sola vez.
 *
 * Lo pidió el centro, y el motivo es el que se ve en la agenda: una cita que
 * se cancela y no se vuelve a pedir es un paciente que se fue sin que nadie se
 * entere, con su tratamiento apuntado en una fila que ya nadie mira.
 *
 * El tratamiento va DENTRO del mensaje a propósito: «¿le reagendamos la
 * mesoterapia?» es una frase de alguien que se acuerda de quién es; «¿quiere
 * agendar una cita?» es publicidad. Es la diferencia entre las dos y lo único
 * que hace que valga la pena mandarlo.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * POR QUÉ NO SALE HASTA QUE NO HAYA PLANTILLA
 * ──────────────────────────────────────────────────────────────────────────
 *
 * Este mensaje llega SIEMPRE fuera de la ventana de 24 horas —se manda a los
 * siete días, y lo último que hizo esa persona fue cancelar—, así que Meta lo
 * rechaza en texto libre sin excepción. Las otras tres funciones de aviso caen
 * al texto libre cuando no hay plantilla, porque alguna vez están dentro de la
 * ventana; esta no cae a nada: devuelve «no se mandó» y lo dice.
 *
 * Y es deliberado que así se quede hasta que el centro apruebe la plantilla en
 * Meta. Mientras `WHATSAPP_TEMPLATE_REENGANCHE` esté vacía, la tarea diaria no
 * manda nada y esos pacientes salen en el panel, en la lista de «cancelaron y
 * no han vuelto», para que recepción los llame o les escriba. Eso funciona
 * desde el primer día y no depende de que Meta apruebe nada.
 */
export async function sendWinBack(data: AppointmentMessageData): Promise<SendResult> {
  if (!whatsappConfigured || !env.WHATSAPP_TEMPLATE_REENGANCHE) {
    /*
     * El enlace de respaldo SÍ se arma, aunque no se mande nada: es un
     * `wa.me` con el texto puesto, y es exactamente lo que le sirve a quien
     * esté en el mostrador para escribirle a mano desde su propio WhatsApp. Es
     * lo que hace que la lista del panel sea útil sin plantilla aprobada.
     */
    return {
      sent: false,
      reason: env.WHATSAPP_TEMPLATE_REENGANCHE
        ? 'WhatsApp Cloud API no configurada'
        : 'sin plantilla de reenganche aprobada',
      fallbackLink: buildWhatsAppLink(normalizePhone(data.contactPhone), buildWinBackText(data)),
    };
  }

  return sendTemplate(data.contactPhone, env.WHATSAPP_TEMPLATE_REENGANCHE, [
    firstName(data.contactName),
    data.serviceName,
  ]);
}

/**
 * Lo que diría ese aviso, para que recepción lo lea en el panel.
 *
 * No se manda: es el texto que se enseña en la lista de «cancelaron y no han
 * vuelto», para que quien llame sepa de qué hablar sin abrir la ficha, y para
 * que el día que se cree la plantilla en Meta se copie de aquí y diga lo mismo
 * que el centro ya venía diciendo por teléfono.
 */
export function buildWinBackText(data: Pick<AppointmentMessageData, 'contactName' | 'serviceName'>): string {
  return (
    `Hola ${firstName(data.contactName)}, le escribimos de ${env.CLINIC_NAME}. ` +
    `Vimos que canceló su cita de ${data.serviceName} y no ha vuelto a agendarla. ` +
    '¿Le buscamos un nuevo día?'
  );
}

/*
 * Aquí vivía `notifyClinic`, el «🔔 Nueva reserva desde …» que se le mandaba al
 * número del propio centro. Está borrada entera, no comentada.
 *
 * Nunca pudo llegar: Meta solo acepta texto libre hacia un número que nos haya
 * escrito en las últimas 24 h, y el del centro no le escribe al bot. Todo lo
 * que mande esta función hacia `env.CLINIC_WHATSAPP` va a seguir fallando,
 * así que tenerla disponible era una trampa para el siguiente que necesitara
 * «avisar al centro de algo». Lo que hay que usar es la campana del panel
 * (`server/services/avisos.ts`).
 */

/**
 * Estado para el panel.
 *
 * Es `async` por una razón concreta: incluye el último error que devolvió Meta,
 * y eso vive en base de datos. Antes el error se guardaba con
 * `recordTokenError` y no se mostraba en ninguna parte, así que un envío que
 * fallaba se veía exactamente igual que uno que salía bien — la cita se creaba,
 * el correo llegaba, y del WhatsApp no quedaba ni rastro ni explicación.
 */
export async function getStatus() {
  const token = await getToken('whatsapp');

  return {
    configured: whatsappConfigured,
    /** El mensaje de Meta tal cual, que es el que dice qué arreglar. */
    lastError: token?.lastError ?? null,
    /* Uno por médico: antes salía un solo número, y podía ser el viejo del centro (28/12). */
    medicos: await numerosDeLosMedicos(),
    apiVersion: env.WHATSAPP_API_VERSION,
    templates: {
      confirmation: env.WHATSAPP_TEMPLATE_CONFIRMATION ?? null,
      reminder: env.WHATSAPP_TEMPLATE_REMINDER ?? null,
    },
    /** Los enlaces wa.me funcionan siempre, con o sin Cloud API. */
    deepLinksAvailable: true,
  };
}
