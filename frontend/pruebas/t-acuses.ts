import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { env } from './dobles/env.ts';
import { interpretar } from '../src/server/modules/whatsapp/webhook.service.ts';
import { guardarAcuses, motivoDelFallo } from '../src/server/modules/whatsapp/acuses.ts';
import { GET as leerHilo } from '../src/app/api/whatsapp/conversaciones/[telefono]/route.ts';

/**
 * Los acuses de Meta (entregado / leído / falló) ya no se tiran.
 * Caso real del 10/10: los recordatorios «salían» pero Meta no los entregaba
 * (faltaba el método de pago) y el panel no lo podía saber.
 */
let malos = 0;
function ok(cond: boolean, texto: string, extra: unknown = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, typeof extra === 'string' ? extra : JSON.stringify(extra));
  if (!cond) malos += 1;
}

env.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
const TEL = '573009100027';
const W1 = 'wamid.acuse.prueba.1';
const W2 = 'wamid.acuse.prueba.2';
await prisma.whatsappMessage.deleteMany({ where: { fromPhone: TEL } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'wa:acuse:wamid.acuse.prueba' } } });

// Su propio usuario: en una base vacía (la de GitHub) no hay ninguno.
const usuario = await prisma.user.upsert({
  where: { email: 'admin.acuses@prueba.co' },
  update: { role: 'ADMIN', active: true },
  create: { email: 'admin.acuses@prueba.co', passwordHash: 'x', fullName: 'Admin Acuses', role: 'ADMIN' },
});
const TOKEN = jwt.sign({ sub: usuario!.id, email: usuario!.email, role: usuario!.role, fullName: usuario!.fullName }, 'prueba');

for (const [wamid, ts] of [[W1, 1], [W2, 2]] as const) {
  await prisma.whatsappMessage.create({
    data: {
      wamid, fromPhone: TEL, fromUserId: null, toPhoneId: '1344313322100989', kind: 'recordatorio',
      body: null, replyText: `Recordatorio ${ts}`, sentAt: new Date(Date.now() - (3 - ts) * 60_000),
      handledAt: new Date(), needsHuman: false, raw: {},
    },
  });
}

const carga = (statuses: unknown[]) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: '1344313322100989' }, statuses } }] }],
});

console.log('\n── interpretar ──');
const ahora = Math.floor(Date.now() / 1000);
const i1 = interpretar(carga([
  { id: W1, status: 'failed', timestamp: String(ahora), recipient_id: TEL, errors: [{ code: 131042, title: 'Business eligibility payment issue', error_data: { details: 'Message failed to send because there were one or more errors related to your payment method.' } }] },
  { id: W2, status: 'sent', timestamp: String(ahora), recipient_id: TEL },
]));
ok(i1.mensajes.length === 0, 'un acuse no es un mensaje del buzón');
ok(i1.estados === 2 && i1.acuses.length === 2, 'se cuentan y se leen los dos acuses', i1.acuses.length);
ok(i1.acuses[0].errores[0]?.codigo === 131042, 'el código de error se conserva', i1.acuses[0].errores);
await guardarAcuses(i1.acuses);

// Llegan después, fuera de orden: «delivered» y «read» de W2, y un «sent» tardío de W1.
await guardarAcuses(interpretar(carga([
  { id: W2, status: 'read', timestamp: String(ahora + 5) },
  { id: W2, status: 'delivered', timestamp: String(ahora + 3) },
  { id: W1, status: 'sent', timestamp: String(ahora + 1) },
])).acuses);

console.log('\n── el panel ──');
const r = await leerHilo(new NextRequest(`https://x/api/whatsapp/conversaciones/${TEL}`, { headers: { authorization: `Bearer ${TOKEN}` } }) as never, { params: { telefono: TEL } } as never);
const hilo = await r.json();
const m1 = hilo.mensajes.find((m: any) => m.respuesta === 'Recordatorio 1');
const m2 = hilo.mensajes.find((m: any) => m.respuesta === 'Recordatorio 2');
ok(m1?.entrega?.estado === 'failed', 'el recordatorio que Meta no entregó sale como fallido (un «sent» tardío no lo tapa)', m1?.entrega);
ok(/m[eé]todo de pago/.test(m1?.entrega?.motivo ?? ''), 'con el motivo en palabras', m1?.entrega?.motivo);
ok(m2?.entrega?.estado === 'read', 'el otro, leído (un «delivered» tardío no lo baja)', m2?.entrega);
ok(motivoDelFallo([{ codigo: 999999, titulo: 'Raro', detalle: null }]).includes('999999'), 'un código desconocido se muestra con su número');

