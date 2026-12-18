import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { atenderEntrantes } from '../src/server/modules/bot/whatsapp.ts';
import { responder } from '../src/server/modules/bot/cerebro.service.ts';
import { avisarAlEquipo } from '../src/server/modules/bot/equipo.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import {
  diaDe,
  horaDe,
  nombreDe,
  pideAgendar,
  telefonoDe,
  tratamientosDe,
} from '../src/server/modules/bot/agendaDeLaDoctora.ts';
import { INICIO_ASISTENTE_CLINICO, INICIO_CUIDADOS } from '../src/server/modules/bot/politica.ts';
import { paraElEquipo } from '../src/server/modules/bot/doctora.ts';
import type { MensajeEntrante } from '../src/server/modules/whatsapp/webhook.service.ts';
import { PROTOCOLOS_DE_CUIDADO } from '../src/lib/cuidados.ts';

/**
 * 24/10, la doctora:
 *  1) En el chat de Casilda del panel no se veía lo que el bot le avisaba.
 *  2) Casilda quiere agendar desde su WhatsApp («Agéndame este paciente…» y
 *     el bot le contestaba «no hay ningún paciente esperando»).
 *  3) Cuando un paciente necesita a Casilda, ya no se le reenvía: se le da el
 *     WhatsApp del asistente clínico.
 * Con las frases tal cual las escribió ella.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

const CASILDA = '573009100015';
const EQUIPO = ['573009100013'];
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

const envios: Array<{ to: string; body: string }> = [];
let n = 0;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (url.includes('api.groq.com')) {
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Con gusto le ayudo.' } }] }), { status: 200 });
  }
  const c = JSON.parse(String(opciones?.body ?? '{}')) as { to?: string; text?: { body?: string }; template?: unknown };
  envios.push({ to: String(c.to ?? ''), body: String(c.text?.body ?? (c.template ? 'PLANTILLA' : '')) });
  n += 1;
  return new Response(JSON.stringify({ messages: [{ id: `wamid.salida.agenda.${n}` }] }), { status: 200 });
}) as typeof fetch;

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

olvidar();
await prisma.setting.deleteMany({ where: { key: { startsWith: 'doctora:' } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });

const servicios = await prisma.service.findMany({ select: { id: true, name: true, slug: true, durationMin: true } });

const REAL =
  'Agéndame este paciente\n\nOlga Dorulia\nTeléfono 3009100003\n\nJueves 28 octubre a las 4:00 pm\nacaba de cancelar la cita';

console.log('\n1) Leer lo que escribió Casilda');
{
  const ahora = new Date('2026-10-24T10:00:00Z');
  ok(pideAgendar(REAL), 'su mensaje es de agendar');
  ok(nombreDe(REAL, servicios) === 'Olga Dorulia', 'el nombre', String(nombreDe(REAL, servicios)));
  ok(telefonoDe(REAL) === '3009100003', 'el celular', String(telefonoDe(REAL)));
  const d = diaDe(REAL, ahora);
  ok(d.dia === '2026-10-28' && d.nombrado === 4, 'el día (28) y que dijo «jueves»', JSON.stringify(d));
  ok(horaDe(REAL) === '16:00', 'la hora: 4:00 pm', String(horaDe(REAL)));
  ok(tratamientosDe('Para mesoterapia capilar', servicios).map((s) => s.name).join() === 'Mesoterapia capilar', '«Para mesoterapia capilar»');
  ok(tratamientosDe('meso', servicios).map((s) => s.name).join() === 'Mesoterapia capilar', '«meso»');
  const una = 'agenda a Pilar Zenón López 300 123 4567, mesoterapia, el miércoles 28 a las 4 pm';
  ok(nombreDe(una, servicios) === 'Pilar Zenón López', 'en una sola línea: el nombre', String(nombreDe(una, servicios)));
  ok(telefonoDe(una) === '3001234567' && horaDe(una) === '16:00' && diaDe(una, ahora).dia === '2026-10-28', 'y el resto', `${telefonoDe(una)} ${horaDe(una)} ${diaDe(una, ahora).dia}`);
  for (const t of ['Quiero que me ayudes agendado pacientes', 'agéndame a Celecia', 'agenda a Dorado Pérez mañana', 'Reservale una cita a Cabezas', 'sácale una cita a mi prima']) {
    ok(pideAgendar(t), `pide agendar: «${t}»`);
  }
  for (const t of ['Gracias sigue agendado normalmente enfermeria', 'Hola agenda\nLa agenda entre el 4 y el 6 se cierra para médico', 'Tengo capacitación recuerda que es solo la agenda de médico', 'cierra el sábado 17', 'reagenda a Celecia para el lunes', 'cancela la cita de Pilar', 'qué días tengo cerrados']) {
    ok(!pideAgendar(t), `NO es agendar: «${t}»`);
  }
}

/* Un día hábil futuro que sea MIÉRCOLES, para repetir el «jueves 28» del caso real. */
const hoy = new Date();
const miercoles = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() + 5, 12));
while (miercoles.getUTCDay() !== 3) miercoles.setUTCDate(miercoles.getUTCDate() + 1);
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const N = miercoles.getUTCDate();
const MES = MESES[miercoles.getUTCMonth()];
const DIA_ISO = miercoles.toISOString().slice(0, 10);

