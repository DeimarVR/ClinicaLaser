import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { olvidarMedicos, olvidarUsuarioMedico } from '../src/server/modules/medicos/medicos.service.ts';
import { leerWhatsappDelCentro } from '../src/server/modules/whatsapp/lineas.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import { atenderEntrantes } from '../src/server/modules/bot/whatsapp.ts';
import { BIENVENIDA, soloSaludo } from '../src/server/modules/bot/bienvenida.ts';
import { sendText } from '../src/server/services/whatsapp.ts';
import { clinicInfo } from '../src/server/consultas.ts';
import { GET as miCuenta } from '../src/app/api/auth/me/route.ts';
import { POST as coexistencia } from '../src/app/api/medicos/[id]/whatsapp/coexistencia/route.ts';
import { DELETE as quitarNumero, POST as conectarNumero } from '../src/app/api/medicos/[id]/whatsapp/route.ts';
import { GET as numerosDeMeta } from '../src/app/api/medicos/whatsapp/numeros/route.ts';
import { GET as listaDeMedicos } from '../src/app/api/medicos/route.ts';
import { GET as resumen } from '../src/app/api/appointments/summary/route.ts';
import { GET as recordatorios } from '../src/app/api/appointments/recordatorios/route.ts';
import { GET as citas } from '../src/app/api/appointments/route.ts';
import { GET as firmados } from '../src/app/api/consentimientos/firmas/route.ts';
import { GET as unaConversacion, POST as escribirle } from '../src/app/api/whatsapp/conversaciones/[telefono]/route.ts';
import { GET as usuarios, POST as crearUsuario } from '../src/app/api/usuarios/route.ts';
import { PUT as cambiarUsuario } from '../src/app/api/usuarios/[id]/route.ts';

