import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { unirLasRepetidas } from '../src/server/modules/patients/unir.service.ts';
import { comprobarCedulaLibre, patientBodySchema } from '../src/app/api/patients/esquema.ts';

/**
 * 24/11, el dueño: «no quiero tener que darle en unir fichas siempre; si tienen
 * el mismo número porque se duplicaron, unir todo eso sin perder ningún dato».
 * (Dorenio Mora: «dorenio mora», inactiva y sin cédula, y «Dorenio Mora
 * Córdoba», con el mismo celular.)
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}
await sembrar();
const s = String(Date.now()).slice(-6);
const TELS = ['573004481101', '573004481102', '573004481103', '573004481104', '573004481105', '573004481106', '573004481107', '573004481108', '573004481109'];
async function limpiar() {
  const ids = (await prisma.patient.findMany({ where: { phone: { in: TELS } }, select: { id: true } })).map((p) => p.id);
  await prisma.invoice.deleteMany({ where: { patientId: { in: ids } } }).catch(() => null);
  await prisma.appointment.deleteMany({ where: { OR: [{ patientId: { in: ids } }, { contactPhone: { in: TELS } }] } });
  await prisma.patient.deleteMany({ where: { id: { in: ids } } });
}
await limpiar();
let k = 0;
const ficha = (data: Record<string, unknown>) => prisma.patient.create({ data: { publicToken: `pt-ur-${s}-${++k}`, ...data } as never });
const servicio = await prisma.service.findFirst({ where: { active: true } });

/* 1) Dorenio: la de la cita vieja sin cédula, y la completa. */
const vieja = await ficha({ fullName: 'dorenio mora', phone: TELS[0], active: false, email: 'dorenio@viejo.co', medicalNotes: 'Alergia al ibuprofeno', createdAt: new Date('2026-09-16T10:00:00Z') });
const buena = await ficha({ fullName: 'Dorenio Mora Córdoba', phone: TELS[0], documentId: `77${s}11`, email: 'dorenio@nuevo.co', createdAt: new Date('2026-09-16T11:00:00Z') });
const ini = new Date(Date.now() + 5 * 86_400_000);
const cita = await prisma.appointment.create({ data: { serviceId: servicio!.id, patientId: vieja.id, contactName: 'dorenio mora', contactPhone: TELS[0], startsAt: ini, endsAt: new Date(ini.getTime() + 1800_000), status: 'PENDIENTE', manageToken: `tok-ur-${s}`, source: 'PRESENCIAL' } });
/* 2) Una mamá y su hijo con el mismo celular: son dos personas. */
await ficha({ fullName: 'Pilar Valentin Pérez', phone: TELS[1] });
await ficha({ fullName: 'Tomás Pérez', phone: TELS[1] });
/* 3) El mismo nombre con dos cédulas distintas: tampoco. */
await ficha({ fullName: 'Dorado Baluna', phone: TELS[2], documentId: `88${s}01` });
await ficha({ fullName: 'Dorado Baluna', phone: TELS[2], documentId: `88${s}02` });
/* 4) Tres veces la misma. */
await ficha({ fullName: 'jesus celenio ramos', phone: TELS[3] });
await ficha({ fullName: 'Jesús Celenio Ramos', phone: TELS[3], birthDate: new Date('1990-05-04T00:00:00Z') });
await ficha({ fullName: 'Jesús Celenio', phone: TELS[3] });

/* 5) La misma cédula, una con puntos, otro celular y el nombre escrito de otra forma. */
const C1 = `1.0${s.slice(0, 2)}.${s.slice(2, 5)}.${s.slice(5)}9`;
const bastos1 = await ficha({ fullName: 'Bastos Jenaro Ortiz', phone: TELS[4], documentId: C1 });
await ficha({ fullName: 'bastos ortiz', phone: TELS[5], documentId: C1.replace(/\./g, '') });
/* 6) La misma cédula con otro nombre de pila (la de la mamá en la ficha del hijo): no se une. */
const C2 = `2.0${s.slice(0, 2)}.${s.slice(2, 5)}.${s.slice(5)}8`;
await ficha({ fullName: 'Pilar Pérez Mora', phone: TELS[6], documentId: C2 });
await ficha({ fullName: 'Tomás Pérez Mora', phone: TELS[7], documentId: C2.replace(/\./g, '') });
/* 7) Una cédula con puntos que no choca con nadie: se deja solo con números. */
const C3 = `3.0${s.slice(0, 2)}.${s.slice(2, 5)}.${s.slice(5)}7`;
const sola = await ficha({ fullName: 'Ojeda Gómez', phone: TELS[8], documentId: C3 });

