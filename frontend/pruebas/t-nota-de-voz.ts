import http from 'node:http';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { atenderEntrantes } from '../src/server/modules/bot/whatsapp.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import type { MensajeEntrante } from '../src/server/modules/whatsapp/webhook.service.ts';

/**
 * 27/10, Aurora: contestó al recordatorio con una nota de voz («mañana no
 * puedo asistir, era para cancelar la cita») y el bot le dijo que no podía
 * escucharla. Ahora el audio se transcribe y se contesta como texto.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

/* ── Un S3 de mentira, en memoria ── */
const objetos = new Map<string, { cuerpo: Buffer; tipo: string }>();
const s3 = http.createServer((req, res) => {
  const partes: Buffer[] = [];
  req.on('data', (c) => partes.push(c));
  req.on('end', () => {
    const ruta = decodeURIComponent((req.url ?? '').split('?')[0]);
    if (req.method === 'PUT') {
      objetos.set(ruta, { cuerpo: Buffer.concat(partes), tipo: String(req.headers['content-type'] ?? '') });
      res.writeHead(200, { ETag: '"x"' });
      res.end();
      return;
    }
    const o = objetos.get(ruta);
    if (!o) {
      res.writeHead(404, { 'Content-Type': 'application/xml' });
      res.end('<Error><Code>NoSuchKey</Code></Error>');
      return;
    }
    res.writeHead(200, { 'Content-Type': o.tipo, 'Content-Length': o.cuerpo.length });
    res.end(o.cuerpo);
  });
});
await new Promise<void>((r) => s3.listen(0, '127.0.0.1', () => r()));
process.env.S3_ENDPOINT = `http://127.0.0.1:${(s3.address() as { port: number }).port}`;
process.env.S3_BUCKET = 'cubo';
process.env.S3_ACCESS_KEY_ID = 'x';
process.env.S3_SECRET_ACCESS_KEY = 'y';
process.env.S3_REGION = 'auto';

const e = env as Record<string, unknown>;
e.GROQ_API_KEY = 'gsk_clave_de_prueba_que_no_existe';
e.GROQ_MODEL = 'openai/gpt-oss-120b';
e.AI_AGENT_ENABLED = true;
e.AI_TOPE_DIARIO = 0;
e.AI_TOPE_MENSUAL = 0;
e.WHATSAPP_API_VERSION = 'v21.0';
e.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
e.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
ponerWhatsappConfigurado(true);
const EQUIPO = ['573009100013'];
e.BOT_NUMEROS_DEL_EQUIPO = EQUIPO.join(',');
delete e.BOT_NUMERO_DE_LA_DOCTORA;
e.BOT_ESPERA_ANTES_DE_CONTESTAR_MS = 0;

