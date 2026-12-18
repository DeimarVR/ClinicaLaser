import http from 'node:http';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { atenderEntrantes } from '../src/server/modules/bot/whatsapp.ts';
import { guardarArchivo, archivoDe } from '../src/server/modules/whatsapp/archivosDelChat.ts';
import { esIdCaducado } from '../src/server/modules/whatsapp/adjuntos.ts';
import { descargarDeMeta, esDeMeta } from '../src/server/services/whatsapp.ts';
import { sinNulos } from '../src/server/modules/whatsapp/webhook.service.ts';
import { guardarObjeto } from '../src/server/storage.ts';
import { GET as servir } from '../src/app/api/archivos/[...clave]/route.ts';
import { POST as pedirSubida } from '../src/app/api/uploads/route.ts';
import { POST as salir } from '../src/app/api/auth/logout/route.ts';
import { contextoDe, herramientaLlamada } from '../src/server/modules/bot/herramientas.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import { CLASE_DEL_PANEL } from '../src/lib/conversacionWhatsapp.ts';
import type { MensajeEntrante } from '../src/server/modules/whatsapp/webhook.service.ts';

/** 20/10: lo que encontró la revisión de seguridad. */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

/* ── S3 de mentira ── */
const objetos = new Map<string, { cuerpo: Buffer; tipo: string }>();
const s3 = http.createServer((req, res) => {
  const partes: Buffer[] = [];
  req.on('data', (c) => partes.push(c));
  req.on('end', () => {
    const ruta = decodeURIComponent((req.url ?? '').split('?')[0]);
    if (req.method === 'PUT') {
      objetos.set(ruta, { cuerpo: Buffer.concat(partes), tipo: String(req.headers['content-type'] ?? '') });
      res.writeHead(200, { ETag: '"x"' });
      res.end();
      return;
    }
    const o = objetos.get(ruta);
    if (!o) {
      res.writeHead(404, { 'Content-Type': 'application/xml' });
      res.end('<Error><Code>NoSuchKey</Code></Error>');
      return;
    }
    res.writeHead(200, { 'Content-Type': o.tipo, 'Content-Length': o.cuerpo.length });
    res.end(o.cuerpo);
  });
});
await new Promise<void>((r) => s3.listen(0, '127.0.0.1', () => r()));
process.env.S3_ENDPOINT = `http://127.0.0.1:${(s3.address() as { port: number }).port}`;
process.env.S3_BUCKET = 'cubo';
process.env.S3_ACCESS_KEY_ID = 'x';
process.env.S3_SECRET_ACCESS_KEY = 'y';
process.env.S3_REGION = 'auto';

env.WHATSAPP_API_VERSION = 'v21.0';
env.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.JWT_SECRET = 'prueba';
ponerWhatsappConfigurado(true);
(env as Record<string, unknown>).BOT_ESPERA_ANTES_DE_CONTESTAR_MS = 0;

let infoDeMeta: Record<string, unknown> = { url: 'https://lookaside.fbsbx.com/archivo', mime_type: 'text/html' };
const pedidas: string[] = [];
const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (url.includes('graph.facebook.com/v21.0/media-')) return new Response(JSON.stringify(infoDeMeta), { status: 200 });
  if (url.includes('lookaside.fbsbx.com') || url.includes('malo.example')) {
    pedidas.push(url);
    return new Response('<script>robar()</script>', { status: 200 });
  }
  if (url.includes('/messages')) return new Response(JSON.stringify({ messages: [{ id: 'wamid.x' }] }), { status: 200 });
  return fetchDeVerdad(entrada as never, opciones);
}) as typeof fetch;

await sembrar();
olvidar();
await prisma.setting.deleteMany({ where: { key: { startsWith: 'wa:' } } });

