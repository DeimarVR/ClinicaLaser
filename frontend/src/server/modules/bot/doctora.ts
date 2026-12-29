import { phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { AppointmentStatus } from '@prisma/client';
import { env } from '@/server/config/env';
import { addDays, parseZonedDateTime, toZonedDateKey } from '@/server/lib/datetime';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { sendTemplate, sendText } from '@/server/services/whatsapp';
import { CLASE_DEL_AVISO_AL_EQUIPO, CLASE_DEL_EQUIPO, CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA } from '@/lib/conversacionWhatsapp';
import { fechaEnPalabras, horaEnPalabras } from '@/lib/mensajesCita';
import { laHaceLaDoctora } from '../agenda/quienAtiendeLaCita';
import type { MensajeEntrante } from '../whatsapp/webhook.service';
import { fechaDeLaFrase, hoyEnLaClinica, normalizar } from '../asistente/lenguaje';
import {
  abrirDiaDeLaDoctora,
  cerrarDiaDeLaDoctora,
  estaCerradoParaLaDoctora,
  marcarPorMover,
  marcasPorMover,
  porMoverDelDia,
  proximosDiasCerrados,
  quitarMarcaPorMover,
} from '../agenda/cierres';
import {
  anotarLoQueSeLeContesto,
  citaUnAviso,
  claveDeQuien,
  esDeLaDoctora,
  pacienteEsperando,
  puedeManejarLaAgenda,
} from './equipo';
import {
  atenderAgenda,
  borradorVigente,
  esDeAgendar,
  esOrdenClaraDeAgendar,
  olvidarBorrador,
  pideAgendar,
} from './agendaDeLaDoctora';

const log = createLogger('bot-doctora');

/**
 * La doctora cierra su agenda de un día escribiéndole al bot.
 *
 * «Cierra el sábado 17, voy de viaje». El bot le enseña qué citas de ese día
 * son SUYAS (lo que solo hace ella: ver `quienAtiende`) y cuáles siguen con la
 * auxiliar, y espera su «sí». Con el sí:
 *
 *   1. el día queda cerrado para sus servicios —nadie se los puede agendar, ni
 *      el bot, ni la web, ni el panel— y abierto para lo de la auxiliar;
 *   2. a cada paciente de una cita suya se le escribe pidiéndole que escoja
 *      otro día. NO se le mueve sola: escoge él, hablando con el bot;
 *   3. la cita queda marcada «por mover» hasta que el paciente la mueva o la
 *      cancele, y mientras tanto no le llega el recordatorio del día cerrado.
 *
 * Se lee con reglas y no con la IA a propósito: son cuatro órdenes, la fecha ya
 * la entiende `fechaDeLaFrase` —la misma del asistente del panel—, y cerrar
 * una agenda no puede depender de que el modelo de turno esté de buenas. Lo
 * peligroso va siempre con confirmación.
 */

/**
 * La pregunta que espera un «sí», UNA POR PERSONA (26/10: el equipo también
 * maneja la agenda): el «sí» de uno no confirma lo que preguntó otro.
 */
const claveDeLaOrden = (quien: string) => `doctora:orden:${quien}`;
/** Cuánto vale un «sí» después de la pregunta. Pasado esto, se pregunta de nuevo. */
const VIDA_DE_LA_ORDEN_MS = 30 * 60_000;

type Accion = 'cerrar' | 'abrir' | 'ver' | 'si' | 'no' | 'aclarar';

export interface Orden {
  accion: Accion;
  dia: string | null;
  motivo: string | null;
  /** Nombró dos días sueltos («el lunes, vuelvo el 19»): se pregunta cuál. */
  variasFechas?: boolean;
  /** Un RANGO («del 17 al 26»): todos los días, en orden. `dia` es el primero. */
  dias?: string[];
  /** El rango pasa del tope (`MAX_DIAS_DEL_RANGO`): se le pide partirlo. */
  rangoLargo?: boolean;
}

interface OrdenGuardada {
  accion: 'cerrar' | 'abrir';
  dia: string;
  /** Si fue un rango. Las órdenes guardadas antes de los rangos no lo traen. */
  dias?: string[];
  motivo: string | null;
  creado: number;
}

/** Los días de una orden guardada: el rango, o el día solo. */
const diasDe = (o: { dia: string; dias?: string[] }) => (o.dias?.length ? o.dias : [o.dia]);

/* ------------------------------------------------------------------ *
 * Leer lo que escribió
 *
 * ESTRICTO A PROPÓSITO. Desde su número también le contesta a pacientes
 * («dígale que estoy ocupada, la llamo mañana»), y una lectura floja convertía
 * esas respuestas en órdenes: se probó que «sí puedo atenderla el martes»
 * reabría un día cerrado. Así que una orden es SOLO un mensaje que EMPIEZA con
 * el verbo —«cierra…», «abre…»— o que pregunta qué días tiene cerrados. Todo
 * lo demás sigue el camino de siempre (`equipo.ts`): se le pasa al paciente.
 * ------------------------------------------------------------------ */

/** Saludos y muletillas que pueden ir antes del verbo. */
const DE_RELLENO = /^(?:(?:hola|buenas|buenos dias|buenas tardes|buenas noches|doctora|bot|por favor|porfa|porfavor|oye|ok|bueno|listo)\b[\s,.!:]*)+/;
const HABLA_DE_OTRO =
  /\b(digale|dile|diganle|avisele|avisale|preguntele|preguntale|expliquele|el paciente|la paciente|al paciente|a la paciente|que me (llame|escriba)|que la llamo|lo llamo|la llamo)\b/;

const EMPIEZA_CERRANDO = /^(cierr[aeo]\w*|cerr[ae]r?\b|cerra\b|bloque[ae]\w*)/;
/*
 * EL VERBO EN MEDIO DE LA FRASE, si habla de la AGENDA o da un rango.
 *
 * Pasó el 17/10: «Hola agenda. La agenda de 17 al 26 de octubre se cierra
 * para médico». No empezaba por «cierra», así que no era orden, y el bot le
 * contestó que no había pacientes esperando. Escribir así es natural, y el
 * riesgo es bajo: nada se cierra sin su «sí». Lo que se sigue exigiendo es que
 * hable de la agenda (o dé un rango de días): «el martes cierra temprano el
 * centro», dicho a un paciente, no es una orden. Y «cerrado/cerrada» no
 * cuentan: describen, no piden.
 */
const CIERRA_EN_MEDIO = /\b(cierr[aeo]n?|cierr[ae]l[ao]s?|cerrar(?:l[ao]s?)?|bloque[ae]n?|bloquear(?:l[ao]s?)?)\b/;
const ABRE_EN_MEDIO = /\b(abr[ae]n?|abr[ae]l[ao]s?|abrir(?:l[ao]s?)?|reabr\w*|desbloque\w*)\b/;
const HABLA_DE_LA_AGENDA = /\bagenda\b/;
const LO_NIEGA = /\bno\s+(?:me\s+|la\s+|lo\s+|las\s+|los\s+)?(?:cierr|cerr|bloque|abr)/;
/*
 * Una ACLARACIÓN mientras espera su sí: «tengo capacitación», «recuerda que
 * es solo la agenda de médico». Pasó el 17/10 justo después del cierre. No es
 * un sí ni un no, y tampoco es para un paciente: se le contesta y se le vuelve
 * a preguntar, en vez de decirle que no hay pacientes esperando.
 */
const ACLARA = /\b(solo|solamente|unicamente)\b.*\b(agenda|medic[oa]|doctora|mi[ao]s?|lo mio)\b/;
const EMPIEZA_ABRIENDO = /^(abr[ae]\b|abrir\b|abrel[oa]\b|reabr\w*|desbloque\w*|vuelv[ae] a abrir)/;
const PIDE_VER =
  /\b(que|cuales)\s+dias?\b.*\b(cerrad|bloquead)|\bdias?\s+(cerrados|bloqueados)\b|\b(tengo|hay)\s+(algo|algun dia)\s+cerrad|^(pero\s+)?(si\s+)?(ya\s+)?(esta|estan|quedo|quedaron)\s+(cerrad|bloquead)\w*\W*$|\bcomo\s+(quedo|esta)\s+(mi\s+)?agenda\b/;

const ES_SI =
  /^(si+|dale|de una|confirmo|confirmado|hagale|hagalo|hazlo|listo|ok|okay|claro|correcto|de acuerdo|perfecto|cierr[ae]lo|abr[ae]lo)\b/;
const ES_NO = /^(no\b|nop\b|mejor no|cancela\w*|olvida\w*|deja\w* asi|nada)/;

function motivoDe(t: string): string | null {
  if (/\bviaj/.test(t)) return 'viaje';
  if (/\b(congreso|curso|capacitacion)/.test(t)) return 'congreso o curso';
  if (/\b(enferm|incapacid|cita medica)/.test(t)) return 'salud';
  if (/\b(ocupad|compromiso|diligencia|cirugia)/.test(t)) return 'ocupación';
  return null;
}

const DIAS_DE_LA_SEMANA = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** Hasta cuántos días se cierran de una vez. Más que eso suele ser un error de dedo. */
export const MAX_DIAS_DEL_RANGO = 31;
const DIA_DE_LA_SEMANA = /\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo)s?\b/g;
const MES = '(?:ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-z]*';