let k = 0;
async function escribe(numero: string, texto: string): Promise<string> {
  k += 1;
  const m: MensajeEntrante = {
    wamid: `wamid.agenda.${numero}.${k}.${Date.now()}`,
    toPhoneId: '1344313322100989',
    fromPhone: numero,
    kind: 'text',
    body: texto,
    profileName: numero === CASILDA ? 'Casilda' : 'Equipo',
    sentAt: new Date(),
    raw: {} as never,
  };
  await prisma.whatsappMessage.create({ data: m });
  envios.length = 0;
  await atenderEntrantes([m]);
  return envios.filter((x) => x.to === numero).map((x) => x.body).join('\n---\n');
}
const casilda = (texto: string) => escribe(CASILDA, texto);

const PACIENTE = '573009100003';
await prisma.appointment.deleteMany({ where: { contactPhone: PACIENTE } });
await prisma.patient.deleteMany({ where: { phone: PACIENTE } });

console.log('\n2) Casilda agenda por WhatsApp, como lo escribió');
{
  const r1 = await casilda(REAL.replace('Jueves 28 octubre', `Jueves ${N} ${MES}`));
  ok(new RegExp(`el ${N} es \\*miércoles\\*, no jueves`).test(r1), 'el día no cuadra: le pregunta cuál', r1);
  ok(!/No hay ningún paciente esperando/.test(r1), 'ya no le dice «no hay ningún paciente esperando»');
  const r2 = await casilda('Para mesoterapia capilar');
  ok(/¿Qué día\?/.test(r2), 'con el tratamiento, falta el día', r2);
  const r3 = await casilda(`el miércoles ${N}`);
  ok(/Voy a agendar/.test(r3) && /Olga Dorulia · 300 910 0003/.test(r3) && /Mesoterapia capilar/.test(r3) && /4:00/.test(r3) && /¿La agendo\?/.test(r3), 'le lee el resumen y pide el sí', r3);
  ok((await prisma.appointment.count({ where: { contactPhone: PACIENTE } })) === 0, 'antes del sí no hay cita');
  const r4 = await casilda('Sí');
  const cita = await prisma.appointment.findFirst({ where: { contactPhone: PACIENTE }, include: { service: true } });
  ok(/Listo, quedó agendada/.test(r4), 'le confirma', r4);
  ok(Boolean(cita) && cita!.service.name === 'Mesoterapia capilar' && cita!.contactName === 'Olga Dorulia', 'la cita existe, con su tratamiento y nombre', JSON.stringify(cita?.contactName));
  ok(Boolean(cita) && new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(cita!.startsAt).replace(',', '') === `${DIA_ISO} 16:00`, 'el día y la hora correctos', cita?.startsAt.toISOString());
  ok(Boolean(cita?.patientId), 'unida a una ficha (nueva)');
  ok(envios.some((x) => x.to === PACIENTE), 'al paciente le llegó la confirmación');
  const r5 = await casilda('Sí');
  ok((await prisma.appointment.count({ where: { contactPhone: PACIENTE } })) === 1, 'un segundo «sí» no agenda dos veces', r5);
}

