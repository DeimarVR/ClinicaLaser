import { Prisma } from '@prisma/client';
import { env } from '@/server/config/env';
import { HttpError } from '@/server/lib/httpError';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import {
  CLASE_DEL_AVISO_AL_EQUIPO,
  CLASE_DEL_EQUIPO,
  CLASE_DEL_PANEL,
  CLASE_DEL_RECORDATORIO,
  CLASE_IMPORTADA,
  CLASE_IMPORTADA_NUESTRA,
  clasesNuestras,
} from '@/lib/conversacionWhatsapp';
import { olvidarMedicos } from '@/server/modules/medicos/medicos.service';
import {
  anotarEnLaConexion,
  borrarConexion,
  conexionDe,
  guardarConexion,
  type Conexion,
  type Sincronizacion,
} from './conexiones';
import { conLinea, lineaDelPhoneId } from './lineas';
import { cuentas } from './numerosDeMeta';
import { registrarSalidaDelPanel } from './salidaDelPanel';
import { fechaDeMeta, textoDelMensaje } from './webhook.service';

const log = createLogger('whatsapp-coexistencia');

/**
 * EL WHATSAPP DEL MÉDICO, EN SU CELULAR Y EN EL SISTEMA A LA VEZ (26/12).
 *
 * Meta lo llama «coexistencia»: el número sigue funcionando en la app WhatsApp
 * Business del celular del médico y, además, entra a la API, así que el bot lo
 * contesta y el panel lo ve. Lo que el médico escribe desde el celular le llega
 * al sistema como «eco», y lo que manda el sistema aparece en su celular.
 *
 * Cómo se conecta: desde Configuración › Médicos se abre el registro de Meta
 * con la app de Solventra (es la que Meta aprobó como proveedor de tecnología;
 * la de Clinilaser no puede). Al terminar, Meta devuelve un código de un solo
 * uso; aquí se cambia por el token del número, se le pide a Meta que mande lo
 * de ese número a NUESTRO webhook, y se piden los contactos y el historial.
 *
 * Lo que llega después por el webhook:
 *   · `messages`            — lo que escriben los pacientes, como siempre;
 *   · `smb_message_echoes`  — lo que el médico escribió desde el celular: se
 *                             guarda como respuesta de una persona, y el bot se
 *                             calla en ese chat igual que cuando contesta el
 *                             mostrador (ver `leContestaAlPanel`);
 *   · `history`             — los chats de los últimos seis meses, como
 *                             historial (no se contestan ni abren ventana);
 *   · `smb_app_state_sync`  — los contactos, para ponerle nombre a cada chat.
 */

/* ------------------------------------------------------------------ *
 * ¿Se puede?
 * ------------------------------------------------------------------ */

/** Lo que falta en Vercel para que aparezca el botón. Vacío = listo. */
export function faltaParaCoexistencia(): string[] {
  const faltan: string[] = [];
  if (!env.WHATSAPP_PROVEEDOR_APP_ID) faltan.push('WHATSAPP_PROVEEDOR_APP_ID');
  if (!env.WHATSAPP_PROVEEDOR_APP_SECRET) faltan.push('WHATSAPP_PROVEEDOR_APP_SECRET');
  if (!env.WHATSAPP_PROVEEDOR_CONFIG_ID) faltan.push('WHATSAPP_PROVEEDOR_CONFIG_ID');
  /* Meta llama a nuestro webhook con esta contraseña antes de mandarle nada del número. */
  if (!env.WHATSAPP_VERIFY_TOKEN) faltan.push('WHATSAPP_VERIFY_TOKEN');
  if (!env.WHATSAPP_APP_SECRET) faltan.push('WHATSAPP_APP_SECRET');
  return faltan;
}

/** Lo que necesita el navegador para abrir el registro de Meta. Ninguno es secreto. */
export function datosDelRegistro() {
  return {
    appId: env.WHATSAPP_PROVEEDOR_APP_ID ?? null,
    configId: env.WHATSAPP_PROVEEDOR_CONFIG_ID ?? null,
    version: env.WHATSAPP_API_VERSION,
  };
}

/* ------------------------------------------------------------------ *
 * Hablar con Meta con el token del número
 * ------------------------------------------------------------------ */

