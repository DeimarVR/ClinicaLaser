import { festivoDe } from '../src/lib/festivos.ts';
import http from 'node:http';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { atenderEntrantes } from '../src/server/modules/bot/whatsapp.ts';
import { archivoDe } from '../src/server/modules/whatsapp/archivosDelChat.ts';
import { mandarAdjunto } from '../src/server/modules/whatsapp/adjuntos.ts';
import { ponerAdjunto } from '../src/server/modules/bot/preguntas.service.ts';
import { contextoDe, herramientaLlamada, avisoValoracionPrimeraVez, esValoracionDePrimeraVez } from '../src/server/modules/bot/herramientas.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import { quienAtiende } from '../src/lib/quienAtiende.ts';
import { guardarObjeto } from '../src/server/storage.ts';
import { hoyEnLaClinica } from '../src/server/modules/asistente/lenguaje.ts';
import type { MensajeEntrante } from '../src/server/modules/whatsapp/webhook.service.ts';

/**
 * 17/10: los comprobantes y fotos de los pacientes se pasan al equipo y se ven
 * en el panel; las preguntas frecuentes mandan su archivo (video de cómo
 * llegar, medios de pago); la primera valoración lleva el aviso del centro.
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
const puerto = (s3.address() as { port: number }).port;
process.env.S3_ENDPOINT = `http://127.0.0.1:${puerto}`;
process.env.S3_BUCKET = 'cubo';
process.env.S3_ACCESS_KEY_ID = 'x';
process.env.S3_SECRET_ACCESS_KEY = 'y';
process.env.S3_REGION = 'auto';

/* ── Meta de mentira ── */
env.GROQ_API_KEY = 'gsk_clave_de_prueba_que_no_existe';
env.GROQ_MODEL = 'openai/gpt-oss-120b';
(env as Record<string, unknown>).AI_AGENT_ENABLED = true;
(env as Record<string, unknown>).AI_TOPE_DIARIO = 0;
(env as Record<string, unknown>).AI_TOPE_MENSUAL = 0;
env.WHATSAPP_API_VERSION = 'v21.0';
env.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
ponerWhatsappConfigurado(true);
const EQUIPO = ['573009100013', '573009100026', '573000000003'];
(env as Record<string, unknown>).BOT_NUMEROS_DEL_EQUIPO = EQUIPO.join(',');
delete (env as Record<string, unknown>).BOT_NUMERO_DE_LA_DOCTORA;
(env as Record<string, unknown>).BOT_ESPERA_ANTES_DE_CONTESTAR_MS = 0;

