import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { listarMedicos, medicoPorDefecto, medicoPorId, type Medico } from '@/server/modules/medicos/medicos.service';
import { clasesNuestras } from '@/lib/conversacionWhatsapp';
import { conexionDe } from './conexiones';
import { numeroDelCentroEnMeta } from './numerosDeMeta';

/**
 * LAS LÍNEAS DE WHATSAPP (26/12). Clinilaser son dos consultas en un mismo
 * lugar, y cada médico tiene su número, en igualdad: los dos se conectan en
 * Configuración › Médicos. Mientras la doctora no conecte uno ahí, el suyo es
 * el de `WHATSAPP_PHONE_NUMBER_ID`, con el que nació el sistema.
 *
 * Una «línea» es eso: el número por el que se habla y el médico de quien es.
 * Lo que entra por la línea del doctor lo contesta el bot del doctor —sus
 * tratamientos, su horario, su agenda— y sale por su número; los recordatorios
 * de sus citas, también.
 *
 * POR QUÉ UN CONTEXTO Y NO UN PARÁMETRO. Todo lo que manda un mensaje pasa por
 * `callCloudApi`, y entre el webhook y esa función hay veinte mil líneas de bot.
 * Pasar la línea de mano en mano por todas ellas era cambiar cientos de firmas
 * y olvidar alguna, y la que se olvidara contestaría desde el número del otro
 * médico. Con `AsyncLocalStorage` la línea se fija UNA vez —donde se sabe:
 * el webhook, la cita, la conversación del panel— y todo lo que corre debajo la
 * ve. Sin línea fijada vale la de la doctora, que es exactamente lo de antes.
 */
export interface Linea {
  /** El «Identificador del número de teléfono» de Meta: de donde llega y por donde sale. */
  phoneId: string;
  /** El médico de la línea. */
  medicoId: string | null;
  /** La del médico por defecto (la doctora): la de siempre. */
  esDeLaDoctora: boolean;
  /** El número como lo ve la gente, si se sabe. */
  numero: string | null;
  /** El WhatsApp personal del médico: a donde van las dudas médicas de su línea. */
  avisos: string | null;
  /** «Doctora» / «Doctor». */
  etiqueta: string;
}

const almacen = new AsyncLocalStorage<Linea>();

/** Corre `fn` hablando por `linea`: todo lo que mande sale por ese número. */
export function conLinea<T>(linea: Linea, fn: () => Promise<T>): Promise<T> {
  return almacen.run(linea, fn);
}

/** La línea fijada, si hay alguna. */
export function lineaActual(): Linea | undefined {
  return almacen.getStore();
}

/**
 * La última línea de la doctora que se leyó de la base. Solo para lo que no
 * puede esperar (textos y anotaciones); lo que de verdad ENVÍA pregunta con
 * `phoneIdDeSalida`.
 */
let deLaDoctora: { phoneId: string; numero: string | null } | null = null;

/** Por dónde sale lo que se mande ahora. Sin línea fijada, la de la doctora. */
export function phoneIdActual(): string {
  return almacen.getStore()?.phoneId || deLaDoctora?.phoneId || env.WHATSAPP_PHONE_NUMBER_ID || '';
}

/** Lo mismo, leyendo la línea de la doctora si no hay ninguna fijada. */
export async function phoneIdDeSalida(): Promise<string> {
  const fijada = almacen.getStore()?.phoneId;
  if (fijada) return fijada;
  const doctora = await medicoPorDefecto().catch(() => null);
  return doctora ? lineaPorDefecto(doctora).phoneId : phoneIdActual();
}

/** El WhatsApp que se le da a la gente (web, mensajes): el de la doctora. */
export function whatsappDelCentro(): string {
  return deLaDoctora?.numero || env.CLINIC_WHATSAPP;
}

/** Lo mismo, leyéndolo de la base. Si la base no contesta, el de siempre. */
export async function leerWhatsappDelCentro(): Promise<string> {
  const doctora = await medicoPorDefecto().catch(() => null);
  if (doctora) lineaPorDefecto(doctora);
  return whatsappDelCentro();
}

/**
 * Con qué token se habla por la línea `phoneId` (por defecto, la fijada).
 *
 * Un número conectado con coexistencia vive en la cuenta de WhatsApp del médico
 * y solo responde a SU token (ver `conexiones.ts`); los demás, al del centro.
 * Mandar por esa línea con el token del centro da «sin permiso» en Meta.
 */
