import { AppointmentSource } from '@prisma/client';
import { env } from '@/server/config/env';
import { addMinutes, parseZonedDateTime } from '@/server/lib/datetime';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { tokenDeEnlace } from '@/server/lib/tokens';
import { assertSlotIsFree, getAvailability } from '@/server/services/availability';
import { fechaEnPalabras } from '@/lib/mensajesCita';
import { festivoDe } from '@/lib/festivos';
import { createBooking } from '../appointments/appointments.service';
import { hoyEnLaClinica, horaDeLaFrase, normalizar } from '../asistente/lenguaje';
import { diaDeLaSemanaDicho, fechaDeLaOrden } from './doctora';

/**
 * LA DOCTORA AGENDA DESDE SU WHATSAPP (24/10, lo pidió la doctora).
 *
 * Desde su número le escribe al bot, por ejemplo:
 *
 *   «Agéndame a (nombre) (nombre) 3009100003, mesoterapia, el miércoles 28 a
 *    las 4 pm»
 *
 * y el bot saca de ahí el nombre, el celular, el tratamiento, el día y la
 * hora. Si falta algo, pregunta SOLO eso; si el día no cuadra con la fecha
 * («jueves 28» cuando el 28 es miércoles), pregunta cuál; si la hora está
 * ocupada, dice con quién choca y ofrece las horas libres más cercanas. Con
 * todo completo le lee el resumen y espera su «sí». Nada se agenda sin ese sí.
 *
 * Se agenda como desde el panel (`desdeElPanel`): puede ser fuera del horario
 * publicado o con poca anticipación, pero NUNCA encima de otra cita. Al
 * paciente le llega la confirmación de siempre, y la cita queda unida a su
 * ficha (si no tiene, se le crea).
 *
 * El borrador vive media hora en `settings`: así ella puede mandarlo en
 * varios mensajes («Agéndame a (nombre)…» y después «para mesoterapia»).
 *
 * Desde el 26/10 también agendan los números del equipo
 * (`BOT_NUMEROS_DEL_EQUIPO`). Cada uno tiene su propio borrador, y en la cita
 * queda desde qué número se agendó.
 */

const log = createLogger('bot-agenda-doctora');

/** Una cita a medias POR PERSONA (26/10: el equipo también agenda). */
const claveDelBorrador = (quien: string) => `doctora:agendar:${quien}`;
const VIDA_DEL_BORRADOR_MS = 30 * 60_000;

export interface Borrador {
  /** Quién la está agendando (su número): la clave del borrador. */
  quien: string;
  /** Si no es la doctora, su número con «+» para dejarlo en la cita. */
  delEquipo: string | null;
  nombre: string | null;
  /** 10 dígitos, sin indicativo. */
  telefono: string | null;
  servicioId: string | null;
  /** AAAA-MM-DD en hora de la clínica. */
  dia: string | null;
  /** HH:MM, 24 h. */
  hora: string | null;
  /** Ya se le leyó el resumen y se espera su «sí». */
  esperaElSi: boolean;
  /** Tratamientos entre los que tiene que elegir (cuando lo que dijo encaja con varios). */
  opciones?: string[];
  creado: number;
}

interface Servicio {
  id: string;
  name: string;
  slug: string;
  durationMin: number;
}

/* ------------------------------------------------------------------ *
 * Leer el mensaje
 * ------------------------------------------------------------------ */

/** Pide agendar. No «reagendar» ni «cancelar»: eso no se hace por aquí. */
/*
 * «Agenda» es también un SUSTANTIVO («la agenda entre el 4 y el 6 se cierra»,
 * «solo la agenda de médico»): solo cuenta como verbo con alguien detrás
 * («agenda a (nombre)», «agenda una cita»), y nunca detrás de «la», «mi», «su»…
 */
