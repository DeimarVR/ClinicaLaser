/**
 * EL ENCHUFE: webhook de Meta  ─→  cerebro del bot.
 *
 * Lo que se prueba aquí es lo que pasa DESPUÉS de guardar (de eso ya se encarga
 * `t-webhook.ts`): agrupar por número, contestar una sola vez, el tope por
 * entrega, qué queda escrito en la base, y sobre todo que a nadie se le conteste
 * dos veces cuando Meta reenvía.
 *
 * Nada habla con fuera: Groq y la Cloud API de WhatsApp se sustituyen por un
 * doble sobre `globalThis.fetch` que distingue por URL y cuenta cada uno aparte.
 * La base es la de verdad (Postgres en el 5433) y la ruta es la de verdad.
 */
import { festivoDe } from '../src/lib/festivos.ts';
import { parteHumana, parteTecnica } from '../src/lib/motivoEscalado.ts';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { createHmac } from 'node:crypto';
import {
  atenderEntrantes,
  atenderPendientes,
  historialDe,
} from '../src/server/modules/bot/whatsapp.ts';
import { loQueYaSeSabe } from '../src/server/modules/bot/memoria.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import { hoyEnLaClinica } from '../src/server/modules/asistente/lenguaje.ts';
import type { MensajeEntrante } from '../src/server/modules/whatsapp/webhook.service.ts';
import { textoDelMensaje } from '../src/server/modules/whatsapp/webhook.service.ts';
import {
  GET as verificar,
  POST as entrar,
} from '../src/app/api/whatsapp/webhook/route.ts';
import { leerOrden, fechaDeLaOrden, rangoDeLaOrden } from '../src/server/modules/bot/doctora.ts';
import { avisarAlEquipo } from '../src/server/modules/bot/equipo.ts';
import { getAvailability, assertSlotIsFree } from '../src/server/services/availability.ts';
import { reschedule } from '../src/server/modules/appointments/appointments.service.ts';
import { quienAtiende } from '../src/lib/quienAtiende.ts';
import { descuentoPorPromociones } from '../src/lib/promociones.ts';
import { herramientaDelPanel } from '../src/server/modules/panel/herramientas.ts';
import { olvidar as olvidarConocimiento, conocimiento as conocimientoDelBot } from '../src/server/modules/bot/conocimiento.ts';
import { laHaceLaDoctora } from '../src/server/modules/agenda/quienAtiendeLaCita.ts';
import { parseZonedDateTime } from '../src/server/lib/datetime.ts';
// `next/server` AL FINAL: si no, Node lanza ERR_AMBIGUOUS_MODULE_SYNTAX.
import { NextRequest } from 'next/server';

/* ================================================================== *
 * Contabilidad
 * ================================================================== */

let total = 0;
let malos = 0;
const FALLOS: string[] = [];
/** Los tres pecados capitales: doble respuesta, mensaje perdido, excepción suelta. */
const GRAVES: string[] = [];

function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) {
    malos += 1;
    FALLOS.push(`${texto}${extra ? `  ||  ${extra}` : ''}`);
  }
}

/** Como `ok`, pero el fallo va además a la lista de lo grave. */
function grave(cond: boolean, texto: string, extra = '') {
  ok(cond, texto, extra);
  if (!cond) GRAVES.push(`${texto}${extra ? `  ||  ${extra}` : ''}`);
}

function nota(texto: string) {
  console.log('  ··   ', texto);
}

/* ================================================================== *
 * El entorno de prueba
 * ================================================================== */

const SECRETO = 'secreto-de-la-app';
const CLINICA = '573009100015'; // env.CLINIC_WHATSAPP: los avisos internos van aquí.

env.GROQ_API_KEY = 'gsk_clave_de_prueba_que_no_existe';
env.GROQ_MODEL = 'openai/gpt-oss-120b';
(env as Record<string, unknown>).AI_AGENT_ENABLED = true;
(env as Record<string, unknown>).AI_TOPE_DIARIO = 0;
(env as Record<string, unknown>).AI_TOPE_MENSUAL = 0;
env.WHATSAPP_API_VERSION = 'v21.0';
env.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
// El camino bueno: con esto `sendText` sale de verdad hacia graph.facebook.com.
ponerWhatsappConfigurado(true);

/* ------------------------------------------------------------------ *
 * El doble de fetch: Groq por un lado, la Cloud API por el otro
 * ------------------------------------------------------------------ */

interface LlamadaGroq {
  cuerpo: {
    messages: Array<{ role: string; content: string | null }>;
    tools?: unknown[];
    [k: string]: unknown;
  };
  /** El mensaje del paciente tal como llegó envuelto. */
  pregunta: string;
}
interface Envio {
  to: string;
  body: string;
}

const groq: LlamadaGroq[] = [];
const envios: Envio[] = [];

type Guion = (pregunta: string, cuerpo: LlamadaGroq['cuerpo']) => Response | Promise<Response>;

function respGroq(mensaje: Record<string, unknown>, estado = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: mensaje }] }), {
    status: estado,
    headers: { 'content-type': 'application/json' },
  });
}

const RESPUESTA_NORMAL = 'Claro que sí, con gusto te ayudo. ¿Qué día te sirve mejor?';

function texto(t: string): Response {
  return respGroq({ content: t, tool_calls: [] });
}
function conHerramienta(nombre: string, argumentos: unknown, t: string | null = null): Response {
  return respGroq({
    content: t,
    tool_calls: [
      {
        id: 'call_1',
        type: 'function',
        function: {
          name: nombre,
          arguments: typeof argumentos === 'string' ? argumentos : JSON.stringify(argumentos),
        },
      },
    ],
  });
}
function errorGroq(estado = 500): Response {
  return new Response(JSON.stringify({ error: { type: 'server_error', code: 'oops' } }), {
    status: estado,
    headers: { 'content-type': 'application/json' },
  });
}

/** Lo que contesta Groq. Se reemplaza en cada sección. */
let guion: Guion = () => texto(RESPUESTA_NORMAL);
/** Lo que contesta la Cloud API de WhatsApp. */
let guionMeta: () => Response = () =>
  new Response(JSON.stringify({ messages: [{ id: `wamid.salida.${envios.length}` }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

/** Plantillas que Meta «todavía no aprobó»: se rechazan. */
const plantillasSinAprobar = new Set<string>();
const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);

  if (url.includes('api.groq.com')) {
    const cuerpo = JSON.parse(String(opciones?.body ?? '{}')) as LlamadaGroq['cuerpo'];
    /*
     * El ÚLTIMO mensaje con role `user`, no el primero: cuando hay historial,
     * los turnos viejos de la persona también van como `user` y el primero
     * sería un turno de ayer, no lo que se está atendiendo.
     */
    const usuarios = (cuerpo.messages ?? []).filter((m) => m.role === 'user');
    const delPaciente = usuarios[usuarios.length - 1]?.content ?? '';
    groq.push({ cuerpo, pregunta: delPaciente });
    return guion(delPaciente, cuerpo);
  }

  if (url.includes('graph.facebook.com')) {
    const cuerpo = JSON.parse(String(opciones?.body ?? '{}')) as {
      to?: string;
      text?: { body?: string };
    };
    envios.push({ to: String(cuerpo.to ?? ''), body: String(cuerpo.text?.body ?? '') });
    // Una plantilla que Meta todavía no aprueba: se rechaza (ver la sección de la doctora).
    const plantilla = (cuerpo as { template?: { name?: string } }).template?.name;
    if (plantilla && plantillasSinAprobar.has(plantilla)) {
      envios.pop();
      return new Response(JSON.stringify({ error: { code: 132001, message: 'Template name does not exist in the translation' } }), { status: 404 });
    }
    return guionMeta();
  }

  return fetchDeVerdad(entrada as never, opciones);
}) as typeof fetch;

/* ------------------------------------------------------------------ *
 * Utilidades de medición
 * ------------------------------------------------------------------ */

/** Los envíos hechos AL PACIENTE (los avisos internos a la clínica no cuentan). */
const alPaciente = (tel: string) => envios.filter((e) => e.to === tel);
const aLaClinica = () => envios.filter((e) => e.to === CLINICA);

function marca() {
  return { groq: groq.length, envios: envios.length };
}
function desde(m: { groq: number; envios: number }) {
  return { groq: groq.length - m.groq, envios: envios.length - m.envios };
}
function reiniciar() {
  groq.length = 0;
  envios.length = 0;
  guion = () => texto(RESPUESTA_NORMAL);
  guionMeta = () =>
    new Response(JSON.stringify({ messages: [{ id: `wamid.salida.${envios.length}` }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
}

const limpiar = () => prisma.whatsappMessage.deleteMany({});

/* ------------------------------------------------------------------ *
 * Cargas de Meta y llamadas a la ruta
 * ------------------------------------------------------------------ */

const firmar = (cuerpo: string, secreto = SECRETO) =>
  'sha256=' + createHmac('sha256', secreto).update(cuerpo, 'utf8').digest('hex');

async function mandar(cuerpo: string, firma: string | null = firmar(cuerpo)) {
  const r = await entrar(
    new NextRequest('https://clinilaser.vercel.app/api/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(firma ? { 'x-hub-signature-256': firma } : {}),
      },
      body: cuerpo,
    }) as never,
    {} as never,
  );
  const crudo = await r.text();
  let cuerpoSalida: Record<string, unknown> = {};
  try {
    cuerpoSalida = JSON.parse(crudo) as Record<string, unknown>;
  } catch {
    /* no era JSON */
  }
  return { estado: r.status, crudo, cuerpo: cuerpoSalida };
}

interface Msg {
  wamid: string;
  de: string;
  texto?: string | null;
  ts: number;
  tipo?: string;
  nombre?: string;
  /** Para los tipos sin `text.body` (image, audio...). */
  extra?: Record<string, unknown>;
}

/** La carga REAL de Meta: entry[].changes[].value con metadata, contacts y messages. */
function cargaMeta(msgs: Msg[]): string {
  const nombres = new Map<string, string>();
  for (const m of msgs) if (m.nombre) nombres.set(m.de, m.nombre);

  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '2058243428028906',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '573009100016',
                phone_number_id: '1344313322100989',
              },
              contacts: [...nombres].map(([wa, nombre]) => ({
                profile: { name: nombre },
                wa_id: wa,
              })),
              messages: msgs.map((m) => ({
                id: m.wamid,
                from: m.de,
                timestamp: String(m.ts),
                type: m.tipo ?? 'text',
                ...(m.extra ?? (m.texto === null ? {} : { text: { body: m.texto ?? '' } })),
              })),
            },
          },
        ],
      },
    ],
  });
}

/** Un `MensajeEntrante` para llamar a `atenderEntrantes` sin pasar por la ruta. */
function entrante(p: Partial<MensajeEntrante> & { wamid: string; fromPhone: string }): MensajeEntrante {
  return {
    toPhoneId: '1344313322100989',
    kind: 'text',
    body: 'quiero una cita',
    profileName: null,
    sentAt: new Date(T0),
    raw: { id: p.wamid } as never,
    ...p,
  };
}

/** Mete las filas en la base como si ya las hubiera guardado el webhook. */
async function sembrarFilas(ms: MensajeEntrante[]) {
  for (const m of ms) await prisma.whatsappMessage.create({ data: m });
}

const fila = (wamid: string) => prisma.whatsappMessage.findUnique({ where: { wamid } });
const filasDe = (tel: string) =>
  prisma.whatsappMessage.findMany({ where: { fromPhone: tel }, orderBy: { sentAt: 'asc' } });

/* ------------------------------------------------------------------ *
 * Números y relojes
 * ------------------------------------------------------------------ */

const T0 = 1760000000_000; // 2025-10-09T07:33:20Z
const SEG = 1000;
const MIN = 60 * SEG;
const HORA = 3600 * SEG;
const DIA = 24 * HORA;

let contadorTel = 0;
/** Un número nuevo, en el formato que manda Meta (57 + 10 dígitos). */
function tel(): string {
  contadorTel += 1;
  return `573${String(100000000 + contadorTel)}`;
}

const DIAS_MS = 86_400_000;
function masDias(k: string, n: number): string {
  const [a, m, d] = k.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}
function dow(k: string): number {
  const [a, m, d] = k.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}
function laborableDesde(k: string): string {
  let x = k;
  while (dow(x) === 0 || dow(x) === 6 || festivoDe(x)) x = masDias(x, 1);
  return x;
}

/* ================================================================== *
 * Puesta a punto
 * ================================================================== */

await sembrar();
olvidar();
const HOY = hoyEnLaClinica();
const DIA_LIBRE = laborableDesde(masDias(HOY, 5));
console.log(`### banco listo — hoy=${HOY}, día para agendar=${DIA_LIBRE}\n`);

// Comprobación de cordura: si esto falla, todo lo demás mide otra cosa.
{
  reiniciar();
  await limpiar();
  const t = tel();
  const m = entrante({ wamid: 'wamid.cordura', fromPhone: t, body: 'quiero una cita' });
  await sembrarFilas([m]);
  const r = await atenderEntrantes([m]);
  ok(groq.length === 1, '0) el doble de Groq se usa (la IA está encendida)', `${groq.length} llamadas`);
  ok(r.contestados === 1, '0) y el cerebro contestó', JSON.stringify(r));
  ok(
    alPaciente(t).length === 1,
    '0) y el envío de WhatsApp sale de verdad hacia graph.facebook.com',
    `${alPaciente(t).length} envíos`,
  );
  ok(r.enviados === 1, '0) y se cuenta como enviado', JSON.stringify(r));
}

/* ================================================================== *
 * 1) AGRUPACIÓN POR NÚMERO
 * ================================================================== */
console.log('\n═══ 1) Tres mensajes seguidos son UNA conversación ═══');
{
  reiniciar();
  await limpiar();
  const t = tel();
  // Desordenados en el array, como los puede entregar Meta.
  const nuevos = [
    entrante({ wamid: 'wamid.g2', fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0 + 4 * SEG) }),
    entrante({ wamid: 'wamid.g3', fromPhone: t, body: 'para mañana si se puede', sentAt: new Date(T0 + 9 * SEG) }),
    entrante({ wamid: 'wamid.g1', fromPhone: t, body: 'hola', sentAt: new Date(T0), profileName: 'Juan Moncayo' }),
  ];
  await sembrarFilas(nuevos);
  const r = await atenderEntrantes(nuevos);

  grave(
    alPaciente(t).length === 1,
    'se le contesta UNA sola vez, no tres',
    `${alPaciente(t).length} envíos a ${t}`,
  );
  ok(groq.length === 1, 'y se gasta UNA conversación de Groq, no tres', `${groq.length}`);
  ok(r.contestados === 1, 'el resultado dice un contestado', JSON.stringify(r));
  ok(r.enviados === 1, 'y un enviado', JSON.stringify(r));

  const p = groq[0]?.pregunta ?? '';
  ok(
    p.includes('hola\nquiero una cita\npara mañana si se puede'),
    'el cerebro recibe los tres mensajes unidos y EN ORDEN por sentAt',
    JSON.stringify(p.slice(0, 120)),
  );
  ok(p.indexOf('hola') < p.indexOf('quiero una cita'), 'el primero va primero');
  ok(p.indexOf('quiero una cita') < p.indexOf('para mañana'), 'y el último va último');
  ok(
    (groq[0]?.cuerpo.messages[0]?.content ?? '').includes('Juan Moncayo'),
    'el nombre del perfil llega al prompt aunque venga en el mensaje más viejo',
  );
  ok(
    (groq[0]?.cuerpo.messages[0]?.role ?? '') === 'system',
    'con las instrucciones del centro delante',
  );
}