/**
 * EL NÚMERO DE CADA MÉDICO, EL SALUDO Y EL USUARIO DE LA DOCTORA (26/12).
 *
 *  - la doctora conecta su número igual que el doctor, y desde ahí todo lo suyo
 *    sale por él, sin tocar Vercel;
 *  - quien le escribió al número de antes recibe la respuesta por ese número;
 *  - el saludo sale una sola vez, solo en la línea de la doctora;
 *  - el usuario de la doctora no ve lo del doctor, ni con el enlace directo.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

env.JWT_SECRET = 'prueba';
env.JWT_EXPIRES_IN = '7d';
env.WHATSAPP_PHONE_NUMBER_ID = '31400000000';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.WHATSAPP_BUSINESS_ACCOUNT_ID = '99900000000';
env.WHATSAPP_API_VERSION = 'v26.0';
env.CLINIC_WHATSAPP = '573145105949';
env.INSTAGRAM_USERNAME = 'clinilaser';
env.BOT_ESPERA_ANTES_DE_CONTESTAR_MS = 0 as unknown as string;
env.GROQ_API_KEY = 'clave-de-prueba';
env.AI_AGENT_ENABLED = true as unknown as string;
env.GROQ_MODEL = 'openai/gpt-oss-120b';
ponerWhatsappConfigurado(true);

const DE_ANTES = '31400000000';
const NUEVO = '31800000000';
const DEL_DOCTOR = '32400000000';

const mensajes: Array<{ phoneId: string; texto: string }> = [];
const registros: string[] = [];
const aGroq: string[] = [];
let n = 0;
const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
  if (url.includes('graph.facebook.com')) {
    if (url.includes('/phone_numbers')) {
      return json({
        data: [
          { id: DE_ANTES, display_phone_number: '+57 314 5105949', status: 'CONNECTED' },
          { id: NUEVO, display_phone_number: '+57 318 9079443', status: 'PENDING', code_verification_status: 'VERIFIED' },
          { id: DEL_DOCTOR, display_phone_number: '+57 324 8558688', status: 'PENDING', code_verification_status: 'VERIFIED' },
        ],
      });
    }
    if (url.endsWith('/register')) registros.push(url);
    const deMensajes = /\/(\d+)\/messages$/.exec(url);
    if (deMensajes) {
      const cuerpo = JSON.parse(String(opciones?.body)) as { text?: { body: string } };
      mensajes.push({ phoneId: deMensajes[1], texto: cuerpo.text?.body ?? '' });
      n += 1;
      return json({ messages: [{ id: `wamid.NUM${n}` }] });
    }
    return json({ success: true });
  }
  if (url.includes('api.groq.com') || url.includes('generativelanguage')) {
    aGroq.push(String(opciones?.body ?? ''));
    return json({ choices: [{ message: { role: 'assistant', content: 'Atendemos de lunes a sábado.' }, finish_reason: 'stop' }] });
  }
  return fetchDeVerdad(entrada as never, opciones);
}) as typeof fetch;

function pedido(url: string, quien: string, opciones: { metodo?: string; cuerpo?: unknown } = {}) {
  const token = jwt.sign({ sub: quien, role: 'ADMIN', email: 'a@b.co', fullName: quien }, 'prueba');
  return new NextRequest(new URL(url, 'http://localhost'), {
    method: opciones.metodo ?? 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(opciones.cuerpo ? { body: JSON.stringify(opciones.cuerpo) } : {}),
  });
}

let w = 0;
async function escriben(telefono: string, toPhoneId: string, texto: string) {
  w += 1;
  const m = {
    wamid: `wamid.ENTRA${w}`,
    fromPhone: telefono,
    fromUserId: null,
    toPhoneId,
    kind: 'text',
    body: texto,
    profileName: 'Ana Prueba',
    sentAt: new Date(),
    raw: { type: 'text', text: { body: texto } },
  };
  mensajes.length = 0;
  aGroq.length = 0;
  await prisma.whatsappMessage.create({ data: m });
  await atenderEntrantes([m]);
  return prisma.whatsappMessage.findUniqueOrThrow({ where: { wamid: m.wamid } });
}

async function limpiar() {
  await prisma.whatsappMessage.deleteMany({});
  await prisma.signedConsent.deleteMany({ where: { patient: { fullName: 'Paciente Numeros' } } });
  await prisma.consentTemplate.deleteMany({ where: { name: { startsWith: 'Numeros' } } });
  await prisma.appointment.deleteMany({});
  await prisma.patient.deleteMany({ where: { fullName: 'Paciente Numeros' } });
  await prisma.service.deleteMany({ where: { slug: { startsWith: 'numeros-' } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@numeros.co' } } });
  await prisma.professional.updateMany({ data: { whatsappPhoneId: null, whatsappNumber: null } });
  olvidarMedicos();
  olvidar();
}

async function main() {
  for (const [id, slug, label, isDefault] of [
    ['prof_doctora', 'doctora', 'Doctora', true],
    ['prof_doctor', 'doctor', 'Doctor', false],
  ] as const) {
    await prisma.professional.upsert({
      where: { id },
      create: { id, slug, name: label, label, specialty: 'x', isDefault, sortOrder: isDefault ? 0 : 1, capacity: 2, usesGoogleCalendar: true },
      update: { isDefault, active: true },
    });
  }
  await limpiar();
  const passwordHash = await bcrypt.hash('claveclave', 4);
  const admin = await prisma.user.create({ data: { email: 'admin@numeros.co', fullName: 'Admin', role: 'ADMIN', passwordHash } });

  console.log('\n— La doctora conecta su número, igual que el doctor');
  const conectar = (id: string, phoneId: string) =>
    conectarNumero(pedido(`/api/medicos/${id}/whatsapp`, admin.id, { metodo: 'POST', cuerpo: { phoneId, pin: '123456' } }), { params: { id } });
  await sendText('573001110000', 'antes');
  ok(mensajes[0]?.phoneId === DE_ANTES, 'antes, sale por el de siempre');
  ok((await conectar('prof_doctor', DE_ANTES)).status === 409, 'el número de la doctora no se le puede dar al doctor');
  const r = await conectar('prof_doctora', NUEVO);
  ok(r.status === 200 && registros.some((u) => u.includes(NUEVO)), 'el 318 queda registrado y es de la doctora', String(r.status));
  mensajes.length = 0;
  await sendText('573001110000', 'después');
  ok(mensajes[0]?.phoneId === NUEVO, 'lo que se manda sin línea ya sale por el 318');
  ok((await leerWhatsappDelCentro()) === '573189079443' && (await clinicInfo()).whatsapp === '573189079443', 'y la web muestra el 318');
  const lista = (await (await listaDeMedicos(pedido('/api/medicos', admin.id))).json()) as { items: Array<{ id: string; whatsappNumber: string }> };
  ok(lista.items.find((m) => m.id === 'prof_doctora')?.whatsappNumber === '573189079443', 'el panel también');
  const nums = (await (await numerosDeMeta(pedido('/api/medicos/whatsapp/numeros', admin.id))).json()) as { items: Array<{ id: string; de: string | null; eraDe: string | null }> };
  ok(nums.items.find((x) => x.id === NUEVO)?.de === 'Doctora' && nums.items.find((x) => x.id === DE_ANTES)?.eraDe === 'Doctora', 'la lista dice de quién es cada uno');
  ok((await conectar('prof_doctor', DE_ANTES)).status === 409, 'ni siquiera después de que ella lo dejó');

  console.log('\n— Quien todavía le escribe al número de antes');
  await escriben('573001110001', DE_ANTES, 'Hola');
  ok(mensajes.length > 0 && mensajes.every((m) => m.phoneId === DE_ANTES), 'recibe la respuesta por ese mismo número', JSON.stringify(mensajes));
  mensajes.length = 0;
  const p = { params: { telefono: '573001110001' } };
  const s = await escribirle(pedido('/api/whatsapp/conversaciones/573001110001', admin.id, { metodo: 'POST', cuerpo: { texto: 'Le escribe recepción' } }), p);
  ok(s.status < 300 && mensajes[0]?.phoneId === DE_ANTES, 'y recepción le contesta por ahí también', `${s.status} ${JSON.stringify(mensajes)}`);

  console.log('\n— El saludo de bienvenida');
  for (const t of ['Hola', 'Buenas tardes doctora 👋', 'holaa, como están?', 'Bnas noches']) ok(soloSaludo(t), `«${t}» es solo un saludo`);
  for (const t of ['Hola, quiero una cita', 'Buenos días, cuánto cuesta', 'Hola Ana']) ok(!soloSaludo(t), `«${t}» pide algo`);
  env.BOT_SALUDO_DE_BIENVENIDA = true as unknown as string;
  const f1 = await escriben('573001110002', NUEVO, 'Hola buenas tardes');
  ok(mensajes.length === 1 && mensajes[0].texto === BIENVENIDA && mensajes[0].phoneId === NUEVO, 'al «hola» le llega el saludo, y nada más', JSON.stringify(mensajes));
  ok(f1.replyText === BIENVENIDA && Boolean(f1.handledAt) && !f1.needsHuman, 'y queda contestado');
  await escriben('573001110002', NUEVO, '¿Qué días atienden?');
  ok(!mensajes.some((m) => m.texto.includes('Bienvenido')), 'la segunda vez ya no sale', JSON.stringify(mensajes));
  const f2 = await escriben('573001110003', NUEVO, 'Hola, ¿dónde quedan y qué días atienden?');
  ok(mensajes.length >= 2 && mensajes[0].texto === BIENVENIDA && !mensajes[1].texto.includes('Bienvenido'), 'si preguntó algo, el saludo y enseguida la respuesta', JSON.stringify(mensajes));
  ok(Boolean(f2.replyText?.startsWith(BIENVENIDA) && f2.replyText.length > BIENVENIDA.length), 'en el panel se ven los dos');
  await prisma.whatsappMessage.create({
    data: { wamid: 'wamid.RECORD', fromPhone: '573001110004', toPhoneId: NUEVO, kind: 'recordatorio', replyText: 'Le recordamos su cita', sentAt: new Date(Date.now() - 86_400_000), raw: {}, handledAt: new Date() },
  });
  await escriben('573001110004', NUEVO, 'Hola');
  ok(!mensajes.some((m) => m.texto === BIENVENIDA), 'a quien ya recibió un recordatorio no le sale');
  ok((await conectar('prof_doctor', DEL_DOCTOR)).status === 200, 'el doctor conecta el suyo');
  await escriben('573001110005', DEL_DOCTOR, 'Hola');
  ok(mensajes.length > 0 && mensajes.every((m) => m.phoneId === DEL_DOCTOR && m.texto !== BIENVENIDA), 'en la línea del doctor tampoco', JSON.stringify(mensajes));

  console.log('\n— El usuario de la doctora ve solo lo de ella');
  const nuevo = { fullName: 'La Doctora', email: 'Doctora@numeros.co', password: 'claveclave', role: 'ADMIN', professionalId: 'prof_doctora' };
  const c = await crearUsuario(pedido('/api/usuarios', admin.id, { metodo: 'POST', cuerpo: nuevo }));
  const doctora = (await c.json()) as { id: string; email: string; passwordHash?: string };
  ok(c.status === 201 && doctora.email === 'doctora@numeros.co' && !('passwordHash' in doctora), 'se crea desde el panel, y la clave no se devuelve');
  ok((await crearUsuario(pedido('/api/usuarios', admin.id, { metodo: 'POST', cuerpo: nuevo }))).status === 409, 'un correo repetido se rechaza');
  const recepcion = await prisma.user.create({ data: { email: 'recepcion@numeros.co', fullName: 'Recepción', role: 'RECEPCION', passwordHash } });
  ok((await usuarios(pedido('/api/usuarios', recepcion.id))).status === 403, 'recepción no maneja usuarios, aunque su sesión diga otra cosa');
  ok((await usuarios(pedido('/api/usuarios', doctora.id))).status === 403, 'y ella no se puede quitar el límite');
  const paciente = await prisma.patient.create({ data: { fullName: 'Paciente Numeros', phone: '573001110009', publicToken: 'tok-numeros' } });
  const manana = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date(Date.now() + 86_400_000));
  for (const [quien, hora] of [['prof_doctora', '10'], ['prof_doctor', '11']] as const) {
    const servicio = await prisma.service.create({ data: { slug: `numeros-${quien}`, name: `Servicio ${quien}`, shortDesc: 'x', description: 'x', durationMin: 30, priceCop: 0, professionalId: quien } });
    await prisma.appointment.create({
      data: { serviceId: servicio.id, contactName: quien, contactPhone: '573001110009', startsAt: new Date(`${manana}T${hora}:00:00-05:00`), endsAt: new Date(`${manana}T${hora}:30:00-05:00`), status: 'PENDIENTE', source: 'TELEFONO', manageToken: `tok-num-${quien}` },
    });
    const plantilla = await prisma.consentTemplate.create({ data: { name: `Numeros ${quien}`, body: 'x', professionalId: quien } });
    await prisma.signedConsent.create({ data: { templateId: plantilla.id, patientId: paciente.id, templateName: quien, patientName: 'Paciente Numeros', signedAt: new Date(), fileUrl: '/x', signature: 'x' } });
  }
  const pide = async (ruta: (r: NextRequest, c: never) => Promise<Response>, url: string, quien: string) => JSON.stringify(await (await ruta(pedido(url, quien), undefined as never)).json());
  for (const [nombre, ruta, url] of [
    ['el tablero', resumen, '/api/appointments/summary'],
    ['los recordatorios', recordatorios, '/api/appointments/recordatorios'],
    ['las citas', citas, '/api/appointments'],
    ['los consentimientos firmados', firmados, '/api/consentimientos/firmas'],
  ] as const) {
    const suyo = await pide(ruta as never, url, doctora.id);
    const todo = await pide(ruta as never, url, admin.id);
    ok(suyo.includes('prof_doctora') && !suyo.includes('Servicio prof_doctor"') && !suyo.includes('"prof_doctor"'), `${nombre}: solo lo de ella`);
    ok(todo.includes('"prof_doctor"') || todo.includes('Servicio prof_doctor"'), `${nombre}: la administración ve lo de los dos`);
  }
  const chat = { params: { telefono: `573001110005~${DEL_DOCTOR}` } };
  ok((await unaConversacion(pedido('/x', doctora.id), chat)).status === 404, 'un chat del doctor no se le abre ni con el enlace');
  ok((await unaConversacion(pedido('/x', admin.id), chat)).status === 200, 'a la administración sí');
  ok((await unaConversacion(pedido('/x', doctora.id), { params: { telefono: '573001110002' } })).status === 200, 'y los de ella los abre');
  const cambio = await cambiarUsuario(pedido('/x', admin.id, { metodo: 'PUT', cuerpo: { professionalId: 'prof_doctora' } }), { params: { id: recepcion.id } });
  ok(cambio.status === 200 && (await prisma.user.findUnique({ where: { id: recepcion.id } }))?.professionalId === 'prof_doctora', 'a un usuario que ya existe se le asigna su médico');
  ok((await cambiarUsuario(pedido('/x', admin.id, { metodo: 'PUT', cuerpo: { role: 'RECEPCION' } }), { params: { id: admin.id } })).status === 422, 'uno mismo no se cambia el acceso');

  console.log('\n— Administración, pero solo de un médico');
  await prisma.user.update({ where: { id: recepcion.id }, data: { role: 'ADMIN', professionalId: 'prof_doctor' } });
  olvidarUsuarioMedico(recepcion.id);
  const quitar = await quitarNumero(pedido('/x', recepcion.id, { metodo: 'DELETE' }), { params: { id: 'prof_doctora' } });
  ok(quitar.status === 403, 'no le puede quitar el número a la doctora');
  const aLaDoctora = await coexistencia(pedido('/x', recepcion.id, { metodo: 'POST', cuerpo: {} }), { params: { id: 'prof_doctora' } });
  ok(aLaDoctora.status === 403, 'ni conectarle otro');
  const elSuyo = await coexistencia(pedido('/x', recepcion.id, { metodo: 'POST', cuerpo: {} }), { params: { id: 'prof_doctor' } });
  ok(elSuyo.status === 422, 'al doctor sí lo puede conectar (aquí solo faltan los datos de Meta)', String(elSuyo.status));
  const deAntes = jwt.sign({ sub: recepcion.id, role: 'RECEPCION', email: 'a@b.co', fullName: 'x' }, 'prueba');
  const yo = (await (await miCuenta(new NextRequest('http://x/api/auth/me', { headers: { authorization: `Bearer ${deAntes}` } }), undefined as never)).json()) as { token?: string };
  ok(Boolean(yo.token) && (jwt.verify(yo.token!, 'prueba') as { role: string }).role === 'ADMIN', 'si le cambian el permiso con la sesión abierta, recibe un token al día', JSON.stringify(yo));
  const igual = (await (await miCuenta(pedido('/api/auth/me', recepcion.id), undefined as never)).json()) as { token?: string };
  ok(!igual.token, 'si no cambió, no se le da otro');

  console.log('\n— Volver atrás');
  await quitarNumero(pedido('/x', admin.id, { metodo: 'DELETE' }), { params: { id: 'prof_doctora' } });
  mensajes.length = 0;
  await sendText('573001110000', 'otra vez');
  ok(mensajes[0]?.phoneId === DE_ANTES && (await leerWhatsappDelCentro()) === '573145105949', 'si se le quita el 318, vuelve el de antes');

  olvidarUsuarioMedico(recepcion.id);
  await limpiar();
  globalThis.fetch = fetchDeVerdad;
  console.log(`\n${malos === 0 ? 'TODO BIEN' : `FALLOS: ${malos}`}`);
  await prisma.$disconnect();
  if (malos) process.exit(1);
}

main().catch(async (fallo) => {
  console.error(' FALLA', fallo);
  await prisma.$disconnect();
  process.exit(1);
});
