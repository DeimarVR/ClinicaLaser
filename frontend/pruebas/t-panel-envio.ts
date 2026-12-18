import jwt from 'jsonwebtoken';
import { prisma } from './dobles/prisma.ts';
import {
  env,
  ponerProduccion,
  ponerWhatsappConfigurado,
} from './dobles/env.ts';
import { CLASE_DEL_PANEL } from '../src/lib/conversacionWhatsapp.ts';
import { Prisma } from './.cliente/client.ts';
import { route } from '../src/server/http.ts';
import {
  GET as leerHilo,
  POST as contestar,
} from '../src/app/api/whatsapp/conversaciones/[telefono]/route.ts';
import { NextRequest } from 'next/server';

/**
 * «Enviar por WhatsApp» desde el panel, y sobre todo TODOS sus caminos de fallo.
 *
 * Esta prueba existe por un 500 de producción: recepción abría una conversación
 * SIN TELÉFONO —la clave es un BSUID—, escribía, y la pantalla contestaba
 * «Ocurrió un error inesperado. Intenta de nuevo.». Ese texto sale de una sola
 * línea de todo el proyecto: la rama final de `fail()` en `src/server/http.ts`,
 * la que se usa cuando el error NO es `HttpError`, ni `ZodError`, ni uno de los
 * tres códigos de Prisma que se traducían. O sea: un error que nadie previó, y
 * que en producción no deja ni rastro de qué fue.
 *
 * Así que aquí NO se prueba solo que el envío funcione. Se prueba cada manera de
 * que falle, y en cada una se exige lo mismo: que el mostrador vea un motivo
 * accionable y que, si el motivo es nuestro, al menos quede un código buscable
 * en el log de Vercel. Un 500 que no se puede diagnosticar es el verdadero
 * fallo.
 *
 * Todo pasa por las RUTAS DE VERDAD y contra una base de VERDAD. Lo único
 * doblado es `fetch`, para no llamar a Meta. Los fallos de base de datos se
 * provocan ROMPIENDO LA BASE de verdad —renombrando una tabla o una columna— y
 * no con un espía: así los errores que salen son los mismos que saldrían en
 * producción, con su código de Prisma auténtico, que es justo lo que está en
 * duda.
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

/** La conversación exacta del fallo de producción: sin teléfono, solo BSUID. */
const BSUID = 'CO.13491208655302741918';
const NUESTRO_NUMERO = '1317116364824953';
const HORA = 60 * 60_000;

/* ── Doble de Meta ──────────────────────────────────────────────────── */

let enviados: Array<{ url: string; cuerpo: Record<string, unknown> }> = [];