console.log('\n─── dos números en la misma entrega ───');
{
  reiniciar();
  await limpiar();
  const a = tel();
  const b = tel();
  const nuevos = [
    entrante({ wamid: 'wamid.a1', fromPhone: a, body: 'hola soy la primera', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.b1', fromPhone: b, body: 'hola soy el segundo', sentAt: new Date(T0 + SEG) }),
    entrante({ wamid: 'wamid.a2', fromPhone: a, body: 'quiero una cita', sentAt: new Date(T0 + 2 * SEG) }),
  ];
  await sembrarFilas(nuevos);
  const r = await atenderEntrantes(nuevos);

  ok(groq.length === 2, 'dos números → DOS conversaciones', `${groq.length}`);
  ok(r.contestados === 2, 'y dos contestados', JSON.stringify(r));
  grave(alPaciente(a).length === 1, `una sola respuesta al primero (${a})`, String(alPaciente(a).length));
  grave(alPaciente(b).length === 1, `una sola respuesta al segundo (${b})`, String(alPaciente(b).length));

  const deA = groq.find((g) => g.pregunta.includes('la primera'));
  const deB = groq.find((g) => g.pregunta.includes('el segundo'));
  ok(deA !== undefined && deB !== undefined, 'cada número tuvo su propia llamada');
  ok(
    !(deA?.pregunta ?? '').includes('el segundo'),
    'y la conversación de uno NO lleva dentro lo que escribió el otro',
  );
  ok(!(deB?.pregunta ?? '').includes('la primera'), 'ni al revés');
  ok(
    (deA?.pregunta ?? '').includes('hola soy la primera\nquiero una cita'),
    'los dos mensajes del primero van juntos',
  );
}

/* ================================================================== *
 * 2) EL TOPE DE CONVERSACIONES POR ENTREGA
 * ================================================================== */
console.log('\n═══ 2) El tope por entrega (CONVERSACIONES_POR_ENTREGA = 3) ═══');
{
  reiniciar();
  await limpiar();
  const tels = [tel(), tel(), tel(), tel(), tel()];
  const nuevos = tels.map((t, i) =>
    entrante({
      wamid: `wamid.tope${i}`,
      fromPhone: t,
      body: `soy el numero ${i} y quiero una cita`,
      sentAt: new Date(T0 + i * SEG),
    }),
  );
  await sembrarFilas(nuevos);
  const r = await atenderEntrantes(nuevos);

  ok(groq.length === 3, 'solo se atienden TRES conversaciones', `${groq.length}`);
  ok(r.contestados === 3, 'tres contestados', JSON.stringify(r));
  // Nadie mira la bandeja: las que sobran se dejan SIN marcar para que las
  // conteste la siguiente entrega (ver `atenderPendientes`).
  ok(r.escalados === 0 && r.cedidos === 2, 'y las dos que sobran se dejan para después', JSON.stringify(r));

  for (let i = 0; i < 3; i += 1) {
    const f = await fila(`wamid.tope${i}`);
    ok(f?.handledAt !== null, `la ${i + 1}ª fue atendida`);
    ok(alPaciente(tels[i]).length === 1, `y se le contestó a ${tels[i]}`);
  }
  for (let i = 3; i < 5; i += 1) {
    const f = await fila(`wamid.tope${i}`);
    grave(f?.handledAt == null, `la ${i + 1}ª queda pendiente (sin handledAt) para la siguiente entrega`, String(f?.handledAt));
    grave(f?.needsHuman !== true, `la ${i + 1}ª NO se manda a la bandeja`, String(f?.needsHuman));
    ok(f?.replyText === null, `a la ${i + 1}ª no se le inventó una respuesta`, String(f?.replyText));
    grave(
      alPaciente(tels[i]).length === 0,
      `y NO se le manda nada al paciente ${tels[i]}`,
      String(alPaciente(tels[i]).length),
    );
  }
}

console.log('\n─── el tope cuenta CONVERSACIONES, no mensajes ───');
{
  reiniciar();
  await limpiar();
  const tels = [tel(), tel()];
  // Nueve mensajes, dos números: no debería tocar el tope.
  const nuevos: MensajeEntrante[] = [];
  tels.forEach((t, i) => {
    for (let k = 0; k < 4 + i; k += 1) {
      nuevos.push(
        entrante({
          wamid: `wamid.conv${i}_${k}`,
          fromPhone: t,
          body: `linea ${k} del numero ${i}`,
          sentAt: new Date(T0 + k * SEG),
        }),
      );
    }
  });
  await sembrarFilas(nuevos);
  const r = await atenderEntrantes(nuevos);
  ok(groq.length === 2, 'nueve mensajes de dos números son dos conversaciones', `${groq.length}`);
  ok(r.escalados === 0, 'y ninguna queda escalada por el tope', JSON.stringify(r));
  const todas = await prisma.whatsappMessage.findMany({ where: { handledAt: null } });
  grave(todas.length === 0, 'los nueve quedan atendidos', `${todas.length} sin handledAt`);
}

console.log('\n─── seis números: tres dentro, tres pendientes ───');
{
  reiniciar();
  await limpiar();
  const tels = [tel(), tel(), tel(), tel(), tel(), tel()];
  const nuevos = tels.map((t, i) =>
    entrante({ wamid: `wamid.seis${i}`, fromPhone: t, body: `hola numero ${i}`, sentAt: new Date(T0 + i * SEG) }),
  );
  await sembrarFilas(nuevos);
  const r = await atenderEntrantes(nuevos);
  ok(r.contestados === 3 && r.cedidos === 3, 'tres y tres', JSON.stringify(r));
  const sinMarcar = await prisma.whatsappMessage.count({
    where: { handledAt: null },
  });
  grave(sinMarcar === 3, 'las tres que sobraron quedan pendientes', `${sinMarcar}`);
  const enBandeja = await prisma.whatsappMessage.count({ where: { needsHuman: true } });
  ok(enBandeja === 0, 'y ninguna va a la bandeja', `${enBandeja}`);
}

console.log('\n─── los pendientes se contestan solos (atenderPendientes) ───');
{
  reiniciar();
  await limpiar();
  const ahora = Date.now();
  const viejo = tel();
  const reciente = tel();
  const antiguo = tel();
  const filas = [
    // Hace dos minutos y nadie le contestó: se contesta.
    entrante({ wamid: 'wamid.pend1', fromPhone: viejo, body: 'hola, quiero una cita', sentAt: new Date(ahora - 120_000) }),
    // Hace diez segundos: puede estar en manos de otra entrega, no se toca.
    entrante({ wamid: 'wamid.pend2', fromPhone: reciente, body: 'hola', sentAt: new Date(ahora - 10_000) }),
    // Hace un día: demasiado viejo para contestarlo ahora.
    entrante({ wamid: 'wamid.pend3', fromPhone: antiguo, body: 'hola', sentAt: new Date(ahora - 24 * 3600_000) }),
  ];
  await sembrarFilas(filas);
  const r = await atenderPendientes();
  ok(r !== null && r.contestados === 1, 'contesta UNA conversación pendiente', JSON.stringify(r));
  ok(alPaciente(viejo).length === 1, 'la de hace dos minutos recibe respuesta', String(alPaciente(viejo).length));
  grave(alPaciente(reciente).length === 0, 'la de hace diez segundos NO (puede estar en curso)', String(alPaciente(reciente).length));
  grave(alPaciente(antiguo).length === 0, 'la de hace un día tampoco', String(alPaciente(antiguo).length));
  ok((await fila('wamid.pend1'))?.handledAt != null, 'y la contestada queda sellada');
  ok((await fila('wamid.pend2'))?.handledAt == null, 'la reciente sigue sin sellar para su entrega');

  // Llamarlo otra vez no contesta dos veces.
  const otra = await atenderPendientes();
  grave(alPaciente(viejo).length === 1, 'una segunda pasada NO le contesta dos veces', String(alPaciente(viejo).length));
  ok(otra === null || otra.contestados === 0, 'y no encuentra nada que hacer', JSON.stringify(otra));
}

/* ================================================================== *
 * 3) QUÉ QUEDA ESCRITO EN LA BASE
 * ================================================================== */
console.log('\n═══ 3) Lo que queda escrito en whatsapp_messages ═══');
{
  reiniciar();
  await limpiar();
  const t = tel();
  guion = () => texto('Perfecto, te espero entonces. Si necesitas algo, me escribes por aquí.');
  const nuevos = [
    entrante({ wamid: 'wamid.esc1', fromPhone: t, body: 'hola', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.esc2', fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0 + SEG) }),
    entrante({ wamid: 'wamid.esc3', fromPhone: t, body: 'para el jueves', sentAt: new Date(T0 + 2 * SEG) }),
  ];
  await sembrarFilas(nuevos);
  await atenderEntrantes(nuevos);

  const fs = await filasDe(t);
  ok(fs.length === 3, 'siguen siendo tres filas', String(fs.length));
  for (const f of fs) grave(f.handledAt !== null, `handledAt puesto en ${f.wamid}`, String(f.handledAt));
  ok(fs[0].replyText === null, 'el 1º NO lleva la respuesta', String(fs[0].replyText));
  ok(fs[1].replyText === null, 'el 2º tampoco', String(fs[1].replyText));
  /*
   * La respuesta guardada es la que SE ENVIÓ, ya pasada por el filtro de tono:
   * el «Perfecto,» de apertura se quita antes de mandar nada, porque un bot que
   * empieza todos los mensajes igual es lo que lo delata. Lo que esta aserción
   * mira es que la respuesta esté en la última fila y en ninguna otra.
   */
  ok(
    fs[2].replyText === 'Te espero entonces. Si necesitas algo, me escribes por aquí.',
    'y SOLO el último la lleva (así la conversación se lee en orden)',
    String(fs[2].replyText),
  );
  ok(
    fs[2].replyText === alPaciente(t)[0]?.body,
    'lo guardado es exactamente lo que se le mandó',
    `guardado «${String(fs[2].replyText).slice(0, 30)}» / enviado «${String(alPaciente(t)[0]?.body).slice(0, 30)}»`,
  );
  for (const f of fs) {
    ok(f.needsHuman === false, `${f.wamid}: una respuesta normal NO escala`, String(f.needsHuman));
    ok(f.needsHumanReason === null, `${f.wamid}: y sin motivo`, String(f.needsHumanReason));
    ok(f.appointmentId === null, `${f.wamid}: sin cita, appointmentId nulo`, String(f.appointmentId));
  }
}

console.log('\n─── needsHuman cuadra con lo que devolvió el cerebro ───');
{
  // Política: una foto sin pie de foto escala sin llamar a Groq.
  reiniciar();
  await limpiar();
  const t = tel();
  const m = entrante({ wamid: 'wamid.foto1', fromPhone: t, body: null, kind: 'image' });
  await sembrarFilas([m]);
  await atenderEntrantes([m]);
  const f = await fila('wamid.foto1');
  ok(groq.length === 0, 'una foto no gasta una llamada a Groq', String(groq.length));
  // Nadie mira la bandeja: la foto se contesta pidiendo que lo escriba, y ya.
  ok(f?.needsHuman === false, 'NO se marca para una persona (nadie mira la bandeja)', String(f?.needsHuman));
  ok(f?.handledAt !== null, 'y atendida');
  ok(alPaciente(t).length === 1, 'al paciente se le avisa de que no se pueden ver fotos');
  ok(
    (alPaciente(t)[0]?.body ?? '').includes('no puedo abrir fotos'),
    'con ese texto',
    String(alPaciente(t)[0]?.body).slice(0, 60),
  );
  ok(f?.replyText !== null, 'y la respuesta queda guardada', String(f?.replyText).slice(0, 40));
}
{
  // Respaldo: Groq caído → escala con el motivo de la IA.
  reiniciar();
  await limpiar();
  const t = tel();
  guion = () => errorGroq(500);
  const m = entrante({ wamid: 'wamid.resp1', fromPhone: t, body: 'quiero una cita' });
  await sembrarFilas([m]);
  await atenderEntrantes([m]);
  const f = await fila('wamid.resp1');
  ok(f?.needsHuman === false, 'con Groq caído NO escala: el paciente recibe respuesta', String(f?.needsHuman));
  /*
   * Lo que se guarda tiene dos mitades: la frase que lee el mostrador y, detrás
   * de una marca, el detalle técnico. Recepción no puede ver «HTTP 500»; quien
   * va a arreglarlo tiene que poder.
   */
  ok(
    /Contéstale tú/.test(parteHumana(f?.needsHumanReason) ?? ''),
    'el mostrador lee una instrucción, no un código de error',
    String(parteHumana(f?.needsHumanReason)),
  );
  ok(
    !/HTTP|proveedor:|ritmo:/.test(parteHumana(f?.needsHumanReason) ?? ''),
    'y en esa frase no se cuela nada técnico',
    String(parteHumana(f?.needsHumanReason)),
  );
  ok(
    /500|proveedor/.test(parteTecnica(f?.needsHumanReason) ?? ''),
    'pero el detalle técnico sí queda guardado para quien lo arregle',
    String(f?.needsHumanReason),
  );
  ok(f?.handledAt !== null, 'y el mensaje queda atendido, no en el limbo');
  ok(alPaciente(t).length === 1, 'el paciente recibe el mensaje de respaldo');
  ok(f?.replyText === alPaciente(t)[0]?.body, 'y lo recibido queda guardado');
}

console.log('\n─── appointmentId cuando el bot agendó ───');
{
  reiniciar();
  await limpiar();
  await prisma.appointment.deleteMany({});
  const t = tel();
  let vuelta = 0;
  guion = () => {
    vuelta += 1;
    return vuelta === 1
      ? conHerramienta('agendar', {
          nombre: 'Carla Mendoza',
          fecha: DIA_LIBRE,
          hora: '10:00',
          tratamiento: 'Valoración capilar',
        })
      : texto('Listo, tu cita quedó guardada. Si necesitas cambiarla, me escribes por aquí.');
  };

  const nuevos = [
    entrante({ wamid: 'wamid.cita1', fromPhone: t, body: 'soy Carla Mendoza', sentAt: new Date(T0) }),
    entrante({
      wamid: 'wamid.cita2',
      fromPhone: t,
      body: 'quiero una cita de valoracion capilar',
      sentAt: new Date(T0 + SEG),
    }),
  ];
  await sembrarFilas(nuevos);
  const r = await atenderEntrantes(nuevos);

  const citas = await prisma.appointment.findMany({});
  ok(citas.length === 1, 'el bot creó la cita', `${citas.length} citas`);
  ok(groq.length === 2, 'con dos vueltas: herramienta y redacción', String(groq.length));
  const fs = await filasDe(t);
  ok(
    fs[fs.length - 1]?.appointmentId === citas[0]?.id,
    'el último mensaje del grupo guarda el appointmentId',
    `${fs[fs.length - 1]?.appointmentId} vs ${citas[0]?.id}`,
  );
  ok(
    fs.every((f) => f.appointmentId === citas[0]?.id),
    'NOTA: `marcar` lo escribe con updateMany, así que queda en TODOS los del grupo',
    fs.map((f) => String(f.appointmentId).slice(0, 6)).join(','),
  );
  ok(fs.every((f) => f.handledAt !== null), 'y los dos quedan atendidos');
  ok(r.contestados === 1, 'una conversación contestada', JSON.stringify(r));
  nota(`avisos internos a la clínica: ${aLaClinica().length}`);
  /*
   * Desde el 17/10 la PRIMERA valoración lleva detrás el aviso del centro
   * (valoración gratuita): son dos mensajes, uno del bot y uno del centro.
   */
  const delBot = alPaciente(t).filter((e) => !/valoraci[oó]n es gratuita/.test(e.body));
  ok(
    delBot.length === 1,
    'y UNA sola respuesta al paciente aunque hubiera dos vueltas de modelo',
    String(delBot.length),
  );
  ok(
    alPaciente(t).length === 2 && /valoraci[oó]n es gratuita/.test(alPaciente(t)[1].body),
    'y detrás, el aviso de la valoración gratuita (es su primera cita)',
    String(alPaciente(t).at(-1)?.body).slice(0, 60),
  );
}

/* ================================================================== *
 * 4) NO SE CONTESTA DOS VECES
 * ================================================================== */
console.log('\n═══ 4) Meta reenvía: no se contesta dos veces ═══');
{
  reiniciar();
  await limpiar();
  const t = tel();
  const cuerpo = cargaMeta([
    { wamid: 'wamid.rep1', de: t, texto: 'hola', ts: 1760000000, nombre: 'Juan' },
    { wamid: 'wamid.rep2', de: t, texto: 'quiero una cita', ts: 1760000004 },
    { wamid: 'wamid.rep3', de: t, texto: 'para mañana si se puede', ts: 1760000009 },
  ]);

  const uno = await mandar(cuerpo);
  const trasUno = marca();
  ok(uno.estado === 200, 'la primera entrega responde 200', String(uno.estado));
  ok(uno.cuerpo.recibidos === 3, 'con tres mensajes nuevos', JSON.stringify(uno.cuerpo));
  ok(trasUno.groq === 1, 'y UNA conversación de Groq', String(trasUno.groq));
  grave(alPaciente(t).length === 1, 'y UN envío al paciente', String(alPaciente(t).length));

  // El MISMO cuerpo firmado, otra vez: es lo que hace Meta cuando el webhook tarda.
  const dos = await mandar(cuerpo);
  const delta = desde(trasUno);
  ok(dos.estado === 200, 'el reenvío responde 200', String(dos.estado));
  grave(dos.cuerpo.recibidos === 0, 'y `nuevos` es 0', JSON.stringify(dos.cuerpo));
  grave(delta.groq === 0, 'NO se llama a Groq otra vez', `${delta.groq} llamadas nuevas`);
  grave(
    alPaciente(t).length === 1,
    'y NO se manda un segundo WhatsApp al paciente',
    `${alPaciente(t).length} envíos en total`,
  );
  ok(
    (await prisma.whatsappMessage.count({ where: { fromPhone: t } })) === 3,
    'en la base siguen habiendo tres filas',
  );

  // Y una tercera vez, por si acaso.
  await mandar(cuerpo);
  grave(alPaciente(t).length === 1, 'ni a la tercera', String(alPaciente(t).length));
}

console.log('\n─── los dos reenvíos a la vez (Meta no espera) ───');
{
  reiniciar();
  await limpiar();
  const t = tel();
  const cuerpo = cargaMeta([{ wamid: 'wamid.par1', de: t, texto: 'quiero una cita', ts: 1760000000 }]);
  const [a, b] = await Promise.all([mandar(cuerpo), mandar(cuerpo)]);
  ok([a.estado, b.estado].includes(200), 'al menos una de las dos responde 200', `${a.estado}/${b.estado}`);
  ok(
    (await prisma.whatsappMessage.count({ where: { wamid: 'wamid.par1' } })) === 1,
    'solo queda una fila',
  );
  grave(
    alPaciente(t).length === 1,
    'y SOLO UN envío al paciente aunque las dos entregas corrieran a la vez',
    `${alPaciente(t).length} envíos; estados ${a.estado}/${b.estado}`,
  );
  ok(groq.length === 1, 'y una sola conversación de Groq', String(groq.length));
}

console.log('\n─── una entrega mezcla repetidos con nuevos ───');
{
  reiniciar();
  await limpiar();
  const t = tel();
  await mandar(cargaMeta([{ wamid: 'wamid.mix1', de: t, texto: 'hola', ts: 1760000000 }]));
  const trasPrimera = marca();
  ok(alPaciente(t).length === 1, 'al primero se le contesta');

  await mandar(
    cargaMeta([
      { wamid: 'wamid.mix1', de: t, texto: 'hola', ts: 1760000000 },
      { wamid: 'wamid.mix2', de: t, texto: 'quiero una cita', ts: 1760000060 },
    ]),
  );
  const d = desde(trasPrimera);
  ok(d.groq === 1, 'la segunda entrega solo gasta una conversación por lo NUEVO', String(d.groq));
  ok(
    !(groq[groq.length - 1]?.pregunta ?? '').includes('hola\nquiero'),
    'y el repetido no se vuelve a juntar en el texto del cerebro',
    JSON.stringify((groq[groq.length - 1]?.pregunta ?? '').slice(0, 80)),
  );
  ok(alPaciente(t).length === 2, 'dos mensajes nuevos distintos → dos respuestas', String(alPaciente(t).length));
  const f1 = await fila('wamid.mix1');
  ok(f1?.replyText !== null, 'el repetido conserva la respuesta de la primera vez', String(f1?.replyText).slice(0, 30));
}

console.log('\n─── el bot falla a mitad (Groq 500) y Meta reintenta ───');
{
  reiniciar();
  await limpiar();
  const t = tel();
  guion = () => errorGroq(500);
  const cuerpo = cargaMeta([
    { wamid: 'wamid.f500a', de: t, texto: 'hola', ts: 1760000000 },
    { wamid: 'wamid.f500b', de: t, texto: 'quiero una cita', ts: 1760000003 },
  ]);

  const uno = await mandar(cuerpo);
  ok(uno.estado === 200, 'con Groq caído la ruta responde 200 (no 500)', String(uno.estado));
  const fs1 = await filasDe(t);
  grave(
    fs1.every((f) => f.handledAt !== null),
    'los mensajes QUEDAN MARCADOS aunque la IA fallara',
    fs1.map((f) => `${f.wamid}:${f.handledAt ? 'sí' : 'NO'}`).join(' '),
  );
  ok(fs1.every((f) => !f.needsHuman), 'y sin mandarlos a la bandeja (nadie la mira)');
  const enviadosTrasFallo = alPaciente(t).length;
  ok(enviadosTrasFallo === 1, 'el paciente recibe el mensaje de respaldo, no silencio', String(enviadosTrasFallo));
  nota(`texto de respaldo: «${String(alPaciente(t)[0]?.body).slice(0, 70)}…»`);

  // Ahora Groq vuelve, y Meta reintenta la MISMA entrega.
  const antes = marca();
  guion = () => texto(RESPUESTA_NORMAL);
  const dos = await mandar(cuerpo);
  const d = desde(antes);
  ok(dos.estado === 200, 'el reintento responde 200', String(dos.estado));
  grave(dos.cuerpo.recibidos === 0, 'y `nuevos` sigue siendo 0: no se reprocesa', JSON.stringify(dos.cuerpo));
  grave(d.groq === 0, 'no se vuelve a llamar a Groq', String(d.groq));
  grave(
    alPaciente(t).length === enviadosTrasFallo,
    'y NO se le manda un segundo WhatsApp al paciente',
    `${alPaciente(t).length} vs ${enviadosTrasFallo}`,
  );
  nota(
    'CONSECUENCIA: cuando la IA falla, el reintento de Meta no repara nada. ' +
      'El paciente se queda con el mensaje de respaldo y depende de que alguien lea needsHuman.',
  );
}

console.log('\n─── lo que ya estaba guardado y sin atender NO se recupera ───');
{
  /*
   * Es el caso del 500: `guardar` mete dos filas, la tercera revienta, la ruta
   * devuelve 500 y Meta reintenta. Las dos primeras ya están en la base, así
   * que en el reintento NO son `nuevos` y nadie las vuelve a mirar.
   */
  reiniciar();
  await limpiar();
  const t = tel();
  await sembrarFilas([
    entrante({ wamid: 'wamid.huerf1', fromPhone: t, body: 'hola', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.huerf2', fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0 + SEG) }),
  ]);
  const cuerpo = cargaMeta([
    { wamid: 'wamid.huerf1', de: t, texto: 'hola', ts: 1760000000 },
    { wamid: 'wamid.huerf2', de: t, texto: 'quiero una cita', ts: 1760000001 },
    { wamid: 'wamid.huerf3', de: t, texto: 'para mañana', ts: 1760000002 },
  ]);
  const r = await mandar(cuerpo);
  ok(r.estado === 200, 'el reintento responde 200', String(r.estado));
  ok(r.cuerpo.recibidos === 1, 'solo el tercero es nuevo', JSON.stringify(r.cuerpo));

  const f1 = await fila('wamid.huerf1');
  const f2 = await fila('wamid.huerf2');
  const f3 = await fila('wamid.huerf3');
  ok(f3?.handledAt !== null, 'el nuevo se atiende');
  grave(
    f1?.handledAt !== null || f1?.needsHuman === true,
    'PERDIDO: el que ya estaba guardado se queda sin handledAt y sin needsHuman',
    `handledAt=${String(f1?.handledAt)} needsHuman=${String(f1?.needsHuman)}`,
  );
  grave(
    f2?.handledAt !== null || f2?.needsHuman === true,
    'PERDIDO: y el segundo igual',
    `handledAt=${String(f2?.handledAt)} needsHuman=${String(f2?.needsHuman)}`,
  );
  ok(
    (groq[groq.length - 1]?.pregunta ?? '').includes('para mañana'),
    'el cerebro solo ve el mensaje nuevo',
  );
  const enHistorial = (groq[groq.length - 1]?.cuerpo.messages ?? [])
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => String(m.content))
    .join(' | ');
  nota(`lo viejo llega solo como historial: ${enHistorial.slice(0, 120)}`);
}

/* ================================================================== *
 * 5) UNA CONVERSACIÓN QUE REVIENTA NO SE LLEVA LAS DEMÁS
 * ================================================================== */
console.log('\n═══ 5) Una conversación que revienta ═══');
{
  reiniciar();
  await limpiar();
  const malo = tel();
  const bueno1 = tel();
  const bueno2 = tel();
  // El fetch de Groq LANZA solo para este número.
  guion = (pregunta) => {
    if (pregunta.includes('REVIENTA')) throw new Error('socket colgado a mitad');
    return texto(RESPUESTA_NORMAL);
  };
  const nuevos = [
    entrante({ wamid: 'wamid.rev0', fromPhone: malo, body: 'REVIENTA quiero una cita', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.rev1', fromPhone: bueno1, body: 'quiero una cita', sentAt: new Date(T0 + SEG) }),
    entrante({ wamid: 'wamid.rev2', fromPhone: bueno2, body: 'a que hora abren', sentAt: new Date(T0 + 2 * SEG) }),
  ];
  await sembrarFilas(nuevos);

  let escapo: unknown = null;
  let r: Awaited<ReturnType<typeof atenderEntrantes>> | null = null;
  try {
    r = await atenderEntrantes(nuevos);
  } catch (e) {
    escapo = e;
  }
  grave(escapo === null, 'no se escapa ninguna excepción de atenderEntrantes', String(escapo));
  grave(alPaciente(bueno1).length === 1, 'el segundo número SÍ se atiende', String(alPaciente(bueno1).length));
  grave(alPaciente(bueno2).length === 1, 'y el tercero también', String(alPaciente(bueno2).length));
  const fMalo = await fila('wamid.rev0');
  ok(fMalo?.handledAt !== null, 'el que falló queda con handledAt');
  grave(fMalo?.needsHuman !== true, 'y no se manda a la bandeja: el cerebro le contesta', String(fMalo?.needsHuman));
  nota(`motivo del que falló: «${String(fMalo?.needsHumanReason)}»`);
  ok(
    alPaciente(malo).length === 1,
    'al que falló se le manda el mensaje de respaldo (un fetch que lanza lo caza el cerebro)',
    String(alPaciente(malo).length),
  );
  ok(r?.contestados === 3, 'el resultado cuenta tres contestados', JSON.stringify(r));
}

console.log('\n─── cuando revienta el ENVÍO, no el cerebro ───');
{
  /*
   * `sendText` llama a `normalizePhone` FUERA de su try: un `from` que no sea
   * un teléfono reconocible lanza y la excepción sube hasta `atenderEntrantes`.
   * Es la única forma realista de que reviente algo DESPUÉS del cerebro.
   */
  reiniciar();
  await limpiar();
  const bueno = tel();
  const nuevos = [
    entrante({ wamid: 'wamid.env0', fromPhone: '12345', body: 'quiero una cita', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.env1', fromPhone: bueno, body: 'quiero una cita', sentAt: new Date(T0 + SEG) }),
  ];
  await sembrarFilas(nuevos);

  let escapo: unknown = null;
  try {
    await atenderEntrantes(nuevos);
  } catch (e) {
    escapo = e;
  }
  grave(escapo === null, 'tampoco escapa aquí', String(escapo));
  grave(alPaciente(bueno).length === 1, 'el número bueno se atiende igual', String(alPaciente(bueno).length));
  const f = await fila('wamid.env0');
  ok(f?.handledAt !== null, 'el que no se pudo enviar queda con handledAt');
  grave(f?.needsHuman === true, 'y en la bandeja', String(f?.needsHuman));
  ok(f?.replyText === null, 'sin replyText, porque nunca se envió', String(f?.replyText));
}

console.log('\n─── el envío falla (Meta devuelve 500) ───');
{
  reiniciar();
  await limpiar();
  const t = tel();
  guionMeta = () => new Response('{"error":{"message":"rate limit"}}', { status: 429 });
  const m = entrante({ wamid: 'wamid.env500', fromPhone: t, body: 'quiero una cita' });
  await sembrarFilas([m]);
  let escapo: unknown = null;
  let r: Awaited<ReturnType<typeof atenderEntrantes>> | null = null;
  try {
    r = await atenderEntrantes([m]);
  } catch (e) {
    escapo = e;
  }
  grave(escapo === null, 'un envío rechazado por Meta no tumba nada', String(escapo));
  ok(r?.enviados === 0, 'no se cuenta como enviado', JSON.stringify(r));
  ok(r?.contestados === 1, 'pero sí como contestado', JSON.stringify(r));
  const f = await fila('wamid.env500');
  ok(f?.handledAt !== null, 'el mensaje queda marcado como atendido');
  ok(
    f?.replyText !== null,
    'y con replyText, aunque el paciente NO lo recibió',
    String(f?.replyText).slice(0, 40),
  );
  grave(
    f?.needsHuman === true,
    'OJO: un envío que no salió debería dejar el caso para una persona',
    `needsHuman=${String(f?.needsHuman)} — el paciente no recibió nada y nadie lo sabe`,
  );
  guionMeta = () => new Response(JSON.stringify({ messages: [{ id: 'x' }] }), { status: 200 });
}

console.log('\n─── marcar falla DESPUÉS de enviar ───');
{
  /*
   * `marcar` hace `update` por wamid: si la fila no está, lanza P2025. Es lo
   * que pasaría con un fallo de base entre el envío y el marcado, y deja ver
   * qué queda escrito.
   */
  reiniciar();
  await limpiar();
  const t = tel();
  // A propósito SIN sembrar las filas: el grupo no existe en la base.
  const nuevos = [
    entrante({ wamid: 'wamid.nodb1', fromPhone: t, body: 'hola', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.nodb2', fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0 + SEG) }),
  ];
  let escapo: unknown = null;
  let r: Awaited<ReturnType<typeof atenderEntrantes>> | null = null;
  try {
    r = await atenderEntrantes(nuevos);
  } catch (e) {
    escapo = e;
  }
  grave(escapo === null, 'no escapa la excepción de marcar', String(escapo));
  ok(alPaciente(t).length === 1, 'el paciente ya recibió la respuesta', String(alPaciente(t).length));
  ok(r?.escalados === 1, 'y la conversación se cuenta como escalada', JSON.stringify(r));
  nota(
    'CONSECUENCIA: si marcar falla después de enviar, el catch vuelve a marcar con ' +
      'respuesta vacía → se pierde replyText y appointmentId se pone a null.',
  );
}

/* ================================================================== *
 * 6) historialDe
 * ================================================================== */
console.log('\n═══ 6) historialDe ═══');
{
  reiniciar();
  await limpiar();
  const t = tel();
  const base = new Date(T0);
  await sembrarFilas([
    entrante({
      wamid: 'wamid.h1',
      fromPhone: t,
      body: 'hola buenas',
      sentAt: new Date(T0 - 40 * MIN),
    }),
    entrante({ wamid: 'wamid.h2', fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0 - 30 * MIN) }),
    entrante({ wamid: 'wamid.h3', fromPhone: t, body: null, kind: 'image', sentAt: new Date(T0 - 20 * MIN) }),
    entrante({ wamid: 'wamid.h4', fromPhone: t, body: '   ', sentAt: new Date(T0 - 10 * MIN) }),
    entrante({ wamid: 'wamid.h5', fromPhone: t, body: 'de hace dos dias', sentAt: new Date(T0 - 2 * DIA) }),
    entrante({ wamid: 'wamid.h6', fromPhone: t, body: 'ESTE ES EL ACTUAL', sentAt: base }),
    entrante({ wamid: 'wamid.h7', fromPhone: t, body: 'posterior', sentAt: new Date(T0 + HORA) }),
  ]);
  await prisma.whatsappMessage.update({ where: { wamid: 'wamid.h1' }, data: { replyText: 'Buenas, dime' } });
  await prisma.whatsappMessage.update({ where: { wamid: 'wamid.h3' }, data: { replyText: 'No puedo ver fotos' } });
  await prisma.whatsappMessage.update({ where: { wamid: 'wamid.h5' }, data: { replyText: 'viejo' } });
  await prisma.whatsappMessage.update({ where: { wamid: 'wamid.h7' }, data: { replyText: 'futuro' } });

  const turnos = await historialDe(t, base);
  const planos = turnos.map((x) => `${x.de}:${x.texto}`);
  console.log('      turnos →', JSON.stringify(planos));

  ok(turnos.length === 4, 'cuatro turnos útiles', `${turnos.length}: ${JSON.stringify(planos)}`);
  ok(planos[0] === 'persona:hola buenas', '1º: lo que dijo la persona más vieja', String(planos[0]));
  ok(planos[1] === 'bot:Buenas, dime', '2º: lo que contestó el bot (intercalado)', String(planos[1]));
  ok(planos[2] === 'persona:quiero una cita', '3º: el turno siguiente de la persona', String(planos[2]));
  ok(planos[3] === 'bot:No puedo ver fotos', '4º: y la respuesta a la foto', String(planos[3]));
  ok(
    !planos.some((p) => p.includes('ESTE ES EL ACTUAL')),
    'NO incluye el mensaje que se está atendiendo (corta en antesDe)',
  );
  ok(!planos.some((p) => p.includes('posterior') || p.includes('futuro')), 'ni nada posterior');
  ok(
    !planos.some((p) => p.includes('dos dias') || p.includes('viejo')),
    'ni nada de hace más de 24 horas',
  );
  ok(!planos.some((p) => p.endsWith(':')), 'ninguna fila mete un turno vacío');
  ok(
    !planos.some((p) => p === 'persona:' || p === 'bot:'),
    'una foto (body null) y un body en blanco no meten turnos',
  );
  ok(
    turnos.every((x) => x.texto.trim() === x.texto && x.texto.length > 0),
    'los textos vienen recortados y no vacíos',
  );
}

/*
 * EL SILENCIO DE TRES HORAS REINICIA LA CONVERSACIÓN.
 *
 * Esto sale de un caso real: a las 5:59 el bot preguntó «¿a nombre de quién?»,
 * nadie contestó, y a las 8:22 llegó un «hola». Con la ventana vieja de 24
 * horas, para el modelo ese «hola» no era un saludo sino la respuesta pendiente
 * de hacía dos horas y media, así que repitió la pregunta del nombre. Quien
 * escribió se quedó con la impresión de que el bot solo sabía agendar citas.
 *
 * Lo que define una conversación no es el día: es que los mensajes vengan
 * seguidos.
 */
console.log('\n─── el silencio de 3 horas corta el hilo ───');
{
  await limpiar();
  const t = tel();
  const base = new Date(T0);
  await sembrarFilas([
    entrante({ wamid: 'wamid.g1', fromPhone: t, body: 'lo de la tarde', sentAt: new Date(T0 - 4 * HORA) }),
    entrante({ wamid: 'wamid.g2', fromPhone: t, body: 'hace un rato', sentAt: new Date(T0 - 30 * MIN) }),
  ]);
  const textos = (await historialDe(t, base)).map((x) => x.texto);
  ok(textos.includes('hace un rato'), 'lo de hace media hora sí es la misma charla', JSON.stringify(textos));
  ok(
    !textos.includes('lo de la tarde'),
    'lo de hace cuatro horas ya no: hay un silencio largo en medio',
    JSON.stringify(textos),
  );
}

console.log('\n─── el borde exacto de las 3 horas ───');
{
  await limpiar();
  const t = tel();
  const base = new Date(T0);
  await sembrarFilas([
    entrante({ wamid: 'wamid.b3a', fromPhone: t, body: 'un segundo antes de las 3h', sentAt: new Date(T0 - 3 * HORA + SEG) }),
  ]);
  const antes = (await historialDe(t, base)).map((x) => x.texto);
  ok(antes.includes('un segundo antes de las 3h'), 'justo por debajo del hueco todavía entra', JSON.stringify(antes));

  await limpiar();
  const u = tel();
  await sembrarFilas([
    entrante({ wamid: 'wamid.b3b', fromPhone: u, body: 'las 3h exactas', sentAt: new Date(T0 - 3 * HORA) }),
  ]);
  const justo = (await historialDe(u, base)).map((x) => x.texto);
  ok(!justo.includes('las 3h exactas'), 'a las 3 horas exactas ya se considera otra charla', JSON.stringify(justo));
}

/*
 * El hueco se mide entre mensajes CONSECUTIVOS, no contra el momento actual.
 * Si no, una charla seguida que empezó hace cuatro horas se cortaría por la
 * mitad, y es justo la conversación larga la que más necesita su contexto.
 */
console.log('\n─── una charla seguida y larga NO se corta ───');
{
  await limpiar();
  const t = tel();
  const base = new Date(T0);
  await sembrarFilas([
    entrante({ wamid: 'wamid.sg1', fromPhone: t, body: 'el primero', sentAt: new Date(T0 - 4 * HORA) }),
    entrante({ wamid: 'wamid.sg2', fromPhone: t, body: 'el segundo', sentAt: new Date(T0 - 2 * HORA) }),
    entrante({ wamid: 'wamid.sg3', fromPhone: t, body: 'el tercero', sentAt: new Date(T0 - 30 * MIN) }),
  ]);
  const textos = (await historialDe(t, base)).map((x) => x.texto);
  ok(
    textos.includes('el primero') && textos.includes('el segundo') && textos.includes('el tercero'),
    'cuatro horas de charla seguida siguen siendo una sola conversación',
    JSON.stringify(textos),
  );
}

console.log('\n─── el corte de 24 horas de la consulta sigue ahí ───');
{
  await limpiar();
  const t = tel();
  const base = new Date(T0);
  await sembrarFilas([
    entrante({ wamid: 'wamid.b24b', fromPhone: t, body: 'de hace dos dias', sentAt: new Date(T0 - 2 * DIA) }),
    entrante({ wamid: 'wamid.b24c', fromPhone: t, body: 'de hace un rato', sentAt: new Date(T0 - 10 * MIN) }),
  ]);
  const textos = (await historialDe(t, base)).map((x) => x.texto);
  ok(!textos.includes('de hace dos dias'), 'nada de hace más de 24 horas', JSON.stringify(textos));
  ok(textos.includes('de hace un rato'), 'y lo reciente sí', JSON.stringify(textos));
}

console.log('\n─── no se mezclan los números ───');
{
  await limpiar();
  const a = tel();
  const b = tel();
  await sembrarFilas([
    entrante({ wamid: 'wamid.mez1', fromPhone: a, body: 'soy A', sentAt: new Date(T0 - HORA) }),
    entrante({ wamid: 'wamid.mez2', fromPhone: b, body: 'soy B', sentAt: new Date(T0 - HORA) }),
  ]);
  const turnos = await historialDe(a, new Date(T0));
  ok(turnos.length === 1 && turnos[0].texto === 'soy A', 'solo la conversación del número pedido', JSON.stringify(turnos));
}

console.log('\n─── el tope de turnos ───');
{
  await limpiar();
  const t = tel();
  const base = new Date(T0);
  const filas: MensajeEntrante[] = [];
  for (let i = 0; i < 10; i += 1) {
    filas.push(
      entrante({
        wamid: `wamid.tope-h${i}`,
        fromPhone: t,
        body: `pregunta ${i}`,
        sentAt: new Date(T0 - (10 - i) * 10 * MIN),
      }),
    );
  }
  await sembrarFilas(filas);
  for (let i = 0; i < 10; i += 1) {
    await prisma.whatsappMessage.update({
      where: { wamid: `wamid.tope-h${i}` },
      data: { replyText: `respuesta ${i}` },
    });
  }
  const turnos = await historialDe(t, base);
  const textos = turnos.map((x) => x.texto);
  console.log(`      ${turnos.length} turnos →`, JSON.stringify(textos));

  ok(turnos.length > 0 && turnos.length < 20, 'hay un tope: no se devuelve la conversación entera', String(turnos.length));
  /*
   * El tope subió de 6 a 10 turnos —de tres intercambios a cinco— porque con
   * tres el bot perdía el nombre a mitad de una conversación de agendar. Lo que
   * se comprueba sigue siendo lo mismo: que el tope cuenta TURNOS y no FILAS,
   * que es la confusión que costó la conversación real (cada fila da hasta dos
   * turnos, así que «take: 10» devolvería veinte).
   */
  ok(
    turnos.length <= 10,
    'TURNOS_DE_HISTORIAL = 10 es un tope de TURNOS, no de filas',
    `${turnos.length} turnos`,
  );
  ok(
    turnos.length === 10,
    'y con veinte turnos disponibles se llena entero',
    `${turnos.length} turnos`,
  );
  ok(
    textos.includes('pregunta 9') && textos.includes('respuesta 9'),
    'se queda con los turnos MÁS NUEVOS',
    JSON.stringify(textos.slice(-2)),
  );
  ok(!textos.includes('pregunta 0'), 'y suelta los más viejos', JSON.stringify(textos.slice(0, 2)));
  ok(
    textos.indexOf('pregunta 5') < textos.indexOf('pregunta 9') ||
      !textos.includes('pregunta 5'),
    'y lo que queda sigue del más viejo al más nuevo',
  );
  for (let i = 1; i < turnos.length; i += 1) {
    if (turnos[i - 1].de === 'persona') {
      ok(turnos[i].de === 'bot', `turno ${i}: tras la persona viene el bot`, turnos[i].de);
    }
  }
}

console.log('\n─── sin historial, sin turnos ───');
{
  await limpiar();
  const turnos = await historialDe(tel(), new Date(T0));
  ok(Array.isArray(turnos) && turnos.length === 0, 'un número nuevo no tiene historial', JSON.stringify(turnos));
}

console.log('\n─── el historial llega al prompt del cerebro ───');
{
  reiniciar();
  await limpiar();
  const t = tel();
  await sembrarFilas([
    entrante({ wamid: 'wamid.hp1', fromPhone: t, body: 'antes pregunte por horarios', sentAt: new Date(T0 - 20 * MIN) }),
  ]);
  await prisma.whatsappMessage.update({
    where: { wamid: 'wamid.hp1' },
    data: { replyText: 'Abrimos de lunes a viernes', handledAt: new Date() },
  });
  const m = entrante({ wamid: 'wamid.hp2', fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0) });
  await sembrarFilas([m]);
  await atenderEntrantes([m]);

  const msgs = groq[0]?.cuerpo.messages ?? [];
  const roles = msgs.map((x) => x.role).join(',');
  ok(roles === 'system,user,assistant,user', 'el prompt es system + historial + mensaje', roles);
  ok(
    String(msgs[1]?.content).includes('antes pregunte por horarios'),
    'el turno viejo de la persona va como `user`',
    String(msgs[1]?.content),
  );
  ok(
    String(msgs[2]?.content).includes('Abrimos de lunes a viernes'),
    'y el del bot como `assistant`',
    String(msgs[2]?.content),
  );
  ok(
    String(msgs[3]?.content).includes('quiero una cita'),
    'el mensaje de ahora va al final y envuelto',
    String(msgs[3]?.content).slice(0, 60),
  );
  ok(
    !String(msgs[1]?.content).includes('quiero una cita'),
    'y el mensaje que se atiende NO se repite en el historial',
  );
}

/* ================================================================== *
 * 7) LA RUTA, DE PUNTA A PUNTA
 * ================================================================== */
console.log('\n═══ 7) La ruta ═══');

const pedirGet = (qs: string) =>
  verificar(
    new NextRequest(`https://clinilaser.vercel.app/api/whatsapp/webhook?${qs}`) as never,
    {} as never,
  );

console.log('\n─── GET (verificación de Meta) ───');
{
  const sinModo = await pedirGet('hub.verify_token=contrasena-del-webhook&hub.challenge=1234');
  ok(sinModo.status === 403, 'sin hub.mode → 403', String(sinModo.status));
  ok((await sinModo.text()) === 'no', 'y el cuerpo es «no»');

  const vacio = await pedirGet('');
  ok(vacio.status === 403, 'sin nada → 403', String(vacio.status));

  const malToken = await pedirGet('hub.mode=subscribe&hub.verify_token=otra&hub.challenge=1234');
  ok(malToken.status === 403, 'con el token equivocado → 403', String(malToken.status));

  const malModo = await pedirGet('hub.mode=unsubscribe&hub.verify_token=contrasena-del-webhook&hub.challenge=1234');
  ok(malModo.status === 403, 'con hub.mode distinto de subscribe → 403', String(malModo.status));

  const bien = await pedirGet(
    'hub.mode=subscribe&hub.verify_token=contrasena-del-webhook&hub.challenge=1158201444',
  );
  ok(bien.status === 200, 'con el token bueno → 200', String(bien.status));
  const cuerpo = await bien.text();
  ok(cuerpo === '1158201444', 'el cuerpo es el challenge EN TEXTO PELADO', JSON.stringify(cuerpo));
  ok(!cuerpo.includes('"') && !cuerpo.includes('{'), 'sin comillas ni llaves (Meta lo compara entero)');
  ok(
    (bien.headers.get('content-type') ?? '').includes('text/plain'),
    'y con content-type de texto',
    String(bien.headers.get('content-type')),
  );
}

console.log('\n─── POST con firma inválida ───');
{
  reiniciar();
  await limpiar();
  const t = tel();
  const cuerpo = cargaMeta([{ wamid: 'wamid.mal1', de: t, texto: 'quiero una cita', ts: 1760000000 }]);

  const casos: Array<[string, string | null]> = [
    ['sin cabecera de firma', null],
    ['con otro secreto', firmar(cuerpo, 'otro-secreto')],
    ['con una firma corta', 'sha256=00'],
    ['con basura', 'esto-no-es-una-firma'],
    ['con hex inválido', 'sha256=' + 'z'.repeat(64)],
  ];
  for (const [nombre, firma] of casos) {
    const r = await mandar(cuerpo, firma);
    ok(r.estado === 200, `${nombre} → 200 (reintentar no lo arregla)`, String(r.estado));
  }
  ok((await prisma.whatsappMessage.count()) === 0, 'y NADA guardado', String(await prisma.whatsappMessage.count()));
  ok(groq.length === 0, 'y Groq sin llamar', String(groq.length));
  ok(envios.length === 0, 'y ningún WhatsApp enviado', String(envios.length));
}

console.log('\n─── POST con un cuerpo que no es JSON ───');
{
  reiniciar();
  await limpiar();
  for (const cuerpo of ['{esto no es json}', '', 'null', '<xml/>', '[}']) {
    const r = await mandar(cuerpo);
    ok(r.estado === 200, `«${cuerpo.slice(0, 14)}» → 200`, String(r.estado));
  }
  ok((await prisma.whatsappMessage.count()) === 0, 'nada guardado');
  ok(groq.length === 0, 'Groq sin llamar', String(groq.length));
}

console.log('\n─── POST con el payload REAL de Meta ───');
{
  reiniciar();
  await limpiar();
  const t = '573001112233';
  // Copiado de la muestra de Meta: entry[].changes[].value con metadata, contacts y messages.
  const cuerpo = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '2058243428028906',
        changes: [
          {
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '573009100016',
                phone_number_id: '1344313322100989',
              },
              contacts: [{ profile: { name: 'Juan Moncayo' }, wa_id: t }],
              messages: [
                {
                  from: t,
                  id: 'wamid.HBgMNTczMDAxMTEyMjMzFQIAEhgUM0E0RjE1QTc2NUQ0QzM5RDBGRjYA',
                  timestamp: '1760000000',
                  text: { body: 'Buenas, quiero una cita' },
                  type: 'text',
                },
              ],
            },
            field: 'messages',
          },
        ],
      },
    ],
  });
  const r = await mandar(cuerpo);
  ok(r.estado === 200, 'responde 200', String(r.estado));
  ok(r.cuerpo.recibidos === 1, 'y dice que recibió uno', JSON.stringify(r.cuerpo));
  const f = await prisma.whatsappMessage.findFirst({ where: { fromPhone: t } });
  ok(f !== null, 'el mensaje queda guardado');
  ok(f?.body === 'Buenas, quiero una cita', 'con su texto', String(f?.body));
  ok(f?.profileName === 'Juan Moncayo', 'y el nombre del perfil');
  ok(groq.length === 1, 'el bot fue llamado', String(groq.length));
  ok(f?.handledAt !== null, 'y el mensaje queda atendido');
  grave(alPaciente(t).length === 1, 'con UN envío al paciente', String(alPaciente(t).length));
}

console.log('\n─── POST con un acuse de entrega (statuses) ───');
{
  reiniciar();
  await limpiar();
  const cuerpo = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '2058243428028906',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '573009100016', phone_number_id: '1344313322100989' },
              statuses: [
                {
                  id: 'wamid.salida1',
                  status: 'delivered',
                  timestamp: '1760000010',
                  recipient_id: '573001112233',
                  conversation: { id: 'c1', origin: { type: 'service' } },
                  pricing: { billable: true, pricing_model: 'CBP', category: 'service' },
                },
                { id: 'wamid.salida1', status: 'read', timestamp: '1760000020', recipient_id: '573001112233' },
              ],
            },
          },
        ],
      },
    ],
  });
  const r = await mandar(cuerpo);
  ok(r.estado === 200, 'responde 200', String(r.estado));
  ok(r.cuerpo.recibidos === 0, 'no hay nada que contestar', JSON.stringify(r.cuerpo));
  ok((await prisma.whatsappMessage.count()) === 0, 'y no se guarda nada');
  grave(groq.length === 0, 'Groq SIN llamar: el bot no contesta a sus propios acuses', String(groq.length));
  grave(envios.length === 0, 'y no se manda ningún WhatsApp', String(envios.length));
}

