import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { runAppointmentReminders } from '../src/server/jobs.ts';

/**
 * 6/11, el dueño: en «Recordatorios» salían 10 citas de mañana sin avisar, el
 * botón abría su WhatsApp (wa.me) y, al tocarlo, la cita quedaba como avisada
 * aunque no se mandara nada. El automático corre una vez, entre las 9 y las 10:
 * ahora también en la pasada de cada hora, sin mandar dos veces, y el botón lo
 * manda el bot.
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
e.WHATSAPP_TEMPLATE_REMINDER = 'recordatorio_cita';
e.WHATSAPP_TEMPLATE_CONFIRMAR_ASISTENCIA = '';
e.JWT_SECRET = 'prueba';
ponerWhatsappConfigurado(true);
await sembrar();

let falla = false;
const envios: string[] = [];
globalThis.fetch = (async (_u: unknown, op?: RequestInit) => {
  const c = JSON.parse(String(op?.body ?? '{}')) as { to?: string };
  await new Promise((r) => setTimeout(r, 30));
  if (falla) return new Response(JSON.stringify({ error: { message: 'Invalid parameter', code: 100 } }), { status: 400 });
  envios.push(String(c.to ?? ''));
  return new Response(JSON.stringify({ messages: [{ id: `wamid.rec.${envios.length}` }] }), { status: 200 });
}) as typeof fetch;

const DIA = 86_400_000;
const servicio = await prisma.service.findFirst({ where: { active: true } });
const TELS = ['573004461101', '573004461102', '573004461103'];
async function limpiar() {
  await prisma.appointment.deleteMany({ where: { contactPhone: { in: TELS } } });
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: TELS } } });
}
/** Mañana a las 10 a. m. de Bogotá, que siempre cae en la ventana de «mañana». */
async function citaDeManana(tel: string) {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
  const inicio = new Date(new Date(`${hoy}T15:00:00Z`).getTime() + DIA);
  return prisma.appointment.create({
    data: { serviceId: servicio!.id, contactName: 'Paciente Hora', contactPhone: tel, startsAt: inicio, endsAt: new Date(inicio.getTime() + 1800_000), status: 'PENDIENTE', manageToken: `tok-hora-${tel}-${Date.now()}`, source: 'PRESENCIAL' },
  });
}
const marca = async (id: string) => (await prisma.appointment.findUnique({ where: { id } }))?.whatsappReminderSentAt ?? null;
await limpiar();

console.log('\n1) Dos pasadas a la vez no mandan dos veces');
const a = await citaDeManana(TELS[0]);
// Otras citas de mañana de la base de prueba también entran: se cuentan solo las de estos teléfonos.
await Promise.all([runAppointmentReminders(), runAppointmentReminders()]);
ok(envios.filter((t) => t === TELS[0]).length === 1, '⚠ un solo recordatorio aunque la tarea diaria y la de la hora se crucen', JSON.stringify(envios));
ok((await marca(a.id)) !== null, 'y la cita queda avisada');
ok((await prisma.whatsappMessage.count({ where: { appointmentId: a.id, kind: 'recordatorio' } })) === 1, 'y escrita una vez en la conversación');
await runAppointmentReminders();
ok(envios.filter((t) => t === TELS[0]).length === 1, 'la pasada siguiente no se lo repite');

console.log('\n2) Si Meta no lo acepta, la pasada siguiente lo reintenta');
const b = await citaDeManana(TELS[1]);
falla = true;
await runAppointmentReminders();
ok((await marca(b.id)) === null, '⚠ no queda marcada como avisada');
falla = false;
await runAppointmentReminders();
ok(envios.includes(TELS[1]) && (await marca(b.id)) !== null, 'y en la siguiente sale');

console.log('\n3) El botón del panel: lo manda el bot');
const { POST } = await import('../src/app/api/appointments/[id]/recordatorio/route.ts');
const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');
const pedir = (id: string) =>
  POST(
    new NextRequest(`http://x/api/appointments/${id}/recordatorio`, { method: 'POST', body: '{}', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } }) as never,
    { params: { id } } as never,
  ) as Promise<Response>;
const c = await citaDeManana(TELS[2]);
falla = true;
const r1 = await pedir(c.id);
ok(r1.status === 502 && (await marca(c.id)) === null, '⚠ si no sale, la cita NO queda como avisada (y el automático la sigue tomando)', String(r1.status));
falla = false;
const r2 = await pedir(c.id);
ok(r2.status === 200 && envios.includes(TELS[2]) && (await marca(c.id)) !== null, 'si sale, queda avisada y se le mandó desde el número del centro', String(r2.status));
const r3 = await pedir(c.id);
ok(r3.status === 409, 'un segundo clic enseguida no le manda otro', String(r3.status));

console.log('\n4) La pasada de cada hora los incluye');
const { GET } = await import('../src/app/api/cron/calendario/[turno]/route.ts');
process.env.CRON_SECRET = 'cron-prueba';
const rc = await GET(new NextRequest('http://x/api/cron/calendario/5', { headers: { authorization: 'Bearer cron-prueba' } }) as never);
const jc = (await rc.json()) as { recordatorios?: string };
ok(rc.status === 200 && typeof jc.recordatorios === 'string', 'responde con lo que hizo con los recordatorios', jc.recordatorios);

await limpiar();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