interface Salida { to: string; type: string; cuerpo: Record<string, unknown> }
const salidas: Salida[] = [];
let subidas = 0;
let groq = 0;
const FOTO = Buffer.from('foto-del-comprobante');
const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (url.includes('api.groq.com')) {
    groq += 1;
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Claro, ¿en qué le ayudo?' } }] }), { status: 200 });
  }
  if (url.includes('/media') && opciones?.method === 'POST') {
    subidas += 1;
    return new Response(JSON.stringify({ id: `media-subido-${subidas}` }), { status: 200 });
  }
  if (url.includes('/messages')) {
    const c = JSON.parse(String(opciones?.body ?? '{}')) as Record<string, unknown>;
    salidas.push({ to: String(c.to ?? ''), type: String(c.type), cuerpo: c });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${salidas.length}` }] }), { status: 200 });
  }
  if (url.includes('graph.facebook.com/v21.0/media-')) {
    return new Response(JSON.stringify({ url: 'https://lookaside.fbsbx.com/archivo', mime_type: 'image/jpeg' }), { status: 200 });
  }
  if (url.includes('lookaside.fbsbx.com')) return new Response(FOTO, { status: 200 });
  return fetchDeVerdad(entrada as never, opciones);
}) as typeof fetch;

let n = 0;
const tel = () => `57300555${String(++n).padStart(4, '0')}`;
function entrante(p: Partial<MensajeEntrante> & { wamid: string; fromPhone: string }): MensajeEntrante {
  return { toPhoneId: '1344313322100989', kind: 'text', body: null, profileName: 'Pilar', sentAt: new Date(), raw: {} as never, ...p };
}
async function llega(m: MensajeEntrante) {
  await prisma.whatsappMessage.create({ data: m });
  await atenderEntrantes([m]);
}
const a = (to: string) => salidas.filter((s) => s.to === to);

await sembrar();
olvidar();
await prisma.setting.deleteMany({ where: { key: { startsWith: 'wa:' } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'faq:' } } });

console.log('\n1) Un comprobante de pago (foto sin texto)');
{
  const P = tel();
  const foto = entrante({ wamid: `wamid.foto.${P}`, fromPhone: P, kind: 'image', raw: { id: 'x', type: 'image', image: { id: 'media-123', mime_type: 'image/jpeg' } } as never });
  ok(archivoDe(foto)?.mediaId === 'media-123', 'se reconoce el archivo del mensaje');
  await llega(foto);
  const guardado = await prisma.setting.findUnique({ where: { key: `wa:archivo:${foto.wamid}` } });
  ok(Boolean(guardado), '⚠ se guarda el archivo', guardado?.value);
  const ruta = guardado ? (JSON.parse(guardado.value) as { ruta: string }).ruta : '';
  ok(/^\/api\/archivos\/whatsapp\//.test(ruta), 'en la carpeta privada whatsapp/', ruta);
  ok([...objetos.values()].some((o) => o.cuerpo.equals(FOTO)), 'con los bytes de verdad en el bucket');
  const alPaciente = a(P);
  ok(alPaciente.length === 1 && /Recib[ií] la imagen/.test(String((alPaciente[0].cuerpo.text as { body: string })?.body)), '⚠ al paciente se le dice que se la pasamos al equipo', JSON.stringify(alPaciente.map((x) => x.cuerpo.text)));
  ok(!JSON.stringify(alPaciente).includes('no puedo abrir'), 'ya no dice «no puedo abrir fotos»');
  for (const t of EQUIPO) {
    const delEquipo = a(t);
    ok(delEquipo.some((x) => x.type === 'text' && /comprobante/.test(String((x.cuerpo.text as { body: string }).body)) && /admin\/whatsapp\?chat=/.test(String((x.cuerpo.text as { body: string }).body))), `⚠ ${t} recibe el aviso con el enlace al panel`);
    ok(delEquipo.some((x) => x.type === 'image'), `y la imagen misma`);
  }
  ok(groq === 0, 'sin gastar IA');
  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: foto.wamid } });
  ok(Boolean(fila?.handledAt) && /Recib/.test(fila?.replyText ?? ''), 'queda atendido y con la respuesta en el panel');

  // Una segunda foto enseguida: no se le repite el «recibí».
  const antes = a(P).length;
  const foto2 = entrante({ wamid: `wamid.foto2.${P}`, fromPhone: P, kind: 'image', raw: { image: { id: 'media-124', mime_type: 'image/jpeg' } } as never });
  await llega(foto2);
  ok(a(P).length === antes, 'diez fotos seguidas no son diez «recibí»');
  ok(Boolean(await prisma.setting.findUnique({ where: { key: `wa:archivo:${foto2.wamid}` } })), 'pero también se guarda');
}

console.log('\n2) Un sticker no se contesta; un documento con pie va al bot y al equipo');
{
  const P = tel();
  await llega(entrante({ wamid: `wamid.st.${P}`, fromPhone: P, kind: 'sticker', raw: { sticker: { id: 'media-st', mime_type: 'image/webp' } } as never }));
  ok(a(P).length === 0, 'al sticker no se le contesta');
  /* 30/11, Onofre: un sticker AL RECORDATORIO sí se contesta, preguntándole si viene. */
  const D = tel();
  const servicio = await prisma.service.findFirst({ where: { active: true } });
  const ini = new Date(Date.now() + 26 * 3_600_000);
  const cita = await prisma.appointment.create({ data: { serviceId: servicio!.id, contactName: 'Onofre Prueba', contactPhone: D, startsAt: ini, endsAt: new Date(ini.getTime() + 1800_000), status: 'PENDIENTE', manageToken: `tok-st-${D}`, source: 'WHATSAPP', whatsappReminderSentAt: new Date() } });
  await prisma.whatsappMessage.create({ data: { wamid: `wamid.rec.${D}`, toPhoneId: '1', fromPhone: D, kind: 'recordatorio', body: null, replyText: 'Estimado/a paciente,\n\nReciba un cordial saludo de parte Clinilaser. Le recordamos amablemente su cita programada para el día de mañana a las *5:00pm*.', sentAt: new Date(Date.now() - 60_000), handledAt: new Date(), raw: {} as never, appointmentId: cita.id } });
  await llega(entrante({ wamid: `wamid.st.${D}`, fromPhone: D, kind: 'sticker', raw: { sticker: { id: 'media-st2', mime_type: 'image/webp' } } as never }));
  ok(a(D).length === 1 && /podrá asistir/.test(String((a(D)[0]?.cuerpo.text as { body: string })?.body)), '⚠ Onofre: un sticker al recordatorio se contesta preguntando si viene', JSON.stringify(a(D).map((x) => x.cuerpo.text)));
  await prisma.appointment.delete({ where: { id: cita.id } });
  const Q = tel();
  await llega(entrante({ wamid: `wamid.doc.${Q}`, fromPhone: Q, kind: 'document', body: 'mi orden médica', raw: { document: { id: 'media-doc', mime_type: 'application/pdf', filename: 'orden.pdf', caption: 'mi orden médica' } } as never }));
  const groqAntes = groq;
  ok(groq >= 1 && groqAntes >= 1, 'con pie de foto hay algo que contestar: lo contesta el bot', String(groq));
  ok(!/Recib[ií] el documento/.test(String((a(Q)[0]?.cuerpo.text as { body: string })?.body)), 'y no se le manda el acuse fijo encima');
  ok(salidas.some((s) => EQUIPO.includes(s.to) && s.type === 'text' && /mi orden m[eé]dica/.test(JSON.stringify(s.cuerpo))), 'y el pie viaja en el aviso al equipo');
}

console.log('\n3) La pregunta frecuente con su video');
{
  const faq = await prisma.clinicFaq.create({ data: { question: '¿Cómo llego al centro?', answer: 'Estamos en la Carrera 35 # 17-68, Pasto.', active: true } });
  let error = '';
  try {
    await ponerAdjunto(faq.id, { ruta: '/api/archivos/sesiones/2026-10/abc.mp4', contentType: 'video/mp4', nombre: 'x.mp4' });
  } catch (e) {
    error = String(e);
  }
  ok(/no se subi/i.test(error), '⚠ no se cuelga un archivo de otra carpeta (una foto clínica)', error);
  error = '';
  try {
    await ponerAdjunto(faq.id, { ruta: '/api/archivos/preguntas/2026-10/abc.avif', contentType: 'image/avif', nombre: 'x.avif' });
  } catch (e) {
    error = String(e);
  }
  ok(/JPG|MP4/.test(error), 'ni un formato que WhatsApp no entrega tal cual', error);

  const ruta = await guardarObjeto('preguntas/2026-10/0123456789abcdef.mp4', new Uint8Array(Buffer.from('video-de-como-llegar')), 'video/mp4');
  await ponerAdjunto(faq.id, { ruta, contentType: 'video/mp4', nombre: 'Video_llegada.mp4' });
  olvidar();
  const ctx = await contextoDe('whatsapp', tel(), 'Pilar');
  const r = await herramientaLlamada('respuesta_del_centro')!.ejecutar({ pregunta: 'cómo llego' }, ctx);
  ok(r.adjuntos?.[0]?.ruta === ruta, '⚠ la respuesta trae el video', JSON.stringify(r.adjuntos));
  ok(/le llega el video/.test(r.paraElModelo), 'y al modelo se le dice que lo manda el sistema', r.paraElModelo.slice(-120));

  const P = tel();
  const subidasAntes = subidas;
  const e1 = await mandarAdjunto(P, r.adjuntos![0]);
  const e2 = await mandarAdjunto(P, r.adjuntos![0]);
  ok(e1.sent && e2.sent && a(P).every((x) => x.type === 'video'), 'el video sale como video', JSON.stringify(a(P).map((x) => x.type)));
  ok(subidas - subidasAntes === 1, 'y se sube a Meta UNA vez (el id se guarda)', String(subidas - subidasAntes));
  await prisma.clinicFaq.delete({ where: { id: faq.id } });
}

console.log('\n4) La primera valoración lleva el aviso del centro');
{
  ok(esValoracionDePrimeraVez('Diagnóstico tricológico') && esValoracionDePrimeraVez('Valoración capilar'), 'diagnóstico y valoración cuentan');
  ok(!esValoracionDePrimeraVez('Mesoterapia capilar'), 'mesoterapia no');
  ok(/\$200\.000/.test(avisoValoracionPrimeraVez()) && /gratuita/.test(avisoValoracionPrimeraVez()) && /\n/.test(avisoValoracionPrimeraVez()), 'el texto es el del centro');
  let dia = hoyEnLaClinica();
  const mas = (k: string, d: number) => new Date(Date.parse(`${k}T12:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
  dia = mas(dia, 6);
  while ([0, 6].includes(new Date(`${dia}T12:00:00Z`).getUTCDay()) || festivoDe(dia)) dia = mas(dia, 1);
  const P = tel();
  await prisma.patient.deleteMany({ where: { fullName: 'Fanny Primera Vez' } });
  const ctx = await contextoDe('whatsapp', P, 'Fanny');
  const agendar = herramientaLlamada('agendar')!;
  const r1 = await agendar.ejecutar({ nombre: 'Fanny Primera Vez', fecha: dia, hora: '09:00', tratamiento: 'valoración' }, ctx);
  ok(Boolean(r1.cita), 'se agenda la valoración', r1.paraElModelo.slice(0, 80));
  ok(r1.mensajesDelCentro?.[0] === avisoValoracionPrimeraVez(), '⚠ a la primera vez le sale el aviso', JSON.stringify(r1.mensajesDelCentro));
  ok(!/\$200/.test(r1.paraElModelo), 'y el precio no pasa por el modelo');
  const r2 = await agendar.ejecutar({ nombre: 'Fanny Primera Vez', fecha: dia, hora: '10:00', tratamiento: 'valoración' }, ctx);
  ok(Boolean(r2.cita) && !r2.mensajesDelCentro, 'a quien ya tiene una cita no se le repite', JSON.stringify(r2.mensajesDelCentro));
  await prisma.appointment.deleteMany({ where: { contactPhone: P } });
}