console.log('\n─── POST con image / audio / sticker sin texto ───');
{
  for (const tipo of ['image', 'audio', 'sticker', 'document', 'location'] as const) {
    reiniciar();
    await limpiar();
    // Los números de prueba se repiten entre corridas: el acuse de hace un rato no cuenta.
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'wa:' } } });
    const t = tel();
    const cuerpo = cargaMeta([
      {
        wamid: `wamid.media-${tipo}`,
        de: t,
        ts: 1760000000,
        tipo,
        texto: null,
        extra: { [tipo]: { id: 'media-1', mime_type: 'application/octet-stream' } },
      },
    ]);
    const r = await mandar(cuerpo);
    ok(r.estado === 200, `${tipo} sin texto → 200, no revienta`, String(r.estado));
    const f = await fila(`wamid.media-${tipo}`);
    ok(f !== null && f.body === null, `${tipo}: se guarda sin body`, String(f?.body));
    ok(f?.handledAt !== null, `${tipo}: y queda atendido`);
    ok(groq.length === 0, `${tipo}: sin gastar una llamada a la IA`, String(groq.length));
    ok(f?.needsHuman === false, `${tipo}: NO se marca (se le pide que lo escriba)`, String(f?.needsHuman));
    /*
     * Desde el 17/10 la foto, el audio y el documento se le pasan al equipo y
     * al paciente se le dice eso (ver `archivosDelChat.ts`); el sticker no se
     * contesta; la ubicación sigue con el «no puedo abrir».
     */
    const esperado =
      tipo === 'sticker'
        ? alPaciente(t).length === 0
        : tipo === 'location'
          ? alPaciente(t).length === 1 && (alPaciente(t)[0].body ?? '').includes('no puedo abrir')
          : alPaciente(t).length === 1 && /Recib[ií]/.test(alPaciente(t)[0].body ?? '') && /equipo/.test(alPaciente(t)[0].body ?? '');
    ok(esperado, `${tipo}: se le contesta lo que toca`, String(alPaciente(t)[0]?.body ?? '(nada)').slice(0, 50));
  }
}
{
  // Con pie de foto sí hay texto: eso sí va al cerebro.
  reiniciar();
  await limpiar();
  const t = tel();
  const r = await mandar(
    cargaMeta([
      {
        wamid: 'wamid.pie1',
        de: t,
        ts: 1760000000,
        tipo: 'image',
        texto: null,
        extra: { image: { id: 'i1', caption: 'quiero una cita para esto' } },
      },
    ]),
  );
  ok(r.estado === 200, 'una foto CON pie de foto → 200', String(r.estado));
  ok(groq.length === 1, 'y el pie de foto sí llega al cerebro', String(groq.length));
  ok(
    (groq[0]?.pregunta ?? '').includes('quiero una cita para esto'),
    'con el texto del pie',
    JSON.stringify(groq[0]?.pregunta.slice(0, 60)),
  );
}

