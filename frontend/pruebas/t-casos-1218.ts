import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { esSoloUnaCortesia, esUnAcuseDelAviso, responder } from '../src/server/modules/bot/cerebro.service.ts';
import {
  diceQueSeLaMovieron,
  elSiContestaAlRecordatorio,
  pareceUnSiDeLaPersona,
  pideDatosDePago,
  pideMoverOCancelar,
  pideSusFotosOVideos,
  repiteElDiaYLaHora,
  seEquivocoDeChat,
} from '../src/server/modules/bot/tono.ts';
import { fueraDeAlcance } from '../src/server/modules/bot/politica.ts';
import { sinFechasPegadas } from '../src/server/modules/bot/citasDelPaciente.ts';
import { olvidar, tratamientoQueDijo, tratamientosQuePuedenSer } from '../src/server/modules/bot/conocimiento.ts';
import { nombreEnLaFrase } from '../src/server/modules/bot/memoria.ts';
import { contextoDe, herramientaLlamada } from '../src/server/modules/bot/herramientas.ts';
import { getZonedParts, parseZonedDateTime } from '../src/server/lib/datetime.ts';

/**
 * Arreglos del bot traídos del sistema modelo (casos del 13 al 18 de diciembre):
 *  - El «sí» al cambio de la cita no la movía («por favor», repetir el día y la
 *    hora, o un «si por favor» después de otra respuesta), y a veces confirmaba
 *    la cita de antes.
 *  - Dos fechas pegadas en la misma frase del bot.
 *  - «La cita me la movieron para las 5» y el bot confirmaba la hora vieja.
 *  - «Regálame el número de cuenta» → «no puedo proporcionar esa información».
 *  - Pedir los videos del progreso (filtro) y «perdón, este número no era»
 *    → «dejaré de escribirle».
 *  - Tratamientos pedidos con otro nombre (PDRN, control de implante, piling).
 *  - «Graviiass» y «se lo agradecería muchísimo» como cortesía.
 *  - «Correrme la cita» y «me fue imposible asistir» como pedir moverla.
 *  - La cita «pasó» mientras se reagendaba y el bot empezó una nueva.
 *  - «No es diagnóstico, sino bótox» se pasaba al equipo como duda médica.
 *  - El nombre dicho en la frase («De … es para control») y el bot lo preguntaba.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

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
const ids = await sembrar();

let llamoIA = 0;
globalThis.fetch = (async (u: unknown) => {
  const url = String(u);
  if (url.includes('graph.facebook.com')) {
    return new Response(JSON.stringify({ messages: [{ id: `wamid.t1218.${Date.now()}.${Math.random()}` }] }), { status: 200 });
  }
  llamoIA += 1;
  return new Response(JSON.stringify({ choices: [{ message: { content: '¿Me confirma si procedo con el cambio?' } }] }), { status: 200 });
}) as typeof fetch;

const ZONA = env.CLINIC_TIMEZONE as string;
const TEL = '573004461218';
async function limpiar() {
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: TEL } });
  await prisma.appointment.deleteMany({ where: { contactPhone: TEL } });
  await prisma.setting.deleteMany({ where: { key: { endsWith: TEL } } });
}
await limpiar();
type Turno = { de: 'bot' | 'persona'; texto: string };
const conversar = (texto: string, historial: Turno[] = []) =>
  responder({ canal: 'whatsapp', texto, telefono: TEL, claveDeLaConversacion: TEL, historial } as never);
const mk = (ini: Date, nombre: string, extra: Record<string, unknown> = {}) =>
  prisma.appointment.create({
    data: { serviceId: ids.mesoterapia.id, contactName: nombre, contactPhone: TEL, startsAt: ini, endsAt: new Date(ini.getTime() + 3600_000), status: 'PENDIENTE', manageToken: `tok-1218-${Math.random()}`, source: 'WHATSAPP', ...extra },
  });
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const a24 = (h: string) => {
  const m = /(\d{1,2}):(\d{2})\s*([ap])/.exec(h)!;
  let hh = Number(m[1]) % 12;
  if (m[3] === 'p') hh += 12;
  return `${String(hh).padStart(2, '0')}:${m[2]}`;
};
/** Un hueco libre de verdad, de la herramienta: [fecha, hora]. */
async function unHueco(desdeDias: number): Promise<[string, string]> {
  const ctx = await contextoDe('whatsapp', TEL, 'Prueba');
  ctx.claveDeLaConversacion = TEL;
  const desde = new Date(Date.now() + desdeDias * 86_400_000);
  const p = getZonedParts(desde, ZONA);
  const fecha = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  const r = await herramientaLlamada('ver_horarios_libres')!.ejecutar({ fecha, tratamiento: 'Mesoterapia capilar' }, ctx);
  const dia = /\((\d{4}-\d{2}-\d{2})\)/.exec(r.paraElModelo)![1];
  const hora = /:\s*(\d{1,2}:\d{2}\s*[ap]\.\s*m\.)/.exec(r.paraElModelo.slice(r.paraElModelo.indexOf(`(${dia})`)))![1];
  return [dia, a24(hora)];
}
const enPalabras = (fecha: string, hora: string) => {
  const d = new Date(`${fecha}T12:00:00Z`);
  const [h, m] = hora.split(':').map(Number);
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]} a las ${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
};

