import jwt from 'jsonwebtoken';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { olvidarMedicos } from '../src/server/modules/medicos/medicos.service.ts';
import {
  conLinea,
  filtroDeLinea,
  hayVariasLineas,
  lineaDeLaCita,
  lineaDelMedico,
  lineaDelPhoneId,
  numerosDeLosMedicos,
  paraLaLinea,
  partirClave,
} from '../src/server/modules/whatsapp/lineas.ts';
import { conocimiento, olvidar } from '../src/server/modules/bot/conocimiento.ts';
import { atenderEntrantes } from '../src/server/modules/bot/whatsapp.ts';
import { runAppointmentReminders } from '../src/server/jobs.ts';
import { GET as listaDeConversaciones } from '../src/app/api/whatsapp/conversaciones/route.ts';
import { GET as unaConversacion, POST as escribirle } from '../src/app/api/whatsapp/conversaciones/[telefono]/route.ts';
import { POST as importar } from '../src/app/api/whatsapp/importar/route.ts';
import { leerChatExportado, contactoDelArchivo } from '../src/lib/chatExportado.ts';
import { leerChatsDeWeb } from '../src/lib/chatsDeWhatsappWeb.ts';
import { avisarAlEquipo, numeroDeLaDoctora } from '../src/server/modules/bot/equipo.ts';
import { sendText } from '../src/server/services/whatsapp.ts';

/**
 * LAS DOS LÍNEAS DE WHATSAPP (26/12).
 *
 * Lo que tiene que seguir siendo cierto con el número del doctor conectado:
 *  - lo que le escriben al doctor lo contesta SU bot, por SU número, con SUS
 *    tratamientos; lo de la doctora, igual que siempre;
 *  - los recordatorios de sus citas salen por su número;
 *  - en el panel, el chat de un paciente con la doctora y el suyo con el doctor
 *    son dos conversaciones, y el selector de médico las separa;
 *  - un chat importado del celular queda como historial y no abre la ventana;
 *  - con un solo número, todo como antes.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

env.JWT_SECRET = 'prueba';
env.JWT_EXPIRES_IN = '7d';
env.WHATSAPP_PHONE_NUMBER_ID = 'PHONE_DOCTORA';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.CLINIC_WHATSAPP = '573145105949';
env.BOT_ESPERA_ANTES_DE_CONTESTAR_MS = 0 as unknown as string;
env.GROQ_API_KEY = 'clave-de-prueba';
env.AI_AGENT_ENABLED = true as unknown as string;
env.GROQ_MODEL = 'openai/gpt-oss-120b';
env.WHATSAPP_API_VERSION = 'v26.0';
ponerWhatsappConfigurado(true);

/* Lo que sale hacia Meta y hacia Groq, sin red. */
const aMeta: Array<{ url: string; cuerpo: Record<string, unknown> }> = [];
const aGroq: string[] = [];
let salidas = 0;
const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (url.includes('fields=display_phone_number')) return new Response(JSON.stringify({ display_phone_number: '+57 314 510 5949' }), { status: 200 });
  if (url.includes('graph.facebook.com')) {
    aMeta.push({ url, cuerpo: JSON.parse(String(opciones?.body ?? '{}')) });
    salidas += 1;
    return new Response(JSON.stringify({ messages: [{ id: `wamid.SALIDA${salidas}` }] }), { status: 200 });
  }
  if (url.includes('api.groq.com') || url.includes('generativelanguage')) {
    aGroq.push(String(opciones?.body ?? ''));
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Hola, con gusto le ayudo. ¿Qué tratamiento le interesa?' }, finish_reason: 'stop' }],
      }),
      { status: 200 },
    );
  }
  return fetchDeVerdad(entrada as never, opciones);
}) as typeof fetch;