const PIDE_AGENDAR =
  /\b(agend(?:ame|ar|arme|ale|amelo|amela|en|e|o)\b|agendam\w*|agendand\w*|ayud\w*\s+(?:a\s+)?agend\w*|reserv\w*|apart\w*\s+(?:una\s+)?cita|sac\w*\s+(?:una\s+)?cita|pon\w*\s+(?:una\s+)?cita|nueva\s+cita|una\s+cita\s+(?:a|para)\b)/;
const AGENDA_VERBO = /(?<!\b(?:la|mi|su|tu|de|una|esta|nuestra|toda|en)\s)\bagenda\s+(?:a|al|para|una|un|la\s+cita|cita|me|le)\b/;
/*
 * Lo que manda otra cosa: EMPEZAR por cancelar, mover, cerrar o abrir, o
 * reagendar en cualquier parte. Un «acaba de cancelar la cita» al final (el
 * caso real del 24/10: se liberó ese espacio) no lo convierte en cancelar.
 */
const EMPIEZA_CON_OTRA_ORDEN = /^(?:(?:hola|buenas|buenos dias|por favor|porfa|bot)\b[\s,.!:]*)*(cancel|muev|mover|cierr|cerr|abr[ae]\b|abrir|bloque)/;

export function pideAgendar(texto: string): boolean {
  const t = normalizar(texto);
  if (/\breagend/.test(t) || EMPIEZA_CON_OTRA_ORDEN.test(t)) return false;
  return PIDE_AGENDAR.test(t) || AGENDA_VERBO.test(t);
}

/*
 * Una orden de agendar SIN DUDA: empieza pidiéndolo («Agéndame este
 * paciente…», «agenda a (nombre)…», «nueva cita…») o trae el celular del paciente.
 * Lo otro («dígale que sí la puede agendar el martes») puede ser la respuesta
 * para un paciente que espera: ver `doctora.ts`.
 */
const EMPIEZA_AGENDANDO =
  /^(?:(?:hola|buenas|buenos dias|buenas tardes|por favor|porfa|bot)\b[\s,.!:]*)*(?:agend|reserv|nueva\s+cita|sac\w*\s+(?:una\s+)?cita|pon\w*\s+(?:una\s+)?cita|apart\w*\s+(?:una\s+)?cita|ayud\w*\s+(?:a\s+)?agend)/;

export function esOrdenClaraDeAgendar(texto: string): boolean {
  return pideAgendar(texto) && (EMPIEZA_AGENDANDO.test(normalizar(texto)) || Boolean(telefonoDe(texto)));
}

const ES_SI =/^(si+|sip|dale|de una|confirmo|confirmado|hagale|hagalo|hazlo|listo|ok|okay|claro|correcto|de acuerdo|perfecto|agendal[ao]|agendalo)\b/;
const ES_NO = /^(no\b|nop\b|mejor no|cancela\w*|olvida\w*|deja\w* asi|nada)/;

const CELULAR = /(?:\+?57[\s.-]*)?\b(3\d{2})[\s.-]*(\d{3})[\s.-]*(\d{4})\b/;

export function telefonoDe(texto: string): string | null {
  const m = texto.match(CELULAR);
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}

const MES = '(?:ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-záéíóú]*';
const SEMANA = '(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)s?';

/** Quita del texto el celular y la fecha, para que sus números no se lean como hora. */
function sinCelularNiFecha(texto: string): string {
  return texto
    .replace(new RegExp(CELULAR.source, 'g'), ' ')
    .replace(new RegExp(`\\b(?:el\\s+)?${SEMANA}(?:\\s*,)?(?:\\s+(?:el\\s+)?\\d{1,2})?(?:\\s+(?:de\\s+)?${MES})?`, 'gi'), ' ')
    .replace(new RegExp(`\\b(?:el\\s+)?\\d{1,2}\\s+(?:de\\s+)?${MES}`, 'gi'), ' ')
    .replace(/\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/g, ' ')
    .replace(/\b(?:el\s+)?d[ií]a\s+\d{1,2}\b/gi, ' ');
}