/** Los números de día que nombra: «el 17», «sábado 17», «17 de octubre», «17/10». No «a las 5» ni «3 días». */
function numerosDeDia(t: string): string[] {
  const hallados = new Set<string>();
  const patrones = [
    /\b(?:el|dia|del|al|y|hasta|lunes|martes|miercoles|jueves|viernes|sabado|domingo)\s+(\d{1,2})\b(?!\s*(?::|am\b|pm\b|h\b|horas?\b|dias?\b|semanas?\b|meses?\b|%))/g,
    new RegExp(`\\b(\\d{1,2})\\s*(?:de\\s+)?${MES}\\b`, 'g'),
    /\b(\d{1,2})[/-]\d{1,2}\b/g,
  ];
  for (const patron of patrones) for (const m of t.matchAll(patron)) hallados.add(String(Number(m[1])));
  return [...hallados];
}

/**
 * La fecha de la orden, y si nombró más de una.
 *
 * Cuando dice el NÚMERO del día manda el número: `fechaDeLaFrase` lee primero
 * el día de la semana, y «el sábado 17» dicho un sábado 10 daba HOY. Y si
 * nombra DOS días —«del 17 al 19», «cierra el lunes, vuelvo el 19»,
 * «el viernes, el lunes sí vengo»— no se adivina cuál: se pregunta.
 */
export function fechaDeLaOrden(texto: string, ahora = new Date()): { dia: string | null; varias: boolean } {
  const t = normalizar(texto);
  if (/\b\d{4}-\d{2}-\d{2}\b/.test(t)) {
    return { dia: fechaDeLaFrase(t, ahora), varias: (t.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? []).length > 1 };
  }
  const numeros = numerosDeDia(t);
  const semana = [...new Set([...t.matchAll(DIA_DE_LA_SEMANA)].map((m) => m[1]))];
  const juntos = new RegExp(`\\b(${DIAS_DE_LA_SEMANA.join('|')})s?,?\\s+(?:el\\s+)?\\d{1,2}\\b`).test(t);
  const varias =
    numeros.length > 1 || semana.length > 1 || (numeros.length === 1 && semana.length === 1 && !juntos);
  if (numeros.length) {
    return { dia: fechaDeLaFrase(t.replace(DIA_DE_LA_SEMANA, ' '), ahora), varias };
  }
  return { dia: fechaDeLaFrase(t, ahora), varias };
}

/**
 * UN RANGO DE DÍAS: «del 17 al 26», «17 al 26 de octubre», «desde el 17 hasta
 * el 26», «entre el 30 de octubre y el 2 de noviembre». Todos los días, en
 * orden y con el primero incluido. `null` si no hay rango; `largo` si pasa del
 * tope.
 *
 * Sin «entre», «el 17 y el 19» NO es rango: son dos días sueltos, y esos se
 * siguen preguntando.
 */