console.log('\n3) Lo que no se puede o falta');
{
  const r1 = await casilda(`Agéndame a Noguera Gómez 3001112233, mesoterapia, el miércoles ${N} a las 4:00 pm`);
  ok(/No la puedo agendar a esa hora/.test(r1) || /Voy a agendar/.test(r1), 'misma hora que Olga: o choca, o cabe (hay 2 cupos)', r1);
  const r2 = await casilda('no');
  ok(/no agendé nada/.test(r2), '«no» suelta el borrador', r2);
  const r3 = await casilda('Quiero que me ayudes agendado pacientes');
  ok(/¿A nombre de quién la agendo\?/.test(r3), 'pedir ayuda para agendar: le pregunta el nombre', r3);
  const r4 = await casilda('cierra el sábado 31, voy de viaje');
  ok(!/A nombre de quién/.test(r4), 'cerrar el día sigue funcionando aunque haya una cita a medias', r4);
  ok(!(await prisma.setting.findUnique({ where: { key: `doctora:agendar:${CASILDA}` } })), 'y la cita a medias se suelta');
  await casilda('no');
}

console.log('\n4) Cuando el paciente necesita a Casilda: el WhatsApp del asistente clínico');
{
  const casos: Array<[string, string]> = [
    ['quiero hablar con la doctora', '573008881001'],
    ['puedo hablar con una persona?', '573008881002'],
    ['Buenas tardes. por cuanto tiempo mas utilizo la crema lubriderm y los spray de agua. Me puedo bañar normalmente', '573008881003'],
  ];
  for (const [texto, tel] of casos) {
    const r = await responder({ canal: 'whatsapp', texto, telefono: tel } as never);
    if (r.respuesta.startsWith(INICIO_CUIDADOS)) {
      /*
       * 23/11 (el dueño): las dudas, a Casilda. La de cuidados lleva el enlace a
       * /cuidados y la pregunta le llega a ella, en vez de darle el número.
       */
      ok(/ya se la pasé a la doctora/.test(r.respuesta) && Boolean(r.pedirAyuda) && r.escalar === true, `«${texto}»: el enlace y la pregunta a la doctora`, r.respuesta);
      continue;
    }
    ok(r.respuesta.startsWith(INICIO_ASISTENTE_CLINICO) && /WhatsApp 300 910 0015/.test(r.respuesta), `«${texto}»: le da el WhatsApp`, r.respuesta);
    ok(!r.pedirAyuda && r.escalar === true, '   sin avisar a nadie, y queda marcada en el panel', JSON.stringify(r.pedirAyuda));
  }
  const queja = await responder({ canal: 'whatsapp', texto: 'quiero poner una queja, me cobraron doble', telefono: '573008881004' } as never);
  ok(Boolean(queja.pedirAyuda) && !queja.respuesta.startsWith(INICIO_ASISTENTE_CLINICO), 'una queja sigue yendo al equipo', JSON.stringify(queja.pedirAyuda));

  // Por WhatsApp de verdad: a Casilda no le llega nada.
  const tel = '573008881010';
  const m: MensajeEntrante = { wamid: `wamid.persona.agenda.${Date.now()}`, toPhoneId: '1344313322100989', fromPhone: tel, kind: 'text', body: 'quiero hablar con la doctora', profileName: 'Paciente', sentAt: new Date(), raw: {} as never };
  await prisma.whatsappMessage.create({ data: m });
  envios.length = 0;
  await atenderEntrantes([m]);
  ok(!envios.some((x) => x.to === CASILDA || EQUIPO.includes(x.to)), 'a Casilda y al equipo no les llega ningún aviso', JSON.stringify(envios.map((x) => x.to)));
  ok(envios.some((x) => x.to === tel && x.body.startsWith(INICIO_ASISTENTE_CLINICO)), 'al paciente le llega el mensaje');
  const filaPaciente = await prisma.whatsappMessage.findUnique({ where: { wamid: m.wamid } });
  ok(filaPaciente?.needsHuman === true, 'la conversación queda marcada en el panel');
}

