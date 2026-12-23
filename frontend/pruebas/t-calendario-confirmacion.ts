import { festivoDe } from '../src/lib/festivos.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { importarCitasDelCalendario } from '../src/server/services/importarCalendario.ts';
import { confirmarCitasDelCalendario } from '../src/server/modules/agenda/confirmarDelCalendario.ts';

/**
 * 11/11, el dueño, con la cita de Elvira Ramos: se anotó en Google Calendar el
 * 16/10 para el 20/11, entró al sistema sin teléfono —con una ficha nueva,
 * aunque «Elvira Ramos» ya existía con su número— y en un mes no le llegó
 * ningún mensaje. «Que cuando las citas vengan desde el calendario se les
 * envíe una confirmación, como si se hubieran hecho desde el sistema».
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
e.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
e.WHATSAPP_TEMPLATE_CONFIRMATION = 'cita_confirmada';
ponerWhatsappConfigurado(true);
await sembrar();

let falla = false;
const envios: Array<{ to: string; plantilla: string | null }> = [];
globalThis.fetch = (async (_u: unknown, op?: RequestInit) => {
  const c = JSON.parse(String(op?.body ?? '{}')) as { to?: string; template?: { name?: string } };
  if (falla) return new Response(JSON.stringify({ error: { message: 'Invalid parameter', code: 100 } }), { status: 400 });
  envios.push({ to: String(c.to ?? ''), plantilla: c.template?.name ?? null });
  return new Response(JSON.stringify({ messages: [{ id: `wamid.conf.${envios.length}.${Date.now()}` }] }), { status: 200 });
}) as typeof fetch;

// Letras y no cifras: el lector del título toma las cifras como teléfono.
const sufijo = String(Date.now()).slice(-6).replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
const NOMBRE = `Elvira Prueba${sufijo}`;
const TEL_FICHA = '573009100002';
const g = globalThis as { __eventosDelCalendario?: unknown[] };
const en = (dias: number, h = 21) => {
  const d = new Date(Date.now() + dias * 86_400_000);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, 0));
};
/* Un día hábil desde `dias` en adelante: ni domingo ni festivo (el 1 de enero caía a 9 días del 23/12). */
const enHabil = (dias: number) => {
  let d = dias;
  while (new Date(Date.now() + d * 86_400_000).getUTCDay() === 0 || festivoDe(en(d).toISOString().slice(0, 10))) d += 1;
  return en(d);
};
const evento = (id: string, titulo: string, inicio: Date) => ({ id: `${id}-${sufijo}`, titulo, descripcion: null, inicio, fin: new Date(inicio.getTime() + 3600_000), htmlLink: null });

async function limpiar() {
  const citas = await prisma.appointment.findMany({ where: { googleEventId: { endsWith: `-${sufijo}` } }, select: { id: true } });
  await prisma.setting.deleteMany({ where: { key: { in: citas.map((c) => `calendario:confirmacion-fallos:${c.id}`) } } });
  await prisma.whatsappMessage.deleteMany({ where: { appointmentId: { in: citas.map((c) => c.id) } } });
  await prisma.appointment.deleteMany({ where: { id: { in: citas.map((c) => c.id) } } });
  await prisma.patient.deleteMany({ where: { fullName: { contains: sufijo } } });
}
await limpiar();

console.log('\n1) Elvira: el evento sin teléfono se une a SU ficha, no crea otra');
const ficha = await prisma.patient.create({ data: { fullName: NOMBRE, phone: TEL_FICHA, publicToken: `pt-a-${sufijo}` } });
g.__eventosDelCalendario = [evento('ev-elvira', `Cita : ${NOMBRE.toLowerCase()} - mesoterapia`, enHabil(9))];
const r1 = await importarCitasDelCalendario();
const deAndrea = await prisma.appointment.findFirst({ where: { googleEventId: `ev-elvira-${sufijo}` } });
ok(deAndrea?.patientId === ficha.id, '⚠ la cita queda en la ficha que ya existía', String(deAndrea?.patientId));
ok(deAndrea?.contactPhone === TEL_FICHA, '⚠ y con el teléfono de la ficha', String(deAndrea?.contactPhone));
ok((await prisma.patient.count({ where: { fullName: { contains: sufijo } } })) === 1, 'sin ficha repetida');
ok(r1.creadas[0]?.avisos.some((a) => /teléfono: se tomó el de su ficha/.test(a)) ?? false, 'y la agenda dice de dónde salió el teléfono', JSON.stringify(r1.creadas[0]?.avisos));