/** Lo que «contesta Meta». Devolver una `Response` o lanzar, como la red. */
let respuestaDeMeta: () => Response = () =>
  new Response(JSON.stringify({ messages: [{ id: 'wamid.SALIDA' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  enviados.push({ url: String(url), cuerpo: JSON.parse(String(init?.body ?? '{}')) });
  return respuestaDeMeta();
}) as typeof fetch;

function metaAcepta(id: string) {
  respuestaDeMeta = () =>
    new Response(JSON.stringify({ messages: [{ id }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
}

ponerWhatsappConfigurado(true);

/* ── Sesión ─────────────────────────────────────────────────────────── */

const usuario = await prisma.user.upsert({
  where: { email: 'recepcion.envio@prueba.co' },
  update: { fullName: 'Paredes Recepción' },
  create: {
    email: 'recepcion.envio@prueba.co',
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

function pedir(clave: string, metodo = 'GET', cuerpo?: unknown) {
  return new NextRequest(
    `https://clinilaser.vercel.app/api/whatsapp/conversaciones/${encodeURIComponent(clave)}`,
    {
      method: metodo,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      ...(cuerpo !== undefined ? { body: JSON.stringify(cuerpo) } : {}),
    },
  );
}

async function llamar(
  manejador: (req: never, ctx: never) => Promise<Response>,
  clave: string,
  metodo = 'GET',
  cuerpo?: unknown,
) {
  const r = await manejador(
    pedir(clave, metodo, cuerpo) as never,
    { params: { telefono: clave } } as never,
  );
  return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
}

const enviar = (clave: string, texto: string) =>
  llamar(contestar as never, clave, 'POST', { texto });

/* ── Semilla ────────────────────────────────────────────────────────── */

async function limpiar() {
  await prisma.whatsappMessage.deleteMany({});
}

/**
 * Un mensaje entrante del paciente sin teléfono, escalado y dentro de la
 * ventana: el estado exacto que tenía la conversación del fallo (quedaban 21
 * horas, o sea que el paciente había escrito hacía 3).
 */
async function sembrarBsuid(wamid: string, haceHoras = 3) {
  await prisma.whatsappMessage.create({
    data: {
      wamid,
      fromPhone: BSUID,
      fromUserId: BSUID,
      toPhoneId: NUESTRO_NUMERO,
      kind: 'text',
      body: 'Buenas, quiero saber por el tratamiento de caída',
      profileName: 'Deimar',
      sentAt: new Date(Date.now() - haceHoras * HORA),
      raw: { prueba: true },
      needsHuman: true,
      needsHumanReason: 'Pregunta de precios',
    },
  });
}

/**
 * Rompe la base como la rompería un despliegue al que le falta una migración, y
 * la deja como estaba haga lo que haga el cuerpo.
 *
 * Es la única forma honesta de probar el candidato de «una columna que
 * producción todavía no tiene»: un espía que lance un error inventado probaría
 * el espía, no el código de Prisma que de verdad llega a `fail()`.
 */
async function sinColumna<T>(tabla: string, columna: string, cuerpo: () => Promise<T>): Promise<T> {
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "${tabla}" RENAME COLUMN "${columna}" TO "${columna}__oculta"`,
  );
  try {
    return await cuerpo();
  } finally {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "${tabla}" RENAME COLUMN "${columna}__oculta" TO "${columna}"`,
    );
  }
}

/** Lo mismo con una tabla entera, para el caso de `recordTokenError`. */
async function sinTabla<T>(tabla: string, cuerpo: () => Promise<T>): Promise<T> {
  await prisma.$executeRawUnsafe(`ALTER TABLE "${tabla}" RENAME TO "${tabla}__oculta"`);
  try {
    return await cuerpo();
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${tabla}__oculta" RENAME TO "${tabla}"`);
  }
}

/**
 * Deja que se INSERTE pero no que se ACTUALICE.
 *
 * Hace falta para aislar el UPDATE final de la ruta, que es el único fallo que
 * ocurre cuando el mensaje ya salió Y la fila del hilo ya se guardó. Con un
 * `ALTER COLUMN` no se puede: el `create` y el `updateMany` escriben las mismas
 * columnas, así que romper una rompe los dos y no se vería si la ruta aguanta
 * cada cosa por separado. Un disparador sí distingue, y además el error que
 * llega a Prisma es uno de verdad del motor.
 */
async function sinPoderActualizar<T>(tabla: string, cuerpo: () => Promise<T>): Promise<T> {
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION pruebas_bloquear_update() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'la prueba bloquea este UPDATE'; END;
    $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER pruebas_sin_update BEFORE UPDATE ON "${tabla}"
     FOR EACH ROW EXECUTE FUNCTION pruebas_bloquear_update()`,
  );
  try {
    return await cuerpo();
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER pruebas_sin_update ON "${tabla}"`);
    await prisma.$executeRawUnsafe('DROP FUNCTION pruebas_bloquear_update()');
  }
}

/** El texto genérico que NUNCA debería ser lo único que vea el mostrador. */
const GENERICO = 'Ocurrió un error inesperado';

/* ═══════════════════════════════════════════════════════════════════════
 * 1. El camino bueno: BSUID, ventana abierta, Meta acepta
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 1. BSUID + ventana abierta + Meta acepta ───');
await limpiar();
await sembrarBsuid('w.ok');
{
  enviados = [];
  metaAcepta('wamid.PANEL_1');
  const { estado, cuerpo } = await enviar(BSUID, 'Claro, la valoración vale 80.000 e incluye diagnóstico.');

  ok(estado === 200, 'se contesta 200', `HTTP ${estado} ${JSON.stringify(cuerpo).slice(0, 200)}`);
  ok(cuerpo.enviado === true, 'y se dice que salió');
  ok(cuerpo.guardado === true, 'y que quedó guardado');
  ok(enviados.length === 1, 'se llamó a Meta una vez', String(enviados.length));

  const c = enviados[0]?.cuerpo ?? {};
  ok(c.recipient === BSUID, 'el BSUID va en «recipient»', String(c.recipient));
  ok(!('to' in c), 'y NO en «to», que es donde Meta lo rechaza', JSON.stringify(Object.keys(c)));
  ok(enviados[0]?.url.includes(`/${NUESTRO_NUMERO}/messages`), 'desde el número del centro');

  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.PANEL_1' } });
  ok(Boolean(fila), 'la fila del panel está en la base');
  ok(fila?.kind === CLASE_DEL_PANEL, 'marcada como del panel', String(fila?.kind));
  ok(
    fila?.replyText === 'Claro, la valoración vale 80.000 e incluye diagnóstico.',
    'con el texto que escribió recepción',
  );
  ok(fila?.fromUserId === BSUID && fila?.fromPhone === BSUID, 'y conserva fromPhone === fromUserId');

  const pendientes = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(pendientes === 0, 'la conversación queda atendida sin tocar otro botón', String(pendientes));
  ok(cuerpo.marcados === 1, 'y se dice cuántos mensajes se marcaron', String(cuerpo.marcados));
}

/* ═══════════════════════════════════════════════════════════════════════
 * 2. Meta devuelve 400 → el motivo de Meta, no un genérico
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 2. Meta devuelve 400 ───');
await limpiar();
await sembrarBsuid('w.400');
{
  enviados = [];
  respuestaDeMeta = () =>
    new Response(
      JSON.stringify({
        error: {
          message: '(#131030) Recipient phone number not in allowed list',
          type: 'OAuthException',
          code: 131030,
        },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );

  /* En PRODUCCIÓN, que es donde el 500 no decía nada. */
  ponerProduccion(true);
  const { estado, cuerpo } = await enviar(BSUID, 'Le confirmo la cita');
  ponerProduccion(false);

  ok(estado === 502, 'es 502: falló Meta, no esta ruta', `HTTP ${estado}`);
  ok(
    String(cuerpo.message).includes('131030'),
    'el mostrador ve el motivo DE META, con su código',
    String(cuerpo.message).slice(0, 140),
  );
  ok(!String(cuerpo.message).includes(GENERICO), 'y NO el texto genérico');
  ok(enviados.length === 1, 'se intentó de verdad');

  const guardadas = await prisma.whatsappMessage.count({ where: { kind: CLASE_DEL_PANEL } });
  ok(guardadas === 0, 'no queda ninguna fila como si se hubiera enviado', String(guardadas));
  const pendientes = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(pendientes === 1, 'y la conversación sigue pendiente, a la vista', String(pendientes));
}

/* ═══════════════════════════════════════════════════════════════════════
 * 3. `fetch` lanza: la red se cayó a mitad
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 3. `fetch` lanza una excepción de red ───');
await limpiar();
await sembrarBsuid('w.red');
{
  enviados = [];
  const fetchBueno = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;

  ponerProduccion(true);
  const { estado, cuerpo } = await enviar(BSUID, 'Hola');
  ponerProduccion(false);
  globalThis.fetch = fetchBueno;

  ok(estado === 502, 'un fallo de red también es 502 y no 500', `HTTP ${estado}`);
  ok(
    String(cuerpo.message).includes('fetch failed'),
    'con un motivo legible y no el genérico',
    String(cuerpo.message).slice(0, 140),
  );
  ok(!String(cuerpo.message).includes(GENERICO), 'nunca el texto genérico');
  const pendientes = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(pendientes === 1, 'y la conversación sigue pendiente');
}

/* ═══════════════════════════════════════════════════════════════════════
 * 4. EL BUG: `recordTokenError` revienta dentro del `catch`
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 4. Meta rechaza Y además `recordTokenError` revienta ───');
await limpiar();
await sembrarBsuid('w.anotar');
{
  enviados = [];
  respuestaDeMeta = () =>
    new Response(
      JSON.stringify({ error: { message: 'Error validating access token: Session has expired' } }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    );

  ponerProduccion(true);
  const { estado, cuerpo } = await sinTabla('integration_tokens', () =>
    enviar(BSUID, 'Le confirmo la cita'),
  );
  ponerProduccion(false);

  /*
   * Esto es lo que convertía un 502 explicable en un 500 mudo: el `catch` de
   * `sendText` llamaba a `recordTokenError` sin red, y si esa escritura fallaba
   * la excepción se escapaba del catch, se comía el motivo de Meta y llegaba a
   * `fail()` como un error que nadie había previsto.
   */
  ok(estado === 502, 'sigue siendo 502 y NO un 500 genérico', `HTTP ${estado}`);
  ok(
    String(cuerpo.message).includes('Session has expired'),
    'y el mostrador sigue viendo el motivo de Meta, que es el que dice qué arreglar',
    String(cuerpo.message).slice(0, 140),
  );
  ok(!String(cuerpo.message).includes(GENERICO), 'no el genérico');
  const pendientes = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(pendientes === 1, 'la conversación sigue pendiente');
}

console.log('\n─── 4b. Meta ACEPTA y `recordTokenError` no estorba ───');
await limpiar();
await sembrarBsuid('w.anotar2');
{
  enviados = [];
  metaAcepta('wamid.PANEL_4B');
  const { estado, cuerpo } = await sinTabla('integration_tokens', () =>
    enviar(BSUID, 'Listo, la espero el jueves'),
  );
  ok(estado === 200, 'un envío bueno no toca esa tabla y sale igual', `HTTP ${estado}`);
  ok(cuerpo.guardado === true, 'y se guarda');
}

/* ═══════════════════════════════════════════════════════════════════════
 * 5. Ventana cerrada
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 5. Ventana cerrada (25 h) ───');
await limpiar();
await sembrarBsuid('w.cerrada', 25);
{
  enviados = [];
  metaAcepta('wamid.NO_DEBERIA');
  const { estado, cuerpo } = await enviar(BSUID, 'Buenas, le escribimos del centro');

  ok(estado === 422, 'se rechaza con 422', `HTTP ${estado}`);
  ok(enviados.length === 0, 'y NO se gasta una llamada a Meta', String(enviados.length));
  ok(String(cuerpo.message).includes('24 horas'), 'el mensaje explica la ventana');
  ok(String(cuerpo.message).includes('plantilla'), 'y que fuera de ella hace falta plantilla');
  const guardadas = await prisma.whatsappMessage.count({ where: { kind: CLASE_DEL_PANEL } });
  ok(guardadas === 0, 'nada se guarda');
}

/* ═══════════════════════════════════════════════════════════════════════
 * 6. Sin credenciales
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 6. Sin credenciales de la Cloud API ───');
await limpiar();
await sembrarBsuid('w.sincfg');
{
  enviados = [];
  ponerWhatsappConfigurado(false);
  const { estado, cuerpo } = await enviar(BSUID, 'Hola');
  ponerWhatsappConfigurado(true);

  ok(estado === 503, 'es 503 y no se culpa a Meta de nada', `HTTP ${estado}`);
  ok(
    String(cuerpo.message).includes('Integraciones'),
    'y se dice DÓNDE se arregla',
    String(cuerpo.message).slice(0, 110),
  );
  ok(enviados.length === 0, 'sin intentar la llamada');
}

/* ═══════════════════════════════════════════════════════════════════════
 * 7. El guardado de la fila falla: el mensaje YA salió
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 7. Meta acepta pero la fila no se puede guardar ───');
await limpiar();
await sembrarBsuid('w.guardar');
{
  enviados = [];
  metaAcepta('wamid.CHOQUE');
  /*
   * Un wamid repetido es el fallo de guardado más real que hay: dos clics
   * seguidos, o Meta devolviendo el mismo id. Así el error es un P2002 de
   * verdad y no uno inventado.
   */
  await prisma.whatsappMessage.create({
    data: {
      wamid: 'wamid.CHOQUE',
      fromPhone: BSUID,
      fromUserId: BSUID,
      toPhoneId: NUESTRO_NUMERO,
      kind: CLASE_DEL_PANEL,
      replyText: 'ya estaba',
      sentAt: new Date(),
      raw: { prueba: true },
      handledAt: new Date(),
    },
  });

  ponerProduccion(true);
  const { estado, cuerpo } = await enviar(BSUID, 'Le mando la dirección');
  ponerProduccion(false);

  ok(estado === 200, 'NO se devuelve error: el mensaje ya llegó al paciente', `HTTP ${estado}`);
  ok(cuerpo.enviado === true, 'se dice que se envió');
  ok(cuerpo.guardado === false, 'y que NO quedó registrado', String(cuerpo.guardado));
  ok(
    String(cuerpo.aviso ?? '').length > 0,
    'con un aviso para que quien atiende lo anote',
    String(cuerpo.aviso).slice(0, 110),
  );
}

/* ═══════════════════════════════════════════════════════════════════════
 * 8. Una columna que el despliegue todavía no tiene
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 8a. Falta una columna que lee el findMany de entrada ───');
await limpiar();
await sembrarBsuid('w.col1');
{
  enviados = [];
  metaAcepta('wamid.NO_DEBERIA_2');
  ponerProduccion(true);
  const { estado, cuerpo } = await sinColumna('whatsapp_messages', 'fromUserId', () =>
    enviar(BSUID, 'Hola'),
  );
  ponerProduccion(false);

  ok(estado === 500, 'es un fallo nuestro, así que 500', `HTTP ${estado}`);
  ok(enviados.length === 0, 'y no se llegó a llamar a Meta', String(enviados.length));
  ok(
    String(cuerpo.message).includes('P2022'),
    'PERO el mensaje lleva el código de Prisma, que es lo que se puede buscar',
    String(cuerpo.message).slice(0, 170),
  );
  ok(
    typeof cuerpo.incidente === 'string' && String(cuerpo.incidente).length >= 4,
    'y un código de incidente para cruzar con el log de Vercel',
    String(cuerpo.incidente),
  );
  ok(
    !String(JSON.stringify(cuerpo)).includes('whatsapp_messages'),
    'sin filtrar el mensaje crudo de Prisma, que puede llevar datos',
    JSON.stringify(cuerpo).slice(0, 200),
  );
}

console.log('\n─── 8b. Falta una columna que escriben el INSERT y el UPDATE de después ───');
await limpiar();
await sembrarBsuid('w.col2');
{
  enviados = [];
  metaAcepta('wamid.PANEL_8B');
  ponerProduccion(true);
  const { estado, cuerpo } = await sinColumna('whatsapp_messages', 'humanHandledById', () =>
    enviar(BSUID, 'Le confirmo que sí hay cupo'),
  );
  ponerProduccion(false);

  /*
   * Lo que no puede pasar: devolver 500 después de que Meta aceptara. Recepción
   * lo volvería a escribir y el paciente lo recibiría dos veces.
   *
   * `humanHandledById` la escriben las DOS operaciones de después del envío, así
   * que aquí fallan las dos a la vez; el caso de que falle solo la segunda va
   * aparte, en 8c.
   */
  ok(estado === 200, 'NO es un 500: el mensaje ya llegó', `HTTP ${estado}`);
  ok(enviados.length === 1, 'y salió una sola vez', String(enviados.length));
  ok(cuerpo.enviado === true, 'se dice que se envió');
  ok(cuerpo.guardado === false, 'avisando de que no quedó en el hilo', String(cuerpo.guardado));
  ok(cuerpo.atendida === false, 'ni se pudo sacar de la bandeja', String(cuerpo.atendida));
  ok(cuerpo.marcados === 0, 'con cero marcados', String(cuerpo.marcados));
  ok(
    String(cuerpo.aviso ?? '').includes('NO la vuelvas a contestar'),
    'y el aviso dice lo único que no hay que hacer: volver a escribir',
    String(cuerpo.aviso).slice(0, 200),
  );
}

console.log('\n─── 8c. Solo falla el UPDATE final: la fila sí se guardó ───');
await limpiar();
await sembrarBsuid('w.col3');
{
  enviados = [];
  metaAcepta('wamid.PANEL_8C');
  ponerProduccion(true);
  const { estado, cuerpo } = await sinPoderActualizar('whatsapp_messages', () =>
    enviar(BSUID, 'Quedamos el jueves a las 3'),
  );
  ponerProduccion(false);

  ok(estado === 200, 'tampoco es un 500', `HTTP ${estado}`);
  ok(cuerpo.enviado === true, 'el mensaje salió');
  ok(cuerpo.guardado === true, 'y esta vez SÍ quedó en el hilo', String(cuerpo.guardado));
  ok(cuerpo.atendida === false, 'pero no se pudo marcar como atendida', String(cuerpo.atendida));
  ok(cuerpo.marcados === 0, 'con cero marcados', String(cuerpo.marcados));
  ok(
    String(cuerpo.aviso ?? '').includes('bandeja'),
    'y el aviso explica que sigue en la bandeja',
    String(cuerpo.aviso).slice(0, 200),
  );
  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.PANEL_8C' } });
  ok(Boolean(fila), 'la respuesta de recepción no se perdió');
  const pendientes = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(pendientes === 1, 'la conversación sigue a la vista, que es el lado seguro', String(pendientes));
}

/* ═══════════════════════════════════════════════════════════════════════
 * 9. `fail()`: que ningún 500 sea mudo
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 9. Cualquier error, traducido de forma diagnosticable ───');
{
  const reventar = (err: unknown) =>
    route(async () => {
      throw err;
    });

  async function respuestaDe(err: unknown) {
    const manejador = reventar(err) as unknown as (
      req: never,
      ctx: never,
    ) => Promise<Response>;
    const r = await manejador(pedir('x') as never, { params: {} } as never);
    return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
  }

  const conocido = (codigo: string, mensaje: string, meta?: Record<string, unknown>) =>
    new Prisma.PrismaClientKnownRequestError(mensaje, {
      code: codigo,
      clientVersion: '7.0.0',
      meta,
    });

  ponerProduccion(true);

  {
    const { estado, cuerpo } = await respuestaDe(conocido('P2021', 'The table does not exist'));
    ok(estado === 500, 'P2021 (tabla inexistente) responde 500', `HTTP ${estado}`);
    ok(String(cuerpo.message).includes('P2021'), 'con el código en el mensaje', String(cuerpo.message).slice(0, 150));
    ok(String(cuerpo.message).includes('migración'), 'y diciendo que falta una migración');
    ok(cuerpo.error === 'database_error', 'con un «error» propio y no «internal_error»', String(cuerpo.error));
  }
  {
    const { estado, cuerpo } = await respuestaDe(conocido('P2010', 'Raw query failed'));
    ok(estado === 500, 'P2010 también llega traducido', `HTTP ${estado}`);
    ok(String(cuerpo.message).includes('P2010'), 'con su código', String(cuerpo.message).slice(0, 150));
    ok(
      !String(cuerpo.message).includes('Raw query failed'),
      'y sin el mensaje crudo de Prisma',
      String(cuerpo.message).slice(0, 150),
    );
  }
  {
    const { estado, cuerpo } = await respuestaDe(conocido('P2024', 'Timed out fetching a connection'));
    ok(estado === 503, 'P2024 (sin conexiones libres) es 503: se puede reintentar', `HTTP ${estado}`);
    ok(String(cuerpo.message).includes('P2024'), 'con su código');
  }
  {
    /* Los tres de siempre NO cambian de significado. */
    const dup = await respuestaDe(conocido('P2002', 'Unique', { target: ['email'] }));
    ok(dup.estado === 409, 'P2002 sigue siendo 409', `HTTP ${dup.estado}`);
    ok(String(dup.cuerpo.message).includes('email'), 'y sigue nombrando el campo');
    const nf = await respuestaDe(conocido('P2025', 'Not found'));
    ok(nf.estado === 404, 'P2025 sigue siendo 404', `HTTP ${nf.estado}`);
    // P2003 depende del método: al BORRAR es «hay cosas que dependen» (409); al
    // crear o editar, «elegiste algo que ya no existe» (422).
    const fk = await respuestaDe(conocido('P2003', 'FK'));
    ok(fk.estado === 422, 'P2003 fuera de un DELETE es 422 (dato elegido que ya no existe)', `HTTP ${fk.estado}`);
  }
  {
    const { estado, cuerpo } = await respuestaDe(
      new Prisma.PrismaClientValidationError('Argument x is missing', { clientVersion: '7.0.0' }),
    );
    ok(estado === 500, 'un error de validación de Prisma responde 500', `HTTP ${estado}`);
    ok(
      String(cuerpo.message).includes('consulta'),
      'diciendo que la consulta está mal armada',
      String(cuerpo.message).slice(0, 150),
    );
    ok(
      !String(cuerpo.message).includes('Argument x is missing'),
      'sin el mensaje crudo',
      String(cuerpo.message).slice(0, 150),
    );
  }
  {
    const { estado, cuerpo } = await respuestaDe(new Error('algo rarísimo que nadie previó'));
    ok(estado === 500, 'un error cualquiera sigue siendo 500', `HTTP ${estado}`);
    ok(cuerpo.error === 'internal_error', 'con «internal_error»', String(cuerpo.error));
    ok(
      typeof cuerpo.incidente === 'string' && /^[A-Z0-9]{4,}$/.test(String(cuerpo.incidente)),
      'y un código de incidente corto, legible en voz alta',
      String(cuerpo.incidente),
    );
    ok(
      String(cuerpo.message).includes(String(cuerpo.incidente)),
      'que además va DENTRO del mensaje, porque es lo único que pinta la pantalla',
      String(cuerpo.message).slice(0, 160),
    );
    ok(
      !String(cuerpo.message).includes('algo rarísimo'),
      'y en producción el detalle crudo no viaja',
      String(cuerpo.message).slice(0, 160),
    );
    ok(cuerpo.detail === undefined, 'ni como «detail»', String(cuerpo.detail));
  }
  {
    const a = await respuestaDe(new Error('uno'));
    const b = await respuestaDe(new Error('otro'));
    ok(a.cuerpo.incidente !== b.cuerpo.incidente, 'cada incidente lleva su propio código');
  }

  ponerProduccion(false);
  {
    const { cuerpo } = await respuestaDe(new Error('en desarrollo sí'));
    ok(
      cuerpo.detail === 'en desarrollo sí',
      'fuera de producción el detalle crudo sigue viniendo, como antes',
      String(cuerpo.detail),
    );
  }
}