export function rangoDeLaOrden(
  texto: string,
  ahora = new Date(),
): { dias: string[]; largo: false } | { dias: null; largo: true } | null {
  const t = normalizar(texto);
  const nombreDelDia = '(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)';
  const semana = `(?:${nombreDelDia}\\s+)?`;
  /*
   * El día de la semana también DESPUÉS del número (2/11): «desde el 4
   * miércoles hasta el 10 martes de noviembre». Y «a» como «al»: «cierra
   * agenda 4 a 10 de noviembre» se leía como el 10 solo.
   */
  const trasElNumero = `(?:\\s+${nombreDelDia})?`;
  /* «de 2 a 5 pm» son horas, no días. */
  const noEsHora = '(?!\\s*(?::|h\\b|hrs?\\b|am\\b|pm\\b|a\\.?\\s?m|p\\.?\\s?m|de\\s+la\\s+(?:manana|tarde|noche)))';
  const mes = `(?:\\s+(?:de\\s+)?(${MES}))?`;
  const conectores = [
    `\\b(?:del?|desde(?:\\s+el)?|el)?\\s*${semana}(\\d{1,2})${trasElNumero}${mes}\\s+(?:al?|hasta(?:\\s+el)?)\\s+${semana}(\\d{1,2})${noEsHora}${trasElNumero}${mes}\\b`,
    `\\bentre\\s+(?:el\\s+)?${semana}(\\d{1,2})${trasElNumero}${mes}\\s+y\\s+(?:el\\s+)?${semana}(\\d{1,2})${trasElNumero}${mes}\\b`,
  ];
  let m: RegExpMatchArray | null = null;
  for (const c of conectores) {
    m = t.match(new RegExp(c));
    if (m) break;
  }
  if (!m) return null;
  const [, d1Txt, mes1, d2Txt, mes2] = m;
  const d1 = Number(d1Txt);
  const d2 = Number(d2Txt);
  if (d1 < 1 || d1 > 31 || d2 < 1 || d2 > 31) return null;

  const numMes = (x: string | undefined) => (x ? MESES.indexOf(x.slice(0, 3).replace('set', 'sep')) + 1 : 0);
  // «del 17 al 26 de octubre»: el mes del final vale para el principio si no se cruzan.
  const mesDelInicio = mes1 ?? (mes2 && d1 <= d2 ? mes2 : undefined);
  const hoy = hoyEnLaClinica(ahora);
  const diaDeHoy = Number(hoy.slice(8, 10));
  let inicio: string | null;
  if (!mesDelInicio && !mes2 && d1 <= d2 && d1 < diaDeHoy && d2 >= diaDeHoy) {
    /*
     * «Cierra del 17 al 26» dicho el 20: es ESTE mes, aunque el 17 ya pasó (lo
     * pasado se descarta después). Antes «el 17» se iba al mes siguiente y se
     * cerraba noviembre (revisión del 20/10).
     */
    inicio = `${hoy.slice(0, 8)}${String(d1).padStart(2, '0')}`;
  } else {
    inicio = fechaDeLaFrase(mesDelInicio ? `${d1} de ${mesDelInicio}` : `el ${d1}`, ahora);
    /*
     * «Del 28 de diciembre al 3 de enero» dicho el 2 de enero: el 28 es el de
     * hace unos días, no el del año que viene.
     */
    if (inicio && mesDelInicio) {
      const antes = `${Number(inicio.slice(0, 4)) - 1}${inicio.slice(4)}`;
      const diasAtras = (Date.parse(`${hoy}T12:00:00Z`) - Date.parse(`${antes}T12:00:00Z`)) / 86_400_000;
      if (diasAtras >= 0 && diasAtras <= MAX_DIAS_DEL_RANGO) inicio = antes;
    }
  }
  if (!inicio) return null;

  const dias: string[] = [];
  let dia = inicio;
  for (let i = 0; i < 62; i += 1) {
    dias.push(dia);
    const [, mm, dd] = dia.split('-').map(Number);
    if (dd === d2 && (!mes2 || mm === numMes(mes2))) {
      return dias.length > MAX_DIAS_DEL_RANGO ? { dias: null, largo: true } : { dias, largo: false };
    }
    dia = toZonedDateKey(addDays(parseZonedDateTime(dia, '12:00', env.CLINIC_TIMEZONE), 1), env.CLINIC_TIMEZONE);
  }
  return null;
}

/** El día de la semana que nombró, si nombró uno (0 = domingo). */
export function diaDeLaSemanaDicho(texto: string): number | null {
  const encontrado = normalizar(texto).match(/\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)s?\b/);
  return encontrado ? DIAS_DE_LA_SEMANA.indexOf(encontrado[1]) : null;
}

/**
 * Lo que pide el mensaje, o null si no es una orden de agenda.
 *
 * `hayPregunta`: si hay una pregunta suya esperando un sí o un no. Sin ella, un
 * «sí» o un «no» no son órdenes.
 */
