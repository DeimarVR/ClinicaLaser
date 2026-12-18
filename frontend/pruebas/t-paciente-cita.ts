import jwt from 'jsonwebtoken';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { formatPhone, telefonoComoSeGuarda } from '../src/lib/format.ts';
import { primerNombre } from '../src/lib/mensajesCita.ts';
import { normalizePhone } from '../src/server/lib/phone.ts';
import {
  HUECO_NOMBRE,
  huecosQueFaltan,
  textoParaElPanel,
} from '../src/lib/mensajesDelPanel.ts';
import {
  rellenarHuecos,
  textoParaElHueco,
} from '../src/lib/rellenoDeHuecos.ts';
import {
  armarCitaParaAgendar,
  elDeLaFichaEsOtro,
  hayQueElegirPaciente,
  queFaltaParaAgendar,
  telefonoAlElegirPaciente,
  textoDeLaPreguntaDeAgendar,
  type EleccionDelDialogo,
  type PacienteDeLaFicha,
} from '../src/lib/pacienteDeLaCita.ts';
import {
  GET as leerHilo,
  POST as contestar,
} from '../src/app/api/whatsapp/conversaciones/[telefono]/route.ts';
import { NextRequest } from 'next/server';

/**
 * DE QUIÉN ES LA CITA que se agenda desde una conversación de WhatsApp.
 *
 * Esta prueba nace de un fallo visto en producción con clics, no de una idea:
 * recepción abrió una conversación, pulsó «Escribir la confirmación», completó
 * tratamiento, día y hora, y mandó. El mensaje salió y la cita quedó en la
 * agenda… a nombre de «Deimar», que es el NOMBRE DEL PERFIL DE WHATSAPP, y sin
 * enlace a ninguna ficha — la única fila de `/admin/citas` sin «Ver ficha»—
 * mientras el paciente de verdad, «dorado horacio baluna ramón», ya estaba
 * registrado desde antes.
 *
 * La causa de raíz era una confusión de dos cosas: el diálogo enseñaba un campo
 * por cada HUECO del texto, y el mensaje de confirmación empieza con
 * «Estimada/o paciente», sin nombre. Sin hueco de nombre no había buscador de
 * pacientes, así que el `contactName` se rellenaba en silencio con el perfil.
 *
 * Así que aquí se vigilan las dos mitades de la separación que lo arregla:
 *
 *  · LA CITA LLEVA EL PACIENTE ELEGIDO. Con ficha, va el `patientId` Y el
 *    `contactName`; a mano, va el nombre sin `patientId`. Y nunca, por ningún
 *    camino, el nombre del perfil sin que nadie lo haya elegido.
 *
 *  · EL MENSAJE SIGUE SIENDO DEL MENSAJE. El hueco de nombre —que solo tiene el
 *    aviso de cita movida— se rellena con el paciente elegido y con el MISMO
 *    recorte que usa el mensaje automático (`primerNombre`), de un solo gesto.
 *
 * Y de paso el tercer fallo de la misma prueba manual: la pregunta de «¿la
 * agendamos?» enseñaba «Teléfono de la cita: +3009100026», sin el 57, porque
 * formateaba antes de normalizar. Aquí se exige que ese texto enseñe CARÁCTER
 * POR CARÁCTER el número que acaba guardado en la base.
 *
 * Lo que se puede decidir sin pintar nada pasa por las funciones puras de
 * `pacienteDeLaCita.ts`; lo que acaba en la base pasa por la RUTA DE VERDAD
 * contra una base DE VERDAD. Lo único doblado es `fetch`, para no llamar a Meta.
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

const CON_NUMERO = '573001112233';
const NUESTRO_NUMERO = '1317116364824953';
const HORA = 60 * 60_000;
const ZONA = 'America/Bogota';

/** El nombre del perfil de WhatsApp: lo que NO debe acabar en la cita solo. */
const PERFIL = 'Deimar';
/** El paciente de verdad, el que ya estaba registrado. */
const PACIENTE = 'dorado horacio baluna ramón';
/** El celular del fallo, escrito como se escribe en el mostrador. */
const CELULAR_A_MANO = '300 910 0026';

