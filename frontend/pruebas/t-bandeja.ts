import jwt from 'jsonwebtoken';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import {
  CLASE_DEL_PANEL,
  FORMA_DE_CLAVE_DE_CONVERSACION,
  calcularVentana,
  telefonoDeLaConversacion,
} from '../src/lib/conversacionWhatsapp.ts';
import {
  GET as leerHilo,
  PATCH as marcarHilo,
  POST as contestar,
} from '../src/app/api/whatsapp/conversaciones/[telefono]/route.ts';
import { GET as listar } from '../src/app/api/whatsapp/conversaciones/route.ts';
import { NextRequest } from 'next/server';

/**
 * La bandeja de WhatsApp: el bug del BSUID y el contestar desde el panel.
 *
 * Todo pasa por las RUTAS DE VERDAD y contra la base de VERDAD. Lo único
 * doblado es `fetch`, para no llamar a Meta.
 */

let malos = 0;
let total = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) {
    malos += 1;
    fallos.push(texto + (extra ? ` — ${extra}` : ''));
  }
}

/* ── Entorno ────────────────────────────────────────────────────────── */

env.WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.WHATSAPP_API_VERSION = 'v26.0';
env.JWT_SECRET = 'prueba';
env.JWT_EXPIRES_IN = '7d';

const TELEFONO = '573001112233';
const BSUID = 'CO.1145287538227545';
const NUESTRO_NUMERO = '1317116364824953';

const HORA = 60 * 60_000;

