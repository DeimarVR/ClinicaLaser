import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { pdfDeLaFactura } from '../src/server/modules/invoices/pdf.ts';
import { correoDeLaFactura } from '../src/server/modules/invoices/correoDeLaFactura.ts';
import { MEMBRETE, membreteDe } from '../src/lib/facturacion.ts';
import { GET as estado, POST as enviar } from '../src/app/api/invoices/[id]/correo/route.ts';

/**
 * 5/11, la doctora: «que la factura se le pueda reenviar al correo que el
 * paciente nos da, porque algunos nos han pedido si les podemos compartir la
 * factura». Queda lista y apagada hasta que esté el correo del dominio.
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
delete e.RESEND_API_KEY;
delete e.CORREO_REMITENTE;
await sembrar();
const usuario = await prisma.user.findFirst();
const TOKEN = jwt.sign({ sub: usuario!.id, role: 'ADMIN', email: usuario!.email, fullName: usuario!.fullName }, 'prueba');
const pedir = (ruta: string, cuerpo?: unknown) =>
  new NextRequest(`http://x${ruta}`, {
    method: cuerpo ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
  });

const paciente = await prisma.patient.create({
  data: { fullName: 'Acosta Leocadia Rubén', phone: '573004445521', email: 'viejo@correo.com', publicToken: `pac-fc-${Date.now()}` },
});
const numero = 900000 + Math.floor(Math.random() * 90000);
const factura = await prisma.invoice.create({
  data: {
    number: numero,
    issueDate: new Date('2026-11-05T00:00:00Z'),
    patientId: paciente.id,
    clientName: 'Acosta Leocadia Rubén',
    clientDocument: '1087414862',
    clientPhone: '3009100035',
    subtotal: 350000,
    discount: 50000,
    total: 300000,
    deposit: 100000,
    balance: 200000,
    notes: 'Sesión 3 de 6 · mesoterapia',
    items: { create: [{ quantity: 1, description: 'Mesoterapia capilar — sesión', unitPrice: 350000, total: 350000 }] },
  },
});
const params = { params: { id: factura.id } };

console.log('\n1) El PDF');
const pdf = await pdfDeLaFactura({ ...factura, type: 'FACTURA', items: [{ quantity: 1, description: 'Mesoterapia capilar — sesión ñ á', unitPrice: 350000, total: 350000 }] });
ok(Buffer.from(pdf.slice(0, 5)).toString() === '%PDF-' && pdf.length > 1500, 'sale un PDF de verdad, con tildes y eñes', String(pdf.length));

console.log('\n1b) Cada médico con su membrete');
const doctor = { specialty: 'Estética', isDefault: false, billingName: 'Zenón Dorecia', billingDocument: '900123456-1', billingAddress: null, billingPhone: null, billingEmail: null, whatsappNumber: null };
const suyo = membreteDe(doctor);
ok(suyo.titular === 'Zenón Dorecia' && suyo.nit === 'NIT 900123456-1' && suyo.redes === '' && suyo.correo === '', 'con sus datos, sale su nombre y su NIT, sin las redes de la doctora', JSON.stringify(suyo));
ok(membreteDe({ ...doctor, billingName: null, billingDocument: null }).nit === MEMBRETE.nit && membreteDe(null).redes === MEMBRETE.redes, 'sin sus datos, los del centro');
ok(membreteDe({ ...doctor, billingDocument: null }).titular === '', 'con el nombre y sin el NIT, no se mezclan: sale todo lo del centro');
const pdfDoctor = await pdfDeLaFactura({ ...factura, type: 'FACTURA', items: [], professional: doctor });
ok(pdfDoctor.length > 1500, 'su PDF sale');
ok(correoDeLaFactura({ ...factura, type: 'FACTURA', professional: doctor }).texto.includes('Zenón Dorecia · NIT 900123456-1'), 'y el correo lleva su nombre y su NIT');

console.log('\n2) Sin el correo del centro configurado');
const g0 = (await (await estado(pedir(`/api/invoices/${factura.id}/correo`) as never, params as never)).json()) as { configurado: boolean; sugerido: string | null };
ok(g0.configurado === false && g0.sugerido === 'viejo@correo.com', 'dice que no está configurado y sugiere el correo de la ficha', JSON.stringify(g0));
let llamadas: Array<{ url: string; body: Record<string, unknown> }> = [];
globalThis.fetch = (async (u: unknown, op?: RequestInit) => {
  llamadas.push({ url: String(u), body: JSON.parse(String(op?.body ?? '{}')) });
  return new Response(JSON.stringify({ id: 'correo-1' }), { status: 200 });
}) as typeof fetch;
const r0 = await enviar(pedir(`/api/invoices/${factura.id}/correo`, { email: 'acosta@correo.com' }) as never, params as never);
const t0 = JSON.stringify(await r0.json());
ok(r0.status === 503 && /no est[aá] configurado/.test(t0) && llamadas.length === 0, '⚠ no intenta nada y lo dice', `${r0.status} ${t0.slice(0, 120)}`);

console.log('\n3) Con el correo configurado');
e.RESEND_API_KEY = 're_prueba';
e.CORREO_REMITENTE = 'Clinilaser <facturas@dominio-de-la-clinica.com>';
const r1 = await enviar(pedir(`/api/invoices/${factura.id}/correo`, { email: 'Acosta@Correo.com ' }) as never, params as never);
const envio = (await r1.json()) as { para: string; en: string };
const pedido = llamadas[0];
const adjuntos = (pedido?.body.attachments ?? []) as Array<{ filename: string; content: string }>;
ok(r1.status === 200 && envio.para === 'acosta@correo.com', '⚠ se envía al correo escrito (en minúscula)', JSON.stringify(envio));
ok(pedido?.url === 'https://api.resend.com/emails' && (pedido.body.to as string[])[0] === 'acosta@correo.com', 'por Resend, al paciente');
ok(/^Factura-CL-\d+\.pdf$/.test(adjuntos[0]?.filename ?? '') && (adjuntos[0]?.content ?? '').startsWith('JVBER'), 'con la factura en PDF adjunta', adjuntos[0]?.filename);
ok(/Su factura CL-/.test(String(pedido?.body.subject)) && /300\.000/.test(String(pedido?.body.html)), 'el asunto y el total en el cuerpo', String(pedido?.body.subject));
ok((await prisma.patient.findUnique({ where: { id: paciente.id } }))?.email === 'acosta@correo.com', 'el correo nuevo queda en la ficha');
const g1 = (await (await estado(pedir(`/api/invoices/${factura.id}/correo`) as never, params as never)).json()) as { ultimoEnvio: { para: string } | null };
ok(g1.ultimoEnvio?.para === 'acosta@correo.com', 'y la factura dice a quién se envió', JSON.stringify(g1.ultimoEnvio));

console.log('\n4) Cuando algo falla');
globalThis.fetch = (async () => new Response(JSON.stringify({ name: 'validation_error', message: 'The domain is not verified' }), { status: 403 })) as typeof fetch;
const r2 = await enviar(pedir(`/api/invoices/${factura.id}/correo`, { email: 'acosta@correo.com' }) as never, params as never);
const t2 = JSON.stringify(await r2.json());
ok(r2.status === 502 && /no es v[aá]lida o el dominio no est[aá] verificado/.test(t2), 'Resend lo rechaza: se dice por qué', t2.slice(0, 140));
const r3 = await enviar(pedir(`/api/invoices/${factura.id}/correo`, { email: 'no-es-un-correo' }) as never, params as never);
ok(r3.status >= 400 && r3.status < 500, 'un correo mal escrito no se intenta', String(r3.status));
await prisma.invoice.update({ where: { id: factura.id }, data: { status: 'ANULADA' } });
const r4 = await enviar(pedir(`/api/invoices/${factura.id}/correo`, { email: 'acosta@correo.com' }) as never, params as never);
ok(r4.status === 409, 'una factura anulada no se le manda al paciente', String(r4.status));

await prisma.setting.deleteMany({ where: { key: `factura:correo:${factura.id}` } });
await prisma.invoice.delete({ where: { id: factura.id } });
await prisma.patient.delete({ where: { id: paciente.id } });
delete e.RESEND_API_KEY;
delete e.CORREO_REMITENTE;

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