/* ── Doble de Meta ──────────────────────────────────────────────────── */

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
  where: { email: 'recepcion.paciente@prueba.co' },
  update: { fullName: 'Paredes Recepción' },
  create: {
    email: 'recepcion.paciente@prueba.co',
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

async function sembrarConversacion(clave: string, wamid: string) {
  await prisma.whatsappMessage.create({
    data: {
      wamid,
      fromPhone: clave,
      toPhoneId: NUESTRO_NUMERO,
      kind: 'text',
      body: 'Buenas, quiero una cita para la caída',
      profileName: PERFIL,
      sentAt: new Date(Date.now() - 3 * HORA),
      raw: { prueba: true },
      needsHuman: true,
      needsHumanReason: 'Quiere agendar',
    },
  });
}

/**
 * Un miércoles futuro a las 10:00 de Pasto, dentro del horario de atención.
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
/** Las 10:00 de ese día en Pasto, en UTC (Pasto es UTC-5). */
const CUANDO = new Date(`${FECHA}T15:00:00.000Z`);

/** La ficha que ya existía antes de todo esto. */
const ficha = await prisma.patient.upsert({
  where: { documentId: '1085301234' },
  update: { fullName: PACIENTE, phone: '573009100026', active: true },
  create: {
    fullName: PACIENTE,
    documentId: '1085301234',
    phone: '573009100026',
    publicToken: 'tok-publico-dorado-horacio',
    active: true,
  },
});

const DE_LA_FICHA: PacienteDeLaFicha = {
  id: ficha.id,
  fullName: ficha.fullName,
  phone: ficha.phone,
  documentId: ficha.documentId,
};

async function limpiar() {
  await prisma.whatsappMessage.deleteMany({});
  await prisma.appointment.deleteMany({});
  enviados = [];
}

/** Lo elegido en el diálogo, con lo mínimo puesto y lo que se le pase encima. */
function eleccion(encima: Partial<EleccionDelDialogo> = {}): EleccionDelDialogo {
  return {
    paciente: null,
    nombre: '',
    serviceId: VALORACION.id,
    tratamiento: VALORACION.name,
    fecha: FECHA,
    hora: '10:00',
    telefono: CELULAR_A_MANO,
    startsAt: CUANDO.toISOString(),
    ...encima,
  };
}

/* ═══════════════════════════════════════════════════════════════════════
 * 1. Cuándo sale el selector de paciente
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 1. Cuándo hay que elegir paciente ───');
{
  /*
   * EL CASO DEL FALLO. El mensaje de confirmación no tiene hueco de nombre, así
   * que antes no salía ningún selector; y aun así se iba a crear una cita.
   */
  ok(
    hayQueElegirPaciente({ agendar: true, pideCita: true, pideNombre: false }) === true,
    'si se agenda, se pide paciente AUNQUE el texto no lleve nombre',
  );
  ok(
    hayQueElegirPaciente({ agendar: true, pideCita: true, pideNombre: true }) === true,
    'y también cuando el texto sí lo lleva',
  );
  /*
   * Desmarcar «Agendar» significa «la cita ya está en la agenda»: no se crea
   * nada, así que no hay ninguna ficha que ligar y el campo no iría a ninguna
   * parte.
   */
  ok(
    hayQueElegirPaciente({ agendar: false, pideCita: true, pideNombre: false }) === false,
    'sin agendar y sin hueco de nombre, no se pide: no se guardaría en ningún sitio',
  );
  ok(
    hayQueElegirPaciente({ agendar: false, pideCita: true, pideNombre: true }) === true,
    'pero sin agendar y CON hueco de nombre sí, porque el mensaje lo escribe',
  );
  ok(
    hayQueElegirPaciente({ agendar: true, pideCita: false, pideNombre: false }) === false,
    'y sin día ni hora no hay cita que agendar, así que tampoco',
  );
}