console.log('\n2) Dos fichas con el mismo nombre: no se adivina');
await prisma.patient.create({ data: { fullName: `Acosta Homonimo${sufijo}`, phone: '573001110001', publicToken: `pt-l1-${sufijo}` } });
await prisma.patient.create({ data: { fullName: `acosta homónimo${sufijo}`, phone: '573001110002', publicToken: `pt-l2-${sufijo}` } });
g.__eventosDelCalendario = [evento('ev-acosta', `Cita: Acosta Homonimo${sufijo} - meso`, enHabil(9))];
const r2 = await importarCitasDelCalendario();
const deLuis = await prisma.appointment.findFirst({ where: { googleEventId: `ev-acosta-${sufijo}` } });
ok(deLuis !== null && deLuis.patientId === null && deLuis.contactPhone === '', 'la cita entra sin ficha y sin teléfono', String(deLuis?.patientId));
ok((await prisma.patient.count({ where: { fullName: { startsWith: 'acosta', mode: 'insensitive' }, AND: { fullName: { endsWith: sufijo } } } })) === 2, 'y no se crea una tercera ficha');
ok(r2.creadas[0]?.avisos.some((a) => /Hay 2 pacientes que se llaman/.test(a)) ?? false, 'y avisa que escojan cuál', JSON.stringify(r2.creadas[0]?.avisos));

console.log('\n3) Un nombre que no está: ficha nueva, como antes');
g.__eventosDelCalendario = [evento('ev-nueva', `Cita: Persona Nueva${sufijo} 3005556677 meso`, enHabil(10))];
await importarCitasDelCalendario();
ok((await prisma.patient.count({ where: { fullName: `Persona Nueva${sufijo}` } })) === 1, 'se crea su ficha');

console.log('\n4) La confirmación de las que vinieron del calendario');
// Una ya pasada y una con recordatorio: a esas no.
g.__eventosDelCalendario = [
  evento('ev-pasada', `Cita: Pasada Persona${sufijo} 3005556678 meso`, en(-2)),
  evento('ev-recordada', `Cita: Recordada Persona${sufijo} 3005556679 meso`, en(1)),
];
await importarCitasDelCalendario();
await prisma.appointment.updateMany({ where: { googleEventId: `ev-recordada-${sufijo}` }, data: { whatsappReminderSentAt: new Date() } });
envios.length = 0;
const c1 = await confirmarCitasDelCalendario();
const destinos = envios.map((x) => x.to);
ok(destinos.includes(TEL_FICHA) && destinos.includes('573005556677'), '⚠ le llega a Elvira y a la persona nueva', `${c1} · ${destinos.join(',')}`);
ok(envios.every((x) => x.plantilla === 'cita_confirmada'), 'con la plantilla de confirmación de siempre');
ok(!destinos.some((d) => d.endsWith('5556678') || d.endsWith('5556679')), 'no a la que ya pasó ni a la que ya tiene recordatorio');
const andreaDespues = await prisma.appointment.findUnique({ where: { id: deAndrea!.id } });
ok(Boolean(andreaDespues?.whatsappConfirmationSentAt), 'la cita queda marcada como confirmada por WhatsApp');
ok(andreaDespues?.whatsappReminderSentAt === null, 'y el recordatorio sigue pendiente para la víspera, como siempre');
ok((await prisma.whatsappMessage.count({ where: { appointmentId: deAndrea!.id } })) === 1, 'y queda escrita en la conversación del panel');
envios.length = 0;
await Promise.all([confirmarCitasDelCalendario(), confirmarCitasDelCalendario()]);
ok(envios.length === 0, 'la pasada siguiente (o dos a la vez) no la repite', String(envios.length));