const grafo = (ruta: string) => `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${ruta}`;

/** El mensaje de Meta tal cual, que es el que dice qué arreglar. Nunca lleva el token. */
function mensajeDeMeta(texto: string): string {
  return (/"message"\s*:\s*"([^"]+)"/.exec(texto)?.[1] ?? texto).slice(0, 200);
}

async function pedir<T>(token: string, ruta: string, init: RequestInit = {}): Promise<T> {
  const respuesta = await fetch(grafo(ruta), {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  const texto = await respuesta.text();
  if (!respuesta.ok) {
    const mensaje = mensajeDeMeta(texto);
    log.warn('Meta rechazó la consulta', { ruta: ruta.split('?')[0].replace(/\d{6,}/g, '#'), status: respuesta.status, mensaje });
    throw new HttpError(502, `Meta respondió: ${mensaje}`, 'meta');
  }
  return (texto ? JSON.parse(texto) : {}) as T;
}

/**
 * Cambia el código de un solo uso por el token del número.
 *
 * Va con el secreto de la app de Solventra, y por eso solo puede pasar aquí, en
 * el servidor: el navegador recibe el código, nunca el token.
 */
async function canjearCodigo(codigo: string): Promise<string> {
  const url = new URL(grafo('oauth/access_token'));
  url.searchParams.set('client_id', env.WHATSAPP_PROVEEDOR_APP_ID ?? '');
  url.searchParams.set('client_secret', env.WHATSAPP_PROVEEDOR_APP_SECRET ?? '');
  url.searchParams.set('code', codigo);
  const respuesta = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const texto = await respuesta.text();
  if (!respuesta.ok) {
    const mensaje = mensajeDeMeta(texto);
    log.warn('Meta no aceptó el código del registro', { status: respuesta.status, mensaje });
    throw new HttpError(502, `Meta no aceptó el código del registro: ${mensaje}. Vuelve a intentarlo desde el principio.`, 'meta');
  }
  const { access_token } = JSON.parse(texto) as { access_token?: string };
  if (!access_token) throw new HttpError(502, 'Meta no devolvió el token del número.', 'meta');
  return access_token;
}

/* ------------------------------------------------------------------ *
 * Conectar
 * ------------------------------------------------------------------ */

export interface DatosDelRegistro {
  medicoId: string;
  /** El código de un solo uso que devolvió el registro de Meta. */
  codigo: string;
  /** La cuenta de WhatsApp del número. La manda el registro al terminar; si no llegó, se saca del token. */
  wabaId?: string | null;
  /** El número, si el registro lo mandó. Con coexistencia a veces no viene. */
  phoneId?: string | null;
  /** La dirección desde la que se está conectando: a esa, que está respondiendo, le manda Meta los mensajes. */
  sitio?: string;
}

export interface ResultadoDeConexion {
  numero: string;
  nombre: string | null;
  conexion: Conexion;
}

interface NumeroDeLaCuenta {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  platform_type?: string;
  is_on_biz_app?: boolean;
}

/** Las cuentas de WhatsApp a las que llega este token: las que se escogieron en el registro. */
async function cuentasDelToken(token: string): Promise<string[]> {
  const r = await pedir<{ data?: { granular_scopes?: Array<{ scope: string; target_ids?: string[] }> } }>(
    `${env.WHATSAPP_PROVEEDOR_APP_ID}|${env.WHATSAPP_PROVEEDOR_APP_SECRET}`,
    `debug_token?input_token=${encodeURIComponent(token)}`,
  );
  const ids = (r.data?.granular_scopes ?? [])
    .filter((g) => g.scope === 'whatsapp_business_management' || g.scope === 'whatsapp_business_messaging')
    .flatMap((g) => g.target_ids ?? []);
  return [...new Set(ids)];
}

export async function conectarConCoexistencia(datos: DatosDelRegistro): Promise<ResultadoDeConexion> {
  const faltan = faltaParaCoexistencia();
  if (faltan.length) {
    throw HttpError.serviceUnavailable(`Falta configurar en Vercel: ${faltan.join(', ')}.`);
  }

  const medico = await prisma.professional.findUnique({ where: { id: datos.medicoId } });
  if (!medico) throw HttpError.notFound('Ese médico no existe');
  if (medico.isDefault) {
    throw HttpError.unprocessable('El número de la doctora se conecta con «Conectar su número», no desde el celular.');
  }

  /* 1. El token del número. */
  const token = await canjearCodigo(datos.codigo);

  /*
   * 2. Cuál es el número: el que dijo el registro; si no, el único de la cuenta
   * o el único que sigue en un celular. Con dudas no se adivina: se avisa.
   */
  const numeros: Array<NumeroDeLaCuenta & { wabaId: string }> = [];
  for (const wabaId of datos.wabaId ? [datos.wabaId] : await cuentasDelToken(token)) {
    const { data = [] } = await pedir<{ data?: NumeroDeLaCuenta[] }>(
      token,
      `${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,platform_type,is_on_biz_app`,
    );
    numeros.push(...data.map((n) => ({ ...n, wabaId })));
  }
  const enCelular = numeros.filter((n) => n.is_on_biz_app);
  const elegido = datos.phoneId
    ? numeros.find((n) => n.id === datos.phoneId)
    : numeros.length === 1 && (datos.wabaId || numeros[0].is_on_biz_app)
      ? numeros[0]
      : enCelular.length === 1
        ? enCelular[0]
        : undefined;
  if (!elegido) {
    throw HttpError.unprocessable(
      numeros.length > 1
        ? 'La cuenta de WhatsApp tiene varios números y Meta no dijo cuál se conectó. Vuelve a intentarlo.'
        : 'Meta no encontró el número en la cuenta que se conectó. Vuelve a intentarlo.',
    );
  }
  const { wabaId } = elegido;
  const otro = await prisma.professional.findFirst({ where: { whatsappPhoneId: elegido.id, NOT: { id: medico.id } } });
  if (otro) throw HttpError.conflict(`Ese número ya es la línea de ${otro.label.toLowerCase()}.`);
  /* Si antes tenía otro número conectado así, esa conexión se suelta. */
  if (medico.whatsappPhoneId && medico.whatsappPhoneId !== elegido.id) await desconectar(medico.whatsappPhoneId);

  /*
   * 3. Que lo de este número llegue a NUESTRO webhook.
   *
   * La app de Solventra tiene su propio webhook (el de su panel). Con
   * `override_callback_uri` Meta manda lo de ESTA cuenta a Clinilaser, y antes
   * de mandar nada comprueba la dirección con la contraseña del webhook.
   */
  await pedir(token, `${wabaId}/subscribed_apps`, {
    method: 'POST',
    body: JSON.stringify({
      override_callback_uri: new URL('/api/whatsapp/webhook', datos.sitio?.startsWith('https://') ? datos.sitio : env.PUBLIC_WEB_URL).toString(),
      verify_token: env.WHATSAPP_VERIFY_TOKEN,
    }),
  });

  /* 4. Guardar: el token cifrado, y el número como la línea del médico. */
  const numero = (elegido.display_phone_number ?? '').replace(/\D/g, '');
  const antes = await conexionDe(elegido.id);
  const conexion: Conexion = {
    phoneId: elegido.id,
    wabaId,
    medicoId: medico.id,
    modo: 'coexistencia',
    numero: numero || null,
    conectadaEn: new Date().toISOString(),
    /* Volver a conectar el mismo número no cambia lo que ya se había decidido. */
    botEncendido: antes ? antes.botEncendido !== false : false,
  };
  await guardarConexion(conexion, token);
  await prisma.professional.update({
    where: { id: medico.id },
    data: { whatsappPhoneId: elegido.id, whatsappNumber: numero || null },
  });
  olvidarMedicos();
  log.info('número conectado con coexistencia', { medico: medico.label, enApp: elegido.is_on_biz_app ?? null });

  /*
   * 5. Los contactos y el historial. Meta da 24 horas desde la conexión y cada
   * uno se puede pedir UNA sola vez: por eso se piden ya, y si alguno falla
   * queda anotado para reintentarlo desde el panel dentro de ese plazo.
   */
  conexion.contactos = await pedirSincronizacion(elegido.id, 'smb_app_state_sync', token);
  conexion.historial = await pedirSincronizacion(elegido.id, 'history', token);

  /* 6. Las plantillas del centro, en la cuenta del médico (las de recordatorio y demás viven por cuenta). */
  try {
    conexion.plantillas = await copiarPlantillas(conexion, token);
  } catch (fallo) {
    log.warn('no se pudieron copiar las plantillas', { detalle: String(fallo).slice(0, 200) });
  }
  await anotarEnLaConexion(elegido.id, {
    contactos: conexion.contactos,
    historial: conexion.historial,
    plantillas: conexion.plantillas,
  });

  return { numero: elegido.display_phone_number ?? numero, nombre: elegido.verified_name ?? null, conexion };
}

async function pedirSincronizacion(
  phoneId: string,
  tipo: 'smb_app_state_sync' | 'history',
  token: string,
): Promise<Sincronizacion> {
  const pedidaEn = new Date().toISOString();
  try {
    const r = await pedir<{ request_id?: string }>(token, `${phoneId}/smb_app_data`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: tipo }),
    });
    return { pedidaEn, requestId: r.request_id ?? null, error: null };
  } catch (fallo) {
    return { pedidaEn, requestId: null, error: fallo instanceof Error ? fallo.message : 'No se pudo pedir' };
  }
}