/* ═══════════════════════════════════════════════════════════════════════
 * 2. Qué falta para agendar, dicho campo por campo
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 2. Lo que falta se dice campo por campo ───');
{
  const sinNombre = queFaltaParaAgendar(eleccion({ nombre: '' }));
  ok(sinNombre !== null, 'sin paciente NO se puede agendar', String(sinNombre));
  ok(
    String(sinNombre).toLowerCase().includes('buscador'),
    'y el aviso manda al buscador de pacientes',
    String(sinNombre),
  );
  ok(
    queFaltaParaAgendar(eleccion({ nombre: 'J' })) !== null,
    'una sola letra no es un nombre',
  );

  ok(
    queFaltaParaAgendar(eleccion({ nombre: PACIENTE, serviceId: '' })) ===
      'Elige el tratamiento.',
    'sin tratamiento se dice el tratamiento',
  );
  ok(
    String(queFaltaParaAgendar(eleccion({ nombre: PACIENTE, hora: '', startsAt: '' }))).includes(
      'horarios libres',
    ),
    'sin hora se manda a la grilla de horarios libres',
  );
  /*
   * El que más falta de todos: la mitad de estas conversaciones no traen número.
   * El aviso tiene que decir QUÉ HACER —pedírselo por el chat— y no «faltan
   * datos».
   */
  const sinTelefono = queFaltaParaAgendar(eleccion({ nombre: PACIENTE, telefono: '' }));
  ok(
    String(sinTelefono).includes('Pídeselo por el chat'),
    'sin teléfono se dice que hay que pedírselo por el chat',
    String(sinTelefono),
  );
  ok(
    queFaltaParaAgendar(eleccion({ nombre: PACIENTE })) === null,
    'y con todo puesto no falta nada',
    String(queFaltaParaAgendar(eleccion({ nombre: PACIENTE }))),
  );
}

/* ═══════════════════════════════════════════════════════════════════════
 * 3. La cita que se arma: con ficha y a mano
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 3. La cita lleva el paciente elegido ───');
{
  const conFicha = armarCitaParaAgendar(
    eleccion({ paciente: DE_LA_FICHA, nombre: DE_LA_FICHA.fullName }),
  );
  ok(conFicha !== null, 'con ficha se puede armar la cita');
  ok(conFicha?.envio.patientId === ficha.id, 'y va el patientId de la ficha', String(conFicha?.envio.patientId));
  ok(
    conFicha?.envio.contactName === PACIENTE,
    'y el contactName del paciente, no el del perfil de WhatsApp',
    String(conFicha?.envio.contactName),
  );
  ok(conFicha?.envio.contactName !== PERFIL, `y desde luego no «${PERFIL}»`);
  ok(conFicha?.resumen.conFicha === true, 'el resumen dice que queda ligada a una ficha');

  /* A mano: paciente nuevo, que es el caso normal de quien escribe por WhatsApp. */
  const aMano = armarCitaParaAgendar(eleccion({ nombre: 'Zenón Jenaro Dorecia' }));
  ok(aMano?.envio.contactName === 'Zenón Jenaro Dorecia', 'a mano va el nombre escrito');
  ok(
    aMano !== null && !('patientId' in aMano.envio),
    'y NO se manda ningún patientId: la clave no va en el cuerpo',
    JSON.stringify(Object.keys(aMano?.envio ?? {})),
  );
  ok(aMano?.resumen.conFicha === false, 'y el resumen dice que va sin ficha');

  /* El nombre queda editable después de elegir la ficha, y el enlace no se cae. */
  const corregido = armarCitaParaAgendar(
    eleccion({ paciente: DE_LA_FICHA, nombre: 'Dorado Horacio Baluna Ramón' }),
  );
  ok(
    corregido?.envio.contactName === 'Dorado Horacio Baluna Ramón',
    'corregir el nombre escribe el nombre corregido',
  );
  ok(
    corregido?.envio.patientId === ficha.id,
    'y NO desliga la ficha: el enlace va por el id, no por el texto',
  );

  /* El cortafuegos: con algo a medias no sale ninguna cita de aquí. */
  ok(armarCitaParaAgendar(eleccion({ nombre: '' })) === null, 'sin paciente no se arma nada');
  ok(
    armarCitaParaAgendar(eleccion({ nombre: PACIENTE, hora: '', startsAt: '' })) === null,
    'y sin hora tampoco',
  );
}