console.log('\n1) Lo que cuenta como «sí» al cambio');
ok(pareceUnSiDeLaPersona('Por favor') && pareceUnSiDeLaPersona('porfa 🙏'), '⚠ «Por favor» a secas es sí');
ok(!pareceUnSiDeLaPersona('Por favor me la puede cambiar para la mañana'), '«por favor me la cambia…» no es sí');
ok(repiteElDiaYLaHora('para el dia lunes 21 de diciembre a las 5 pm', '2026-12-21', '17:00'), '⚠ repite día y hora');
ok(repiteElDiaYLaHora('Para el Sábado 1 de la tarde', '2026-12-26', '13:00'), '⚠ «el sábado 1 de la tarde»');
ok(repiteElDiaYLaHora('si, confirmo para el dia lunes 21 de diciembre a las 5 pm', '2026-12-21', '17:00'), 'con «sí, confirmo» delante');
ok(!repiteElDiaYLaHora('para el martes a las 5 pm', '2026-12-21', '17:00'), 'otro día de la semana no');
ok(!repiteElDiaYLaHora('a las 6 pm', '2026-12-21', '17:00'), 'otra hora no');
ok(!repiteElDiaYLaHora('no, mejor a las 5 pm', '2026-12-21', '17:00'), 'con «no, mejor» no');
ok(!repiteElDiaYLaHora('el lunes', '2026-12-21', '17:00'), 'sin hora no cuenta');
const conOtraEnMedio: Turno[] = [
  { de: 'bot', texto: 'Estimado/a paciente, le recordamos su cita de mañana. Agradecemos confirmar si podrá asistir.' },
  { de: 'persona', texto: '6:30 pm' },
  { de: 'bot', texto: 'Paula, ¿le muevo entonces su cita de Diagnóstico tricológico para el lunes 18 de enero a las 6:30 p. m.?' },
  { de: 'persona', texto: 'es dermatologico' },
  { de: 'bot', texto: 'Le atiende nuestro especialista en implante capilar.' },
];
ok(!elSiContestaAlRecordatorio(conOtraEnMedio, 'si por favor'), '⚠ su «si por favor» es al cambio, no al recordatorio');