/**
 * Reintenta lo que falló (contactos, historial o plantillas) de un número ya
 * conectado. La sincronización solo vale dentro de las 24 horas de la conexión
 * y solo si no se pidió bien antes: Meta no deja pedirla dos veces.
 */
export async function reintentar(medicoId: string, que: 'sincronizacion' | 'plantillas'): Promise<Conexion> {
  const medico = await prisma.professional.findUnique({ where: { id: medicoId } });
  const conexion = await conexionDe(medico?.whatsappPhoneId);
  if (!medico || !conexion?.token) throw HttpError.notFound('Ese médico no tiene su WhatsApp conectado con coexistencia.');

  if (que === 'plantillas') {
    const plantillas = await copiarPlantillas(conexion, conexion.token);
    await anotarEnLaConexion(conexion.phoneId, { plantillas });
    return { ...conexion, plantillas };
  }

  const horas = (Date.now() - new Date(conexion.conectadaEn).getTime()) / 3_600_000;
  if (horas > 24) {
    throw HttpError.unprocessable(
      'Ya pasaron las 24 horas que da Meta para traer los contactos y el historial. Para traerlos habría que desconectar el número desde el celular y volver a conectarlo.',
    );
  }
  const cambio: Partial<Conexion> = {};
  if (!conexion.contactos?.requestId) cambio.contactos = await pedirSincronizacion(conexion.phoneId, 'smb_app_state_sync', conexion.token);
  if (!conexion.historial?.requestId) cambio.historial = await pedirSincronizacion(conexion.phoneId, 'history', conexion.token);
  await anotarEnLaConexion(conexion.phoneId, cambio);
  return { ...conexion, ...cambio };
}

