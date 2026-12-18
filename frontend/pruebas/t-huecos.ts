import jwt from 'jsonwebtoken';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { CLASE_DEL_PANEL } from '../src/lib/conversacionWhatsapp.ts';
import {
  HUECO_CUANDO,
  HUECO_HORA,
  HUECO_NOMBRE,
  HUECO_TRATAMIENTO,
  huecosQueFaltan,
  textoParaElPanel,
} from '../src/lib/mensajesDelPanel.ts';
import {
  rellenarHueco,
  rellenarHuecos,
  textoParaElHueco,
} from '../src/lib/rellenoDeHuecos.ts';
import {
  GET as leerHilo,
  POST as contestar,
} from '../src/app/api/whatsapp/conversaciones/[telefono]/route.ts';
import { NextRequest } from 'next/server';

/**
 * Rellenar los huecos del mensaje con selectores, y que elegir una hora AGENDE.
 *
 * Dos mitades, y las dos existen por un fallo concreto:
 *
 * 1. EL FORMATO. Los huecos se rellenaban a mano, así que la fecha salía escrita
 *    de una forma distinta cada vez y nunca igual que la del mensaje automático.
 *    Aquí se exige lo máximo que se puede exigir: que un mensaje con los huecos
 *    rellenados por los selectores sea CARÁCTER POR CARÁCTER el mismo que
 *    habría escrito `textoParaElPanel` con esa cita ya asociada. No «parecido»:
 *    idéntico. Y hay una trampa dentro —el hueco `[DÍA Y HORA DE LA CITA]` sale
 *    en dos plantillas con DOS formatos distintos— que tiene su propio bloque.
 *
 * 2. EL ORDEN. «Su cita es el martes a las 10» mandado sin que exista ninguna
 *    cita el martes a las 10 es el fallo que todo esto viene a evitar. Así que
 *    se comprueba que la cita se crea ANTES de llamar a Meta (contando las citas
 *    DENTRO del doble de `fetch`, que es el único momento en que se puede
 *    demostrar el orden), que si la cita falla no sale nada, y que si el envío
 *    falla la cita se queda y se dice.
 *
 * Todo pasa por la RUTA de verdad y contra una base de VERDAD. Lo único doblado
 * es `fetch`, para no llamar a Meta.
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

/** La conversación sin teléfono: Meta manda un BSUID en vez del número. */
const BSUID = 'CO.13491208655302741918';
/** Y una con teléfono de verdad, para comparar los dos caminos. */
const CON_NUMERO = '573001112233';
const NUESTRO_NUMERO = '1317116364824953';
const HORA = 60 * 60_000;
const ZONA = 'America/Bogota';

/* ── Doble de Meta ──────────────────────────────────────────────────── */

let enviados: Array<{ url: string; cuerpo: Record<string, unknown> }> = [];
/**
 * Cuántas citas había en la base EN EL MOMENTO de llamar a Meta.
 *
 * Es la aserción del orden, y no hay otra forma de hacerla: mirar la base
 * después del envío no distingue «se creó antes» de «se creó después». Se cuenta
 * desde dentro del doble, que es el instante exacto en el que el mensaje sale.
 */
let citasAlEnviar: number[] = [];

