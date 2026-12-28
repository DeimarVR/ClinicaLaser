import jwt from 'jsonwebtoken';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { primerNombre } from '../src/lib/mensajesCita.ts';
import { tokenDeEnlace } from '../src/server/lib/tokens.ts';
import { formatLongEs } from '../src/server/lib/datetime.ts';
import {
  buildRescheduleText,
  plantillasLlevanBoton,
  sendAppointmentConfirmation,
  sendAppointmentReminder,
  sendAppointmentReschedule,
  sendTemplate,
} from '../src/server/services/whatsapp.ts';
import { POST as mandarPlantilla } from '../src/app/api/whatsapp/conversaciones/[telefono]/plantilla/route.ts';
import { NextRequest } from 'next/server';

/*
 * El reloj se pone el JUEVES 10 de septiembre: la cita de prueba es el viernes
 * 11, y el recordatorio solo se manda para citas de MAÑANA (dice «tu cita de
 * mañana»). Sin esto la prueba dependería del día en que se corre.
 */
{
  const DESFASE = new Date('2026-09-10T17:00:00.000Z').getTime() - Date.now();
  const Real = Date;
  class Reloj extends Real {
    constructor(...a: unknown[]) {
      if (a.length === 0) super(Real.now() + DESFASE);
      else super(...(a as [string]));
    }
    static now() {
      return Real.now() + DESFASE;
    }
  }
  globalThis.Date = Reloj as DateConstructor;
}

/**
 * El BOTÓN de URL dinámica de las tres plantillas de cita, y su interruptor.
 *
 * Lo que está en juego: las plantillas aprobadas de Meta no llevaban el enlace
 * `…/cita/<manageToken>`, que es el único sitio donde el paciente confirma o
 * cancela con un clic. El arreglo es un botón de URL dinámica en Meta más el
 * parámetro del botón en el envío, y las dos mitades no pueden cambiar en el
 * mismo minuto: Meta rechaza el envío tanto si falta el parámetro como si sobra.
 * De ahí `WHATSAPP_TEMPLATES_CON_BOTON`.
 *
 * Lo que de verdad se vigila aquí son dos cosas opuestas:
 *
 *  · APAGADO, que el cuerpo que se le manda a Meta sea IDÉNTICO al de antes de
 *    que esto existiera. No «parecido»: se compara contra el objeto literal que
 *    producía el código viejo, campo por campo y sin claves de más. Es la única
 *    garantía de que desplegar esto antes de tocar Meta no rompe nada, y es la
 *    mitad que va a estar en producción durante días.
 *
 *  · ENCENDIDO, que aparezca el componente del botón con su forma exacta
 *    (`sub_type: 'url'`, `index: '0'`, un solo parámetro) y que ese parámetro sea
 *    el token A SECAS. Si llevara la URL entera no fallaría nada: le llegaría al
 *    paciente un enlace con el dominio escrito dos veces.
 *
 * Todo pasa por el código real y, en la parte del panel, por la RUTA real contra
 * la base real. Lo único doblado es `fetch`, para no llamar a Meta.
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

/**
 * Igualdad profunda sin mirar el orden de las claves.
 *
 * Hace falta porque la comparación importante de esta prueba es «el cuerpo es el
 * mismo que antes», y con `JSON.stringify` eso dependería de en qué orden el
 * código mete las claves en el objeto — un detalle que a Meta le da igual y que
 * convertiría un refactor inocente en un fallo falso. Lo que sí tiene que
 * coincidir es el juego de claves completo: una clave de más es exactamente el
 * tipo de cambio que Meta rechaza.
 */
function mismo(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => mismo(x, b[i]));
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ca = a as Record<string, unknown>;
  const cb = b as Record<string, unknown>;
  const claves = new Set([...Object.keys(ca), ...Object.keys(cb)]);
  for (const clave of claves) {
    if (!(clave in ca) || !(clave in cb)) return false;
    if (!mismo(ca[clave], cb[clave])) return false;
  }
  return true;
}

/** Para que un fallo diga QUÉ sobraba o faltaba, no solo que no coincidía. */
function diferencia(esperado: unknown, visto: unknown): string {
  return `esperado ${JSON.stringify(esperado)} / visto ${JSON.stringify(visto)}`;
}