/** Enciende o apaga el bot en el número de un médico conectado con coexistencia. */
export async function encenderBot(medicoId: string, encendido: boolean): Promise<Conexion> {
  const medico = await prisma.professional.findUnique({ where: { id: medicoId } });
  const conexion = await conexionDe(medico?.whatsappPhoneId);
  if (!medico || !conexion) throw HttpError.notFound('Ese médico no tiene su WhatsApp conectado con coexistencia.');
  await anotarEnLaConexion(conexion.phoneId, { botEncendido: encendido });
  log.info('bot del médico', { medico: medico.label, encendido });
  return { ...conexion, botEncendido: encendido };
}

/** Quitar la conexión: Meta deja de mandarnos lo del número y el token se borra. */
export async function desconectar(phoneId: string | null | undefined): Promise<void> {
  const conexion = await conexionDe(phoneId);
  if (!conexion) return;
  if (conexion.token) {
    /* Si Meta no contesta, igual se borra lo nuestro: el número queda fuera del sistema. */
    await pedir(conexion.token, `${conexion.wabaId}/subscribed_apps`, { method: 'DELETE' }).catch(() => undefined);
  }
  await borrarConexion(conexion.phoneId);
}

/* ------------------------------------------------------------------ *
 * Las plantillas
 * ------------------------------------------------------------------ */

interface Plantilla {
  name: string;
  language: string;
  category?: string;
  status?: string;
  parameter_format?: string;
  components?: Array<Record<string, unknown>>;
}

