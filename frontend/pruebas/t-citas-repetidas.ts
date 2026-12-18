import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { festivoDe } from '../src/lib/festivos.ts';
import { parseZonedDateTime, toZonedDateKey } from '../src/server/lib/datetime.ts';
import { importarCitasDelCalendario } from '../src/server/services/importarCalendario.ts';
import { createBooking } from '../src/server/modules/appointments/appointments.service.ts';
import { paraReenganchar } from '../src/server/modules/appointments/reenganche.service.ts';

/**
 * 17/11, el dueño, con Realpe Mazzillo: la misma cita dos veces el 23/11 a
 * las 6 p. m. —una del panel y otra «Nueva del calendario»—. En el centro una
 * persona la agenda en el panel y otra la escribe en el calendario.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

await sembrar();
const ZONA = env.CLINIC_TIMEZONE as string;
const DIA = 86_400_000;
const sufijo = String(Date.now()).slice(-6).replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
const meso = await prisma.service.findFirst({ where: { name: 'Mesoterapia capilar' } });
const g = globalThis as { __eventosDelCalendario?: unknown[] };
globalThis.fetch = (async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.x' }] }), { status: 200 })) as typeof fetch;

function laborable(desde: number, hora: string): Date {
  for (let s = desde; s < desde + 30; s += 1) {
    const clave = toZonedDateKey(new Date(Date.now() + s * DIA), ZONA);
    const d = new Date(`${clave}T12:00:00Z`).getUTCDay();
    if (d >= 1 && d <= 5 && !festivoDe(clave)) return parseZonedDateTime(clave, hora, ZONA);
  }
  throw new Error('sin día');
}
async function limpiar() {
  const citas = await prisma.appointment.findMany({ where: { contactName: { contains: sufijo, mode: 'insensitive' } }, select: { id: true, googleEventId: true } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'calendario:duplicado:ev-' } } });
  await prisma.appointment.deleteMany({ where: { id: { in: citas.map((c) => c.id) } } });
  await prisma.patient.deleteMany({ where: { fullName: { contains: sufijo, mode: 'insensitive' } } });
}
await limpiar();

console.log('\n1) Agendada en el panel y después escrita en el calendario');
const hora = laborable(4, '10:00');
const delPanel = await createBooking({ serviceId: meso!.id, contactName: `Realpe Mazzillo${sufijo}`, contactPhone: '3009100022', startsAt: hora, desdeElPanel: true });
const evento = { id: `ev-realpe-${sufijo}`, titulo: `Cita: realpe mazzillo${sufijo} - meso - 3009100022`, descripcion: null, inicio: hora, fin: new Date(hora.getTime() + 30 * 60_000), htmlLink: null };
g.__eventosDelCalendario = [evento];
const r1 = await importarCitasDelCalendario();
const deLiliana = await prisma.appointment.count({ where: { contactName: { contains: sufijo, mode: 'insensitive' }, status: { not: 'CANCELADA' } } });
ok(deLiliana === 1 && r1.creadas.length === 0, '⚠ no se crea la segunda cita', `citas=${deLiliana} creadas=${r1.creadas.length}`);
ok(r1.duplicadas?.[0]?.citaId === delPanel.appointment.id, 'y se dice que era la del panel', JSON.stringify(r1.duplicadas));
await prisma.appointment.update({ where: { id: delPanel.appointment.id }, data: { status: 'CANCELADA', cancelledAt: new Date() } });
const r2 = await importarCitasDelCalendario();
ok(r2.creadas.length === 0, '⚠ si después cancelan la del panel, el evento repetido no la resucita', String(r2.creadas.length));

console.log('\n2) Traída del calendario y después agendada en el panel');
const hora2 = laborable(5, '09:00');
g.__eventosDelCalendario = [{ ...evento, id: `ev-celecia-${sufijo}`, titulo: `Cita: Celecia Repetido${sufijo} - meso - 3009100021`, inicio: hora2, fin: new Date(hora2.getTime() + 30 * 60_000) }];
const r3 = await importarCitasDelCalendario();
ok(r3.creadas.length === 1, 'la del calendario entra');
let motivo = '';
await createBooking({ serviceId: meso!.id, contactName: `celecia repetido${sufijo}`, contactPhone: '3009100021', startsAt: hora2, desdeElPanel: true }).catch((f: Error) => (motivo = f.message));
ok(/ya tiene una cita a esa hora/.test(motivo), '⚠ el panel no deja crearla otra vez y dice cuál es', motivo);
motivo = '';
await createBooking({ serviceId: meso!.id, contactName: `celecia repetido${sufijo}`, contactPhone: '3009100021', startsAt: new Date(hora2.getTime() + 15 * 60_000) }).catch((f: Error) => (motivo = f.message));
ok(/ya tiene una cita/i.test(motivo), 'quince minutos después tampoco (por el bot o la web)', motivo);

console.log('\n3) La familia en el mismo celular sí');
let familia = '';
await createBooking({ serviceId: meso!.id, contactName: `Pilar Repetido${sufijo}`, contactPhone: '3009100021', startsAt: hora2, desdeElPanel: true }).catch((f: Error) => (familia = f.message));
ok(!/ya tiene una cita/.test(familia), 'otra persona con el mismo celular a la misma hora se agenda', familia);

console.log('\n4) La copia cancelada no recibe «vimos que canceló su cita»');
const hace = new Date(Date.now() - 10 * DIA);
const real = await prisma.appointment.create({ data: { serviceId: meso!.id, contactName: `Copia Real${sufijo}`, contactPhone: '573009100020', startsAt: hace, endsAt: new Date(hace.getTime() + 1800_000), status: 'CONFIRMADA', manageToken: `tok-real-${sufijo}`, source: 'PRESENCIAL' } });
await prisma.appointment.create({ data: { serviceId: meso!.id, contactName: `Copia Real${sufijo}`, contactPhone: '573009100020', startsAt: hace, endsAt: new Date(hace.getTime() + 1800_000), status: 'CANCELADA', cancelledAt: new Date(Date.now() - 9 * DIA), manageToken: `tok-copia-${sufijo}`, source: 'PRESENCIAL' } });
await prisma.appointment.update({ where: { id: real.id }, data: { status: 'COMPLETADA' } }).catch(() => null);
const lista = await paraReenganchar();
ok(!lista.some((x) => x.telefono === '573009100020'), '⚠ no le llega el mensaje de reagendar', JSON.stringify(lista.map((x) => x.nombre)));

await limpiar();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