/* ── Entorno ────────────────────────────────────────────────────────── */

env.WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.WHATSAPP_API_VERSION = 'v26.0';
env.JWT_SECRET = 'prueba';
env.JWT_EXPIRES_IN = '7d';
env.WHATSAPP_TEMPLATE_CONFIRMATION = 'confirmacion_cita';
env.WHATSAPP_TEMPLATE_REMINDER = 'recordatorio_cita';
env.WHATSAPP_TEMPLATE_RESCHEDULE = 'cita_reprogramada';

const TELEFONO = '573001112233';
const BSUID = 'CO.1145287538227545';
const NUESTRO_NUMERO = '1317116364824953';
const ZONA = 'America/Bogota';
const HORA = 60 * 60_000;

/** Fija, para poder comparar los textos carácter por carácter. */
const CUANDO = new Date('2026-09-11T23:30:00.000Z');

/** Un token con la forma que de verdad sale de `tokenDeEnlace()`. */
const TOKEN_DE_CITA = 'Zm9vYmFyMTIzNDU2Nzg5MEFCQ0RFRg_-x';

/** Enciende o apaga el interruptor como lo deja el esquema de zod: un booleano. */
function interruptor(valor: boolean): void {
  (env as Record<string, unknown>).WHATSAPP_TEMPLATES_CON_BOTON = valor;
}

let enviados: Array<{ url: string; cuerpo: Record<string, unknown> }> = [];
let contador = 0;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  enviados.push({ url: String(url), cuerpo: JSON.parse(String(init?.body ?? '{}')) });
  /*
   * Un `wamid` distinto por llamada. Meta nunca devuelve el mismo dos veces, y
   * con uno fijo la fila de salida del panel choca con la clave única de
   * `whatsapp_messages.wamid`: el envío sale bien pero se guarda mal, y el ruido
   * se parece demasiado a un fallo de lo que esta prueba mide.
   */
  contador += 1;
  return new Response(JSON.stringify({ messages: [{ id: `wamid.BOTON.${contador}` }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}) as typeof fetch;

ponerWhatsappConfigurado(true);
interruptor(false);

const datos = {
  contactName: 'Pilar Valentín Dorecia',
  contactPhone: TELEFONO,
  serviceName: 'Mesoterapia capilar',
  startsAt: CUANDO,
  manageToken: TOKEN_DE_CITA,
};

/** Las tres variables del cuerpo, como las arma el servicio. */
const VARIABLES = [
  primerNombre(datos.contactName),
  datos.serviceName,
  formatLongEs(CUANDO, ZONA),
];

/**
 * El cuerpo que producía el código VIEJO, escrito a mano.
 *
 * Es el patrón de referencia de toda la primera mitad de la prueba, y está
 * escrito como literal a propósito: si se calculara llamando al código nuevo, la
 * comparación no demostraría nada.
 */
function cuerpoDeAntes(nombreEnMeta: string, quien: Record<string, unknown>) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    ...quien,
    type: 'template',
    template: {
      name: nombreEnMeta,
      language: { code: 'es' },
      components: [
        {
          type: 'body',
          parameters: VARIABLES.map((text) => ({ type: 'text', text })),
        },
      ],
    },
  };
}

/** El mismo cuerpo, más el componente del botón: lo que esperamos encendido. */
function cuerpoConBoton(nombreEnMeta: string, quien: Record<string, unknown>, sufijo: string) {
  const base = cuerpoDeAntes(nombreEnMeta, quien);
  return {
    ...base,
    template: {
      ...base.template,
      components: [
        ...base.template.components,
        {
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: sufijo }],
        },
      ],
    },
  };
}