console.log('\n2) Lo que pide mover, lo que es cortesía');
ok(pideMoverOCancelar('Le solicito porfavor correrme la cita para este Viernes a las cinco de la tarde'), '⚠ «correrme la cita»');
ok(pideMoverOCancelar('Escribo porque me fue imposible asistir'), '⚠ «me fue imposible asistir»');
ok(pideMoverOCancelar('no pude ir a la cita'), '«no pude ir»');
ok(esUnAcuseDelAviso('Graviiass') && esSoloUnaCortesia('Grasias'), '⚠ «Graviiass» es un gracias');
ok(esSoloUnaCortesia('Se lo agradecería muchísimo'), '⚠ «se lo agradecería muchísimo»');
ok(!esSoloUnaCortesia('grande'), '«grande» no');

console.log('\n3) Lo que no es para la IA');
ok(seEquivocoDeChat('Perdón este número no era gracias'), '⚠ «este número no era»');
ok(!seEquivocoDeChat('este número no es el de la paciente'), 'el número equivocado de verdad va por otro lado');
ok(diceQueSeLaMovieron('Hola buen día, la cita me la movieron para las 5 pm !'), '⚠ «me la movieron»');
ok(pideDatosDePago('Regálame el número de cuenta por favor'), '⚠ número de cuenta');
ok(pideSusFotosOVideos('Buenas noches. Disculpe será que me puedes mandar los vídeos del progreso'), '⚠ videos del progreso');
ok(!pideSusFotosOVideos('¿Le puedo enviar las fotos?'), 'mandar ÉL las fotos no es pedirlas');
ok(fueraDeAlcance('Es que hay un error no es diagnóstico truco lógico sino botox') === null, '⚠ corregir el tratamiento no es duda médica');
ok(fueraDeAlcance('quiero que me den un diagnóstico de lo que tengo')?.motivo === 'diagnostico', 'pedir un diagnóstico sigue siéndolo');

console.log('\n4) Dos fechas pegadas');
ok(
  sinFechasPegadas('Le puedo pasar su cita para el jueves 17 de diciembre martes, 15 de diciembre de 2026 a las 6:00 p. m.') ===
    'Le puedo pasar su cita para el martes, 15 de diciembre de 2026 a las 6:00 p. m.',
  '⚠ queda la segunda fecha',
);
ok(
  sinFechasPegadas('tengo citas el sábado 16 de enero miércoles 16 de diciembre a las 5:00 p. m.') ===
    'tengo citas el miércoles 16 de diciembre a las 5:00 p. m.',
  '⚠ queda la segunda fecha (otra forma)',
);
const lista = 'el lunes 21 de diciembre, martes 22 de diciembre y miércoles 23 de diciembre';
ok(sinFechasPegadas(lista) === lista, 'una lista con comas no se toca');

