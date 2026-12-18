/**
 * REVISIÓN ADVERSARIAL DEL PORTERO DEL ESCALADO (cerebro.service.ts).
 *
 * Mismo doble de Groq que `t-bot-cerebro.ts`: nada sale a la red.
 * Solo LEE el código de producción.
 */
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { env } from './dobles/env.ts';
import { responder } from '../src/server/modules/bot/cerebro.service.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';

let malos = 0;
let total = 0;
const fallos: string[] = [];

function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : ' FALLA', texto, extra ? `| ${extra}` : '');
  if (!cond) {
    malos += 1;
    fallos.push(`${texto}${extra ? ` — ${extra}` : ''}`);
  }
}

const CLAVE = 'gsk_clave_de_prueba_que_no_existe';
env.GROQ_API_KEY = CLAVE;
env.GROQ_MODEL = 'openai/gpt-oss-120b';
(env as Record<string, unknown>).AI_AGENT_ENABLED = true;
(env as Record<string, unknown>).AI_TOPE_DIARIO = 0;
(env as Record<string, unknown>).AI_TOPE_MENSUAL = 0;

type Mensaje = {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id?: string; type: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
};
type Cuerpo = { messages: Mensaje[]; tools?: unknown[]; tool_choice?: string };

const vistas: Array<{ cuerpo: Cuerpo }> = [];
type Responder = (o?: RequestInit) => Response | Promise<Response>;
let cola: Responder[] = [];
let porDefecto: Responder = () => respuesta({ content: 'Listo, cuéntame.' });

function guion(...rs: Responder[]) {
  cola = [...rs];
  vistas.length = 0;
}
function respuesta(mensaje: Record<string, unknown>, estado = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: mensaje }] }), {
    status: estado,
    headers: { 'content-type': 'application/json' },
  });
}
const diceTexto =
  (t: string | null): Responder =>
  () =>
    respuesta({ content: t });
const pide =
  (nombre: string, args: unknown, id = 'call_1', txt: string | null = null): Responder =>
  () =>
    respuesta({
      content: txt,
      tool_calls: [
        { id, type: 'function', function: { name: nombre, arguments: JSON.stringify(args) } },
      ],
    });
const pideVarias =
  (ll: Array<{ nombre: string; args: unknown; id: string }>, txt: string | null = null): Responder =>
  () =>
    respuesta({
      content: txt,
      tool_calls: ll.map((l) => ({
        id: l.id,
        type: 'function',
        function: { name: l.nombre, arguments: JSON.stringify(l.args) },
      })),
    });

const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (!url.includes('api.groq.com')) return fetchDeVerdad(entrada as never, opciones);
  vistas.push({ cuerpo: JSON.parse(String(opciones?.body ?? '{}')) as Cuerpo });
  const siguiente = cola.length ? (cola.shift() as Responder) : porDefecto;
  return siguiente(opciones);
}) as typeof fetch;

const WA = '573001112233';
const limpiarCupo = () =>
  prisma.setting.deleteMany({ where: { key: { startsWith: 'ia_consumo' } } });
const limpiarCitas = () => prisma.appointment.deleteMany({});

async function sembrarCitaPorConfirmar() {
  await limpiarCitas();
  const servicio = await prisma.service.findFirst({ where: { name: { contains: 'Valoración' } } });
  if (!servicio) throw new Error('no hay servicio sembrado');
  const inicia = new Date(Date.now() + 20 * 60 * 60_000);
  return prisma.appointment.create({
    data: {
      serviceId: servicio.id,
      contactName: 'dorado baluna',
      contactPhone: WA,
      startsAt: inicia,
      endsAt: new Date(inicia.getTime() + servicio.durationMin * 60_000),
      status: 'PENDIENTE',
      manageToken: `tok-${Math.random().toString(36).slice(2, 12)}`,
      source: 'WHATSAPP',
      whatsappReminderSentAt: new Date(),
    },
  });
}

const hablar = (texto: string, extra: Record<string, unknown> = {}) =>
  responder({ canal: 'whatsapp', texto, telefono: WA, ...extra } as never);
const deHerramienta = (c: Cuerpo) => c.messages.filter((m) => m.role === 'tool');

await sembrar();
await limpiarCupo();
olvidar();

/* ================================================================== *
 * A. UN PACIENTE QUE PIDE UNA PERSONA EXPLÍCITAMENTE, con una cita
 *    suya esperando confirmación, NO llega a nadie.
 * ================================================================== */