/* ════════════════════════════════════════════════════════════════════
 * 1. El token vale como sufijo de una dirección web
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 1. El `manageToken` sirve como sufijo de URL ───');
{
  /*
   * Meta rechaza un sufijo con saltos de línea, tabuladores o espacios, y un
   * sufijo con `+`, `/` o `=` haría una dirección que no es la que se pretendía.
   * `tokenDeEnlace` usa `base64url`, cuyo alfabeto es justo el que se puede
   * pegar detrás de una barra sin escapar nada. Se comprueban cien de verdad y
   * no uno: el que sale una vez puede ser el que no tiene el carácter raro.
   */
  let todosLimpios = true;
  let unoMalo = '';
  let largo = 0;
  for (let i = 0; i < 100; i += 1) {
    const token = tokenDeEnlace();
    largo = token.length;
    if (!/^[A-Za-z0-9_-]+$/.test(token)) {
      todosLimpios = false;
      unoMalo = token;
    }
  }
  ok(todosLimpios, 'cien tokens seguidos solo llevan letras, cifras, `-` y `_`', unoMalo);
  ok(largo === 32, '  y miden 32 caracteres, muy por debajo del tope de Meta', String(largo));
  ok(
    encodeURIComponent(TOKEN_DE_CITA) === TOKEN_DE_CITA,
    '  y pasar uno por `encodeURIComponent` no lo cambia: no hay nada que escapar',
  );
}

/* ════════════════════════════════════════════════════════════════════
 * 2. APAGADO: el cuerpo es IDÉNTICO al de antes
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 2. Interruptor APAGADO: el cuerpo no cambió nada ───');

interruptor(false);
ok(plantillasLlevanBoton() === false, 'sin la variable puesta el interruptor está apagado');

{
  (env as Record<string, unknown>).WHATSAPP_TEMPLATES_CON_BOTON = undefined;
  ok(plantillasLlevanBoton() === false, '  y con la variable sin definir, también');
  interruptor(false);
}

for (const caso of [
  { nombre: 'confirmación', fn: sendAppointmentConfirmation, plantilla: 'confirmacion_cita' },
  { nombre: 'recordatorio', fn: sendAppointmentReminder, plantilla: 'recordatorio_cita_usted' },
  { nombre: 'reagendamiento', fn: sendAppointmentReschedule, plantilla: 'cita_reprogramada' },
] as const) {
  enviados = [];
  const r = await caso.fn(datos);
  const visto = enviados[0]?.cuerpo;
  const esperado = cuerpoDeAntes(caso.plantilla, { to: TELEFONO });
  ok(r.sent, `la ${caso.nombre} se manda`, r.reason);
  ok(enviados.length === 1, `  con una sola llamada a Meta`, String(enviados.length));
  ok(mismo(visto, esperado), `  y su cuerpo es el de antes, campo por campo`, diferencia(esperado, visto));
  const comps = (visto?.template as Record<string, unknown>)?.components as unknown[];
  ok(comps?.length === 1, '  un solo componente: el del cuerpo', String(comps?.length));
}

{
  /*
   * El caso límite del camino viejo: una plantilla SIN variables mandaba
   * `components: undefined`, y la lista nueva tiene que seguir colapsando a eso.
   * Si saliera `components: []` sería un cambio de cuerpo, aunque parezca lo
   * mismo.
   */
  enviados = [];
  await sendTemplate(TELEFONO, 'plantilla_sin_huecos', []);
  const plantilla = enviados[0]?.cuerpo?.template as Record<string, unknown>;
  ok('components' in plantilla === false, 'sin variables, `components` no viaja (era undefined)',
    JSON.stringify(plantilla));
}

{
  /* La firma vieja con el idioma como cuarto argumento suelto sigue valiendo. */
  enviados = [];
  await sendTemplate(TELEFONO, 'plantilla_en_ingles', ['x'], 'en_US');
  const plantilla = enviados[0]?.cuerpo?.template as Record<string, unknown>;
  ok(
    mismo(plantilla?.language, { code: 'en_US' }),
    'el cuarto argumento como cadena sigue siendo el idioma',
    JSON.stringify(plantilla?.language),
  );
}

{
  /* Y con el objeto nuevo, el idioma va dentro y por defecto sigue siendo «es». */
  enviados = [];
  await sendTemplate(TELEFONO, 'p', ['x'], { idioma: 'pt_BR' });
  ok(
    mismo((enviados[0]?.cuerpo?.template as Record<string, unknown>)?.language, { code: 'pt_BR' }),
    'y dentro del objeto de opciones también',
  );
  enviados = [];
  await sendTemplate(TELEFONO, 'p', ['x'], {});
  ok(
    mismo((enviados[0]?.cuerpo?.template as Record<string, unknown>)?.language, { code: 'es' }),
    'con el objeto vacío el idioma sigue siendo «es»',
  );
}