/**
 * Copia a la cuenta del médico las plantillas aprobadas del centro.
 *
 * Las plantillas viven por cuenta de WhatsApp, y el número conectado con
 * coexistencia está en la del médico: sin esto, los recordatorios de sus citas
 * fallarían con «la plantilla no existe». Meta las vuelve a revisar (suele ser
 * cuestión de minutos). Las que ya están con el mismo nombre e idioma no se
 * tocan; las de imagen en el encabezado no se pueden copiar así y quedan en la
 * lista de fallidas para crearlas a mano.
 */
async function copiarPlantillas(conexion: Conexion, token: string): Promise<NonNullable<Conexion['plantillas']>> {
  const tokenDelCentro = env.WHATSAPP_ACCESS_TOKEN;
  if (!tokenDelCentro) throw new Error('Falta el token del centro para leer sus plantillas');
  const [cuentaDelCentro] = await cuentas();
  if (!cuentaDelCentro) throw new Error('No se encontró la cuenta de WhatsApp del centro');

  const campos = 'name,language,category,status,parameter_format,components';
  const { data: delCentro = [] } = await pedir<{ data?: Plantilla[] }>(tokenDelCentro, `${cuentaDelCentro}/message_templates?fields=${campos}&limit=200`);
  const { data: yaTiene = [] } = await pedir<{ data?: Plantilla[] }>(token, `${conexion.wabaId}/message_templates?fields=name,language&limit=200`);
  const existe = new Set(yaTiene.map((p) => `${p.name}|${p.language}`));

  let copiadas = 0;
  let yaEstaban = 0;
  const fallidas: string[] = [];
  for (const p of delCentro) {
    if (p.status !== 'APPROVED' || p.category === 'AUTHENTICATION') continue;
    if (existe.has(`${p.name}|${p.language}`)) {
      yaEstaban += 1;
      continue;
    }
    try {
      await pedir(token, `${conexion.wabaId}/message_templates`, {
        method: 'POST',
        body: JSON.stringify({
          name: p.name,
          language: p.language,
          category: p.category,
          ...(p.parameter_format ? { parameter_format: p.parameter_format } : {}),
          components: (p.components ?? []).map(({ id: _id, ...resto }) => resto),
        }),
      });
      copiadas += 1;
    } catch {
      fallidas.push(p.name);
    }
  }
  return { copiadas, yaEstaban, fallidas, en: new Date().toISOString() };
}

/* ------------------------------------------------------------------ *
 * Lo que llega por el webhook
 * ------------------------------------------------------------------ */

interface Contexto {
  wa_id?: string;
  user_id?: string;
  username?: string;
}

interface ValorCoexistencia {
  metadata?: { phone_number_id?: string; display_phone_number?: string };
  message_echoes?: Array<Record<string, unknown>>;
  history?: Array<{
    metadata?: { phase?: number; chunk_order?: number; progress?: number };
    threads?: Array<{ id?: string; context?: Contexto; messages?: Array<Record<string, unknown>> }>;
    errors?: Array<{ code?: number; title?: string; message?: string }>;
  }>;
  state_sync?: Array<{
    type?: string;
    action?: string;
    contact?: { full_name?: string; first_name?: string; phone_number?: string; user_id?: string };
  }>;
  errors?: Array<{ code?: number; title?: string; message?: string }>;
}

interface CargaCoexistencia {
  entry?: Array<{ changes?: Array<{ field?: string; value?: ValorCoexistencia }> }>;
}

export interface ProcesadoDeCoexistencia {
  ecos: number;
  historial: number;
  contactos: number;
}

const CAMPOS = new Set(['smb_message_echoes', 'history', 'smb_app_state_sync']);
const texto = (x: unknown) => (typeof x === 'string' ? x : '');

/**
 * Lo propio de la coexistencia que trae una entrega del webhook.
 *
 * Solo se acepta de un número que de verdad esté conectado con coexistencia:
 * un eco o un historial de cualquier otro número no tiene dónde ir, y guardarlo
 * en la línea de la doctora sería mezclar chats ajenos con los suyos.
 */
