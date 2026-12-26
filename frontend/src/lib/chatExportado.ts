/**
 * LEER UN CHAT EXPORTADO DE WHATSAPP (26/12).
 *
 * Antes de pasar el número del doctor al sistema, sus chats viven solo en su
 * celular. WhatsApp deja exportar cada chat («Más › Exportar chat»): sale un
 * .txt —o un .zip con el .txt y las fotos— que NO se puede volver a cargar en
 * WhatsApp. Esto lo lee, para guardarlo en el panel como «historial anterior»
 * del paciente.
 *
 * El formato cambia según el teléfono y su idioma, y se aceptan los dos de
 * siempre:
 *
 *   Android  «26/12/26, 10:15 a. m. - Juan Pérez: hola»
 *   iPhone   «[26/12/26, 10:15:30 a. m.] Juan Pérez: hola»
 *
 * Una línea sin fecha delante es la continuación del mensaje anterior (un
 * mensaje con saltos de línea). Las líneas del sistema («Los mensajes y las
 * llamadas están cifrados…») no son de nadie y se saltan.
 *
 * Las horas del archivo son las del celular, que está en Colombia (UTC−5, sin
 * horario de verano): se guardan así.
 */

export interface MensajeExportado {
  en: Date;
  autor: string;
  texto: string;
  /** El nombre del archivo adjunto, si el mensaje traía uno y vino en el .zip. */
  adjunto: string | null;
  /** Mandó una foto, un audio… que no vino en la exportación («Multimedia omitido»). */
  omitido: boolean;
}

export interface ChatExportado {
  mensajes: MensajeExportado[];
  /** Quiénes hablan y cuántos mensajes tiene cada uno. */
  autores: Array<{ nombre: string; mensajes: number }>;
  desde: Date | null;
  hasta: Date | null;
}

/* Fecha y hora al principio de la línea, en los dos formatos. */
const ANDROID =
  /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?\s?m\.?)?\s+[-–]\s+(.*)$/i;
const IPHONE =
  /^\[(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?\s?m\.?)?\]\s+(.*)$/i;

const ADJUNTO_ANDROID = /^(.+?\.[A-Za-z0-9]{2,5})\s+\((?:archivo adjunto|file attached)\)\s*$/i;
const ADJUNTO_IPHONE = /<(?:adjunto|attached|archivo adjunto):\s*([^>]+)>/i;
const OMITIDO =
  /^<?\s*(multimedia omitido|media omitted|imagen omitida|image omitted|audio omitido|audio omitted|video omitido|video omitted|sticker omitido|sticker omitted|documento omitido|document omitted|gif omitido|gif omitted)\s*>?$/i;
const EDITADO = /\s*<(?:se editó este mensaje|this message was edited)\.?>\s*$/i;

interface Cabecera {
  a: number;
  b: number;
  anio: number;
  hora: number;
  minuto: number;
  segundo: number;
  ampm: string | null;
  resto: string;
}