/** Lo que Meta devolvió y lo que se le mandó, para poder mirarlo. */
let enviados: Array<{ url: string; cuerpo: Record<string, unknown> }> = [];
let respuestaDeMeta: () => Response = () =>
  new Response(JSON.stringify({ messages: [{ id: 'wamid.SALIDA' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  enviados.push({ url: String(url), cuerpo: JSON.parse(String(init?.body ?? '{}')) });
  return respuestaDeMeta();
}) as typeof fetch;

ponerWhatsappConfigurado(true);

/* ── Sesión ─────────────────────────────────────────────────────────── */

const usuario = await prisma.user.upsert({
  where: { email: 'recepcion.bandeja@prueba.co' },
  update: { fullName: 'Paredes Recepción' },
  create: {
    email: 'recepcion.bandeja@prueba.co',
    passwordHash: 'x',
    fullName: 'Paredes Recepción',
    role: 'RECEPCION',
  },
});

const TOKEN = jwt.sign(
  { sub: usuario.id, email: usuario.email, role: usuario.role, fullName: usuario.fullName },
  'prueba',
  { expiresIn: '7d' },
);

function pedir(
  clave: string,
  { metodo = 'GET', cuerpo, conSesion = true }: { metodo?: string; cuerpo?: unknown; conSesion?: boolean } = {},
) {
  return new NextRequest(
    `https://clinilaser.vercel.app/api/whatsapp/conversaciones/${encodeURIComponent(clave)}`,
    {
      method: metodo,
      headers: {
        'content-type': 'application/json',
        ...(conSesion ? { authorization: `Bearer ${TOKEN}` } : {}),
      },
      ...(cuerpo !== undefined ? { body: JSON.stringify(cuerpo) } : {}),
    },
  );
}

async function llamar(
  manejador: (req: never, ctx: never) => Promise<Response>,
  clave: string,
  opciones?: { metodo?: string; cuerpo?: unknown; conSesion?: boolean },
) {
  const r = await manejador(
    pedir(clave, opciones) as never,
    { params: { telefono: clave } } as never,
  );
  return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
}

async function listaDe(consulta = '') {
  const r = await listar(
    new NextRequest(`https://clinilaser.vercel.app/api/whatsapp/conversaciones?${consulta}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    }) as never,
    {} as never,
  );
  return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
}

/* ── Semilla ────────────────────────────────────────────────────────── */

interface Semilla {
  wamid: string;
  clave: string;
  bsuid: string | null;
  texto: string | null;
  haceHoras: number;
  escalado?: boolean;
  respuesta?: string | null;
}

async function sembrar(filas: Semilla[]) {
  for (const fila of filas) {
    await prisma.whatsappMessage.create({
      data: {
        wamid: fila.wamid,
        fromPhone: fila.clave,
        fromUserId: fila.bsuid,
        toPhoneId: NUESTRO_NUMERO,
        kind: 'text',
        body: fila.texto,
        profileName: fila.clave === BSUID ? 'Deimar' : 'Pilar Valentín',
        sentAt: new Date(Date.now() - fila.haceHoras * HORA),
        raw: { prueba: true },
        handledAt: new Date(),
        replyText: fila.respuesta ?? null,
        needsHuman: fila.escalado ?? false,
        needsHumanReason: fila.escalado ? 'Quiere agendar y no hay huecos esta semana.' : null,
      },
    });
  }
}

async function limpiar() {
  await prisma.whatsappMessage.deleteMany({});
  enviados = [];
}

/* ════════════════════════════════════════════════════════════════════
 * 1. Las reglas puras: distinguir un BSUID de un teléfono
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 1. Teléfono o BSUID ───');

ok(
  telefonoDeLaConversacion(TELEFONO, 'CO.999888777') === TELEFONO,
  'con teléfono y BSUID distintos, el teléfono es el teléfono',
);
ok(
  telefonoDeLaConversacion(BSUID, BSUID) === null,
  'fromPhone === fromUserId ⇒ NO hay teléfono (la regla del schema)',
);
ok(
  telefonoDeLaConversacion(BSUID, null) === null,
  'fila vieja sin fromUserId: la forma del valor lo delata igual',
);
ok(
  telefonoDeLaConversacion(TELEFONO, null) === TELEFONO,
  'fila vieja con teléfono sigue siendo un teléfono',
);
ok(
  telefonoDeLaConversacion('1145287538227545', '1145287538227545') === null,
  'si la clave coincide con el BSUID se cree a la regla, no a la forma',
);

ok(FORMA_DE_CLAVE_DE_CONVERSACION.test(TELEFONO), 'un teléfono es una clave válida');
ok(FORMA_DE_CLAVE_DE_CONVERSACION.test(BSUID), 'un BSUID TAMBIÉN es una clave válida (el bug)');
ok(
  FORMA_DE_CLAVE_DE_CONVERSACION.test('CO.13491208655302741918'),
  'el BSUID largo de Meta también',
);
ok(!FORMA_DE_CLAVE_DE_CONVERSACION.test('../../etc/passwd'), 'una ruta no es una clave');
ok(!FORMA_DE_CLAVE_DE_CONVERSACION.test("57300' OR 1=1"), 'ni algo con comillas');
ok(!FORMA_DE_CLAVE_DE_CONVERSACION.test(''), 'ni la cadena vacía');

/* ── La ventana ─────────────────────────────────────────────────────── */

console.log('\n─── 2. La ventana de 24 h ───');
{
  const ahora = new Date('2026-10-07T12:00:00Z');
  const hace23 = new Date(ahora.getTime() - 23 * HORA);
  const hace25 = new Date(ahora.getTime() - 25 * HORA);

  ok(calcularVentana(hace23, ahora).abierta, 'a las 23 h la ventana está abierta (por los pelos)');
  ok(!calcularVentana(hace25, ahora).abierta, 'a las 25 h está cerrada');
  ok(
    !calcularVentana(new Date(ahora.getTime() - 24 * HORA), ahora).abierta,
    'a las 24 h exactas está cerrada: el límite no se incluye',
  );
  ok(!calcularVentana(null, ahora).abierta, 'sin ningún mensaje del paciente no hay ventana');
  ok(
    calcularVentana(hace23, ahora).cierraEn instanceof Date,
    'y se dice cuándo se cierra, para poder enseñarlo',
  );
  ok(
    new Date(String(calcularVentana(hace23, ahora).cierraEn)).getTime() ===
      hace23.getTime() + 24 * HORA,
    'el cierre son 24 h después del último mensaje del paciente',
  );
}

/* ════════════════════════════════════════════════════════════════════
 * 3. El hilo: lo que ve la pantalla
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 3. Abrir el hilo de una conversación CON teléfono ───');
await limpiar();
await sembrar([
  { wamid: 'w.tel.1', clave: TELEFONO, bsuid: 'CO.999888777', texto: 'Hola', haceHoras: 3 },
  {
    wamid: 'w.tel.2',
    clave: TELEFONO,
    bsuid: 'CO.999888777',
    texto: '¿Cuánto vale la valoración?',
    haceHoras: 2,
    escalado: true,
    respuesta: 'Te paso con una persona del centro.',
  },
]);
{
  const { estado, cuerpo } = await llamar(leerHilo as never, TELEFONO);
  ok(estado === 200, 'la ruta contesta 200', String(estado));
  ok(cuerpo.telefono === TELEFONO, 'la clave es el teléfono', String(cuerpo.telefono));
  ok(cuerpo.telefonoReal === TELEFONO, 'y telefonoReal también', String(cuerpo.telefonoReal));
  ok(cuerpo.esBsuid === false, 'esBsuid es falso');
  ok(cuerpo.pendiente === true, 'la conversación está pendiente');
  const ventana = cuerpo.ventana as Record<string, unknown>;
  ok(ventana?.abierta === true, 'con el último mensaje de hace 2 h la ventana está abierta');
  ok(Boolean(ventana?.cierraEn), 'y viene la hora de cierre');
  const mensajes = cuerpo.mensajes as Array<Record<string, unknown>>;
  ok(mensajes.length === 2, 'vienen los dos mensajes', String(mensajes.length));
  ok(mensajes[0]?.delPanel === false, 'ninguno es del panel todavía');
}

console.log('\n─── 4. EL BUG: abrir el hilo de una conversación SOLO con BSUID ───');
await limpiar();
await sembrar([
  { wamid: 'w.bs.1', clave: BSUID, bsuid: BSUID, texto: 'Buenas, quiero información', haceHoras: 2, escalado: true },
]);
{
  const { estado, cuerpo } = await llamar(leerHilo as never, BSUID);
  ok(estado === 200, 'ya NO contesta 422: el hilo se puede abrir', `HTTP ${estado}`);
  ok(cuerpo.telefono === BSUID, 'la clave es el BSUID', String(cuerpo.telefono));
  ok(cuerpo.telefonoReal === null, 'y telefonoReal es null: no se inventa un teléfono');
  ok(cuerpo.esBsuid === true, 'la pantalla recibe esBsuid = true');
  ok(cuerpo.nombre === 'Deimar', 'el nombre del perfil es lo que hay para identificarlo');
  ok(
    !JSON.stringify(cuerpo).includes('wa.me'),
    'y en toda la respuesta no aparece NINGÚN enlace wa.me',
  );
  ok(
    !JSON.stringify(cuerpo).includes('+1145287538227545'),
    'ni el teléfono falso que salía antes',
  );
}

console.log('\n─── 5. EL BUG: marcar como atendida una conversación con BSUID ───');
{
  const { estado, cuerpo } = await llamar(marcarHilo as never, BSUID, {
    metodo: 'PATCH',
    cuerpo: { atendida: true },
  });
  ok(estado === 200, '«Ya la atendí» ya no muere con un error de validación', `HTTP ${estado}`);
  ok(cuerpo.marcados === 1, 'se marcó el mensaje escalado', String(cuerpo.marcados));
  ok(cuerpo.atendidaPor === 'Paredes Recepción', 'con el nombre de quien lo hizo');
}
{
  const { cuerpo } = await llamar(marcarHilo as never, BSUID, {
    metodo: 'PATCH',
    cuerpo: { atendida: true },
  });
  ok(cuerpo.yaEstaba === true, 'pedirlo otra vez dice que ya estaba, sin pisar la firma');
}

console.log('\n─── 6. La lista no enseña teléfonos falsos ───');
await limpiar();
await sembrar([
  { wamid: 'w.l.1', clave: TELEFONO, bsuid: 'CO.999888777', texto: 'Hola', haceHoras: 4, escalado: true },
  { wamid: 'w.l.2', clave: BSUID, bsuid: BSUID, texto: 'Buenas', haceHoras: 1, escalado: true },
]);
{
  const { estado, cuerpo } = await listaDe('take=30');
  const items = cuerpo.items as Array<Record<string, unknown>>;
  ok(estado === 200, 'la lista contesta 200', String(estado));
  ok(items.length === 2, 'salen las dos conversaciones', String(items.length));

  const conBsuid = items.find((i) => i.telefono === BSUID);
  const conTelefono = items.find((i) => i.telefono === TELEFONO);
  ok(Boolean(conBsuid), 'la conversación del BSUID está en la lista');
  ok(conBsuid?.telefonoReal === null, 'y viene SIN telefonoReal');
  ok(conTelefono?.telefonoReal === TELEFONO, 'la del teléfono sí trae el número');
  ok(conBsuid?.nombre === 'Deimar', 'con el nombre del perfil para reconocerlo');
  ok(cuerpo.sinAtender === 2, 'las dos cuentan como pendientes', String(cuerpo.sinAtender));
  ok(
    !JSON.stringify(cuerpo).includes('wa.me'),
    'la lista tampoco trae ningún enlace wa.me',
  );
}

/* ════════════════════════════════════════════════════════════════════
 * 7. Contestar desde el panel
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 7. Sin sesión no se contesta ───');
{
  const { estado, cuerpo } = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'Hola' },
    conSesion: false,
  });
  ok(estado === 401, 'POST sin sesión da 401', `HTTP ${estado}`);
  ok(enviados.length === 0, 'y no se llama a Meta');
  const { estado: e2 } = await llamar(leerHilo as never, TELEFONO, { conSesion: false });
  ok(e2 === 401, 'GET sin sesión también da 401', `HTTP ${e2}`);
  const { estado: e3 } = await llamar(marcarHilo as never, TELEFONO, {
    metodo: 'PATCH',
    cuerpo: { atendida: true },
    conSesion: false,
  });
  ok(e3 === 401, 'PATCH sin sesión también', `HTTP ${e3}`);
}

console.log('\n─── 8. Conversación CON teléfono → se manda por «to» ───');
await limpiar();
await sembrar([
  { wamid: 'w.e.1', clave: TELEFONO, bsuid: 'CO.999888777', texto: '¿El viernes hay cupo?', haceHoras: 2, escalado: true },
]);
{
  enviados = [];
  const { estado, cuerpo } = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'Sí, el viernes a las 3 pm. ¿Le va bien?' },
  });
  ok(estado === 200, 'el envío sale', `HTTP ${estado} ${JSON.stringify(cuerpo).slice(0, 160)}`);
  ok(cuerpo.enviado === true, 'y se dice que se envió');
  ok(enviados.length === 1, 'se llamó a Meta una vez', String(enviados.length));
  const c = enviados[0]?.cuerpo ?? {};
  ok(c.to === TELEFONO, 'el teléfono va en «to»', String(c.to));
  ok(!('recipient' in c), 'y NO se manda «recipient»', JSON.stringify(Object.keys(c)));
  ok(c.type === 'text', 'como mensaje de texto libre');
  ok(
    (c.text as Record<string, unknown>)?.body === 'Sí, el viernes a las 3 pm. ¿Le va bien?',
    'con el texto que escribió la persona',
  );
  ok(enviados[0]?.url.includes(`/${NUESTRO_NUMERO}/messages`), 'desde el número del centro');
}

console.log('\n─── 9. El mensaje queda guardado y la conversación deja de estar pendiente ───');
{
  const { cuerpo } = await llamar(leerHilo as never, TELEFONO);
  const mensajes = cuerpo.mensajes as Array<Record<string, unknown>>;
  ok(mensajes.length === 2, 'el hilo tiene ahora dos entradas', String(mensajes.length));

  const salida = mensajes.find((m) => m.delPanel === true);
  ok(Boolean(salida), 'una de ellas es la que escribió recepción');
  ok(
    salida?.respuesta === 'Sí, el viernes a las 3 pm. ¿Le va bien?',
    'con el texto completo',
    String(salida?.respuesta),
  );
  ok(salida?.texto === null, 'y sin «texto» de paciente: nadie dijo eso');
  ok(salida?.atendidoPor === 'Paredes Recepción', 'queda registrado QUIÉN contestó');
  ok(cuerpo.pendiente === false, 'y la conversación ya NO está pendiente, sin tocar otro botón');

  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.SALIDA' } });
  ok(Boolean(fila), 'la fila existe en la base con el wamid que dio Meta');
  ok(fila?.kind === CLASE_DEL_PANEL, 'marcada como del panel', String(fila?.kind));
  ok(fila?.humanHandledById === usuario.id, 'firmada por el usuario del panel');
  ok(fila?.handledAt !== null, 'con handledAt puesto, para que el bot no la recoja');
  ok(fila?.needsHuman === false, 'y sin needsHuman');
  ok(
    (fila?.raw as Record<string, unknown>)?.origen === 'panel',
    'y el «raw» dice de dónde salió',
  );
}
{
  const { cuerpo } = await listaDe('take=30');
  const items = cuerpo.items as Array<Record<string, unknown>>;
  const fila = items.find((i) => i.telefono === TELEFONO);
  ok(fila?.pendiente === false, 'en la lista tampoco sale como pendiente');
  ok(
    fila?.texto === '¿El viernes hay cupo?',
    'y el resumen sigue enseñando lo que dijo el PACIENTE, no la fila del panel',
    String(fila?.texto),
  );
  ok(fila?.tipo === 'text', 'con su tipo real y no «panel»', String(fila?.tipo));
  ok(fila?.respuestaDelPanel === true, 'la última respuesta se marca como del mostrador');
  ok(cuerpo.sinAtender === 0, 'y el contador de pendientes baja a cero', String(cuerpo.sinAtender));
}

console.log('\n─── 10. Conversación SOLO con BSUID → se manda por «recipient» ───');
await limpiar();
await sembrar([
  { wamid: 'w.b.1', clave: BSUID, bsuid: BSUID, texto: 'Quiero saber precios', haceHoras: 5, escalado: true },
]);
{
  enviados = [];
  respuestaDeMeta = () =>
    new Response(JSON.stringify({ messages: [{ id: 'wamid.SALIDA_BSUID' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  const { estado, cuerpo } = await llamar(contestar as never, BSUID, {
    metodo: 'POST',
    cuerpo: { texto: 'La valoración vale 80.000 e incluye el diagnóstico.' },
  });
  ok(estado === 200, 'se puede contestar a un paciente sin teléfono', `HTTP ${estado}`);
  const c = enviados[0]?.cuerpo ?? {};
  ok(c.recipient === BSUID, 'el BSUID va en «recipient»', String(c.recipient));
  ok(!('to' in c), 'y NO en «to» (ahí Meta lo rechaza)', JSON.stringify(Object.keys(c)));
  ok(c.recipient_type === 'individual', '«recipient_type» sigue siendo individual');
  ok(
    !JSON.stringify(cuerpo).includes('wa.me'),
    'y la respuesta no trae ningún enlace wa.me',
  );
}
{
  const { cuerpo } = await leerHilo(
    pedir(BSUID) as never,
    { params: { telefono: BSUID } } as never,
  ).then(async (r) => ({ cuerpo: (await r.json()) as Record<string, unknown> }));
  const mensajes = cuerpo.mensajes as Array<Record<string, unknown>>;
  const salida = mensajes.find((m) => m.delPanel === true);
  ok(Boolean(salida), 'la respuesta queda en el hilo del BSUID');
  ok(cuerpo.pendiente === false, 'y la conversación queda atendida');
  ok(cuerpo.telefonoReal === null, 'sin inventarle un teléfono por el camino');

  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.SALIDA_BSUID' } });
  ok(
    fila?.fromUserId === BSUID && fila?.fromPhone === BSUID,
    'la fila del panel conserva fromPhone === fromUserId: la regla sigue valiendo',
  );
}

console.log('\n─── 11. Ventana cerrada (último mensaje hace 25 h) → no se envía ───');
await limpiar();
await sembrar([
  { wamid: 'w.v25', clave: TELEFONO, bsuid: 'CO.999888777', texto: 'Hola?', haceHoras: 25, escalado: true },
]);
{
  const { cuerpo: hilo } = await llamar(leerHilo as never, TELEFONO);
  const ventana = hilo.ventana as Record<string, unknown>;
  ok(ventana?.abierta === false, 'el hilo dice que la ventana está cerrada');

  enviados = [];
  const { estado, cuerpo } = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'Buenas, le escribimos del centro' },
  });
  ok(estado === 422, 'el envío se rechaza con 422', `HTTP ${estado}`);
  ok(enviados.length === 0, 'y NO se gasta una llamada a Meta');
  ok(
    String(cuerpo.message).includes('24 horas'),
    'el mensaje explica la ventana de 24 h',
    String(cuerpo.message).slice(0, 80),
  );
  ok(
    String(cuerpo.message).includes('plantilla'),
    'y dice que hace falta una plantilla aprobada',
  );
  ok(
    String(cuerpo.message).includes('confirmacion_cita'),
    'nombrando las que están en revisión',
  );
  const fila = await prisma.whatsappMessage.findFirst({ where: { kind: CLASE_DEL_PANEL } });
  ok(fila === null, 'no queda ninguna fila como si se hubiera enviado');
  const pendiente = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(pendiente === 1, 'y la conversación sigue pendiente, a la vista', String(pendiente));
}

console.log('\n─── 12. Ventana abierta por los pelos (23 h) → sí se envía ───');
await limpiar();
await sembrar([
  { wamid: 'w.v23', clave: TELEFONO, bsuid: 'CO.999888777', texto: 'Hola?', haceHoras: 23, escalado: true },
]);
{
  enviados = [];
  respuestaDeMeta = () =>
    new Response(JSON.stringify({ messages: [{ id: 'wamid.PELOS' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const { estado } = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'Perdón la demora, ya le respondo' },
  });
  ok(estado === 200, 'a las 23 h todavía se puede', `HTTP ${estado}`);
  ok(enviados.length === 1, 'y se llama a Meta');
}

console.log('\n─── 13. Nuestra respuesta NO reabre la ventana de Meta ───');
{
  /*
   * La fila del panel que se acaba de crear es de AHORA. Si el cálculo mirara
   * el `sentAt` más nuevo sin distinguir, la ventana diría «abierta 24 h más»
   * para siempre: bastaría una respuesta nuestra al filo de las 24 h para
   * mantenerla abierta indefinidamente.
   */
  await prisma.whatsappMessage.updateMany({
    where: { wamid: 'w.v23' },
    data: { sentAt: new Date(Date.now() - 25 * HORA) },
  });
  const { cuerpo } = await llamar(leerHilo as never, TELEFONO);
  const ventana = cuerpo.ventana as Record<string, unknown>;
  ok(
    ventana?.abierta === false,
    'con el mensaje del paciente a 25 h, la ventana está cerrada aunque acabemos de escribir',
  );
  ok(
    new Date(String(ventana?.ultimoDelPacienteEn)).getTime() < Date.now() - 24 * HORA,
    'porque el reloj arranca en el último mensaje DEL PACIENTE',
  );

  enviados = [];
  const { estado } = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'Otra vez' },
  });
  ok(estado === 422, 'y un segundo envío ya se rechaza', `HTTP ${estado}`);
  ok(enviados.length === 0, 'sin llamar a Meta');
}

console.log('\n─── 14. Meta devuelve error → se ve el error y no se marca nada ───');
await limpiar();
await sembrar([
  { wamid: 'w.err', clave: TELEFONO, bsuid: 'CO.999888777', texto: 'Hola', haceHoras: 1, escalado: true },
]);
{
  enviados = [];
  respuestaDeMeta = () =>
    new Response(
      JSON.stringify({
        error: { message: 'Error validating access token: Session has expired', code: 190 },
      }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    );

  const { estado, cuerpo } = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'Le confirmo la cita' },
  });
  ok(estado === 502, 'el fallo de Meta se devuelve como 502, no como 200', `HTTP ${estado}`);
  ok(
    String(cuerpo.message).includes('Session has expired'),
    'y con el motivo DE META tal cual, que es el que dice qué arreglar',
    String(cuerpo.message).slice(0, 110),
  );
  ok(enviados.length === 1, 'se intentó de verdad', String(enviados.length));

  const guardada = await prisma.whatsappMessage.count({ where: { kind: CLASE_DEL_PANEL } });
  ok(guardada === 0, 'NO queda ninguna fila como si se hubiera enviado', String(guardada));

  const pendiente = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(pendiente === 1, 'y la conversación sigue pendiente', String(pendiente));

  const { cuerpo: hilo } = await llamar(leerHilo as never, TELEFONO);
  ok(hilo.pendiente === true, 'el hilo la sigue enseñando como pendiente');
  ok(
    (hilo.mensajes as unknown[]).length === 1,
    'y el hilo no tiene ninguna respuesta inventada',
  );
}

console.log('\n─── 15. Casos sueltos del envío ───');
{
  respuestaDeMeta = () =>
    new Response(JSON.stringify({ messages: [{ id: 'wamid.OK2' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  enviados = [];
  const vacio = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: '   ' },
  });
  ok(vacio.estado === 422, 'un texto en blanco se rechaza antes de nada', `HTTP ${vacio.estado}`);
  ok(enviados.length === 0, 'sin llamar a Meta');

  const largo = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'x'.repeat(5000) },
  });
  ok(largo.estado === 422, 'y uno de 5000 caracteres también', `HTTP ${largo.estado}`);

  const inexistente = await llamar(contestar as never, '573009998877', {
    metodo: 'POST',
    cuerpo: { texto: 'Hola' },
  });
  ok(inexistente.estado === 404, 'a un número que nunca escribió se da 404', `HTTP ${inexistente.estado}`);

  const basura = await llamar(contestar as never, 'no-es-una-clave', {
    metodo: 'POST',
    cuerpo: { texto: 'Hola' },
  });
  ok(basura.estado === 422, 'una clave con formato raro se rechaza', `HTTP ${basura.estado}`);
  ok(enviados.length === 0, 'y en ninguno de esos casos se llamó a Meta', String(enviados.length));
}

console.log('\n─── 16. Dos mensajes seguidos no se pisan ───');
await limpiar();
await sembrar([
  { wamid: 'w.dos', clave: TELEFONO, bsuid: 'CO.999888777', texto: 'Hola', haceHoras: 1, escalado: true },
]);
{
  let n = 0;
  respuestaDeMeta = () => {
    n += 1;
    return new Response(JSON.stringify({ messages: [{ id: `wamid.SEGUIDO_${n}` }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const uno = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'Primero: ya revisamos su caso.' },
  });
  const dos = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'Segundo: le va bien el jueves?' },
  });
  ok(uno.estado === 200 && dos.estado === 200, 'los dos salen');

  const { cuerpo } = await llamar(leerHilo as never, TELEFONO);
  const mensajes = cuerpo.mensajes as Array<Record<string, unknown>>;
  const delPanel = mensajes.filter((m) => m.delPanel === true);
  ok(delPanel.length === 2, 'quedan DOS respuestas en el hilo, no una', String(delPanel.length));
  ok(
    delPanel[0]?.respuesta === 'Primero: ya revisamos su caso.' &&
      delPanel[1]?.respuesta === 'Segundo: le va bien el jueves?',
    'y en el orden en que se escribieron, sin que la segunda se coma la primera',
  );
  /* Lo que importa: el `replyText` del bot sigue intacto. */
  const entrante = await prisma.whatsappMessage.findUnique({ where: { wamid: 'w.dos' } });
  ok(
    entrante?.replyText === null,
    'y el mensaje ENTRANTE no se ha tocado: su replyText es del bot, no nuestro',
    String(entrante?.replyText),
  );
}

console.log('\n─── 17. Búsqueda y filtros siguen funcionando con BSUID en la tabla ───');
await limpiar();
await sembrar([
  { wamid: 'w.f1', clave: TELEFONO, bsuid: 'CO.999888777', texto: 'Hola', haceHoras: 3, escalado: true },
  { wamid: 'w.f2', clave: BSUID, bsuid: BSUID, texto: 'Buenas', haceHoras: 1 },
]);
{
  const soloPendientes = await listaDe('take=30&pendientes=true');
  const items = soloPendientes.cuerpo.items as Array<Record<string, unknown>>;
  ok(items.length === 1 && items[0]?.telefono === TELEFONO, 'el filtro de pendientes filtra');

  const porNombre = await listaDe('take=30&q=Deimar');
  const its = porNombre.cuerpo.items as Array<Record<string, unknown>>;
  ok(
    its.length === 1 && its[0]?.telefono === BSUID,
    'se puede encontrar una conversación sin teléfono por su nombre de perfil',
    String(its.length),
  );

  const porBsuid = await listaDe('take=30&q=1145287538');
  const ib = porBsuid.cuerpo.items as Array<Record<string, unknown>>;
  ok(ib.length === 1 && ib[0]?.telefonoReal === null, 'y por un trozo del BSUID, sin fingir número');
}

console.log('\n─── 18. Sin Cloud API configurada no se culpa a Meta ───');
await limpiar();
await sembrar([
  { wamid: 'w.cfg', clave: TELEFONO, bsuid: 'CO.999888777', texto: 'Hola', haceHoras: 1, escalado: true },
]);
{
  ponerWhatsappConfigurado(false);
  enviados = [];
  const { estado, cuerpo } = await llamar(contestar as never, TELEFONO, {
    metodo: 'POST',
    cuerpo: { texto: 'Hola' },
  });
  ok(estado === 503, 'se contesta 503 y no un 502 de «Meta rechazó»', `HTTP ${estado}`);
  ok(
    String(cuerpo.message).includes('Integraciones'),
    'y se dice dónde se arregla',
    String(cuerpo.message).slice(0, 90),
  );
  ok(enviados.length === 0, 'sin intentar la llamada');
  const guardada = await prisma.whatsappMessage.count({ where: { kind: CLASE_DEL_PANEL } });
  ok(guardada === 0, 'y no se guarda nada');
  ponerWhatsappConfigurado(true);
}

/* ════════════════════════════════════════════════════════════════════
 * R. Solo el recordatorio: «Mandó algo que no sabemos leer (text)»
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── R. Conversación con solo el recordatorio ───');
{
  await limpiar();
  const servicio = await prisma.service.findFirst({ where: { active: true } });
  const nueva = (token: string) =>
    prisma.appointment.create({
      data: {
        serviceId: servicio!.id,
        contactName: 'Paciente de recepción',
        contactPhone: '573009100014',
        startsAt: new Date(Date.now() + 20 * HORA),
        endsAt: new Date(Date.now() + 21 * HORA),
        manageToken: token,
        source: 'WHATSAPP',
      },
    });
  const deRecepcion = await nueva('tok-bandeja-r1');
  const delBot = await nueva('tok-bandeja-r2');

  // 1) Recepción la puso; el bot solo mandó el recordatorio.
  await prisma.whatsappMessage.create({
    data: {
      wamid: 'wamid.recordatorio.r1',
      fromPhone: '573009100014',
      toPhoneId: NUESTRO_NUMERO,
      kind: 'recordatorio',
      body: null,
      replyText: 'Estimado/a paciente, le recordamos su cita de mañana.',
      sentAt: new Date(Date.now() - 4 * HORA),
      handledAt: new Date(),
      appointmentId: deRecepcion.id,
      raw: { origen: 'recordatorio' },
    },
  });
  // 2) La agendó el bot (cuelga del mensaje del paciente) y luego el recordatorio.
  await prisma.whatsappMessage.create({
    data: {
      wamid: 'wamid.paciente.r2',
      fromPhone: '573009100025',
      toPhoneId: NUESTRO_NUMERO,
      kind: 'text',
      body: 'Quiero una cita mañana',
      replyText: 'Listo, quedó agendada.',
      sentAt: new Date(Date.now() - 30 * HORA),
      handledAt: new Date(),
      appointmentId: delBot.id,
      raw: { prueba: true },
    },
  });
  await prisma.whatsappMessage.create({
    data: {
      wamid: 'wamid.recordatorio.r2',
      fromPhone: '573009100025',
      toPhoneId: NUESTRO_NUMERO,
      kind: 'recordatorio',
      body: null,
      replyText: 'Estimado/a paciente, le recordamos su cita de mañana.',
      sentAt: new Date(Date.now() - 4 * HORA),
      handledAt: new Date(),
      appointmentId: delBot.id,
      raw: { origen: 'recordatorio' },
    },
  });

  const { cuerpo } = await listaDe();
  const items = cuerpo.items as Array<Record<string, any>>;
  const r1 = items.find((i) => i.telefono === '573009100014');
  const r2 = items.find((i) => i.telefono === '573009100025');
  ok(r1?.tipo === null, 'solo recordatorio: tipo nulo, no «text»', String(r1?.tipo));
  ok(r1?.texto === null, 'y sin texto del paciente');
  ok(r1?.cita?.agendoElBot === false, 'la cita de recepción NO dice «El bot agendó»');
  ok(r2?.tipo === 'text', 'con mensaje del paciente el tipo sigue siendo text', String(r2?.tipo));
  ok(r2?.cita?.agendoElBot === true, 'la que agendó el bot sí lo dice');

  const h1 = await llamar(leerHilo as never, '573009100014');
  ok((h1.cuerpo.cita as any)?.agendoElBot === false, 'en el hilo tampoco «El bot agendó» (recepción)');
  const h2 = await llamar(leerHilo as never, '573009100025');
  ok((h2.cuerpo.cita as any)?.agendoElBot === true, 'en el hilo sí cuando la agendó el bot');

  await prisma.whatsappMessage.deleteMany({});
  await prisma.appointment.deleteMany({ where: { id: { in: [deRecepcion.id, delBot.id] } } });
}

/* ── Limpieza ───────────────────────────────────────────────────────── */

await limpiar();
ponerWhatsappConfigurado(false);

console.log('\n════════════════════════════════');
console.log(`${total - malos} / ${total} aserciones`);
if (malos) {
  console.log(`${malos} FALLOS`);
  for (const f of fallos) console.log(' ·', f);
} else {
  console.log('TODO BIEN');
}
process.exit(malos ? 1 : 0);