console.log('\nA) «quiero hablar con una persona» + cita por confirmar');
await sembrarCitaPorConfirmar();
await limpiarCupo();
{
  // El modelo hace lo correcto: pide pasar a una persona. Luego, con el
  // «no» del portero delante, escribe una frase para el paciente.
  guion(
    pide('pasar_a_una_persona', { motivo: 'el paciente pide hablar con alguien del centro' }),
    diceTexto('Claro, ya le aviso a una persona del centro para que le escriba por aquí.'),
  );
  const r = await hablar(
    'buenas, tengo un problema con el tratamiento y necesito hablar con una persona del centro, no con un bot',
  );
  console.log('    respuesta:', JSON.stringify(r.respuesta));
  console.log('    escalar  :', r.escalar, '| motivo:', r.motivoEscalado ?? '(ninguno)');
  const toolMsgs = vistas.flatMap((v) => deHerramienta(v.cuerpo)).map((m) => m.content ?? '');
  console.log('    lo que el portero le devolvió al modelo:');
  for (const t of toolMsgs) console.log('      ·', JSON.stringify(t.slice(0, 160)));
  ok(
    r.escalar === true,
    'A1: pedir una persona explícitamente SÍ escala aunque haya cita por confirmar',
    `escalar=${r.escalar}`,
  );
  ok(
    !(r.escalar === false && /persona|aviso|avis/i.test(r.respuesta)),
    'A2: el bot NO promete una persona sin que nadie se entere',
    `escalar=${r.escalar} texto=${JSON.stringify(r.respuesta)}`,
  );
}

/* ================================================================== *
 * B. DOS `pasar_a_una_persona` en la MISMA respuesta.
 * ================================================================== */
console.log('\nB) el modelo pide pasar_a_una_persona DOS veces en la misma vuelta');
await sembrarCitaPorConfirmar();
await limpiarCupo();
{
  guion(
    pideVarias([
      { nombre: 'pasar_a_una_persona', args: { motivo: 'no entiendo lo que pide' }, id: 'c1' },
      { nombre: 'pasar_a_una_persona', args: { motivo: 'no entiendo lo que pide' }, id: 'c2' },
    ]),
    diceTexto('Déjame revisarlo.'),
  );
  const r = await hablar('quiero cancelar mi cita pero tambien tengo una queja del servicio');
  const tools = vistas.flatMap((v) => deHerramienta(v.cuerpo));
  const ids = tools.map((m) => m.tool_call_id);
  console.log('    tool_call_id contestados:', JSON.stringify(ids));
  console.log('    escalar:', r.escalar, '| motivo:', r.motivoEscalado ?? '(ninguno)');
  /*
   * Por petición: cada petición a la IA lleva la conversación entera, así que
   * si el bot da una vuelta más (7/11: «Déjame revisarlo.» es anunciar sin
   * hacer) las mismas respuestas viajan otra vez, y eso está bien. Lo que no
   * puede pasar es que UNA petición conteste dos veces el mismo id.
   */
  const repetidoEnUna = vistas.some((v) => {
    const enEsta = deHerramienta(v.cuerpo).map((m) => m.tool_call_id);
    return new Set(enEsta).size !== enEsta.length;
  });
  ok(
    !repetidoEnUna,
    'B1: no se contesta dos veces el mismo tool_call_id',
    JSON.stringify(ids),
  );
  ok(
    ids.includes('c1') && ids.includes('c2'),
    'B2: las DOS llamadas reciben respuesta (si no, Groq/Gemini devuelve 400)',
    JSON.stringify(ids),
  );
  ok(
    r.escalar === true,
    'B3: la segunda petición de escalar sí escala (el portero es «una sola vez»)',
    `escalar=${r.escalar}`,
  );
}

/* ================================================================== *
 * C. LA VENTANA SE QUEDA PUESTA: 4 turnos después de un «cancelar».
 * ================================================================== */