const r = await unirLasRepetidas();
console.log('   ', JSON.stringify(r.detalle));

console.log('\n1) Dorenio Mora');
const dorenio = await prisma.patient.findMany({ where: { phone: TELS[0] } });
ok(dorenio.length === 1 && dorenio[0].id === buena.id, '⚠ queda una sola ficha: la completa, con cédula', JSON.stringify(dorenio.map((p) => p.fullName)));
ok((await prisma.appointment.findUnique({ where: { id: cita.id } }))?.patientId === buena.id, '⚠ la cita de la otra pasa a la que queda');
const notas = dorenio[0]?.medicalNotes ?? '';
ok(/Alergia al ibuprofeno/.test(notas), '⚠ sin perder sus antecedentes', notas);
ok(/Unida automáticamente con la ficha «dorenio mora»/.test(notas) && /correo dorenio@viejo\.co/.test(notas), 'y lo que tenía distinto (el otro correo) queda escrito', notas);
ok(dorenio[0]?.active === true && dorenio[0]?.email === 'dorenio@nuevo.co', 'sigue activa, con su correo');

console.log('\n2) Lo que no es la misma persona no se toca');
ok((await prisma.patient.count({ where: { phone: TELS[1] } })) === 2, '⚠ la mamá y el hijo siguen siendo dos');
ok((await prisma.patient.count({ where: { phone: TELS[2] } })) === 2, '⚠ dos cédulas distintas siguen siendo dos');

console.log('\n3) Tres repetidas');
const jesus = await prisma.patient.findMany({ where: { phone: TELS[3] } });
ok(jesus.length === 1, '⚠ las tres quedan en una', JSON.stringify(jesus.map((p) => p.fullName)));
ok(jesus[0]?.birthDate?.toISOString().slice(0, 10) === '1990-05-04', 'con la fecha de nacimiento que tenía una de ellas');

console.log('\n4) La misma cédula escrita de otra forma');
const luisas = await prisma.patient.findMany({ where: { phone: { in: [TELS[4], TELS[5]] } } });
ok(luisas.length === 1 && luisas[0].id === bastos1.id, '⚠ «1.0…» y «10…» con «bastos ortiz»: quedan en una, aunque el celular sea otro', JSON.stringify(luisas.map((p) => [p.fullName, p.documentId])));
ok(luisas[0]?.documentId === C1.replace(/\./g, ''), 'y su cédula queda solo con números', luisas[0]?.documentId ?? '');
ok(/celular 5730044811/.test(luisas[0]?.medicalNotes ?? ''), 'el otro celular queda escrito en sus notas', luisas[0]?.medicalNotes ?? '');
ok((await prisma.patient.count({ where: { phone: { in: [TELS[6], TELS[7]] } } })) === 2, '⚠ la misma cédula con otro nombre de pila (Pilar / Tomás) no se une');
ok((await prisma.patient.findUnique({ where: { id: sola.id } }))?.documentId === C3.replace(/\./g, ''), 'una cédula con puntos que no choca se deja solo con números');

console.log('\n5) En el panel la cédula se guarda solo con números');
const leida = patientBodySchema.parse({ fullName: 'Prueba Cédula', phone: '3001234567', documentId: ' 1.085.555-444 ' });
ok(leida.documentId === '1085555444', '⚠ «1.085.555-444» se guarda «1085555444»', String(leida.documentId));
const conPuntos = await ficha({ fullName: 'Celecia Pérez', phone: TELS[8], documentId: `4.0${s.slice(0, 2)}.${s.slice(2, 5)}.${s.slice(5)}6` });
let choque = '';
await comprobarCedulaLibre(`40${s}6`).catch((f: Error) => (choque = f.message));
ok(/Celecia Pérez/.test(choque), '⚠ y no deja crear otra ficha con la misma cédula escrita sin puntos', choque);
await prisma.patient.delete({ where: { id: conPuntos.id } });

const otraVez = await unirLasRepetidas();
ok(otraVez.unidas === 0 || !otraVez.detalle.some((d) => /dorenio|jes[uú]s/i.test(d)), 'la pasada siguiente no tiene nada que unir de estas', JSON.stringify(otraVez.detalle));

await limpiar();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