let respuestaDeMeta: () => Response = () =>
  new Response(JSON.stringify({ messages: [{ id: 'wamid.SALIDA' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  enviados.push({ url: String(url), cuerpo: JSON.parse(String(init?.body ?? '{}')) });
  citasAlEnviar.push(await prisma.appointment.count());
  return respuestaDeMeta();
}) as typeof fetch;

function metaAcepta(id: string) {
  respuestaDeMeta = () =>
    new Response(JSON.stringify({ messages: [{ id }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
}

function metaRechaza() {
  respuestaDeMeta = () =>
    new Response(
      JSON.stringify({
        error: { message: '(#131030) Recipient phone number not in allowed list', code: 131030 },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
}

ponerWhatsappConfigurado(true);

/* ── Sesión ─────────────────────────────────────────────────────────── */

const usuario = await prisma.user.upsert({
  where: { email: 'recepcion.huecos@prueba.co' },
  update: { fullName: 'Paredes Recepción' },
  create: {
    email: 'recepcion.huecos@prueba.co',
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

const enviar = (clave: string, cuerpo: Record<string, unknown>) =>
  llamar(contestar as never, clave, 'POST', cuerpo);

/* ── Semilla ────────────────────────────────────────────────────────── */

async function sembrarConversacion(clave: string, bsuid: string | null, wamid: string) {
  await prisma.whatsappMessage.create({
    data: {
      wamid,
      fromPhone: clave,
      fromUserId: bsuid,
      toPhoneId: NUESTRO_NUMERO,
      kind: 'text',
      body: 'Buenas, quiero una cita para la caída',
      profileName: 'Deimar Simón Ortiz',
      sentAt: new Date(Date.now() - 3 * HORA),
      raw: { prueba: true },
      needsHuman: true,
      needsHumanReason: 'Quiere agendar',
    },
  });
}

/**
 * Un miércoles futuro a las 10:00 de Pasto, que cae dentro del horario de
 * atención (8–18, con pausa de 12 a 14) y lejos de hoy.
 *
 * Se calcula y no se escribe fijo: una fecha escrita a mano caduca y la prueba
 * empieza a fallar el día que pasa, con un mensaje que no dice que es por eso.
 */
function proximoMiercoles(): string {
  const clave = (d: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: ZONA,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  const dia = (d: Date) =>
    new Intl.DateTimeFormat('en-US', { timeZone: ZONA, weekday: 'short' }).format(d);

  for (let i = 7; i < 21; i += 1) {
    const d = new Date(Date.now() + i * 24 * HORA);
    if (dia(d) === 'Wed') return clave(d);
  }
  throw new Error('no se encontró un miércoles, que es imposible');
}

const FECHA = proximoMiercoles();
const catalogo = await sembrar();
const VALORACION = catalogo.valoracion;

/** El instante de las 10:00 de ese día en Pasto, en UTC (Pasto es UTC-5). */
const CUANDO = new Date(`${FECHA}T15:00:00.000Z`);

async function limpiar() {
  await prisma.whatsappMessage.deleteMany({});
  await prisma.appointment.deleteMany({});
  enviados = [];
  citasAlEnviar = [];
}

/* ═══════════════════════════════════════════════════════════════════════
 * 1. El formato: rellenar a mano tiene que dar EXACTAMENTE el automático
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 1. Mismo texto que el mensaje automático ───');
{
  const cita = {
    paciente: 'Zenón Jenaro Dorecia Nubia',
    tratamiento: 'Valoración capilar',
    cuando: CUANDO,
  };
  const datos = {
    nombre: cita.paciente,
    tratamiento: cita.tratamiento,
    cuando: CUANDO.toISOString(),
  };

  for (const clave of ['confirmacion', 'recordatorio', 'reagendamiento'] as const) {
    const conHuecos = textoParaElPanel(clave, null);
    const rellenado = rellenarHuecos(conHuecos, datos);
    const automatico = textoParaElPanel(clave, cita);

    ok(
      rellenado === automatico,
      `«${clave}» rellenado a mano === el automático`,
      rellenado === automatico
        ? ''
        : `\n    mano: ${JSON.stringify(rellenado.slice(0, 220))}\n    auto: ${JSON.stringify(automatico.slice(0, 220))}`,
    );
    ok(
      huecosQueFaltan(rellenado).length === 0,
      `y «${clave}» no deja ningún hueco`,
      huecosQueFaltan(rellenado).join(','),
    );
  }
}

/* ═══════════════════════════════════════════════════════════════════════
 * 2. La trampa: el MISMO hueco con dos formatos según la plantilla
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 2. [DÍA Y HORA DE LA CITA] tiene dos formatos ───');
{
  const datos = { cuando: CUANDO.toISOString() };

  const corta = textoParaElHueco(HUECO_CUANDO, datos, textoParaElPanel('confirmacion', null));
  const larga = textoParaElHueco(HUECO_CUANDO, datos, textoParaElPanel('reagendamiento', null));

  ok(corta !== null && larga !== null, 'los dos dan texto');
  ok(corta !== larga, 'y NO son el mismo texto', `${corta} / ${larga}`);
  ok(
    Boolean(corta?.includes(' a las ') && !corta?.includes('p. m.')),
    'la confirmación lleva el formato corto del centro («a las 10:00 am»)',
    String(corta),
  );
  ok(
    Boolean(larga?.includes('de 20') && larga?.includes('m.')),
    'el aviso de cita movida lleva el formato largo de es-CO, con año',
    String(larga),
  );

  /*
   * Y la hora sola del recordatorio: pegada y en minúscula, que no es ninguno de
   * los dos de arriba.
   */
  const hora = textoParaElHueco(HUECO_HORA, datos, textoParaElPanel('recordatorio', null));
  ok(hora === '10:00am', 'el recordatorio lleva la hora pegada («10:00am»)', String(hora));
}

/* ═══════════════════════════════════════════════════════════════════════
 * 3. Rellenar a medias, y rellenar un hueco repetido
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 3. A medias y repetido ───');
{
  const conHuecos = textoParaElPanel('reagendamiento', null);

  const soloNombre = rellenarHuecos(conHuecos, { nombre: 'Zenón Jenaro Dorecia' });
  ok(soloNombre.includes('Hola Zenón,'), 'el nombre entra recortado al primero', soloNombre.slice(0, 30));
  ok(
    huecosQueFaltan(soloNombre).length === 2,
    'y los otros dos huecos siguen ahí, así que no se puede enviar',
    huecosQueFaltan(soloNombre).join(','),
  );
  ok(
    huecosQueFaltan(soloNombre).includes(HUECO_TRATAMIENTO),
    'uno de ellos es el del tratamiento',
  );

  /*
   * Un hueco pegado dos veces —recepción duplicó un párrafo— tiene que
   * sustituirse en las DOS. Si solo cayera la primera, el envío se quedaría
   * bloqueado para siempre: el selector ya no vuelve a ofrecer ese hueco.
   */
  const doble = `${HUECO_TRATAMIENTO} y otra vez ${HUECO_TRATAMIENTO}`;
  const unaVez = rellenarHueco(doble, HUECO_TRATAMIENTO, 'Mesoterapia');
  ok(unaVez === 'Mesoterapia y otra vez Mesoterapia', 'un hueco repetido se rellena entero', unaVez);
  ok(huecosQueFaltan(unaVez).length === 0, 'y no queda ninguno dentro');

  /* Sin dato no se inventa nada: el hueco se queda y el envío sigue bloqueado. */
  const sinDatos = rellenarHuecos(conHuecos, {});
  ok(sinDatos === conHuecos, 'sin datos el texto no se toca');
  ok(huecosQueFaltan(sinDatos).length === 3, 'y siguen los tres huecos');

  /* Un nombre de una sola palabra o con espacios raros no deja un saludo vacío. */
  ok(
    textoParaElHueco(HUECO_NOMBRE, { nombre: '  Deimar  ' }, conHuecos) === 'Deimar',
    'el nombre se limpia de espacios',
  );
  ok(
    textoParaElHueco(HUECO_NOMBRE, { nombre: '   ' }, conHuecos) === null,
    'un nombre en blanco no rellena nada',
  );
}

/* ═══════════════════════════════════════════════════════════════════════
 * 4. Enviar con cita: se agenda ANTES del mensaje
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 4. La cita se crea antes del envío ───');
await limpiar();
await sembrarConversacion(CON_NUMERO, null, 'w.orden');
{
  metaAcepta('wamid.CITA_1');
  const { estado, cuerpo } = await enviar(CON_NUMERO, {
    texto: 'Le confirmamos su cita el miércoles a las 10:00 am.',
    cita: {
      serviceId: VALORACION.id,
      contactName: 'Zenón Jenaro Dorecia',
      contactPhone: '3001112233',
      fecha: FECHA,
      hora: '10:00',
    },
  });

  ok(estado === 200, 'se contesta 200', `HTTP ${estado} ${JSON.stringify(cuerpo).slice(0, 250)}`);
  ok(cuerpo.enviado === true, 'y se dice que el mensaje salió');

  const citas = await prisma.appointment.findMany({ include: { service: true } });
  ok(citas.length === 1, 'la cita quedó creada', String(citas.length));
  ok(citas[0]?.contactName === 'Zenón Jenaro Dorecia', 'con el nombre elegido', citas[0]?.contactName);
  ok(citas[0]?.contactPhone === '573001112233', 'y el teléfono normalizado', citas[0]?.contactPhone);
  ok(citas[0]?.serviceId === VALORACION.id, 'y el tratamiento elegido');
  ok(
    citas[0]?.startsAt.toISOString() === CUANDO.toISOString(),
    'a la hora de PASTO, no a la del servidor',
    `${citas[0]?.startsAt.toISOString()} vs ${CUANDO.toISOString()}`,
  );
  ok(citas[0]?.source === 'WHATSAPP', 'marcada como venida de WhatsApp', String(citas[0]?.source));
  ok(Boolean(citas[0]?.manageToken), 'y con su manageToken, o sea que pasó por createBooking');

  /* LA ASERCIÓN DEL ORDEN. */
  ok(enviados.length === 1, 'se llamó a Meta una vez', String(enviados.length));
  ok(
    citasAlEnviar[0] === 1,
    'y cuando se llamó, la cita YA existía',
    `había ${citasAlEnviar[0]} citas al llamar a Meta`,
  );

  /*
   * Y no se mandó la confirmación automática además de la nuestra: una sola
   * llamada a Meta en toda la operación.
   */
  ok(
    citas[0]?.whatsappConfirmationSentAt === null,
    'no se mandó el aviso automático encima del nuestro',
    String(citas[0]?.whatsappConfirmationSentAt),
  );

  /* El enganche: la cita cuelga de la conversación, como la del bot. */
  const cita = cuerpo.cita as { id: string } | null;
  ok(cita?.id === citas[0]?.id, 'la respuesta devuelve el id de la cita creada');

  const entrante = await prisma.whatsappMessage.findUnique({ where: { wamid: 'w.orden' } });
  ok(
    entrante?.appointmentId === citas[0]?.id,
    'el appointmentId quedó en el mensaje entrante, igual que lo escribe el bot',
    String(entrante?.appointmentId),
  );
  const salida = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.CITA_1' } });
  ok(salida?.kind === CLASE_DEL_PANEL, 'la fila del panel se guardó');
  ok(
    salida?.appointmentId === citas[0]?.id,
    'y también lleva el appointmentId',
    String(salida?.appointmentId),
  );

  /* Y el GET ya enseña la cita, que es lo que enciende la banda verde. */
  const hilo = await llamar(leerHilo as never, CON_NUMERO);
  const laDelHilo = hilo.cuerpo.cita as Record<string, unknown> | null;
  ok(laDelHilo?.id === citas[0]?.id, 'el GET de la conversación ya trae la cita');
  ok(laDelHilo?.tratamiento === 'Valoración capilar', 'con el tratamiento', String(laDelHilo?.tratamiento));
  ok(laDelHilo?.paciente === 'Zenón Jenaro Dorecia', 'y el paciente');
}

/* ═══════════════════════════════════════════════════════════════════════
 * 5. Si la cita falla, NO se manda nada
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 5. Hora ya ocupada: no sale ningún mensaje ───');
await limpiar();
await sembrarConversacion(CON_NUMERO, null, 'w.ocupada');
{
  /*
   * Se llena la hora de verdad, con las DOS citas que caben: el centro atiende a
   * dos pacientes a la vez, así que con una sola todavía queda cupo y la hora no
   * estaría ocupada. Se crean por la base y no por la ruta porque lo que se está
   * probando es el rechazo, no la creación.
   */
  for (const quien of ['Ocupa Uno', 'Ocupa Dos']) {
    await prisma.appointment.create({
      data: {
        serviceId: VALORACION.id,
        contactName: quien,
        contactPhone: '573009999999',
        startsAt: CUANDO,
        endsAt: new Date(CUANDO.getTime() + 30 * 60_000),
        manageToken: `tok.${quien.replace(/\s/g, '')}`,
        source: 'PRESENCIAL',
      },
    });
  }

  metaAcepta('wamid.NO_DEBERIA_SALIR');
  const { estado, cuerpo } = await enviar(CON_NUMERO, {
    texto: 'Le confirmamos su cita el miércoles a las 10:00 am.',
    cita: {
      serviceId: VALORACION.id,
      contactName: 'Zenón Jenaro Dorecia',
      contactPhone: '3001112233',
      fecha: FECHA,
      hora: '10:00',
    },
  });

  ok(estado === 409, 'se contesta 409, no un 200', `HTTP ${estado}`);
  ok(
    String(cuerpo.message).includes('ya hay 2 pacientes'),
    'con el motivo escrito para el mostrador',
    String(cuerpo.message),
  );
  ok(enviados.length === 0, 'y NO se llamó a Meta ni una vez', String(enviados.length));
  ok((await prisma.appointment.count()) === 2, 'no se creó ninguna cita de más');
  ok(
    (await prisma.whatsappMessage.count({ where: { kind: CLASE_DEL_PANEL } })) === 0,
    'ni quedó ninguna fila de salida',
  );
  const sigue = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(sigue === 1, 'la conversación sigue pendiente y a la vista', String(sigue));
}

console.log('\n─── 5bis. Tratamiento que no existe: tampoco sale nada ───');
await limpiar();
await sembrarConversacion(CON_NUMERO, null, 'w.sintrat');
{
  metaAcepta('wamid.NO_DEBERIA_SALIR');
  const { estado } = await enviar(CON_NUMERO, {
    texto: 'Su cita quedó lista.',
    cita: {
      serviceId: 'no-existe-este-tratamiento',
      contactName: 'Zenón Jenaro Dorecia',
      contactPhone: '3001112233',
      fecha: FECHA,
      hora: '10:00',
    },
  });
  ok(estado === 400, 'se contesta 400', `HTTP ${estado}`);
  ok(enviados.length === 0, 'y no se llamó a Meta', String(enviados.length));
  ok((await prisma.appointment.count()) === 0, 'y no hay ninguna cita');
}

/* ═══════════════════════════════════════════════════════════════════════
 * 6. Si el envío falla DESPUÉS, la cita se queda y se avisa
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 6. Meta rechaza con la cita ya creada ───');
await limpiar();
await sembrarConversacion(CON_NUMERO, null, 'w.metamal');
{
  metaRechaza();
  const { estado, cuerpo } = await enviar(CON_NUMERO, {
    texto: 'Le confirmamos su cita el miércoles a las 10:00 am.',
    cita: {
      serviceId: VALORACION.id,
      contactName: 'Zenón Jenaro Dorecia',
      contactPhone: '3001112233',
      fecha: FECHA,
      hora: '10:00',
    },
  });

  ok(estado === 502, 'se contesta 502: el que falló fue Meta', `HTTP ${estado}`);

  const citas = await prisma.appointment.findMany();
  ok(citas.length === 1, 'LA CITA SE QUEDA: está en la agenda y es correcta', String(citas.length));

  const mensaje = String(cuerpo.message);
  ok(mensaje.includes('SÍ quedó agendada'), 'y se dice que la cita sí quedó hecha', mensaje);
  ok(mensaje.includes('NO salió'), 'y que el mensaje no salió', mensaje);
  ok(mensaje.includes('No la vuelvas a agendar'), 'y qué NO hay que repetir', mensaje);
  ok(mensaje.includes('131030'), 'sin perder el motivo de Meta', mensaje);

  const detalles = cuerpo.details as Record<string, unknown> | undefined;
  ok(detalles?.citaCreada === true, 'y la pantalla lo puede leer sin buscar palabras en el texto');
  ok(detalles?.citaId === citas[0]?.id, 'con el id de la cita');

  /*
   * El enganche va ANTES del envío justamente para este caso: la cita existe, y
   * la conversación desde la que se creó tiene que encontrarla aunque el mensaje
   * no haya salido.
   */
  const entrante = await prisma.whatsappMessage.findUnique({ where: { wamid: 'w.metamal' } });
  ok(
    entrante?.appointmentId === citas[0]?.id,
    'la cita queda enganchada a la conversación igual',
    String(entrante?.appointmentId),
  );
  const hilo = await llamar(leerHilo as never, CON_NUMERO);
  ok(
    (hilo.cuerpo.cita as Record<string, unknown> | null)?.id === citas[0]?.id,
    'así que el hilo la enseña aunque el envío fallara',
  );

  /* Lo que NO quedó: ninguna fila de salida, porque no salió nada. */
  ok(
    (await prisma.whatsappMessage.count({ where: { kind: CLASE_DEL_PANEL } })) === 0,
    'y no hay fila de salida mintiendo sobre un mensaje que no salió',
  );
  const sigue = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(sigue === 1, 'la conversación sigue pendiente: hay que contestarla', String(sigue));
}

/* ═══════════════════════════════════════════════════════════════════════
 * 7. La conversación sin teléfono (BSUID)
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 7. Sin teléfono: se pide, no se inventa ───');
await limpiar();
await sembrarConversacion(BSUID, BSUID, 'w.bsuid');
{
  /* 7a. Sin teléfono en el cuerpo: se rechaza y no se manda nada. */
  metaAcepta('wamid.NO_DEBERIA_SALIR');
  const sinTelefono = await enviar(BSUID, {
    texto: 'Le confirmamos su cita.',
    cita: {
      serviceId: VALORACION.id,
      contactName: 'Deimar Simón Ortiz',
      contactPhone: '',
      fecha: FECHA,
      hora: '10:00',
    },
  });
  ok(sinTelefono.estado === 422, 'sin teléfono se contesta 422', `HTTP ${sinTelefono.estado}`);
  ok(
    JSON.stringify(sinTelefono.cuerpo).includes('pídeselo por el chat'),
    'diciendo qué hacer: pedírselo por el chat',
    JSON.stringify(sinTelefono.cuerpo).slice(0, 220),
  );
  ok(enviados.length === 0, 'y no se manda nada', String(enviados.length));
  ok((await prisma.appointment.count()) === 0, 'ni se crea ninguna cita');

  /* 7b. El BSUID NO vale como teléfono. Es la tentación obvia y está cerrada. */
  const conBsuid = await enviar(BSUID, {
    texto: 'Le confirmamos su cita.',
    cita: {
      serviceId: VALORACION.id,
      contactName: 'Deimar Simón Ortiz',
      contactPhone: BSUID,
      fecha: FECHA,
      hora: '10:00',
    },
  });
  ok(conBsuid.estado === 400, 'el BSUID como teléfono se rechaza', `HTTP ${conBsuid.estado}`);
  ok(enviados.length === 0, 'y sigue sin mandarse nada', String(enviados.length));
  ok((await prisma.appointment.count()) === 0, 'y sin crearse ninguna cita');

  /* 7c. Con un número que dio el paciente por el chat, sí se agenda. */
  metaAcepta('wamid.BSUID_OK');
  const bien = await enviar(BSUID, {
    texto: 'Le confirmamos su cita el miércoles a las 10:00 am.',
    cita: {
      serviceId: VALORACION.id,
      contactName: 'Deimar Simón Ortiz',
      contactPhone: '300 910 0000',
      fecha: FECHA,
      hora: '10:00',
    },
  });
  ok(bien.estado === 200, 'con el número que dictó, se agenda y se manda', `HTTP ${bien.estado}`);

  const citas = await prisma.appointment.findMany();
  ok(citas.length === 1, 'la cita existe', String(citas.length));
  ok(citas[0]?.contactPhone === '573009100000', 'con el número normalizado', citas[0]?.contactPhone);
  ok(
    citas[0]?.contactPhone !== BSUID && !citas[0]?.contactPhone.includes('CO.'),
    'y NUNCA con el BSUID dentro del campo del teléfono',
  );
  ok(citasAlEnviar[0] === 1, 'y también aquí la cita existía antes del envío', String(citasAlEnviar[0]));

  /* El mensaje sale por `recipient`, que es lo único que acepta Meta sin número. */
  const c = enviados[0]?.cuerpo ?? {};
  ok(c.recipient === BSUID, 'el mensaje sigue saliendo por «recipient»', String(c.recipient));
  ok(!('to' in c), 'y no por «to»', JSON.stringify(Object.keys(c)));

  const hilo = await llamar(leerHilo as never, BSUID);
  ok(hilo.cuerpo.telefonoReal === null, 'y la conversación sigue sin teléfono inventado');
  ok(hilo.cuerpo.esBsuid === true, 'y diciendo que es un BSUID');
  ok(
    (hilo.cuerpo.cita as Record<string, unknown> | null)?.id === citas[0]?.id,
    'con su cita enganchada',
  );
}

/* ═══════════════════════════════════════════════════════════════════════
 * 8. Sin cita en el cuerpo: todo igual que antes
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 8. Enviar sin agendar nada ───');
await limpiar();
await sembrarConversacion(CON_NUMERO, null, 'w.solotexto');
{
  metaAcepta('wamid.SOLO_TEXTO');
  const { estado, cuerpo } = await enviar(CON_NUMERO, {
    texto: 'Ya le aviso a la doctora y le escribimos.',
  });

  ok(estado === 200, 'se contesta 200', `HTTP ${estado}`);
  ok(cuerpo.cita === null, 'y se dice que no se agendó nada', JSON.stringify(cuerpo.cita));
  ok((await prisma.appointment.count()) === 0, 'no hay ninguna cita');
  const salida = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.SOLO_TEXTO' } });
  ok(salida?.appointmentId === null, 'y la fila de salida no cuelga de ninguna', String(salida?.appointmentId));
  const sigue = await prisma.whatsappMessage.count({
    where: { needsHuman: true, humanHandledAt: null },
  });
  ok(sigue === 0, 'la conversación queda atendida, como siempre', String(sigue));
}

/* ═══════════════════════════════════════════════════════════════════════
 * 9. Fuera de la ventana de 24 h no se agenda tampoco
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 9. Ventana cerrada: no se agenda ni se manda ───');
await limpiar();
{
  await prisma.whatsappMessage.create({
    data: {
      wamid: 'w.vieja',
      fromPhone: CON_NUMERO,
      toPhoneId: NUESTRO_NUMERO,
      kind: 'text',
      body: 'Escribí hace tres días',
      sentAt: new Date(Date.now() - 72 * HORA),
      raw: { prueba: true },
      needsHuman: true,
      needsHumanReason: 'Quiere agendar',
    },
  });

  metaAcepta('wamid.NO_DEBERIA_SALIR');
  const { estado } = await enviar(CON_NUMERO, {
    texto: 'Le confirmamos su cita.',
    cita: {
      serviceId: VALORACION.id,
      contactName: 'Zenón Jenaro Dorecia',
      contactPhone: '3001112233',
      fecha: FECHA,
      hora: '10:00',
    },
  });

  ok(estado === 422, 'se contesta 422 por la ventana', `HTTP ${estado}`);
  ok(enviados.length === 0, 'y no se llama a Meta', String(enviados.length));
  /*
   * Y LO IMPORTANTE: tampoco se crea la cita. La ventana se comprueba ANTES de
   * agendar, así que no queda una cita suelta de una operación que no se podía
   * completar — recepción no pidió «agenda y ya veremos», pidió «agenda y
   * avísale».
   */
  ok((await prisma.appointment.count()) === 0, 'y NO queda una cita suelta sin avisar');
}

/* ── Limpieza ───────────────────────────────────────────────────────── */

await limpiar();
await prisma.businessHour.deleteMany({});
await prisma.service.deleteMany({});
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
