import { festivoDe } from '../src/lib/festivos.ts';
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { contextoDe, herramientaLlamada } from '../src/server/modules/bot/herramientas.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import { esCirugiaDeTrasplante, esControlDeTrasplante, horaMinimaDelServicio, quienAtiende } from '../src/lib/quienAtiende.ts';
import { getAvailability, assertSlotIsFree } from '../src/server/services/availability.ts';
import { parseZonedDateTime } from '../src/server/lib/datetime.ts';
import { hoyEnLaClinica } from '../src/server/modules/asistente/lenguaje.ts';

/** 18/10: «plasma» a secas se pregunta (capilar o facial), y el facial solo desde las 5 p. m. */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

import { env } from './dobles/env.ts';
(env as Record<string, unknown>).AGENDA_DOCTORA_DESDE = '17:00';
await sembrar();
await prisma.businessHour.deleteMany({});
for (let d = 1; d <= 6; d += 1) {
  await prisma.businessHour.create({ data: { dayOfWeek: d, openTime: '08:00', closeTime: '20:00', active: true } });
}
const prp = await prisma.service.create({ data: { slug: 'prp-t', name: 'Plasma rico en plaquetas (PRP)', shortDesc: 'Capilar', description: 'x', durationMin: 30, category: 'Capilar', active: true, published: true, sortOrder: 3 } });
const facial = await prisma.service.create({ data: { slug: 'plasma-facial-t', name: 'Limpieza + plasma facial con médico', shortDesc: 'Facial', description: 'x', durationMin: 60, category: 'Facial', active: true, published: true, sortOrder: 4 } });
olvidar();