{
  /* Apagado, pasar el sufijo no añade nada: es el caso del despliegue previo. */
  enviados = [];
  await sendTemplate(TELEFONO, 'confirmacion_cita', VARIABLES, { sufijoDelBoton: TOKEN_DE_CITA });
  const esperado = cuerpoDeAntes('confirmacion_cita', { to: TELEFONO });
  ok(
    mismo(enviados[0]?.cuerpo, esperado),
    'apagado, pasar el sufijo del botón no cambia el cuerpo',
    diferencia(esperado, enviados[0]?.cuerpo),
  );
}

/* ════════════════════════════════════════════════════════════════════
 * 3. ENCENDIDO: aparece el componente del botón
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 3. Interruptor ENCENDIDO: el botón de URL dinámica ───');

interruptor(true);
ok(plantillasLlevanBoton() === true, 'con la variable en true el interruptor está encendido');

for (const caso of [
  { nombre: 'confirmación', fn: sendAppointmentConfirmation, plantilla: 'confirmacion_cita' },
  { nombre: 'recordatorio', fn: sendAppointmentReminder, plantilla: 'recordatorio_cita_usted' },
  { nombre: 'reagendamiento', fn: sendAppointmentReschedule, plantilla: 'cita_reprogramada' },
] as const) {
  enviados = [];
  const r = await caso.fn(datos);
  const visto = enviados[0]?.cuerpo;
  const esperado = cuerpoConBoton(caso.plantilla, { to: TELEFONO }, TOKEN_DE_CITA);
  ok(r.sent, `la ${caso.nombre} se manda`, r.reason);
  ok(mismo(visto, esperado), `  y lleva el cuerpo de antes MÁS el botón`, diferencia(esperado, visto));

  const comps = (visto?.template as Record<string, unknown>)?.components as Array<Record<string, unknown>>;
  ok(comps?.length === 2, '  dos componentes', String(comps?.length));
  ok(comps?.[0]?.type === 'body', '  el del cuerpo va PRIMERO', String(comps?.[0]?.type));
  const boton = comps?.[1] ?? {};
  ok(boton.type === 'button', '  el segundo es de tipo button', String(boton.type));
  ok(boton.sub_type === 'url', '  con sub_type «url»', String(boton.sub_type));
  ok(boton.index === '0', '  e index «0», la cadena y no el número', JSON.stringify(boton.index));
  const params = boton.parameters as Array<Record<string, unknown>>;
  ok(params?.length === 1, '  con un único parámetro', String(params?.length));
  ok(params?.[0]?.type === 'text', '  de tipo text', String(params?.[0]?.type));
  ok(params?.[0]?.text === TOKEN_DE_CITA, '  y el token tal cual', String(params?.[0]?.text));
  /*
   * La trampa que esta prueba existe para cazar: la base de la URL la pone la
   * plantilla en Meta. Si el sufijo llevara el dominio o el `/cita/`, el enlace
   * le llegaría al paciente con el camino repetido y no abriría nada.
   */
  ok(
    !String(params?.[0]?.text).includes('/') && !String(params?.[0]?.text).includes('http'),
    '  y NO la URL entera: ni dominio ni barras',
    String(params?.[0]?.text),
  );
  ok(
    !String(params?.[0]?.text).includes(env.PUBLIC_WEB_URL),
    '  ni un trozo de PUBLIC_WEB_URL',
  );
}

{
  /*
   * Encendido pero sin sufijo: NO se manda el componente. Es lo que protege a
   * cualquier otra plantilla que no tenga botón, y la alternativa —mandar el
   * componente con el hueco vacío— la rechaza Meta por número de parámetros.
   */
  enviados = [];
  await sendTemplate(TELEFONO, 'otra_plantilla', VARIABLES);
  const comps = (enviados[0]?.cuerpo?.template as Record<string, unknown>)?.components as unknown[];
  ok(comps?.length === 1, 'encendido y sin sufijo, no se inventa ningún botón', String(comps?.length));

  enviados = [];
  await sendTemplate(TELEFONO, 'otra_plantilla', VARIABLES, { sufijoDelBoton: '' });
  const vacios = (enviados[0]?.cuerpo?.template as Record<string, unknown>)?.components as unknown[];
  ok(vacios?.length === 1, '  y con el sufijo en cadena vacía, tampoco', String(vacios?.length));

  enviados = [];
  await sendTemplate(TELEFONO, 'otra_plantilla', VARIABLES, { sufijoDelBoton: null });
  const nulos = (enviados[0]?.cuerpo?.template as Record<string, unknown>)?.components as unknown[];
  ok(nulos?.length === 1, '  y con el sufijo en nulo, tampoco', String(nulos?.length));
}

