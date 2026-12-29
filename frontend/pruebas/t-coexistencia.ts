import jwt from 'jsonwebtoken';
import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { olvidarMedicos } from '../src/server/modules/medicos/medicos.service.ts';
import { conLinea, lineaDelPhoneId } from '../src/server/modules/whatsapp/lineas.ts';
import { olvidarConexiones } from '../src/server/modules/whatsapp/conexiones.ts';
import { cifrar, descifrar } from '../src/server/lib/cifrado.ts';
import { atenderEntrantes, atenderPendientes, retomarLasQueEsperan } from '../src/server/modules/bot/whatsapp.ts';
import { sendTemplate, sendText } from '../src/server/services/whatsapp.ts';
import { cuentas } from '../src/server/modules/whatsapp/numerosDeMeta.ts';
import { GET as estadoCoexistencia } from '../src/app/api/medicos/whatsapp/coexistencia/route.ts';
import { POST as conectar, PATCH as reintentar } from '../src/app/api/medicos/[id]/whatsapp/coexistencia/route.ts';
import { DELETE as quitarLinea } from '../src/app/api/medicos/[id]/whatsapp/route.ts';
import { POST as webhook } from '../src/app/api/whatsapp/webhook/route.ts';

/**
 * EL WHATSAPP DEL DOCTOR EN SU CELULAR Y EN EL SISTEMA (coexistencia, 26/12).
 *
 * Lo que tiene que ser cierto:
 *  - sin la app de Solventra configurada, no se ofrece y no se rompe nada;
 *  - al conectar, el código se cambia por el token en el servidor, el token
 *    queda CIFRADO, Meta manda lo del número a nuestro webhook y se piden
 *    contactos e historial; las plantillas del centro se copian a su cuenta;
 *  - lo que sale por su línea va con SU token; lo de la doctora, con el del centro;
 *  - lo que el doctor escribe desde el celular se ve en el chat y calla al bot;
 *  - el historial entra como historial, con el nombre de su agenda;
 *  - un eco de un número que no está conectado así no se guarda;
 *  - al quitarlo, Meta deja de mandarnos y el token se borra.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const WABA_DOCTOR = '111222333';
const PHONE_CELULAR = '444555666';
const WABA_CENTRO = '777888999';
const PACIENTE = '573001112244';
const OTRO_PACIENTE = '573005556677';

env.JWT_SECRET = 'prueba';
env.JWT_EXPIRES_IN = '7d';
env.WHATSAPP_PHONE_NUMBER_ID = 'PHONE_DOCTORA';
env.WHATSAPP_ACCESS_TOKEN = 'TOKEN_DEL_CENTRO';
env.WHATSAPP_BUSINESS_ACCOUNT_ID = WABA_CENTRO;
env.CLINIC_WHATSAPP = '573145105949';
env.BOT_ESPERA_ANTES_DE_CONTESTAR_MS = 0 as unknown as string;
env.GROQ_API_KEY = 'clave-de-prueba';
env.AI_AGENT_ENABLED = true as unknown as string;
env.GROQ_MODEL = 'openai/gpt-oss-120b';
env.WHATSAPP_API_VERSION = 'v26.0';
ponerWhatsappConfigurado(true);

interface Llamada {
  url: string;
  metodo: string;
  auth: string;
  cuerpo: Record<string, unknown>;
}
const aMeta: Llamada[] = [];
let salidas = 0;
let otraEnCelular = false;
let falloDelDoctor = '';
const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (url.includes('graph.facebook.com')) {
    const cabeceras = new Headers(opciones?.headers);
    let cuerpo: Record<string, unknown> = {};
    try {
      cuerpo = JSON.parse(String(opciones?.body ?? '{}'));
    } catch {
      cuerpo = {};
    }
    const metodo = opciones?.method ?? 'GET';
    aMeta.push({ url, metodo, auth: cabeceras.get('authorization') ?? '', cuerpo });
    const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
    if (url.includes('/oauth/access_token')) {
      return new URL(url).searchParams.get('code') === 'CODIGO_BUENO_123'
        ? json({ access_token: 'TOKEN_DEL_DOCTOR' })
        : json({ error: { message: 'Invalid verification code format.' } }, 400);
    }
    if (url.includes('/debug_token')) {
      if (url.includes('TOKEN_DEL_CENTRO')) return json({ data: { granular_scopes: [{ scope: 'whatsapp_business_management' }] } });
      return json({ data: { granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: [WABA_DOCTOR, '900900900900'] }, { scope: 'whatsapp_business_messaging', target_ids: [WABA_DOCTOR] }] } });
    }
    if (url.includes('/900900900900/phone_numbers')) {
      return json({ data: [{ id: '911911911911', display_phone_number: '+57 300 000 0000', verified_name: 'Otra', is_on_biz_app: otraEnCelular }] });
    }
    if (url.includes(`/${WABA_DOCTOR}/phone_numbers`)) {
      return json({ data: [{ id: PHONE_CELULAR, display_phone_number: '+57 324 855 8688', verified_name: 'Dr Prueba', is_on_biz_app: true }] });
    }
    if (url.includes(`/${WABA_DOCTOR}/subscribed_apps`)) return json({ success: true });
    if (url.includes(`/${PHONE_CELULAR}/smb_app_data`)) return json({ request_id: `REQ_${String(cuerpo.sync_type)}` });
    if (url.includes(`/${WABA_CENTRO}/message_templates`)) {
      return json({
        data: [
          { id: 't1', name: 'recordatorio_cita', language: 'es', category: 'UTILITY', status: 'APPROVED', components: [{ id: 'c1', type: 'BODY', text: 'Hola {{1}}', example: { body_text: [['Ana']] } }] },
          { id: 't2', name: 'en_revision', language: 'es', category: 'UTILITY', status: 'PENDING', components: [] },
          { id: 't3', name: 'codigo', language: 'es', category: 'AUTHENTICATION', status: 'APPROVED', components: [] },
          { id: 't4', name: 'ya_esta', language: 'es', category: 'UTILITY', status: 'APPROVED', components: [] },
        ],
      });
    }
    if (url.includes(`/${WABA_DOCTOR}/message_templates`)) {
      return metodo === 'GET' ? json({ data: [{ name: 'ya_esta', language: 'es' }] }) : json({ id: 'nueva', status: 'PENDING' });
    }
    if (falloDelDoctor && url.includes(`/${PHONE_CELULAR}/messages`)) {
      return json({ error: { message: `(#${falloDelDoctor}) no`, code: Number(falloDelDoctor) } }, 400);
    }
    salidas += 1;
    return json({ messages: [{ id: `wamid.SALIDA${salidas}` }] });
  }
  if (url.includes('api.groq.com') || url.includes('generativelanguage')) {
    return new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Hola, con gusto le ayudo.' }, finish_reason: 'stop' }] }),
      { status: 200 },
    );
  }
  return fetchDeVerdad(entrada as never, opciones);
}) as typeof fetch;

const token = jwt.sign({ sub: 'u_coex', role: 'ADMIN', email: 'a@b.co' }, 'prueba');
function pedido(url: string, opciones: { metodo?: string; cuerpo?: unknown } = {}) {
  return new NextRequest(new URL(url, 'http://localhost'), {
    method: opciones.metodo ?? 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(opciones.cuerpo ? { body: JSON.stringify(opciones.cuerpo) } : {}),
  });
}

function entregaDeMeta(cuerpo: unknown, secreto: string) {
  const texto = JSON.stringify(cuerpo);
  const firma = 'sha256=' + createHmac('sha256', secreto).update(texto, 'utf8').digest('hex');
  return new NextRequest(new URL('/api/whatsapp/webhook', 'http://localhost'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': firma },
    body: texto,
  });
}

function cambio(field: string, value: Record<string, unknown>) {
  return { object: 'whatsapp_business_account', entry: [{ id: WABA_DOCTOR, changes: [{ field, value: { messaging_product: 'whatsapp', ...value } }] }] };
}

const segundos = (d = new Date()) => String(Math.floor(d.getTime() / 1000));

async function limpiar() {
  await prisma.whatsappMessage.deleteMany({});
  await prisma.setting.deleteMany({ where: { OR: [{ key: { startsWith: 'wa:conexion:' } }, { key: { startsWith: 'wa:contactos:' } }] } });
  await prisma.professional.updateMany({ data: { whatsappPhoneId: null, whatsappNumber: null } });
  olvidarMedicos();
  olvidarConexiones();
}

async function main() {
  await limpiar();
  await prisma.professional.upsert({
    where: { id: 'prof_doctora' },
    create: { id: 'prof_doctora', slug: 'doctora', name: 'Dra. Prueba', label: 'Doctora', specialty: 'Capilar', isDefault: true, sortOrder: 1, capacity: 2, usesGoogleCalendar: true },
    update: { isDefault: true, active: true },
  });
  await prisma.professional.upsert({
    where: { id: 'prof_doctor' },
    create: { id: 'prof_doctor', slug: 'doctor', name: 'Dr. Prueba', label: 'Doctor', specialty: 'Estética', sortOrder: 2, capacity: 2, usesGoogleCalendar: true },
    update: { isDefault: false, active: true },
  });
  olvidarMedicos();

  console.log('\n— El cifrado del token');
  const cifrado = cifrar('TOKEN_SECRETO');
  ok(!cifrado.includes('TOKEN_SECRETO') && descifrar(cifrado) === 'TOKEN_SECRETO', 'se cifra y se descifra');
  ok(cifrar('x') !== cifrar('x'), 'el mismo texto no da el mismo resultado dos veces');
  const tocado = cifrado.slice(0, -2) + (cifrado.endsWith('A') ? 'BB' : 'AA');
  ok(descifrar(tocado) === null, 'un valor alterado no se descifra');

  console.log('\n— Sin la app de Solventra configurada');
  const sinApp = (await (await estadoCoexistencia(pedido('/api/medicos/whatsapp/coexistencia'), {} as never)).json()) as {
    disponible: boolean;
    faltan: string[];
  };
  ok(!sinApp.disponible && sinApp.faltan.includes('WHATSAPP_PROVEEDOR_APP_SECRET'), 'no se ofrece, y dice qué falta', JSON.stringify(sinApp.faltan));
  const sinAppPost = await conectar(pedido('/api/medicos/prof_doctor/whatsapp/coexistencia', { metodo: 'POST', cuerpo: { codigo: 'CODIGO_BUENO_123', wabaId: WABA_DOCTOR } }), {
    params: { id: 'prof_doctor' },
  });
  ok(sinAppPost.status === 503, 'y conectar sin configurar responde que falta configurar', String(sinAppPost.status));

  env.WHATSAPP_PROVEEDOR_APP_ID = '1088122540700843';
  env.WHATSAPP_PROVEEDOR_APP_SECRET = 'secreto-solventra';
  env.WHATSAPP_PROVEEDOR_CONFIG_ID = 'CONF_PRUEBA';
  const conApp = (await (await estadoCoexistencia(pedido('/api/medicos/whatsapp/coexistencia'), {} as never)).json()) as Record<string, unknown>;
  ok(conApp.disponible === true && conApp.appId === '1088122540700843' && conApp.configId === 'CONF_PRUEBA', 'con la app configurada se ofrece');
  ok(!JSON.stringify(conApp).includes('secreto-solventra'), 'el secreto de la app no sale al navegador');

  console.log('\n— Conectar');
  aMeta.length = 0;
  const malo = await conectar(pedido('/api/medicos/prof_doctor/whatsapp/coexistencia', { metodo: 'POST', cuerpo: { codigo: 'CODIGO_MALO_123', wabaId: WABA_DOCTOR } }), {
    params: { id: 'prof_doctor' },
  });
  ok(malo.status === 502, 'un código que Meta no acepta se rechaza', String(malo.status));
  ok((await prisma.professional.findUnique({ where: { id: 'prof_doctor' } }))?.whatsappPhoneId === null, 'y no se conecta nada');

  const doctora = await conectar(pedido('/api/medicos/prof_doctora/whatsapp/coexistencia', { metodo: 'POST', cuerpo: { codigo: 'CODIGO_BUENO_123', wabaId: WABA_DOCTOR } }), {
    params: { id: 'prof_doctora' },
  });
  ok(doctora.status === 200, 'la doctora también conecta el de su celular (28/12)', String(doctora.status));
  const doctoraDespues = await prisma.professional.findUnique({ where: { id: 'prof_doctora' } });
  ok(doctoraDespues?.whatsappPhoneId === PHONE_CELULAR, 'y queda como su línea');
  const ocupado = await conectar(pedido('/api/medicos/prof_doctor/whatsapp/coexistencia', { metodo: 'POST', cuerpo: { codigo: 'CODIGO_BUENO_123', wabaId: WABA_DOCTOR } }), {
    params: { id: 'prof_doctor' },
  });
  ok(ocupado.status === 409, 'ese mismo número no se le puede dar al doctor', String(ocupado.status));
  await limpiar();

  /* La ventana de Meta no siempre dice la cuenta: entonces sale del token (28/12). */
  const sinCuenta = () =>
    conectar(pedido('https://clinicalaser.vercel.app/api/medicos/prof_doctor/whatsapp/coexistencia', { metodo: 'POST', cuerpo: { codigo: 'CODIGO_BUENO_123', wabaId: null, phoneId: null } }), {
      params: { id: 'prof_doctor' },
    });
  otraEnCelular = true;
  ok((await sinCuenta()).status === 422, 'sin la cuenta y con dos números en celular, no adivina');
  otraEnCelular = false;
  aMeta.length = 0;
  ok((await sinCuenta()).status === 200, 'sin la cuenta, la saca del token y se conecta');
  ok((await prisma.professional.findUnique({ where: { id: 'prof_doctor' } }))?.whatsappPhoneId === PHONE_CELULAR, 'y escoge el número que sigue en el celular');
  ok(
    aMeta.some((l) => l.url.includes(`/${WABA_DOCTOR}/subscribed_apps`) && l.cuerpo.override_callback_uri === 'https://clinicalaser.vercel.app/api/whatsapp/webhook'),
    'y Meta manda lo suyo a la dirección desde la que se conectó',
  );
  await limpiar();

  aMeta.length = 0;
  const r = await conectar(pedido('/api/medicos/prof_doctor/whatsapp/coexistencia', { metodo: 'POST', cuerpo: { codigo: 'CODIGO_BUENO_123', wabaId: WABA_DOCTOR, phoneId: null } }), {
    params: { id: 'prof_doctor' },
  });
  const conectado = (await r.json()) as { ok?: boolean; numero?: string; conexion?: Record<string, unknown> };
  ok(r.status === 200 && conectado.ok === true, 'se conecta', JSON.stringify(conectado).slice(0, 300));
  ok(!JSON.stringify(conectado).includes('TOKEN_DEL_DOCTOR'), 'la respuesta no lleva el token');
  const doctor = await prisma.professional.findUnique({ where: { id: 'prof_doctor' } });
  ok(doctor?.whatsappPhoneId === PHONE_CELULAR && doctor.whatsappNumber === '573248558688', 'el número queda como la línea del doctor', `${doctor?.whatsappPhoneId} ${doctor?.whatsappNumber}`);
  const guardada = await prisma.setting.findUnique({ where: { key: `wa:conexion:${PHONE_CELULAR}` } });
  ok(Boolean(guardada) && !guardada!.value.includes('TOKEN_DEL_DOCTOR'), 'el token queda guardado CIFRADO');

  const canje = aMeta.find((l) => l.url.includes('/oauth/access_token'));
  ok(Boolean(canje && canje.url.includes('client_secret=secreto-solventra') && canje.url.includes('client_id=1088122540700843')), 'el código se cambia con la app de Solventra');
  const suscripcion = aMeta.find((l) => l.url.includes(`/${WABA_DOCTOR}/subscribed_apps`) && l.metodo === 'POST');
  ok(
    suscripcion?.cuerpo.override_callback_uri === 'https://clinilaser.vercel.app/api/whatsapp/webhook' &&
      suscripcion.cuerpo.verify_token === 'contrasena-del-webhook' &&
      suscripcion.auth === 'Bearer TOKEN_DEL_DOCTOR',
    'Meta manda lo del número a NUESTRO webhook',
    JSON.stringify(suscripcion?.cuerpo),
  );
  const sincros = aMeta.filter((l) => l.url.includes('/smb_app_data')).map((l) => l.cuerpo.sync_type);
  ok(sincros.includes('smb_app_state_sync') && sincros.includes('history'), 'se piden los contactos y el historial', JSON.stringify(sincros));
  ok(!aMeta.some((l) => l.url.includes('/register')), 'el número NO se vuelve a registrar (ya lo está en su celular)');
  const leidas = aMeta.find((l) => l.url.includes(`/${WABA_CENTRO}/message_templates`));
  ok(leidas?.auth === 'Bearer TOKEN_DEL_CENTRO', 'las plantillas del centro se leen con el token del centro');
  const copiadas = aMeta.filter((l) => l.url.includes(`/${WABA_DOCTOR}/message_templates`) && l.metodo === 'POST');
  ok(copiadas.length === 1 && copiadas[0].cuerpo.name === 'recordatorio_cita', 'se copia solo la aprobada que le falta (no la pendiente, ni la de código, ni la que ya tiene)', JSON.stringify(copiadas.map((c) => c.cuerpo.name)));
  ok(
    copiadas[0]?.auth === 'Bearer TOKEN_DEL_DOCTOR' && !JSON.stringify(copiadas[0]?.cuerpo).includes('"id"'),
    'se crea en su cuenta con su token y sin los identificadores de la original',
  );
  const vista = conectado.conexion as { plantillas?: { copiadas: number; yaEstaban: number }; contactos?: { requestId?: string } };
  ok(vista?.plantillas?.copiadas === 1 && vista.plantillas.yaEstaban === 1 && vista.contactos?.requestId === 'REQ_smb_app_state_sync', 'y queda anotado cómo fue');

  console.log('\n— Por dónde y con qué token sale');
  aMeta.length = 0;
  await conLinea(await lineaDelPhoneId(PHONE_CELULAR), () => sendText(PACIENTE, 'Hola desde la línea del doctor'));
  await conLinea(await lineaDelPhoneId('PHONE_DOCTORA'), () => sendText(PACIENTE, 'Hola desde la línea de la doctora'));
  const porElDoctor = aMeta.find((l) => l.url.includes(`/${PHONE_CELULAR}/messages`));
  const porLaDoctora = aMeta.find((l) => l.url.includes('/PHONE_DOCTORA/messages'));
  ok(porElDoctor?.auth === 'Bearer TOKEN_DEL_DOCTOR', 'por la línea del doctor sale con SU token');
  ok(porLaDoctora?.auth === 'Bearer TOKEN_DEL_CENTRO', 'por la de la doctora, con el del centro');

  console.log('\n— Sus plantillas todavía sin aprobar');
  for (const [codigo, porElCentro] of [['132001', true], ['131042', true], ['131000', false]] as const) {
    aMeta.length = 0;
    falloDelDoctor = codigo;
    const envio = await conLinea(await lineaDelPhoneId(PHONE_CELULAR), () => sendTemplate(PACIENTE, 'recordatorio_cita', ['Ana']));
    const centro = aMeta.filter((l) => l.url.includes('/PHONE_DOCTORA/messages'));
    ok(envio.sent === porElCentro && centro.length === (porElCentro ? 1 : 0), porElCentro ? `${codigo}: el recordatorio sale por el número del centro` : `${codigo}: con otro fallo no se repite`, JSON.stringify([envio.reason, centro.length]));
    if (porElCentro) ok(centro[0]?.auth === 'Bearer TOKEN_DEL_CENTRO', 'con el token del centro');
  }
  falloDelDoctor = '';

  console.log('\n— Recién conectado, el bot está apagado');
  aMeta.length = 0;
  const conBotApagado = {
    wamid: 'wamid.BOT_APAGADO',
    fromPhone: '573001118888',
    fromUserId: null,
    toPhoneId: PHONE_CELULAR,
    kind: 'text',
    body: 'Buenas, quiero una cita',
    profileName: 'Sin bot',
    sentAt: new Date(),
    raw: { type: 'text', text: { body: 'Buenas, quiero una cita' } },
  };
  await prisma.whatsappMessage.create({ data: conBotApagado });
  await atenderEntrantes([conBotApagado]);
  const sinContestar = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.BOT_APAGADO' } });
  ok(!aMeta.some((l) => l.url.includes('/messages')), 'no le escribe a nadie', JSON.stringify(aMeta.map((l) => l.url)));
  ok(Boolean(sinContestar?.needsHuman && sinContestar.handledAt && !sinContestar.replyText), 'el mensaje queda esperando a una persona');
  const encendido = await reintentar(
    pedido('/api/medicos/prof_doctor/whatsapp/coexistencia', { metodo: 'PATCH', cuerpo: { que: 'bot', encendido: true } }),
    { params: { id: 'prof_doctor' } } as never,
  );
  ok(encendido.status === 200, 'se enciende desde Configuración › Médicos', String(encendido.status));
  /* Lo que llegó con el bot apagado, y el historial del celular, no se contesta de golpe al encenderlo (29/12). */
  aMeta.length = 0;
  await prisma.whatsappMessage.update({ where: { wamid: 'wamid.BOT_APAGADO' }, data: { sentAt: new Date(Date.now() - 6 * 3_600_000) } });
  await atenderPendientes();
  await retomarLasQueEsperan();
  ok(!aMeta.some((l) => l.url.includes('/messages')), 'al encenderlo no les contesta a los chats de antes', JSON.stringify(aMeta.map((l) => l.url)));

  console.log('\n— Sin que el doctor haya contestado, el bot sí contesta (control)');
  aMeta.length = 0;
  const CONTROL = '573001119999';
  const sinEco = {
    wamid: 'wamid.CONTROL',
    fromPhone: CONTROL,
    fromUserId: null,
    toPhoneId: PHONE_CELULAR,
    kind: 'text',
    body: 'Buenas, ¿qué tratamientos tiene el doctor?',
    profileName: 'Control',
    sentAt: new Date(),
    raw: { type: 'text', text: { body: 'Buenas, ¿qué tratamientos tiene el doctor?' } },
  };
  await prisma.whatsappMessage.create({ data: sinEco });
  await atenderEntrantes([sinEco]);
  const respuesta = aMeta.find((l) => l.url.includes('/messages') && l.cuerpo.to === CONTROL);
  ok(Boolean(respuesta && respuesta.url.includes(`/${PHONE_CELULAR}/`) && respuesta.auth === 'Bearer TOKEN_DEL_DOCTOR'), 'el bot del doctor contesta por su número, con su token', JSON.stringify(aMeta.map((l) => l.url)));

  console.log('\n— Lo que el doctor escribe desde su celular');
  const eco = cambio('smb_message_echoes', {
    metadata: { display_phone_number: '573248558688', phone_number_id: PHONE_CELULAR },
    message_echoes: [{ from: '573248558688', to: PACIENTE, id: 'wamid.ECO1', timestamp: segundos(), type: 'text', text: { body: 'Hola, le respondo yo mismo' } }],
  });
  const falso = await webhook(entregaDeMeta(eco, 'secreto-de-otro'));
  ok(falso.status === 200 && !(await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.ECO1' } })), 'firmado con otro secreto no entra');
  const bueno = await webhook(entregaDeMeta(eco, 'secreto-solventra'));
  const filaEco = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.ECO1' } });
  ok(bueno.status === 200 && filaEco?.kind === 'panel' && filaEco.replyText === 'Hola, le respondo yo mismo', 'firmado por la app de Solventra entra, como respuesta de una persona', JSON.stringify(filaEco?.kind));
  ok((filaEco?.raw as { origen?: string } | null)?.origen === 'celular' && filaEco?.toPhoneId === PHONE_CELULAR && filaEco.fromPhone === PACIENTE, 'marcada como escrita desde el celular, en el chat del paciente con el doctor');
  await webhook(entregaDeMeta(eco, 'secreto-solventra'));
  ok((await prisma.whatsappMessage.count({ where: { wamid: 'wamid.ECO1' } })) === 1, 'si Meta lo reenvía no se duplica');

  aMeta.length = 0;
  const entrante = {
    wamid: 'wamid.DESPUES_DEL_ECO',
    fromPhone: PACIENTE,
    fromUserId: null,
    toPhoneId: PHONE_CELULAR,
    kind: 'text',
    body: 'Gracias doctor, ¿y el precio?',
    profileName: 'Paciente Prueba',
    sentAt: new Date(),
    raw: { type: 'text', text: { body: 'Gracias doctor, ¿y el precio?' } },
  };
  await prisma.whatsappMessage.create({ data: entrante });
  await atenderEntrantes([entrante]);
  ok(!aMeta.some((l) => l.url.includes('/messages') && l.cuerpo.to === PACIENTE), 'con el doctor atendiendo desde el celular, el bot no le contesta al paciente', JSON.stringify(aMeta.map((l) => l.url)));

  console.log('\n— Los contactos y el historial del celular');
  await webhook(
    entregaDeMeta(
      cambio('smb_app_state_sync', {
        metadata: { phone_number_id: PHONE_CELULAR },
        state_sync: [{ type: 'contact', action: 'add', contact: { full_name: 'María Contacto', first_name: 'María', phone_number: '+57 300 555 6677' }, metadata: { timestamp: segundos() } }],
      }),
      'secreto-solventra',
    ),
  );
  const ayer = new Date(Date.now() - 24 * 3_600_000);
  await webhook(
    entregaDeMeta(
      cambio('history', {
        metadata: { phone_number_id: PHONE_CELULAR },
        history: [
          {
            metadata: { phase: 0, chunk_order: 1, progress: 100 },
            threads: [
              {
                id: OTRO_PACIENTE,
                context: { wa_id: OTRO_PACIENTE },
                messages: [
                  { from: OTRO_PACIENTE, id: 'wamid.HIST1', timestamp: segundos(ayer), type: 'text', text: { body: 'Doctor, ¿tiene cita el sábado?' }, history_context: { status: 'READ' } },
                  { from: '573248558688', to: OTRO_PACIENTE, id: 'wamid.HIST2', timestamp: segundos(new Date(ayer.getTime() + 60_000)), type: 'text', text: { body: 'Sí, a las 10' }, history_context: { status: 'DELIVERED' } },
                  /* Como lo manda Meta en su guía: lo del médico, sin `to`. */
                  { from: '573248558688', id: 'wamid.HIST4', timestamp: segundos(new Date(ayer.getTime() + 180_000)), type: 'text', text: { body: 'Lo espero' }, history_context: { status: 'READ' } },
                  { from: OTRO_PACIENTE, id: 'wamid.HIST3', timestamp: segundos(new Date(ayer.getTime() + 120_000)), type: 'media_placeholder', history_context: { status: 'READ' } },
                ],
              },
            ],
          },
        ],
      }),
      'secreto-solventra',
    ),
  );
  const historial = await prisma.whatsappMessage.findMany({ where: { wamid: { startsWith: 'wamid.HIST' } }, orderBy: { sentAt: 'asc' } });
  ok(historial.length === 4, 'entran los cuatro mensajes del historial', String(historial.length));
  ok(historial[0]?.kind === 'importado' && historial[0].body === 'Doctor, ¿tiene cita el sábado?' && historial[0].profileName === 'María Contacto', 'lo del paciente, como historial y con el nombre de la agenda del doctor', `${historial[0]?.kind} ${historial[0]?.profileName}`);
  ok(historial[1]?.kind === 'importado-nuestro' && historial[1].replyText === 'Sí, a las 10', 'lo que contestó el doctor, como nuestro');
  ok(historial[3]?.kind === 'importado-nuestro' && historial[3].replyText === 'Lo espero', 'lo del doctor sin `to` también queda como nuestro', String(historial[3]?.kind));
  ok(Boolean(historial[2]?.body?.includes('foto')), 'un archivo sin texto deja una nota en vez de quedar en blanco', String(historial[2]?.body));
  ok(historial.every((h) => h.handledAt && !h.needsHuman && h.toPhoneId === PHONE_CELULAR), 'ya atendidos, sin pedir a nadie, en la línea del doctor');
  const estado = (await (await estadoCoexistencia(pedido('/api/medicos/whatsapp/coexistencia'), {} as never)).json()) as {
    conexiones: Record<string, { historial?: { progreso?: number; terminadaEn?: string }; contactos?: { terminadaEn?: string } }>;
  };
  const delDoctor = estado.conexiones.prof_doctor;
  ok(delDoctor?.historial?.progreso === 100 && Boolean(delDoctor.historial.terminadaEn) && Boolean(delDoctor.contactos?.terminadaEn), 'el panel sabe que llegaron los contactos y el historial completo');
  ok(!JSON.stringify(estado).includes('TOKEN_DEL_DOCTOR') && !JSON.stringify(estado).includes('"token"'), 'el estado no lleva el token');

  await webhook(
    entregaDeMeta(
      cambio('history', { metadata: { phone_number_id: PHONE_CELULAR }, history: [{ errors: [{ code: 2593109, title: 'History sync is turned off' }] }] }),
      'secreto-solventra',
    ),
  );
  olvidarConexiones();
  const conError = (await (await estadoCoexistencia(pedido('/api/medicos/whatsapp/coexistencia'), {} as never)).json()) as {
    conexiones: Record<string, { historial?: { error?: string } }>;
  };
  ok(/no aceptó compartir/.test(conError.conexiones.prof_doctor?.historial?.error ?? ''), 'si el doctor no comparte el historial, el panel lo dice');

  console.log('\n— De un número que no está conectado así');
  await webhook(
    entregaDeMeta(
      cambio('smb_message_echoes', {
        metadata: { phone_number_id: 'PHONE_DOCTORA' },
        message_echoes: [{ from: '573145105949', to: PACIENTE, id: 'wamid.ECO_RARO', timestamp: segundos(), type: 'text', text: { body: 'x' } }],
      }),
      'secreto-de-la-app',
    ),
  );
  ok(!(await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.ECO_RARO' } })), 'no se guarda');

  console.log('\n— Reintentar y quitar');
  aMeta.length = 0;
  const otraVez = await reintentar(pedido('/api/medicos/prof_doctor/whatsapp/coexistencia', { metodo: 'PATCH', cuerpo: { que: 'plantillas' } }), { params: { id: 'prof_doctor' } });
  ok(otraVez.status === 200 && aMeta.some((l) => l.url.includes(`/${WABA_DOCTOR}/message_templates`)), 'se pueden volver a copiar las plantillas');
  const cuentaPuesta = env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  (env as { WHATSAPP_BUSINESS_ACCOUNT_ID?: string }).WHATSAPP_BUSINESS_ACCOUNT_ID = undefined;
  ok((await cuentas()).join() === '1176124464827077', 'si el token del centro no dice su cuenta, se usa la del centro (29/12)');
  (env as { WHATSAPP_BUSINESS_ACCOUNT_ID?: string }).WHATSAPP_BUSINESS_ACCOUNT_ID = cuentaPuesta;
  aMeta.length = 0;
  const quitada = await quitarLinea(pedido('/api/medicos/prof_doctor/whatsapp', { metodo: 'DELETE' }), { params: { id: 'prof_doctor' } });
  ok(quitada.status === 200, 'se quita');
  ok(aMeta.some((l) => l.metodo === 'DELETE' && l.url.includes(`/${WABA_DOCTOR}/subscribed_apps`) && l.auth === 'Bearer TOKEN_DEL_DOCTOR'), 'Meta deja de mandarnos lo del número');
  ok(!(await prisma.setting.findUnique({ where: { key: `wa:conexion:${PHONE_CELULAR}` } })), 'y el token se borra');
  ok((await prisma.professional.findUnique({ where: { id: 'prof_doctor' } }))?.whatsappPhoneId === null, 'y el doctor vuelve a contestar por el de la doctora');

  await limpiar();
  console.log(malos ? `\n${malos} FALLA(S)` : '\nTodo bien.');
  await prisma.$disconnect();
  process.exit(malos ? 1 : 0);
}

main().catch(async (fallo) => {
  console.error(' FALLA', fallo);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
