import { sembrar } from './dobles/semilla-bot.ts';
import { responder } from '../src/server/modules/bot/cerebro.service.ts';
import { avisarAlEquipo } from '../src/server/modules/bot/equipo.ts';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { esPreguntaDeCuidados, INICIO_CUIDADOS } from '../src/server/modules/bot/politica.ts';
import { PROTOCOLOS_DE_CUIDADO } from '../src/lib/cuidados.ts';

/** 20/10: las preguntas de cuidados (Caicedo Abel, trasplante de cejas) van a la doctora. */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

await sembrar();

/*
 * Una hoja de cuidados de EJEMPLO: la lista real está vacía hasta que la
 * clínica mande las suyas, y sin ninguna el bot no manda el enlace.
 */
PROTOCOLOS_DE_CUIDADO.push({
  id: 'trasplante-capilar',
  nombre: 'Trasplante capilar',
  corto: 'trasplante',
  zona: 'capilar',
  normal: 'Texto de ejemplo.',
  bloques: [{ titulo: 'En casa', tipo: 'hacer', items: ['Texto de ejemplo.'] }],
});


const CAICEDO =
  'Buenas tardes. por cuanto tiempo mas utilizo la crema lubriderm y los spray de agua. ' +
  'Me puedo bañar normalmente, me refiero a la cabeza xon champu jhonson';

console.log('\n1) Lo que sí es pregunta de cuidados');
for (const t of [
  CAICEDO,
  '¿Hasta cuándo me aplico la crema?',
  'me puedo bañar normal?',
  '¿Puedo lavarme la cabeza ya?',
  'puedo usar el champú johnson',
  '¿cada cuánto me echo el spray?',
  '¿Puedo hacer ejercicio después del trasplante?',
  'ya puedo ponerme gorra?',
  '¿cuántos días tengo que usar el minoxidil?',
  'puedo usar gorra?',
  '¿cuántos días sin lavarme?',
  'cuándo me puedo quitar las vendas',
  '¿se me puede mojar la cabeza?',
  'ya puedo hacer deporte?',
  '¿hasta cuándo uso la crema que me dieron en la cita?',
]) {
  ok(esPreguntaDeCuidados(t), `cuidados: «${t.slice(0, 60)}»`);
}

console.log('\n2) Lo que no');
for (const t of [
  'quiero una cita',
  '¿hay parqueadero?',
  'puedo agendar el sábado?',
  '¿cuánto tiempo debo esperar para la cita?',
  '¿cuánto tiempo dura el trasplante?',
  '¿Debo lavarme el cabello antes de la valoración?',
  'puedo pagar con tarjeta?',
  'cuanto cuesta el plasma',
  'gracias',
  '?',
  '¿hasta cuándo puedo usar la promoción?',
  '¿cuánto tiempo tengo que esperar para tomar la cita?',
  '¿Debo lavarme el cabello para la valoración?',
  '¿Puedo lavarme el pelo antes de venir?',
  '¿Me puedo maquillar el día de la cita?',
]) {
  ok(!esPreguntaDeCuidados(t), `no es de cuidados: «${t}»`);
}

/*
 * 24/10 (la doctora): ya no se le reenvía a Casilda. Al paciente se le da el
 * WhatsApp del asistente clínico, con frase fija, y la conversación queda
 * marcada en el panel. Sin avisos.
 */
console.log('\n3) El bot le da el WhatsApp del asistente clínico, sin preguntarle a la IA');
const r1 = await responder({ canal: 'whatsapp', texto: CAICEDO, telefono: '573001110001' } as never);
// 23/11 (el dueño): «dudas que tengan los pacientes se le deben enviar a Casilda».
ok(r1.respuesta.startsWith(INICIO_CUIDADOS) && /\/cuidados/.test(r1.respuesta) && /se la pasé a la doctora/.test(r1.respuesta), 'le da el enlace a los cuidados y le pasa la pregunta a la doctora (23/11)', r1.respuesta);
ok(r1.origen === 'politica', 'no pasa por la IA', String(r1.origen));
ok(r1.escalar === true, 'queda marcada en el panel');
ok(Boolean(r1.pedirAyuda?.pregunta?.includes(CAICEDO.slice(0, 20))), 'la pregunta le llega a la doctora', JSON.stringify(r1.pedirAyuda));