export async function tokenDeLaLinea(phoneId: string = phoneIdActual()): Promise<string | undefined> {
  if (phoneId && phoneId !== env.WHATSAPP_PHONE_NUMBER_ID) {
    const conexion = await conexionDe(phoneId);
    if (conexion?.token) return conexion.token;
  }
  return env.WHATSAPP_ACCESS_TOKEN;
}

/** ¿Se está hablando por la línea de otro médico (no la de la doctora)? */
export function esLineaDeOtroMedico(): boolean {
  const l = almacen.getStore();
  return Boolean(l && !l.esDeLaDoctora);
}

function lineaPorDefecto(doctora: Medico | null): Linea {
  /* Su número solo vale junto con su identificador: los dos se ponen al conectarlo. */
  const suya = doctora?.whatsappPhoneId ?? null;
  const phoneId = suya || env.WHATSAPP_PHONE_NUMBER_ID || '';
  const numero = (suya && doctora?.whatsappNumber) || env.CLINIC_WHATSAPP || null;
  if (doctora) deLaDoctora = { phoneId, numero };
  return {
    phoneId,
    medicoId: doctora?.id ?? null,
    esDeLaDoctora: true,
    numero,
    avisos: doctora?.whatsappNotifyPhone || env.BOT_NUMERO_DE_LA_DOCTORA || null,
    etiqueta: doctora?.label || 'Doctora',
  };
}

function lineaDe(medico: Medico, doctora: Medico | null): Linea {
  /* Lo que se manda sin línea fijada sale por la de la doctora: hay una sola forma de saber cuál es. */
  if (!medico.whatsappPhoneId || medico.id === doctora?.id) return lineaPorDefecto(doctora);
  return {
    phoneId: medico.whatsappPhoneId,
    medicoId: medico.id,
    esDeLaDoctora: false,
    numero: medico.whatsappNumber,
    avisos: medico.whatsappNotifyPhone,
    etiqueta: medico.label || 'Doctor',
  };
}

/**
 * El médico de la línea fijada, si es OTRO que la doctora; nulo si no.
 *
 * Para lo que se pregunta sin tratamiento («¿qué días tienen?»): en la línea del
 * doctor la respuesta es la agenda del doctor, no la de la doctora.
 */
export async function medicoDeLaLinea(): Promise<Medico | null> {
  const l = almacen.getStore();
  if (!l || l.esDeLaDoctora || !l.medicoId) return null;
  return medicoPorId(l.medicoId).catch(() => null);
}

/** Las líneas que existen, sin repetir número. */
export async function lineas(): Promise<Linea[]> {
  const [medicos, doctora] = await Promise.all([listarMedicos(), medicoPorDefecto()]);
  const vistas = new Map<string, Linea>();
  const porDefecto = lineaPorDefecto(doctora);
  vistas.set(porDefecto.phoneId, porDefecto);
  for (const m of medicos) {
    const l = lineaDe(m, doctora);
    if (!vistas.has(l.phoneId)) vistas.set(l.phoneId, l);
  }
  return [...vistas.values()];
}

/** ¿Hay más de un número conectado? Con uno solo, todo funciona como antes. */
export async function hayVariasLineas(): Promise<boolean> {
  return (await lineas()).filter((l) => l.phoneId).length > 1;
}

/**
 * La línea de un número de Meta, tal como llega en el webhook.
 *
 * Un número que no es de ningún médico se atiende como de la doctora PERO se
 * contesta por ese mismo número: contestarle por otro sería escribirle al
 * paciente desde un chat en el que él no escribió.
 */
export async function lineaDelPhoneId(phoneId: string): Promise<Linea> {
  const [medicos, doctora] = await Promise.all([listarMedicos(), medicoPorDefecto()]);
  const suyo = phoneId ? medicos.find((m) => m.whatsappPhoneId === phoneId) : undefined;
  if (suyo) return lineaDe(suyo, doctora);
  const porDefecto = lineaPorDefecto(doctora);
  return phoneId ? { ...porDefecto, phoneId } : porDefecto;
}

/** La línea de un médico. Sin línea propia, la de la doctora. */
export async function lineaDelMedico(medicoId: string | null | undefined): Promise<Linea> {
  const [medico, doctora] = await Promise.all([medicoPorId(medicoId ?? null), medicoPorDefecto()]);
  return medico ? lineaDe(medico, doctora) : lineaPorDefecto(doctora);
}

/** Corre `fn` por la línea del médico. */
export async function enLaLineaDelMedico<T>(medicoId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  return conLinea(await lineaDelMedico(medicoId), fn);
}