console.log('\n1) Un «comprobante» que es una página HTML');
{
  const g = await guardarArchivo({
    wamid: 'wamid.html.1',
    tipo: 'document',
    mediaId: 'media-html',
    contentType: 'text/html',
    nombre: 'comprobante.html',
    pie: null,
  });
  ok(g?.contentType === 'application/octet-stream', 'se guarda como binario, no como HTML', g?.contentType);
  ok(/\.bin$/.test(g?.ruta ?? ''), 'con extensión .bin', g?.ruta);

  // Lo que ya estuviera guardado como HTML (o subido antes del arreglo) tampoco se abre.
  await guardarObjeto('sitio/2026-10/aaaaaaaa.html', new TextEncoder().encode('<script>x</script>'), 'text/html');
  const r = await servir(new NextRequest('https://clinilaser.vercel.app/api/archivos/sitio/2026-10/aaaaaaaa.html'), {
    params: { clave: ['sitio', '2026-10', 'aaaaaaaa.html'] },
  });
  ok(r.headers.get('content-type') === 'application/octet-stream', 'un HTML se sirve como binario', String(r.headers.get('content-type')));
  ok(r.headers.get('content-disposition') === 'attachment', 'y se descarga, no se abre');
  ok(r.headers.get('x-content-type-options') === 'nosniff', 'con nosniff');

  await guardarObjeto('sitio/2026-10/bbbbbbbb.jpg', new TextEncoder().encode('jpg'), 'image/jpeg');
  const img = await servir(new NextRequest('https://clinilaser.vercel.app/api/archivos/sitio/2026-10/bbbbbbbb.jpg'), {
    params: { clave: ['sitio', '2026-10', 'bbbbbbbb.jpg'] },
  });
  ok(img.headers.get('content-type') === 'image/jpeg' && !img.headers.get('content-disposition'), 'una foto se sigue viendo en el navegador');

  // 22/10: una foto que el bucket guardó con tipo genérico se veía como descarga.
  for (const generico of ['binary/octet-stream', 'application/octet-stream', '']) {
    await guardarObjeto('sitio/2026-10/cccccccc.jpg', new TextEncoder().encode('jpg'), generico);
    const g2 = await servir(new NextRequest('https://clinilaser.vercel.app/api/archivos/sitio/2026-10/cccccccc.jpg'), {
      params: { clave: ['sitio', '2026-10', 'cccccccc.jpg'] },
    });
    ok(g2.headers.get('content-type') === 'image/jpeg' && !g2.headers.get('content-disposition'), `una .jpg guardada como «${generico || 'sin tipo'}» se ve como foto`, String(g2.headers.get('content-type')));
  }
}

console.log('\n2) Las descargas de Meta');
{
  infoDeMeta = { url: 'https://lookaside.fbsbx.com/archivo', mime_type: 'application/pdf', file_size: 90 * 1024 * 1024 };
  pedidas.length = 0;
  let error = '';
  await descargarDeMeta('media-grande').catch((e) => (error = String(e)));
  ok(/no se guarda/.test(error) && pedidas.length === 0, 'un archivo de 90 MB no se baja', error);

  infoDeMeta = { url: 'https://malo.example/robar', mime_type: 'image/jpeg' };
  error = '';
  await descargarDeMeta('media-raro').catch((e) => (error = String(e)));
  ok(/no es suya/.test(error) && pedidas.length === 0, 'el token no viaja a un servidor que no es de Meta', error);

  ok(esDeMeta('https://lookaside.fbsbx.com/x') && esDeMeta('https://mmg.whatsapp.net/x'), 'los de Meta sí');
  ok(!esDeMeta('http://lookaside.fbsbx.com/x') && !esDeMeta('https://fbsbx.com.malo.co/x'), 'sin https o con un dominio parecido, no');
}