console.log('\n5) Quién atiende el servicio nuevo');
ok(quienAtiende('Limpieza más plasma facial con médico') === 'medico', '⚠ «limpieza más plasma facial con médico» es de la doctora');
ok(quienAtiende('Limpieza facial profunda') === 'enfermeria', 'la limpieza facial sigue siendo de enfermería');
ok(quienAtiende('Plasma rico en plaquetas (PRP)') === 'auxiliar', 'y el PRP de la auxiliar');

console.log('\n6) Agustin (23/11): las fotos llegan con un mensaje «unsupported» en el mismo grupo');
{
  const P = tel();
  const raro = entrante({ wamid: `wamid.raro.${P}`, fromPhone: P, kind: 'unsupported', raw: { type: 'unsupported' } as never });
  const f1 = entrante({ wamid: `wamid.f1.${P}`, fromPhone: P, kind: 'image', raw: { image: { id: 'media-301', mime_type: 'image/jpeg' } } as never });
  const f2 = entrante({ wamid: `wamid.f2.${P}`, fromPhone: P, kind: 'image', raw: { image: { id: 'media-302', mime_type: 'image/jpeg' } } as never });
  for (const m of [raro, f1, f2]) await prisma.whatsappMessage.create({ data: m });
  await atenderEntrantes([raro, f1, f2]);
  const dicho = a(P).map((x) => String((x.cuerpo.text as { body?: string } | undefined)?.body ?? '')).join(' | ');
  ok(/Recibí sus archivos/.test(dicho), '⚠ se le dice que se recibieron sus fotos', dicho);
  ok(!/no puedo abrir fotos/.test(dicho), 'y no «no puedo abrir fotos»', dicho);
}

s3.close();
console.log(`\n══ ${total} aserciones, ${malos} FALLOS ══`);
await prisma.$disconnect();
process.exit(malos ? 1 : 0);