/* ════════════════════════════════════════════════════════════════════
 * 4. Los dos destinos: teléfono y BSUID
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 4. El botón llega igual por teléfono y por BSUID ───');
{
  interruptor(true);
  enviados = [];
  await sendTemplate({ telefono: TELEFONO }, 'confirmacion_cita', VARIABLES, {
    sufijoDelBoton: TOKEN_DE_CITA,
  });
  const porTelefono = cuerpoConBoton('confirmacion_cita', { to: TELEFONO }, TOKEN_DE_CITA);
  ok(
    mismo(enviados[0]?.cuerpo, porTelefono),
    'con teléfono va por `to` y con el botón dentro',
    diferencia(porTelefono, enviados[0]?.cuerpo),
  );

  enviados = [];
  await sendTemplate({ userId: BSUID }, 'confirmacion_cita', VARIABLES, {
    sufijoDelBoton: TOKEN_DE_CITA,
  });
  const porBsuid = cuerpoConBoton('confirmacion_cita', { recipient: BSUID }, TOKEN_DE_CITA);
  ok(
    mismo(enviados[0]?.cuerpo, porBsuid),
    'sin teléfono va por `recipient` y con el MISMO botón',
    diferencia(porBsuid, enviados[0]?.cuerpo),
  );
  ok(!('to' in (enviados[0]?.cuerpo ?? {})), '  y sin `to`');

  /* Y los dos a la vez: manda el teléfono, como define Meta. */
  enviados = [];
  await sendTemplate({ telefono: TELEFONO, userId: BSUID }, 'confirmacion_cita', VARIABLES, {
    sufijoDelBoton: TOKEN_DE_CITA,
  });
  ok(enviados[0]?.cuerpo?.to === TELEFONO, 'con los dos, gana el teléfono', String(enviados[0]?.cuerpo?.to));
  ok(!('recipient' in (enviados[0]?.cuerpo ?? {})), '  y el BSUID no viaja');

  /* Sin ninguno de los dos no se llama a Meta, encendido o apagado. */
  enviados = [];
  const r = await sendTemplate({}, 'confirmacion_cita', VARIABLES, { sufijoDelBoton: TOKEN_DE_CITA });
  ok(!r.sent, 'sin destinatario no se manda', r.reason);
  ok(enviados.length === 0, '  y no se llama a Meta', String(enviados.length));
}

