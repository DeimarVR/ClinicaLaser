import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { atenderEntrantes } from '../src/server/modules/bot/whatsapp.ts';
import { responder } from '../src/server/modules/bot/cerebro.service.ts';
import { pidioALaDoctora } from '../src/server/modules/bot/politica.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import type { MensajeEntrante } from '../src/server/modules/whatsapp/webhook.service.ts';

/**
 * 20/10, el dueño: «cuando alguien pregunte por un humano o necesite una
 * consulta de ella, ¿lo transfieres a Casilda y al centro?». Pedir una persona:
 * al equipo Y a Casilda. Pedir a la doctora: solo a Casilda.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

const EQUIPO = ['573009100013', '573009100026'];
const CASILDA = '573009100015';
const e = env as Record<string, unknown>;
e.GROQ_API_KEY = 'gsk_clave_de_prueba_que_no_existe';
e.GROQ_MODEL = 'openai/gpt-oss-120b';
e.AI_AGENT_ENABLED = true;
e.AI_TOPE_DIARIO = 0;
e.AI_TOPE_MENSUAL = 0;
e.WHATSAPP_API_VERSION = 'v21.0';
e.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
e.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
e.BOT_NUMEROS_DEL_EQUIPO = EQUIPO.join(',');
e.BOT_NUMERO_DE_LA_DOCTORA = CASILDA;
e.BOT_ESPERA_ANTES_DE_CONTESTAR_MS = 0;
ponerWhatsappConfigurado(true);

/** Lo que pasa mientras el bot piensa (una persona que contesta en ese rato). */
let mientrasPiensa: (() => Promise<unknown>) | null = null;
const envios: Array<{ to: string; body: string }> = [];
let n = 0;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (url.includes('api.groq.com')) {
    await mientrasPiensa?.();
    return new Response(
      JSON.stringify({ choices: [{ message: { content: 'Claro, ya le aviso al equipo del centro para que le escriban por aquí.' } }] }),
      { status: 200 },
    );
  }
  const c = JSON.parse(String(opciones?.body ?? '{}')) as { to?: string; text?: { body?: string } };
  envios.push({ to: String(c.to ?? ''), body: String(c.text?.body ?? '') });
  n += 1;
  return new Response(JSON.stringify({ messages: [{ id: `wamid.salida.${n}` }] }), { status: 200 });
}) as typeof fetch;

await sembrar();
olvidar();

console.log('\n1) Qué es pedir a la doctora');
for (const [t, esperado] of [
  ['quiero hablar con la doctora', true],
  ['me pasa con la doctora porfa', true],
  ['puedo hablar con la dra?', true],
  ['puedo hablar con un asesor?', false],
  ['quiero hablar con una persona', false],
  ['quiero una cita con la doctora', false],
  ['quiero hablar con la doctora o con alguien de recepción', false],
] as const) {
  ok(pidioALaDoctora(t) === esperado, `${esperado ? 'a la doctora' : 'no solo a la doctora'}: «${t}»`);
}

console.log('\n2) Lo que decide el cerebro');
{
  // 24/10 (la doctora): ya no se le reenvía a Casilda; se le da el WhatsApp del asistente clínico.
  const persona = await responder({ canal: 'whatsapp', texto: 'puedo hablar con una persona?', telefono: '573008880001' } as never);
  ok(!persona.pedirAyuda && /asistente clínico/.test(persona.respuesta) && /300 910 0015/.test(persona.respuesta), 'pedir una persona: el WhatsApp del asistente clínico, sin avisos', JSON.stringify(persona.pedirAyuda));
  const doctora = await responder({ canal: 'whatsapp', texto: 'quiero hablar con la doctora', telefono: '573008880002' } as never);
  ok(!doctora.pedirAyuda && /asistente clínico/.test(doctora.respuesta) && /doctora/.test(doctora.motivoEscalado ?? ''), 'pedir a la doctora: igual, y el motivo lo dice', JSON.stringify(doctora.motivoEscalado));
  const queja = await responder({ canal: 'whatsapp', texto: 'quiero poner una queja, me cobraron doble', telefono: '573008880003' } as never);
  ok(Boolean(queja.pedirAyuda) && !queja.pedirAyuda?.soloLaDoctora && !queja.pedirAyuda?.tambienLaDoctora, 'una queja: al equipo, como antes', JSON.stringify(queja.pedirAyuda));
}

