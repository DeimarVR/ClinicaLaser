import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';

/**
 * 13/12, Acosta Leocadia: lo agendaron con un número errado, un mes después se
 * corrigió en la ficha, y su cita siguió con el número viejo —en la agenda y
 * en Google Calendar—: los avisos le llegaban a otro teléfono.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

const e = env as Record<string, unknown>;
e.JWT_SECRET = 'prueba';
const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');
const ids = await sembrar();
const g = globalThis as { __eventosActualizados?: Array<{ id?: string; input?: { description?: string } }> };
g.__eventosActualizados = [];

const VIEJO = '573009100034';
const NUEVO = '573009100035';
const MAMA = '573005550001';
const ficha = await prisma.patient.create({ data: { fullName: 'Acosta Leocadia Rubén', phone: VIEJO, publicToken: `pt-tel-${Date.now()}` } });
const mk = (horas: number, telefono: string, extra: Record<string, unknown> = {}) => {
  const ini = new Date(Date.now() + horas * 3_600_000);
  return prisma.appointment.create({
    data: { serviceId: ids.mesoterapia.id, patientId: ficha.id, contactName: 'Acosta Leocadia Rubén', contactPhone: telefono, startsAt: ini, endsAt: new Date(ini.getTime() + 1800_000), status: 'PENDIENTE', manageToken: `tok-tel-${Math.random()}`, source: 'PRESENCIAL', ...extra },
  });
};
const proxima = await mk(72, VIEJO, { googleEventId: 'ev-acosta-tel' });
const deLaMama = await mk(96, MAMA);
const pasada = await mk(-48, VIEJO);

const { PUT: editarFicha } = await import('../src/app/api/patients/[id]/route.ts');
const r = (await editarFicha(
  new NextRequest(`http://x/api/patients/${ficha.id}`, { method: 'PUT', body: JSON.stringify({ phone: '3009100035' }), headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } }) as never,
  { params: { id: ficha.id } } as never,
)) as Response;
const tel = async (id: string) => (await prisma.appointment.findUnique({ where: { id } }))?.contactPhone;

ok(r.status === 200 && (await tel(proxima.id)) === NUEVO, '⚠ la cita que viene pasa al número corregido', `${r.status} ${await tel(proxima.id)}`);
const evento = g.__eventosActualizados.find((x) => x.id === 'ev-acosta-tel');
ok(Boolean(evento?.input?.description?.includes(`Teléfono: ${NUEVO}`)), '⚠ y su evento de Google Calendar se reescribe con el número nuevo', JSON.stringify(evento?.input));
ok((await tel(deLaMama.id)) === MAMA, 'la que tiene OTRO número (la mamá) no se toca');
ok((await tel(pasada.id)) === VIEJO, 'las que ya pasaron no se tocan');

/* Guardar la ficha sin cambiar el número no toca nada. */
g.__eventosActualizados = [];
await editarFicha(
  new NextRequest(`http://x/api/patients/${ficha.id}`, { method: 'PUT', body: JSON.stringify({ phone: '3009100035' }), headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } }) as never,
  { params: { id: ficha.id } } as never,
);
ok(g.__eventosActualizados.length === 0, 'guardar con el mismo número no reescribe el calendario');

await prisma.appointment.deleteMany({ where: { patientId: ficha.id } });
await prisma.patient.delete({ where: { id: ficha.id } });
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