console.log('\n4) Su «?» de después');
const r2 = await responder({
  canal: 'whatsapp',
  texto: '?',
  telefono: '573001110001',
  historial: [
    { de: 'persona', texto: CAICEDO },
    { de: 'bot', texto: r1.respuesta },
  ],
} as never);
ok(r2.respuesta.startsWith(INICIO_CUIDADOS) && Boolean(r2.pedirAyuda?.pregunta?.includes(CAICEDO.slice(0, 20))), 'un «?» después: lo mismo, con la misma pregunta (el aviso repetido no sale dos veces)', r2.respuesta);

const r3 = await responder({
  canal: 'whatsapp',
  texto: '?',
  telefono: '573001110002',
  historial: [{ de: 'persona', texto: CAICEDO }, { de: 'bot', texto: '¿En qué le puedo ayudar respecto a citas?' }],
} as never);
ok(r3.respuesta.startsWith(INICIO_CUIDADOS), 'un «?» tras una pregunta que se contestó mal la recoge', r3.respuesta);

console.log('\n5) En el panel no aplica');
const r4 = await responder({ canal: 'panel', rol: 'RECEPCION', texto: 'me puedo bañar normal?' } as never).catch(
  (e) => ({ respuesta: String(e), origen: 'error' }) as never,
);
ok(!String((r4 as { respuesta: string }).respuesta ?? '').startsWith(INICIO_CUIDADOS), 'el panel no la desvía');

console.log('\n6) Un aviso abierto no tapa uno distinto');
const e = env as Record<string, unknown>;
e.WHATSAPP_API_VERSION = 'v21.0';
e.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
e.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
e.BOT_NUMEROS_DEL_EQUIPO = '573009100013,573009100026';
ponerWhatsappConfigurado(true);
const envios: string[] = [];
let n = 0;
globalThis.fetch = (async (url: string, opciones?: RequestInit) => {
  const cuerpo = JSON.parse(String(opciones?.body ?? '{}')) as { to?: string };
  envios.push(String(cuerpo.to ?? url));
  n += 1;
  return new Response(JSON.stringify({ messages: [{ id: `wamid.aviso${n}` }] }), { status: 200 });
}) as typeof fetch;
const P = '573001119999';
await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
const base = { clave: P, bsuid: null, telefono: P, nombre: 'Caicedo' };
await avisarAlEquipo({ ...base, pregunta: 'quiero hablar con alguien', motivo: 'Pidió hablar con una persona' });
ok(envios.length === 2, 'el primer aviso llega a los dos', String(envios.length));
await avisarAlEquipo({ ...base, pregunta: 'hola?', motivo: 'Pidió hablar con una persona' });
ok(envios.length === 2, 'el mismo motivo al rato no se repite', String(envios.length));
await avisarAlEquipo({ ...base, pregunta: 'me salieron ampollas', motivo: 'Problema de salud después de un tratamiento (grave)' });
ok(envios.length === 4, 'un problema grave después sí avisa', String(envios.length));
await avisarAlEquipo({ ...base, pregunta: CAICEDO, motivo: 'Pregunta de cuidados después de su tratamiento', numeros: ['573009100013'], cadaPreguntaCuenta: true });
ok(envios.length === 5 && envios[4] === '573009100013', 'la pregunta de cuidados le llega a la doctora aunque haya otro abierto', JSON.stringify(envios));
await avisarAlEquipo({ ...base, pregunta: CAICEDO, motivo: 'Pregunta de cuidados después de su tratamiento', numeros: ['573009100013'], cadaPreguntaCuenta: true });
ok(envios.length === 5, 'la misma pregunta (su «?») no se le repite', String(envios.length));
await avisarAlEquipo({ ...base, pregunta: '¿y puedo hacer ejercicio?', motivo: 'Pregunta de cuidados después de su tratamiento', numeros: ['573009100013'], cadaPreguntaCuenta: true });
ok(envios.length === 6, 'otra pregunta de cuidados distinta sí le llega', String(envios.length));
await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