/** El número de cada médico, para mostrarlo. Nulo si ese médico todavía no conecta el suyo. */
export async function numerosDeLosMedicos(): Promise<Array<{ id: string; etiqueta: string; numero: string | null }>> {
  const [medicos, doctora, delCentro] = await Promise.all([listarMedicos(), medicoPorDefecto(), numeroDelCentroEnMeta()]);
  return medicos.map((m) => {
    const suya = m.id === doctora?.id || Boolean(m.whatsappPhoneId);
    const linea = suya ? lineaDe(m, doctora) : null;
    if (!linea?.phoneId) return { id: m.id, etiqueta: m.label || m.name, numero: null };
    const numero = linea.phoneId === env.WHATSAPP_PHONE_NUMBER_ID ? delCentro : null;
    return { id: m.id, etiqueta: m.label || m.name, numero: numero ?? linea.numero };
  });
}

/**
 * La línea de cuyo número escribe `telefono`, o nulo si no es de los nuestros.
 * Lo que un número del centro le manda al otro (los avisos del doctor salen por
 * el de la doctora hacia el 324, 29/12) no es un paciente: ningún bot lo contesta.
 */
export async function lineaDeEsteNumero(telefono: string | null | undefined): Promise<Linea | null> {
  const digitos = (n: string | null | undefined) => (n ?? '').replace(/\D/g, '').slice(-10);
  const suyo = digitos(telefono);
  if (suyo.length < 10) return null;
  const todas = (await lineas()).filter((l) => l.phoneId);
  if (todas.length < 2) return null;
  const deOtro = todas.find((l) => !l.esDeLaDoctora && digitos(l.numero) === suyo);
  if (deOtro) return deOtro;
  const doctora = todas.find((l) => l.esDeLaDoctora);
  if (!doctora) return null;
  /* El de Vercel se pregunta a Meta: `CLINIC_WHATSAPP` puede decir otro. */
  const real =
    doctora.phoneId === env.WHATSAPP_PHONE_NUMBER_ID
      ? await numeroDelCentroEnMeta().catch(() => null)
      : doctora.numero;
  return digitos(real) === suyo ? doctora : null;
}

/** El médico de una cita: el del tratamiento, y si no tiene, la doctora. */
export async function medicoDeLaCita(citaId: string | null | undefined): Promise<string | null> {
  if (!citaId) return null;
  const cita = await prisma.appointment
    .findUnique({ where: { id: citaId }, select: { service: { select: { professionalId: true } } } })
    .catch(() => null);
  return cita?.service?.professionalId ?? null;
}

/** La línea del médico de la cita. */
export async function lineaDeLaCita(citaId: string | null | undefined): Promise<Linea> {
  return lineaDelMedico(await medicoDeLaCita(citaId));
}

/** Corre `fn` por la línea del médico de la cita. */
export async function enLaLineaDeLaCita<T>(citaId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  return enLaLineaDelMedico(await medicoDeLaCita(citaId), fn);
}

/**
 * El filtro de conversación de la línea fijada.
 *
 * Con un solo número devuelve `{}`: la tabla se lee igual que siempre. Con dos,
 * la conversación de un paciente con la doctora y la suya con el doctor son
 * dos chats distintos —como en el celular— y no se mezclan: ni en lo que lee
 * el bot, ni en lo que espera respuesta, ni en el panel.
 *
 * La de la doctora se filtra por «no es de otro médico» y no por su número:
 * las filas de antes de las líneas, o guardadas sin número, son suyas.
 */
export async function filtroDeLinea(): Promise<{ toPhoneId?: string | { notIn: string[] } }> {
  const l = almacen.getStore();
  if (!l || !l.phoneId) return {};
  return filtroDeLaLinea(l);
}

/** El mismo filtro, para una línea dada (el panel no corre dentro de una). */
export async function filtroDeLaLinea(l: Linea): Promise<{ toPhoneId?: string | { notIn: string[] } }> {
  const todas = await lineas();
  if (todas.filter((x) => x.phoneId).length < 2) return {};
  if (!l.esDeLaDoctora) return { toPhoneId: l.phoneId };
  return { toPhoneId: { notIn: todas.filter((x) => !x.esDeLaDoctora && x.phoneId).map((x) => x.phoneId) } };
}

/** Los números de los otros médicos (no la doctora): para separar conversaciones en SQL. */
export async function phoneIdsDeOtrosMedicos(): Promise<string[]> {
  return (await lineas()).filter((x) => !x.esDeLaDoctora && x.phoneId).map((x) => x.phoneId);
}