export function horaDe(texto: string): string | null {
  const limpio = sinCelularNiFecha(texto)
    .replace(/[   ]/g, ' ')
    .replace(/\b([ap])\s*\.\s*m\s*\.?/gi, '$1m')
    .replace(/\b([ap])\s+m\b/gi, '$1m');
  /* Sin una hora escrita como hora («4 pm», «4:00», «a las 4») no se adivina. */
  if (!/\d{1,2}\s*:\s*\d{2}|\b\d{1,2}\s*(?:am|pm)\b|\ba\s+las?\s+\d|\b\d{1,2}\s+(?:de\s+la\s+(?:tarde|manana|mañana|noche)|y\s+media)/i.test(limpio)) {
    return null;
  }
  return horaDeLaFrase(limpio);
}

/** El día, si lo dice, y el día de la semana que nombró (para comprobar que cuadran). */
export function diaDe(texto: string, ahora = new Date()): { dia: string | null; nombrado: number | null; varias: boolean } {
  const t = texto.replace(new RegExp(CELULAR.source, 'g'), ' ');
  const conFecha = /\d|\b(hoy|ma[nñ]ana|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\b/i.test(t);
  if (!conFecha) return { dia: null, nombrado: null, varias: false };
  /* «a las 4» no es el día 4: se quita la hora antes de buscar la fecha. */
  const sinHora = t
    .replace(/\ba\s+las?\s+\d{1,2}(?::\d{2})?\s*(?:[ap]\.?\s*m\.?|de la \w+)?/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}\s*(?:[ap]\.?\s*m\.?)?/gi, ' ')
    .replace(/\b\d{1,2}\s*[ap]\.?\s*m\.?/gi, ' ');
  const { dia, varias } = fechaDeLaOrden(sinHora, ahora);
  return { dia, nombrado: diaDeLaSemanaDicho(sinHora), varias };
}

/** Las palabras propias de un tratamiento (sin las que comparten varios). */
function palabrasDe(s: Servicio): string[] {
  return normalizar(`${s.name} ${s.slug.replace(/-/g, ' ')}`)
    .split(/[^a-z0-9]+/)
    .filter((p) => p.length >= 4 && !['capilar', 'facial', 'corporal', 'tratamiento', 'sesion', 'para'].includes(p));
}

const ABREVIATURAS: Record<string, string[]> = {
  meso: ['mesoterapia'],
  prp: ['plasma', 'plaquetas', 'prp'],
  plasma: ['plasma'],
  botox: ['toxina', 'botox'],
  valoracion: ['valoracion', 'diagnostico'],
  diagnostico: ['diagnostico', 'valoracion'],
  limpieza: ['limpieza'],
};

/** ¿Dos palabras a dos letras o menos de distancia (una letra cambiada, de más, de menos o dos cruzadas)? */
function aDosLetras(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 2) return false;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length] <= 2;
}

/**
 * «SUEROTERAPIA» SON SIETE (10/12, el equipo). Pidió «sueroterapia» y salió el
 * «Paquete de shock 6 sesiones + sueroterapia», porque las siete sueroterapias
 * se llaman «Suero terapia …» (separado) y solo el paquete tenía la palabra
 * junta. Al nombrar la sueroterapia —junta, separada o con un dedazo
 * («sueorterapia»)— entran todas las de suero; el paquete solo si nombra el
 * paquete o el shock. Si además dice cuál («energía total»), queda esa.
 */