const mas = (k: string, d: number) => new Date(Date.parse(`${k}T12:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
let dia = mas(hoyEnLaClinica(), 5);
while ([0, 6].includes(new Date(`${dia}T12:00:00Z`).getUTCDay()) || festivoDe(dia)) dia = mas(dia, 1);

console.log('\n1) El plasma facial, desde las 5 p. m.');
ok(horaMinimaDelServicio('Limpieza + plasma facial con médico') === '17:00', 'el facial tiene hora mínima');
ok(horaMinimaDelServicio('Plasma rico en plaquetas (PRP)') === null, 'el capilar no');
const libres = await getAvailability({ fromDate: dia, days: 1, durationMin: 60, servicio: facial.name });
const horas = libres[0].slots.filter((s) => s.available).map((s) => s.time ?? s.start);
ok(libres[0].slots.length > 0 && libres[0].slots.every((s) => String(s.time ?? '').localeCompare('17:00') >= 0 || new Date(String(s.start)).getUTCHours() >= 22), '⚠ la agenda del facial no ofrece nada antes de las 5 p. m.', JSON.stringify(horas.slice(0, 3)));
const capilar = await getAvailability({ fromDate: dia, days: 1, durationMin: 30, servicio: prp.name });
ok(capilar[0].slots.some((s) => s.available && String(s.time) < '17:00'), 'el capilar sí tiene horas antes de las 5', JSON.stringify(capilar[0].slots.slice(0, 2)));
let error = '';
try {
  const a3 = parseZonedDateTime(dia, '15:00', 'America/Bogota');
  await assertSlotIsFree(a3, new Date(a3.getTime() + 3600_000), { servicio: facial.name, desdeElPanel: true });
} catch (e) {
  error = String(e);
}
ok(/5:00 p\. m\./.test(error), '⚠ ni desde el panel se agenda el facial a las 3 p. m.', error);

console.log('\n2) «Plasma» a secas se pregunta');
const ver = herramientaLlamada('ver_horarios_libres')!;
const T1 = '573009991001';
await prisma.appointment.deleteMany({ where: { contactPhone: T1 } });
const ctx = await contextoDe('whatsapp', T1, 'Pilar');
ctx.loQueDijoLaPersona = ['quiero una cita de plasma'];
ctx.todoLoQueDijo = ['quiero una cita de plasma'];
const r1 = await ver.ejecutar({ fecha: dia, tratamiento: 'plasma' }, ctx);
ok(/CAPILAR/.test(r1.paraElModelo) && /FACIAL/.test(r1.paraElModelo), '⚠ «plasma» a secas: pregunta capilar o facial', r1.paraElModelo.slice(0, 90));

ctx.loQueDijoLaPersona = ['es para el cabello, plasma capilar'];
const r2 = await ver.ejecutar({ fecha: dia, tratamiento: 'plasma' }, ctx);
ok(!/CAPILAR \(para/.test(r2.paraElModelo) && /a\. m\./.test(r2.paraElModelo), 'capilar: ofrece horas, también de mañana', r2.paraElModelo.slice(0, 120));

ctx.loQueDijoLaPersona = ['plasma facial por favor'];
const r3 = await ver.ejecutar({ fecha: dia, tratamiento: 'plasma' }, ctx);
const ofrecidas = r3.paraElModelo.split('La cita sería')[0];
ok(!/a\. m\./.test(ofrecidas) && /5:00 p\. m\./.test(ofrecidas), '⚠ facial: solo horas de la tarde', ofrecidas.slice(0, 160));

const agendar = herramientaLlamada('agendar')!;
const r4 = await agendar.ejecutar({ nombre: 'Pilar Plasma Prueba', fecha: dia, hora: '15:00', tratamiento: 'plasma facial' }, ctx);
ok(!r4.cita && /5:00 p\. m\./.test(r4.paraElModelo), '⚠ agendar el facial a las 3 p. m. no se deja', r4.paraElModelo.slice(0, 120));
const r5 = await agendar.ejecutar({ nombre: 'Pilar Plasma Prueba', fecha: dia, hora: '17:00', tratamiento: 'plasma facial' }, ctx);
const fila = r5.cita ? await prisma.appointment.findUnique({ where: { id: r5.cita.id }, include: { service: true } }) : null;
ok(fila?.service.name === facial.name, '⚠ a las 5 p. m. sí, y con el servicio facial', `${fila?.service.name} · ${r5.paraElModelo.slice(0, 80)}`);

console.log('\n3) Si ya tiene una cita de plasma, no se le pregunta otra vez');
ctx.loQueDijoLaPersona = ['quiero mover mi cita de plasma'];
const r6 = await ver.ejecutar({ fecha: dia, tratamiento: 'plasma' }, ctx);
ok(!/CAPILAR \(para/.test(r6.paraElModelo), 'con una cita de plasma ya, se buscan horas', r6.paraElModelo.slice(0, 80));

console.log('\n4) Lo que no es plasma no se toca');
ctx.loQueDijoLaPersona = ['quiero mesoterapia'];
const r7 = await ver.ejecutar({ fecha: dia, tratamiento: 'mesoterapia' }, ctx);
ok(!/CAPILAR \(para/.test(r7.paraElModelo), 'la mesoterapia no pregunta nada');

console.log('\n5) Horarios por quién atiende (18/10)');
{
  const primera = (r: Awaited<ReturnType<typeof getAvailability>>) => r[0].slots.find((x) => x.available)?.time;
  let sabado = dia;
  while (new Date(`${sabado}T12:00:00Z`).getUTCDay() !== 6) sabado = mas(sabado, 1);
  const val = await getAvailability({ fromDate: dia, days: 1, durationMin: 30, servicio: 'Valoración capilar' });
  ok(primera(val) === '17:00', '⚠ entre semana la valoración (doctora) empieza a las 5 p. m.', primera(val));
  const valSab = await getAvailability({ fromDate: sabado, days: 1, durationMin: 30, servicio: 'Valoración capilar' });
  ok(primera(valSab) === '08:00', 'el sábado, desde que abre', primera(valSab));
  const meso = await getAvailability({ fromDate: dia, days: 1, durationMin: 30, servicio: 'Mesoterapia capilar' });
  ok(primera(meso) === '08:00', 'lo de la auxiliar, desde que abre el centro', primera(meso));
  const ctrl = await getAvailability({ fromDate: dia, days: 1, durationMin: 20, servicio: 'Control de trasplante' });
  ok(primera(ctrl) === '17:00', 'el control sin paciente cuenta como de la doctora', primera(ctrl));
  const tras = await getAvailability({ fromDate: dia, days: 1, durationMin: 60, servicio: 'Trasplante capilar' });
  ok(tras[0].open === false, '⚠ el trasplante entre semana no se ofrece');
  const trasSab = await getAvailability({ fromDate: sabado, days: 1, durationMin: 60, servicio: 'Trasplante capilar' });
  ok(trasSab[0].open === true, 'el sábado sí');
  let err = '';
  try {
    const a = parseZonedDateTime(dia, '09:00', 'America/Bogota');
    await assertSlotIsFree(a, new Date(a.getTime() + 3600_000), { servicio: 'Trasplante capilar', desdeElPanel: true });
  } catch (e) {
    err = String(e);
  }
  ok(/fines de semana/.test(err), 'ni desde el panel entre semana', err);
  (env as Record<string, unknown>).AGENDA_DOCTORA_DESDE = '';
  const sinRegla = await getAvailability({ fromDate: dia, days: 1, durationMin: 30, servicio: 'Valoración capilar' });
  ok(primera(sinRegla) === '08:00', 'con la variable vacía, la regla se apaga', primera(sinRegla));
  (env as Record<string, unknown>).AGENDA_DOCTORA_DESDE = '17:00';
}

await prisma.appointment.deleteMany({ where: { contactPhone: T1 } });
await prisma.patient.deleteMany({ where: { fullName: 'Pilar Plasma Prueba' } });
await prisma.service.deleteMany({ where: { id: { in: [prp.id, facial.id] } } });
await prisma.businessHour.deleteMany({});
console.log('\n6) «Control Postrasplante», el nombre nuevo (3/11)');
for (const nombre of ['Control Postrasplante', 'Control postransplante', 'Control post-trasplante', 'Control pos trasplante', 'Postrasplante', 'Control de trasplante', 'Revisión de trasplante']) {
  ok(esControlDeTrasplante(nombre) && !esCirugiaDeTrasplante(nombre), `«${nombre}» es el control, no la cirugía`);
}
for (const nombre of ['Trasplante capilar', 'Trasplante de barba', 'Transplante de cejas']) {
  ok(esCirugiaDeTrasplante(nombre) && !esControlDeTrasplante(nombre), `«${nombre}» sigue siendo la cirugía`);
}
ok(quienAtiende('Control Postrasplante') === 'medico', 'por el nombre solo, el control cuenta como de la doctora (lo afina el día del trasplante)');

console.log(`\n══ ${total} aserciones, ${malos} FALLOS ══`);
await prisma.$disconnect();
process.exit(malos ? 1 : 0);