export async function procesarCoexistencia(carga: unknown): Promise<ProcesadoDeCoexistencia> {
  const hecho: ProcesadoDeCoexistencia = { ecos: 0, historial: 0, contactos: 0 };
  for (const entrada of (carga as CargaCoexistencia | null)?.entry ?? []) {
    for (const cambio of entrada.changes ?? []) {
      if (!cambio.field || !CAMPOS.has(cambio.field) || !cambio.value) continue;
      const phoneId = cambio.value.metadata?.phone_number_id ?? '';
      const conexion = await conexionDe(phoneId);
      if (!conexion) {
        log.warn('llegó algo de coexistencia de un número que no está conectado así; se ignora', { campo: cambio.field });
        continue;
      }
      if (cambio.field === 'smb_message_echoes') hecho.ecos += await guardarEcos(phoneId, cambio.value);
      if (cambio.field === 'history') hecho.historial += await guardarHistorial(phoneId, cambio.value);
      if (cambio.field === 'smb_app_state_sync') hecho.contactos += await guardarContactos(phoneId, cambio.value);
    }
  }
  if (hecho.ecos || hecho.historial || hecho.contactos) log.info('coexistencia', hecho);
  return hecho;
}

/** Qué decir de un mensaje sin texto (una foto, un audio), para que el chat no quede en blanco. */
function sinTexto(tipo: string): string {
  const nombres: Record<string, string> = {
    image: 'una foto',
    audio: 'un audio',
    video: 'un video',
    document: 'un documento',
    sticker: 'un sticker',
    location: 'una ubicación',
    contacts: 'un contacto',
    media_placeholder: 'una foto, un audio o un archivo',
  };
  return `(Mandó ${nombres[tipo] ?? 'algo que no se puede leer aquí'})`;
}

/**
 * Lo que el médico escribió desde su celular.
 *
 * Se guarda como la respuesta de una persona del centro —la misma fila que deja
 * el mostrador al contestar desde el panel— y eso trae dos cosas sin más código:
 * el chat se ve completo en el panel, y el bot se calla en esa conversación
 * mientras el médico la esté atendiendo, como se calla con el mostrador.
 */
async function guardarEcos(phoneId: string, valor: ValorCoexistencia): Promise<number> {
  let guardados = 0;
  const linea = await lineaDelPhoneId(phoneId);
  for (const eco of valor.message_echoes ?? []) {
    const wamid = texto(eco.id);
    const telefono = texto(eco.to);
    const bsuid = texto(eco.to_user_id);
    const clave = telefono || bsuid;
    if (!wamid || !clave) continue;
    /* Meta reintenta lo que tarda: el mismo eco no se guarda dos veces. */
    const ya = await prisma.whatsappMessage.findUnique({ where: { wamid }, select: { id: true } });
    if (ya) continue;
    const tipo = texto(eco.type) || 'desconocido';
    await conLinea(linea, () =>
      registrarSalidaDelPanel({
        clave,
        bsuid: bsuid || null,
        toPhoneId: phoneId,
        texto: textoDelMensaje(eco) ?? sinTexto(tipo),
        usuarioId: null,
        messageId: wamid,
        origen: 'celular',
        ahora: fechaDeMeta(eco.timestamp),
      }),
    );
    guardados += 1;
  }
  return guardados;
}