function lasDeSuero(t: string, servicios: Servicio[]): Servicio[] | null {
  const palabras = t.trim().split(' ');
  const pideSuero =
    /\bsuero\s+terapia/.test(t) ||
    palabras.some((w) => w === 'suero' || w === 'sueros' || (w.length >= 10 && (aDosLetras(w, 'sueroterapia') || aDosLetras(w, 'sueroterapias'))));
  if (!pideSuero) return null;
  const esPaquete = (s: Servicio) => /paquete|shock/.test(normalizar(s.name));
  const deSuero = servicios.filter((s) => /suero/.test(normalizar(s.name)));
  if (/\b(paquete|shock)\b/.test(t)) {
    const paquetes = deSuero.filter(esPaquete);
    if (paquetes.length) return paquetes;
  }
  const sueros = deSuero.filter((s) => !esPaquete(s));
  if (!sueros.length) return null;
  const comunes = new Set(['suero', 'terapia', 'sueroterapia']);
  const conPuntos = sueros.map((s) => ({
    s,
    puntos: palabrasDe(s).filter((p) => !comunes.has(p) && t.includes(` ${p} `)).length,
  }));
  const mejor = Math.max(0, ...conPuntos.map((x) => x.puntos));
  return (mejor ? conPuntos.filter((x) => x.puntos === mejor) : conPuntos).map((x) => x.s);
}

/** Los tratamientos que nombra el mensaje (más de uno si es ambiguo). */
export function tratamientosDe(texto: string, servicios: Servicio[]): Servicio[] {
  const t = ` ${normalizar(texto).replace(/[^a-z0-9]+/g, ' ')} `;
  const deSuero = lasDeSuero(t, servicios);
  if (deSuero) return deSuero;
  const conPuntos = servicios.map((s) => {
    const propias = palabrasDe(s);
    let puntos = propias.filter((p) => t.includes(` ${p} `)).length;
    /*
     * CON UN DEDAZO (23/11, el equipo: «mesoetrapia capilar»): una palabra
     * larga del tratamiento escrita a dos letras de distancia también cuenta.
     */
    const escritas = t.trim().split(' ').filter((w) => w.length >= 6);
    puntos += propias.filter((p) => p.length >= 7 && !t.includes(` ${p} `) && escritas.some((w) => aDosLetras(w, p))).length;
    for (const [abrev, equivale] of Object.entries(ABREVIATURAS)) {
      if (t.includes(` ${abrev} `) && equivale.some((e) => propias.includes(e))) puntos += 1;
    }
    /* «Mesoterapia capilar» dicho completo gana a «mesoterapia facial». */
    const nombre = normalizar(s.name);
    if (t.includes(` ${nombre} `)) puntos += 5;
    return { s, puntos };
  });
  const mejor = Math.max(0, ...conPuntos.map((x) => x.puntos));
  if (!mejor) return [];
  return conPuntos.filter((x) => x.puntos === mejor).map((x) => x.s);
}

const PALABRAS_DE_LA_ORDEN =
  /^(?:(?:hola|buenas|buenos dias|buenas tardes|por favor|porfa|porfavor|bot|oye|me|nos)\b[\s,.:!]*)*(?:agend\w*|agéndame|agéndale|reserv\w*|apart\w*|sac\w*|pon\w*)?\s*(?:me\s+)?(?:una\s+)?(?:cita\s+)?(?:a|al|para)?\s*(?:(?:este|esta|el|la|al)\s+)?(?:paciente|señor|señora|senor|senora|joven)?\s*[:,]?\s*/i;
const ETIQUETAS = /\b(?:tel[eé]fono|tel|cel(?:ular)?|whatsapp|n[uú]mero|nombre|paciente|tratamiento|para|el|la|a las?|de|con|hora|fecha|d[ií]a)\b\s*:?/gi;

/**
 * El nombre del paciente: el primer trozo que, sin celular, fecha, hora ni
 * tratamiento, queda en 2 a 6 palabras de solo letras.
 */