console.log('\n5) Los tratamientos por otros nombres');
const otros = [
  await prisma.service.create({ data: { slug: 'adn-salmon', name: 'ADN de salmón', shortDesc: 'PDRN', description: '.', durationMin: 60, category: 'Facial', active: true, published: true, sortOrder: 20 } }),
  await prisma.service.create({ data: { slug: 'control-post', name: 'Control Postrasplante', shortDesc: 'Control', description: '.', durationMin: 30, category: 'Capilar', active: true, published: false, sortOrder: 21 } }),
  await prisma.service.create({ data: { slug: 'peeling-acne', name: 'Peeling químico acné', shortDesc: 'Peeling', description: '.', durationMin: 60, category: 'Facial', active: true, published: false, sortOrder: 22 } }),
  await prisma.service.create({ data: { slug: 'peeling-antiedad', name: 'Peeling químico antiedad', shortDesc: 'Peeling', description: '.', durationMin: 60, category: 'Facial', active: true, published: false, sortOrder: 23 } }),
];
olvidar();
const ctxT = await contextoDe('whatsapp', TEL, 'Prueba');
const catalogo = ctxT.conocimiento.tratamientos;
ok(tratamientoQueDijo('Buenos días por favor precio de pdrn de salmón', catalogo)?.nombre === 'ADN de salmón', '⚠ PDRN es el ADN de salmón');
ok(tratamientoQueDijo('En este mes necesito cita para el pdrn', catalogo)?.nombre === 'ADN de salmón', '«el pdrn» solo');
ok(tratamientoQueDijo('Si, control mensual de implante', catalogo)?.nombre === 'Control Postrasplante', '⚠ control de implante');
ok(tratamientosQuePuedenSer('Quiero separar un espacio para piling facial', catalogo).length === 2, '⚠ «piling» es de dos peelings');
ctxT.claveDeLaConversacion = TEL;
ctxT.loQueDijoLaPersona = ['Quiero separar un espacio para piling facial'];
ctxT.todoLoQueDijo = ctxT.loQueDijoLaPersona;
let r = await herramientaLlamada('ver_horarios_libres')!.ejecutar({ tratamiento: 'Peeling químico' }, ctxT);
ok(/cu[aá]l de ellos/.test(r.paraElModelo) && !/Horas libres/.test(r.paraElModelo), '⚠ se le pregunta cuál peeling, no se agenda un diagnóstico', r.paraElModelo.slice(0, 140));
ctxT.loQueDijoLaPersona = ['Quiero separar un espacio para piling facial', 'el de acné'];
ctxT.todoLoQueDijo = ctxT.loQueDijoLaPersona;
r = await herramientaLlamada('ver_horarios_libres')!.ejecutar({ tratamiento: 'Peeling químico' }, ctxT);
ok(/Peeling químico acné/.test(r.paraElModelo), 'con «el de acné», ese', r.paraElModelo.slice(0, 160));
for (const s of otros) await prisma.service.delete({ where: { id: s.id } });
olvidar();

console.log('\n6) El nombre dicho en la frase');
ok(nombreEnLaFrase('De Pedro Gómez es para control') === 'Pedro Gómez', '⚠ «De Pedro Gómez es para control»');
ok(nombreEnLaFrase('la cita es a nombre de Ana Torres por favor') === 'Ana Torres', '«a nombre de Ana Torres»');
ok(nombreEnLaFrase('quiero una cita para mañana') === null, 'sin nombre, nada');

console.log('\n7) En la conversación');
await limpiar();
const manana = new Date(Date.now() + 26 * 3_600_000);
const pm = getZonedParts(manana, ZONA);
const fechaManana = `${pm.year}-${String(pm.month).padStart(2, '0')}-${String(pm.day).padStart(2, '0')}`;
const movida = await mk(parseZonedDateTime(fechaManana, '19:30', ZONA), 'Darío Lema');
let res = await conversar('Hola buen día, la cita me la movieron para las 5 pm !');
ok(/En el sistema su cita aparece/.test(res.respuesta) && Boolean(res.pedirAyuda) && res.citaId === movida.id, '⚠ no se confirma otra hora, se le pregunta al equipo', res.respuesta);
ok((await prisma.appointment.findUnique({ where: { id: movida.id } }))?.status === 'PENDIENTE', 'y la cita no queda confirmada');
res = await conversar('Regálame el número de cuenta por favor');
ok(/datos para el pago/.test(res.respuesta) && Boolean(res.pedirAyuda), '⚠ los datos de pago se le piden al equipo', res.respuesta);
res = await conversar('Buenas noches. Disculpe será que me puedes mandar los vídeos del progreso');
ok(/los videos de su progreso/.test(res.respuesta) && Boolean(res.pedirAyuda), '⚠ los videos se le piden al equipo', res.respuesta);
res = await conversar('Perdón este número no era gracias', [{ de: 'bot', texto: 'Con gusto. Ya le pido al equipo los videos de su progreso y se los envían por aquí.' }]);
ok(/^No se preocupe/.test(res.respuesta) && !res.pedirAyuda && !/dejar[eé]/.test(res.respuesta), '⚠ se equivocó de chat, sin «dejaré de escribirle»', res.respuesta);
await limpiar();