const CONTACTOS = 'wa:contactos:';
async function contactosDe(phoneId: string): Promise<Record<string, string>> {
  const fila = await prisma.setting.findUnique({ where: { key: CONTACTOS + phoneId } });
  try {
    return fila ? (JSON.parse(fila.value) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/**
 * Los chats de los últimos seis meses del celular del médico.
 *
 * Entran como el historial que se sube a mano desde un chat exportado: ya
 * atendidos, sin que el bot los conteste y sin abrir la ventana de 24 horas.
 * Con el `wamid` de Meta, así que si Meta reenvía un trozo no se duplica.
 */
async function guardarHistorial(phoneId: string, valor: ValorCoexistencia): Promise<number> {
  const nombres = await contactosDe(phoneId);
  const ahora = new Date();
  const propios = new Set(
    [valor.metadata?.display_phone_number, (await conexionDe(phoneId))?.numero]
      .map((n) => (n ?? '').replace(/\D/g, ''))
      .filter(Boolean),
  );
  const filas: Prisma.WhatsappMessageCreateManyInput[] = [];
  let progreso: number | undefined;
  let error: string | null = null;

  for (const trozo of valor.history ?? []) {
    if (typeof trozo.metadata?.progress === 'number') progreso = trozo.metadata.progress;
    const fallo = trozo.errors?.[0] ?? valor.errors?.[0];
    if (fallo) {
      error =
        fallo.code === 2593109
          ? 'El médico no aceptó compartir el historial desde su celular.'
          : (fallo.message ?? fallo.title ?? 'Meta no mandó el historial');
    }
    for (const hilo of trozo.threads ?? []) {
      const telefono = hilo.context?.wa_id ?? '';
      const bsuid = hilo.context?.user_id ?? '';
      const clave = telefono || bsuid || hilo.id || '';
      if (!clave) continue;
      for (const m of hilo.messages ?? []) {
        const wamid = texto(m.id);
        if (!wamid) continue;
        /*
         * Quién lo escribió lo dice `from`: el número del médico o el del
         * paciente (Meta lo omite si el paciente no muestra su número). En el
         * historial `to` no viene siempre, así que solo sirve de respaldo.
         */
        const de = texto(m.from).replace(/\D/g, '');
        const delPaciente = !((de && propios.has(de)) || texto(m.to));
        const contenido = (textoDelMensaje(m) ?? sinTexto(texto(m.type))).slice(0, 4000);
        filas.push({
          wamid,
          fromPhone: clave,
          fromUserId: bsuid || null,
          toPhoneId: phoneId,
          kind: delPaciente ? CLASE_IMPORTADA : CLASE_IMPORTADA_NUESTRA,
          body: delPaciente ? contenido : null,
          replyText: delPaciente ? null : contenido,
          profileName: delPaciente ? (nombres[telefono] ?? hilo.context?.username ?? null) : null,
          sentAt: fechaDeMeta(m.timestamp),
          handledAt: ahora,
          needsHuman: false,
          raw: { origen: 'historial-del-celular', fase: trozo.metadata?.phase ?? null, mensaje: m } as Prisma.InputJsonValue,
        });
      }
    }
  }

  const { count } = filas.length ? await prisma.whatsappMessage.createMany({ data: filas, skipDuplicates: true }) : { count: 0 };

  if (progreso !== undefined || error) {
    const conexion = await conexionDe(phoneId);
    await anotarEnLaConexion(phoneId, {
      historial: {
        ...(conexion?.historial ?? {}),
        ...(progreso !== undefined ? { progreso } : {}),
        ...(progreso === 100 ? { terminadaEn: ahora.toISOString() } : {}),
        ...(error ? { error } : {}),
      },
    });
  }
  return count;
}

/** Los contactos del celular: el nombre con el que el médico tiene guardado a cada paciente. */
async function guardarContactos(phoneId: string, valor: ValorCoexistencia): Promise<number> {
  const nombres = await contactosDe(phoneId);
  let cambios = 0;
  for (const s of valor.state_sync ?? []) {
    if (s.type !== 'contact' || !s.contact) continue;
    const telefono = (s.contact.phone_number ?? '').replace(/\D/g, '');
    if (!telefono) continue;
    if (s.action === 'remove') {
      delete nombres[telefono];
      cambios += 1;
      continue;
    }
    const nombre = (s.contact.full_name || s.contact.first_name || '').trim().slice(0, 120);
    if (!nombre) continue;
    nombres[telefono] = nombre;
    cambios += 1;
    /* A los chats que ya están sin nombre se les pone el de la agenda del médico. */
    await prisma.whatsappMessage.updateMany({
      where: { toPhoneId: phoneId, fromPhone: telefono, profileName: null, kind: { notIn: clasesNuestras() } },
      data: { profileName: nombre },
    });
  }
  if (cambios) {
    await prisma.setting.upsert({
      where: { key: CONTACTOS + phoneId },
      create: { key: CONTACTOS + phoneId, value: JSON.stringify(nombres) },
      update: { value: JSON.stringify(nombres) },
    });
    const conexion = await conexionDe(phoneId);
    await anotarEnLaConexion(phoneId, { contactos: { ...(conexion?.contactos ?? {}), terminadaEn: new Date().toISOString() } });
  }
  return cambios;
}
