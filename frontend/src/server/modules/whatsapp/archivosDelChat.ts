import { env } from '@/server/config/env';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { claveDesdeRuta, construirClave, guardarObjeto, leerBytes, tipoAdmitido } from '@/server/storage';
import { descargarDeMeta, sendMedia, subirAMeta, tipoDeArchivo } from '@/server/services/whatsapp';
import type { MensajeEntrante } from './webhook.service';

const log = createLogger('whatsapp-archivos');

/**
 * LO QUE MANDAN LOS PACIENTES QUE NO ES TEXTO: comprobantes de pago, fotos,
 * documentos, notas de voz.
 *
 * Antes el bot contestaba «por aquí no puedo abrir fotos» y ahí se quedaba: el
 * comprobante no lo veía nadie (lo pidió el dueño el 17/10). Ahora:
 *
 *   1. se baja de Meta en cuanto llega (la dirección que da Meta caduca en
 *      minutos) y se guarda en el bucket, carpeta privada `whatsapp/`;
 *   2. el panel lo enseña dentro de la conversación;
 *   3. al equipo le llega el aviso de siempre (`avisarAlEquipo`) y, si su
 *      ventana de 24 h está abierta, el archivo mismo;
 *   4. al paciente se le dice que se lo pasamos al equipo.
 *
 * Dónde queda: `wa:archivo:<wamid>` en `settings`, sin tocar el esquema.
 */

export type TipoEntrante = 'image' | 'video' | 'document' | 'audio' | 'sticker';

export interface ArchivoEntrante {
  wamid: string;
  tipo: TipoEntrante;
  mediaId: string;
  contentType: string;
  /** El nombre del documento, si lo trae. */
  nombre: string | null;
  /** El pie de foto, si lo escribió. */
  pie: string | null;
}

export interface ArchivoGuardado {
  ruta: string;
  contentType: string;
  tipo: TipoEntrante;
  nombre: string;
}

const PREFIJO = 'wa:archivo:';
/** Lo que pase de esto no se guarda: WhatsApp tampoco deja reenviarlo. */
const TOPE_BYTES = 16 * 1024 * 1024;
const TIPOS: TipoEntrante[] = ['image', 'video', 'document', 'audio', 'sticker'];

/** El archivo de un mensaje, si es de los que traen uno. */
export function archivoDe(m: Pick<MensajeEntrante, 'wamid' | 'kind' | 'raw'>): ArchivoEntrante | null {
  const tipo = m.kind as TipoEntrante;
  if (!TIPOS.includes(tipo)) return null;
  const crudo = (m.raw ?? {}) as Record<string, unknown>;
  const dentro = crudo[tipo] as
    | { id?: string; mime_type?: string; filename?: string; caption?: string }
    | undefined;
  if (!dentro?.id) return null;
  return {
    wamid: m.wamid,
    tipo,
    mediaId: dentro.id,
    contentType: dentro.mime_type ?? 'application/octet-stream',
    nombre: dentro.filename?.slice(0, 120) ?? null,
    pie: dentro.caption?.trim() || null,
  };
}

/** «la imagen», «el documento»…, para los mensajes. */
export function comoSeDiceElArchivo(tipo: TipoEntrante, varios = false): string {
  if (varios) return 'sus archivos';
  return { image: 'la imagen', video: 'el video', document: 'el documento', audio: 'su nota de voz', sticker: 'el sticker' }[tipo];
}

/**
 * Baja el archivo de Meta y lo guarda. Si ya estaba guardado (Meta reintenta
 * la entrega), devuelve el que hay. Nunca lanza: sin archivo guardado, el aviso
 * al equipo sale igual y dice que lo pidan por el chat.
 */
export async function guardarArchivo(a: ArchivoEntrante): Promise<ArchivoGuardado | null> {
  const key = `${PREFIJO}${a.wamid}`;
  try {
    const ya = await prisma.setting.findUnique({ where: { key } });
    if (ya) return JSON.parse(ya.value) as ArchivoGuardado;

    const { bytes, contentType } = await descargarDeMeta(a.mediaId);
    if (bytes.byteLength > TOPE_BYTES) {
      log.warn('archivo de paciente demasiado grande: no se guarda', { bytes: bytes.byteLength });
      return null;
    }
    const declarado = contentType.split(';')[0].trim().toLowerCase() || a.contentType;
    // Un tipo que no es de los de WhatsApp (un .html, un .svg) se guarda como
    // binario: así nunca se abre en el navegador del panel (ver `/api/archivos`).
    const tipoReal = tipoAdmitido('whatsapp', declarado) ? declarado : 'application/octet-stream';
    const clave = construirClave('whatsapp', tipoReal);
    const ruta = await guardarObjeto(clave, bytes, tipoReal);
    const guardado: ArchivoGuardado = {
      ruta,
      contentType: tipoReal,
      tipo: a.tipo,
      nombre: a.nombre ?? `${a.tipo}.${clave.split('.').pop()}`,
    };
    await prisma.setting.upsert({
      where: { key },
      create: { key, value: JSON.stringify(guardado) },
      update: { value: JSON.stringify(guardado) },
    });
    return guardado;
  } catch (fallo) {
    log.warn('no se pudo guardar el archivo de un paciente', { detalle: String(fallo).slice(0, 200) });
    return null;
  }
}

/** Los archivos guardados de unas filas: wamid → archivo. Para el panel. */
export async function archivosDeLasFilas(wamids: string[]): Promise<Map<string, ArchivoGuardado>> {
  const mapa = new Map<string, ArchivoGuardado>();
  if (!wamids.length) return mapa;
  try {
    const filas = await prisma.setting.findMany({ where: { key: { in: wamids.map((w) => `${PREFIJO}${w}`) } } });
    for (const f of filas) {
      try {
        mapa.set(f.key.slice(PREFIJO.length), JSON.parse(f.value) as ArchivoGuardado);
      } catch {
        /* una fila rota no tumba la conversación */
      }
    }
  } catch {
    /* el panel se ve igual, sin la vista previa */
  }
  return mapa;
}

/** El enlace del panel que abre esta conversación. */
export function enlaceAlChat(clave: string): string {
  return `${env.PUBLIC_WEB_URL.replace(/\/+$/, '')}/admin/whatsapp?chat=${encodeURIComponent(clave)}`;
}

/**
 * Le reenvía los archivos a los números del equipo. Solo llega a quien haya
 * escrito al número del centro en las últimas 24 horas (es una regla de
 * WhatsApp); a los demás les basta el aviso, que trae el enlace al panel.
 */
export async function reenviarAlEquipo(
  numeros: string[],
  archivos: Array<{ entrante: ArchivoEntrante; guardado: ArchivoGuardado | null }>,
  quien: string,
): Promise<void> {
  for (const { entrante, guardado } of archivos) {
    if (!guardado || entrante.tipo === 'sticker') continue;
    let mediaId: string;
    try {
      const clave = claveDesdeRuta(guardado.ruta);
      if (!clave) continue;
      const { bytes } = await leerBytes(clave);
      mediaId = await subirAMeta(bytes, guardado.contentType, guardado.nombre);
    } catch (fallo) {
      log.warn('no se pudo preparar el archivo para el equipo', { detalle: String(fallo).slice(0, 150) });
      continue;
    }
    for (const numero of numeros) {
      await sendMedia(numero, {
        tipo: tipoDeArchivo(guardado.contentType),
        mediaId,
        nombre: guardado.nombre,
        pie: `De ${quien}${entrante.pie ? `: «${entrante.pie.slice(0, 200)}»` : ''}`,
      }).catch(() => null);
    }
  }
}