console.log('\n4b) Un problema de salud grave: el aviso va a Casilda (24/10)');
{
  const r = await responder({ canal: 'whatsapp', texto: 'despues del laser me salieron ampollas y me arde mucho', telefono: '573008881030' } as never);
  ok(r.pedirAyuda?.soloLaDoctora === true, 'el aviso es para Casilda', JSON.stringify(r.pedirAyuda));
  ok(/urgencias/.test(r.respuesta) && !r.respuesta.startsWith(INICIO_ASISTENTE_CLINICO), 'al paciente: la frase de salud, no el WhatsApp', r.respuesta.slice(0, 60));
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
  const tel = '573008881031';
  const m: MensajeEntrante = { wamid: `wamid.salud.agenda.${Date.now()}`, toPhoneId: '1344313322100989', fromPhone: tel, kind: 'text', body: 'despues del laser me salieron ampollas y me arde mucho', profileName: 'Paciente', sentAt: new Date(), raw: {} as never };
  await prisma.whatsappMessage.create({ data: m });
  envios.length = 0;
  await atenderEntrantes([m]);
  const avisos = envios.filter((x) => /necesita ayuda/.test(x.body)).map((x) => x.to);
  ok(JSON.stringify(avisos) === JSON.stringify([CASILDA]), 'por WhatsApp le llega SOLO a Casilda', JSON.stringify(avisos));
  ok(envios.some((x) => x.to === CASILDA && /ampollas/.test(x.body)), 'con lo que escribió el paciente');
}

console.log('\n5) Lo que el bot le avisa al equipo queda en su chat del panel');
{
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: EQUIPO[0], kind: 'aviso-equipo' } });
  const ok1 = await avisarAlEquipo({ clave: '573008881020', telefono: '573008881020', nombre: 'Caicedo Abel', pregunta: 'por cuánto tiempo más utilizo la crema', motivo: 'Pregunta de prueba' });
  const fila = await prisma.whatsappMessage.findFirst({ where: { fromPhone: EQUIPO[0], kind: 'aviso-equipo' } });
  ok(ok1 && Boolean(fila), 'el aviso queda como fila en su conversación');
  ok(/Caicedo Abel/.test(fila?.replyText ?? '') && /por cuánto tiempo más utilizo la crema/.test(fila?.replyText ?? ''), 'con el paciente y lo que escribió', fila?.replyText?.slice(0, 80));
  ok(fila?.wamid === 'wamid.salida.agenda.' + n || /^wamid\.salida\.agenda\./.test(fila?.wamid ?? ''), 'con el id de Meta (para ver si se entregó)', fila?.wamid);
}