console.log('\n── el tipo de las filas viejas ──');
{
  const { tipoDeLaFila } = await import('../src/server/modules/whatsapp/avisosDeLaConversacion.ts');
  const recordatorioViejo = 'Estimado/a paciente,\n\nLe recordamos amablemente su cita... informarnos si desea reagendarla al WhatsApp 300 910 0015.';
  ok(tipoDeLaFila({ kind: 'recordatorio', raw: {}, replyText: recordatorioViejo }) === 'recordatorio', 'un recordatorio viejo que dice «reagendarla» NO es reenganche');
  ok(tipoDeLaFila({ kind: 'recordatorio', raw: {}, replyText: 'Hola Pilar, le escribimos de Clinilaser. Vimos que canceló su cita de PRP y no ha vuelto a agendarla.' }) === 'reenganche', 'el reenganche viejo sí se reconoce');
}

console.log('\n── los avisos se ven como tarjeta, con lo que le llegó ──');
{
  const { GET: listar } = await import('../src/app/api/whatsapp/conversaciones/route.ts');
  env.WHATSAPP_TEMPLATE_CONFIRMATION = 'confirmacion_cita';
  // En una base vacía no hay tratamientos: la semilla del bot los pone.
  await sembrar();
  const servicio = await prisma.service.findFirst({ where: { active: true } });
  const cita = await prisma.appointment.create({ data: { serviceId: servicio!.id, contactName: 'Noguera Gómez', contactPhone: TEL, source: 'PRESENCIAL', startsAt: new Date(Date.now() + 5 * 86400_000), endsAt: new Date(Date.now() + 5 * 86400_000 + 3600_000), status: 'PENDIENTE', manageToken: 'tok-acuse-1' } });
  await prisma.whatsappMessage.create({ data: { wamid: 'wamid.acuse.prueba.3', fromPhone: TEL, fromUserId: null, toPhoneId: '1344313322100989', kind: 'recordatorio', body: null, replyText: 'Estimada/o paciente. Le confirmamos…', sentAt: new Date(), handledAt: new Date(), needsHuman: false, appointmentId: cita.id, raw: { origen: 'confirmacion' } } });
  await guardarAcuses(interpretar(carga([{ id: 'wamid.acuse.prueba.3', status: 'read', timestamp: String(ahora + 9) }])).acuses);
  const r = await leerHilo(new NextRequest(`https://x/api/whatsapp/conversaciones/${TEL}`, { headers: { authorization: `Bearer ${TOKEN}` } }) as never, { params: { telefono: TEL } } as never);
  const h = await r.json();
  const a = h.mensajes.find((m: any) => m.aviso?.tipo === 'confirmacion');
  ok(Boolean(a), 'la confirmación se marca como aviso', h.mensajes.map((m: any) => m.aviso?.tipo));
  ok(/^Hola Noguera, su cita en Cliniláser Capilar quedó agendada/.test(a?.aviso?.texto ?? ''), 'con el texto de la plantilla que le llegó, no la carta guardada', a?.aviso?.texto?.slice(0, 50));
  const l = await listar(new NextRequest(`https://x/api/whatsapp/conversaciones?q=${TEL.slice(-7)}`, { headers: { authorization: `Bearer ${TOKEN}` } }) as never, {} as never);
  const lista = await l.json();
  const c = (lista.items ?? []).find((x: any) => x.telefono === TEL);
  ok(c?.respuestaAviso?.tipo === 'confirmacion' && c?.respuestaAviso?.entrega === 'read', 'en la lista sale resumido, con si lo leyó', c?.respuestaAviso);
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: TEL } });
  await prisma.appointment.delete({ where: { id: cita.id } });
}

await prisma.whatsappMessage.deleteMany({ where: { fromPhone: TEL } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'wa:acuse:wamid.acuse.prueba' } } });
console.log(`\n══ ${malos === 0 ? 'TODO BIEN' : `${malos} FALLOS`} ══`);
await prisma.$disconnect();