const token = jwt.sign({ sub: 'u_lineas', role: 'ADMIN', email: 'a@b.co' }, 'prueba');
function pedido(url: string, opciones: { medico?: string; metodo?: string; cuerpo?: unknown } = {}) {
  return new NextRequest(new URL(url, 'http://localhost'), {
    method: opciones.metodo ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(opciones.medico ? { 'x-medico': opciones.medico } : {}),
    },
    ...(opciones.cuerpo ? { body: JSON.stringify(opciones.cuerpo) } : {}),
  });
}

const PACIENTE = '573001112233';

function entrante(wamid: string, toPhoneId: string, texto: string) {
  return {
    wamid,
    fromPhone: PACIENTE,
    fromUserId: null,
    toPhoneId,
    kind: 'text',
    body: texto,
    profileName: 'Juan Prueba',
    sentAt: new Date(),
    raw: { type: 'text', text: { body: texto } },
  };
}

async function main() {
  const antes = await prisma.professional.findMany();
  await prisma.whatsappMessage.deleteMany({});
  await prisma.appointment.deleteMany({});
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'wa:archivo:' } } });

  await prisma.professional.upsert({
    where: { id: 'prof_doctora' },
    create: { id: 'prof_doctora', slug: 'doctora', name: 'Dra. Prueba', label: 'Doctora', specialty: 'Capilar', isDefault: true, sortOrder: 1, capacity: 2, usesGoogleCalendar: true },
    update: { isDefault: true, active: true, whatsappPhoneId: null },
  });
  await prisma.professional.upsert({
    where: { id: 'prof_doctor' },
    create: { id: 'prof_doctor', slug: 'doctor', name: 'Dr. Prueba', label: 'Doctor', specialty: 'Estética', sortOrder: 2, capacity: 2, usesGoogleCalendar: true },
    update: { isDefault: false, active: true, whatsappPhoneId: null, whatsappNumber: null },
  });
  const servDoctora = await prisma.service.upsert({
    where: { slug: 'lineas-valoracion-capilar' },
    create: { slug: 'lineas-valoracion-capilar', name: 'Valoración capilar de prueba', shortDesc: 'x', description: 'x', durationMin: 60, priceCop: 0, professionalId: 'prof_doctora', active: true },
    update: { professionalId: 'prof_doctora', active: true },
  });
  const servDoctor = await prisma.service.upsert({
    where: { slug: 'lineas-botox' },
    create: { slug: 'lineas-botox', name: 'Toxina botulínica de prueba', shortDesc: 'x', description: 'x', durationMin: 30, priceCop: 0, professionalId: 'prof_doctor', active: true },
    update: { professionalId: 'prof_doctor', active: true },
  });
  olvidarMedicos();
  olvidar();

  console.log('\n— Con UN solo número: como antes');
  ok(!(await hayVariasLineas()), 'sin número del doctor no hay dos líneas');
  ok(JSON.stringify(await conLinea(await lineaDelPhoneId('PHONE_DOCTORA'), () => filtroDeLinea())) === '{}', 'el filtro de línea no filtra nada');
  const unaSola = await conocimiento();
  ok(unaSola.tratamientos.some((t) => t.id === servDoctor.id) && unaSola.tratamientos.some((t) => t.id === servDoctora.id), 'el bot conoce todos los tratamientos');
  ok((await lineaDelMedico('prof_doctor')).phoneId === 'PHONE_DOCTORA', 'lo del doctor sale por el número de la doctora');

  console.log('\n— Se conecta el número del doctor');
  await prisma.professional.update({ where: { id: 'prof_doctor' }, data: { whatsappPhoneId: 'PHONE_DOCTOR', whatsappNumber: '573248558688', hours: { '1': { open: '08:00', close: '18:00', webUntil: '14:00' }, '2': { open: '08:00', close: '18:00', webUntil: '14:00' }, '3': { open: '08:00', close: '18:00', webUntil: '14:00' }, '4': { open: '08:00', close: '18:00', webUntil: '14:00' }, '5': { open: '08:00', close: '18:00', webUntil: '14:00' }, '6': { open: '08:00', close: '14:00' } } } });
  olvidarMedicos();
  olvidar();
  ok(await hayVariasLineas(), 'ahora hay dos líneas');
  const delDoctor = await lineaDelPhoneId('PHONE_DOCTOR');
  ok(delDoctor.medicoId === 'prof_doctor' && !delDoctor.esDeLaDoctora, 'el número del doctor es la línea del doctor');
  const desconocida = await lineaDelPhoneId('PHONE_RARO');
  ok(desconocida.esDeLaDoctora && desconocida.phoneId === 'PHONE_RARO', 'un número desconocido se atiende como de la doctora, contestando por ese mismo número');

  console.log('\n— Lo que dice cada bot');
  await conLinea(delDoctor, async () => {
    ok(paraLaLinea('Ya se la pasé a la doctora.') === 'Ya se la pasé al doctor.', 'frase fija «a la doctora» → «al doctor»');
    ok(paraLaLinea('Duda para la doctora: x') === 'Duda para el doctor: x', 'frase fija «la doctora» → «el doctor»');
    ok(paraLaLinea('La agenda de la doctora') === 'La agenda del doctor', 'frase fija «de la doctora» → «del doctor»');
    const c = await conocimiento();
    ok(c.tratamientos.length === 1 && c.tratamientos[0].id === servDoctor.id, 'el bot del doctor solo conoce los tratamientos del doctor', JSON.stringify(c.tratamientos.map((t) => t.nombre)));
    ok(c.whatsapp === '573248558688', 'su número de contacto es el del doctor');
    ok(c.horario.some((h) => /lunes: 09:00 a 12:00$/i.test(h)), 'dice su horario de 9 a 12, sin la tarde', c.horario.join(' | '));
    await prisma.service.update({ where: { id: servDoctor.id }, data: { category: 'Cirugía estética' } });
    olvidar();
    ok((await conocimiento()).tratamientos[0].soloValoracion, 'una cirugía del doctor no se agenda por el chat: primero, valoración');
    await prisma.service.update({ where: { id: servDoctor.id }, data: { category: 'Estética' } });
    olvidar();
    ok(Boolean(c.linea && c.linea.etiqueta === 'Doctor' && c.linea.otros.some((o) => o.etiqueta === 'Doctora' && o.whatsapp === '573145105949')), 'sabe a qué número mandar lo de la doctora');
  });
  await conLinea(await lineaDelPhoneId('PHONE_DOCTORA'), async () => {
    ok(paraLaLinea('Ya se la pasé a la doctora.') === 'Ya se la pasé a la doctora.', 'en la línea de la doctora no se cambia nada');
    const c = await conocimiento();
    ok(c.tratamientos.every((t) => t.id !== servDoctor.id), 'el bot de la doctora no ofrece lo del doctor');
  });

  console.log('\n— Le escriben al doctor');
  aMeta.length = 0;
  aGroq.length = 0;
  await prisma.whatsappMessage.create({ data: { ...entrante('wamid.LINEA1', 'PHONE_DOCTOR', '¿Qué tratamientos tienen para la cara?') } });
  await atenderEntrantes([entrante('wamid.LINEA1', 'PHONE_DOCTOR', '¿Qué tratamientos tienen para la cara?')]);
  ok(aMeta.length > 0 && aMeta.every((e) => e.url.includes('/PHONE_DOCTOR/')), 'el bot le contesta por el número del doctor', JSON.stringify(aMeta.map((e) => e.url)));
  const prompt = aGroq.join('\n');
  if (aGroq.length) {
    ok(/consulta del doctor/.test(prompt), 'el prompt es el de la consulta del doctor');
    ok(/Toxina botul/.test(prompt) && !/Valoración capilar de prueba/.test(prompt), 'con los tratamientos del doctor');
    ok(/doctora \(Capilar\): WhatsApp/.test(prompt), 'y con el número de la doctora para lo que es de ella');
    const sistema = (JSON.parse(aGroq[0]) as { messages: Array<{ role: string; content: string }> }).messages.find((m) => m.role === 'system')?.content ?? '';
    const antesDeLosOtros = sistema.split('Este número es solo de la consulta')[0];
    ok(!/doctora/i.test(antesDeLosOtros), 'el resto del prompt habla del doctor, no de la doctora', (antesDeLosOtros.match(/.{40}doctora.{40}/i) ?? [''])[0]);
  } else {
    ok(false, 'el bot del doctor no llegó a preguntarle al modelo');
  }

  console.log('\n— Y a la doctora, el mismo paciente');
  aMeta.length = 0;
  await prisma.whatsappMessage.create({ data: { ...entrante('wamid.LINEA2', 'PHONE_DOCTORA', 'Hola doctora') } });
  await atenderEntrantes([entrante('wamid.LINEA2', 'PHONE_DOCTORA', 'Hola doctora')]);
  ok(aMeta.length > 0 && aMeta.every((e) => e.url.includes('/PHONE_DOCTORA/')), 'le contesta por el número de la doctora', JSON.stringify(aMeta.map((e) => e.url)));

  console.log('\n— Cuánto vale (29/12): el doctor solo dice la valoración; la doctora, nada');
  for (const [linea, pregunta] of [['PHONE_DOCTOR', '¿Cuánto vale el botox?'], ['PHONE_DOCTORA', '¿Cuánto vale la mesoterapia?']] as const) {
    aMeta.length = 0;
    await prisma.whatsappMessage.deleteMany({ where: { toPhoneId: linea } });
    const m = entrante(`wamid.PRECIO_${linea}`, linea, pregunta);
    await prisma.whatsappMessage.create({ data: m });
    await atenderEntrantes([m]);
    const dicho = JSON.stringify(aMeta.map((e) => e.cuerpo.text));
    if (linea === 'PHONE_DOCTOR') ok(/valoración con el doctor vale \$100\.000/.test(dicho) && /se le descuenta/.test(dicho), 'por el del doctor: $100.000 la valoración, que se descuenta', dicho);
    else ok(/Los valores se los dan en el centro/.test(dicho) && !/100\.000/.test(dicho), 'por el de la doctora: sin precios, como antes', dicho);
  }

  {
    aMeta.length = 0;
    await prisma.whatsappMessage.deleteMany({ where: { toPhoneId: 'PHONE_DOCTOR' } });
    const m = entrante('wamid.VIRTUAL_D', 'PHONE_DOCTOR', '¿Hacen valoración virtual?');
    await prisma.whatsappMessage.create({ data: m });
    await atenderEntrantes([m]);
    const dicho = JSON.stringify(aMeta.map((e) => e.cuerpo.text));
    ok(/el día y a la hora que usted prefiera/.test(dicho) && /adelantado/.test(dicho) && !/cabello|capilar/i.test(dicho), 'la virtual del doctor: a la hora que quiera y pagada por adelantado', dicho);
  }
  await conLinea({ ...delDoctor, avisos: delDoctor.numero }, async () => {
    ok(numeroDeLaDoctora() === null, 'si su WhatsApp personal es el mismo de la línea, el bot no se escribe a sí mismo');
  });

  console.log('\n— Los avisos del doctor, a su mismo celular');
  aMeta.length = 0;
  const desdeAntes = salidas;
  await conLinea(delDoctor, () => avisarAlEquipo({ clave: PACIENTE, bsuid: null, telefono: PACIENTE, nombre: 'Juan', pregunta: 'quiero que me llamen', motivo: 'Pide hablar con una persona' }));
  ok(aMeta.length === 1 && aMeta[0].url.includes('/PHONE_DOCTORA/') && /573248558688/.test(JSON.stringify(aMeta[0].cuerpo)), 'el aviso sale por el otro número y le llega al 324', JSON.stringify(aMeta));
  ok(new RegExp(`wa.me/${PACIENTE}`).test(JSON.stringify(aMeta[0]?.cuerpo)), 'con el enlace al chat del paciente');
  const aviso = `wamid.SALIDA${desdeAntes + 1}`;
  aMeta.length = 0;
  const propio = async (wamid: string, from: string, to: string, texto: string, cita?: string) => {
    const m = { ...entrante(wamid, to, texto), fromPhone: from, raw: { type: 'text', text: { body: texto }, ...(cita ? { context: { id: cita } } : {}) } };
    await prisma.whatsappMessage.create({ data: m });
    await atenderEntrantes([m]);
  };
  await propio('wamid.PROPIO1', '573145105949', 'PHONE_DOCTOR', 'Clinilaser · un paciente necesita que le contesten');
  await propio('wamid.PROPIO2', '573248558688', 'PHONE_DOCTORA', 'ok ya lo llamo');
  ok(aMeta.length === 0, 'ningún bot contesta lo que un número del centro le manda al otro', JSON.stringify(aMeta));
  const quieto = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.PROPIO1' } });
  ok(Boolean(quieto?.handledAt) && !quieto?.needsHuman, 'y no queda esperando a nadie');
  await propio('wamid.PROPIO3', '573248558688', 'PHONE_DOCTORA', 'Mañana lo llamamos a las 9', aviso);
  const alPaciente = aMeta.filter((e) => JSON.stringify(e.cuerpo).includes(PACIENTE));
  ok(alPaciente.length === 1 && alPaciente[0].url.includes('/PHONE_DOCTOR/'), 'si responde al aviso, al paciente le llega por el número del doctor', JSON.stringify(aMeta));
  ok(aMeta.filter((e) => JSON.stringify(e.cuerpo).includes('573248558688')).every((e) => e.url.includes('/PHONE_DOCTORA/')), 'y a él se le confirma por el otro número');
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
  await prisma.whatsappMessage.deleteMany({ where: { OR: [{ wamid: { startsWith: 'wamid.PROPIO' } }, { fromPhone: { in: ['573248558688', '573145105949'] } }] } });

  console.log('\n— El recordatorio de una cita del doctor');
  const manana = new Date(Date.now() + 24 * 3_600_000);
  const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(manana);
  const cita = await prisma.appointment.create({
    data: {
      serviceId: servDoctor.id,
      contactName: 'Juan Prueba',
      contactPhone: PACIENTE,
      startsAt: new Date(`${dia}T10:00:00-05:00`),
      endsAt: new Date(`${dia}T10:30:00-05:00`),
      status: 'CONFIRMADA',
      source: 'TELEFONO',
      manageToken: 'tok-lineas-1',
    },
  });
  ok((await lineaDeLaCita(cita.id)).phoneId === 'PHONE_DOCTOR', 'la línea de su cita es la del doctor');
  aMeta.length = 0;
  const resumen = await runAppointmentReminders();
  ok(aMeta.some((e) => e.url.includes('/PHONE_DOCTOR/messages')) && !aMeta.some((e) => e.url.includes('/PHONE_DOCTORA/')), 'el recordatorio sale por el número del doctor', `${resumen} ${JSON.stringify(aMeta.map((e) => e.url))}`);
  const fila = await prisma.whatsappMessage.findFirst({ where: { appointmentId: cita.id, kind: 'recordatorio' } });
  ok(fila?.toPhoneId === 'PHONE_DOCTOR', 'y queda en el chat del doctor');

  console.log('\n— El panel');
  const todas = (await (await listaDeConversaciones(pedido('/api/whatsapp/conversaciones?take=20', { medico: 'todos' }))).json()) as {
    items: Array<{ telefono: string; linea: string | null }>;
  };
  const delPaciente = todas.items.filter((i) => partirClave(i.telefono).clave === PACIENTE);
  ok(delPaciente.length === 2, 'con «Todos», el paciente tiene dos chats: uno con cada médico', JSON.stringify(delPaciente));
  ok(delPaciente.some((i) => i.telefono === PACIENTE && i.linea === 'Doctora') && delPaciente.some((i) => i.telefono === `${PACIENTE}~PHONE_DOCTOR` && i.linea === 'Doctor'), 'cada uno con su etiqueta y su clave');
  const soloDoctor = (await (await listaDeConversaciones(pedido('/api/whatsapp/conversaciones?take=20', { medico: 'doctor' }))).json()) as {
    items: Array<{ telefono: string }>;
  };
  ok(soloDoctor.items.length === 1 && soloDoctor.items[0].telefono === `${PACIENTE}~PHONE_DOCTOR`, 'con el doctor elegido, solo su chat');
  const soloDoctora = (await (await listaDeConversaciones(pedido('/api/whatsapp/conversaciones?take=20', { medico: 'doctora' }))).json()) as {
    items: Array<{ telefono: string }>;
  };
  ok(soloDoctora.items.length === 1 && soloDoctora.items[0].telefono === PACIENTE, 'con la doctora elegida, solo el de ella');

  const hilo = (await (await unaConversacion(pedido(`/api/whatsapp/conversaciones/${PACIENTE}~PHONE_DOCTOR`), { params: { telefono: `${PACIENTE}~PHONE_DOCTOR` } })).json()) as {
    mensajes: Array<{ texto: string | null; respuesta: string | null }>;
    linea: string | null;
  };
  ok(hilo.linea === 'Doctor', 'el chat abierto dice que es del doctor');
  ok(!hilo.mensajes.some((m) => m.texto === 'Hola doctora'), 'y no trae lo que se habló con la doctora');

  aMeta.length = 0;
  const salida = await escribirle(
    pedido(`/api/whatsapp/conversaciones/${PACIENTE}~PHONE_DOCTOR`, { metodo: 'POST', cuerpo: { texto: 'Hola Juan, le escribe recepción.' } }),
    { params: { telefono: `${PACIENTE}~PHONE_DOCTOR` } },
  );
  ok(salida.status < 300 && aMeta.length === 1 && aMeta[0].url.includes('/PHONE_DOCTOR/messages'), 'recepción le contesta por el número del doctor', `${salida.status} ${JSON.stringify(aMeta.map((e) => e.url))}`);

  console.log('\n— Importar un chat del celular');
  const texto = readFileSync(`${process.cwd()}/datos/chat-android.txt`, 'utf8');
  const leido = leerChatExportado(texto);
  ok(leido.mensajes.length === 5, 'lee los mensajes del chat de Android', String(leido.mensajes.length));
  ok(leido.autores.length === 2 && leido.mensajes[0].texto.includes('\n'), 'con sus autores y los mensajes de varias líneas');
  ok(leido.mensajes.some((m) => m.adjunto === 'IMG-20261220-WA0001.jpg') && leido.mensajes.some((m) => m.omitido), 'reconoce adjuntos y multimedia omitida');
  ok(contactoDelArchivo('Chat de WhatsApp con Ana Gómez.txt') === 'Ana Gómez', 'saca el contacto del nombre del archivo');
  const iphone = leerChatExportado('\u200e[20/12/26, 10:15:30 a.\u202fm.] Ana: Hola\n[20/12/26, 1:16:02 p.\u202fm.] Dr. Prueba: \u200e<adjunto: 00000012-PHOTO-2026-12-20-13-16-02.jpg>\n');
  ok(iphone.mensajes.length === 2 && iphone.mensajes[1].adjunto?.endsWith('.jpg') === true, 'y el formato de iPhone');
  ok(iphone.mensajes[1].en.toISOString() === '2026-12-20T18:16:02.000Z', 'con la hora de Colombia', iphone.mensajes[1].en.toISOString());

  const OTRO = '573105556677';
  const recien = new Date(Date.now() - 60 * 60_000).toISOString();
  const cuerpo = {
    telefono: '310 555 6677',
    medicoId: 'prof_doctor',
    nombre: 'Ana Gómez',
    mensajes: [
      { de: 'paciente', en: '2026-12-20T15:00:00.000Z', texto: 'Hola doctor, ¿cómo sigo después del botox?' },
      { de: 'centro', en: '2026-12-20T15:05:00.000Z', texto: 'Hola Ana, todo normal. Nos vemos el control.' },
      { de: 'paciente', en: recien, texto: 'Gracias doctor' },
    ],
  };
  const r1 = (await (await importar(pedido('/api/whatsapp/importar', { metodo: 'POST', cuerpo }))).json()) as { guardados: number; repetidos: number; conversacion: string };
  ok(r1.guardados === 3 && r1.conversacion === `${OTRO}~PHONE_DOCTOR`, 'guarda los tres en el chat del doctor', JSON.stringify(r1));
  const r2 = (await (await importar(pedido('/api/whatsapp/importar', { metodo: 'POST', cuerpo }))).json()) as { guardados: number; repetidos: number };
  ok(r2.guardados === 0 && r2.repetidos === 3, 'importarlo otra vez no duplica nada', JSON.stringify(r2));
  const filas = await prisma.whatsappMessage.findMany({ where: { fromPhone: OTRO }, orderBy: { sentAt: 'asc' } });
  ok(filas.every((f) => f.handledAt && !f.needsHuman && f.toPhoneId === 'PHONE_DOCTOR'), 'entran atendidas, en la línea del doctor');
  ok(filas[1].kind === 'importado-nuestro' && filas[1].replyText?.startsWith('Hola Ana') === true && filas[1].body === null, 'lo del centro va como respuesta nuestra');
  const hiloImportado = (await (await unaConversacion(pedido(`/api/whatsapp/conversaciones/${OTRO}~PHONE_DOCTOR`), { params: { telefono: `${OTRO}~PHONE_DOCTOR` } })).json()) as {
    ventana: { abierta: boolean };
    mensajes: unknown[];
  };
  ok(hiloImportado.mensajes.length === 3, 'el historial se ve en el panel');
  ok(hiloImportado.ventana.abierta === false, 'y NO abre la ventana de 24 horas (es de Meta, no del celular)');

  console.log('\n— Todos los chats de un número, en un archivo');
  const crudo = JSON.stringify({
    formato: 'clinilaser-chats',
    numero: '+57 318 000 0000',
    chats: [
      { telefono: '+57 311 000 0001', nombre: 'Vieja', mensajes: [{ id: 'A1', de: 'paciente', en: '2026-12-01T15:00:00Z', texto: 'Hola' }] },
      {
        telefono: '573110000002',
        nombre: 'Reciente',
        mensajes: [
          { id: 'B2', de: 'centro', en: '2026-12-02T15:05:00Z', texto: 'Con gusto' },
          { id: 'B1', de: 'paciente', en: '2026-12-02T15:00:00Z', texto: '¿Precio?' },
          { id: 'B3', de: 'paciente', en: 'sin fecha', texto: 'x' },
        ],
      },
      { telefono: 'grupo', mensajes: [{ id: 'C1', de: 'paciente', en: '2026-12-02T15:00:00Z', texto: 'x' }] },
    ],
  });
  const varios = leerChatsDeWeb(crudo);
  ok(varios.chats.map((c) => c.nombre).join() === 'Reciente,Vieja' && varios.mensajes === 3, 'el más reciente primero, sin grupos ni mensajes sin fecha', JSON.stringify(varios));
  ok(varios.chats[0].mensajes[0].id === 'B1', 'cada chat, del más viejo al más nuevo');
  let rechazo = '';
  try {
    leerChatsDeWeb('{"otra":1}');
  } catch (e) {
    rechazo = (e as Error).message;
  }
  ok(rechazo.length > 0, 'otro .json no se acepta');
  const subir = async () => {
    let guardados = 0;
    for (const c of varios.chats) {
      const r = (await (
        await importar(pedido('/api/whatsapp/importar', { metodo: 'POST', cuerpo: { telefono: c.telefono, nombre: c.nombre, medicoId: null, mensajes: c.mensajes } }))
      ).json()) as { guardados: number };
      guardados += r.guardados;
    }
    return guardados;
  };
  ok((await subir()) === 3 && (await subir()) === 0, 'se guardan una sola vez aunque se suba dos veces');
  const enLista = (await (await listaDeConversaciones(pedido('/api/whatsapp/conversaciones?take=20', { medico: 'doctora' }))).json()) as { items: Array<{ telefono: string }> };
  const orden = enLista.items.map((c) => c.telefono).filter((t) => t.startsWith('57311000000'));
  ok(orden.join() === '573110000002,573110000001', 'en el panel salen en el mismo orden de WhatsApp', orden.join());

  const conUsuario = leerChatsDeWeb(
    JSON.stringify({
      formato: 'clinilaser-chats',
      chats: [],
      omitidos: [
        { telefono: '', nombre: '@pepita', mensajes: [{ id: 'U1', de: 'centro', en: '2026-12-03T15:00:00Z', texto: 'Buenos días' }] },
        { telefono: '', nombre: null, mensajes: [{ id: 'U2', de: 'centro', en: '2026-12-03T15:00:00Z', texto: 'x' }] },
      ],
    }),
  );
  ok(conUsuario.chats.length === 1 && conUsuario.chats[0].telefono === null, 'quien usa nombre de usuario también entra', JSON.stringify(conUsuario));
  await importar(pedido('/api/whatsapp/importar', { metodo: 'POST', cuerpo: { usuario: '@pepita', nombre: '@pepita', medicoId: null, mensajes: conUsuario.chats[0].mensajes } }));
  const suya = ((await (await listaDeConversaciones(pedido('/api/whatsapp/conversaciones?take=20', { medico: 'doctora' }))).json()) as { items: Array<{ nombre: string | null; telefonoReal: string | null }> }).items.find((c) => c.nombre === '@pepita');
  ok(suya !== undefined && suya.telefonoReal === null, 'y queda con su nombre y sin teléfono inventado', JSON.stringify(suya));
  const sinNada = await importar(pedido('/api/whatsapp/importar', { metodo: 'POST', cuerpo: { nombre: 'x', medicoId: null, mensajes: conUsuario.chats[0].mensajes } }));
  ok(sinNada.status === 400, 'sin celular ni usuario no se guarda', String(sinNada.status));

  const sinNumero = await importar(pedido('/api/whatsapp/importar', { metodo: 'POST', cuerpo: { ...cuerpo, medicoId: 'prof_tercero' } }));
  ok(sinNumero.status >= 400, 'un médico que no existe o sin número no recibe chats', String(sinNumero.status));

  console.log('\n— Sin la línea del doctor, todo vuelve a como antes');
  await prisma.professional.update({ where: { id: 'prof_doctor' }, data: { whatsappPhoneId: null } });
  olvidarMedicos();
  olvidar();
  ok(!(await hayVariasLineas()), 'una sola línea otra vez');
  const sinDoctor = await numerosDeLosMedicos();
  ok(sinDoctor.filter((m) => m.numero).length === 1, 'Integraciones: sin conectar, el doctor no muestra el número de la doctora', JSON.stringify(sinDoctor));
  aMeta.length = 0;
  await sendText(PACIENTE, 'prueba');
  ok(aMeta.length === 1 && aMeta[0].url.includes('/PHONE_DOCTORA/'), 'lo que se manda sin línea sale por el de la doctora');

  /* Dejar todo como estaba. */
  await prisma.whatsappMessage.deleteMany({});
  await prisma.appointment.deleteMany({ where: { id: cita.id } });
  await prisma.service.deleteMany({ where: { id: { in: [servDoctor.id, servDoctora.id] } } });
  for (const p of antes) {
    await prisma.professional.update({
      where: { id: p.id },
      data: { whatsappPhoneId: null, whatsappNumber: null, isDefault: p.isDefault },
    }).catch(() => {});
  }
  olvidarMedicos();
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