/* ════════════════════════════════════════════════════════════════════
 * 5. Sin plantilla configurada sigue saliendo el texto libre
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 5. Sin plantilla: el texto libre con su enlace, intacto ───');
{
  const guardadas = {
    c: env.WHATSAPP_TEMPLATE_CONFIRMATION,
    r: env.WHATSAPP_TEMPLATE_REMINDER,
    g: env.WHATSAPP_TEMPLATE_RESCHEDULE,
  };
  delete (env as Record<string, unknown>).WHATSAPP_TEMPLATE_CONFIRMATION;
  delete (env as Record<string, unknown>).WHATSAPP_TEMPLATE_REMINDER;
  delete (env as Record<string, unknown>).WHATSAPP_TEMPLATE_RESCHEDULE;

  /*
   * Con el interruptor ENCENDIDO: el interruptor habla de las plantillas, y sin
   * plantilla configurada el camino es el texto libre igual que siempre. Si
   * encender la variable cambiara el respaldo, encenderla dejaría sin enlace a
   * quien todavía no tiene plantillas.
   */
  /*
   * OJO con una creencia que resultó falsa, y que conviene que quede clavada
   * aquí: de los tres textos de respaldo, SOLO el del reagendamiento lleva el
   * enlace `…/cita/<token>`. Los de confirmación y recordatorio nunca lo han
   * llevado — piden al paciente que conteste al WhatsApp del centro, y la
   * respuesta la marca a mano el mostrador—. Se puede comprobar en
   * `src/lib/mensajesCita.ts`: `enlace` solo lo recibe `textoReagendamientoCita`.
   *
   * Por eso el botón no «devuelve» nada en dos de los tres casos: en la
   * confirmación y el recordatorio es la PRIMERA vez que el paciente va a poder
   * confirmar con un clic. Y por eso lo que hay que exigir aquí es que el texto
   * de respaldo siga diciendo exactamente lo que decía: con interruptor o sin
   * él, estos textos no se tocan.
   */
  const CON_ENLACE = { confirmación: false, recordatorio: false, reagendamiento: true } as const;

  for (const paso of [true, false]) {
    interruptor(paso);
    for (const caso of [
      { nombre: 'confirmación', fn: sendAppointmentConfirmation },
      { nombre: 'recordatorio', fn: sendAppointmentReminder },
      { nombre: 'reagendamiento', fn: sendAppointmentReschedule },
    ] as const) {
      enviados = [];
      const r = await caso.fn(datos);
      const cuerpo = enviados[0]?.cuerpo ?? {};
      const texto = String((cuerpo.text as Record<string, unknown>)?.body ?? '');
      const enlace = `${env.PUBLIC_WEB_URL}/cita/${TOKEN_DE_CITA}`;
      ok(r.sent, `[interruptor ${paso}] la ${caso.nombre} sale en texto libre`, r.reason);
      ok(cuerpo.type === 'text', `  y va como texto, no como plantilla`, String(cuerpo.type));
      ok(!('template' in cuerpo), `  sin ningún bloque de plantilla`);
      if (CON_ENLACE[caso.nombre]) {
        ok(texto.includes(enlace), `  y lleva el enlace de gestión ENTERO`, texto.slice(-80));
      } else {
        ok(
          !texto.includes('/cita/'),
          `  y sigue SIN enlace de gestión, como siempre (pide respuesta por WhatsApp)`,
          texto.slice(-60),
        );
        ok(
          texto.includes(env.CLINIC_WHATSAPP.slice(-4)),
          `  con el WhatsApp del centro para contestar`,
        );
      }
    }
  }

  /* El texto del reagendamiento, palabra por palabra, no se tocó. */
  interruptor(true);
  const texto = buildRescheduleText(datos);
  ok(
    texto.endsWith(`${env.PUBLIC_WEB_URL}/cita/${TOKEN_DE_CITA}`),
    'el texto de respaldo termina con el enlace, como antes',
    texto.slice(-60),
  );

  env.WHATSAPP_TEMPLATE_CONFIRMATION = guardadas.c;
  env.WHATSAPP_TEMPLATE_REMINDER = guardadas.r;
  env.WHATSAPP_TEMPLATE_RESCHEDULE = guardadas.g;
}