/**
 * LA CLAVE DE UNA CONVERSACIÓN DEL PANEL, con su línea (26/12).
 *
 * El panel identifica cada chat por el número del paciente. Con dos líneas, el
 * mismo paciente puede tener un chat con la doctora y otro con el doctor: el
 * del doctor lleva su línea pegada («573001112233~<id del número>»). El de la
 * doctora sigue siendo el número a secas, así que los enlaces de siempre
 * siguen abriendo lo mismo.
 */
export const SEPARADOR_DE_LINEA = '~';

export function partirClave(compuesta: string): { clave: string; linea: string | null } {
  const i = compuesta.indexOf(SEPARADOR_DE_LINEA);
  return i < 0 ? { clave: compuesta, linea: null } : { clave: compuesta.slice(0, i), linea: compuesta.slice(i + 1) || null };
}

export function claveConLinea(clave: string, linea: string | null | undefined): string {
  return linea ? `${clave}${SEPARADOR_DE_LINEA}${linea}` : clave;
}

/**
 * Corre lo del panel dentro de la línea de la conversación. Una línea que no es
 * de otro médico (o ninguna) es la de la doctora: nunca se le escribe a un
 * paciente por un número que no aparece en la configuración.
 */
export async function enLaLineaDeLaConversacion<T>(compuesta: string, fn: (clave: string) => Promise<T>): Promise<T> {
  const { clave, linea } = partirClave(compuesta);
  const otras = await phoneIdsDeOtrosMedicos();
  if (linea && otras.includes(linea)) return conLinea(await lineaDelPhoneId(linea), () => fn(clave));
  const anterior = await escribioAlNumeroAnterior(clave);
  if (anterior) return conLinea(await lineaDelPhoneId(anterior), () => fn(clave));
  if (!(await hayVariasLineas())) return fn(clave);
  return conLinea(await lineaDelPhoneId(''), () => fn(clave));
}

/**
 * EL NÚMERO ANTERIOR DE LA DOCTORA. Cuando conecta otro (el 318 en lugar del
 * 314), quien le escribió al de antes tiene la ventana de 24 horas abierta con
 * ESE número: por el nuevo, Meta rechaza el texto suelto. Se le contesta por
 * donde escribió. Nulo si no cambió de número.
 */
export async function numeroAnteriorDeLaDoctora(): Promise<string | null> {
  const deVercel = env.WHATSAPP_PHONE_NUMBER_ID;
  if (!deVercel) return null;
  const suya = (await medicoPorDefecto().catch(() => null))?.whatsappPhoneId;
  return suya && suya !== deVercel ? deVercel : null;
}

async function escribioAlNumeroAnterior(clave: string): Promise<string | null> {
  const anterior = await numeroAnteriorDeLaDoctora();
  if (!anterior) return null;
  const otras = await phoneIdsDeOtrosMedicos();
  const ultimo = await prisma.whatsappMessage.findFirst({
    where: {
      fromPhone: clave,
      toPhoneId: { notIn: otras },
      sentAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
      kind: { notIn: clasesNuestras() },
    },
    orderBy: { sentAt: 'desc' },
    select: { toPhoneId: true },
  });
  return ultimo?.toPhoneId === anterior ? anterior : null;
}

/**
 * Lo que dice el bot, dicho para la línea.
 *
 * El bot nació con la doctora y lo dice en cien frases fijas («ya se la pasé a
 * la doctora»). En la línea del doctor esas frases se dicen de él: se cambia
 * el texto ya armado y no cada frase, para que una frase nueva no se quede
 * diciendo «doctora» en el chat del doctor. Lo que escribe una persona del
 * centro NO pasa por aquí: si recepción nombra a la doctora, es a propósito.
 */
export function paraLaLinea(texto: string): string {
  if (!esLineaDeOtroMedico() || !texto) return texto;
  return texto
    .replace(/\b([Aa]) la doctora\b/g, (_, a: string) => `${a === 'A' ? 'Al' : 'al'} doctor`)
    .replace(/\b([Dd])e la doctora\b/g, (_, d: string) => `${d === 'D' ? 'Del' : 'del'} doctor`)
    .replace(/\b([Ll])a doctora\b/g, (_, l: string) => `${l === 'L' ? 'El' : 'el'} doctor`)
    .replace(/\b([Dd])octora\b/g, (_, d: string) => `${d}octor`)
    .replace(/\bDra\.(?=\s)/g, 'Dr.');
}