console.log('\n8) El «sí» al cambio, dicho de otras formas');
async function conCambioPropuesto(nombre: string): Promise<{ id: string; fecha: string; hora: string; pregunta: string }> {
  await limpiar();
  const cita = await mk(new Date(Date.now() + 30 * 3_600_000), nombre);
  const [fecha, hora] = await unHueco(4);
  const ctx = await contextoDe('whatsapp', TEL, nombre);
  ctx.claveDeLaConversacion = TEL;
  const r0 = await herramientaLlamada('reagendar_cita')!.ejecutar({ fecha, hora }, ctx);
  const pregunta = `${nombre.split(' ')[0]}, moveríamos su cita de Mesoterapia capilar para el ${enPalabras(fecha, hora)}. ¿Me confirma si procedo con el cambio?`;
  if (!/se movería/.test(r0.paraElModelo)) console.log('   (la herramienta dijo:', r0.paraElModelo.slice(0, 120), ')');
  return { id: cita.id, fecha, hora, pregunta };
}
const movidaA = async (id: string, fecha: string, hora: string) => {
  const c = await prisma.appointment.findUnique({ where: { id } });
  return Boolean(c) && c!.startsAt.getTime() === parseZonedDateTime(fecha, hora, ZONA).getTime();
};
let p = await conCambioPropuesto('Jorge Mora');
llamoIA = 0;
res = await conversar(`para el dia ${enPalabras(p.fecha, p.hora)}`, [{ de: 'bot', texto: p.pregunta }]);
ok(/^¡Listo!/.test(res.respuesta) && (await movidaA(p.id, p.fecha, p.hora)) && llamoIA === 0, '⚠ repetir el día y la hora la mueve', res.respuesta);
p = await conCambioPropuesto('Marta López');
res = await conversar('Por favor', [{ de: 'bot', texto: p.pregunta }]);
ok(/^¡Listo!/.test(res.respuesta) && (await movidaA(p.id, p.fecha, p.hora)), '⚠ «Por favor» la mueve', res.respuesta);
p = await conCambioPropuesto('Paula Díaz');
res = await conversar('si por favor\ngracias', [
  { de: 'bot', texto: p.pregunta },
  { de: 'persona', texto: 'es dermatologico' },
  { de: 'bot', texto: 'Le atiende nuestro especialista en implante capilar.' },
]);
const conMedio = await prisma.appointment.findUnique({ where: { id: p.id } });
ok(/^¡Listo!/.test(res.respuesta) && (await movidaA(p.id, p.fecha, p.hora)), '⚠ con una respuesta en medio, su «sí» la mueve', res.respuesta);
ok(!/quedó confirmada: .*\(Mesoterapia/.test(res.respuesta) && conMedio?.status === 'CONFIRMADA', 'y no le confirma la de antes');

console.log('\n9) La cita acaba de pasar mientras la reagendaba');
await limpiar();
const reciente = await mk(new Date(Date.now() - 25 * 60_000), 'Andrés Ruiz', { status: 'CONFIRMADA' });
const [fJ, hJ] = await unHueco(3);
const ctxJ = await contextoDe('whatsapp', TEL, 'Andrés');
ctxJ.claveDeLaConversacion = TEL;
r = await herramientaLlamada('reagendar_cita')!.ejecutar({ fecha: fJ, hora: hJ }, ctxJ);
ok(/se movería/.test(r.paraElModelo) && r.paraElModelo.includes('Mesoterapia'), '⚠ encuentra la cita de hace un rato para moverla', r.paraElModelo.slice(0, 140));
await prisma.appointment.update({ where: { id: reciente.id }, data: { startsAt: new Date(Date.now() - 20 * 3_600_000), endsAt: new Date(Date.now() - 19 * 3_600_000) } });
r = await herramientaLlamada('reagendar_cita')!.ejecutar({ fecha: fJ, hora: hJ }, ctxJ);
ok(!/se movería/.test(r.paraElModelo), 'una de ayer ya no', r.paraElModelo.slice(0, 120));
await limpiar();

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