/* ════════════════════════════════════════════════════════════════════
 * 6. La ruta de plantillas del panel, contra la base de verdad
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 6. La ruta del panel manda el botón con el token de la cita ───');

const usuario = await prisma.user.upsert({
  where: { email: 'recepcion.boton@prueba.co' },
  update: { fullName: 'Paredes Recepción' },
  create: {
    email: 'recepcion.boton@prueba.co',
    passwordHash: 'x',
    fullName: 'Paredes Recepción',
    role: 'RECEPCION',
  },
});

const SESION = jwt.sign(
  { sub: usuario.id, email: usuario.email, role: usuario.role, fullName: usuario.fullName },
  'prueba',
  { expiresIn: '7d' },
);

const servicio = await prisma.service.upsert({
  where: { slug: 'mesoterapia-boton-prueba' },
  update: { name: 'Mesoterapia capilar' },
  create: {
    slug: 'mesoterapia-boton-prueba',
    name: 'Mesoterapia capilar',
    shortDesc: 'x',
    description: 'x',
  },
});

async function sembrarCita(token: string) {
  return prisma.appointment.create({
    data: {
      serviceId: servicio.id,
      contactName: 'Pilar Valentín Dorecia',
      contactPhone: TELEFONO,
      startsAt: CUANDO,
      endsAt: new Date(CUANDO.getTime() + HORA),
      manageToken: token,
    },
  });
}

async function sembrarHilo(clave: string, bsuid: string | null, citaId: string) {
  await prisma.whatsappMessage.create({
    data: {
      wamid: `wamid.${Math.random().toString(36).slice(2)}`,
      fromPhone: clave,
      fromUserId: bsuid,
      toPhoneId: NUESTRO_NUMERO,
      kind: 'text',
      body: 'Buenas, ¿a qué hora era mi cita?',
      profileName: 'Pilar Valentín',
      sentAt: new Date(Date.now() - 50 * HORA),
      raw: { prueba: true },
      handledAt: new Date(),
      appointmentId: citaId,
    },
  });
}

async function limpiar() {
  await prisma.whatsappMessage.deleteMany({});
  await prisma.appointment.deleteMany({ where: { serviceId: servicio.id } });
  enviados = [];
}

async function mandarDesdeElPanel(clave: string, plantilla: string) {
  const peticion = new NextRequest(
    `https://clinilaser.vercel.app/api/whatsapp/conversaciones/${encodeURIComponent(clave)}/plantilla`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${SESION}` },
      body: JSON.stringify({ plantilla }),
    },
  );
  const r = await mandarPlantilla(peticion as never, { params: { telefono: clave } } as never);
  return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
}

/* 6.a — APAGADO: la ruta manda exactamente lo que mandaba antes. */
{
  await limpiar();
  interruptor(false);
  const cita = await sembrarCita(TOKEN_DE_CITA);
  await sembrarHilo(TELEFONO, null, cita.id);

  const r = await mandarDesdeElPanel(TELEFONO, 'confirmacion');
  const esperado = cuerpoDeAntes('confirmacion_cita', { to: TELEFONO });
  ok(r.estado === 200, 'apagado, la ruta del panel manda la plantilla', JSON.stringify(r.cuerpo).slice(0, 140));
  ok(
    mismo(enviados[0]?.cuerpo, esperado),
    '  y su cuerpo es el de antes, campo por campo',
    diferencia(esperado, enviados[0]?.cuerpo),
  );
}

/* 6.b — ENCENDIDO: la ruta lee el `manageToken` de la cita y lo manda. */
{
  await limpiar();
  interruptor(true);
  const cita = await sembrarCita(TOKEN_DE_CITA);
  await sembrarHilo(TELEFONO, null, cita.id);

  for (const plantilla of ['confirmacion', 'recordatorio', 'reagendamiento'] as const) {
    const nombres = {
      confirmacion: 'confirmacion_cita',
      recordatorio: 'recordatorio_cita_usted',
      reagendamiento: 'cita_reprogramada',
    } as const;
    enviados = [];
    const r = await mandarDesdeElPanel(TELEFONO, plantilla);
    const esperado = cuerpoConBoton(nombres[plantilla], { to: TELEFONO }, TOKEN_DE_CITA);
    ok(r.estado === 200, `encendido, «${plantilla}» sale desde el panel`, JSON.stringify(r.cuerpo).slice(0, 140));
    ok(
      mismo(enviados[0]?.cuerpo, esperado),
      `  con el botón y el token de LA CITA de la conversación`,
      diferencia(esperado, enviados[0]?.cuerpo),
    );
  }
}

/* 6.c — El token que manda es el de la cita leída, no uno cualquiera. */
{
  await limpiar();
  interruptor(true);
  /*
   * Dos citas: una vieja sin relación y la de la conversación. Si la ruta cogiera
   * «la última cita» en vez de la del hilo, el paciente recibiría el enlace de la
   * cita de otra persona — que le dejaría confirmar o CANCELAR una cita ajena.
   */
  const otra = await sembrarCita('token-de-OTRA-cita-que-no-toca');
  const cita = await sembrarCita(TOKEN_DE_CITA);
  await sembrarHilo(TELEFONO, null, cita.id);

  enviados = [];
  await mandarDesdeElPanel(TELEFONO, 'confirmacion');
  const comps = (enviados[0]?.cuerpo?.template as Record<string, unknown>)
    ?.components as Array<Record<string, unknown>>;
  const sufijo = (comps?.[1]?.parameters as Array<{ text: string }>)?.[0]?.text;
  ok(sufijo === TOKEN_DE_CITA, 'el sufijo es el token de la cita del hilo', String(sufijo));
  ok(sufijo !== otra.manageToken, '  y nunca el de otra cita de la base');
}