export function nombreDe(texto: string, servicios: Servicio[]): string | null {
  const palabrasDeTratamiento = new Set(servicios.flatMap(palabrasDe).concat(Object.keys(ABREVIATURAS)));
  const trozos = texto.split(/\s*(?:[\r\n]+|,|;|\s-\s|\s–\s)\s*/);
  for (const [i, crudo] of trozos.entries()) {
    let trozo = crudo.trim();
    if (i === 0 || /^(?:hola|buen|agend|reserv|apart|sac|pon)/i.test(normalizar(trozo))) {
      trozo = trozo.replace(PALABRAS_DE_LA_ORDEN, '');
    }
    trozo = sinCelularNiFecha(trozo)
      .replace(/\ba\s+las?\s+\d{1,2}(?::\d{2})?\s*(?:[ap]\.?\s*m\.?|de la \w+)?/gi, ' ')
      .replace(/\b\d{1,2}(?::\d{2})?\s*[ap]\.?\s*m\.?/gi, ' ')
      .replace(/\b\d{1,2}:\d{2}\b/g, ' ')
      .replace(ETIQUETAS, ' ');
    const palabras = trozo
      .split(/\s+/)
      .map((p) => p.replace(/[^A-Za-zÁÉÍÓÚÑÜáéíóúñü'-]/g, ''))
      .filter(Boolean)
      .filter((p) => !palabrasDeTratamiento.has(normalizar(p)));
    /* Una frase («acaba de cancelar la cita») no es un nombre: se nota en las palabras. */
    const pareceFrase = palabras.some((p) =>
      /^(acaba|cancel\w*|cita|porque|que|quiere|necesita|agend\w*|hoy|manana|mañana|tarde|noche|pm|am|por|favor|gracias|esta|este|una|uno|sesion|control)$/i.test(normalizar(p)),
    );
    if (pareceFrase) continue;
    if (palabras.length >= 2 && palabras.length <= 6) {
      return palabras.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * El borrador
 * ------------------------------------------------------------------ */

export async function borradorVigente(quien: string): Promise<Borrador | null> {
  const fila = await prisma.setting.findUnique({ where: { key: claveDelBorrador(quien) } }).catch(() => null);
  if (!fila) return null;
  try {
    const b = JSON.parse(fila.value) as Borrador;
    return Date.now() - b.creado > VIDA_DEL_BORRADOR_MS ? null : b;
  } catch {
    return null;
  }
}

async function guardarBorrador(b: Borrador): Promise<void> {
  const value = JSON.stringify(b);
  const key = claveDelBorrador(b.quien);
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function olvidarBorrador(quien: string): Promise<void> {
  await prisma.setting.deleteMany({ where: { key: claveDelBorrador(quien) } }).catch(() => {});
}

/** ¿Este mensaje de la doctora es de agendar? (lo pide, o hay un borrador abierto). */
export async function esDeAgendar(texto: string, quien: string): Promise<boolean> {
  if (pideAgendar(texto)) return true;
  return Boolean(await borradorVigente(quien));
}

/* ------------------------------------------------------------------ *
 * Atender
 * ------------------------------------------------------------------ */

const plano = (t: string) => t.replace(/^57/, '').replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3');

function resumen(b: Borrador, servicio: Servicio): string {
  const cuando = parseZonedDateTime(b.dia!, b.hora!, env.CLINIC_TIMEZONE);
  return (
    'Voy a agendar:\n' +
    `• ${b.nombre} · ${plano(b.telefono!)}\n` +
    `• ${servicio.name}\n` +
    `• ${fechaEnPalabras(cuando, env.CLINIC_TIMEZONE)}\n\n` +
    '¿La agendo? Responda *sí* o *no*.'
  );
}

const NOMBRE_DEL_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** Las horas libres más cercanas a la pedida, ese mismo día. */
async function horasLibres(servicio: Servicio, dia: string, hora: string): Promise<string[]> {
  const [d] = await getAvailability({
    fromDate: dia,
    days: 1,
    durationMin: servicio.durationMin,
    desdeElPanel: true,
    servicio: servicio.name,
  }).catch(() => []);
  const pedida = Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5));
  return (d?.slots ?? [])
    .filter((s) => s.available)
    .map((s) => s.time)
    .sort((a, b) => {
      const m = (x: string) => Math.abs(Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5)) - pedida);
      return m(a) - m(b);
    })
    .slice(0, 4)
    .sort();
}

function hora12(hhmm: string): string {
  const h = Number(hhmm.slice(0, 2));
  return `${((h + 11) % 12) + 1}:${hhmm.slice(3, 5)} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

/** Busca la ficha por celular; si no hay, la crea. Por nombre no se une (hay homónimos). */
async function fichaDe(nombre: string, telefono: string, delEquipo: string | null): Promise<string> {
  const conIndicativo = `57${telefono}`;
  const existente = await prisma.patient.findFirst({
    where: { phone: { in: [conIndicativo, telefono] } },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  if (existente) return existente.id;
  const creada = await prisma.patient.create({
    data: {
      fullName: nombre,
      phone: conIndicativo,
      publicToken: tokenDeEnlace(),
      medicalNotes: `${delEquipo ? `Agendado por el equipo desde el WhatsApp ${delEquipo}` : 'Agendado por la doctora desde su WhatsApp'}. Falta la cédula.`,
    },
    select: { id: true },
  });
  return creada.id;
}

/**
 * Atiende un mensaje de agendar de la doctora (o del equipo, desde el 26/10)
 * y devuelve lo que se le contesta. `quien` es el número de quien escribe;
 * `delEquipo`, ese número con «+» si no es la doctora.
 */
export async function atenderAgenda(
  texto: string,
  quien: string,
  ahora = new Date(),
  delEquipo: string | null = null,
): Promise<string> {
  const t = normalizar(texto);
  const servicios = await prisma.service.findMany({
    where: { active: true },
    select: { id: true, name: true, slug: true, durationMin: true },
    orderBy: { name: 'asc' },
  });
  const anterior = await borradorVigente(quien);
  /* Pedir otra cita empieza de cero; si no, el mensaje completa la que va. */
  const deCero = pideAgendar(texto) || !anterior;

  /*
   * Un «no» suelta el borrador… salvo que traiga la corrección (10/12: «No
   * solo sueroterapia» al resumen del paquete, y el bot contestó «Listo, no
   * agendé nada»). Si con el «no» viene un tratamiento, un día, una hora o un
   * celular, se corrige eso y se sigue.
   */
  const traeCorreccion =
    tratamientosDe(texto, servicios).length > 0 || Boolean(horaDe(texto)) || Boolean(diaDe(texto, ahora).dia) || Boolean(telefonoDe(texto));
  if (anterior && !deCero && ES_NO.test(t) && !traeCorreccion) {
    await olvidarBorrador(quien);
    return 'Listo, no agendé nada.';
  }

  const b: Borrador = deCero
    ? { quien, delEquipo, nombre: null, telefono: null, servicioId: null, dia: null, hora: null, esperaElSi: false, creado: Date.now() }
    : { ...anterior! };

  /* El «sí» al resumen: se agenda. */
  if (!deCero && anterior!.esperaElSi && ES_SI.test(t)) {
    return agendar(anterior!, servicios);
  }

  /* Elegir entre tratamientos que se le ofrecieron («1», «el 2», o el nombre). */
  if (b.opciones?.length && !b.servicioId) {
    const n = t.match(/^(?:el\s+)?(\d)\b/);
    /* Por el nombre, solo si queda UNO: «qué opciones de sueroterapia tienes» no elige la primera. */
    const porNombre = tratamientosDe(texto, servicios.filter((s) => b.opciones!.includes(s.id)));
    const elegido = n ? b.opciones[Number(n[1]) - 1] : porNombre.length === 1 ? porNombre[0].id : undefined;
    if (elegido) {
      b.servicioId = elegido;
      b.opciones = undefined;
    }
  }

  /* Lo que trae este mensaje completa lo que falta (y corrige lo que cambie). */
  const tel = telefonoDe(texto);
  if (tel) b.telefono = tel;
  const encontrados = tratamientosDe(texto, servicios);
  if (encontrados.length === 1) {
    b.servicioId = encontrados[0].id;
    b.opciones = undefined;
  } else if (encontrados.length > 1 && (!b.servicioId || !encontrados.some((s) => s.id === b.servicioId))) {
    /* Nombra otros (varios): lo de antes no vale, se le pregunta cuál de estos. */
    b.servicioId = null;
    b.opciones = encontrados.map((s) => s.id);
  }
  const fecha = diaDe(texto, ahora);
  if (fecha.dia) b.dia = fecha.dia;
  const hora = horaDe(texto);
  if (hora) b.hora = hora;
  if (!b.nombre) {
    const nombre = nombreDe(texto, servicios);
    if (nombre) b.nombre = nombre;
  }
  /* «Jueves 28» cuando el 28 es miércoles: se pregunta cuál, no se adivina. */
  if (fecha.dia && fecha.nombrado !== null && /\d/.test(texto.replace(new RegExp(CELULAR.source, 'g'), ''))) {
    const real = new Date(`${fecha.dia}T12:00:00Z`).getUTCDay();
    if (real !== fecha.nombrado) {
      b.dia = null;
      b.esperaElSi = false;
      b.creado = Date.now();
      await guardarBorrador(b);
      /*
       * «MIÉRCOLES 25 DICIEMBRE» (23/11, el equipo, con (nombre)): el 25 de
       * diciembre es viernes —y Navidad—, y el miércoles 25 era el de
       * noviembre, al día siguiente. Solo decía «el 25 es viernes, ¿cuál es?»,
       * y no se entendía qué estaba mal. Ahora dice si ese día es festivo y,
       * si en los meses de al lado hay un 25 que sí es miércoles, lo propone.
       */
      const n = Number(fecha.dia.slice(8));
      const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
      const mesDe = (clave: string) => MESES[Number(clave.slice(5, 7)) - 1];
      const hoy = hoyEnLaClinica(ahora);
      let otra: string | null = null;
      for (let k = 0; k < 4 && !otra; k += 1) {
        const base = new Date(Date.UTC(Number(hoy.slice(0, 4)), Number(hoy.slice(5, 7)) - 1 + k, n, 12));
        const clave = base.toISOString().slice(0, 10);
        if (base.getUTCDate() === n && clave >= hoy && clave !== fecha.dia && base.getUTCDay() === fecha.nombrado) otra = clave;
      }
      const festivo = festivoDe(fecha.dia);
      return (
        `Ojo: el ${n} es *${NOMBRE_DEL_DIA[real]}*, no ${NOMBRE_DEL_DIA[fecha.nombrado]}` +
        `${festivo ? ` (y el ${n} de ${mesDe(fecha.dia)} es festivo: ${festivo.nombre})` : ''}. ` +
        (otra
          ? `¿Será el *${NOMBRE_DEL_DIA[fecha.nombrado]} ${n} de ${mesDe(otra)}*? Escríbame «el ${NOMBRE_DEL_DIA[fecha.nombrado]} ${n} de ${mesDe(otra)}», o «el ${NOMBRE_DEL_DIA[real]} ${n} de ${mesDe(fecha.dia)}» si es ese.`
          : `¿Cuál es? Escríbame, por ejemplo: «el ${NOMBRE_DEL_DIA[real]} ${n}».`)
      );
    }
  }
  b.esperaElSi = false;
  b.creado = Date.now();

  /* Lo que falta, de a una cosa. */
  const servicio = servicios.find((s) => s.id === b.servicioId) ?? null;
  let pregunta: string | null = null;
  if (!b.nombre) pregunta = '¿A nombre de quién la agendo? (nombre y apellido)';
  else if (!b.telefono) pregunta = `¿Cuál es el celular de ${b.nombre.split(' ')[0]}?`;
  else if (!servicio && b.opciones?.length) {
    const lista = b.opciones.map((id, i) => `${i + 1}. ${servicios.find((s) => s.id === id)?.name}`).join('\n');
    pregunta = `¿Cuál de estos?\n${lista}`;
  } else if (!servicio) pregunta = '¿Para qué tratamiento? (por ejemplo: valoración capilar)';
  else if (!b.dia) pregunta = '¿Qué día? (por ejemplo: «el miércoles 28»)';
  else if (!b.hora) pregunta = '¿A qué hora? (por ejemplo: «a las 4 pm»)';
  if (pregunta) {
    await guardarBorrador(b);
    return pregunta;
  }

  /* Completo: se comprueba la hora antes de leerle el resumen. */
  if (b.dia! < hoyEnLaClinica(ahora)) {
    b.dia = null;
    await guardarBorrador(b);
    return 'Esa fecha ya pasó. ¿Qué día es?';
  }
  const inicio = parseZonedDateTime(b.dia!, b.hora!, env.CLINIC_TIMEZONE);
  if (inicio <= ahora) {
    b.hora = null;
    await guardarBorrador(b);
    return 'Esa hora ya pasó. ¿A qué hora la agendo?';
  }
  try {
    await assertSlotIsFree(inicio, addMinutes(inicio, servicio!.durationMin), {
      desdeElPanel: true,
      servicio: servicio!.name,
      paciente: { telefono: `57${b.telefono}` },
    });
  } catch (fallo) {
    const motivo = fallo instanceof Error ? fallo.message : 'Ese horario no está disponible.';
    const libres = await horasLibres(servicio!, b.dia!, b.hora!);
    b.hora = null;
    await guardarBorrador(b);
    return (
      `No la puedo agendar a esa hora: ${motivo}` +
      (libres.length
        ? `\n\nEse día está libre a las: ${libres.map(hora12).join(', ')}. ¿A cuál la paso?`
        : '\n\nEse día no queda ningún espacio para ese tratamiento. ¿Otro día?')
    );
  }

  b.esperaElSi = true;
  await guardarBorrador(b);
  return resumen(b, servicio!);
}

async function agendar(b: Borrador, servicios: Servicio[]): Promise<string> {
  /* Se reclama borrándolo: dos «sí» seguidos no agendan dos veces. */
  const { count } = await prisma.setting.deleteMany({ where: { key: claveDelBorrador(b.quien) } });
  if (count !== 1) return 'Esa cita ya se estaba agendando.';
  const servicio = servicios.find((s) => s.id === b.servicioId);
  if (!servicio || !b.nombre || !b.telefono || !b.dia || !b.hora) return 'Me faltan datos. Escríbame la cita de nuevo, por favor.';
  const inicio = parseZonedDateTime(b.dia, b.hora, env.CLINIC_TIMEZONE);
  try {
    const patientId = await fichaDe(b.nombre, b.telefono, b.delEquipo);
    const reserva = await createBooking({
      serviceId: servicio.id,
      contactName: b.nombre,
      contactPhone: b.telefono,
      startsAt: inicio,
      patientId,
      source: AppointmentSource.WHATSAPP,
      message: b.delEquipo ? `Agendada por el equipo desde el WhatsApp ${b.delEquipo}.` : 'Agendada por la doctora desde su WhatsApp.',
      desdeElPanel: true,
      origenTexto: 'el WhatsApp de la doctora',
    });
    log.info('cita agendada por la doctora desde WhatsApp', { cita: reserva.appointment.id });
    const partes = ['Listo, quedó agendada. Ya está en la agenda'];
    partes[0] += reserva.calendarSynced ? ' y en el calendario.' : '.';
    if (reserva.whatsappSent) partes.push(`A ${b.nombre.split(' ')[0]} le llegó la confirmación por WhatsApp.`);
    else partes.push(`A ${b.nombre.split(' ')[0]} NO le pude mandar la confirmación por WhatsApp; avísele usted.`);
    return partes.join(' ');
  } catch (fallo) {
    const motivo = fallo instanceof Error ? fallo.message : String(fallo);
    log.warn('no se pudo agendar la cita de la doctora', { motivo: motivo.slice(0, 120) });
    /* Se le devuelve el borrador sin la hora, para que elija otra sin repetir todo. */
    await guardarBorrador({ ...b, hora: null, esperaElSi: false, creado: Date.now() });
    return `No la pude agendar: ${motivo}\n¿A qué otra hora la paso?`;
  }
}