/* ═══════════════════════════════════════════════════════════════════════
 * 4. El celular se rellena de la ficha y se puede corregir
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 4. El celular sale de la ficha ───');
{
  ok(
    telefonoAlElegirPaciente('', DE_LA_FICHA.phone) === '573009100026',
    'con el campo vacío se rellena con el de la ficha',
    telefonoAlElegirPaciente('', DE_LA_FICHA.phone),
  );
  /*
   * Y no pisa el de la conversación: ese es el número que acabamos de ver
   * escribir, y la ficha puede llevar dos años sin tocarse.
   */
  ok(
    telefonoAlElegirPaciente('573001112233', DE_LA_FICHA.phone) === '573001112233',
    'y no pisa el que ya estaba puesto',
  );
  ok(
    telefonoAlElegirPaciente('  ', DE_LA_FICHA.phone) === '573009100026',
    'un campo con solo espacios cuenta como vacío',
  );
  /* Corregirlo a mano es escribir encima, y lo escrito es lo que se manda. */
  ok(
    armarCitaParaAgendar(
      eleccion({ paciente: DE_LA_FICHA, nombre: PACIENTE, telefono: '300 999 8877' }),
    )?.envio.contactPhone === '300 999 8877',
    'y lo que se escriba encima es lo que se manda',
  );

  /* La alternativa solo se ofrece cuando de verdad son dos números distintos. */
  ok(
    elDeLaFichaEsOtro('300 910 0026', '573009100026') === false,
    'el mismo número escrito de dos formas no es «otro número»',
  );
  ok(
    elDeLaFichaEsOtro('573001112233', '573009100026') === true,
    'dos números distintos sí, y se ofrece el de la ficha',
  );
  ok(elDeLaFichaEsOtro('573001112233', '') === false, 'una ficha sin teléfono no ofrece nada');
}

/* ═══════════════════════════════════════════════════════════════════════
 * 5. El hueco de nombre del mensaje, del mismo gesto
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 5. El hueco de nombre se rellena con el paciente elegido ───');
{
  const conHuecos = textoParaElPanel('reagendamiento', null);
  ok(huecosQueFaltan(conHuecos).includes(HUECO_NOMBRE), 'el aviso de cita movida lleva nombre');

  /*
   * Elegir la ficha pone su nombre en el campo, y de ahí sale el hueco. Un solo
   * gesto: no hay que elegir el paciente y además escribir el nombre.
   */
  const valor = textoParaElHueco(HUECO_NOMBRE, { nombre: DE_LA_FICHA.fullName }, conHuecos);
  ok(
    valor === primerNombre(DE_LA_FICHA.fullName),
    'y entra con el MISMO recorte que el mensaje automático',
    `${valor} vs ${primerNombre(DE_LA_FICHA.fullName)}`,
  );
  ok(valor === 'dorado', 'que para «dorado horacio baluna ramón» es «dorado»', String(valor));

  const relleno = rellenarHuecos(conHuecos, {
    nombre: DE_LA_FICHA.fullName,
    tratamiento: VALORACION.name,
    cuando: CUANDO.toISOString(),
  });
  ok(relleno.startsWith('Hola dorado,'), 'el saludo queda con el paciente elegido', relleno.slice(0, 24));
  ok(!relleno.includes(PERFIL), `y el nombre del perfil («${PERFIL}») no aparece en el mensaje`);
  ok(huecosQueFaltan(relleno).length === 0, 'y no queda ningún hueco, así que se puede enviar');
}

