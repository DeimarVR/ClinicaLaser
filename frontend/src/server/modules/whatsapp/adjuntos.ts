import { prisma } from '@/server/lib/prisma';
import { createLogger } from '@/server/lib/logger';
import { claveDesdeRuta, leerBytes } from '@/server/storage';
import { env } from '@/server/config/env';
import { phoneIdDeSalida } from './lineas';
import { sendMedia, subirAMeta, tipoDeArchivo, type Destino, type SendResult } from '@/server/services/whatsapp';

const log = createLogger('whatsapp-adjuntos');

/**
 * ARCHIVOS QUE EL BOT MANDA: el video de cómo llegar, la imagen de los medios
 * de pago. Van colgados de una pregunta frecuente (ver la pantalla de
 * preguntas) y salen detrás de su respuesta.
 *
 * Se guardan en `settings` y no en una columna de la tabla de preguntas, por lo
 * de siempre: sin migración. `faq:adjunto:<id de la pregunta>` → el archivo.
 */

export interface Adjunto {
  /** La ruta interna, `/api/archivos/preguntas/…`. */
  ruta: string;
  contentType: string;
  /** El nombre original, para el panel y para los documentos. */
  nombre: string;
}

const PREFIJO_ADJUNTO = 'faq:adjunto:';
/** El id de Meta de cada archivo ya subido: vale ~30 días, se renueva antes. */
const PREFIJO_MEDIA = 'wa:media:';
const VIDA_DEL_ID_MS = 25 * 24 * 60 * 60_000;

function leer<T>(valor: string | undefined): T | null {
  if (!valor) return null;
  try {
    return JSON.parse(valor) as T;
  } catch {
    return null;
  }
}

/** Los adjuntos de unas preguntas: id → adjunto. */
export async function adjuntosDePreguntas(ids: string[]): Promise<Map<string, Adjunto>> {
  if (!ids.length) return new Map();
  const filas = await prisma.setting.findMany({
    where: { key: { in: ids.map((id) => `${PREFIJO_ADJUNTO}${id}`) } },
  });
  const mapa = new Map<string, Adjunto>();
  for (const f of filas) {
    const a = leer<Adjunto>(f.value);
    if (a?.ruta) mapa.set(f.key.slice(PREFIJO_ADJUNTO.length), a);
  }
  return mapa;
}

/** Pone o quita (`null`) el adjunto de una pregunta. */
export async function guardarAdjuntoDePregunta(id: string, adjunto: Adjunto | null): Promise<void> {
  const key = `${PREFIJO_ADJUNTO}${id}`;
  if (!adjunto) {
    await prisma.setting.deleteMany({ where: { key } });
    return;
  }
  const value = JSON.stringify(adjunto);
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** El id de Meta del archivo: el guardado si sigue vigente, o uno nuevo. */
async function idEnMeta(adjunto: Adjunto, renovar = false): Promise<string> {
  const clave = claveDesdeRuta(adjunto.ruta);
  if (!clave) throw new Error(`Ruta de archivo no válida: ${adjunto.ruta}`);
  /* El id de Meta solo vale para el número por el que se subió: cada uno guarda el suyo (26/12). */
  const phoneId = await phoneIdDeSalida();
  const key = phoneId && phoneId !== env.WHATSAPP_PHONE_NUMBER_ID ? `${PREFIJO_MEDIA}${phoneId}:${clave}` : `${PREFIJO_MEDIA}${clave}`;
  if (!renovar) {
    const guardado = leer<{ id: string; creado: number }>(
      (await prisma.setting.findUnique({ where: { key } }))?.value,
    );
    if (guardado && Date.now() - guardado.creado < VIDA_DEL_ID_MS) return guardado.id;
  }
  const { bytes, contentType } = await leerBytes(clave);
  const id = await subirAMeta(bytes, adjunto.contentType || contentType, adjunto.nombre || 'archivo');
  const value = JSON.stringify({ id, creado: Date.now() });
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  return id;
}

/**
 * ¿Meta rechazó el envío porque ya no reconoce el id del archivo? Se mira el
 * código del error que devuelve, no el texto entero: antes cualquier «100» del
 * mensaje (un `fbtrace_id`, por ejemplo) contaba, y una ventana de 24 h cerrada
 * terminaba subiendo el archivo otra vez para nada.
 */
export function esIdCaducado(motivo: string): boolean {
  const codigo = Number(/"code"\s*:\s*(\d+)/.exec(motivo)?.[1]);
  if (codigo === 131053) return true;
  return codigo === 100 && /media|\bid\b/i.test(/"message"\s*:\s*"([^"]*)"/.exec(motivo)?.[1] ?? '');
}

/**
 * Manda un adjunto. Nunca lanza. Si Meta ya no reconoce el id guardado (pasa
 * cuando caduca antes de lo previsto), lo sube de nuevo y reintenta una vez.
 */
export async function mandarAdjunto(destino: string | Destino, adjunto: Adjunto, pie?: string): Promise<SendResult> {
  const tipo = tipoDeArchivo(adjunto.contentType);
  try {
    let envio = await sendMedia(destino, { tipo, mediaId: await idEnMeta(adjunto), pie, nombre: adjunto.nombre });
    if (!envio.sent && esIdCaducado(envio.reason)) {
      envio = await sendMedia(destino, { tipo, mediaId: await idEnMeta(adjunto, true), pie, nombre: adjunto.nombre });
    }
    return envio;
  } catch (fallo) {
    const reason = String(fallo).slice(0, 200);
    log.warn('no se pudo mandar un adjunto', { ruta: adjunto.ruta, reason });
    return { sent: false, reason, fallbackLink: '' };
  }
}

/** «el video», «la imagen», «el documento»: para decírselo al paciente y en el panel. */
export function comoSeLlamaElArchivo(contentType: string): string {
  const tipo = tipoDeArchivo(contentType);
  return tipo === 'video' ? 'el video' : tipo === 'image' ? 'la imagen' : tipo === 'audio' ? 'el audio' : 'el documento';
}