const AUDIO = Buffer.from('OggS-nota-de-voz-de-prueba');
let dicho: string | null = 'Buen día, es que mañana no puedo asistir, era para cancelar la cita.';
let estadoGroq = 200;
const transcripciones: Array<{ modelo: string; idioma: string; archivo: number; tipo: string }> = [];
const alModelo: string[] = [];
const salidas: Array<{ to: string; body: string }> = [];
const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (url.includes('api.groq.com/openai/v1/audio/transcriptions')) {
    const f = opciones?.body as FormData;
    const archivo = f.get('file') as Blob;
    transcripciones.push({ modelo: String(f.get('model')), idioma: String(f.get('language')), archivo: archivo.size, tipo: archivo.type });
    if (estadoGroq !== 200) return new Response('{"error":"caído"}', { status: estadoGroq });
    return new Response(JSON.stringify({ text: dicho }), { status: 200 });
  }
  if (url.includes('api.groq.com')) {
    const cuerpo = JSON.parse(String(opciones?.body ?? '{}')) as { messages: Array<{ role: string; content: string }> };
    alModelo.push(String(cuerpo.messages.filter((m) => m.role === 'user').at(-1)?.content ?? ''));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Entiendo, ¿desea que la cancelemos o prefiere moverla para otro día?' } }] }), { status: 200 });
  }
  if (url.includes('/media') && opciones?.method === 'POST') {
    return new Response(JSON.stringify({ id: 'media-subido' }), { status: 200 });
  }
  if (url.includes('/messages')) {
    const c = JSON.parse(String(opciones?.body ?? '{}')) as { to?: string; text?: { body?: string } };
    salidas.push({ to: String(c.to ?? ''), body: String(c.text?.body ?? '') });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${salidas.length}` }] }), { status: 200 });
  }
  if (url.includes('graph.facebook.com/v21.0/media-')) {
    return new Response(JSON.stringify({ url: 'https://lookaside.fbsbx.com/audio', mime_type: 'audio/ogg; codecs=opus' }), { status: 200 });
  }
  if (url.includes('lookaside.fbsbx.com')) return new Response(AUDIO, { status: 200, headers: { 'Content-Type': 'audio/ogg' } });
  return fetchDeVerdad(entrada as never, opciones);
}) as typeof fetch;

let n = 0;
const tel = () => `57300777${String(++n).padStart(4, '0')}`;
function audio(fromPhone: string, wamid = `wamid.audio.${Date.now()}.${n}`): MensajeEntrante {
  return {
    wamid,
    toPhoneId: '1344313322100989',
    fromPhone,
    kind: 'audio',
    body: null,
    profileName: 'Aurora',
    sentAt: new Date(),
    raw: { audio: { id: `media-${wamid}`, mime_type: 'audio/ogg; codecs=opus', voice: true } } as never,
  };
}
async function llega(m: MensajeEntrante) {
  await prisma.whatsappMessage.create({ data: m });
  await atenderEntrantes([m]);
}
const a = (to: string) => salidas.filter((s) => s.to === to);
const RECIBI = /Recibí su nota de voz/;

await sembrar();
olvidar();
await prisma.setting.deleteMany({ where: { key: { startsWith: 'wa:' } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });

console.log('\n1) Aurora manda un audio: se escucha y se contesta');
{
  const T = tel();
  const m = audio(T);
  await llega(m);
  ok(transcripciones.length === 1, 'se transcribió una vez', String(transcripciones.length));
  ok(transcripciones[0]?.modelo === 'whisper-large-v3-turbo' && transcripciones[0]?.idioma === 'es', 'con Whisper turbo, en español', JSON.stringify(transcripciones[0]));
  ok(transcripciones[0]?.archivo === AUDIO.length && transcripciones[0]?.tipo === 'audio/ogg', 'con el audio que mandó', JSON.stringify(transcripciones[0]));
  ok(alModelo.some((t) => /no puedo asistir, era para cancelar la cita/.test(t)), '⚠ la IA recibe lo que DIJO', alModelo.at(-1)?.slice(0, 80));
  ok(a(T).length === 1 && !RECIBI.test(a(T)[0].body), '⚠ ya no le dice «no puedo escucharla»: le contesta', a(T)[0]?.body);
  ok(!salidas.some((s) => EQUIPO.includes(s.to)), 'y no se le pasa al equipo como archivo', JSON.stringify(salidas.map((s) => s.to)));
  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: m.wamid } });
  ok(fila?.body === '🎤 Buen día, es que mañana no puedo asistir, era para cancelar la cita.', 'en la conversación queda lo que dijo, con 🎤', String(fila?.body));
  ok(fila?.kind === 'audio' && Boolean(await prisma.setting.findUnique({ where: { key: `wa:archivo:${m.wamid}` } })), 'y el audio sigue guardado para escucharlo en el panel');
  ok(Boolean(fila?.handledAt) && Boolean(fila?.replyText), 'queda contestado');

  // Meta reintenta la entrega: no se paga dos veces.
  await prisma.whatsappMessage.update({ where: { wamid: m.wamid }, data: { handledAt: null, replyText: null } });
  const otra = { ...m, body: null, kind: 'audio' };
  await atenderEntrantes([otra]);
  ok(transcripciones.length === 1, 'un reintento de Meta no la vuelve a transcribir', String(transcripciones.length));
}

console.log('\n2) Si no se puede transcribir, como antes');
{
  estadoGroq = 500;
  const T = tel();
  await llega(audio(T));
  ok(a(T).some((s) => RECIBI.test(s.body)), 'Groq caído: le pide escribirlo, como antes', a(T)[0]?.body);
  ok(salidas.some((s) => EQUIPO.includes(s.to) && /nota de voz/.test(s.body)), 'y se le pasa al equipo');
  estadoGroq = 200;

  dicho = 'Subtítulos realizados por la comunidad de Amara.org';
  const T2 = tel();
  await llega(audio(T2));
  ok(a(T2).some((s) => RECIBI.test(s.body)), 'un audio en silencio (Whisper «oye» subtítulos): como antes', a(T2)[0]?.body);

  dicho = '   ';
  const T3 = tel();
  await llega(audio(T3));
  ok(a(T3).some((s) => RECIBI.test(s.body)), 'un audio vacío: como antes');

  dicho = 'Quiero cancelar la cita';
  const sinLlave = e.GROQ_API_KEY;
  delete e.GROQ_API_KEY;
  const antes = transcripciones.length;
  const T4 = tel();
  await llega(audio(T4));
  ok(transcripciones.length === antes && a(T4).some((s) => RECIBI.test(s.body)), 'sin llave de Groq no se intenta: como antes');
  e.GROQ_API_KEY = sinLlave;
}

s3.close();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