/* ═══════════════════════════════════════════════════════════════════════
 * 6. La pregunta de antes de agendar
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 6. El resumen dice la verdad ───');
{
  const cita = armarCitaParaAgendar(
    eleccion({ paciente: DE_LA_FICHA, nombre: PACIENTE, telefono: CELULAR_A_MANO }),
  )!;
  const texto = textoDeLaPreguntaDeAgendar(cita, { quien: PERFIL, telefonoReal: CON_NUMERO });

  /*
   * EL FALLO LITERAL: decía «Teléfono de la cita: +3009100026». Le faltaba el
   * 57 porque formateaba antes de normalizar, y el número quedaba con pinta de
   * roto en el único momento en el que una persona dice «sí» a crear una cita.
   */
  ok(
    texto.includes('Teléfono de la cita: +57 300 910 0026'),
    'el teléfono sale con indicativo y agrupado',
    texto.split('\n').find((l) => l.startsWith('Teléfono')) ?? '',
  );
  ok(!texto.includes('+3009100026'), 'y NO sale el «+3009100026» sin indicativo');
  /* Y lo que de verdad importa: que coincida con lo que el servidor va a guardar. */
  ok(
    texto.includes(`Teléfono de la cita: ${formatPhone(normalizePhone(CELULAR_A_MANO))}`),
    'y es exactamente el que `normalizePhone` va a dejar en la base',
  );
  ok(
    telefonoComoSeGuarda(CELULAR_A_MANO) === normalizePhone(CELULAR_A_MANO),
    'el ayudante del cliente y el del servidor dan lo mismo',
    `${telefonoComoSeGuarda(CELULAR_A_MANO)} vs ${normalizePhone(CELULAR_A_MANO)}`,
  );

  ok(texto.includes(`Paciente: ${PACIENTE}`), 'el paciente es el elegido, no el del perfil');
  ok(texto.includes('ligada a su ficha'), 'y se dice que queda ligada a su ficha');
  /*
   * LO QUE FALTABA: paciente y destinatario pueden ser dos personas. La cita es
   * de «dorado horacio baluna ramón» y el mensaje sale al chat de «Deimar».
   */
  ok(
    texto.includes(PERFIL) && texto.includes('sale por este chat'),
    'y se dice a QUIÉN le va a llegar el mensaje, que puede ser otra persona',
    texto,
  );
  ok(texto.includes(formatPhone(CON_NUMERO)), 'con el número de la conversación');

  /* Sin ficha, se avisa con la consecuencia escrita, que es la fila sin «Ver ficha». */
  const sinFicha = textoDeLaPreguntaDeAgendar(
    armarCitaParaAgendar(eleccion({ nombre: PERFIL }))!,
    { quien: PERFIL, telefonoReal: CON_NUMERO },
  );
  ok(sinFicha.includes('SIN FICHA'), 'una cita sin ficha se dice en voz alta', sinFicha);
  ok(
    !sinFicha.includes('sale por este chat'),
    'y si el paciente ES el de la conversación no se repite el destinatario',
    sinFicha,
  );

  /* Sin teléfono en la conversación (BSUID) el destinatario sigue dicho. */
  const sinNumero = textoDeLaPreguntaDeAgendar(cita, { quien: PERFIL, telefonoReal: null });
  ok(sinNumero.includes('(sin teléfono)'), 'y una conversación sin número lo dice así', sinNumero);
}

/* ═══════════════════════════════════════════════════════════════════════
 * 7. Por la ruta de verdad: la cita queda ligada a la ficha
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 7. La cita se crea con el patientId del paciente elegido ───');
await limpiar();
await sembrarConversacion(CON_NUMERO, 'w.conficha');
{
  const cita = armarCitaParaAgendar(
    eleccion({ paciente: DE_LA_FICHA, nombre: PACIENTE, telefono: CELULAR_A_MANO }),
  )!;

  metaAcepta('wamid.CON_FICHA');
  const { estado } = await enviar(CON_NUMERO, {
    texto: 'Le confirmamos su cita. El día miércoles a las 10:00 am.',
    cita: cita.envio,
  });
  ok(estado === 200, 'se contesta 200', `HTTP ${estado}`);

  const guardadas = await prisma.appointment.findMany({ include: { patient: true } });
  ok(guardadas.length === 1, 'la cita quedó creada', String(guardadas.length));
  ok(guardadas[0]?.patientId === ficha.id, 'CON la ficha del paciente', String(guardadas[0]?.patientId));
  ok(
    guardadas[0]?.patient?.fullName === PACIENTE,
    'así que desde la cita se llega a su ficha: es el «Ver ficha» de la agenda',
    String(guardadas[0]?.patient?.fullName),
  );
  ok(
    guardadas[0]?.contactName === PACIENTE,
    'y el nombre guardado es el del paciente',
    String(guardadas[0]?.contactName),
  );
  ok(guardadas[0]?.contactName !== PERFIL, `y NO «${PERFIL}», que es el nombre del perfil`);

  /* EL TELÉFONO: lo que se enseñó en el resumen es lo que quedó guardado. */
  const enElResumen = textoDeLaPreguntaDeAgendar(cita, {
    quien: PERFIL,
    telefonoReal: CON_NUMERO,
  });
  ok(
    guardadas[0]?.contactPhone === '573009100026',
    'el teléfono quedó normalizado en la base',
    String(guardadas[0]?.contactPhone),
  );
  ok(
    enElResumen.includes(`Teléfono de la cita: ${formatPhone(guardadas[0]!.contactPhone)}`),
    'Y EL RESUMEN ENSEÑÓ ESE MISMO, carácter por carácter',
    `${enElResumen.split('\n').find((l) => l.startsWith('Teléfono'))} vs ${formatPhone(guardadas[0]!.contactPhone)}`,
  );

  /* Y el mensaje salió al chat, no al teléfono de la cita. */
  ok(enviados.length === 1, 'se llamó a Meta una vez', String(enviados.length));
  ok(
    String(enviados[0]?.cuerpo.to) === CON_NUMERO,
    'y el mensaje salió por la conversación, no por el teléfono de la cita',
    String(enviados[0]?.cuerpo.to),
  );

  const hilo = await llamar(leerHilo as never, CON_NUMERO);
  ok(
    (hilo.cuerpo.cita as Record<string, unknown> | null)?.paciente === PACIENTE,
    'y el hilo ya enseña la cita a nombre del paciente',
  );
}

