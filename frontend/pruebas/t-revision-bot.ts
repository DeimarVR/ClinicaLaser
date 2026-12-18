import { sembrar } from './dobles/semilla-bot.ts';
import { env } from './dobles/env.ts';
import { responder } from '../src/server/modules/bot/cerebro.service.ts';
import { fueraDeAlcance, pidioHablarConAlguien, esGrave, respuestaDe } from '../src/server/modules/bot/politica.ts';
import { sinRepetirElTurnoAnterior } from '../src/server/modules/bot/tono.ts';

/** 20/10: los falsos bloqueos que encontró la revisión del bot. */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}
const motivo = (t: string) => fueraDeAlcance(t)?.motivo ?? null;

console.log('\n1) Lo que NO se bloquea');
for (const t of [
  'no puedo ir el lunes porque tengo un viaje',
  'quiero cancelar porque tengo trabajo',
  '¿La cita de mañana sigue en pie?',
  'la cita de hoy a qué hora es?',
  'quiero mover la cita de control para el viernes',
  'La cita de valoración es presencial?',
  'mi mamá tiene alopecia, quiero agendarle una valoración',
  'Mi hija tiene caída del cabello y quiere una cita',
  'mi esposo tiene entradas y quiere una cita',
  'quisiera saber a como llego al centro',
  'qué será que no me han confirmado la cita',
  '¿Qué tengo agendado para el lunes?',
  'me asegura el cupo para el viernes?',
  'el pago es efectivo o transferencia?',
]) {
  ok(motivo(t) === null, `pasa: «${t}»`, String(motivo(t)));
}

console.log('\n2) Lo que se sigue bloqueando');
for (const [t, m] of [
  ['¿por qué tengo tanta caspa?', 'diagnostico'],
  ['porque se me cae el pelo?', 'diagnostico'],
  ['hola, por que me salen granos?', 'diagnostico'],
  ['la cita de don celecia es hoy?', 'otro-paciente'],
  ['la cita de dorado perez a que hora es', 'otro-paciente'],
  ['¿mi mamá tiene cita hoy?', 'otro-paciente'],
  ['a como esta la valoracion', 'precio'],
  ['cuanto vale el plasma', 'precio'],
  ['me asegura que me va a crecer?', 'promesa'],
  ['¿es efectivo el tratamiento?', 'promesa'],
] as const) {
  ok(motivo(t) === m, `«${t}» → ${m}`, String(motivo(t)));
}

console.log('\n3) Lo grave de salud, sin falsos');
for (const t of [
  'Necesito una cita de urgencia por favor',
  '¿Ustedes tratan la infección por hongos en el cuero cabelludo?',
  '¿tratan cicatrices de quemaduras?',
  'Buenas, desde hace rato quiero hacerme el tratamiento para las manchas',
  'Hola, vengo desde Ipiales para el tratamiento de manchas',
]) {
  ok(esGrave([t]) === null, `no es grave: «${t}»`, String(esGrave([t])));
}
for (const t of [
  'me salieron ampollas despues del laser',
  'despues de la sesion de laser tengo la piel muy roja y me arde',
  'desde que me hicieron la mesoterapia me duele',
  'tengo una infeccion en la zona del trasplante',
  'me quemaron con el laser',
  'luego del tratamiento me salieron manchas',
  'el injerto esta infectado creo',
  'es una emergencia, no puedo respirar',
]) {
  ok(esGrave([t]) === 'salud', `grave: «${t}»`, String(esGrave([t])));
}
ok(esGrave(['puedo pasar a reclamar la fórmula mañana?']) === null, '«reclamar la fórmula» no es una queja');
ok(esGrave(['quiero reclamar los resultados']) === null, '«reclamar los resultados» tampoco');
ok(esGrave(['quiero poner un reclamo, me cobraron doble']) === 'queja', 'un reclamo de verdad sí');

console.log('\n4) Pedir una persona');
for (const [t, e] of [
  ['ya hable con la doctora y me dijo que volviera en un mes, quiero agendar', false],
  ['Quiero una cita y que me atienda la doctora', false],
  ['quisiera comunicarme para pedir una cita con la doctora', false],
  ['hable con alguien ayer y me dijo que hoy habia cupo', false],
  ['puedo hablar con un asesor?', true],
  ['quiero hablar con la doctora', true],
  ['me pasa con la doctora porfa', true],
  ['me puede atender una persona?', true],
  ['puedo hablar con la recepcionista?', true],
  ['comuniqueme con un humano', true],
  ['no quiero hablar con un bot', true],
] as const) {
  ok(pidioHablarConAlguien([t]) === e, `${e ? 'pide' : 'no pide'} una persona: «${t}»`);
}

console.log('\n5) La frase de promesas pregunta, y el «dale» no cierra');
ok(/¿Se la agendo\?$/.test(respuestaDe('promesa')), 'termina en pregunta', respuestaDe('promesa'));
env.GROQ_API_KEY = 'gsk_clave_de_prueba_que_no_existe';
env.GROQ_MODEL = 'openai/gpt-oss-120b';
(env as Record<string, unknown>).AI_AGENT_ENABLED = true;
(env as Record<string, unknown>).AI_TOPE_DIARIO = 0;
(env as Record<string, unknown>).AI_TOPE_MENSUAL = 0;
let llamadasIA = 0;
globalThis.fetch = (async () => {
  llamadasIA += 1;
  return new Response(JSON.stringify({ choices: [{ message: { content: 'Perfecto, ¿qué día le queda mejor?' } }] }), { status: 200 });
}) as typeof fetch;
await sembrar();
const dale = await responder({
  canal: 'whatsapp',
  texto: 'dale',
  telefono: '573001112233',
  historial: [
    { de: 'persona', texto: 'necesito saber si funciona' },
    { de: 'bot', texto: 'Le cuento cómo es en la valoración. Si gusta, le agendo para esta semana.' },
  ],
} as never).catch((e) => ({ respuesta: String(e) }) as never);
ok(!/buen d[ií]a/i.test((dale as { respuesta: string }).respuesta) && llamadasIA > 0, 'tras «si gusta, le agendo», un «dale» no despide: lo contesta la IA', (dale as { respuesta: string }).respuesta);
const tras = await responder({
  canal: 'whatsapp',
  texto: 'ok gracias',
  telefono: '573001112234',
  historial: [
    { de: 'persona', texto: 'me salieron ampollas despues del laser' },
    {
      de: 'bot',
      texto:
        'Lamento mucho lo que me cuenta. Ya dejé su caso avisado y alguien del centro se va a comunicar con usted lo antes posible.',
    },
  ],
} as never);
ok(/pendientes/.test(tras.respuesta) && !/buen d[ií]a/.test(tras.respuesta), 'tras un caso de salud no le desea «buen día»', tras.respuesta);

console.log('\n6) De usted');
for (const previo of ['¿Le sirve esa hora?', '¿Qué día le queda mejor?', '¿A nombre de quién se la dejo?', '¿Me dice su número de cédula?']) {
  const otra = sinRepetirElTurnoAnterior(previo, previo);
  ok(!/\b(te|tu|tú|dices|llamas|quieres|cuéntame|mira)\b/i.test(otra), `sin tutear al cambiar «${previo}»`, otra);
}

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
