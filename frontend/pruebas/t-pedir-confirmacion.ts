import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { festivoDe } from '../src/lib/festivos.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { POST as pedir } from '../src/app/api/appointments/[id]/recordatorio/route.ts';

/**
 * El botón de la agenda: el BOT le pide al paciente que confirme su cita
 * (plantilla del recordatorio), en vez de abrir el WhatsApp de quien está en
 * el computador.
 */
let malos = 0;
function ok(cond: boolean, texto: string, extra: unknown = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, typeof extra === 'string' ? extra : JSON.stringify(extra));
  if (!cond) malos += 1;
}

env.WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.WHATSAPP_TEMPLATE_REMINDER = 'recordatorio_cita';
env.WHATSAPP_TEMPLATE_CONFIRMATION = 'confirmacion_cita';
const enviados: Array<{ url: string; cuerpo: any }> = [];
let n = 0;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  enviados.push({ url: String(url), cuerpo: JSON.parse(String(init?.body ?? '{}')) });
  n += 1;
  return new Response(JSON.stringify({ messages: [{ id: `wamid.pedir.${n}` }] }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;
ponerWhatsappConfigurado(true);

const usuario = await prisma.user.findFirst({ where: { role: 'ADMIN' } });
const TOKEN = jwt.sign({ sub: usuario!.id, email: usuario!.email, role: usuario!.role, fullName: usuario!.fullName }, 'prueba');
const llamar = async (id: string) => {
  const r = await pedir(new NextRequest(`https://x/api/appointments/${id}/recordatorio`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{}' }) as never, { params: { id } } as never);
  return { status: r.status, cuerpo: await r.json() };
};

const servicio = await prisma.service.findFirst({ where: { active: true } });
const TEL = '573009100028';
await prisma.whatsappMessage.deleteMany({ where: { fromPhone: TEL } });
await prisma.appointment.deleteMany({ where: { contactPhone: TEL } });
/* Dos días o los que hagan falta para no caer en domingo ni festivo (el 23/12 caía en Navidad). */
let horasFutura = 48;
const diaEnBogota = (h: number) => new Date(Date.now() + h * 3600_000 - 5 * 3600_000).toISOString().slice(0, 10);
while (festivoDe(diaEnBogota(horasFutura)) || new Date(`${diaEnBogota(horasFutura)}T12:00:00Z`).getUTCDay() === 0) horasFutura += 24;
const base = { serviceId: servicio!.id, contactName: 'Prueba Confirmar', contactPhone: TEL, source: 'PRESENCIAL' as const, endsAt: new Date(Date.now() + (horasFutura + 1) * 3600_000) };
const futura = await prisma.appointment.create({ data: { ...base, startsAt: new Date(Date.now() + horasFutura * 3600_000), status: 'PENDIENTE', manageToken: 'tok-pedir-1' } });
const pasada = await prisma.appointment.create({ data: { ...base, startsAt: new Date(Date.now() - 3600_000), endsAt: new Date(), status: 'PENDIENTE', manageToken: 'tok-pedir-2' } });
const cancelada = await prisma.appointment.create({ data: { ...base, startsAt: new Date(Date.now() + 72 * 3600_000), status: 'CANCELADA', manageToken: 'tok-pedir-3' } });

const r1 = await llamar(futura.id);
ok(r1.status === 200, 'cita vigente → se envía', r1);
ok(enviados.length === 1 && enviados[0].cuerpo.type === 'template' && enviados[0].cuerpo.template?.name === 'confirmacion_cita', 'cita en dos días: va la confirmación (el recordatorio dice «de mañana»)', enviados[0]?.cuerpo?.template?.name);
ok(enviados[0]?.cuerpo?.to === TEL, 'al teléfono de la cita', enviados[0]?.cuerpo?.to);
const fila = await prisma.whatsappMessage.findFirst({ where: { fromPhone: TEL } });
ok(fila?.wamid === 'wamid.pedir.1' && fila.kind === 'recordatorio' && fila.appointmentId === futura.id, 'queda en la conversación, ligado a la cita (así el bot entiende el «sí»)', fila && { wamid: fila.wamid, kind: fila.kind });
const marcada = await prisma.appointment.findUnique({ where: { id: futura.id } });
ok(Boolean(marcada?.whatsappReminderSentAt), 'la cita queda con el recordatorio marcado');

const r2 = await llamar(futura.id);
ok(r2.status === 409 && enviados.length === 1, 'un doble clic no manda dos', r2.status);
const r3 = await llamar(pasada.id);
ok(r3.status === 422 && enviados.length === 1, 'una cita que ya pasó no se envía', r3.status);
const r4 = await llamar(cancelada.id);
ok(r4.status === 422 && enviados.length === 1, 'una cita cancelada no se envía', r4.status);

const plantillaAntes = env.WHATSAPP_TEMPLATE_CONFIRMATION;
(env as Record<string, unknown>).WHATSAPP_TEMPLATE_CONFIRMATION = undefined;
await prisma.appointment.update({ where: { id: futura.id }, data: { whatsappReminderSentAt: null } });
const r5 = await llamar(futura.id);
ok(r5.status === 503 && /plantilla/i.test(r5.cuerpo.message), 'sin plantilla lo dice, en vez de mandar texto libre que no llegaría', r5.cuerpo.message);
env.WHATSAPP_TEMPLATE_CONFIRMATION = plantillaAntes;

// Una cita de MAÑANA va con el recordatorio.
const { ventanaDeManana } = await import('../src/server/lib/datetime.ts');
const { desde } = ventanaDeManana('America/Bogota');
const manana = await prisma.appointment.create({ data: { ...base, startsAt: new Date(desde.getTime() + 15 * 3600_000), endsAt: new Date(desde.getTime() + 16 * 3600_000), status: 'PENDIENTE', manageToken: 'tok-pedir-4' } });
const r6 = await llamar(manana.id);
ok(r6.status === 200 && enviados.at(-1)?.cuerpo?.template?.name === 'recordatorio_cita_usted', 'cita de mañana: va el recordatorio', enviados.at(-1)?.cuerpo?.template?.name);

// Con la plantilla de «confirmar asistencia», esa para cualquier día.
(env as Record<string, unknown>).WHATSAPP_TEMPLATE_CONFIRMAR_ASISTENCIA = 'confirmar_asistencia';
await prisma.appointment.update({ where: { id: futura.id }, data: { whatsappReminderSentAt: null } });
const r7 = await llamar(futura.id);
ok(r7.status === 200 && enviados.at(-1)?.cuerpo?.template?.name === 'confirmar_asistencia', 'con «confirmar asistencia» aprobada, va esa', enviados.at(-1)?.cuerpo?.template?.name);
const filaR7 = await prisma.whatsappMessage.findFirst({ where: { fromPhone: TEL }, orderBy: { sentAt: 'desc' } });
ok((filaR7?.raw as any)?.origen === 'confirmar-asistencia' && /confirma su asistencia/.test(filaR7?.replyText ?? ''), 'y queda guardado con lo que de verdad le llegó', filaR7?.replyText?.slice(0, 60));
(env as Record<string, unknown>).WHATSAPP_TEMPLATE_CONFIRMAR_ASISTENCIA = undefined;

await prisma.whatsappMessage.deleteMany({ where: { fromPhone: TEL } });
await prisma.appointment.deleteMany({ where: { contactPhone: TEL } });
console.log(`\n══ ${malos === 0 ? 'TODO BIEN' : `${malos} FALLOS`} ══`);
await prisma.$disconnect();
