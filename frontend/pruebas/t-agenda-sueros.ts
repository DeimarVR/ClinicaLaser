import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { atenderAgenda, olvidarBorrador, tratamientosDe } from '../src/server/modules/bot/agendaDeLaDoctora.ts';
import { esPreguntaParaElBot } from '../src/server/modules/bot/equipo.ts';
import { toZonedDateKey } from '../src/server/lib/datetime.ts';

/**
 * 10/12, el equipo desde su WhatsApp: «Agéndame un paciente / Galando Baluna -
 * 317… - sueroterapia - Miércoles 16 diciembre a las 7:30 pm».
 *  - Salió el «Paquete de shock 6 sesiones + sueroterapia», sin ofrecer las siete sueroterapias.
 *  - «No solo sueroterapia» → «Listo, no agendé nada».
 *  - «Qué opciones de servicio de sueroterapia tienes» → «Listo, se lo envié a Emilio».
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

const e = env as Record<string, unknown>;
e.WHATSAPP_API_VERSION = 'v21.0';
e.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
globalThis.fetch = (async () =>
  new Response(JSON.stringify({ messages: [{ id: `wamid.sueros.${Date.now()}.${Math.random()}` }] }), { status: 200 })) as typeof fetch;

await sembrar();
const NOMBRES = [
  'Paquete de shock 6 sesiones + sueroterapia',
  'Suero refuerzo inmunologico',
  'Suero terapia anti estre y concentracion',
  'Suero terapia belleza integral',
  'Suero terapia caida de cabello',
  'suero terapia detox y disinflamacion',
  'Suero terapia Energia total',
  'Suero terapia hidratacion celular',
];
for (const [i, name] of NOMBRES.entries()) {
  await prisma.service.create({
    data: { slug: `suero-t-${i}`, name, shortDesc: 'x', description: 'x', durationMin: 60, category: 'Corporal', active: true, published: i === 0 || i === 6 },
  });
}
const servicios = await prisma.service.findMany({ where: { active: true }, select: { id: true, name: true, slug: true, durationMin: true } });
const nombres = (lista: Array<{ name: string }>) => lista.map((s) => s.name);

console.log('\n1) Qué es «sueroterapia»');
let r = tratamientosDe('Galando Baluna - 317 7207226 - sueroterapia - Miércoles 16 diciembre', servicios);
ok(r.length === 7 && !nombres(r).some((n) => /Paquete/.test(n)), '⚠ «sueroterapia» son las siete, sin el paquete', nombres(r).join(' | '));
ok(tratamientosDe('sueorterapia', servicios).length === 7, 'con el dedazo «sueorterapia» también');
ok(tratamientosDe('suero terapia', servicios).length === 7, 'y separada');
ok(nombres(tratamientosDe('sueroterapia energía total', servicios)).join() === 'Suero terapia Energia total', 'si dice cuál, queda esa');
ok(nombres(tratamientosDe('paquete de shock', servicios)).join() === 'Paquete de shock 6 sesiones + sueroterapia', 'el paquete, si nombra el paquete');
ok(nombres(tratamientosDe('mesoterapia capilar', servicios)).join() === 'Mesoterapia capilar', 'lo demás sigue igual');

console.log('\n2) Agendar una sueroterapia desde el WhatsApp del equipo');
const QUIEN = '573009100013';
await olvidarBorrador(QUIEN);
await prisma.appointment.deleteMany({ where: { contactPhone: { in: ['3009100030', '573009100030'] } } });
let dia = new Date(Date.now() + 3 * 86_400_000);
while ([0, 6].includes(new Date(`${toZonedDateKey(dia, 'America/Bogota')}T12:00:00Z`).getUTCDay())) dia = new Date(dia.getTime() + 86_400_000);
const clave = toZonedDateKey(dia, 'America/Bogota');
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const enLetras = `${DIAS[new Date(`${clave}T12:00:00Z`).getUTCDay()]} ${Number(clave.slice(8))} ${MESES[Number(clave.slice(5, 7)) - 1]}`;

let resp = await atenderAgenda(`Agéndame un paciente\n\nGalando Baluna - 317 7207226 - sueroterapia - ${enLetras} a las 4 pm por favor`, QUIEN, new Date(), '+573009100013');
ok(/¿Cuál de estos\?/.test(resp) && (resp.match(/^\d\. /gm) ?? []).length === 7, '⚠ pregunta cuál de las siete sueroterapias', resp.replace(/\n/g, ' / '));
resp = await atenderAgenda('la de hidratación celular', QUIEN, new Date(), '+573009100013');
ok(/Voy a agendar/.test(resp) && /hidratacion celular/i.test(resp), 'eligiendo «hidratación celular», el resumen lleva esa', resp.replace(/\n/g, ' / '));

console.log('\n3) «No solo sueroterapia» al resumen del paquete');
await olvidarBorrador(QUIEN);
resp = await atenderAgenda(`Agéndame a Galando Baluna 3009100030, paquete de shock, ${enLetras} a las 4 pm`, QUIEN, new Date(), '+573009100013');
ok(/Voy a agendar/.test(resp) && /Paquete/.test(resp), 'el resumen con el paquete', resp.replace(/\n/g, ' / '));
resp = await atenderAgenda('No solo sueroterapia', QUIEN, new Date(), '+573009100013');
ok(!/no agendé nada/.test(resp) && /¿Cuál de estos\?/.test(resp) && !/Paquete/.test(resp), '⚠ no suelta la cita: pregunta cuál sueroterapia', resp.replace(/\n/g, ' / '));
resp = await atenderAgenda('Qué opciones de servicio de sueroterapia tienes', QUIEN, new Date(), '+573009100013');
ok(/¿Cuál de estos\?/.test(resp) && /Energia total/.test(resp), 'preguntar las opciones con la cita abierta las lista', resp.replace(/\n/g, ' / '));
resp = await atenderAgenda('No', QUIEN, new Date(), '+573009100013');
ok(/no agendé nada/.test(resp), 'un «no» a secas sí la suelta');

console.log('\n4) Una pregunta para el bot no se le pasa al paciente');
ok(esPreguntaParaElBot('Qué opciones de servicio de sueroterapia tienes'), '⚠ «¿qué opciones de sueroterapia tienes?» es para el bot');
ok(!esPreguntaParaElBot('¿Qué tratamiento le interesa?'), '«¿qué tratamiento le interesa?» es para el paciente');
ok(!esPreguntaParaElBot('Que pena, no hay cupo hoy'), '«qué pena, no hay cupo» es para el paciente');

await prisma.service.deleteMany({ where: { slug: { startsWith: 'suero-t-' } } });
await olvidarBorrador(QUIEN);
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