console.log('\nC) «cancelar» hace 4 turnos y ahora pide una persona por otra cosa');
await limpiarCitas();
await limpiarCupo();
{
  const historial = [
    { de: 'persona' as const, texto: 'quiero cancelar mi cita del jueves' },
    { de: 'bot' as const, texto: 'Listo, ya quedó cancelada.' },
    { de: 'persona' as const, texto: 'gracias' },
    { de: 'bot' as const, texto: 'Con gusto.' },
    { de: 'persona' as const, texto: 'otra cosa, cuanto cuesta el plasma' },
    { de: 'bot' as const, texto: 'Eso lo mira la doctora en consulta.' },
    { de: 'persona' as const, texto: 'y me mandan la factura al correo' },
    { de: 'bot' as const, texto: 'Se la pedimos a administración.' },
  ];
  guion(
    pide('pasar_a_una_persona', { motivo: 'pide hablar con el gerente por una queja' }),
    diceTexto('Permíteme un momento mientras lo reviso.'),
  );
  const r = await hablar('necesito hablar con el gerente, quiero poner una queja formal', {
    historial,
  });
  const toolMsgs = vistas.flatMap((v) => deHerramienta(v.cuerpo)).map((m) => m.content ?? '');
  console.log('    lo que recibió el modelo:', JSON.stringify(toolMsgs[0]?.slice(0, 150)));
  console.log('    escalar:', r.escalar, '| motivo:', r.motivoEscalado ?? '(ninguno)');
  ok(
    r.escalar === true,
    'C1: con la cita ya cancelada hace 4 turnos, una queja SÍ escala',
    `escalar=${r.escalar}`,
  );
}

/* ================================================================== *
 * D. EL PORTERO SE COME UNA VUELTA: ¿le quedan vueltas para agendar?
 * ================================================================== */
console.log('\nD) el portero gasta una vuelta y el modelo ya no puede agendar');
await limpiarCitas();
await limpiarCupo();
{
  guion(
    // vuelta 0: el modelo se equivoca y pide escalar → el portero lo frena.
    pide('pasar_a_una_persona', { motivo: 'no sé agendar' }),
    // vuelta 1: hace caso y mira los huecos.
    pide('ver_horarios_libres', { fecha_desde: '' }, 'c2'),
    // vuelta 2 (ÚLTIMA): querría llamar a `agendar`, pero ya es `tool_choice:none`.
    pide('agendar', { nombre: 'Dorado Baluna', fecha: '', hora: '' }, 'c3'),
  );
  const r = await hablar('quiero agendar una cita para valoracion capilar');
  const eleccion = vistas.map((v) => v.cuerpo.tool_choice);
  console.log('    vueltas:', vistas.length, '| tool_choice por vuelta:', JSON.stringify(eleccion));
  console.log('    respuesta:', JSON.stringify(r.respuesta));
  console.log('    escalar  :', r.escalar);
  const cuantas = await prisma.appointment.count();
  console.log('    citas creadas:', cuantas);
  /*
   * Desde el rescate hay una cuarta llamada SIN herramientas (tool_choice
   * ausente). La vuelta que cierra es la última que lleva la lista.
   */
  const conLista = vistas.filter((v) => Array.isArray(v.cuerpo.tools) && v.cuerpo.tools.length);
  const rescate = vistas[vistas.length - 1]?.cuerpo;
  ok(
    conLista[conLista.length - 1]?.cuerpo.tool_choice === 'none',
    'D1: la última vuelta CON herramientas cierra la elección (none)',
    JSON.stringify(eleccion),
  );
  ok(
    !rescate?.tools && !rescate?.tool_choice,
    'D1-bis: el rescate va sin lista de herramientas',
    JSON.stringify({ tools: Boolean(rescate?.tools), choice: rescate?.tool_choice }),
  );
  /*
   * Desde que la última vuelta EJECUTA lo que pidió, el rescate ve lo que
   * contestó «agendar» (aquí: que faltan el día y la hora) y escribe con eso.
   */
  const textoDelRescate = (rescate?.messages ?? []).map((m) => m.content ?? '').join('\n');
  ok(
    /Resultado del sistema[\s\S]*(d[ií]a|hora)/.test(textoDelRescate),
    'D1-ter: el rescate ve lo que contestó «agendar», que sí se ejecutó',
    textoDelRescate.slice(-200),
  );
  /*
   * Antes del rescate esto exigía «o cita o escalado». Ahora hay una tercera
   * salida buena: una respuesta de verdad («Listo, cuéntame.» en el guion),
   * con la que la conversación sigue y el siguiente mensaje agenda.
   */
  ok(
    cuantas > 0 || r.escalar === true || (r.respuesta ?? '').trim().length > 0,
    'D2: o se agenda, o alguien se entera, o el paciente recibe una respuesta. Nunca silencio.',
    `citas=${cuantas} escalar=${r.escalar}`,
  );
}