export function leerOrden(
  texto: string,
  ahora = new Date(),
  hayPregunta = false,
  /** Lo que se le preguntó (cerrar o abrir), para entender una corrección de fechas. */
  accionPendiente?: 'cerrar' | 'abrir',
): Orden | null {
  const t = normalizar(texto).replace(DE_RELLENO, '').trim();
  if (!t) return null;
  if (PIDE_VER.test(t)) return { accion: 'ver', dia: null, motivo: null };

  const conFecha = /\d/.test(t) || /\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo|hoy|manana)\b/.test(t);
  if (hayPregunta && !conFecha) {
    if (ES_NO.test(t) || /\bno\s+(lo\s+)?(cierr|abr)/.test(t)) return { accion: 'no', dia: null, motivo: null };
    if (ES_SI.test(t)) return { accion: 'si', dia: null, motivo: null };
  }

  if (HABLA_DE_OTRO.test(t)) return null;

  const rango = rangoDeLaOrden(t, ahora);
  const conRango = (accion: 'cerrar' | 'abrir'): Orden => {
    if (rango?.largo) return { accion, dia: null, motivo: null, rangoLargo: true };
    if (rango) {
      return { accion, dia: rango.dias[0], dias: rango.dias, motivo: accion === 'cerrar' ? motivoDe(t) : null };
    }
    const { dia, varias } = fechaDeLaOrden(t, ahora);
    return { accion, dia, motivo: accion === 'cerrar' ? motivoDe(t) : null, variasFechas: varias };
  };

  if (EMPIEZA_ABRIENDO.test(t)) return conRango('abrir');
  if (EMPIEZA_CERRANDO.test(t)) return conRango('cerrar');

  const deLaAgenda = HABLA_DE_LA_AGENDA.test(t) || Boolean(rango);
  if (deLaAgenda && !LO_NIEGA.test(t)) {
    if (CIERRA_EN_MEDIO.test(t)) return conRango('cerrar');
    if (ABRE_EN_MEDIO.test(t)) return conRango('abrir');
  }

  /*
   * UNA CORRECCIÓN DE FECHAS mientras espera su sí (2/11): se le preguntó por
   * el 10 y contestó «Si estás tomando los de doctora desde el 4 miércoles
   * hasta el 10 martes de noviembre». Eso no es un sí al 10: es el rango que
   * quería. Se le vuelve a preguntar con las fechas nuevas.
   */
  if (hayPregunta && accionPendiente && rango && !LO_NIEGA.test(t)) return conRango(accionPendiente);

  if (hayPregunta && (motivoDe(t) || ACLARA.test(t))) {
    return { accion: 'aclarar', dia: null, motivo: motivoDe(t) };
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Enrutar
 * ------------------------------------------------------------------ */

async function ordenGuardada(quien: string): Promise<{ orden: OrdenGuardada; valor: string; vencida: boolean } | null> {
  const fila = await prisma.setting.findUnique({ where: { key: claveDeLaOrden(quien) } });
  if (!fila) return null;
  try {
    const orden = JSON.parse(fila.value) as OrdenGuardada;
    return { orden, valor: fila.value, vencida: Date.now() - orden.creado > VIDA_DE_LA_ORDEN_MS };
  } catch {
    return null;
  }
}

/**
 * ¿Este mensaje es una orden de agenda de la doctora?
 *
 * Solo si viene de SU teléfono (no de un BSUID), no responde a un aviso de un
 * paciente (eso es contestarle al paciente: lo lleva `equipo.ts`), y es una
 * orden de verdad. Un «sí» o un «no» cuentan si hay una pregunta suya guardada,
 * aunque haya vencido: así un «sí» tardío no acaba reenviado a un paciente.
 */
export async function esOrdenDeLaDoctora(m: MensajeEntrante): Promise<boolean> {
  if (!puedeManejarLaAgenda(m.fromPhone, m.fromUserId)) return false;
  if (await citaUnAviso(m).catch(() => false)) return false;
  const quien = claveDeQuien(m.fromPhone);
  const guardada = await ordenGuardada(quien).catch(() => null);
  if (leerOrden(m.body ?? '', new Date(), Boolean(guardada), guardada?.orden.accion)) return true;
  /* Agendar una cita desde su WhatsApp (24/10). Ver `agendaDeLaDoctora.ts`. */
  return esDeAgendar(m.body ?? '', quien).catch(() => false);
}

/** Cerrar, abrir o ver: lo que manda sobre un borrador de cita a medias. */
function esOrdenDeCierre(orden: Orden | null): boolean {
  return Boolean(orden && (orden.accion === 'cerrar' || orden.accion === 'abrir' || orden.accion === 'ver'));
}

/* ------------------------------------------------------------------ *
 * Las citas del día
 * ------------------------------------------------------------------ */

interface CitaDelDia {
  id: string;
  patientId: string | null;
  startsAt: Date;
  contactName: string;
  contactPhone: string;
  manageToken: string;
  message: string | null;
  servicio: string;
}

async function citasDelDia(dia: string): Promise<CitaDelDia[]> {
  const desde = parseZonedDateTime(dia, '00:00', env.CLINIC_TIMEZONE);
  const filas = await prisma.appointment.findMany({
    where: {
      startsAt: { gte: desde, lt: addDays(desde, 1) },
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
      /* Solo las suyas: las del doctor no se mueven porque ella cierre su día (29/12). */
      service: { OR: [{ professionalId: null }, { professional: { isDefault: true } }] },
    },
    orderBy: { startsAt: 'asc' },
    select: {
      id: true,
      patientId: true,
      startsAt: true,
      contactName: true,
      contactPhone: true,
      manageToken: true,
      message: true,
      service: { select: { name: true } },
    },
  });
  return filas.map(({ service, ...resto }) => ({ ...resto, servicio: service.name }));
}

/**
 * Las de la doctora (las que se mueven, si no han pasado ya) y las que siguen
 * con la auxiliar o enfermería. El control de trasplante se decide cita por
 * cita, por los días desde la operación (ver `laHaceLaDoctora`).
 */
async function separar(citas: CitaDelDia[]): Promise<{ deElla: CitaDelDia[]; quedan: CitaDelDia[] }> {
  const ahora = Date.now();
  const deElla: CitaDelDia[] = [];
  const quedan: CitaDelDia[] = [];
  for (const c of citas) {
    const suya = await laHaceLaDoctora({
      servicio: c.servicio,
      startsAt: c.startsAt,
      patientId: c.patientId,
      telefono: c.contactPhone,
    });
    if (!suya) quedan.push(c);
    else if (c.startsAt.getTime() > ahora) deElla.push(c);
  }
  return { deElla, quedan };
}

/** «sábado 17 de octubre». */
function elDia(dia: string): string {
  return fechaEnPalabras(parseZonedDateTime(dia, '12:00', env.CLINIC_TIMEZONE), env.CLINIC_TIMEZONE).split(
    ' a las ',
  )[0];
}

function primerNombre(nombre: string): string {
  const primero = nombre.trim().split(/\s+/)[0] ?? '';
  return primero ? primero[0].toUpperCase() + primero.slice(1).toLowerCase() : '';
}

function lineaDe(c: CitaDelDia): string {
  return `• ${horaEnPalabras(c.startsAt, env.CLINIC_TIMEZONE)} ${c.servicio} (${c.contactName.trim()})`;
}

/* ------------------------------------------------------------------ *
 * Avisar al paciente
 * ------------------------------------------------------------------ */

/**
 * El mensaje al paciente. La excusa es general a propósito —«un ajuste
 * imprevisto en la agenda de la doctora»—: es verdad, no expone la vida de
 * nadie, y no invita a discutir el motivo. Lo que sí deja claro es que la cita
 * no se pierde y que escoge él.
 */
export function textoParaElPaciente(nombre: string, servicio: string, cuando: string): string {
  const saludo = primerNombre(nombre) ? `Hola ${primerNombre(nombre)}` : 'Hola';
  return (
    `${saludo}, le saludamos de ${env.CLINIC_NAME}. Por un ajuste imprevisto en la agenda de la ` +
    `doctora, su cita de ${servicio} del ${cuando} debe pasarse a otro día. Le ofrecemos ` +
    'disculpas por el cambio. Por favor respóndanos por este chat qué día y hora le quedan mejor ' +
    'y con gusto se la reagendamos.'
  );
}

/**
 * ¿Escribió en las últimas 24 horas? Sin plantilla, es la única forma de que
 * Meta entregue un texto libre. Y hay que mirarlo ANTES: Meta acepta el envío
 * y lo rechaza después, por un webhook de estado que aquí no se escucha, así
 * que «salió» no quiere decir «le llegó».
 */
async function ventanaAbierta(telefono: string): Promise<boolean> {
  const fila = await prisma.whatsappMessage.findFirst({
    where: {
      fromPhone: telefono,
      kind: { notIn: [CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_DEL_EQUIPO, CLASE_DEL_AVISO_AL_EQUIPO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA] },
      sentAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
    },
    select: { wamid: true },
  });
  return Boolean(fila);
}

/**
 * Un aviso por PACIENTE, aunque tenga dos citas suyas ese día. Devuelve si le
 * llegó y, si no, por qué. Nunca lanza: un número malo no puede dejar a medias
 * el aviso a los demás.
 */
async function avisarAlPaciente(citas: CitaDelDia[]): Promise<{ ok: true } | { ok: false; porque: string }> {
  const c = citas[0];
  const servicio = citas.map((x) => x.servicio).filter((v, i, a) => a.indexOf(v) === i).join(' y ');
  const cuando =
    citas.length === 1
      ? fechaEnPalabras(c.startsAt, env.CLINIC_TIMEZONE)
      : elDia(toZonedDateKey(c.startsAt, env.CLINIC_TIMEZONE));
  const texto = textoParaElPaciente(c.contactName, servicio, cuando);
  /*
   * La plantilla, AUNQUE NO ESTÉ LA VARIABLE (2/11). `cita_por_reprogramar`
   * está aprobada en Meta desde el 10/10, pero la variable nunca se puso en
   * Vercel: al cerrar del 4 al 10 de noviembre, a cuatro pacientes no se les
   * pudo escribir («falta la plantilla aprobada»). Se usa su nombre de serie,
   * y si ni así sale, la de respuesta del centro.
   */
  const plantilla = env.WHATSAPP_TEMPLATE_CITA_POR_MOVER || 'cita_por_reprogramar';
  const nombre = primerNombre(c.contactName) || 'paciente';
  try {
    // Dentro de sus 24 h, texto libre (no se paga); fuera, la plantilla.
    let envio = (await ventanaAbierta(c.contactPhone))
      ? await sendText(c.contactPhone, texto)
      : await sendTemplate(c.contactPhone, plantilla, [nombre, servicio, cuando]);
    if (!envio.sent && env.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO) {
      envio = await sendTemplate(c.contactPhone, env.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO, [
        nombre,
        `por un ajuste en la agenda de la doctora, su cita de ${servicio} del ${cuando} debe pasarse a otro día. ` +
          'Le ofrecemos disculpas. Por favor respóndanos qué día y hora le quedan mejor y con gusto se la reagendamos.',
      ]);
    }
    if (!envio.sent) {
      log.warn('no salió el aviso de cita por mover', { cita: c.id, razon: envio.reason.slice(0, 120) });
      return { ok: false, porque: 'WhatsApp no lo entregó' };
    }

    /*
     * Queda en la conversación con la cita colgada: así el panel lo enseña, y
     * cuando el paciente conteste «el martes», el bot sabe de qué cita habla.
     * Con la clase del recordatorio, que es lo que es: un aviso nuestro
     * automático que no reabre la ventana ni calla al bot.
     */
    const ahora = new Date();
    for (const [i, x] of citas.entries()) {
      await prisma.whatsappMessage
        .create({
          data: {
            wamid: i === 0 && envio.messageId ? envio.messageId : `por-mover.${x.id}.${ahora.getTime()}`,
            fromPhone: c.contactPhone,
            fromUserId: null,
            toPhoneId: phoneIdActual(),
            kind: CLASE_DEL_RECORDATORIO,
            body: null,
            replyText: texto,
            sentAt: ahora,
            handledAt: ahora,
            needsHuman: false,
            appointmentId: x.id,
            raw: { origen: 'cierre-doctora', citaId: x.id },
          },
        })
        .catch((fallo) =>
          log.warn('el aviso salió pero no se guardó en la conversación', { detalle: String(fallo).slice(0, 150) }),
        );
    }
    return { ok: true };
  } catch (fallo) {
    log.warn('no se pudo avisar a un paciente de cita por mover', { cita: c.id, detalle: String(fallo).slice(0, 150) });
    return { ok: false, porque: 'el número no es válido o falló el envío' };
  }
}

/* ------------------------------------------------------------------ *
 * Las órdenes
 * ------------------------------------------------------------------ */

export interface ResultadoDelCierre {
  avisados: CitaDelDia[];
  sinAviso: Array<CitaDelDia & { porque: string }>;
  quedan: CitaDelDia[];
}

async function anotar(c: CitaDelDia, nota: string): Promise<void> {
  await prisma.appointment
    .update({ where: { id: c.id }, data: { message: `${c.message ?? ''}\n${nota}`.trim() } })
    .catch(() => {});
}

/**
 * Cierra el día y avisa. Exportado para las pruebas.
 *
 * Se puede repetir: lo que ya se avisó no se vuelve a avisar, y lo que no se
 * pudo avisar se reintenta. Por eso volver a cerrar un día ya cerrado es la
 * forma de reintentar.
 */
export async function cerrarElDia(dia: string, motivo: string | null): Promise<ResultadoDelCierre> {
  await cerrarDiaDeLaDoctora(dia, motivo);

  const { deElla, quedan } = await separar(await citasDelDia(dia));
  const marcas = await marcasPorMover(deElla.map((c) => c.id));

  const avisados: CitaDelDia[] = [];
  const sinAviso: ResultadoDelCierre['sinAviso'] = [];
  const porPaciente = new Map<string, CitaDelDia[]>();
  for (const c of deElla) {
    if (marcas.get(c.id)?.avisado !== false && marcas.has(c.id)) {
      avisados.push(c);
      continue;
    }
    const lista = porPaciente.get(c.contactPhone) ?? [];
    lista.push(c);
    porPaciente.set(c.contactPhone, lista);
  }

  for (const citas of porPaciente.values()) {
    const resultado = await avisarAlPaciente(citas);
    for (const c of citas) {
      /*
       * Marcada SIEMPRE, le haya llegado o no: sin la marca le saldría el
       * recordatorio de un día en que la doctora no está. Lo que cambia es la
       * nota, para que recepción sepa si hay que llamarlo.
       */
      await marcarPorMover(c.id, dia, resultado.ok).catch(() => {});
      if (resultado.ok) {
        await anotar(c, `[Agenda] La doctora cerró el ${elDia(dia)}: se le pidió al paciente escoger otro día.`);
        avisados.push(c);
      } else {
        if (!marcas.has(c.id)) {
          await anotar(
            c,
            `[Agenda] La doctora cerró el ${elDia(dia)} y NO se le pudo avisar por WhatsApp (${resultado.porque}): hay que llamarlo.`,
          );
        }
        sinAviso.push({ ...c, porque: resultado.porque });
      }
    }
  }
  log.info('la doctora cerró un día', { dia, avisados: avisados.length, sinAviso: sinAviso.length });
  return { avisados, sinAviso, quedan };
}

function textoDelResultado(dia: string, r: ResultadoDelCierre): string {
  const partes = [`Listo, cerré su agenda del ${elDia(dia)}. Nadie podrá agendarle servicios suyos ese día.`];
  if (r.avisados.length) {
    partes.push(
      (r.avisados.length === 1
        ? 'Este paciente ya tiene el aviso para escoger otro día; el bot le ayuda a reagendar:\n'
        : `Estos ${r.avisados.length} pacientes ya tienen el aviso para escoger otro día; el bot les ` +
          'ayuda a reagendar:\n') + r.avisados.map(lineaDe).join('\n'),
    );
  }
  if (r.sinAviso.length) {
    partes.push(
      (r.sinAviso.length === 1 ? 'A este NO le pude escribir. Toca llamarlo:\n' : 'A estos NO les pude escribir. Toca llamarlos:\n') +
        r.sinAviso.map((c) => `${lineaDe(c)} · +${c.contactPhone} (${c.porque})`).join('\n') +
        '\n\nSi quiere que lo intente otra vez más tarde, escríbame de nuevo «cierra el …» con el mismo día.',
    );
  }
  if (r.quedan.length) {
    partes.push('Siguen igual con la auxiliar o enfermería:\n' + r.quedan.map(lineaDe).join('\n'));
  }
  if (!r.avisados.length && !r.sinAviso.length) partes.push('Ese día no tenía citas suyas.');
  return partes.join('\n\n');
}

async function guardarPregunta(
  quien: string,
  accion: 'cerrar' | 'abrir',
  dia: string,
  motivo: string | null,
  dias?: string[],
): Promise<void> {
  const value = JSON.stringify({
    accion,
    dia,
    ...(dias && dias.length > 1 ? { dias } : {}),
    motivo,
    creado: Date.now(),
  } satisfies OrdenGuardada);
  const key = claveDeLaOrden(quien);
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

async function preguntarCierre(quien: string, dia: string, motivo: string | null): Promise<string> {
  const { deElla, quedan } = await separar(await citasDelDia(dia));

  if (await estaCerradoParaLaDoctora(dia)) {
    const marcas = await marcasPorMover(deElla.map((c) => c.id));
    const pendientes = deElla.filter((c) => !marcas.has(c.id) || marcas.get(c.id)?.avisado === false);
    if (!pendientes.length) {
      return `Su agenda del ${elDia(dia)} ya está cerrada y todos sus pacientes de ese día tienen el aviso. Para abrirla: «abre el ${elDia(dia)}».`;
    }
    await guardarPregunta(quien, 'cerrar', dia, motivo);
    return (
      `Su agenda del ${elDia(dia)} ya está cerrada, pero ${pendientes.length === 1 ? 'a este paciente no le ha llegado' : `a estos ${pendientes.length} pacientes no les ha llegado`} el aviso:\n` +
      pendientes.map(lineaDe).join('\n') +
      '\n\n¿Lo intento otra vez? Responda SÍ o NO.'
    );
  }

  await guardarPregunta(quien, 'cerrar', dia, motivo);
  const partes = [`Para el ${elDia(dia)}:`];
  if (deElla.length) {
    partes.push(
      `Tiene ${deElla.length === 1 ? '1 cita suya' : `${deElla.length} citas suyas`}. A cada paciente ` +
        'le escribo para que escoja otro día:\n' +
        deElla.map(lineaDe).join('\n'),
    );
  } else {
    partes.push('No tiene citas suyas ese día.');
  }
  if (quedan.length) {
    partes.push('Estas quedan igual, son de la auxiliar o enfermería:\n' + quedan.map(lineaDe).join('\n'));
  }
  partes.push('Además, ese día nadie podrá agendarle servicios suyos.\n\n¿Lo cierro? Responda SÍ o NO.');
  return partes.join('\n\n');
}

async function preguntarApertura(quien: string, dia: string): Promise<string> {
  if (!(await estaCerradoParaLaDoctora(dia))) {
    return `El ${elDia(dia)} no estaba cerrado: su agenda de ese día está abierta.`;
  }
  await guardarPregunta(quien, 'abrir', dia, null);
  const avisados = (await porMoverDelDia(dia)).length;
  return (
    `¿Abro de nuevo su agenda del ${elDia(dia)}?` +
    (avisados
      ? ` Ojo: ${avisados === 1 ? 'a 1 paciente de ese día ya le escribí para que escogiera' : `a ${avisados} pacientes de ese día ya les escribí para que escogieran`} otro día; si no responden, su cita sigue en pie ese día y le${avisados === 1 ? '' : 's'} llegará el recordatorio normal.`
      : '') +
    ' Responda SÍ o NO.'
  );
}

async function abrir(dia: string): Promise<string> {
  const estaba = await abrirDiaDeLaDoctora(dia);
  if (!estaba) return `El ${elDia(dia)} no estaba cerrado: su agenda de ese día está abierta.`;
  const pendientes = await porMoverDelDia(dia);
  for (const id of pendientes) await quitarMarcaPorMover(id);
  return `Listo, abrí de nuevo su agenda del ${elDia(dia)}. Ya se le pueden agendar sus servicios ese día.`;
}

/* ------------------------------------------------------------------ *
 * Varios días de una vez: «del 17 al 26»
 *
 * Es lo mismo que un día, repetido: la misma pregunta con todas las citas,
 * el mismo «sí» para todo el rango y el mismo cierre día por día (que ya sabe
 * reintentar). Antes se le pedía mandar los días de uno en uno: para una
 * capacitación de diez días eran veinte mensajes.
 * ------------------------------------------------------------------ */

/** «del sábado 17 al lunes 26 de octubre». */
function elRango(dias: string[]): string {
  const primero = elDia(dias[0]);
  const ultimo = elDia(dias[dias.length - 1]);
  const mismoMes = dias[0].slice(0, 7) === dias[dias.length - 1].slice(0, 7);
  return `del ${mismoMes ? primero.replace(/ de [a-záéíóú]+$/i, '') : primero} al ${ultimo}`;
}

/** «sáb 17, 9:00 a. m. Valoración ((nombre))»: con el día, porque son varios. */
function lineaConDia(c: CitaDelDia): string {
  const dia = elDia(toZonedDateKey(c.startsAt, env.CLINIC_TIMEZONE)).split(' de ')[0];
  return `• ${dia}, ${horaEnPalabras(c.startsAt, env.CLINIC_TIMEZONE)} ${c.servicio} (${c.contactName.trim()})`;
}

/** Una lista que no revienta el mensaje de WhatsApp: hasta `tope` líneas y «y N más». */
function hasta(lineas: string[], tope = 15): string {
  return lineas.length <= tope
    ? lineas.join('\n')
    : `${lineas.slice(0, tope).join('\n')}\n… y ${lineas.length - tope} más`;
}

async function preguntarCierreDeVarios(quien: string, dias: string[], motivo: string | null): Promise<string> {
  const deElla: CitaDelDia[] = [];
  const quedan: CitaDelDia[] = [];
  const yaCerrados: string[] = [];
  for (const dia of dias) {
    const r = await separar(await citasDelDia(dia));
    deElla.push(...r.deElla);
    quedan.push(...r.quedan);
    if (await estaCerradoParaLaDoctora(dia)) yaCerrados.push(dia);
  }
  const marcas = await marcasPorMover(deElla.map((c) => c.id));
  const porAvisar = deElla.filter((c) => !marcas.has(c.id) || marcas.get(c.id)?.avisado === false);

  if (yaCerrados.length === dias.length && !porAvisar.length) {
    return `Su agenda ${elRango(dias)} ya está cerrada y todos sus pacientes de esos días tienen el aviso.`;
  }

  await guardarPregunta(quien, 'cerrar', dias[0], motivo, dias);
  const partes = [`Para los días ${elRango(dias)} (${dias.length} días):`];
  if (porAvisar.length) {
    partes.push(
      `Tiene ${porAvisar.length === 1 ? '1 cita suya' : `${porAvisar.length} citas suyas`}. A cada paciente ` +
        'le escribo para que escoja otro día:\n' +
        hasta(porAvisar.map(lineaConDia)),
    );
  } else {
    partes.push('No tiene citas suyas esos días.');
  }
  if (quedan.length) {
    partes.push(
      'Estas quedan igual, son de la auxiliar o enfermería:\n' + hasta(quedan.map(lineaConDia), 10),
    );
  }
  if (yaCerrados.length) {
    partes.push(
      `${yaCerrados.length === 1 ? 'Este ya estaba cerrado' : 'Estos ya estaban cerrados'}: ` +
        yaCerrados.map((d) => elDia(d).split(' de ')[0]).join(', ') + '.',
    );
  }
  partes.push(
    'Solo se cierra su agenda: lo de la auxiliar y enfermería sigue igual. Esos días nadie podrá ' +
      'agendarle servicios suyos.\n\n¿Los cierro? Responda SÍ o NO.',
  );
  return partes.join('\n\n');
}

async function cerrarVarios(dias: string[], motivo: string | null): Promise<string> {
  const total: ResultadoDelCierre = { avisados: [], sinAviso: [], quedan: [] };
  for (const dia of dias) {
    const r = await cerrarElDia(dia, motivo);
    total.avisados.push(...r.avisados);
    total.sinAviso.push(...r.sinAviso);
    total.quedan.push(...r.quedan);
  }
  const partes = [
    `Listo, cerré su agenda ${elRango(dias)} (${dias.length} días). Nadie podrá agendarle servicios suyos esos días.`,
  ];
  if (total.avisados.length) {
    partes.push(
      (total.avisados.length === 1
        ? 'Este paciente ya tiene el aviso para escoger otro día; el bot le ayuda a reagendar:\n'
        : `Estos ${total.avisados.length} pacientes ya tienen el aviso para escoger otro día; el bot les ` +
          'ayuda a reagendar:\n') + hasta(total.avisados.map(lineaConDia)),
    );
  }
  if (total.sinAviso.length) {
    partes.push(
      (total.sinAviso.length === 1 ? 'A este NO le pude escribir. Toca llamarlo:\n' : 'A estos NO les pude escribir. Toca llamarlos:\n') +
        hasta(total.sinAviso.map((c) => `${lineaConDia(c)} · +${c.contactPhone} (${c.porque})`), 20) +
        '\n\nSi quiere que lo intente otra vez más tarde, escríbame de nuevo la misma orden.',
    );
  }
  if (total.quedan.length) {
    partes.push('Siguen igual con la auxiliar o enfermería:\n' + hasta(total.quedan.map(lineaConDia), 10));
  }
  if (!total.avisados.length && !total.sinAviso.length) partes.push('Esos días no tenía citas suyas.');
  return partes.join('\n\n');
}

async function preguntarAperturaDeVarios(quien: string, dias: string[]): Promise<string> {
  const cerrados: string[] = [];
  for (const dia of dias) if (await estaCerradoParaLaDoctora(dia)) cerrados.push(dia);
  if (!cerrados.length) return `Ningún día ${elRango(dias)} estaba cerrado: su agenda de esos días está abierta.`;
  await guardarPregunta(quien, 'abrir', cerrados[0], null, cerrados);
  return (
    `¿Abro de nuevo su agenda ${elRango(dias)}? ` +
    (cerrados.length === dias.length
      ? `Son ${cerrados.length} días cerrados.`
      : `De esos, están cerrados: ${cerrados.map((d) => elDia(d).split(' de ')[0]).join(', ')}.`) +
    ' Responda SÍ o NO.'
  );
}

async function abrirVarios(dias: string[]): Promise<string> {
  let abiertos = 0;
  for (const dia of dias) {
    if (await abrirDiaDeLaDoctora(dia)) abiertos += 1;
    for (const id of await porMoverDelDia(dia)) await quitarMarcaPorMover(id);
  }
  return abiertos
    ? `Listo, abrí de nuevo su agenda ${elRango(dias)}. Ya se le pueden agendar sus servicios esos días.`
    : `Ningún día ${elRango(dias)} estaba cerrado: su agenda de esos días está abierta.`;
}

/**
 * Lo que se le contesta a una aclaración mientras espera su sí («tengo
 * capacitación», «es solo la agenda de médico»). Si dijo el motivo, se guarda.
 */
async function aclarar(
  quien: string,
  guardada: { orden: OrdenGuardada; valor: string },
  motivo: string | null,
): Promise<string> {
  const dias = diasDe(guardada.orden);
  if (motivo && guardada.orden.accion === 'cerrar') {
    const value = JSON.stringify({ ...guardada.orden, motivo });
    await prisma.setting.updateMany({ where: { key: claveDeLaOrden(quien), value: guardada.valor }, data: { value } });
  }
  const cuando = dias.length > 1 ? elRango(dias) : `del ${elDia(dias[0])}`;
  return guardada.orden.accion === 'abrir'
    ? `Entendido. ¿Abro de nuevo su agenda ${cuando}? Responda SÍ o NO.`
    : `Entendido${motivo ? ` (${motivo})` : ''}. Solo se cierra SU agenda ${cuando}: lo de la auxiliar y ` +
        `enfermería sigue igual. ¿${dias.length > 1 ? 'Los cierro' : 'Lo cierro'}? Responda SÍ o NO.`;
}

async function ver(): Promise<string> {
  const dias = await proximosDiasCerrados(hoyEnLaClinica());
  if (!dias.length) return 'No tiene ningún día cerrado de aquí en adelante.';
  return (
    'Tiene cerrados:\n' +
    dias.map((d) => `• ${elDia(d.dia)}${d.motivo ? ` (${d.motivo})` : ''}`).join('\n') +
    '\n\nPara abrir uno: «abre el …».'
  );
}

/**
 * Las respuestas están escritas para la doctora («su agenda», «tiene 2 citas
 * suyas»). Cuando escribe alguien del equipo (26/10), se dice de quién es la
 * agenda: «la agenda de la doctora», «la doctora tiene 2 citas». Exportado
 * para las pruebas.
 */
export function paraElEquipo(texto: string): string {
  return texto
    .replace(/\bTiene (1 cita|\d+ citas) suyas?\b/g, 'La doctora tiene $1')
    .replace(/\bNo tiene citas suyas\b/g, 'La doctora no tiene citas')
    .replace(/\bno tenía citas suyas\b/g, 'la doctora no tenía citas')
    .replace(/\bNo tiene ningún día cerrado\b/g, 'La doctora no tiene ningún día cerrado')
    .replace(/\bTiene cerrados:/g, 'La doctora tiene cerrados:')
    .replace(/\bqué días tengo cerrados\b/g, 'qué días tiene cerrados la doctora')
    .replace(/\btodos sus pacientes\b/g, 'todos los pacientes de la doctora')
    .replace(/\bagendarle servicios suyos\b/g, 'agendarle servicios a la doctora')
    .replace(/\bse le pueden agendar sus servicios\b/g, 'se pueden agendar los servicios de la doctora')
    .replace(/\bSu agenda\b/g, 'La agenda de la doctora')
    .replace(/\b(?:su|SU) agenda\b/g, 'la agenda de la doctora');
}

/**
 * Atiende una orden de agenda: de la doctora o, desde el 26/10, de alguien
 * del equipo (ver `puedeManejarLaAgenda`). Nunca lanza: si algo falla se le dice.
 */
export async function atenderALaDoctora(m: MensajeEntrante): Promise<void> {
  /* El equipo maneja la agenda DE LA DOCTORA: a ellos no se les habla de «su agenda». */
  const esElla = esDeLaDoctora(m.fromPhone, m.fromUserId);
  const quien = claveDeQuien(m.fromPhone);
  const responder = async (crudo: string) => {
    const texto = esElla ? crudo : paraElEquipo(crudo);
    const envio = await sendText({ telefono: m.fromPhone, userId: m.fromUserId }, texto).catch(() => null);
    // Que en el panel se vea qué le contestó el bot (ver `anotarLoQueSeLeContesto`).
    if (envio?.sent) await anotarLoQueSeLeContesto(m.wamid, texto);
    return envio;
  };

  try {
    await prisma.whatsappMessage
      .updateMany({ where: { wamid: m.wamid }, data: { handledAt: new Date(), needsHuman: false } })
      .catch(() => {});

    const guardada = await ordenGuardada(quien);
    const borrador = await borradorVigente(quien);
    /*
     * AGENDAR (24/10). Lo que no es cerrar, abrir o ver va a la agenda si lo
     * pide («agéndame a…») o si hay una cita a medias. Y se suelta lo otro:
     * nunca quedan esperando dos «sí» a la vez.
     */
    const ordenSinBorrador = leerOrden(m.body ?? '', new Date(), Boolean(guardada) && !borrador, guardada?.orden.accion);
    if (!esOrdenDeCierre(ordenSinBorrador) && (pideAgendar(m.body ?? '') || borrador)) {
      /*
       * ¿Agendar, o la respuesta para un paciente que espera? (26/10: el
       * equipo, que recibe los avisos, también agenda.) «Dígale que sí la
       * puede agendar el martes» sin deslizar sobre el aviso no debe abrir
       * una cita, ni mandarse al paciente a ciegas: se le pregunta.
       */
      if (!borrador && !esOrdenClaraDeAgendar(m.body ?? '')) {
        const esperando = await pacienteEsperando();
        if (esperando) {
          await responder(
            `No hice nada todavía. ¿Eso es la respuesta para ${esperando}, o quiere agendar una cita nueva?\n\n` +
              `• Para responderle a ${esperando}: deslice sobre su aviso y responda.\n` +
              '• Para agendar: escríbame, por ejemplo, «agenda a Ana López 3001234567, valoración capilar, el ' +
              'miércoles 28 a las 4 pm».',
          );
          return;
        }
      }
      await prisma.setting.deleteMany({ where: { key: claveDeLaOrden(quien) } });
      await responder(await atenderAgenda(m.body ?? '', quien, new Date(), esElla ? null : `+${quien}`));
      return;
    }
    if (borrador) await olvidarBorrador(quien);
    const orden = leerOrden(m.body ?? '', new Date(), Boolean(guardada), guardada?.orden.accion);
    if (!orden) return;
    const hoy = hoyEnLaClinica();

    if (orden.accion === 'ver') {
      await responder(await ver());
      return;
    }

    if (orden.accion === 'no') {
      await prisma.setting.deleteMany({ where: { key: claveDeLaOrden(quien) } });
      await responder(
        guardada?.orden.accion === 'abrir'
          ? 'Listo, no abrí nada. Su agenda sigue como estaba.'
          : 'Listo, no cerré nada. Su agenda sigue como estaba.',
      );
      return;
    }

    if (orden.accion === 'si') {
      if (!guardada) return;
      /*
       * La pregunta se RECLAMA borrándola: solo sigue quien la borró. Dos «sí»
       * que llegan a la vez —Meta reintenta, o ella toca dos veces— no avisan
       * dos veces a los mismos pacientes.
       */
      const { count } = await prisma.setting.deleteMany({ where: { key: claveDeLaOrden(quien), value: guardada.valor } });
      if (count !== 1) return;
      if (guardada.vencida) {
        await responder('Esa pregunta ya venció (pasó más de media hora). Escríbame de nuevo qué día, por ejemplo: «cierra el sábado 17».');
        return;
      }
      const dias = diasDe(guardada.orden);
      if (guardada.orden.accion === 'abrir') {
        await responder(dias.length > 1 ? await abrirVarios(dias) : await abrir(guardada.orden.dia));
        return;
      }
      await responder(
        dias.length > 1
          ? await cerrarVarios(dias, guardada.orden.motivo)
          : textoDelResultado(guardada.orden.dia, await cerrarElDia(guardada.orden.dia, guardada.orden.motivo)),
      );
      return;
    }

    if (orden.accion === 'aclarar') {
      if (!guardada || guardada.vencida) return;
      await responder(await aclarar(quien, guardada, orden.motivo));
      return;
    }

    if (orden.rangoLargo) {
      await responder(
        `Son más de ${MAX_DIAS_DEL_RANGO} días de una vez. Mándemelo por partes, por ejemplo: ` +
          '«cierra del 1 al 15 de noviembre» y después «cierra del 16 al 30 de noviembre».',
      );
      return;
    }

    if (orden.dias && orden.dias.length > 1) {
      // Lo que ya pasó del rango no se toca: se cierra de hoy en adelante.
      const vigentes = orden.dias.filter((d) => d >= hoy);
      if (!vigentes.length) {
        await responder(`Esos días (${elRango(orden.dias)}) ya pasaron. ¿Qué fechas quería decir?`);
        return;
      }
      if (vigentes.length === 1) {
        await responder(
          orden.accion === 'abrir' ? await preguntarApertura(quien, vigentes[0]) : await preguntarCierre(quien, vigentes[0], orden.motivo),
        );
        return;
      }
      await responder(
        orden.accion === 'abrir'
          ? await preguntarAperturaDeVarios(quien, vigentes)
          : await preguntarCierreDeVarios(quien, vigentes, orden.motivo),
      );
      return;
    }

    if (orden.variasFechas) {
      await responder(
        `Me nombró dos días y no sé si es uno o el otro. Escríbame un solo día, por ejemplo: «${orden.accion === 'abrir' ? 'abre' : 'cierra'} el sábado 17», ` +
          `o un rango seguido: «${orden.accion === 'abrir' ? 'abre' : 'cierra'} del 17 al 26».`,
      );
      return;
    }

    if (!orden.dia) {
      await responder(
        orden.accion === 'cerrar'
          ? '¿Qué día quiere cerrar? Escríbamelo con la fecha, por ejemplo: «cierra el sábado 17» o «cierra el 17 de octubre».'
          : '¿Qué día quiere abrir? Por ejemplo: «abre el sábado 17».',
      );
      return;
    }

    /* «El sábado 17» cuando el 17 es viernes: se pregunta antes que adivinar. */
    const nombrado = diaDeLaSemanaDicho(m.body ?? '');
    const real = new Date(`${orden.dia}T12:00:00Z`).getUTCDay();
    if (nombrado !== null && nombrado !== real && /\d/.test(m.body ?? '')) {
      await responder(
        `El ${orden.dia.slice(8).replace(/^0/, '')} es ${elDia(orden.dia).split(' ')[0]}, no ` +
          `${['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][nombrado]}. ` +
          '¿Qué día quiere decir? Escríbamelo de nuevo.',
      );
      return;
    }

    if (orden.dia < hoy) {
      await responder(`El ${elDia(orden.dia)} ya pasó. ¿Qué fecha quería decir?`);
      return;
    }

    await responder(
      orden.accion === 'abrir' ? await preguntarApertura(quien, orden.dia) : await preguntarCierre(quien, orden.dia, orden.motivo),
    );
  } catch (fallo) {
    log.error('no se pudo atender la orden de la doctora', { detalle: String(fallo).slice(0, 200) });
    await responder(
      'No pude terminar por un fallo del sistema. Escríbame «qué días tengo cerrados» para ver cómo quedó, ' +
        'y si hace falta repita la orden: lo que ya se hizo no se repite.',
    );
  }
}