/* 6.d — Conversación SIN teléfono (BSUID): el botón va igual. */
{
  await limpiar();
  interruptor(true);
  const cita = await sembrarCita(TOKEN_DE_CITA);
  await sembrarHilo(BSUID, BSUID, cita.id);

  enviados = [];
  const r = await mandarDesdeElPanel(BSUID, 'recordatorio');
  const esperado = cuerpoConBoton('recordatorio_cita_usted', { recipient: BSUID }, TOKEN_DE_CITA);
  ok(r.estado === 200, 'por BSUID la ruta también manda', JSON.stringify(r.cuerpo).slice(0, 140));
  ok(
    mismo(enviados[0]?.cuerpo, esperado),
    '  por `recipient` y con el mismo botón',
    diferencia(esperado, enviados[0]?.cuerpo),
  );
}

/* 6.e — Cita sin `manageToken`: encendido NO se manda; apagado, igual que antes. */
{
  await limpiar();
  interruptor(true);
  const cita = await sembrarCita('');
  await sembrarHilo(TELEFONO, null, cita.id);

  enviados = [];
  const r = await mandarDesdeElPanel(TELEFONO, 'confirmacion');
  ok(r.estado === 422, 'encendido y sin token, la ruta se niega con 422', String(r.estado));
  ok(enviados.length === 0, '  y NO llama a Meta', String(enviados.length));
  ok(
    String(r.cuerpo.message ?? '').includes('enlace de gestión'),
    '  y explica qué pasa, no devuelve el error crudo de Meta',
    String(r.cuerpo.message ?? '').slice(0, 120),
  );

  /*
   * Apagado, la misma cita se avisa sin problema: la plantilla de Meta todavía no
   * tiene botón, así que al token no le hace falta existir. Negarse también aquí
   * sería romper un envío que hoy funciona.
   */
  interruptor(false);
  enviados = [];
  const r2 = await mandarDesdeElPanel(TELEFONO, 'confirmacion');
  ok(r2.estado === 200, 'apagado, la misma cita sin token se avisa igual que hoy', String(r2.estado));
  ok(
    mismo(enviados[0]?.cuerpo, cuerpoDeAntes('confirmacion_cita', { to: TELEFONO })),
    '  con el cuerpo de siempre',
    diferencia(cuerpoDeAntes('confirmacion_cita', { to: TELEFONO }), enviados[0]?.cuerpo),
  );
}

/* 6.f — Sin cita asociada sigue contestando lo de antes, encendido o apagado. */
{
  await limpiar();
  interruptor(true);
  await prisma.whatsappMessage.create({
    data: {
      wamid: `wamid.${Math.random().toString(36).slice(2)}`,
      fromPhone: TELEFONO,
      toPhoneId: NUESTRO_NUMERO,
      kind: 'text',
      body: 'Hola',
      sentAt: new Date(),
      raw: {},
      handledAt: new Date(),
    },
  });
  enviados = [];
  const r = await mandarDesdeElPanel(TELEFONO, 'confirmacion');
  ok(r.estado === 422, 'sin cita asociada sigue siendo 422', String(r.estado));
  ok(
    (r.cuerpo.details as Record<string, unknown>)?.sinCita === true ||
      String(r.cuerpo.message ?? '').includes('no tiene ninguna cita'),
    '  con el mismo motivo de siempre',
    JSON.stringify(r.cuerpo).slice(0, 160),
  );
  ok(enviados.length === 0, '  y sin llamar a Meta');
}

await limpiar();
interruptor(false);
ponerWhatsappConfigurado(false);

console.log('\n════════════════════════════════');
console.log(`${total - malos} / ${total} aserciones`);
if (malos) {
  console.log('\nFallos:');
  for (const f of fallos) console.log('  ·', f);
  console.log(`\n${malos} FALLOS`);
} else {
  console.log('\nTODO BIEN');
}
process.exit(malos ? 1 : 0);