console.log('\n5) Si Meta no la acepta, se reintenta, hasta tres veces');
/* Doce días… o los que hagan falta para no caer en domingo ni festivo (el 13/12 caía en Navidad). */
let diasFalla = 12;
while (new Date(Date.now() + diasFalla * 86_400_000).getUTCDay() === 0 || festivoDe(new Date(Date.now() + diasFalla * 86_400_000).toISOString().slice(0, 10))) diasFalla += 1;
g.__eventosDelCalendario = [evento('ev-falla', `Cita: Falla Persona${sufijo} 3005556680 meso`, en(diasFalla))];
await importarCitasDelCalendario();
falla = true;
for (let i = 0; i < 4; i += 1) await confirmarCitasDelCalendario();
const fallida = await prisma.appointment.findFirst({ where: { googleEventId: `ev-falla-${sufijo}` } });
ok(fallida?.whatsappConfirmationSentAt === null, 'sin marcarla como enviada');
const veces = await prisma.setting.findUnique({ where: { key: `calendario:confirmacion-fallos:${fallida!.id}` } });
ok(veces?.value === '3', 'y deja de intentarlo a la tercera', String(veces?.value));
falla = false;

console.log('\n6) La alerta del tablero y el teléfono puesto en la ficha');
e.JWT_SECRET = 'prueba';
const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');
const { GET: resumen } = await import('../src/app/api/appointments/summary/route.ts');
const leer = async () =>
  (await (
    (await resumen(new NextRequest('http://x/api/appointments/summary', { headers: { authorization: `Bearer ${TOKEN}` } }) as never, {} as never)) as Response
  ).json()) as { sinTelefono: Array<{ id: string; patientId: string | null }> };
const delLuisCita = await prisma.appointment.findFirst({ where: { googleEventId: `ev-acosta-${sufijo}` } });
const sinTel = (await leer()).sinTelefono;
ok(sinTel.some((c) => c.id === delLuisCita!.id), '⚠ el tablero lista la cita que no tiene teléfono', String(sinTel.length));
ok(!sinTel.some((c) => c.id === deAndrea!.id), 'y no la que ya lo tiene');
// Una ficha sin teléfono con su cita sin teléfono: al ponerle el número en la ficha, la cita lo toma.
const sinNumero = await prisma.patient.create({ data: { fullName: `Sin Numero${sufijo}`, phone: '', publicToken: `pt-s-${sufijo}` } });
await prisma.appointment.updateMany({ where: { id: delLuisCita!.id }, data: { patientId: sinNumero.id } });
const { PUT: editarFicha } = await import('../src/app/api/patients/[id]/route.ts');
const rp = (await editarFicha(
  new NextRequest(`http://x/api/patients/${sinNumero.id}`, { method: 'PUT', body: JSON.stringify({ phone: '3001239876' }), headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } }) as never,
  { params: { id: sinNumero.id } } as never,
)) as Response;
const conNumero = await prisma.appointment.findUnique({ where: { id: delLuisCita!.id } });
ok(rp.status === 200 && conNumero?.contactPhone === '573001239876', '⚠ poner el teléfono en la ficha lo pasa a sus citas sin teléfono', `${rp.status} ${conNumero?.contactPhone}`);
ok(!(await leer()).sinTelefono.some((c) => c.id === delLuisCita!.id), 'y sale de la alerta');

console.log('\n7) Zarama (12/11): un evento a las 2:00 a. m. es una hora mal escrita');
// 7:00 UTC = 2:00 a. m. en Bogotá.
g.__eventosDelCalendario = [evento('ev-madrugada', `Cita: Zarama Madrugada${sufijo} 3005556681 meso`, en(8, 7))];
const r7 = await importarCitasDelCalendario();
const madrugada = await prisma.appointment.findFirst({ where: { googleEventId: `ev-madrugada-${sufijo}` } });
ok(madrugada !== null, 'la cita se registra igual (ya se acordó con el paciente)');
ok(r7.creadas[0]?.avisos.some((a) => /fuera del horario de atención/.test(a)) ?? false, '⚠ con un aviso para que revisen la hora', JSON.stringify(r7.creadas[0]?.avisos));
ok(/fuera del horario de atención/.test(madrugada?.message ?? ''), 'y el aviso queda en la nota de la cita');
envios.length = 0;
await confirmarCitasDelCalendario();
ok(!envios.some((x) => x.to === '573005556681'), '⚠ y no se le manda «su cita es a las 2:00 a. m.»', envios.map((x) => x.to).join(','));
await prisma.appointment.update({ where: { id: madrugada!.id }, data: { startsAt: en(8, 19), endsAt: en(8, 20) } });
envios.length = 0;
await confirmarCitasDelCalendario();
ok(envios.some((x) => x.to === '573005556681'), 'corregida la hora, la confirmación sale sola');

await limpiar();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
