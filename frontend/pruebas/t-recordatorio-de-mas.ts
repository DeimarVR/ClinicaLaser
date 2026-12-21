import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { runAppointmentReminders } from '../src/server/jobs.ts';
import { sobraElRecordatorio } from '../src/server/modules/appointments/recordatorioDeMas.ts';

/**
 * 18/11, Balira: a las 4:31 p. m. le llegó la confirmación de su cita de
 * mañana, contestó que venía (la cita quedó CONFIRMADA) y a las 5:31 p. m. le
 * llegó además el recordatorio pidiéndole que confirmara.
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
ponerWhatsappConfigurado(true);
await sembrar();

const envios: string[] = [];
globalThis.fetch = (async (_u: unknown, op?: RequestInit) => {
  const c = JSON.parse(String(op?.body ?? '{}')) as { to?: string };
  envios.push(String(c.to ?? ''));
  return new Response(JSON.stringify({ messages: [{ id: `wamid.dm.${envios.length}` }] }), { status: 200 });
}) as typeof fetch;

const DIA = 86_400_000;
const ZONA = env.CLINIC_TIMEZONE as string;
const servicio = await prisma.service.findFirst({ where: { active: true } });
const TELS = ['573004471101', '573004471102', '573004471103'];
async function limpiar() {
  await prisma.appointment.deleteMany({ where: { contactPhone: { in: TELS } } });
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: TELS } } });
}
async function citaDeManana(tel: string, status: 'PENDIENTE' | 'CONFIRMADA', confirmacion: Date | null) {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
  const inicio = new Date(new Date(`${hoy}T15:00:00Z`).getTime() + DIA);
  return prisma.appointment.create({
    data: { serviceId: servicio!.id, contactName: 'Paciente De Mas', contactPhone: tel, startsAt: inicio, endsAt: new Date(inicio.getTime() + 1800_000), status, manageToken: `tok-dm-${tel}-${Date.now()}`, source: 'PRESENCIAL', whatsappConfirmationSentAt: confirmacion },
  });
}
await limpiar();

console.log('\n1) Quién necesita el recordatorio');
const ahora = new Date('2026-11-18T22:00:00Z'); // 5:00 p. m. en Pasto
ok(sobraElRecordatorio({ status: 'CONFIRMADA', whatsappConfirmationSentAt: new Date('2026-11-18T21:31:00Z') }, ZONA, ahora), '⚠ confirmación de hoy y ya confirmada: sobra');
ok(!sobraElRecordatorio({ status: 'PENDIENTE', whatsappConfirmationSentAt: new Date('2026-11-18T21:31:00Z') }, ZONA, ahora), 'confirmación de hoy pero sin contestar: sí se manda');
ok(!sobraElRecordatorio({ status: 'CONFIRMADA', whatsappConfirmationSentAt: new Date('2026-11-17T14:00:00Z') }, ZONA, ahora), 'confirmación de ayer: sí se manda');
ok(!sobraElRecordatorio({ status: 'CONFIRMADA', whatsappConfirmationSentAt: null }, ZONA, ahora), 'sin confirmación enviada: sí se manda');

console.log('\n2) La tarea del recordatorio');
// «Hace una hora», pero sin salirse de HOY en Pasto: corrida entre las 12 y
// la 1 de la mañana, hace una hora era ayer y la prueba fallaba sin motivo.
const inicioDeHoy = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())}T05:00:00Z`);
const hace1h = new Date(Math.max(Date.now() - 3600_000, inicioDeHoy.getTime()));
const mery = await citaDeManana(TELS[0], 'CONFIRMADA', hace1h);
const sinContestar = await citaDeManana(TELS[1], 'PENDIENTE', hace1h);
const deAyer = await citaDeManana(TELS[2], 'CONFIRMADA', new Date(Date.now() - 2 * DIA));
await runAppointmentReminders();
ok(!envios.includes(TELS[0]), '⚠ a Balira no le sale el recordatorio', JSON.stringify(envios));
ok((await prisma.appointment.findUnique({ where: { id: mery.id } }))?.whatsappReminderSentAt === null, 'y su cita no queda como «recordatorio enviado»');
ok(envios.includes(TELS[1]) && Boolean((await prisma.appointment.findUnique({ where: { id: sinContestar.id } }))?.whatsappReminderSentAt), 'a quien no ha contestado sí');
ok(envios.includes(TELS[2]) && Boolean((await prisma.appointment.findUnique({ where: { id: deAyer.id } }))?.whatsappReminderSentAt), 'y a quien le llegó la confirmación otro día también');

await limpiar();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