/* ═══════════════════════════════════════════════════════════════════════
 * 10. Que el GET siga leyéndose
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 10. El hilo se sigue leyendo después de todo esto ───');
await limpiar();
await sembrarBsuid('w.final');
{
  enviados = [];
  metaAcepta('wamid.PANEL_10');
  await enviar(BSUID, 'Última');
  const { estado, cuerpo } = await llamar(leerHilo as never, BSUID);
  ok(estado === 200, 'el GET responde', `HTTP ${estado}`);
  ok(cuerpo.telefonoReal === null, 'sin inventarle teléfono', String(cuerpo.telefonoReal));
  ok(cuerpo.esBsuid === true, 'y diciendo que es un BSUID');
  const mensajes = cuerpo.mensajes as Array<Record<string, unknown>>;
  ok(mensajes.length === 2, 'con los dos turnos', String(mensajes.length));
  ok(
    mensajes.find((m) => m.delPanel === true)?.atendidoPor === 'Paredes Recepción',
    'y con el nombre de quien contestó',
  );
}

/* ── Limpieza ───────────────────────────────────────────────────────── */

await limpiar();
ponerWhatsappConfigurado(false);
ponerProduccion(false);

console.log('\n════════════════════════════════');
console.log(`${total - malos} / ${total} aserciones`);
if (malos) {
  console.log(`${malos} FALLOS`);
  for (const f of fallos) console.log(' ·', f);
} else {
  console.log('TODO BIEN');
}
process.exit(malos ? 1 : 0);