console.log('\n6) El equipo también maneja la agenda de la doctora (26/10)');
const EQ = EQUIPO[0];
const CELECIA = '573005556677';
await prisma.appointment.deleteMany({ where: { contactPhone: CELECIA } });
await prisma.patient.deleteMany({ where: { phone: CELECIA } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
{
  const ver = await escribe(EQ, 'qué días tiene cerrados la doctora');
  ok(/La doctora (no )?tiene/.test(ver) && !/\bSu agenda\b/.test(ver), 've los días cerrados, hablando de la doctora', ver);

  // Cada uno con su pregunta: el «sí» de uno no confirma lo del otro.
  const viernes = new Date(miercoles); viernes.setUTCDate(viernes.getUTCDate() + 2);
  const sabado = new Date(miercoles); sabado.setUTCDate(sabado.getUTCDate() + 3);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const p1 = await escribe(EQ, `cierra el sábado ${sabado.getUTCDate()} de ${MESES[sabado.getUTCMonth()]}, capacitación`);
  ok(/S[IÍ] o NO/.test(p1) && /la agenda de la doctora|La doctora/.test(p1), 'el equipo pide cerrar un día: se le pregunta', p1);
  const p2 = await casilda(`cierra el viernes ${viernes.getUTCDate()} de ${MESES[viernes.getUTCMonth()]}`);
  ok(/S[IÍ] o NO/.test(p2), 'Casilda pide cerrar OTRO día a la vez', p2);
  const si = await escribe(EQ, 'Sí');
  ok(/Listo, cerr[eé] la agenda de la doctora/.test(si), 'el «sí» del equipo cierra SU día', si);
  ok(Boolean(await prisma.setting.findUnique({ where: { key: `agenda:cerrado-doctora:${iso(sabado)}` } })), 'el sábado quedó cerrado');
  ok(!(await prisma.setting.findUnique({ where: { key: `agenda:cerrado-doctora:${iso(viernes)}` } })), '⚠ el viernes de Casilda NO se cerró con el «sí» del equipo');
  ok(Boolean(await prisma.setting.findUnique({ where: { key: `doctora:orden:${CASILDA}` } })), 'y la pregunta de Casilda sigue esperando su respuesta');
  const no = await casilda('no');
  ok(/no cerr[eé] nada/.test(no), 'Casilda dice no: no se cierra', no);
  await escribe(EQ, `abre el sábado ${sabado.getUTCDate()} de ${MESES[sabado.getUTCMonth()]}`);
  const abre = await escribe(EQ, 'sí');
  ok(/abr[ií] de nuevo la agenda de la doctora/.test(abre), 'y el equipo también la vuelve a abrir', abre);

  // Agendar: cada uno con su cita a medias.
  const d1 = await casilda('Quiero que me ayudes agendando pacientes');
  ok(/¿A nombre de quién la agendo\?/.test(d1), 'Casilda empieza una cita', d1);
  const e1 = await escribe(EQ, `Agéndame a Celecia Pérez 3005556677, mesoterapia capilar, el miércoles ${N} a las 10 am`);
  ok(/Voy a agendar/.test(e1) && /Celecia Pérez/.test(e1), 'el equipo agenda con todo en un mensaje: le lee el resumen', e1);
  const e2 = await escribe(EQ, 'sí');
  const cita = await prisma.appointment.findFirst({ where: { contactPhone: CELECIA } });
  ok(/Listo, quedó agendada/.test(e2) && Boolean(cita), 'y con su «sí» queda agendada', e2);
  ok(/Agendada por el equipo desde el WhatsApp \+573009100013/.test(cita?.message ?? ''), 'en la cita queda desde qué número se agendó', cita?.message ?? '');
  ok(Boolean(await prisma.setting.findUnique({ where: { key: `doctora:agendar:${CASILDA}` } })), '⚠ la cita a medias de Casilda sigue intacta');
  await casilda('no');

  // Con un paciente esperando respuesta, un mensaje sin deslizar que habla de agendar se pregunta.
  const OJEDA = '573008881040';
  await avisarAlEquipo({ clave: OJEDA, telefono: OJEDA, nombre: 'Ojeda Falando', pregunta: '¿me pueden atender el martes?', motivo: 'Pregunta de prueba' });
  const amb = await escribe(EQ, 'Dígale que sí la puede agendar el martes');
  ok(/respuesta para Ojeda Falando/.test(amb) && /deslice/.test(amb), '⚠ «dígale que… agendar» con un paciente esperando: se pregunta qué es', amb);
  ok(!envios.some((x) => x.to === OJEDA), 'y no se le manda nada a la paciente a ciegas');
  ok(!(await prisma.setting.findUnique({ where: { key: `doctora:agendar:${EQ}` } })), 'ni se abre una cita');
  const claro = await escribe(EQ, 'Agenda a Ojeda Falando 3008881040, mesoterapia capilar');
  ok(/¿Qué día\?/.test(claro), 'una orden clara sí se atiende aunque haya un paciente esperando', claro);
  await escribe(EQ, 'no');

  ok(paraElEquipo('Tiene 2 citas suyas. Su agenda del sábado') === 'La doctora tiene 2 citas. La agenda de la doctora del sábado', 'las frases se pasan a «la doctora»', paraElEquipo('Tiene 2 citas suyas. Su agenda del sábado'));
}

await prisma.appointment.deleteMany({ where: { contactPhone: { in: [PACIENTE, '573001112233', CELECIA] } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'doctora:' } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:' } } });

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