console.log('\n─── POST con cargas vacías o a medias ───');
{
  reiniciar();
  const casos: Array<[string, unknown]> = [
    ['{}', {}],
    ['entry: []', { entry: [] }],
    ['entry sin changes', { entry: [{ id: '1' }] }],
    ['changes vacío', { entry: [{ changes: [] }] }],
    ['change sin value', { entry: [{ changes: [{ field: 'messages' }] }] }],
    ['value sin messages', { entry: [{ changes: [{ value: { metadata: {} } }] }] }],
    ['messages: []', { entry: [{ changes: [{ value: { messages: [] } }] }] }],
    [
      'sin metadata',
      {
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      id: 'wamid.sm1',
                      from: '573001119999',
                      timestamp: '1760000000',
                      type: 'text',
                      text: { body: 'hola' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
    ['entry: null', { entry: null }],
    ['una lista pelada', [1, 2, 3]],
    ['un número', 42],
    ['un texto JSON', '"hola"'],
  ];
  for (const [nombre, carga] of casos) {
    const cuerpo = typeof carga === 'string' ? carga : JSON.stringify(carga);
    let escapo: unknown = null;
    let estado = 0;
    try {
      ({ estado } = await mandar(cuerpo));
    } catch (e) {
      escapo = e;
    }
    grave(escapo === null, `${nombre}: sin excepciones`, String(escapo));
    ok(estado === 200, `${nombre}: → 200`, String(estado));
  }
  await limpiar();
}

console.log('\n─── la ruta responde 200 aunque el bot falle ENTERO ───');
{
  reiniciar();
  await limpiar();
  const t = tel();
  guion = () => {
    throw new Error('groq inalcanzable');
  };
  guionMeta = () => new Response('{"error":{"message":"token caducado"}}', { status: 401 });
  const cuerpo = cargaMeta([{ wamid: 'wamid.todomal', de: t, texto: 'quiero una cita', ts: 1760000000 }]);
  let escapo: unknown = null;
  let r: Awaited<ReturnType<typeof mandar>> | null = null;
  try {
    r = await mandar(cuerpo);
  } catch (e) {
    escapo = e;
  }
  grave(escapo === null, 'la ruta no deja escapar nada', String(escapo));
  ok(r?.estado === 200, 'y responde 200 (un 500 haría que Meta reintentara para nada)', String(r?.estado));
  ok(r?.cuerpo.recibidos === 1, 'el mensaje YA está guardado, que es lo que importa', JSON.stringify(r?.cuerpo));
  const f = await fila('wamid.todomal');
  grave(f !== null, 'la fila existe');
  grave(
    f?.handledAt !== null,
    'y queda marcada aunque todo fallara',
    `handledAt=${String(f?.handledAt)} needsHuman=${String(f?.needsHuman)}`,
  );
  ok(f?.needsHuman === true, 'y en la bandeja', String(f?.needsHuman));
  guionMeta = () => new Response(JSON.stringify({ messages: [{ id: 'x' }] }), { status: 200 });
}

console.log('\n─── POST sin el secreto puesto: no se contesta ni se guarda ───');
{
  reiniciar();
  await limpiar();
  const guardado = env.WHATSAPP_APP_SECRET;
  delete env.WHATSAPP_APP_SECRET;
  const t = tel();
  const cuerpo = cargaMeta([{ wamid: 'wamid.nosec', de: t, texto: 'quiero una cita', ts: 1760000000 }]);
  const r = await mandar(cuerpo, firmar(cuerpo, guardado));
  ok(r.estado === 503, 'responde 503 para que Meta reintente luego', String(r.estado));
  ok((await prisma.whatsappMessage.count()) === 0, 'nada guardado');
  ok(groq.length === 0, 'y el bot sin llamar', String(groq.length));
  ok(envios.length === 0, 'y sin enviar nada a nadie', String(envios.length));
  env.WHATSAPP_APP_SECRET = guardado;
}

/* ================================================================== *
 * 8) Lo que no puede pasar nunca
 * ================================================================== */
console.log('\n═══ 8) Robustez de atenderEntrantes ═══');
{
  reiniciar();
  await limpiar();
  let escapo: unknown = null;
  let r: Awaited<ReturnType<typeof atenderEntrantes>> | null = null;
  try {
    r = await atenderEntrantes([]);
  } catch (e) {
    escapo = e;
  }
  grave(escapo === null, 'una lista vacía no revienta', String(escapo));
  ok(
    r?.contestados === 0 && r?.escalados === 0 && r?.enviados === 0,
    'y devuelve todo en cero',
    JSON.stringify(r),
  );
  ok(groq.length === 0, 'sin llamar a Groq', String(groq.length));
}
{
  // Todos los mensajes del grupo sin texto: el texto que sale es ''.
  reiniciar();
  await limpiar();
  const t = tel();
  const nuevos = [
    entrante({ wamid: 'wamid.vac1', fromPhone: t, body: null, kind: 'audio', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.vac2', fromPhone: t, body: '  ', kind: 'text', sentAt: new Date(T0 + SEG) }),
  ];
  await sembrarFilas(nuevos);
  let escapo: unknown = null;
  try {
    await atenderEntrantes(nuevos);
  } catch (e) {
    escapo = e;
  }
  grave(escapo === null, 'un grupo entero sin texto no revienta', String(escapo));
  ok(groq.length === 0, 'y no gasta IA', String(groq.length));
  const fs = await filasDe(t);
  grave(fs.every((f) => f.handledAt !== null), 'los dos quedan atendidos');
  ok(fs.every((f) => !f.needsHuman), 'y ninguno a la bandeja');
  grave(alPaciente(t).length === 1, 'con UNA respuesta, no dos', String(alPaciente(t).length));
}
{
  // Mensajes con el mismo sentAt al segundo: es lo normal en WhatsApp.
  reiniciar();
  await limpiar();
  const t = tel();
  const nuevos = [
    entrante({ wamid: 'wamid.iguala', fromPhone: t, body: 'hola', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.igualb', fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.igualc', fromPhone: t, body: 'para mañana', sentAt: new Date(T0) }),
  ];
  await sembrarFilas(nuevos);
  await atenderEntrantes(nuevos);
  grave(alPaciente(t).length === 1, 'tres mensajes del mismo segundo → una respuesta', String(alPaciente(t).length));
  ok(groq.length === 1, 'y una conversación', String(groq.length));
  const p = groq[0]?.pregunta ?? '';
  ok(
    p.includes('hola') && p.includes('quiero una cita') && p.includes('para mañana'),
    'con los tres textos dentro',
    JSON.stringify(p.slice(0, 90)),
  );
  const fs = await filasDe(t);
  const conRespuesta = fs.filter((f) => f.replyText !== null);
  ok(
    conRespuesta.length === 1,
    'y la respuesta queda en UNA sola fila, no repetida',
    `${conRespuesta.length} filas con replyText`,
  );
}
{
  // Un mensaje viejísimo y uno nuevo del mismo número en la misma entrega.
  reiniciar();
  await limpiar();
  const t = tel();
  const nuevos = [
    entrante({ wamid: 'wamid.lejos1', fromPhone: t, body: 'hace un mes', sentAt: new Date(T0 - 30 * DIA) }),
    entrante({ wamid: 'wamid.lejos2', fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0) }),
  ];
  await sembrarFilas(nuevos);
  let escapo: unknown = null;
  try {
    await atenderEntrantes(nuevos);
  } catch (e) {
    escapo = e;
  }
  grave(escapo === null, 'mensajes muy separados no revientan', String(escapo));
  grave(alPaciente(t).length === 1, 'una sola respuesta', String(alPaciente(t).length));
  const p = groq[0]?.pregunta ?? '';
  ok(
    p.startsWith('Mensaje del paciente') && p.indexOf('hace un mes') < p.indexOf('quiero una cita'),
    'y van en orden de sentAt aunque haya un mes entre medias',
    JSON.stringify(p.slice(0, 80)),
  );
  nota(
    'NOTA: se juntan en una sola conversación por muy viejo que sea el primero; ' +
      'el corte de 24 h solo existe en historialDe, no en la agrupación.',
  );
}

console.log('\n─── barrido final: nadie se queda en el limbo ───');
{
  reiniciar();
  await limpiar();
  const tels = [tel(), tel(), tel(), tel(), tel()];
  let i = 0;
  guion = (pregunta) => {
    i += 1;
    if (pregunta.includes('uno')) throw new Error('fetch roto');
    if (pregunta.includes('dos')) return errorGroq(429);
    if (pregunta.includes('tres')) return respGroq({ content: '', tool_calls: [] });
    return texto(RESPUESTA_NORMAL);
  };
  const nuevos = tels.map((t, k) =>
    entrante({
      wamid: `wamid.barrido${k}`,
      fromPhone: t,
      body: `soy ${['uno', 'dos', 'tres', 'cuatro', 'cinco'][k]} y quiero una cita`,
      sentAt: new Date(T0 + k * SEG),
    }),
  );
  await sembrarFilas(nuevos);
  let escapo: unknown = null;
  try {
    await atenderEntrantes(nuevos);
  } catch (e) {
    escapo = e;
  }
  grave(escapo === null, 'con tres fallos distintos a la vez, nada escapa', String(escapo));

  const fs = await prisma.whatsappMessage.findMany({});
  // Los dos que pasan del tope se dejan PENDIENTES a propósito: los contesta
  // `atenderPendientes` en la siguiente entrega.
  const pendientes = ['wamid.barrido3', 'wamid.barrido4'];
  const perdidos = fs.filter((f) => f.handledAt === null && !f.needsHuman && !pendientes.includes(f.wamid));
  grave(
    perdidos.length === 0,
    'ningún mensaje de los atendidos queda sin handledAt',
    perdidos.map((f) => f.wamid).join(',') || 'ninguno',
  );
  for (const t of tels) {
    grave(alPaciente(t).length <= 1, `a ${t} no se le manda más de un mensaje`, String(alPaciente(t).length));
  }
  const vacia = fs.find((f) => f.wamid === 'wamid.barrido2');
  ok(vacia?.needsHuman === false, 'una respuesta vacía del modelo NO escala: se le pide que lo repita', String(vacia?.needsHuman));
  ok(alPaciente(tels[2]).length === 1, 'y al paciente le llega algo', String(alPaciente(tels[2]).length));
  nota(`motivo: «${String(vacia?.needsHumanReason)}»`);
}

console.log('\n═══ 8-bis) Si hay una persona atendiendo, el bot se calla ═══');
{
  /*
   * El fallo tal cual lo vio el dueño: recepción contestó desde el panel
   * «¿quieres cancelar?», el paciente escribió «sí», y el bot contestó encima
   * con su frase. Dos voces en el mismo chat, una pisando a una persona de
   * verdad que estaba en mitad de una conversación.
   */
  reiniciar();
  await limpiar();
  const t = tel();
  const ahora = Math.floor(Date.now() / 1000);

  // Lo que el paciente escribió primero, y que el bot sí contesta.
  await mandar(cargaMeta([{ wamid: 'wamid.prev', de: t, texto: 'hola', ts: ahora - 600 }]));
  const antes = alPaciente(t).length;

  // Recepción contesta desde el panel: una fila del panel, como la escribe el envío real.
  await prisma.whatsappMessage.create({
    data: {
      wamid: `panel-${Date.now()}`,
      fromPhone: t,
      toPhoneId: '1',
      kind: 'panel',
      body: null,
      replyText: '¿Quieres cancelar?',
      sentAt: new Date(),
      handledAt: new Date(),
      raw: {},
    },
  });

  await mandar(cargaMeta([{ wamid: 'wamid.tras', de: t, texto: 'si', ts: ahora }]));
  grave(
    alPaciente(t).length === antes,
    'con una persona atendiendo, el bot NO manda nada',
    `${alPaciente(t).length - antes} mensajes de más`,
  );
  const fila = (await filasDe(t)).find((f) => f.wamid === 'wamid.tras');
  ok(fila?.handledAt !== null, 'pero el mensaje queda marcado, no en el limbo');
  ok(
    fila?.needsHuman === true,
    'y sale en la bandeja de quien lo está atendiendo',
    String(fila?.needsHuman),
  );

  /*
   * Y «Ya la atendí» se la devuelve al bot EN EL ACTO. Sin esto había que
   * esperar tres horas a que el silencio se levantara solo, y mientras tanto el
   * paciente escribía sin que le contestara nadie: ni el bot, callado, ni el
   * mostrador, que ya había cerrado la conversación.
   */
  await prisma.whatsappMessage.updateMany({
    where: { fromPhone: t, needsHuman: true, humanHandledAt: null },
    data: { humanHandledAt: new Date(), humanHandledById: null },
  });
  const antesDeVolver = alPaciente(t).length;
  await mandar(cargaMeta([{ wamid: 'wamid.vuelve', de: t, texto: 'hola otra vez', ts: ahora + 1 }]));
  grave(
    alPaciente(t).length === antesDeVolver + 1,
    'tras «Ya la atendí», el bot vuelve a contestar sin esperar las tres horas',
    `${alPaciente(t).length - antesDeVolver} respuestas`,
  );
}

console.log('\n═══ 9) Casos límite del enchufe ═══');
{
  /*
   * LA RÁFAGA EN TRES ENTREGAS A LA VEZ.
   *
   * Así escribe la gente por WhatsApp: «hola», «quiero una cita», «para
   * mañana», tres mensajes en seis segundos. Meta no garantiza entregarlos
   * juntos, y cuando los parte en tres llamadas el paciente recibía TRES
   * respuestas encima de la otra, cada una contestando medio contexto.
   *
   * Las tres entregas se disparan SIN esperar a la anterior, que es como
   * ocurre de verdad: tres peticiones vivas al mismo tiempo. Las dos primeras
   * tienen que callarse al ver que llegó algo más nuevo, y la última contesta
   * una sola vez con los tres mensajes delante.
   */
  reiniciar();
  await limpiar();
  const t = tel();
  /*
   * La hora es la de AHORA y no una fija: con una fecha vieja, el rescate de
   * mensajes rezagados los trata como «viejos» —los marca para que los vea una
   * persona en vez de contestarlos— y la prueba mediría otra cosa. Eso ya pasó:
   * con una fecha de hace un año, cada entrega marcaba las de las otras y las
   * tres contestaban igual.
   */
  const ahora = Math.floor(Date.now() / 1000);
  await Promise.all([
    mandar(cargaMeta([{ wamid: 'wamid.raf1', de: t, texto: 'hola', ts: ahora - 6 }])),
    mandar(cargaMeta([{ wamid: 'wamid.raf2', de: t, texto: 'quiero una cita', ts: ahora - 3 }])),
    mandar(cargaMeta([{ wamid: 'wamid.raf3', de: t, texto: 'para mañana', ts: ahora }])),
  ]);
  grave(
    alPaciente(t).length === 1,
    'tres entregas a la vez → UNA sola respuesta al paciente',
    `${alPaciente(t).length} envíos a ${t}`,
  );
  const fs = await filasDe(t);
  ok(
    fs.length === 3 && fs.every((f) => f.handledAt !== null),
    'y los tres mensajes quedan atendidos, ninguno en el limbo',
    `${fs.filter((f) => f.handledAt !== null).length} de ${fs.length}`,
  );
  ok(
    fs.filter((f) => f.replyText !== null).length === 1,
    'con un solo replyText: el de la respuesta que de verdad salió',
    String(fs.filter((f) => f.replyText !== null).length),
  );
}
{
  /*
   * Y lo contrario, que también tiene que seguir funcionando: dos mensajes
   * separados en el tiempo son dos turnos de conversación, no una ráfaga, y
   * cada uno merece su respuesta. Si la espera se tragara estos, el bot
   * dejaría de contestar a la mitad de lo que le escriben.
   */
  reiniciar();
  await limpiar();
  const t = tel();
  const ahoraSep = Math.floor(Date.now() / 1000);
  await mandar(cargaMeta([{ wamid: 'wamid.sep1', de: t, texto: 'hola', ts: ahoraSep - 60 }]));
  await mandar(cargaMeta([{ wamid: 'wamid.sep2', de: t, texto: 'quiero una cita', ts: ahoraSep }]));
  grave(
    alPaciente(t).length === 2,
    'dos mensajes separados en el tiempo → dos respuestas, como debe ser',
    `${alPaciente(t).length} envíos a ${t}`,
  );
}
{
  // El mismo wamid repetido DENTRO de la misma entrega.
  reiniciar();
  await limpiar();
  const t = tel();
  const cuerpo = cargaMeta([
    { wamid: 'wamid.dentro1', de: t, texto: 'quiero una cita', ts: 1760000000 },
    { wamid: 'wamid.dentro1', de: t, texto: 'quiero una cita', ts: 1760000000 },
  ]);
  const r = await mandar(cuerpo);
  ok(r.estado === 200, 'el mismo wamid dos veces en una entrega → 200', String(r.estado));
  ok(r.cuerpo.recibidos === 1, 'solo cuenta uno', JSON.stringify(r.cuerpo));
  grave(alPaciente(t).length === 1, 'y una sola respuesta', String(alPaciente(t).length));
}
{
  // El tope descarta por el ORDEN DEL ARRAY, no por antigüedad.
  reiniciar();
  await limpiar();
  const tels = [tel(), tel(), tel(), tel()];
  const nuevos = [
    entrante({ wamid: 'wamid.ord0', fromPhone: tels[0], body: 'llegue tercero', sentAt: new Date(T0 + 30 * SEG) }),
    entrante({ wamid: 'wamid.ord1', fromPhone: tels[1], body: 'llegue cuarto', sentAt: new Date(T0 + 40 * SEG) }),
    entrante({ wamid: 'wamid.ord2', fromPhone: tels[2], body: 'llegue segundo', sentAt: new Date(T0 + 20 * SEG) }),
    // El MÁS VIEJO, pero el último del array.
    entrante({ wamid: 'wamid.ord3', fromPhone: tels[3], body: 'llegue primero', sentAt: new Date(T0) }),
  ];
  await sembrarFilas(nuevos);
  await atenderEntrantes(nuevos);
  const elViejo = await fila('wamid.ord3');
  ok(
    elViejo?.needsHuman === false,
    'LÍMITE: el tope descarta por el orden del array, así que el que escribió ' +
      'ANTES puede ser el que se queda sin bot',
    `el más viejo quedó needsHuman=${String(elViejo?.needsHuman)}`,
  );
  nota('Ordenar los grupos por el sentAt más viejo antes del bucle lo arreglaría.');
}
{
  // Un grupo cuyo ÚLTIMO mensaje no trae texto (escribe y luego manda una foto).
  reiniciar();
  await limpiar();
  const t = tel();
  const nuevos = [
    entrante({ wamid: 'wamid.ult1', fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.ult2', fromPhone: t, body: null, kind: 'image', sentAt: new Date(T0 + SEG) }),
  ];
  await sembrarFilas(nuevos);
  await atenderEntrantes(nuevos);
  ok(groq.length === 1, 'el texto que hay sí llega al cerebro', String(groq.length));
  ok(
    (groq[0]?.pregunta ?? '').includes('quiero una cita'),
    'con el texto del primero',
    JSON.stringify(groq[0]?.pregunta.slice(0, 60)),
  );
  grave(alPaciente(t).length === 1, 'una sola respuesta', String(alPaciente(t).length));
  const fs = await filasDe(t);
  ok(
    fs[1]?.replyText !== null && fs[0]?.replyText === null,
    'la respuesta queda en el último del grupo (la foto), que es lo que toca para leerlo en orden',
    `[${String(fs[0]?.replyText)}] [${String(fs[1]?.replyText).slice(0, 25)}]`,
  );
}
{
  /*
   * La rama del TOPE llama a `marcar` SIN try/catch (whatsapp.ts:63) mientras
   * la del bucle normal lo envuelve (:109-122). Si ese marcar falla, se cae
   * `atenderEntrantes` entera y los grupos que quedaban se pierden.
   *
   * Es sintético —hoy la ruta nunca produce un wamid que no sea texto— pero
   * enseña la asimetría: con un error de base en ese punto, el resultado es el
   * mismo.
   */
  reiniciar();
  await limpiar();
  const buenos = [tel(), tel(), tel()];
  const nuevos: MensajeEntrante[] = buenos.map((t, i) =>
    entrante({ wamid: `wamid.asim${i}`, fromPhone: t, body: 'quiero una cita', sentAt: new Date(T0 + i * SEG) }),
  );
  // El cuarto grupo cae en la rama del tope y su marcar revienta.
  nuevos.push(
    entrante({ wamid: 12345 as never, fromPhone: tel(), body: 'hola', sentAt: new Date(T0 + 9 * SEG) }),
  );
  const ultimo = tel();
  nuevos.push(
    entrante({ wamid: 'wamid.asim-ultimo', fromPhone: ultimo, body: 'quiero una cita', sentAt: new Date(T0 + 10 * SEG) }),
  );
  await sembrarFilas(nuevos.filter((m) => typeof m.wamid === 'string'));

  let escapo: unknown = null;
  try {
    await atenderEntrantes(nuevos);
  } catch (e) {
    escapo = e;
  }
  grave(
    escapo === null,
    'la rama del tope no tiene try/catch: un fallo al marcar ahí ESCAPA de atenderEntrantes',
    String(escapo).slice(0, 110),
  );
  const f = await fila('wamid.asim-ultimo');
  // Pasó del tope: se deja pendiente para `atenderPendientes`, no se pierde.
  grave(
    f?.handledAt === null && f?.needsHuman !== true,
    'el grupo que venía detrás queda PENDIENTE para la siguiente entrega',
    `handledAt=${String(f?.handledAt)} needsHuman=${String(f?.needsHuman)}`,
  );
  // En la rama normal, el mismo fallo sí está contenido.
  reiniciar();
  await limpiar();
  const sano = tel();
  const dos = [
    entrante({ wamid: 54321 as never, fromPhone: tel(), body: 'quiero una cita', sentAt: new Date(T0) }),
    entrante({ wamid: 'wamid.asim-sano', fromPhone: sano, body: 'quiero una cita', sentAt: new Date(T0 + SEG) }),
  ];
  await sembrarFilas([dos[1]]);
  let escapo2: unknown = null;
  try {
    await atenderEntrantes(dos);
  } catch (e) {
    escapo2 = e;
  }
  ok(escapo2 === null, 'en la rama normal el mismo fallo SÍ está contenido', String(escapo2).slice(0, 60));
  ok(
    (await fila('wamid.asim-sano'))?.handledAt !== null,
    'y el grupo siguiente se atiende',
  );
}

console.log('\n─── ¿quién lee needsHuman? ───');
{
  /*
   * No hay ni ruta ni pantalla que lea whatsapp_messages: `sinAtender` está
   * exportado y nadie lo llama, y `needsHuman` no se consulta en ningún sitio
   * de src/. Se deja escrito aquí porque es lo que decide si «marcar para una
   * persona» sirve de algo.
   */
  const enBandeja = await prisma.whatsappMessage.count({ where: { needsHuman: true } });
  nota(`filas con needsHuman=true en la base al terminar: ${enBandeja}`);
  nota('AVISO: nada en src/ consulta whatsapp_messages fuera del webhook y del bot.');
}

/* ================================================================== *
 * 9) LA CONVERSACIÓN REAL, TURNO POR TURNO
 *
 * Esta es la conversación que originó los tres arreglos. Un paciente de verdad,
 * un 9 de octubre. Se presentó al principio y, cinco intercambios después, el
 * bot le volvió a pedir el nombre; él lo repitió y la conversación acabó
 * escalada con «La IA falló (proveedor)».
 *
 * El doble de Groq de esta sección no es un guion ciego: DECIDE mirando lo que
 * le llega. Si el nombre no está en lo que ve —ni en la ventana ni en el prompt—
 * vuelve a pedirlo, que es exactamente lo que hizo el modelo de verdad. Así la
 * prueba falla si el arreglo se deshace, en vez de pasar porque el guion dice
 * que pase.
 * ================================================================== */
console.log('\n═══ 9) la conversación real, turno por turno ═══');

/** ¿Está el nombre del paciente en algo de lo que se le manda al modelo? */
function nombreALaVista(cuerpo: LlamadaGroq['cuerpo']): string | null {
  const todo = (cuerpo.messages ?? []).map((m) => String(m.content ?? '')).join('\n');
  const m = /juan david moncayo mu(?:ñ|n)oz/i.exec(todo);
  return m ? m[0] : null;
}
/** Lo mismo, pero solo en la ventana de turnos (sin el prompt del sistema). */
function nombreEnLaVentana(cuerpo: LlamadaGroq['cuerpo']): boolean {
  const turnos = (cuerpo.messages ?? []).filter((m) => m.role !== 'system');
  return /juan david moncayo mu(?:ñ|n)oz/i.test(turnos.map((m) => String(m.content ?? '')).join('\n'));
}
const promptDelSistema = (c: LlamadaGroq['cuerpo']) =>
  String((c.messages ?? []).find((m) => m.role === 'system')?.content ?? '');
/** El último texto que una herramienta le devolvió al modelo. */
const ultimoDeHerramienta = (c: LlamadaGroq['cuerpo']) => {
  const tools = (c.messages ?? []).filter((m) => m.role === 'tool');
  return String(tools[tools.length - 1]?.content ?? '');
};
/** Las horas en reloj de 24 h que haya en un texto: las prohibidas. */
function horas24(t: string): string[] {
  const malas: string[] = [];
  for (const m of t.matchAll(/\b([0-2]?\d):([0-5]\d)\s*(a\.?\s*m\.?|p\.?\s*m\.?)?/gi)) {
    const h = Number(m[1]);
    const mer = (m[3] ?? '').replace(/[\s.]/g, '').toLowerCase();
    if (!mer || h > 12 || h === 0) malas.push(m[0].trim());
  }
  return malas;
}

/**
 * El modelo de juguete.
 *
 * Reproduce lo que hizo el de verdad: contesta con texto mientras recoge datos,
 * llama a «ver_horarios_libres» cuando le preguntan por un día, y cuando la
 * persona elige una hora intenta agendar — pero SOLO si sabe a nombre de quién.
 * Si no lo sabe, lo pregunta. Esa rama es el fallo original.
 */
function modeloDeJuguete(pregunta: string, cuerpo: LlamadaGroq['cuerpo']): Response {
  /*
   * El mensaje llega envuelto («Mensaje del paciente:\n"""…"""»), que es la
   * defensa contra inyecciones del cerebro. Para decidir hay que mirar lo de
   * dentro, igual que lo mira el modelo de verdad.
   */
  const dentro = /"""\s*([\s\S]*?)\s*"""/.exec(pregunta);
  const dicho = (dentro ? dentro[1] : pregunta).toLowerCase().trim();
  const resultado = ultimoDeHerramienta(cuerpo);

  // Si acaba de llegar el resultado de una herramienta, se redacta con él.
  if (resultado) {
    if (resultado.startsWith('LISTO')) {
      return texto('Listo, tu cita quedó guardada. Del centro te escriben para confirmarla.');
    }
    const horas = [...resultado.matchAll(/\d{1,2}:\d{2}\s*[ap]\.\s*m\./gi)].map((m) => m[0]);
    return texto(
      horas.length
        ? `Tenemos libre a estas horas: ${horas.join(', ')}. ¿Cuál te sirve?`
        : 'No tengo horas para ese día. ¿Te miro otro?',
    );
  }

  if (/^buenas|^hola/.test(dicho)) return texto('Buenas tardes, ¿en qué puedo ayudarte?');
  if (/agendar|cita/.test(dicho) && !/mañana|sabado|sábado/.test(dicho)) {
    return texto('Claro. ¿Cuál es tu nombre y apellido, por favor?');
  }
  if (/moncayo/.test(dicho)) {
    return texto('Perfecto. ¿Qué día y a qué hora te gustaría la cita?');
  }
  if (/mañana|manana/.test(dicho)) return conHerramienta('ver_horarios_libres', { fecha: 'mañana' });
  if (/otra hora/.test(dicho)) return conHerramienta('ver_horarios_libres', { fecha: 'mañana' });
  if (/sabado|sábado/.test(dicho)) {
    return conHerramienta('ver_horarios_libres', { fecha: 'el sábado' });
  }

  // La persona eligió una hora. Aquí es donde se rompía todo.
  if (/dame|quiero|me sirve|esa/.test(dicho)) {
    const nombre = nombreALaVista(cuerpo);
    if (!nombre) {
      return texto('¿Cuál es tu nombre completo para agendar la cita?');
    }
    const ofrecidas = [...ultimaOferta.matchAll(/(\d{1,2}:\d{2}\s*[ap]\.\s*m\.)/gi)].map((m) => m[1]);
    const elegida = ofrecidas[ofrecidas.length - 1] ?? '10:00 a. m.';
    return conHerramienta('agendar', { nombre, fecha: diaElegido, hora: elegida });
  }
  return texto('Cuéntame, ¿en qué te ayudo?');
}

/** La última lista de horas que la herramienta ofreció, y para qué día. */
let ultimaOferta = '';
let diaElegido = '';

/**
 * Manda un mensaje del paciente por el webhook y devuelve lo que se le contestó.
 *
 * Se usa la ruta de verdad para que el camino sea el entero: guardar, agrupar,
 * reconstruir el historial, armar el prompt, llamar al cerebro y enviar.
 */
async function hablarComoPaciente(
  telefono: string,
  cuerpo: string,
  wamid: string,
  cuando: Date,
): Promise<{ respuesta: string; prompt: string; peticiones: LlamadaGroq[] }> {
  const marcaAnterior = groq.length;
  const enviosAntes = envios.length;
  await mandar(
    cargaMeta([
      { wamid, de: telefono, texto: cuerpo, ts: Math.floor(cuando.getTime() / 1000), nombre: 'Juan' },
    ]),
  );
  const peticiones = groq.slice(marcaAnterior);
  const nuevos = envios.slice(enviosAntes).filter((e) => e.to === telefono);
  // La última oferta de horas se recuerda para el turno en que la persona elige.
  for (const p of peticiones) {
    const r = ultimoDeHerramienta(p.cuerpo);
    // También cuando el día pedido no tiene y ofrece el más cercano: pasa los
    // sábados por la tarde, cuando «mañana» es domingo (solo trasplantes).
    if (/Horas libres el|Lo más cercano es/.test(r)) {
      ultimaOferta = r;
      diaElegido = (/\((\d{4}-\d{2}-\d{2})\)/.exec(r) ?? [])[1] ?? diaElegido;
    }
  }
  return {
    respuesta: nuevos.map((e) => e.body).join(' | '),
    prompt: promptDelSistema(peticiones[0]?.cuerpo ?? { messages: [] }),
    peticiones,
  };
}

{
  reiniciar();
  await limpiar();
  await prisma.appointment.deleteMany({});
  olvidar();
  guion = modeloDeJuguete;
  ultimaOferta = '';
  diaElegido = '';

  const t = tel();
  const AHORA = Date.now();
  // Un minuto entre mensajes: una conversación seguida, muy por debajo del
  // silencio de tres horas que reinicia el hilo.
  let reloj = AHORA - 12 * MIN;
  const paso = () => new Date((reloj += MIN));

  const guionDelPaciente = [
    'buenas tardes',
    'me gustaria agendar una cita',
    'juan david moncayo muñoz',
    'el dia de mañana a las 5 hay disponibilidad',
    'que otra hora tienes',
    'para el sabado ?',
    'dame las 6',
  ];

  const respuestas: string[] = [];
  const tamanos: Array<{ prompt: number; cuerpo: number }> = [];
  let volvieronAPedirNombre = false;

  for (let i = 0; i < guionDelPaciente.length; i += 1) {
    const r = await hablarComoPaciente(t, guionDelPaciente[i], `wamid.conv.${i}`, paso());
    respuestas.push(r.respuesta);
    console.log(`      ${i + 1}. paciente: ${guionDelPaciente[i]}`);
    console.log(`         bot:      ${r.respuesta}`);
    for (const p of r.peticiones) {
      tamanos.push({
        prompt: promptDelSistema(p.cuerpo).length,
        cuerpo: JSON.stringify(p.cuerpo).length,
      });
    }
    // A partir del turno en que ya dio el nombre, no se le puede volver a pedir.
    if (i >= 3 && /nombre|apellido/i.test(r.respuesta)) volvieronAPedirNombre = true;
  }

  grave(
    !volvieronAPedirNombre,
    'el bot NO vuelve a pedir el nombre después de que la persona se presentara',
    respuestas.slice(3).join(' // '),
  );

  const citasHechas = await prisma.appointment.findMany({});
  grave(
    citasHechas.length === 1,
    'la conversación termina con la cita agendada',
    `${citasHechas.length} citas: ${JSON.stringify(citasHechas.map((c) => c.startsAt.toISOString()))}`,
  );
  ok(
    citasHechas[0]?.contactName?.toLowerCase().includes('moncayo') === true,
    'y a nombre del paciente, no de «el paciente»',
    String(citasHechas[0]?.contactName),
  );

  const filas = await filasDe(t);
  const escalados = filas.filter((f) => f.needsHuman);
  grave(
    escalados.length === 0,
    'y sin escalar en ningún momento',
    JSON.stringify(escalados.map((f) => f.needsHumanReason)),
  );

  const con24 = respuestas.flatMap((r) => horas24(r));
  grave(
    con24.length === 0,
    'ninguna respuesta que recibió el paciente lleva una hora en reloj de 24 horas',
    JSON.stringify(con24),
  );
  ok(
    respuestas.some((r) => /[ap]\.\s*m\./i.test(r)),
    'y sí las lleva en 12 horas con «a. m.» / «p. m.»',
    respuestas.join(' // '),
  );

  /* ── Los números del prompt ────────────────────────────────────── */
  const maxPrompt = Math.max(...tamanos.map((x) => x.prompt));
  const maxCuerpo = Math.max(...tamanos.map((x) => x.cuerpo));
  const medioCuerpo = Math.round(tamanos.reduce((a, x) => a + x.cuerpo, 0) / tamanos.length);
  nota(`llamadas a Groq en la conversación: ${tamanos.length}`);
  nota(`prompt del sistema: ${Math.min(...tamanos.map((x) => x.prompt))}–${maxPrompt} caracteres`);
  nota(`cuerpo entero de la petición: medio ${medioCuerpo}, máximo ${maxCuerpo} caracteres`);
  /*
   * 6.000, y antes 4.600. El número sube por lo mismo que en `t-preguntas` —el
   * prompt pelado pasó de ~3.330 a ~4.670 al entrar la identificación del
   * paciente, las reglas de la cédula y el bloque de tono— y aquí sube un poco
   * más que allí porque este prompt es el GORDO de verdad: lleva además el
   * bloque de «lo que esta conversación ya dijo» y el recorte del mensaje
   * anterior del bot, que solo existen a mitad de una conversación.
   *
   * La aserción sigue sirviendo para lo que servía: cazar que alguien meta en el
   * prompt algo que crece con la conversación. Un historial que se colara dentro
   * del prompt, o las respuestas completas de las preguntas frecuentes, se irían
   * muy por encima de esto.
   */
  /*
   * Y DE 6.000 A 6.150 (3/11): quién realiza cada tratamiento va entre
   * paréntesis en la lista (« (auxiliar)») con una línea que lo explica. Lo
   * pidió el caso de Julián: «¿la Dra. Casilda estaría ese día?» para una
   * mesoterapia, contestado con «Te atiende nuestro especialista».
   */
  /*
   * Y DE 6.150 A 6.300 (10/11): una línea de 115 caracteres, «el tratamiento
   * de una cita no se cambia por aquí» (la limpieza de cuero cabelludo que el
   * bot dio por cambiada a facial).
   */
  /*
   * Y DE 6.300 A 6.550 (23/11): la línea de que las dudas del paciente se le
   * pasan a la doctora en vez de «solo le ayudo con citas».
   */
  ok(maxPrompt < 6800, 'el prompt del sistema sigue por debajo del techo de 6.800', String(maxPrompt));

  /*
   * LO QUE CUESTA LA VENTANA, medido en esta conversación y no a ojo.
   *
   * Se mide sobre el último turno, que es el que lleva la ventana llena: cuánto
   * pesan los diez turnos que viajan, cuánto pesarían los seis de antes, y cuánto
   * pesa el bloque de datos recordados que los sustituye. Los tres números juntos
   * son el argumento de por qué la ventana se queda en diez.
   */
  const ultima = groq[groq.length - 1]?.cuerpo ?? { messages: [] };
  const ventana = (ultima.messages ?? []).filter(
    (m) => m.role !== 'system' && m.role !== 'tool',
  );
  const pesoVentana = ventana.reduce((a, m) => a + String(m.content ?? '').length, 0);
  const pesoSeis = ventana
    .slice(-7) // los 6 turnos viejos + el mensaje de ahora
    .reduce((a, m) => a + String(m.content ?? '').length, 0);
  /*
   * El bloque se mide por LÍNEAS y no cortando por la primera línea en blanco:
   * `instrucciones` filtra las líneas vacías antes de unir, así que en el prompt
   * no hay ninguna y un corte por «\n\n» se llevaba el prompt entero.
   */
  const prompt = promptDelSistema(ultima);
  const lineas = prompt.split('\n');
  const desdeBloque = lineas.findIndex((l) => l.startsWith('LO QUE ESTA'));
  const hastaBloque = lineas.findIndex((l) => l.startsWith('CÓMO AGENDAS'));
  const bloque =
    desdeBloque >= 0 && hastaBloque > desdeBloque
      ? lineas.slice(desdeBloque, hastaBloque).join('\n')
      : '';
  console.log('      ↳ el bloque, literal:');
  for (const l of bloque.split('\n')) console.log(`         ${l}`);
  nota(`ventana de ${ventana.length} mensajes: ${pesoVentana} caracteres`);
  nota(`la misma ventana recortada a 6 turnos habría pesado: ${pesoSeis} caracteres`);
  nota(`subir de 6 a 10 turnos cuesta ${pesoVentana - pesoSeis} caracteres por llamada`);
  nota(`el bloque de datos recordados mide ${bloque.length} caracteres (fijo, no crece)`);
}

console.log('\n─── loQueYaSeSabe: qué reconoce y qué NO ───');
{
  /*
   * El riesgo de esto no es quedarse corto: es inventar. Un nombre falso en el
   * prompt hace que el bot agende a ese nombre sin volver a preguntar, y
   * recepción acaba llamando a alguien que no existe. Así que la mitad de estas
   * aserciones comprueban lo que NO debe reconocer.
   */
  const conocimientoDePrueba = (await import(
    '../src/server/modules/bot/conocimiento.ts'
  )) as typeof import('../src/server/modules/bot/conocimiento.ts');
  const tratamientos = (await conocimientoDePrueba.conocimiento()).tratamientos;

  const P = (texto: string) => ({ de: 'persona' as const, texto });
  const B = (texto: string) => ({ de: 'bot' as const, texto });

  const caso1 = loQueYaSeSabe(
    [
      P('buenas tardes'),
      B('Buenas tardes, ¿en qué puedo ayudarte?'),
      P('me gustaria agendar una cita'),
      B('Claro, para agendar la cita necesito tu nombre completo. ¿Cuál es tu nombre y apellido?'),
      P('juan david moncayo muñoz'),
      B('Perfecto, Juan David Moncayo Muñoz. ¿Qué día y hora te gustaría?'),
    ],
    tratamientos,
  );
  ok(caso1.nombre === 'juan david moncayo muñoz', 'reconoce el nombre que contestó a la pregunta', JSON.stringify(caso1));

  ok(
    loQueYaSeSabe([P('juan david moncayo muñoz')]).nombre === undefined,
    'NO lo reconoce si el bot no lo había pedido (podría ser cualquier cosa)',
    JSON.stringify(loQueYaSeSabe([P('juan david moncayo muñoz')])),
  );
  ok(
    loQueYaSeSabe([B('¿Cuál es tu nombre y apellido?'), P('muchas gracias')]).nombre === undefined,
    'un «muchas gracias» tras la pregunta NO es un nombre',
  );
  ok(
    loQueYaSeSabe([B('¿Cuál es tu nombre?'), P('el paciente')]).nombre === undefined,
    'ni «el paciente»',
  );
  ok(
    loQueYaSeSabe([B('¿Cuál es tu nombre?'), P('no se')]).nombre === undefined,
    'ni «no se»',
  );
  ok(
    loQueYaSeSabe([B('¿A nombre de quién la dejo?'), P('a las 3 de la tarde')]).nombre === undefined,
    'ni una hora con cifras',
  );
  ok(
    loQueYaSeSabe([B('¿Cuál es tu nombre?'), P('quiero una cita para mi mama que se llama rosa')])
      .nombre === undefined,
    'ni una frase larga entera',
  );
  ok(
    loQueYaSeSabe([
      B('Perfecto, Juan David Moncayo. ¿Qué día te sirve?'),
      P('el sabado mejor'),
    ]).nombre === undefined,
    'el bot NOMBRANDO a la persona no cuenta como pregunta (no abre la puerta)',
  );
  const correccion = loQueYaSeSabe([
    B('¿Cuál es tu nombre?'),
    P('juan moncayo'),
    B('¿Cuál es el nombre de quien viene?'),
    P('maria fernanda rosero'),
  ]);
  ok(correccion.nombre === 'maria fernanda rosero', 'gana la corrección, no el primer nombre', JSON.stringify(correccion));

  const conTratamiento = loQueYaSeSabe(
    [P('quiero una cita de mesoterapia capilar')],
    tratamientos,
  );
  ok(
    conTratamiento.tratamiento === 'Mesoterapia capilar',
    'reconoce el tratamiento del catálogo',
    JSON.stringify(conTratamiento),
  );
  ok(
    /*
     * Era «trasplante de luna»: desde que una palabra propia con dedazos
     * elige tratamiento (la «mesoteriapia» de producción), «trasplante» elige
     * el único trasplante de este catálogo, que es lo correcto. Lo que se
     * vigila sigue siendo que algo ajeno al catálogo no elija nada.
     */
    loQueYaSeSabe([P('quiero un tratamiento de luna')], tratamientos).tratamiento === undefined,
    'y no inventa uno que no está en el catálogo',
  );

  const hoyClinica = hoyEnLaClinica();
  const conDia = loQueYaSeSabe([P('el dia de mañana a las 5 hay disponibilidad')], tratamientos);
  ok(conDia.dia !== undefined && conDia.dia > hoyClinica, 'reconoce «mañana» como día futuro', JSON.stringify(conDia));
  ok(conDia.hora === '17:00', 'y «a las 5» como las 5 de la tarde', String(conDia.hora));
  ok(
    loQueYaSeSabe([P('se me cae el pelo desde hace 3 meses')], tratamientos).dia === undefined,
    'no saca un día de «hace 3 meses»',
    JSON.stringify(loQueYaSeSabe([P('se me cae el pelo desde hace 3 meses')], tratamientos)),
  );
  /*
   * El día y la hora no se pueden coger de turnos distintos: así se inventaba
   * un «el sábado a las 5» que nadie dijo (las 5 eran para el viernes).
   *
   * EL «AHORA» VA FIJO, y no es un adorno: con la fecha del reloj, esta
   * aserción fallaba sola los viernes. «Mañana» y «el sábado» son el MISMO día
   * un viernes, y entonces no hay cambio de día que borre nada —el código hace
   * lo correcto y la prueba acusaba—. Un lunes los dos días son distintos y es
   * el caso que se quiere medir.
   */
  const UN_LUNES = new Date('2026-10-12T15:00:00Z');
  const cambioDeDia = loQueYaSeSabe(
    [P('el dia de mañana a las 5 hay disponibilidad'), P('para el sabado ?')],
    tratamientos,
    UN_LUNES,
  );
  ok(
    cambioDeDia.hora === undefined,
    'cambiar de día olvida la hora del día anterior',
    JSON.stringify(cambioDeDia),
  );
  const refina = loQueYaSeSabe(
    [P('para el sabado ?'), P('a las 4 de la tarde')],
    tratamientos,
  );
  ok(
    refina.hora === '16:00' && refina.dia !== undefined,
    'pero una hora dicha después SÍ refina el día que ya había',
    JSON.stringify(refina),
  );

  ok(
    Object.keys(loQueYaSeSabe([], tratamientos)).length === 0,
    'una conversación vacía no sabe nada',
  );
  ok(
    Object.keys(loQueYaSeSabe([P('hola'), B('Buenas, ¿en qué te ayudo?')], tratamientos)).length === 0,
    'y un «hola» tampoco',
  );
}

console.log('\n─── el nombre sobrevive aunque se caiga de la ventana ───');
{
  /*
   * La ventana subió de 6 a 10 turnos, y con eso la conversación de arriba cabe
   * entera. Pero una ventana siempre se puede desbordar: basta con que la
   * persona pregunte tres cosas más por el camino. Lo que no se puede desbordar
   * es el bloque de «lo que esta conversación ya dijo», que viaja en el prompt
   * del sistema y no depende de cuántos turnos quepan.
   *
   * Aquí la conversación lleva seis intercambios de relleno entre el nombre y la
   * hora: el nombre YA NO está en la ventana, y el bot tiene que agendar igual.
   */
  reiniciar();
  await limpiar();
  await prisma.appointment.deleteMany({});
  olvidar();
  guion = modeloDeJuguete;
  ultimaOferta = '';
  diaElegido = '';

  const t = tel();
  let reloj = Date.now() - 30 * MIN;
  const paso = () => new Date((reloj += MIN));

  const largo = [
    'buenas tardes',
    'me gustaria agendar una cita',
    'juan david moncayo muñoz',
    'gracias',
    'una pregunta mas',
    'donde quedan ustedes',
    'ah ok perfecto',
    'y tienen parqueadero',
    'listo muchas gracias',
    'el dia de mañana a las 5 hay disponibilidad',
    'para el sabado ?',
    'dame las 6',
  ];

  let ultimaRespuesta = '';
  let ultimaPeticion: LlamadaGroq | undefined;
  for (let i = 0; i < largo.length; i += 1) {
    const r = await hablarComoPaciente(t, largo[i], `wamid.largo.${i}`, paso());
    ultimaRespuesta = r.respuesta;
    ultimaPeticion = r.peticiones[0];
  }

  const cuerpo = ultimaPeticion?.cuerpo ?? { messages: [] };
  ok(
    !nombreEnLaVentana(cuerpo),
    'con doce intercambios el nombre YA NO cabe en la ventana de turnos',
    JSON.stringify((cuerpo.messages ?? []).filter((m) => m.role !== 'system').map((m) => String(m.content ?? '').slice(0, 30))),
  );
  grave(
    /juan david moncayo/i.test(promptDelSistema(cuerpo)),
    'pero SÍ viaja en el prompt del sistema, en «lo que esta conversación ya dijo»',
    promptDelSistema(cuerpo).slice(promptDelSistema(cuerpo).indexOf('LO QUE ESTA')).slice(0, 200),
  );
  ok(
    !/nombre|apellido/i.test(ultimaRespuesta),
    'así que el bot no vuelve a pedir el nombre',
    ultimaRespuesta,
  );
  grave(
    (await prisma.appointment.count()) === 1,
    'y la cita se agenda igual',
    String(await prisma.appointment.count()),
  );
  await prisma.appointment.deleteMany({});
}

console.log('\n─── el silencio de 3 horas también borra lo que se sabía ───');
{
  /*
   * El reinicio de tres horas es deliberado y tiene sus propias pruebas más
   * arriba: un «hola» tras tres horas de silencio es un saludo, no la respuesta
   * pendiente de hace rato. Lo que hay que comprobar ahora es que el bloque de
   * datos recordados NO se lo salta: si sobreviviera al silencio, el bot
   * arrancaría una conversación nueva diciéndole su nombre a alguien que acaba
   * de escribir «hola», que es peor que la pregunta repetida que se arregló.
   */
  reiniciar();
  await limpiar();
  olvidar();
  const t = tel();
  const base = Date.now();

  await sembrarFilas([
    entrante({
      wamid: 'wamid.olvido1',
      fromPhone: t,
      body: 'juan david moncayo muñoz',
      sentAt: new Date(base - 4 * HORA),
      handledAt: new Date(base - 4 * HORA),
    } as never),
  ]);
  await prisma.whatsappMessage.update({
    where: { wamid: 'wamid.olvido1' },
    data: { replyText: 'Perfecto. ¿Cuál es tu nombre y apellido?' },
  });

  guion = modeloDeJuguete;
  const r = await hablarComoPaciente(t, 'hola', 'wamid.olvido2', new Date(base));
  const prompt = promptDelSistema(r.peticiones[0]?.cuerpo ?? { messages: [] });

  grave(
    !/juan david moncayo/i.test(prompt),
    'tras cuatro horas de silencio, el nombre ya no viaja en el prompt',
    prompt.includes('LO QUE ESTA') ? prompt.slice(prompt.indexOf('LO QUE ESTA'), prompt.indexOf('LO QUE ESTA') + 160) : '(sin bloque, correcto)',
  );
  ok(
    !/LO QUE ESTA CONVERSACIÓN YA DIJO/.test(prompt),
    'ni hay bloque de datos recordados: la conversación empezó de cero',
  );
  ok(
    (r.peticiones[0]?.cuerpo.messages ?? []).filter((m) => m.role !== 'system').length === 1,
    'y la ventana solo lleva el «hola» que acaba de llegar',
    JSON.stringify((r.peticiones[0]?.cuerpo.messages ?? []).map((m) => m.role)),
  );
  ok(/buen[oa]s|hola/i.test(r.respuesta), 'así que el bot saluda', r.respuesta);
}

console.log('\n═══ El bot le pide ayuda al EQUIPO y le pasa la respuesta al paciente ═══');
{
  reiniciar();
  await limpiar();
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
  // El doble de env no aplica los valores por defecto del esquema: se pone aquí.
  (env as Record<string, unknown>).BOT_NUMEROS_DEL_EQUIPO = '573009100013,573009100026';
  const EQUIPO_1 = '573009100013';
  const EQUIPO_2 = '573009100026';
  // 30/10: a Casilda (la doctora) también le llegan los avisos generales.
  const CASILDA = '573009100015';
  (env as Record<string, unknown>).BOT_NUMERO_DE_LA_DOCTORA = CASILDA;
  const paciente = tel();
  let vuelta = 0;
  guion = () => {
    vuelta += 1;
    return vuelta === 1
      ? conHerramienta('consultar_al_equipo', { pregunta: '¿Atienden a menores de 16 años?' })
      : texto('Lo consulté con el equipo del centro; en cuanto me respondan le escribo por aquí.');
  };
  const pregunta = entrante({
    wamid: 'wamid.eq1',
    fromPhone: paciente,
    body: 'que pasa si quiero llevar a mi hijo de 16 años',
    profileName: 'Solventra',
    sentAt: new Date(),
  });
  await sembrarFilas([pregunta]);
  await atenderEntrantes([pregunta]);

  ok(alPaciente(paciente).length === 1, 'el paciente recibe «lo consulté con el equipo»', alPaciente(paciente)[0]?.body);
  ok(alPaciente(EQUIPO_1).length === 1 && alPaciente(EQUIPO_2).length === 1, 'y a los DOS números del equipo les llega el aviso', JSON.stringify(envios.map((e) => e.to)));
  ok(/necesita ayuda/.test(alPaciente(EQUIPO_1)[0]?.body ?? '') && /hijo de 16/.test(alPaciente(EQUIPO_1)[0]?.body ?? '') || /menores de 16/.test(alPaciente(EQUIPO_1)[0]?.body ?? ''), 'con quién es y qué preguntó', alPaciente(EQUIPO_1)[0]?.body);

  ok(alPaciente(CASILDA).length === 1, '⚠ y también a Casilda (caso Tulcan 30/10)', JSON.stringify(envios.map((e) => e.to)));
  const avisos = await prisma.setting.findMany({ where: { key: { startsWith: 'equipo:aviso:' } } });
  ok(avisos.length === 3, 'se guarda de qué paciente es cada aviso', String(avisos.length));
  const idDelAviso = avisos[0]?.key.replace('equipo:aviso:', '') ?? '';

  // Un segundo mensaje que también necesita ayuda, al rato: no se vuelve a molestar al equipo.
  vuelta = 0;
  const otraPregunta = entrante({ wamid: 'wamid.eq2', fromPhone: paciente, body: 'y puede entrar conmigo?', sentAt: new Date(Date.now() + 1000) });
  await sembrarFilas([otraPregunta]);
  await atenderEntrantes([otraPregunta]);
  ok(alPaciente(EQUIPO_1).length === 1, 'con un aviso abierto no se le escribe al equipo otra vez', String(alPaciente(EQUIPO_1).length));

  // El equipo responde CITANDO el aviso.
  const antesGroq = groq.length;
  const respuesta = entrante({
    wamid: 'wamid.eq3',
    fromPhone: EQUIPO_1,
    body: 'Sí, atendemos desde los 14 años, acompañados de un adulto.',
    sentAt: new Date(Date.now() + 2000),
    raw: { context: { id: idDelAviso } } as never,
  });
  await sembrarFilas([respuesta]);
  await atenderEntrantes([respuesta]);
  const ultimo = alPaciente(paciente)[alPaciente(paciente).length - 1]?.body ?? '';
  ok(/desde los 14 a[ñn]os/.test(ultimo) && /respondieron en el centro/.test(ultimo), '⚠ GRAVE: la respuesta del equipo le llega al paciente', ultimo);
  ok(groq.length === antesGroq, 'el mensaje del equipo no se trata como un paciente (no llama a la IA)', String(groq.length - antesGroq));
  ok(/se lo envi[eé]/.test(alPaciente(EQUIPO_1).at(-1)?.body ?? ''), 'y al equipo se le confirma', alPaciente(EQUIPO_1).at(-1)?.body);
  const fila = await prisma.whatsappMessage.findFirst({ where: { fromPhone: paciente, kind: 'equipo' } });
  ok(Boolean(fila?.replyText?.includes('14 años')), 'y queda en la conversación del panel', String(fila?.kind));

  // Un precio del equipo no sale.
  await prisma.setting.upsert({
    where: { key: `equipo:abierto:${paciente}` },
    create: { key: `equipo:abierto:${paciente}`, value: avisos[0].value },
    update: { value: avisos[0].value },
  });
  const conPrecio = entrante({
    wamid: 'wamid.eq4',
    fromPhone: EQUIPO_2,
    body: 'la consulta vale 80.000 pesos',
    sentAt: new Date(Date.now() + 3000),
    raw: { context: { id: idDelAviso } } as never,
  });
  await sembrarFilas([conPrecio]);
  const antesAlPaciente = alPaciente(paciente).length;
  await atenderEntrantes([conPrecio]);
  ok(alPaciente(paciente).length === antesAlPaciente, 'un precio escrito por el equipo NO le llega al paciente', String(alPaciente(paciente).length - antesAlPaciente));
  ok(/No se lo envi/.test(alPaciente(EQUIPO_2).at(-1)?.body ?? ''), 'y al equipo se le explica por qué', alPaciente(EQUIPO_2).at(-1)?.body);
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
  delete (env as Record<string, unknown>).BOT_NUMEROS_DEL_EQUIPO;
  delete (env as Record<string, unknown>).BOT_NUMERO_DE_LA_DOCTORA;
}


console.log('\n═══ La DOCTORA cierra un día de su agenda por WhatsApp ═══');
{
  reiniciar();
  await limpiar();
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:' } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'doctora:' } } });
  const DOCTORA = '573009100013';
  const EQUIPO_2 = '573009100026';
  (env as Record<string, unknown>).BOT_NUMEROS_DEL_EQUIPO = `${DOCTORA},${EQUIPO_2}`;
  (env as Record<string, unknown>).BOT_NUMERO_DE_LA_DOCTORA = DOCTORA;

  // ── Quién atiende qué ──
  ok(quienAtiende('Botox') === 'medico', 'botox es de la doctora');
  ok(quienAtiende('Trasplante capilar') === 'medico', 'trasplante es de la doctora');
  ok(quienAtiende('Diagnóstico tricológico') === 'medico', 'la valoración es de la doctora (primera vez)');
  ok(quienAtiende('Sueroterapia vitamínica') === 'auxiliar', 'sueroterapia, de la auxiliar');
  ok(quienAtiende('Control y mesoterapia') === 'auxiliar', '«control y mesoterapia», de la auxiliar');
  ok(quienAtiende('Plasma rico en plaquetas (PRP)') === 'auxiliar', 'PRP, de la auxiliar');
  ok(quienAtiende('Limpieza profunda de cuero cabelludo') === 'auxiliar', 'limpieza de cuero cabelludo, de la auxiliar');
  ok(quienAtiende('Limpieza facial profunda') === 'enfermeria', 'limpieza facial, de enfermería');
  ok(quienAtiende('Algo nuevo que nadie clasificó') === 'medico', 'lo desconocido cae en la doctora (lado seguro)');
  // Los nombres tal como están en producción (lista del panel, 10/10/2026).
  for (const n of ['ADN de salmón simple', 'Bioestimuladores de colágeno radiesse hibrido', 'Pedicure medicalizado', 'Peeling quimico acne', 'Remoción de lunares', 'Dermapen', 'Diagnóstico tricológico', 'Trasplante de cejas']) {
    ok(quienAtiende(n) === 'medico', `«${n}» es de la doctora`);
  }
  for (const n of ['Suero refuerzo inmunologico', 'Suero terapia anti estre y concentracion', 'suero terapia detox y disinflamacion', 'Suero terapia Energia total', 'Plasma rico en plaquetas (PRP)', 'Mesoterapia capilar', 'Peeling quimico antiedad', 'Carboxiterapia capilar', 'Protocolo antiácida intensivo']) {
    ok(quienAtiende(n) === 'auxiliar', `«${n}» es de la auxiliar`);
  }

  // ── Leer las órdenes ──
  const SABADO_10 = new Date('2026-10-10T15:00:00Z');
  ok(fechaDeLaOrden('cierra el sábado 17, voy de viaje', SABADO_10).dia === '2026-10-17', '«el sábado 17» dicho un sábado 10 es el 17, no hoy', JSON.stringify(fechaDeLaOrden('cierra el sábado 17', SABADO_10)));
  ok(fechaDeLaOrden('cierra el 20 de octubre', SABADO_10).dia === '2026-10-20', '«el 20 de octubre»');
  ok(fechaDeLaOrden('cierra el martes', SABADO_10).dia === '2026-10-13', '«el martes» sin número');
  ok(leerOrden('Cierra el sábado 17, voy de viaje', SABADO_10)?.accion === 'cerrar', 'cerrar');
  ok(leerOrden('Hola doctora, cierra el 20 por favor', SABADO_10)?.accion === 'cerrar', 'con saludo delante sigue siendo cerrar');
  ok(leerOrden('no voy a estar el 20', SABADO_10) === null, '«no voy a estar el 20» NO es orden (puede ser para un paciente)');
  ok(leerOrden('Dígale que estoy ocupada, la llamo mañana', SABADO_10) === null, '⚠ «dígale que…» es para el paciente, no una orden');
  ok(leerOrden('No, el lunes no. Sí puedo atenderla el martes, dígale', SABADO_10, true) === null, '⚠ una respuesta al paciente no reabre ni cierra nada');
  ok(leerOrden('abre el 17 que ya no viajo', SABADO_10)?.accion === 'abrir', '«abre… ya no viajo» es abrir, aunque diga «viaj»');
  // ── Rangos (17/10: «La agenda de 17 al 26 de octubre se cierra para médico») ──
  const r19 = leerOrden('cierra el 19 al 21', SABADO_10);
  ok(r19?.accion === 'cerrar' && r19.dias?.join(',') === '2026-10-19,2026-10-20,2026-10-21' && !r19.variasFechas, '«el 19 al 21» es un rango de tres días', JSON.stringify(r19));
  const real = leerOrden('Hola agenda\nLa agenda de 17 al 26 de octubre se cierra para médico', SABADO_10);
  ok(real?.accion === 'cerrar' && real.dias?.length === 10 && real.dias[0] === '2026-10-17' && real.dias[9] === '2026-10-26', '⚠ el mensaje real de Casilda es cerrar del 17 al 26', JSON.stringify(real));
  ok(leerOrden('Cierra del 17 al 26 de octubre, voy de viaje', SABADO_10)?.dias?.length === 10, '«Cierra del 17 al 26 de octubre»');
  ok(leerOrden('cierra desde el 17 hasta el 19', SABADO_10)?.dias?.length === 3, '«desde el 17 hasta el 19»');
  ok(leerOrden('cierra entre el 30 de octubre y el 2 de noviembre', SABADO_10)?.dias?.join(',') === '2026-10-30,2026-10-31,2026-11-01,2026-11-02', '«entre el 30 de octubre y el 2 de noviembre» cruza el mes', JSON.stringify(leerOrden('cierra entre el 30 de octubre y el 2 de noviembre', SABADO_10)?.dias));
  ok(leerOrden('cierra del 28 al 3', SABADO_10)?.dias?.length === 7, '«del 28 al 3» sin mes cruza al siguiente', JSON.stringify(leerOrden('cierra del 28 al 3', SABADO_10)?.dias));
  ok(leerOrden('cierra del sábado 17 al lunes 26', SABADO_10)?.dias?.length === 10, 'con los días de la semana delante');
  // 2/11: «4 a 10 de noviembre» y el día de la semana DESPUÉS del número.
  const cuatroDiez = leerOrden('Cierra agenda 4 a 10 de noviembre', SABADO_10);
  ok(cuatroDiez?.accion === 'cerrar' && cuatroDiez.dias?.[0] === '2026-11-04' && cuatroDiez.dias?.length === 7, '⚠ «Cierra agenda 4 a 10 de noviembre» es del 4 al 10, no el 10 solo', JSON.stringify(cuatroDiez?.dias));
  const corrige = leerOrden('Si estás tomando los de doctora desde el 4 miércoles hasta el 10 martes de noviembre', SABADO_10, true, 'cerrar');
  ok(corrige?.accion === 'cerrar' && corrige.dias?.length === 7 && corrige.dias[0] === '2026-11-04', '⚠ «Si… desde el 4 miércoles hasta el 10 martes de noviembre» corrige las fechas y se vuelve a preguntar', JSON.stringify(corrige));
  ok(leerOrden('cierra el 10 de 2 a 5 pm', SABADO_10)?.dias === undefined, '«de 2 a 5 pm» son horas, no un rango de días', JSON.stringify(leerOrden('cierra el 10 de 2 a 5 pm', SABADO_10)));
  ok(leerOrden('cierra del 1 de noviembre al 15 de diciembre', SABADO_10)?.rangoLargo === true, 'más de un mes de una vez se pide partir');
  ok(leerOrden('abre del 17 al 19', SABADO_10)?.accion === 'abrir' && leerOrden('abre del 17 al 19', SABADO_10)?.dias?.length === 3, 'abrir un rango');
  ok(rangoDeLaOrden('el 17 y el 19', SABADO_10) === null, '«el 17 y el 19» son dos días sueltos, no un rango');
  ok(leerOrden('necesito cerrar la agenda el 20', SABADO_10)?.accion === 'cerrar', '«necesito cerrar la agenda el 20»: el verbo en medio, hablando de la agenda');
  ok(leerOrden('el martes cierra temprano el centro, dígale', SABADO_10) === null, '⚠ «el martes cierra temprano» para un paciente NO es orden');
  ok(leerOrden('el martes cierran temprano', SABADO_10) === null, '⚠ el verbo en medio SIN hablar de la agenda no es orden');
  ok(leerOrden('la agenda del 20 no la cierre', SABADO_10) === null, '«no la cierre» no es cerrar');
  ok(leerOrden('Pero está cerrado?', SABADO_10)?.accion === 'ver', '«Pero está cerrado?» es ver lo cerrado');
  ok(leerOrden('Tengo capacitación recuerda que es solo la agenda de médico', SABADO_10, true)?.accion === 'aclarar', '⚠ una aclaración con la pregunta esperando se contesta');
  ok(leerOrden('Tengo capacitación recuerda que es solo la agenda de médico', SABADO_10, false) === null, 'y sin pregunta esperando no es nada');
  ok(leerOrden('cierra el lunes, vuelvo el 19', SABADO_10)?.variasFechas === true, '«el lunes, vuelvo el 19» se pregunta');
  ok(leerOrden('cierra el viernes, el lunes sí vengo', SABADO_10)?.variasFechas === true, 'dos días de la semana se pregunta');
  ok(leerOrden('Sí', SABADO_10) === null, 'un «sí» sin pregunta esperando no es orden');
  ok(leerOrden('Sí', SABADO_10, true)?.accion === 'si', '«Sí» con pregunta esperando');
  ok(leerOrden('Sí, ciérrelo', SABADO_10, true)?.accion === 'si', '«Sí, ciérrelo»');
  ok(leerOrden('Sí señora', SABADO_10, true)?.accion === 'si', '«Sí señora»');
  ok(leerOrden('No, no lo cierres', SABADO_10, true)?.accion === 'no', '«No, no lo cierres» es no');
  ok(leerOrden('mejor no lo cierre', SABADO_10, true)?.accion === 'no', '«mejor no lo cierre» es no');
  ok(leerOrden('qué días tengo cerrados?', SABADO_10)?.accion === 'ver', 'ver los días cerrados');
  ok(leerOrden('hola doctora aquí', SABADO_10) === null, 'un saludo no es una orden');

  // ── Dos citas el mismo día: una suya y una de la auxiliar ──
  const valoracion = await prisma.service.findFirst({ where: { name: 'Valoración capilar' } });
  const meso = await prisma.service.findFirst({ where: { name: 'Mesoterapia capilar' } });
  const P_SUYA = tel();
  const P_AUX = tel();
  const crear = (serviceId: string, phone: string, nombre: string, hora: string, token: string) => {
    const startsAt = parseZonedDateTime(DIA_LIBRE, hora, 'America/Bogota');
    return prisma.appointment.create({
      data: {
        serviceId,
        contactName: nombre,
        contactPhone: phone,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 60 * MIN),
        manageToken: token,
        status: 'CONFIRMADA',
        source: 'WHATSAPP',
      },
    });
  };
  const suya = await crear(valoracion!.id, P_SUYA, 'ana lucía pérez', '09:00', 'tok-doctora-1');
  const suya2 = await crear(valoracion!.id, P_SUYA, 'ana lucía pérez', '15:00', 'tok-doctora-1b');
  const deAux = await crear(meso!.id, P_AUX, 'Luis Gómez', '10:00', 'tok-doctora-2');
  // Otro paciente suyo que NO ha escrito en 24 h: sin plantilla no se le puede escribir.
  const P_SIN_VENTANA = tel();
  const sinVentana = await crear(valoracion!.id, P_SIN_VENTANA, 'Marta Ruiz', '16:00', 'tok-doctora-3');
  // Ana sí escribió hace una hora: la ventana está abierta para ella.
  await prisma.whatsappMessage.create({ data: { wamid: 'wamid.ana.antes', fromPhone: P_SUYA, toPhoneId: '1344313322100989', kind: 'text', body: 'gracias', sentAt: new Date(Date.now() - HORA), handledAt: new Date(), raw: {} } });
  delete (env as Record<string, unknown>).WHATSAPP_TEMPLATE_CITA_POR_MOVER;
  // 2/11: sin la variable se usa igual `cita_por_reprogramar`; aquí Meta todavía no la aprueba.
  plantillasSinAprobar.add('cita_por_reprogramar');

  // ── Un saludo suyo sin casos abiertos: le explica cómo cerrar ──
  const antesGroq = groq.length;
  const saludo = entrante({ wamid: 'wamid.doc0', fromPhone: DOCTORA, body: 'hola', sentAt: new Date() });
  await sembrarFilas([saludo]);
  await atenderEntrantes([saludo]);
  ok(/cierra el s[aá]bado 17/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), 'a un saludo suyo le explica cómo cerrar un día', alPaciente(DOCTORA).at(-1)?.body);

  // ── La orden ──
  const orden = entrante({ wamid: 'wamid.doc1', fromPhone: DOCTORA, body: `Cierra el ${DIA_LIBRE}, voy de viaje`, sentAt: new Date() });
  await sembrarFilas([orden]);
  await atenderEntrantes([orden]);
  const pregunta = alPaciente(DOCTORA).at(-1)?.body ?? '';
  ok(/Valoraci[oó]n capilar/.test(pregunta) && /ana l/i.test(pregunta), 'le enseña SU cita de ese día', pregunta);
  ok(/Mesoterapia/.test(pregunta) && /auxiliar/.test(pregunta), 'y la de la auxiliar, que queda igual', pregunta);
  ok(/Responda S[IÍ] o NO/i.test(pregunta), 'y pregunta antes de cerrar', pregunta);
  ok(alPaciente(P_SUYA).length === 0, 'todavía no le escribe a ningún paciente');
  ok(groq.length === antesGroq, 'la orden no pasa por la IA', String(groq.length - antesGroq));

  // ── El sí ──
  const si = entrante({ wamid: 'wamid.doc2', fromPhone: DOCTORA, body: 'sí', sentAt: new Date() });
  await sembrarFilas([si]);
  await atenderEntrantes([si]);
  const aviso = alPaciente(P_SUYA).at(-1)?.body ?? '';
  ok(/ajuste imprevisto en la agenda de la doctora/.test(aviso) && /Ana/.test(aviso), '⚠ al paciente de la cita suya le llega el aviso, con su nombre', aviso);
  ok(alPaciente(P_SUYA).length === 1 && /Valoraci[oó]n capilar del [a-zé]+ \d+ de [a-z]+/.test(aviso), 'con dos citas suyas ese día recibe UN solo aviso', String(alPaciente(P_SUYA).length));
  ok(alPaciente(P_SIN_VENTANA).length === 0, '⚠ sin plantilla y sin ventana NO se le manda un texto que Meta rechazaría');
  ok(/NO le pude escribir/.test(alPaciente(DOCTORA).at(-1)?.body ?? '') && /Marta/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), 'y a la doctora se le dice a quién llamar', alPaciente(DOCTORA).at(-1)?.body);
  ok(JSON.parse((await prisma.setting.findUnique({ where: { key: `agenda:por-mover:${sinVentana.id}` } }))?.value ?? '{}').avisado === false, 'queda marcada como NO avisada (sin recordatorio, pero se reintenta)');
  ok(/NO se le pudo avisar/.test((await prisma.appointment.findUnique({ where: { id: sinVentana.id } }))?.message ?? ''), 'y su nota dice que hay que llamarlo');

  // Reintento con la plantilla ya aprobada, con dos «sí» a la vez.
  plantillasSinAprobar.delete('cita_por_reprogramar');
  const otraVezOrden = entrante({ wamid: 'wamid.doc2b', fromPhone: DOCTORA, body: `cierra el ${DIA_LIBRE}`, sentAt: new Date() });
  await sembrarFilas([otraVezOrden]);
  await atenderEntrantes([otraVezOrden]);
  ok(/ya est[aá] cerrada/.test(alPaciente(DOCTORA).at(-1)?.body ?? '') && /Marta/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), 'volver a cerrar ofrece reintentar a los que no les llegó', alPaciente(DOCTORA).at(-1)?.body);
  const si1 = entrante({ wamid: 'wamid.doc2c', fromPhone: DOCTORA, body: 'sí', sentAt: new Date() });
  const si2 = entrante({ wamid: 'wamid.doc2d', fromPhone: DOCTORA, body: 'Sí', sentAt: new Date() });
  await sembrarFilas([si1, si2]);
  await Promise.all([atenderEntrantes([si1]), atenderEntrantes([si2])]);
  ok(alPaciente(P_SIN_VENTANA).length === 1, '⚠ con la plantilla le llega, y dos «sí» a la vez no le escriben dos veces', String(alPaciente(P_SIN_VENTANA).length));
  ok(alPaciente(P_SUYA).length === 1, 'y a Ana, que ya tenía el aviso, no se le repite', String(alPaciente(P_SUYA).length));
  ok(JSON.parse((await prisma.setting.findUnique({ where: { key: `agenda:por-mover:${sinVentana.id}` } }))?.value ?? '{}').avisado === true, 'ahora sí queda avisada');
  ok(/qu[eé] d[ií]a y hora/.test(aviso), 'y se le pide que escoja el día', aviso);
  ok(alPaciente(P_AUX).length === 0, 'al de la auxiliar NO se le escribe');
  ok(/Listo, cerr[eé]/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), 'a la doctora se le confirma', alPaciente(DOCTORA).at(-1)?.body);
  const marca = await prisma.setting.findUnique({ where: { key: `agenda:por-mover:${suya.id}` } });
  ok(Boolean(marca), 'la cita queda marcada por mover');
  ok(!(await prisma.setting.findUnique({ where: { key: `agenda:por-mover:${deAux.id}` } })), 'la de la auxiliar no');
  const filaAviso = await prisma.whatsappMessage.findFirst({ where: { fromPhone: P_SUYA, appointmentId: suya.id } });
  ok(Boolean(filaAviso?.replyText?.includes('ajuste imprevisto')), 'el aviso queda en la conversación, con la cita', String(filaAviso?.kind));
  const nota = (await prisma.appointment.findUnique({ where: { id: suya.id } }))?.message ?? '';
  ok(/La doctora cerr[oó]/.test(nota), 'y en la nota de la cita, para recepción', nota);

  // ── La agenda ──
  const deElla = await getAvailability({ fromDate: DIA_LIBRE, days: 1, durationMin: 60, servicio: 'Valoración capilar' });
  ok(deElla[0]?.open === false && deElla[0]?.availableCount === 0, 'ese día no hay horas para lo de la doctora', JSON.stringify(deElla[0]?.availableCount));
  const deLaAux = await getAvailability({ fromDate: DIA_LIBRE, days: 1, durationMin: 60, servicio: 'Mesoterapia capilar' });
  ok((deLaAux[0]?.availableCount ?? 0) > 0, 'pero sí para la auxiliar', String(deLaAux[0]?.availableCount));
  let rechazo = '';
  try {
    await assertSlotIsFree(parseZonedDateTime(DIA_LIBRE, '15:00', 'America/Bogota'), parseZonedDateTime(DIA_LIBRE, '16:00', 'America/Bogota'), { desdeElPanel: true, servicio: 'Botox' });
  } catch (e) {
    rechazo = String((e as Error).message);
  }
  ok(/la doctora no atiende/.test(rechazo), 'ni desde el panel se le agenda algo suyo ese día', rechazo);

  // ── El control de trasplante: días 4 y 7 la auxiliar, después la doctora ──
  const trasplante = await prisma.service.findFirst({ where: { name: 'Trasplante capilar' } });
  const control = await prisma.service.create({
    data: { slug: 'control-de-trasplante-prueba', name: 'Control de trasplante', shortDesc: 'Revisión después del trasplante', description: 'Revisión de seguimiento después del trasplante capilar.', durationMin: 20, category: 'Trasplante' },
  });
  const P_RECIEN = tel();
  const P_VIEJO = tel();
  const P_SIN = tel();
  const operado = (phone: string, diasAntes: number, token: string) => {
    const startsAt = parseZonedDateTime(masDias(DIA_LIBRE, -diasAntes), '07:00', 'America/Bogota');
    return prisma.appointment.create({ data: { serviceId: trasplante!.id, contactName: 'Operado', contactPhone: phone, startsAt, endsAt: new Date(startsAt.getTime() + 8 * HORA), manageToken: token, status: 'COMPLETADA', source: 'PRESENCIAL' } });
  };
  const op1 = await operado(P_RECIEN, 4, 'tok-op-1');
  const op2 = await operado(P_VIEJO, 15, 'tok-op-2');
  const alas3 = parseZonedDateTime(DIA_LIBRE, '15:00', 'America/Bogota');
  ok((await laHaceLaDoctora({ servicio: 'Control de trasplante', startsAt: alas3, telefono: P_RECIEN })) === false, 'el control del día 4 lo hace la auxiliar');
  ok((await laHaceLaDoctora({ servicio: 'Control de trasplante', startsAt: alas3, telefono: P_VIEJO })) === true, 'el del día 15 lo hace la doctora');
  ok((await laHaceLaDoctora({ servicio: 'Control de trasplante', startsAt: alas3, telefono: P_SIN })) === true, 'sin trasplante encontrado, la doctora (lado seguro)');
  let delDia4 = '';
  try {
    await assertSlotIsFree(alas3, new Date(alas3.getTime() + 20 * MIN), { desdeElPanel: true, servicio: 'Control de trasplante', paciente: { telefono: P_RECIEN } });
  } catch (e) {
    delDia4 = String((e as Error).message);
  }
  ok(!/la doctora no atiende/.test(delDia4), 'el control del día 4 SÍ se agenda el día cerrado', delDia4);
  let delDia15 = '';
  try {
    await assertSlotIsFree(alas3, new Date(alas3.getTime() + 20 * MIN), { desdeElPanel: true, servicio: 'Control de trasplante', paciente: { telefono: P_VIEJO } });
  } catch (e) {
    delDia15 = String((e as Error).message);
  }
  ok(/la doctora no atiende/.test(delDia15), 'el del día 15 no', delDia15);
  await prisma.appointment.deleteMany({ where: { id: { in: [op1.id, op2.id] } } });
  await prisma.service.delete({ where: { id: control.id } });

  // ── El paciente contesta: el bot sabe de qué cita se habla ──
  guion = () => texto('Claro, ¿qué día le queda mejor? Tengo horas el lunes y el martes.');
  const contesta = entrante({ wamid: 'wamid.doc3', fromPhone: P_SUYA, body: 'ay no, y por qué?', sentAt: new Date() });
  await sembrarFilas([contesta]);
  const antes = groq.length;
  await atenderEntrantes([contesta]);
  const sistema = String(groq[antes]?.cuerpo.messages?.[0]?.content ?? '');
  ok(/se le escribi[oó] que su cita/.test(sistema) && /reagendar_cita/.test(sistema), 'el bot recibe la cita por mover en el prompt', sistema.slice(0, 120));
  ok(!/SIN CONFIRMAR/.test(sistema), 'y no la trata como una cita por confirmar');

  // ── Se molesta y pide una persona: el WhatsApp del asistente clínico (24/10, la doctora) ──
  guion = () => texto('Entiendo su molestia. Ya le pasé su mensaje a la doctora y ella le escribirá.');
  const enviosAntes = envios.length;
  const molesto = entrante({ wamid: 'wamid.doc4', fromPhone: P_SUYA, body: 'quiero hablar con una persona', profileName: 'Ana', sentAt: new Date() });
  await sembrarFilas([molesto]);
  await atenderEntrantes([molesto]);
  const nuevos = envios.slice(enviosAntes);
  ok(nuevos.some((e) => e.to === P_SUYA && /asistente clínico/.test(e.body)), '⚠ se le da el WhatsApp del asistente clínico', JSON.stringify(nuevos.map((e) => e.to)));
  ok(!nuevos.some((e) => e.to === DOCTORA || e.to === EQUIPO_2), 'y no se le reenvía a nadie', JSON.stringify(nuevos.map((e) => e.to)));
  // Un aviso a la doctora por otro motivo (lo que sigue avisándose): ella contesta citándolo.
  await avisarAlEquipo({ clave: P_SUYA, telefono: P_SUYA, nombre: 'Ana', pregunta: 'quiero hablar con una persona', motivo: 'Prueba', numeros: [DOCTORA] });

  // Ella contesta citando el aviso: eso es para el paciente, no una orden.
  const idAviso = (await prisma.setting.findFirst({ where: { key: { startsWith: 'equipo:aviso:' } } }))?.key.replace('equipo:aviso:', '') ?? '';
  const responde = entrante({ wamid: 'wamid.doc5', fromPhone: DOCTORA, body: 'Hola Ana, perdona el cambio, te llamo ahora.', sentAt: new Date(), raw: { context: { id: idAviso } } as never });
  await sembrarFilas([responde]);
  await atenderEntrantes([responde]);
  ok(/perdona el cambio/.test(alPaciente(P_SUYA).at(-1)?.body ?? ''), 'su respuesta citando el aviso le llega al paciente', alPaciente(P_SUYA).at(-1)?.body);

  // ── El paciente escoge otro día: la marca se va ──
  const otroDia = laborableDesde(masDias(DIA_LIBRE, 1));
  await reschedule(suya.id, parseZonedDateTime(otroDia, '09:00', 'America/Bogota'), { avisarAlPaciente: false });
  ok(!(await prisma.setting.findUnique({ where: { key: `agenda:por-mover:${suya.id}` } })), 'al moverla, deja de estar por mover');
  let alDiaCerrado = '';
  try {
    await reschedule(suya.id, parseZonedDateTime(DIA_LIBRE, '15:00', 'America/Bogota'), { avisarAlPaciente: false });
  } catch (e) {
    alDiaCerrado = String((e as Error).message);
  }
  ok(/la doctora no atiende/.test(alDiaCerrado), 'y no se puede volver a poner en el día cerrado', alDiaCerrado);

  // ── Ver y abrir ──
  const ver = entrante({ wamid: 'wamid.doc6', fromPhone: DOCTORA, body: 'qué días tengo cerrados', sentAt: new Date() });
  await sembrarFilas([ver]);
  await atenderEntrantes([ver]);
  ok(/Tiene cerrados/.test(alPaciente(DOCTORA).at(-1)?.body ?? '') && /viaje/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), 'le dice qué días tiene cerrados', alPaciente(DOCTORA).at(-1)?.body);
  const abre = entrante({ wamid: 'wamid.doc7', fromPhone: DOCTORA, body: `abre el ${DIA_LIBRE}`, sentAt: new Date() });
  await sembrarFilas([abre]);
  await atenderEntrantes([abre]);
  ok(/¿Abro de nuevo/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), 'abrir también pregunta antes', alPaciente(DOCTORA).at(-1)?.body);
  const siAbre = entrante({ wamid: 'wamid.doc7b', fromPhone: DOCTORA, body: 'sí', sentAt: new Date() });
  await sembrarFilas([siAbre]);
  await atenderEntrantes([siAbre]);
  ok(/abr[ií] de nuevo/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), 'y con el sí lo vuelve a abrir', alPaciente(DOCTORA).at(-1)?.body);
  const reabierto = await getAvailability({ fromDate: DIA_LIBRE, days: 1, durationMin: 60, servicio: 'Valoración capilar' });
  ok((reabierto[0]?.availableCount ?? 0) > 0, 'y ese día vuelve a tener horas para ella', String(reabierto[0]?.availableCount));

  // ── Un «no» a la pregunta no cierra nada ──
  const otra = entrante({ wamid: 'wamid.doc8', fromPhone: DOCTORA, body: `cierra el ${otroDia}`, sentAt: new Date() });
  await sembrarFilas([otra]);
  await atenderEntrantes([otra]);
  const no = entrante({ wamid: 'wamid.doc9', fromPhone: DOCTORA, body: 'no', sentAt: new Date() });
  await sembrarFilas([no]);
  const enviosAntesDelNo = envios.length;
  await atenderEntrantes([no]);
  ok(/no cerr[eé] nada/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), 'con un «no» no cierra nada', alPaciente(DOCTORA).at(-1)?.body);
  ok(envios.slice(enviosAntesDelNo).every((e) => e.to === DOCTORA), 'ni le escribe a ningún paciente');
  ok(!(await prisma.setting.findUnique({ where: { key: `agenda:cerrado-doctora:${otroDia}` } })), 'el día sigue abierto');

  // ── Otro número no puede cerrar nada ──
  const intruso = tel();
  guion = () => texto('Con gusto le ayudo. ¿Qué necesita?');
  const falsa = entrante({ wamid: 'wamid.doc10', fromPhone: intruso, body: `cierra el ${otroDia}, voy de viaje`, sentAt: new Date() });
  await sembrarFilas([falsa]);
  await atenderEntrantes([falsa]);
  ok(!(await prisma.setting.findFirst({ where: { key: { startsWith: 'doctora:' } } })), '⚠ desde otro número no se arma ninguna orden');

  // Un BSUID que «dice» ser la doctora no cierra nada.
  const BSUID_FALSO = `CO.${DOCTORA}`;
  const falso = entrante({ wamid: 'wamid.doc11', fromPhone: BSUID_FALSO, fromUserId: BSUID_FALSO, body: `cierra el ${otroDia}`, sentAt: new Date() });
  await sembrarFilas([falso]);
  await atenderEntrantes([falso]);
  ok(!(await prisma.setting.findFirst({ where: { key: { startsWith: 'doctora:' } } })), '⚠ un BSUID con sus dígitos no pasa por la doctora');

  // Caso real del 10/10: la doctora escribe y Meta manda SOLO su BSUID. Ese
  // BSUID ya había llegado antes junto con su número: se la reconoce.
  const BSUID_SUYO = 'CO.1145287538227545';
  const conNumero = entrante({ wamid: 'wamid.doc12a', fromPhone: DOCTORA, fromUserId: BSUID_SUYO, body: 'hola', sentAt: new Date(Date.now() - 3600_000) });
  await sembrarFilas([conNumero]);
  await prisma.whatsappMessage.updateMany({ where: { wamid: 'wamid.doc12a' }, data: { handledAt: new Date() } });
  const avisosAntes = await prisma.setting.count({ where: { key: { startsWith: 'equipo:aviso:' } } });
  const sinNumero = entrante({ wamid: 'wamid.doc12b', fromPhone: BSUID_SUYO, fromUserId: BSUID_SUYO, body: `cierra el ${otroDia}`, sentAt: new Date() });
  await sembrarFilas([sinNumero]);
  await atenderEntrantes([sinNumero]);
  const ordenBsuid = await prisma.setting.findFirst({ where: { key: `doctora:orden:${DOCTORA}` } });
  ok(Boolean(ordenBsuid), 'la doctora que escribe solo con BSUID (ya visto con su número) arma la orden', ordenBsuid?.value);
  ok(
    (await prisma.setting.count({ where: { key: { startsWith: 'equipo:aviso:' } } })) === avisosAntes,
    '…y no se escala a sí misma como si fuera una paciente',
  );
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'doctora:' } } });

  // Un paciente con BSUID cuyo número detrás NO es del equipo sigue siendo paciente.
  const PACIENTE_BSUID = 'CO.999000111222';
  const pacTel = tel();
  await sembrarFilas([entrante({ wamid: 'wamid.doc13a', fromPhone: pacTel, fromUserId: PACIENTE_BSUID, body: 'hola', sentAt: new Date(Date.now() - 3600_000) })]);
  await prisma.whatsappMessage.updateMany({ where: { wamid: 'wamid.doc13a' }, data: { handledAt: new Date() } });
  const pac = entrante({ wamid: 'wamid.doc13b', fromPhone: PACIENTE_BSUID, fromUserId: PACIENTE_BSUID, body: `cierra el ${otroDia}`, sentAt: new Date() });
  await sembrarFilas([pac]);
  await atenderEntrantes([pac]);
  ok(!(await prisma.setting.findFirst({ where: { key: { startsWith: 'doctora:' } } })), '⚠ un paciente con BSUID no se convierte en la doctora');

  // ── Varios días de una vez (17/10: «La agenda de 17 al 26 de octubre se cierra para médico») ──
  {
    await prisma.setting.deleteMany({ where: { key: { startsWith: 'doctora:' } } });
    (env as Record<string, unknown>).WHATSAPP_TEMPLATE_CITA_POR_MOVER = 'cita_por_reprogramar';
    const MESES_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const d1 = masDias(DIA_LIBRE, 7);
    const d3 = masDias(d1, 2);
    const enTexto = (d: string) => `${Number(d.slice(8))} de ${MESES_ES[Number(d.slice(5, 7)) - 1]}`;
    const P_R1 = tel();
    const P_R2 = tel();
    const crearEn = (dia: string, serviceId: string, phone: string, nombre: string, hora: string) => {
      const startsAt = parseZonedDateTime(dia, hora, 'America/Bogota');
      return prisma.appointment.create({
        data: { serviceId, contactName: nombre, contactPhone: phone, startsAt, endsAt: new Date(startsAt.getTime() + 60 * MIN), manageToken: `tok-rango-${phone}-${hora}`, status: 'CONFIRMADA', source: 'WHATSAPP' },
      });
    };
    const enMedio = await crearEn(masDias(d1, 1), valoracion!.id, P_R1, 'Pedro Rango', '09:00');
    const auxRango = await crearEn(d3, meso!.id, P_R2, 'Laura Aux', '10:00');

    // Alguien del equipo que NO es la doctora: desde el 26/10 también cierra (con su propia pregunta).
    const delOtro = entrante({ wamid: 'wamid.rango.otro', fromPhone: EQUIPO_2, body: `Cierra el ${enTexto(d1)}, voy de viaje`, sentAt: new Date() });
    await sembrarFilas([delOtro]);
    await atenderEntrantes([delOtro]);
    const alOtro = alPaciente(EQUIPO_2).at(-1)?.body ?? '';
    ok(/S[IÍ] o NO/.test(alOtro) && /la doctora/i.test(alOtro) && !/\b(Su agenda|citas suyas|servicios suyos)\b/.test(alOtro), 'desde otro número del equipo se pregunta el cierre, hablando de «la doctora»', alOtro);
    ok(Boolean(await prisma.setting.findUnique({ where: { key: `doctora:orden:${EQUIPO_2}` } })), 'y la pregunta queda a SU nombre');
    const noDelOtro = entrante({ wamid: 'wamid.rango.otro.no', fromPhone: EQUIPO_2, body: 'No', sentAt: new Date() });
    await sembrarFilas([noDelOtro]);
    await atenderEntrantes([noDelOtro]);
    ok(/no cerr[eé] nada/i.test(alPaciente(EQUIPO_2).at(-1)?.body ?? ''), 'con su «no» no se cierra nada', alPaciente(EQUIPO_2).at(-1)?.body);
    ok(!(await prisma.setting.findFirst({ where: { key: { startsWith: 'doctora:' } } })), 'y no queda ninguna orden');

    const ordenRango = entrante({ wamid: 'wamid.rango.1', fromPhone: DOCTORA, body: `Hola agenda\nLa agenda entre el ${enTexto(d1)} y el ${enTexto(d3)} se cierra para médico`, sentAt: new Date() });
    await sembrarFilas([ordenRango]);
    await atenderEntrantes([ordenRango]);
    const preguntaRango = alPaciente(DOCTORA).at(-1)?.body ?? '';
    ok(/\(3 d[ií]as\)/.test(preguntaRango) && /Pedro/.test(preguntaRango) && /Laura/.test(preguntaRango) && /S[IÍ] o NO/.test(preguntaRango), '⚠ el rango se pregunta de una vez, con sus citas y las de la auxiliar', preguntaRango);
    ok(alPaciente(P_R1).length === 0, 'todavía no avisa a nadie');

    const aclara = entrante({ wamid: 'wamid.rango.2', fromPhone: DOCTORA, body: 'Tengo capacitación recuerda que es solo la agenda de médico', sentAt: new Date() });
    await sembrarFilas([aclara]);
    await atenderEntrantes([aclara]);
    const respAclara = alPaciente(DOCTORA).at(-1)?.body ?? '';
    ok(/Solo se cierra SU agenda/.test(respAclara) && /auxiliar/.test(respAclara) && /S[IÍ] o NO/.test(respAclara), '⚠ la aclaración se contesta y se vuelve a preguntar', respAclara);
    ok(/congreso o curso/.test((await prisma.setting.findUnique({ where: { key: `doctora:orden:${DOCTORA}` } }))?.value ?? ''), 'y se guarda el motivo');

    const siRango = entrante({ wamid: 'wamid.rango.3', fromPhone: DOCTORA, body: 'Sí', sentAt: new Date() });
    await sembrarFilas([siRango]);
    await atenderEntrantes([siRango]);
    const listo = alPaciente(DOCTORA).at(-1)?.body ?? '';
    ok(/Listo, cerr[eé] su agenda del .* \(3 d[ií]as\)/.test(listo), 'le confirma el rango cerrado', listo);
    ok(/Listo, cerr[eé]/.test((await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.rango.3' } }))?.replyText ?? ''), '⚠ lo que el bot le contestó queda en su chat del panel (17/10: no se veía)');
    const gracias = entrante({ wamid: 'wamid.rango.3b', fromPhone: DOCTORA, body: 'Gracias sigue agendado normalmente enfermería', sentAt: new Date() });
    await sembrarFilas([gracias]);
    await atenderEntrantes([gracias]);
    ok(alPaciente(DOCTORA).at(-1)?.body === 'Con gusto.', 'a un «gracias» de la doctora: «Con gusto.»', alPaciente(DOCTORA).at(-1)?.body);
    for (const d of [d1, masDias(d1, 1), d3]) {
      ok(Boolean(await prisma.setting.findUnique({ where: { key: `agenda:cerrado-doctora:${d}` } })), `⚠ el ${d} queda cerrado`);
    }
    ok(alPaciente(P_R1).length === 1, '⚠ al paciente de la doctora le llega UN aviso', String(alPaciente(P_R1).length));
    ok(alPaciente(P_R2).length === 0, 'al de la auxiliar no');
    ok(Boolean(await prisma.setting.findUnique({ where: { key: `agenda:por-mover:${enMedio.id}` } })), 'su cita queda por mover');

    const verlo = entrante({ wamid: 'wamid.rango.4', fromPhone: DOCTORA, body: 'Pero está cerrado?', sentAt: new Date() });
    await sembrarFilas([verlo]);
    await atenderEntrantes([verlo]);
    ok(/Tiene cerrados/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), '«Pero está cerrado?» le muestra lo cerrado', alPaciente(DOCTORA).at(-1)?.body);

    const abreRango = entrante({ wamid: 'wamid.rango.5', fromPhone: DOCTORA, body: `abre entre el ${enTexto(d1)} y el ${enTexto(d3)}`, sentAt: new Date() });
    await sembrarFilas([abreRango]);
    await atenderEntrantes([abreRango]);
    ok(/Abro de nuevo su agenda/.test(alPaciente(DOCTORA).at(-1)?.body ?? ''), 'abrir el rango pregunta', alPaciente(DOCTORA).at(-1)?.body);
    const siAbre = entrante({ wamid: 'wamid.rango.6', fromPhone: DOCTORA, body: 'si', sentAt: new Date() });
    await sembrarFilas([siAbre]);
    await atenderEntrantes([siAbre]);
    ok(!(await prisma.setting.findFirst({ where: { key: { in: [d1, masDias(d1, 1), d3].map((d) => `agenda:cerrado-doctora:${d}`) } } })), 'y con el sí quedan abiertos los tres');
    await prisma.appointment.deleteMany({ where: { id: { in: [enMedio.id, auxRango.id] } } });
  }

  delete (env as Record<string, unknown>).WHATSAPP_TEMPLATE_CITA_POR_MOVER;
  await prisma.appointment.deleteMany({ where: { id: { in: [suya.id, suya2.id, deAux.id, sinVentana.id] } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:' } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'doctora:' } } });
  delete (env as Record<string, unknown>).BOT_NUMEROS_DEL_EQUIPO;
  delete (env as Record<string, unknown>).BOT_NUMERO_DE_LA_DOCTORA;
}


console.log('\n═══ Los DOMINGOS solo trasplantes ═══');
{
  // Un domingo con horario activo, como si el centro abriera para operar.
  let domingo = masDias(HOY, 7);
  while (dow(domingo) !== 0) domingo = masDias(domingo, 1);
  const filaDomingo = await prisma.businessHour.create({ data: { dayOfWeek: 0, openTime: '07:00', closeTime: '18:00', active: true } });
  olvidarConocimiento();
  const valoracionDom = await getAvailability({ fromDate: domingo, days: 1, durationMin: 60, servicio: 'Valoración capilar' });
  ok(valoracionDom[0]?.open === false && valoracionDom[0]?.availableCount === 0, 'el domingo no hay horas de valoración', JSON.stringify(valoracionDom[0]?.availableCount));
  const mesoDom = await getAvailability({ fromDate: domingo, days: 1, durationMin: 60, servicio: 'Mesoterapia capilar' });
  ok(mesoDom[0]?.open === false, 'ni de mesoterapia');
  const controlDom = await getAvailability({ fromDate: domingo, days: 1, durationMin: 20, servicio: 'Control de trasplante' });
  ok(controlDom[0]?.open === false, 'ni de control de trasplante');
  const trasDom = await getAvailability({ fromDate: domingo, days: 1, durationMin: 60, servicio: 'Trasplante capilar' });
  ok((trasDom[0]?.availableCount ?? 0) > 0, 'pero SÍ de trasplante', String(trasDom[0]?.availableCount));
  const sinServicio = await getAvailability({ fromDate: domingo, days: 1, durationMin: 60 });
  ok((sinServicio[0]?.availableCount ?? 0) > 0, 'sin servicio dicho (grilla general) el día sigue abierto', String(sinServicio[0]?.availableCount));
  const a8 = parseZonedDateTime(domingo, '08:00', 'America/Bogota');
  let errVal = '';
  try {
    await assertSlotIsFree(a8, new Date(a8.getTime() + 60 * MIN), { desdeElPanel: true, servicio: 'Valoración capilar' });
  } catch (e) { errVal = String((e as Error).message); }
  ok(/domingos solo se atienden trasplantes/.test(errVal), 'ni desde el panel se agenda una valoración en domingo', errVal);
  let errTras = '';
  try {
    await assertSlotIsFree(a8, new Date(a8.getTime() + 60 * MIN), { desdeElPanel: true, servicio: 'Trasplante capilar' });
  } catch (e) { errTras = String((e as Error).message); }
  ok(errTras === '', 'un trasplante en domingo sí entra', errTras);
  const c = await conocimientoDelBot();
  ok(c.horario.some((h) => /domingo.*solo trasplantes/.test(h)), 'el bot sabe que el domingo es solo de trasplantes', JSON.stringify(c.horario));
  await prisma.businessHour.delete({ where: { id: filaDomingo.id } });
  olvidarConocimiento();
}

console.log('\n═══ PROMOCIONES: el asistente las crea, la factura las aplica, el bot las cuenta ═══');
{
  reiniciar();
  await limpiar();
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'promo:' } } });
  const finDeMes = (() => { const [a, m] = HOY.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10); })();

  // La cuenta de la factura.
  const promoMeso = { id: 'x1', servicioId: 's1', servicio: 'Mesoterapia capilar', porcentaje: 20, desde: HOY, hasta: finDeMes, creado: 0, creadoPor: null };
  const promoTodos = { id: 'x2', servicioId: null, servicio: null, porcentaje: 10, desde: HOY, hasta: finDeMes, creado: 0, creadoPor: null };
  const cuenta = descuentoPorPromociones([
    { description: 'Mesoterapia capilar', quantity: 2, unitPrice: 100000 },
    { description: 'Champú anticaída', quantity: 1, unitPrice: 50000, productId: 'p1' },
    { description: 'Valoración', quantity: 1, unitPrice: 80000 },
  ], [promoMeso], HOY);
  ok(cuenta.total === 40000, '20 % de dos mesoterapias de 100.000 = 40.000; el producto y la valoración no', String(cuenta.total));
  const conLasDos = descuentoPorPromociones([{ description: 'mesoterapia capilar', quantity: 1, unitPrice: 100000 }], [promoMeso, promoTodos], HOY);
  ok(conLasDos.total === 20000, 'con dos promociones gana la mayor, no se suman', String(conLasDos.total));
  const fuera = descuentoPorPromociones([{ description: 'Mesoterapia capilar', quantity: 1, unitPrice: 100000 }], [promoMeso], masDias(finDeMes, 1));
  ok(fuera.total === 0, 'fuera de las fechas no hay descuento', String(fuera.total));

  // El asistente del panel.
  ok(!herramientaDelPanel('crear_descuento', 'RECEPCION'), 'recepción no puede crear descuentos');
  ok(Boolean(herramientaDelPanel('ver_descuentos', 'RECEPCION')), 'pero sí verlos');
  const crear = herramientaDelPanel('crear_descuento', 'ADMIN')!;
  const ctxPanel = { canal: 'panel', rol: 'ADMIN', loQueEscribio: 'crea un 20% en mesoterapia hasta fin de mes' } as never;
  const mira = await crear.ejecutar({ tratamiento: 'mesoterapia', porcentaje: 20, hasta: 'fin de mes' }, ctxPanel);
  ok(/Se crear[ií]a: 20 % de descuento en Mesoterapia capilar/.test(mira.paraElModelo), 'primero dice qué va a crear', mira.paraElModelo);
  ok(!(await prisma.setting.findFirst({ where: { key: { startsWith: 'promo:' } } })), 'y todavía no la crea');
  const sinSi = await crear.ejecutar({ tratamiento: 'mesoterapia', porcentaje: 20, hasta: finDeMes, confirmado: 'si' }, ctxPanel);
  ok(/NO lo he hecho/.test(sinSi.paraElModelo), 'con «confirmado» puesto por el modelo y sin el sí de la persona, no la crea', sinSi.paraElModelo.slice(0, 80));
  const ctxSi = { canal: 'panel', rol: 'ADMIN', loQueEscribio: 'sí' } as never;
  const hecha = await crear.ejecutar({ tratamiento: 'mesoterapia', porcentaje: 20, hasta: finDeMes, confirmado: 'si' }, ctxSi);
  ok(/^LISTO/.test(hecha.paraElModelo), 'con el sí, la crea', hecha.paraElModelo);
  const mala = await crear.ejecutar({ tratamiento: 'mesoterapia', porcentaje: 150, hasta: finDeMes }, ctxPanel);
  ok(/entre 1 y 90/.test(mala.paraElModelo), 'un 150 % no pasa', mala.paraElModelo);
  const pasada = await crear.ejecutar({ tratamiento: 'mesoterapia', porcentaje: 20, hasta: masDias(HOY, -2) }, ctxPanel);
  ok(/ya pas[oó]/.test(pasada.paraElModelo), 'una fecha de fin pasada no pasa', pasada.paraElModelo);
  const inventada = await crear.ejecutar({ tratamiento: 'liposucción', porcentaje: 20, hasta: finDeMes }, ctxPanel);
  ok(/No encuentro/.test(inventada.paraElModelo), 'un tratamiento que no existe no pasa', inventada.paraElModelo);
  // Lo que encontraron las pruebas de los agentes.
  const prp = await prisma.service.create({ data: { slug: 'prp-prueba', name: 'Plasma rico en plaquetas (PRP)', shortDesc: 'PRP', description: 'Plasma rico en plaquetas para el cabello.', durationMin: 30 } });
  const conSigla = await crear.ejecutar({ tratamiento: 'PRP', porcentaje: 15, hasta: finDeMes }, ctxPanel);
  ok(/Plasma rico en plaquetas \(PRP\)/.test(conSigla.paraElModelo), '«PRP» se reconoce por la sigla', conSigla.paraElModelo.slice(0, 90));
  const todoElPrp = await crear.ejecutar({ tratamiento: 'todo el PRP', porcentaje: 15, hasta: finDeMes }, ctxPanel);
  ok(!/todos los tratamientos/.test(todoElPrp.paraElModelo), '«todo el PRP» no es «todos los tratamientos»', todoElPrp.paraElModelo.slice(0, 90));
  const imposible = await crear.ejecutar({ tratamiento: 'PRP', porcentaje: 15, hasta: '2026-11-31' }, ctxPanel);
  ok(/no existe/.test(imposible.paraElModelo), 'el 31 de noviembre no existe', imposible.paraElModelo);
  const decimal = await crear.ejecutar({ tratamiento: 'PRP', porcentaje: 12.5, hasta: finDeMes }, ctxPanel);
  ok(/entero/.test(decimal.paraElModelo), 'un 12,5 % se pregunta, no se redondea', decimal.paraElModelo);
  const proximo = await crear.ejecutar({ tratamiento: 'PRP', porcentaje: 15, hasta: 'fin del mes que viene' }, ctxPanel);
  /*
   * Se mira dónde TERMINA («al 30 de noviembre»), no si sale el mes de hoy: el
   * 31/10 la promo empieza «del 31 de octubre» y la prueba fallaba por la fecha.
   */
  const mesDeHoy = new Intl.DateTimeFormat('es-CO', { month: 'long', timeZone: 'America/Bogota' }).format(new Date());
  const terminaEn = /\bal \d{1,2} de ([a-záéíóú]+)/.exec(proximo.paraElModelo)?.[1];
  ok(Boolean(terminaEn) && terminaEn !== mesDeHoy, '«fin del mes que viene» es el mes siguiente', proximo.paraElModelo.slice(0, 90));
  ok(descuentoPorPromociones([{ description: 'Sesión PRP', quantity: 1, unitPrice: 100000 }], [{ ...promoMeso, servicio: 'Plasma rico en plaquetas (PRP)' }], HOY).total === 20000, 'la factura reconoce «Sesión PRP»');
  ok(descuentoPorPromociones([{ description: 'capilar', quantity: 1, unitPrice: 100000 }], [promoMeso], HOY).total === 0, 'pero «capilar» suelto no es la mesoterapia');
  ok(descuentoPorPromociones([{ description: 'Abono factura CL-0040', quantity: 1, unitPrice: 50000 }], [promoTodos], HOY, ['Mesoterapia capilar']).total === 0, 'una promo para todos no toca un abono');
  ok(descuentoPorPromociones([{ description: 'Mesoterapia capilar', quantity: 1, unitPrice: 100000 }], [promoTodos], HOY, ['Mesoterapia capilar']).total === 10000, 'pero sí un tratamiento del catálogo');
  await prisma.setting.create({ data: { key: 'promo:rota', value: 'null' } });
  const ver = await herramientaDelPanel('ver_descuentos', 'RECEPCION')!.ejecutar({}, ctxPanel);
  ok(/20 % de descuento en Mesoterapia capilar/.test(ver.paraElModelo), 'ver_descuentos la lista', ver.paraElModelo);

  // El bot la cuenta.
  const P = tel();
  const pregunta = entrante({ wamid: 'wamid.promo1', fromPhone: P, body: 'tienen promociones?', sentAt: new Date() });
  await sembrarFilas([pregunta]);
  const antesGroq = groq.length;
  await atenderEntrantes([pregunta]);
  const dicho = alPaciente(P).at(-1)?.body ?? '';
  ok(/20 % de descuento en Mesoterapia capilar/.test(dicho), '«¿tienen promociones?» la cuenta', dicho);
  ok(!/\$|\d{2,3}\.\d{3}|mil\b/.test(dicho), 'sin ningún precio', dicho);
  ok(groq.length === antesGroq, 'sin gastar IA (frase fija)');
  const otraCosa = entrante({ wamid: 'wamid.promo1b', fromPhone: P, body: 'hay promo en el trasplante?', sentAt: new Date(Date.now() + 500) });
  await sembrarFilas([otraCosa]);
  await atenderEntrantes([otraCosa]);
  const dicho1b = alPaciente(P).at(-1)?.body ?? '';
  ok(/En Trasplante capilar no tenemos promoci[oó]n/.test(dicho1b) && /Mesoterapia/.test(dicho1b), '«¿hay promo en el trasplante?» dice que ese no, y cuál sí', dicho1b);
  const precio = entrante({ wamid: 'wamid.promo2', fromPhone: P, body: 'cuanto vale la mesoterapia', sentAt: new Date(Date.now() + 1000) });
  await sembrarFilas([precio]);
  await atenderEntrantes([precio]);
  const dicho2 = alPaciente(P).at(-1)?.body ?? '';
  ok(/valores se los dan en el centro/.test(dicho2) && /20 % de descuento en Mesoterapia/.test(dicho2), 'al preguntar el precio: no hay precio, pero sí la promoción', dicho2);

  guion = () => texto('Claro, ¿para qué día le agendo?');
  const normal = entrante({ wamid: 'wamid.promo3', fromPhone: P, body: 'quiero agendar mesoterapia', sentAt: new Date(Date.now() + 2000) });
  await sembrarFilas([normal]);
  const antes2 = groq.length;
  await atenderEntrantes([normal]);
  const sistema = String(groq[antes2]?.cuerpo.messages?.[0]?.content ?? '');
  ok(/PROMOCIONES VIGENTES/.test(sistema) && /20 % de descuento en Mesoterapia capilar/.test(sistema), 'el prompt del bot lleva la promoción', sistema.slice(0, 80));

  // Terminarla.
  const quitar = herramientaDelPanel('terminar_descuento', 'ADMIN')!;
  const q1 = await quitar.ejecutar({ tratamiento: 'mesoterapia' }, ctxPanel);
  ok(/Se quitar[ií]a/.test(q1.paraElModelo), 'terminar primero pregunta', q1.paraElModelo);
  const q2 = await quitar.ejecutar({ tratamiento: 'mesoterapia', confirmado: 'si' }, ctxSi);
  ok(/^LISTO/.test(q2.paraElModelo), 'y con el sí la quita', q2.paraElModelo);
  const otraVez = entrante({ wamid: 'wamid.promo4', fromPhone: P, body: 'tienen descuentos?', sentAt: new Date(Date.now() + 3000) });
  await sembrarFilas([otraVez]);
  await atenderEntrantes([otraVez]);
  ok(/valores se los dan en el centro/.test(alPaciente(P).at(-1)?.body ?? '') && !/descuento en/.test(alPaciente(P).at(-1)?.body ?? ''), 'sin promociones vuelve la frase de siempre', alPaciente(P).at(-1)?.body);
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'promo:' } } });
  await prisma.service.delete({ where: { id: prp.id } });
}