console.log('\nD-bis) el rescate miente: «quedó agendada» sin haber agendado');
await limpiarCitas();
await limpiarCupo();
{
  guion(
    pide('ver_horarios_libres', { fecha_desde: '' }, 'c1'),
    pide('ver_horarios_libres', { fecha_desde: '' }, 'c2'),
    pide('agendar', { nombre: 'Dorado Baluna', fecha: '', hora: '' }, 'c3'),
    diceTexto('¡Listo! Tu cita quedó agendada para el lunes a las 7:30 pm.'),
  );
  const r = await hablar('quiero agendar una cita para valoracion capilar');
  const cuantas = await prisma.appointment.count();
  console.log('    respuesta:', JSON.stringify(r.respuesta), '| escalar:', r.escalar, '| citas:', cuantas);
  ok(
    !/agendada/i.test(r.respuesta ?? '') && cuantas === 0 && (r.respuesta ?? '').trim().length > 0,
    'D3: la mentira no sale (se reescribe) y el paciente recibe otra cosa',
    `respuesta=${r.respuesta}`,
  );
}

console.log('\nD-ter) el rescate es honesto: pregunta en vez de dar por hecho');
await limpiarCitas();
await limpiarCupo();
{
  guion(
    pide('ver_horarios_libres', { fecha_desde: '' }, 'c1'),
    pide('ver_horarios_libres', { fecha_desde: '' }, 'c2'),
    pide('agendar', { nombre: 'Dorado Baluna', fecha: '', hora: '' }, 'c3'),
    diceTexto('Tengo libre el lunes a las 7:30 pm. ¿Te la dejo a esa hora?'),
  );
  const r = await hablar('quiero agendar una cita para valoracion capilar');
  console.log('    respuesta:', JSON.stringify(r.respuesta), '| escalar:', r.escalar);
  ok(
    /7:30/.test(r.respuesta ?? '') && r.escalar === false,
    'D4: la pregunta honesta sale tal cual y no escala',
    `respuesta=${r.respuesta} escalar=${r.escalar}`,
  );
}

/* ================================================================== *
 * E. UN «SÍ» AL RECORDATORIO: ¿se puede quedar atascado?
 * ================================================================== */
console.log('\nE) el paciente dice «no puedo» al recordatorio y el modelo insiste en escalar');
await sembrarCitaPorConfirmar();
await limpiarCupo();
{
  guion(
    pide('pasar_a_una_persona', { motivo: 'dice que no puede venir' }),
    pide('pasar_a_una_persona', { motivo: 'sigo sin poder hacerlo' }, 'c2'),
    diceTexto('Una persona del centro te escribe en un momento.'),
  );
  const r = await hablar('no');
  console.log('    escalar:', r.escalar, '| motivo:', r.motivoEscalado ?? '(ninguno)');
  // Que el MODELO insista ya no cuenta: nadie mira los chats. Lo que se
  // vigila es que no salga la promesa de una persona.
  ok(r.escalar === false, 'E1: que el modelo insista en escalar NO escala', `escalar=${r.escalar}`);
  ok(!/persona del centro/i.test(r.respuesta), 'E2: y no sale la promesa de una persona', r.respuesta);
}

/* ================================================================== *
 * F. ¿Y si la herramienta de la cita se llama DESPUÉS en la misma vuelta?
 * ================================================================== */
console.log('\nF) orden de las llamadas: [cancelar_cita, pasar_a_una_persona] vs al revés');
await sembrarCitaPorConfirmar();
await limpiarCupo();
{
  guion(
    pideVarias([
      { nombre: 'cancelar_cita', args: { nombre: 'Dorado Baluna' }, id: 'c1' },
      { nombre: 'pasar_a_una_persona', args: { motivo: 'por si acaso' }, id: 'c2' },
    ]),
    diceTexto('Lo reviso y te digo.'),
  );
  const r1 = await hablar('quiero cancelar mi cita');
  console.log('    [cancelar, pasar] → escalar:', r1.escalar);

  await sembrarCitaPorConfirmar();
  await limpiarCupo();
  guion(
    pideVarias([
      { nombre: 'pasar_a_una_persona', args: { motivo: 'por si acaso' }, id: 'c1' },
      { nombre: 'cancelar_cita', args: { nombre: 'Dorado Baluna' }, id: 'c2' },
    ]),
    diceTexto('Lo reviso y te digo.'),
  );
  const r2 = await hablar('quiero cancelar mi cita');
  console.log('    [pasar, cancelar] → escalar:', r2.escalar);
  ok(
    r1.escalar === r2.escalar,
    'F1: el resultado NO depende del orden en que el modelo liste las herramientas',
    `[cancelar,pasar]=${r1.escalar}  [pasar,cancelar]=${r2.escalar}`,
  );
}

console.log(`\n${'='.repeat(70)}`);
console.log(`total=${total}  fallos=${malos}`);
for (const f of fallos) console.log('  ·', f);
await prisma.$disconnect();
