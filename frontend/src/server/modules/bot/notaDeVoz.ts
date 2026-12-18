import { env } from '@/server/config/env';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { claveDesdeRuta, leerBytes } from '@/server/storage';
import { descargarDeMeta } from '@/server/services/whatsapp';
import { guardarArchivo, type ArchivoEntrante } from '../whatsapp/archivosDelChat';

const log = createLogger('bot-nota-de-voz');

/**
 * LAS NOTAS DE VOZ SE ESCUCHAN (27/10).
 *
 * Pasó el 27/10 ((nombre)): al recordatorio contestó con un audio diciendo que
 * no podía ir y quería cancelar; el bot le dijo «por aquí no puedo escucharla»
 * y ella tuvo que escribirlo. Ahora el audio se transcribe con Whisper (en
 * Groq, el mismo proveedor y la misma llave del bot) y el bot contesta a lo que
 * dijo como si lo hubiera escrito. El audio se sigue guardando para el panel.
 *
 * Si no se puede transcribir —sin llave, Groq caído, un audio vacío o
 * demasiado largo— no pasa nada nuevo: sigue el camino de antes (se le pasa al
 * equipo y al paciente se le pide escribirlo).
 */

/** Turbo: $0.04 la hora de audio y es el más rápido. Español fijo: el centro atiende en español. */
const MODELO = 'whisper-large-v3-turbo';
const URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
/** Una nota de voz de ~10 minutos pesa unos 2 MB en opus. Lo que pase de esto no se manda. */
const TOPE_BYTES = 8 * 1024 * 1024;
const ESPERA_MS = 20_000;
/** Lo que se transcribió, por mensaje: Meta reintenta y no hace falta pagar dos veces. */
const PREFIJO = 'wa:transcripcion:';
/**
 * Palabras del centro para que Whisper las escriba bien («mesoterapia», no
 * «meso terapia»). Es solo una pista de ortografía, no cambia lo que se dijo.
 */
const PISTA =
  'Clinilaser. Cita, valoración, implante capilar, trasplante capilar, prótesis capilar, láser, ' +
  'plasma rico en plaquetas, PRP, cancelar, reagendar, confirmar, especialista, doctora.';

/*
 * Lo que Whisper «oye» en un audio en silencio o con solo ruido: frases de
 * subtítulos de YouTube. Si sale eso, no se dijo nada.
 */
const ALUCINACIONES =
  /subt[ií]tulos|amara\.org|gracias por ver|suscr[ií]bete|like y suscr|^\W*(gracias\.?|m[uú]sica|\[m[uú]sica\]|\.+)\W*$/i;

/**
 * Lo que dijo en la nota de voz, o null si no se pudo saber. Nunca lanza.
 */
export async function transcribirNotaDeVoz(a: ArchivoEntrante): Promise<string | null> {
  if (a.tipo !== 'audio' || !env.GROQ_API_KEY) return null;
  const key = `${PREFIJO}${a.wamid}`;
  try {
    const ya = await prisma.setting.findUnique({ where: { key } });
    if (ya) return ya.value || null;

    const audio = await bytesDelAudio(a);
    if (!audio) return null;
    if (audio.bytes.byteLength > TOPE_BYTES) {
      log.warn('nota de voz demasiado larga: no se transcribe', { bytes: audio.bytes.byteLength });
      return null;
    }

    const formulario = new FormData();
    const tipo = audio.contentType.split(';')[0].trim() || 'audio/ogg';
    // Copia a un ArrayBuffer propio: `Blob` no acepta la vista sobre un SharedArrayBuffer.
    const copia = new Uint8Array(audio.bytes.byteLength);
    copia.set(audio.bytes);
    formulario.append('file', new Blob([copia.buffer], { type: tipo }), `nota.${extension(tipo)}`);
    formulario.append('model', MODELO);
    formulario.append('language', 'es');
    formulario.append('response_format', 'json');
    formulario.append('temperature', '0');
    formulario.append('prompt', PISTA);

    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(), ESPERA_MS);
    let respuesta: Response;
    try {
      respuesta = await fetch(URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
        body: formulario,
        signal: control.signal,
      });
    } finally {
      clearTimeout(reloj);
    }
    if (!respuesta.ok) {
      log.warn('Groq no transcribió la nota de voz', { estado: respuesta.status });
      return null;
    }
    const datos = (await respuesta.json().catch(() => null)) as { text?: unknown } | null;
    const texto = typeof datos?.text === 'string' ? datos.text.replace(/\s+/g, ' ').trim().slice(0, 1500) : '';
    const util = texto && !ALUCINACIONES.test(texto) ? texto : '';
    /* Se guarda también el «no se entendió nada», para no volver a pagarlo en un reintento. */
    await prisma.setting
      .upsert({ where: { key }, create: { key, value: util }, update: { value: util } })
      .catch(() => {});
    log.info('nota de voz transcrita', { caracteres: util.length });
    return util || null;
  } catch (fallo) {
    log.warn('no se pudo transcribir la nota de voz', { detalle: String(fallo).slice(0, 200) });
    return null;
  }
}

/** Los bytes del audio: del bucket si ya se guardó (así queda en el panel), si no de Meta. */
async function bytesDelAudio(a: ArchivoEntrante): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const guardado = await guardarArchivo(a);
  const clave = guardado ? claveDesdeRuta(guardado.ruta) : null;
  if (clave) {
    const leido = await leerBytes(clave).catch(() => null);
    if (leido) return { bytes: leido.bytes, contentType: guardado!.contentType || leido.contentType };
  }
  return descargarDeMeta(a.mediaId, TOPE_BYTES + 1).catch(() => null);
}

function extension(tipo: string): string {
  if (tipo.includes('ogg') || tipo.includes('opus')) return 'ogg';
  if (tipo.includes('mpeg') || tipo.includes('mp3')) return 'mp3';
  if (tipo.includes('mp4') || tipo.includes('m4a') || tipo.includes('aac')) return 'm4a';
  if (tipo.includes('wav')) return 'wav';
  if (tipo.includes('webm')) return 'webm';
  return 'ogg';
}