console.log('\n3) El reintento de un archivo con id caducado');
ok(esIdCaducado('WhatsApp Cloud API: {"error":{"message":"Media upload error","code":131053}} (HTTP 400)'), '131053 sí');
ok(esIdCaducado('WhatsApp Cloud API: {"error":{"message":"(#100) Invalid parameter: media id","code":100}} (HTTP 400)'), '100 por el id del archivo sí');
ok(!esIdCaducado('WhatsApp Cloud API: {"error":{"message":"Re-engagement message","code":131047,"fbtrace_id":"Ab100"}} (HTTP 400)'), 'la ventana cerrada (con un «100» en el trace) no');
ok(!esIdCaducado('WhatsApp Cloud API: {"error":{"message":"(#100) Invalid parameter: to","code":100}} (HTTP 400)'), 'un 100 por otro parámetro no');

console.log('\n4) Un NUL en el texto');
{
  const limpio = sinNulos({ entry: [{ texto: 'hola\u0000mundo', lista: ['a\u0000'] }] });
  ok(limpio.entry[0].texto === 'holamundo' && limpio.entry[0].lista[0] === 'a', 'se quita de todos los textos');
}

console.log('\n5) Un comprobante mientras recepción atiende el chat');
{
  infoDeMeta = { url: 'https://lookaside.fbsbx.com/archivo', mime_type: 'image/jpeg' };
  const P = '573005550999';
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: P } });
  await prisma.whatsappMessage.create({
    data: { wamid: `wamid.panel.${Date.now()}`, toPhoneId: '1344313322100989', fromPhone: P, kind: CLASE_DEL_PANEL, body: 'Envíenos el comprobante', sentAt: new Date(Date.now() - 60_000), raw: {} as never },
  });
  const m: MensajeEntrante = {
    wamid: `wamid.comprobante.${Date.now()}`,
    toPhoneId: '1344313322100989',
    fromPhone: P,
    kind: 'image',
    body: null,
    profileName: 'Pilar',
    sentAt: new Date(),
    raw: { image: { id: 'media-comprobante', mime_type: 'image/jpeg' } } as never,
  };
  ok(Boolean(archivoDe(m)), 'es un archivo');
  await prisma.whatsappMessage.create({ data: m });
  await atenderEntrantes([m]);
  ok(Boolean(await prisma.setting.findUnique({ where: { key: `wa:archivo:${m.wamid}` } })), 'se guarda aunque alguien esté atendiendo');
}

console.log('\n6) Las subidas desde el panel');
{
  const recepcion = await prisma.user.upsert({
    where: { email: 'recepcion.seguridad@prueba.co' },
    update: {},
    create: { email: 'recepcion.seguridad@prueba.co', passwordHash: 'x', fullName: 'Recepción', role: 'RECEPCION' },
  });
  const token = jwt.sign({ sub: recepcion.id, email: recepcion.email, role: recepcion.role, fullName: recepcion.fullName }, 'prueba', { expiresIn: '1h' });
  const pedir = (cuerpo: unknown) =>
    pedirSubida(
      new NextRequest('https://clinilaser.vercel.app/api/uploads', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(cuerpo),
      }),
      { params: {} } as never,
    );
  const aWa = await pedir({ carpeta: 'whatsapp', contentType: 'image/jpeg', size: 100 });
  ok(aWa.status >= 400, 'a whatsapp/ no se sube desde el panel', String(aWa.status));
  const aSitio = await pedir({ carpeta: 'sitio', contentType: 'image/jpeg', size: 100 });
  ok(aSitio.status === 403, 'recepción no sube a la carpeta pública del sitio', String(aSitio.status));
  const grande = await pedir({ carpeta: 'preguntas', contentType: 'image/png', size: 8 * 1024 * 1024 });
  ok(grande.status >= 400, 'una imagen de 8 MB para el bot se rechaza (WhatsApp no la manda)', String(grande.status));
  const buena = await pedir({ carpeta: 'sesiones', contentType: 'image/jpeg', size: 1234 });
  const datos = (await buena.json()) as { urlDeSubida?: string };
  ok(buena.status === 200, 'una foto de sesión sí', String(buena.status));
  // 22/10: con el tamaño dentro de la firma, el bucket de Railway rechazó todas las subidas (403).
  ok(Boolean(datos.urlDeSubida) && !/content-length/i.test(decodeURIComponent(datos.urlDeSubida ?? '')), 'y la firma NO lleva el tamaño (el bucket la rechazaba)', datos.urlDeSubida?.slice(0, 60));
  const enorme = await pedir({ carpeta: 'sesiones', contentType: 'image/jpeg', size: 40 * 1024 * 1024 });
  ok(enorme.status >= 400, 'una foto de 40 MB se rechaza antes de firmar', String(enorme.status));
}