/* ═══════════════════════════════════════════════════════════════════════
 * 8. Un nombre escrito a mano va sin ficha, y eso es correcto
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 8. Paciente nuevo: nombre a mano y sin patientId ───');
await limpiar();
await sembrarConversacion(CON_NUMERO, 'w.amano');
{
  const cita = armarCitaParaAgendar(eleccion({ nombre: 'Zenón Jenaro Dorecia' }))!;

  metaAcepta('wamid.A_MANO');
  const { estado } = await enviar(CON_NUMERO, {
    texto: 'Le confirmamos su cita. El día miércoles a las 10:00 am.',
    cita: cita.envio,
  });
  ok(estado === 200, 'se contesta 200', `HTTP ${estado}`);

  const guardadas = await prisma.appointment.findMany();
  ok(guardadas.length === 1, 'la cita existe', String(guardadas.length));
  ok(guardadas[0]?.patientId === null, 'sin ficha, porque el paciente no está registrado');
  ok(
    guardadas[0]?.contactName === 'Zenón Jenaro Dorecia',
    'con el nombre escrito a mano',
    String(guardadas[0]?.contactName),
  );
}

/* ═══════════════════════════════════════════════════════════════════════
 * 9. Una ficha que ya no existe: no se manda nada
 * ═══════════════════════════════════════════════════════════════════ */

console.log('\n─── 9. patientId que no existe: no sale ningún mensaje ───');
await limpiar();
await sembrarConversacion(CON_NUMERO, 'w.fichafantasma');
{
  /*
   * Pasa de verdad: la ficha se desactiva o se borra mientras el diálogo está
   * abierto. Lo que NO puede pasar es que el mensaje salga prometiendo una cita
   * que la base no aceptó, así que se exige lo mismo que con un horario ocupado:
   * ni cita, ni mensaje.
   */
  metaAcepta('wamid.NO_DEBERIA_SALIR');
  const { estado } = await enviar(CON_NUMERO, {
    texto: 'Le confirmamos su cita. El día miércoles a las 10:00 am.',
    cita: {
      ...armarCitaParaAgendar(eleccion({ nombre: PACIENTE }))!.envio,
      patientId: 'ficha-que-no-existe',
    },
  });

  ok(estado !== 200, 'no se contesta 200', `HTTP ${estado}`);
  ok(enviados.length === 0, 'y NO se llamó a Meta', String(enviados.length));
  ok((await prisma.appointment.count()) === 0, 'y no quedó ninguna cita a medias');
  ok(
    (await prisma.whatsappMessage.count({ where: { fromUserId: null, kind: 'text' } })) === 1,
    'la conversación se queda como estaba',
  );
}

/* ── Limpieza ───────────────────────────────────────────────────────── */

await limpiar();
await prisma.patient.deleteMany({ where: { documentId: '1085301234' } });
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