console.log('\n3) A quién le llega de verdad el WhatsApp');
async function llega(tel: string, texto: string) {
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: tel } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
  const m: MensajeEntrante = {
    wamid: `wamid.persona.${tel}.${Date.now()}`,
    toPhoneId: '1344313322100989',
    fromPhone: tel,
    kind: 'text',
    body: texto,
    profileName: 'Paciente',
    sentAt: new Date(),
    raw: {} as never,
  };
  await prisma.whatsappMessage.create({ data: m });
  envios.length = 0;
  await atenderEntrantes([m]);
  return envios.filter((x) => /necesita ayuda/.test(x.body)).map((x) => x.to).sort();
}
{
  const a = await llega('573008880011', 'puedo hablar con una persona?');
  ok(a.length === 0, 'pedir una persona: no le llega aviso a nadie', JSON.stringify(a));
  const b = await llega('573008880012', 'quiero hablar con la doctora');
  ok(b.length === 0, 'pedir a la doctora: tampoco', JSON.stringify(b));
  const c = await llega('573008880013', 'quiero poner una queja, me cobraron doble');
  ok(JSON.stringify(c) === JSON.stringify([...EQUIPO, CASILDA].sort()), 'una queja: al equipo y a Casilda (30/10)', JSON.stringify(c));
}
await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });

console.log('\n4) Si el aviso no sale, queda anotado en la fila');
{
  e.BOT_NUMEROS_DEL_EQUIPO = '';
  e.BOT_NUMERO_DE_LA_DOCTORA = '';
  const tel = '573008880099';
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: tel } });
  const m: MensajeEntrante = { wamid: `wamid.sinaviso.${Date.now()}`, toPhoneId: '1344313322100989', fromPhone: tel, kind: 'text', body: 'quiero poner una queja, me cobraron doble', profileName: 'X', sentAt: new Date(), raw: {} as never };
  await prisma.whatsappMessage.create({ data: m });
  await atenderEntrantes([m]);
  const f = await prisma.whatsappMessage.findUnique({ where: { wamid: m.wamid } });
  ok(Boolean(f?.needsHumanReason?.includes('aviso al equipo NO salió')), 'sin números a quién avisar, la fila lo dice', String(f?.needsHumanReason));
  e.BOT_NUMEROS_DEL_EQUIPO = EQUIPO.join(',');
  e.BOT_NUMERO_DE_LA_DOCTORA = CASILDA;
}

console.log('\n5) Si una persona contesta mientras el bot piensa, el bot se calla');
{
  const tel = '573008880077';
  const escribe = async (cuerpo: string) => {
    const m: MensajeEntrante = { wamid: `wamid.cruce.${Date.now()}`, toPhoneId: '1344313322100989', fromPhone: tel, kind: 'text', body: cuerpo, profileName: 'X', sentAt: new Date(), raw: {} as never };
    await prisma.whatsappMessage.create({ data: m });
    envios.length = 0;
    await atenderEntrantes([m]);
    return prisma.whatsappMessage.findUnique({ where: { wamid: m.wamid } });
  };
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: tel } });
  await escribe('mi prima me recomendó el centro por lo de la piel');
  ok(envios.some((x) => x.to === tel), 'sin nadie atendiendo, contesta el bot');
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: tel } });
  let veces = 0;
  mientrasPiensa = async () => {
    if (veces++) return;
    envios.length = 0;
    await prisma.whatsappMessage.create({ data: { wamid: `wamid.persona.cruce.${Date.now()}`, toPhoneId: '1344313322100989', fromPhone: tel, kind: 'panel', replyText: 'Hola, le ayudo yo', sentAt: new Date(), raw: { origen: 'celular' } } });
  };
  const f = await escribe('mi prima me recomendó el centro por lo de la piel');
  mientrasPiensa = null;
  ok(veces > 0 && !envios.some((x) => x.to === tel), 'contestó desde el celular en ese rato: el bot no manda nada', JSON.stringify(envios));
  ok(Boolean(f?.needsHuman) && /atendiendo alguien/.test(f?.needsHumanReason ?? ''), 'y el chat queda para esa persona', String(f?.needsHumanReason));
}

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