console.log('\n7) Cerrar sesión borra la cookie de los archivos');
{
  const r = salir();
  const galleta = r.headers.get('set-cookie') ?? '';
  ok(/token=;/.test(galleta) && /Max-Age=0/i.test(galleta) && /HttpOnly/i.test(galleta), 'la cookie sale vacía y caducada', galleta);
}

console.log('\n8) La cita de otra persona, desde un número que tiene la suya');
{
  const DORADO = '573007770111';
  const ZENON = '573007770222';
  const s = await prisma.service.findFirst({ where: { active: true } });
  await prisma.appointment.deleteMany({ where: { contactPhone: { in: [DORADO, ZENON] } } });
  await prisma.patient.deleteMany({ where: { fullName: { in: ['dorado perez seguridad', 'zenon lopez seguridad'] } } });
  const dorado = await prisma.patient.create({ data: { fullName: 'dorado perez seguridad', documentId: '1085000111', phone: DORADO, active: true, publicToken: `pt-${Date.now()}` } });
  const crear = (tel: string, nombre: string, horas: number, pacienteId?: string) =>
    prisma.appointment.create({
      data: {
        serviceId: s!.id,
        patientId: pacienteId ?? null,
        contactName: nombre,
        contactPhone: tel,
        startsAt: new Date(Date.now() + horas * 3600_000),
        endsAt: new Date(Date.now() + horas * 3600_000 + 1800_000),
        status: 'PENDIENTE',
        manageToken: `tok-${Math.random().toString(36).slice(2, 12)}`,
        source: 'WHATSAPP',
      },
    });
  const deJuan = await crear(DORADO, 'dorado perez seguridad', 50, dorado.id);
  await crear(ZENON, 'zenon lopez seguridad', 74);
  const cancelar = herramientaLlamada('cancelar_cita')!;
  const ctx = await contextoDe('whatsapp', ZENON, 'Zenon');
  const r = await cancelar.ejecutar({ nombre: 'dorado perez seguridad' }, ctx);
  ok(/c[ée]dula/i.test(r.paraElModelo), '⚠ pide la cédula para tocar la de Dorado', r.paraElModelo.slice(0, 120));
  const fecha = deJuan.startsAt.getDate();
  ok(!new RegExp(`\\b${fecha}\\b`).test(r.paraElModelo) || /c[ée]dula/i.test(r.paraElModelo) && !/Tiene/.test(r.paraElModelo), '⚠ y no dice cuándo es su cita', r.paraElModelo.slice(0, 120));
  const sigue = await prisma.appointment.findUnique({ where: { id: deJuan.id } });
  ok(sigue?.status === 'PENDIENTE', 'la cita de Dorado sigue en pie');

  const conCedula = await cancelar.ejecutar({ nombre: 'dorado perez seguridad', cedula: '1085000111' }, ctx);
  ok(!/c[ée]dula/i.test(conCedula.paraElModelo.slice(0, 40)) && /cancel|Tiene|cita/i.test(conCedula.paraElModelo), 'con la cédula de Dorado sí la encuentra', conCedula.paraElModelo.slice(0, 120));

  const suya = await cancelar.ejecutar({}, ctx);
  ok(/zenon|cancel/i.test(suya.paraElModelo) && !/c[ée]dula completo/i.test(suya.paraElModelo), 'su propia cita, sin nombre, sigue igual de fácil', suya.paraElModelo.slice(0, 120));
  await prisma.appointment.deleteMany({ where: { contactPhone: { in: [DORADO, ZENON] } } });
}

s3.close();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