/* ================================================================== *
 * Una reacción (👍 sobre un mensaje) no se contesta
 * ================================================================== */
console.log('\n═══ Reacciones ═══');
{
  // Caso real del 12/10: confirmó, reaccionó con 👍 y el bot contestó «no puedo abrir fotos».
  reiniciar();
  const t = tel();
  const antes = envios.length;
  const ahora = Math.floor(Date.now() / 1000);
  await mandar(cargaMeta([{ wamid: 'wamid.reac.1', de: t, ts: ahora, tipo: 'reaction', nombre: 'Ana', extra: { reaction: { message_id: 'wamid.del.bot', emoji: '👍' } } }]));
  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.reac.1' } });
  ok(fila?.kind === 'reaction' && fila.body === '👍', 'la reacción se guarda con su emoji', `${fila?.kind} ${fila?.body}`);
  ok(envios.length === antes, 'el bot NO contesta una reacción', String(envios.slice(antes).map((e) => e.body)));
  ok(Boolean(fila?.handledAt) && !fila?.needsHuman, 'queda atendida y sin escalar');
  // Quitar la reacción tampoco dispara nada.
  await mandar(cargaMeta([{ wamid: 'wamid.reac.2', de: t, ts: ahora + 5, tipo: 'reaction', extra: { reaction: { message_id: 'wamid.del.bot' } } }]));
  ok(envios.length === antes, 'quitar la reacción tampoco', String(envios.length - antes));
  /* Borrar un mensaje tampoco pide nada; editarlo sí se lee, con el texto nuevo (29/12). */
  await mandar(cargaMeta([{ wamid: 'wamid.borro.1', de: t, ts: ahora + 6, tipo: 'revoke', extra: { revoke: { original_message_id: 'wamid.x' } } }]));
  const borrado = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.borro.1' } });
  ok(envios.length === antes && Boolean(borrado?.handledAt) && !borrado?.needsHuman, 'un mensaje borrado no se contesta ni espera a nadie');
  ok(textoDelMensaje({ type: 'edit', edit: { original_message_id: 'x', message: { type: 'text', text: { body: 'a las 11' } } } }) === 'a las 11', 'de uno editado se lee el texto nuevo');
  // Y después escribe de verdad: se contesta normal, sin arrastrar la reacción como rezagada.
  guion = () => texto('Con gusto, ¿en qué le ayudo?');
  await mandar(cargaMeta([{ wamid: 'wamid.reac.3', de: t, texto: 'hola', ts: ahora + 10 }]));
  ok(envios.length === antes + 1, 'un mensaje de texto después sí se contesta, una sola vez', String(envios.length - antes));
}

/* ================================================================== *
 * Resumen
 * ================================================================== */
console.log('\n' + '═'.repeat(70));
console.log(`ASERCIONES: ${total}   FALLOS: ${malos}`);
if (GRAVES.length) {
  console.log(`\n── GRAVE (doble respuesta / mensaje perdido / excepción suelta): ${GRAVES.length}`);
  for (const g of GRAVES) console.log('   ·', g);
}
if (FALLOS.length) {
  console.log(`\n── TODOS LOS FALLOS: ${FALLOS.length}`);
  for (const f of FALLOS) console.log('   ·', f);
} else {
  console.log('\n══ TODO BIEN ══');
}

await prisma.$disconnect();
process.exit(malos ? 1 : 0);