function limpiar(texto: string): string {
  return texto
    .replace(/^\uFEFF/, '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\u202f\u00a0]/g, ' ')
    .replace(/\r\n?/g, '\n');
}

function cabeceraDe(linea: string): Cabecera | null {
  const m = ANDROID.exec(linea) ?? IPHONE.exec(linea);
  if (!m) return null;
  const anio = Number(m[3]);
  return {
    a: Number(m[1]),
    b: Number(m[2]),
    anio: anio < 100 ? 2000 + anio : anio,
    hora: Number(m[4]),
    minuto: Number(m[5]),
    segundo: m[6] ? Number(m[6]) : 0,
    ampm: m[7] ? m[7].replace(/[\s.]/g, '').toLowerCase() : null,
    resto: m[8],
  };
}

/** Hora de Colombia (UTC−5) a un instante. */
function instante(c: Cabecera, diaPrimero: boolean): Date | null {
  const dia = diaPrimero ? c.a : c.b;
  const mes = diaPrimero ? c.b : c.a;
  let hora = c.hora;
  if (c.ampm === 'pm' && hora < 12) hora += 12;
  if (c.ampm === 'am' && hora === 12) hora = 0;
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31 || hora > 23 || c.minuto > 59) return null;
  const fecha = new Date(Date.UTC(c.anio, mes - 1, dia, hora + 5, c.minuto, c.segundo));
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

export function leerChatExportado(crudo: string): ChatExportado {
  const lineas = limpiar(crudo).split('\n');

  /* ¿Día/mes o mes/día? Lo dice cualquier número mayor que 12; si ninguno lo dice, día primero (Colombia). */
  const cabeceras = lineas.map(cabeceraDe);
  let diaPrimero = true;
  if (!cabeceras.some((c) => c && c.a > 12) && cabeceras.some((c) => c && c.b > 12)) diaPrimero = false;

  const mensajes: MensajeExportado[] = [];
  let actual: MensajeExportado | null = null;

  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas[i];
    const c = cabeceras[i];
    if (!c) {
      /* Sigue el mensaje anterior (traía saltos de línea). */
      if (actual) actual.texto = actual.texto ? `${actual.texto}\n${linea}` : linea;
      continue;
    }
    const en = instante(c, diaPrimero);
    const separador = c.resto.indexOf(': ');
    if (!en || separador <= 0) {
      /* Una línea del sistema («cifrados de extremo a extremo», «cambió su número»): no es de nadie. */
      actual = null;
      continue;
    }
    actual = { en, autor: c.resto.slice(0, separador).trim(), texto: c.resto.slice(separador + 2), adjunto: null, omitido: false };
    mensajes.push(actual);
  }

  for (const m of mensajes) {
    let texto = m.texto.replace(EDITADO, '').trim();
    const primera = texto.split('\n')[0].trim();
    const android = ADJUNTO_ANDROID.exec(primera);
    const iphone = ADJUNTO_IPHONE.exec(texto);
    if (android) {
      m.adjunto = android[1].trim();
      texto = texto.split('\n').slice(1).join('\n').trim();
    } else if (iphone) {
      m.adjunto = iphone[1].trim();
      texto = texto.replace(ADJUNTO_IPHONE, '').trim();
    } else if (OMITIDO.test(texto)) {
      m.omitido = true;
      texto = '';
    }
    m.texto = texto;
  }

  const cuantos = new Map<string, number>();
  for (const m of mensajes) cuantos.set(m.autor, (cuantos.get(m.autor) ?? 0) + 1);

  return {
    mensajes,
    autores: [...cuantos.entries()].map(([nombre, n]) => ({ nombre, mensajes: n })).sort((x, y) => y.mensajes - x.mensajes),
    desde: mensajes.length ? new Date(Math.min(...mensajes.map((m) => m.en.getTime()))) : null,
    hasta: mensajes.length ? new Date(Math.max(...mensajes.map((m) => m.en.getTime()))) : null,
  };
}

/** El tipo de un archivo del chat por su extensión. Nulo = no se guarda (no lo abre el panel). */
export function tipoDelAdjunto(nombre: string): string | null {
  const extension = nombre.split('.').pop()?.toLowerCase() ?? '';
  return (
    {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
      mp4: 'video/mp4',
      '3gp': 'video/3gpp',
      opus: 'audio/ogg',
      ogg: 'audio/ogg',
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      aac: 'audio/aac',
      amr: 'audio/amr',
      pdf: 'application/pdf',
    }[extension] ?? null
  );
}

/**
 * Con quién es el chat, según el nombre del archivo: «Chat de WhatsApp con Juan
 * Pérez.txt» / «WhatsApp Chat with Juan Pérez.zip» / «WhatsApp Chat - Juan Pérez».
 */
export function contactoDelArchivo(nombre: string): string | null {
  const sinExtension = nombre.replace(/\.(txt|zip)$/i, '').trim();
  const m = /(?:chat de whatsapp con|whatsapp chat with|whatsapp chat -)\s+(.+)$/i.exec(sinExtension);
  return m ? m[1].trim() : null;
}
