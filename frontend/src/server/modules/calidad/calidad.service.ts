import { createHash } from 'crypto';
import { prisma } from '@/server/lib/prisma';
import { env } from '@/server/config/env';
import { HttpError } from '@/server/lib/httpError';
import { normalizePhone } from '@/server/lib/phone';
import { formatLongEs } from '@/server/lib/datetime';
import { CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, esNuestra } from '@/lib/conversacionWhatsapp';
import { normalizar } from '../asistente/lenguaje';
import { pideUnaCita, pidioHablarConAlguien } from '../bot/politica';
import { numeroDeLaDoctora, numerosDelEquipo } from '../bot/equipo';
import { AppointmentStatus } from '@prisma/client';
import { daPorHecho, esRespuestaAutomatica, esSoloUnaCortesia } from '../bot/cerebro.service';
import { MARCA_AVISO_NO_SALIO } from '../bot/equipo';
import { diceQueViene, pideMoverOCancelar } from '../bot/tono';

/**
 * CALIDAD DEL BOT: los chats donde algo pudo salir mal, para que el dueño del
 * sistema los revise y cada error se corrija (y quede como prueba).
 *
 * Lo pidió el dueño el 20/10: hasta ahora los errores se encontraban leyendo
 * chats sueltos (Hernando, (nombre), (nombre)). Aquí se marcan solos, con reglas
 * sobre lo que ya se guarda: sin IA y sin gastar cupo.
 *
 * Es SOLO de soporte, no de la clínica: lo ve quien tenga su correo en
 * `SOPORTE_EMAILS`. A cualquier otro, la API le contesta «no existe»
 * (`exigirSoporte`), igual que si la ruta no estuviera.
 *
 * Lo que sale de aquí va sin teléfono ni cédula: el chat se nombra con un id
 * sacado del número (no el número), el nombre va recortado y las cifras largas
 * de los mensajes se tapan.
 */

/* ------------------------------------------------------------------ *
 * Quién puede verlo
 * ------------------------------------------------------------------ */

export function correosDeSoporte(): string[] {
  return (env.SOPORTE_EMAILS ?? '')
    .split(/[,;\s]+/)
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
}

export function esDeSoporte(correo: string | null | undefined): boolean {
  return Boolean(correo) && correosDeSoporte().includes(String(correo).trim().toLowerCase());
}

/**
 * Se mira el correo EN LA BASE, no el del token: así un usuario desactivado o
 * un token viejo no entran. Y se contesta 404 y no 403: a quien no es de
 * soporte no se le dice siquiera que esto existe.
 */
export async function exigirSoporte(usuarioId: string): Promise<void> {
  const u = await prisma.user.findUnique({ where: { id: usuarioId }, select: { email: true, active: true } });
  if (!u || !u.active || !esDeSoporte(u.email)) throw HttpError.notFound('No encontrado');
}

/** Los días que se miran: 1 a 31, 7 si no se dice. */
export function diasDe(url: URL): number {
  const n = Number(url.searchParams.get('dias'));
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : 7;
}

/* ------------------------------------------------------------------ *
 * Las alarmas
 * ------------------------------------------------------------------ */

export type Alarma =
  | 'signo'
  | 'no-respondio'
  | 'repitio'
  | 'respaldo'
  | 'filtro'
  | 'pregunta-repetida'
  | 'cita-sin-agendar'
  | 'pidio-persona'
  | 'generica'
  | 'recordatorio-sin-confirmar'
  | 'hecho-sin-hacer'
  | 'persona-sin-aviso'
  | 'aviso-no-salio'
  | 'confirmo-lo-que-pidio-mover';

export const ETIQUETA_DE_ALARMA: Record<Alarma, string> = {
  signo: 'Repitió con «?»',
  'no-respondio': 'Dijo que no le respondieron',
  repitio: 'Repitió la pregunta',
  respaldo: 'Respuesta de respaldo',
  filtro: 'El filtro tapó la respuesta',
  'pregunta-repetida': 'El bot preguntó lo mismo dos veces',
  'cita-sin-agendar': 'Pidió cita y no agendó',
  'pidio-persona': 'Pidió una persona',
  generica: 'Respuesta genérica a algo concreto',
  // Las cuatro de abajo CRUZAN el chat con la agenda y los avisos (20/10):
  // no miran lo que se dijo, miran si pasó lo que se dijo.
  'recordatorio-sin-confirmar': 'Contestó el recordatorio y la cita sigue sin confirmar',
  'hecho-sin-hacer': 'Dijo que hizo un cambio en la cita y en la agenda no está',
  'persona-sin-aviso': 'Pidió una persona y no se avisó a nadie',
  'aviso-no-salio': 'El aviso al equipo no salió',
  'confirmo-lo-que-pidio-mover': 'Confirmó la cita que el paciente pidió mover o cancelar',
};

/** Hasta cuándo una respuesta del paciente cuenta como respuesta al recordatorio. */
const RESPONDE_AL_RECORDATORIO_MS = 24 * 3_600_000;
/** Margen para encontrar en la agenda el cambio que el bot dijo haber hecho. */
const MARGEN_DEL_CAMBIO_MS = 15 * 60_000;

interface CitaParaCruzar {
  id: string;
  contactPhone: string;
  status: AppointmentStatus;
  startsAt: Date;
  createdAt: Date;
  updatedAt: Date;
  cancelledAt: Date | null;
}

/**
 * ¿Está en la agenda el cambio que el bot dijo haber hecho a esa hora? Según
 * lo que dijo: agendada (una cita creada), cancelada (una cancelada), movida
 * o confirmada (una confirmada o tocada). Sin teléfono no se puede mirar y se
 * da por bueno: mejor callar que acusar sin pruebas.
 */
/** El texto de los avisos de «hay que pasar su cita a otro día» (ver `agenda/`). */
const AVISO_DE_MOVERLA =
  /debe pasarse a otro d[ií]a|cae en d[ií]a festivo|necesitamos reprogramar su cita|necesita reprogramarse|todav[ií]a no la hemos reagendado/i;

function seVeElCambio(texto: string, momento: Date, citas: CitaParaCruzar[] | undefined, conCitaEnLaFila: boolean): boolean {
  if (conCitaEnLaFila) return true;
  if (!citas) return true;
  const cerca = (d: Date | null) => Boolean(d) && Math.abs(d!.getTime() - momento.getTime()) <= MARGEN_DEL_CAMBIO_MS;
  const t = normalizar(texto);
  if (/cancelad/.test(t)) return citas.some((c) => cerca(c.cancelledAt));
  if (/(movid|reagendad|cambiad|pasad|reprogramad)/.test(t)) {
    return citas.some((c) => cerca(c.updatedAt) || (c.status === AppointmentStatus.CONFIRMADA && c.startsAt > momento));
  }
  if (/confirmad/.test(t) && !/(agendad|programad|reservad|apartad|guardad)/.test(t)) {
    /*
     * Si la cita se tocó DESPUÉS (8/12, (nombre) Milena: confirmó la víspera y al
     * día siguiente la canceló), ya no se puede ver si quedó confirmada: no se
     * acusa sin pruebas.
     */
    return citas.some(
      (c) => c.status === AppointmentStatus.CONFIRMADA || c.updatedAt.getTime() >= momento.getTime() - MARGEN_DEL_CAMBIO_MS,
    );
  }
  return citas.some((c) => cerca(c.createdAt));
}

/** «no me respondió», «no entendí», «otra vez», «ya le dije»… */
/*
 * «Otra vez» solo cuando es repetirle al bot («se lo pregunto otra vez»). «Se me
 * está cayendo el cabello otra vez» (6/11, (nombre)) es lo que le pasa, y saltaba
 * como «dijo que no le respondieron».
 */
const NO_LE_RESPONDIERON =
  /\b(no\s+me\s+(respond\w*|contest\w*|entend\w*|ha\s+respondido|ha\s+contestado)|no\s+entend\w*|no\s+me\s+est[aá]\s+entendiendo|(pregunt\w*|digo|repito|escribo|explico)\s+otra\s+vez|otra\s+vez\s+(lo\s+mismo|le\s+(pregunto|digo|escribo|repito)|te\s+(pregunto|digo|escribo|repito))|^otra\s+vez\b|ya\s+(le|te)\s+dije|ya\s+lo\s+dije|lea\s+bien|lee\s+bien|le\s+estoy\s+preguntando|te\s+estoy\s+preguntando|eso\s+no\s+fue\s+lo\s+que\s+pregunte|no\s+es\s+eso)\b/;
/** Para las pruebas. */
export function diceQueNoLeRespondieron(texto: string): boolean {
  return NO_LE_RESPONDIERON.test(normalizar(texto));
}
const HABLA_DE_SU_CITA =
  /\b(mi|la|su|esa|esta)\s+cita\b|\btengo\s+(una\s+)?cita\b|\bcita\s+(que\s+tengo|de\s+hoy|de\s+manana|agendad\w*|programad\w*)\b|\bhabiamos\s+agendado\b/;
/**
 * «¿En qué le puedo ayudar?» como respuesta a algo que NO era un saludo. Pasó
 * el 20/10: «Buenos días si dios quiere allí estaré» al recordatorio y el bot
 * contestó solo eso, y con (nombre) el 19/10. Ninguna otra alarma lo veía.
 */
const RESPUESTA_GENERICA =
  /^(hola[\s,.!]*)?(buen[oa]s?\s+(d[ií]as|tardes|noches)[\s,.!]*)?(\w+[\s,.!]*)?¿?\s*(en\s+qu[eé]\s+(m[aá]s\s+)?(le|te|lo|la)\s+(puedo|podemos)\s+(ayudar|colaborar|servir)|en\s+qu[eé]\s+(m[aá]s\s+)?(puedo|podemos)\s+(ayudarle|colaborarle|servirle|ayudarte)|c[oó]mo\s+(le|te)\s+(puedo|podemos)\s+ayudar)[^.!?]*\??\s*$/i;
/* Con las abreviaturas de WhatsApp: «Bnas noche» (23/10) no es una pregunta. */
const SOLO_SALUDO =
  /^(hola|ola|holi|buen[oa]s?|bnas?|bns|bnos|wenas|(dias?|tardes?|noches?)|saludos|buen\s+dia|que\s+tal|como\s+esta[ns]?|disculpe|senorita|doctora|dra|[\s,.!¿?])*$/;
const RESPALDO = /tuve un problema para responderle|no alcanc[eé] a responderle/i;
const DEL_FILTRO = 'intentó decir algo que no debe';
/** Una conversación con movimiento en estos minutos sigue abierta: no se juzga «sin cita». */
const AUN_EN_CURSO_MS = 20 * 60_000;

/** Parecido entre dos frases, por palabras (0 a 1). */
function seParecen(a: string, b: string): number {
  const palabras = (t: string) => new Set(normalizar(t).replace(/[^a-z0-9ñ\s]/g, ' ').split(/\s+/).filter((p) => p.length > 2));
  const x = palabras(a);
  const y = palabras(b);
  if (!x.size || !y.size) return 0;
  let comunes = 0;
  for (const p of x) if (y.has(p)) comunes += 1;
  return comunes / Math.max(x.size, y.size);
}

/* ------------------------------------------------------------------ *
 * Sin datos personales
 * ------------------------------------------------------------------ */

/** El id del chat: sale del número, pero no lo deja ver. */
export function idDelChat(clave: string): string {
  return createHash('sha256').update(`calidad:${clave}`).digest('hex').slice(0, 16);
}

/** Tapa teléfonos, cédulas y correos dentro de un texto. */
export function sinDatos(texto: string): string {
  return texto
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[correo]')
    .replace(/\+?\d[\d\s.-]{5,}\d/g, '[número]');
}

/** «(nombre) (nombre) Pérez» → «(nombre) C.». */
export function nombreCorto(perfil: string | null | undefined): string {
  const partes = (perfil ?? '').replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return 'Sin nombre';
  return partes.length > 1 ? `${partes[0]} ${partes[1][0].toUpperCase()}.` : partes[0];
}

/* ------------------------------------------------------------------ *
 * Las conversaciones
 * ------------------------------------------------------------------ */

export type QuienHabla = 'paciente' | 'bot' | 'recepcion' | 'aviso' | 'equipo';

export interface Turno {
  de: QuienHabla;
  texto: string;
  hora: string;
  alarmas: Alarma[];
}

export type EstadoDeRevision = 'sin-revisar' | 'bien' | 'error';

export interface ChatConAlarmas {
  id: string;
  nombre: string;
  ultimoMensaje: string;
  ultimaVez: string;
  alarmas: string[];
  estado: EstadoDeRevision;
  nota: string | null;
}

interface Revision {
  estado: 'bien' | 'error';
  nota: string | null;
  /** Hasta qué mensaje se revisó: si llega una alarma nueva después, vuelve a «sin revisar». */
  hasta: string;
  en: string;
}

const PREFIJO_REVISION = 'calidad:revision:';

interface Chat {
  id: string;
  clave: string;
  nombre: string;
  turnos: Turno[];
  ultimaVez: Date;
  /** El momento del último turno con alarma (para saber si la revisión sigue valiendo). */
  ultimaAlarma: Date | null;
  alarmas: Alarma[];
}

function quienEs(kind: string): QuienHabla {
  if (kind === CLASE_DEL_PANEL) return 'recepcion';
  if (kind === CLASE_DEL_RECORDATORIO) return 'aviso';
  return 'equipo';
}

function cuando(fecha: Date): string {
  return formatLongEs(fecha, env.CLINIC_TIMEZONE);
}

function numerosNuestros(): Set<string> {
  return new Set([...numerosDelEquipo(), numeroDeLaDoctora()].filter((n): n is string => Boolean(n)));
}

/**
 * Los chats de los últimos `dias`, ya con sus alarmas. Con `soloClave`, solo
 * esa conversación (la que se revisa desde la bandeja de WhatsApp).
 */
async function leerChats(dias: number, soloClave?: string): Promise<Chat[]> {
  const desde = new Date(Date.now() - dias * 86_400_000);
  const nuestros = numerosNuestros();
  /*
   * Los 8000 MÁS RECIENTES y luego en orden. Antes era `asc` + `take`: con más
   * de 8000 mensajes en el periodo se quedaban los más viejos y se perdían
   * justo los chats de hoy.
   */
  const filasRecientes = await prisma.whatsappMessage.findMany({
    where: { sentAt: { gte: desde }, ...(soloClave ? { fromPhone: soloClave } : {}) },
    orderBy: { sentAt: 'desc' },
    take: 8000,
    select: {
      fromPhone: true,
      kind: true,
      body: true,
      replyText: true,
      profileName: true,
      sentAt: true,
      needsHumanReason: true,
      needsHuman: true,
      appointmentId: true,
    },
  });
  const filas = filasRecientes.reverse();

  const porClave = new Map<string, typeof filas>();
  for (const f of filas) {
    // Lo que escriben el equipo y la doctora al bot son órdenes, no pacientes.
    if (nuestros.has(f.fromPhone)) continue;
    const lista = porClave.get(f.fromPhone) ?? [];
    lista.push(f);
    porClave.set(f.fromPhone, lista);
  }

  // Las citas que salieron de estos números en el periodo (para «pidió cita y no agendó»).
  const telefonos = [...porClave.keys()]
    .map((c) => {
      try {
        return /^\d{8,15}$/.test(c) ? normalizePhone(c) : null;
      } catch {
        return null;
      }
    })
    .filter((t): t is string => Boolean(t));
  const citas = telefonos.length
    ? await prisma.appointment.findMany({
        where: { contactPhone: { in: telefonos }, createdAt: { gte: new Date(desde.getTime() - 3_600_000) } },
        select: { contactPhone: true },
      })
    : [];
  const conCita = new Set(citas.map((c) => c.contactPhone));

  // Para cruzar con la agenda: las citas de estos números, y las de los recordatorios.
  const idsDeRecordatorios = filas
    .filter((f) => f.kind === CLASE_DEL_RECORDATORIO && f.appointmentId)
    .map((f) => f.appointmentId as string);
  const paraCruzar: CitaParaCruzar[] =
    telefonos.length || idsDeRecordatorios.length
      ? await prisma.appointment.findMany({
          where: {
            OR: [
              ...(telefonos.length ? [{ contactPhone: { in: telefonos } }] : []),
              ...(idsDeRecordatorios.length ? [{ id: { in: idsDeRecordatorios } }] : []),
            ],
            updatedAt: { gte: new Date(desde.getTime() - 3_600_000) },
          },
          select: { id: true, contactPhone: true, status: true, startsAt: true, createdAt: true, updatedAt: true, cancelledAt: true },
        })
      : [];
  const citasPorTelefono = new Map<string, CitaParaCruzar[]>();
  for (const c of paraCruzar) citasPorTelefono.set(c.contactPhone, [...(citasPorTelefono.get(c.contactPhone) ?? []), c]);
  const citaPorId = new Map(paraCruzar.map((c) => [c.id, c]));

  const chats: Chat[] = [];
  for (const [clave, lista] of porClave) {
    const turnos: Turno[] = [];
    const momentos: Date[] = [];
    let nombre: string | null = null;
    let agendo = conCita.has(clave);
    let pidioCita = -1;
    const telefono = (() => {
      try {
        return /^\d{8,15}$/.test(clave) ? normalizePhone(clave) : null;
      } catch {
        return null;
      }
    })();
    const citasDelNumero = telefono ? (citasPorTelefono.get(telefono) ?? []) : undefined;
    /** El último recordatorio y si ya se le contestó. */
    let recordatorio: { cita: string; en: Date; contestado: boolean } | null = null;
    /** Pidió mover o cancelar y todavía no se movió ni se canceló ((nombre), 20/10). */
    let pidioMover = false;

    for (const f of lista) {
      if (f.kind === CLASE_DEL_RECORDATORIO && f.appointmentId) {
        /*
         * El aviso de que HAY QUE MOVERLA (la doctora cerró el día, festivo,
         * «reagenda» del equipo, segundo aviso) no pide confirmar: pide otro
         * día. Contarlo como recordatorio marcaba «la cita sigue sin
         * confirmar» a quien la acababa de reagendar (3/11: (nombre), (nombre),
         * Jeison, (nombre)).
         */
        /*
         * Ni la CONFIRMACIÓN al agendar (12/11): «Le confirmamos su cita» no
         * pide respuesta, y un «gracias» ahí no tiene por qué confirmarla.
         */
        recordatorio = AVISO_DE_MOVERLA.test(f.replyText ?? '') || /Le confirmamos su cita/.test(f.replyText ?? '')
          ? null
          : { cita: f.appointmentId, en: f.sentAt, contestado: false };
        pidioMover = false;
      }
      if (esNuestra(f.kind)) {
        const texto = (f.replyText ?? f.body ?? '').trim();
        if (texto) {
          turnos.push({ de: quienEs(f.kind), texto: sinDatos(texto), hora: cuando(f.sentAt), alarmas: [] });
          momentos.push(f.sentAt);
        }
        continue;
      }
      nombre = nombre ?? f.profileName;
      if (f.appointmentId) agendo = true;
      const dijo = (f.body ?? '').trim();
      /*
       * La respuesta automática de un WhatsApp de empresa (12/11, (nombre)): el
       * bot hizo bien en no contestarle, y no es el paciente contestando el
       * recordatorio. No lleva alarmas ni cuenta como respuesta.
       */
      const automatica = Boolean(dijo) && esRespuestaAutomatica(dijo);
      const delPaciente: Turno = {
        de: 'paciente',
        texto: dijo ? sinDatos(dijo) : `(mandó ${f.kind === 'text' ? 'un mensaje vacío' : f.kind})`,
        hora: cuando(f.sentAt),
        alarmas: [],
      };
      if (dijo && !automatica) {
        const t = normalizar(dijo);
        if (/^[?¿\s]+$/.test(dijo)) delPaciente.alarmas.push('signo');
        else if (NO_LE_RESPONDIERON.test(t)) delPaciente.alarmas.push('no-respondio');
        if (pidioHablarConAlguien([dijo])) delPaciente.alarmas.push('pidio-persona');
        // Un segundo «muchas gracias» no es repetir la pregunta ((nombre), 15/10).
        if (dijo.length >= 12 && !esSoloUnaCortesia(dijo)) {
          const antes = turnos.filter((x) => x.de === 'paciente').slice(-4);
          if (antes.some((x) => seParecen(x.texto, dijo) >= 0.8)) delPaciente.alarmas.push('repitio');
        }
        // «¿Mi cita de hoy sigue en pie?» pregunta por una que ya tiene, no pide otra ((nombre), 16/10).
        if (pidioCita < 0 && pideUnaCita(dijo) && !HABLA_DE_SU_CITA.test(t)) pidioCita = turnos.length;
        /*
         * CAMBIÓ DE IDEA (6/11, (nombre)): pidió moverla y luego escribió «voy
         * a ir hoy». Confirmarla después de eso es lo correcto, no una alarma.
         */
        if (pideMoverOCancelar(dijo)) pidioMover = true;
        else if (pidioMover && diceQueViene(dijo)) pidioMover = false;
      }
      if (f.needsHumanReason?.includes(DEL_FILTRO)) delPaciente.alarmas.push('filtro');
      if (f.needsHumanReason?.includes(MARCA_AVISO_NO_SALIO)) delPaciente.alarmas.push('aviso-no-salio');
      if (dijo && !automatica && pidioHablarConAlguien([dijo]) && !f.needsHuman) delPaciente.alarmas.push('persona-sin-aviso');
      // La primera respuesta al recordatorio: ¿quedó confirmada (o cancelada, o movida)?
      if (recordatorio && !recordatorio.contestado && !automatica && f.sentAt.getTime() - recordatorio.en.getTime() <= RESPONDE_AL_RECORDATORIO_MS) {
        recordatorio.contestado = true;
        const cita = citaPorId.get(recordatorio.cita);
        if (cita && cita.status === AppointmentStatus.PENDIENTE && Date.now() - f.sentAt.getTime() > AUN_EN_CURSO_MS) {
          delPaciente.alarmas.push('recordatorio-sin-confirmar');
        }
      }
      turnos.push(delPaciente);
      momentos.push(f.sentAt);

      const respuesta = (f.replyText ?? '').trim();
      if (respuesta) {
        const delBot: Turno = { de: 'bot', texto: sinDatos(respuesta), hora: cuando(f.sentAt), alarmas: [] };
        if (RESPALDO.test(respuesta)) delBot.alarmas.push('respaldo');
        const r = normalizar(respuesta);
        if (pidioMover && /confirmad/.test(r) && !/(cancelad|movid|reagendad|reprogramad|cambiad)/.test(r) && !diceQueViene(dijo)) {
          delBot.alarmas.push('confirmo-lo-que-pidio-mover');
        }
        if (/(cancelad|movid|reagendad|reprogramad|cambiad)/.test(r)) pidioMover = false;
        if (daPorHecho(respuesta) && !seVeElCambio(respuesta, f.sentAt, citasDelNumero, Boolean(f.appointmentId))) {
          delBot.alarmas.push('hecho-sin-hacer');
        }
        if (dijo && RESPUESTA_GENERICA.test(respuesta) && !SOLO_SALUDO.test(normalizar(dijo)) && !esSoloUnaCortesia(dijo)) {
          delBot.alarmas.push('generica');
        }
        const anteriorDelBot = [...turnos].reverse().find((x) => x.de === 'bot');
        if (
          anteriorDelBot &&
          /\?\s*$/.test(respuesta) &&
          /\?\s*$/.test(anteriorDelBot.texto) &&
          seParecen(anteriorDelBot.texto, respuesta) >= 0.85
        ) {
          delBot.alarmas.push('pregunta-repetida');
        }
        turnos.push(delBot);
        momentos.push(f.sentAt);
      }
    }

    if (!turnos.some((t) => t.de === 'paciente')) continue;
    const ultimaVez = momentos[momentos.length - 1];
    if (pidioCita >= 0 && !agendo && Date.now() - ultimaVez.getTime() > AUN_EN_CURSO_MS) {
      turnos[pidioCita].alarmas.push('cita-sin-agendar');
    }

    let ultimaAlarma: Date | null = null;
    const alarmas = new Set<Alarma>();
    for (let i = 0; i < turnos.length; i += 1) {
      for (const a of turnos[i].alarmas) alarmas.add(a);
      if (turnos[i].alarmas.length) ultimaAlarma = momentos[i];
    }

    chats.push({ id: idDelChat(clave), clave, nombre: nombreCorto(nombre), turnos, ultimaVez, ultimaAlarma, alarmas: [...alarmas] });
  }
  return chats.sort((a, b) => b.ultimaVez.getTime() - a.ultimaVez.getTime());
}

async function revisiones(ids: string[]): Promise<Map<string, Revision>> {
  if (!ids.length) return new Map();
  const filas = await prisma.setting.findMany({ where: { key: { in: ids.map((id) => `${PREFIJO_REVISION}${id}`) } } });
  const mapa = new Map<string, Revision>();
  for (const f of filas) {
    try {
      mapa.set(f.key.slice(PREFIJO_REVISION.length), JSON.parse(f.value) as Revision);
    } catch {
      /* una fila rota cuenta como sin revisar */
    }
  }
  return mapa;
}

function estadoDe(chat: Chat, rev: Revision | undefined): EstadoDeRevision {
  if (!rev) return 'sin-revisar';
  // Una alarma nueva después de la revisión la vuelve a abrir.
  if (chat.ultimaAlarma && chat.ultimaAlarma.getTime() > new Date(rev.hasta).getTime()) return 'sin-revisar';
  return rev.estado;
}

function ultimoDelPaciente(chat: Chat): string {
  const t = [...chat.turnos].reverse().find((x) => x.de === 'paciente')?.texto ?? '';
  return t.length > 90 ? `${t.slice(0, 89)}…` : t;
}

/** Lo que sale en la lista de un chat que no tiene alarmas pero se marcó a mano. */
export const MARCADO_A_MANO = 'Marcado a mano';

export async function resumen(dias: number) {
  const chats = await leerChats(dias);
  const revs = await revisiones(chats.map((c) => c.id));
  /*
   * Los que tienen alarma Y los que se marcaron a mano desde la bandeja de
   * WhatsApp (21/10: «hay conversaciones que leo descarriadas y no salen aquí»;
   * las reglas no ven todo, así que lo que marca el dueño también cuenta).
   */
  const visibles = chats.filter((c) => c.alarmas.length > 0 || revs.has(c.id));
  const items: ChatConAlarmas[] = visibles.map((c) => {
    const rev = revs.get(c.id);
    const estado = estadoDe(c, rev);
    return {
      id: c.id,
      nombre: c.nombre,
      ultimoMensaje: ultimoDelPaciente(c),
      ultimaVez: c.ultimaVez.toISOString(),
      alarmas: c.alarmas.length ? c.alarmas.map((a) => ETIQUETA_DE_ALARMA[a]) : [MARCADO_A_MANO],
      estado,
      nota: estado === 'sin-revisar' ? null : (rev?.nota ?? null),
    };
  });
  return {
    dias,
    conversaciones: chats.length,
    conAlarma: visibles.filter((c) => c.alarmas.length > 0).length,
    total: items.length,
    sinRevisar: items.filter((i) => i.estado === 'sin-revisar').length,
    errores: items.filter((i) => i.estado === 'error').length,
    bien: items.filter((i) => i.estado === 'bien').length,
    items,
  };
}

async function unChat(id: string, dias: number): Promise<Chat> {
  const chat = (await leerChats(dias)).find((c) => c.id === id);
  if (!chat) throw HttpError.notFound('Esa conversación no está en el periodo');
  return chat;
}

export async function detalle(id: string, dias: number) {
  const chat = await unChat(id, dias);
  const rev = (await revisiones([id])).get(id);
  const estado = estadoDe(chat, rev);
  return {
    id,
    nombre: chat.nombre,
    estado,
    nota: rev?.nota ?? null,
    turnos: chat.turnos.map((t) => ({ ...t, alarmas: t.alarmas.map((a) => ETIQUETA_DE_ALARMA[a]) })),
  };
}

export async function marcar(id: string, dias: number, estado: EstadoDeRevision, nota: string | null) {
  return marcarElChat(await unChat(id, dias), estado, nota);
}

async function marcarElChat(chat: Chat, estado: EstadoDeRevision, nota: string | null) {
  const key = `${PREFIJO_REVISION}${chat.id}`;
  if (estado === 'sin-revisar') {
    await prisma.setting.deleteMany({ where: { key } });
    return { estado };
  }
  const valor: Revision = {
    estado,
    nota: nota?.trim().slice(0, 500) || null,
    hasta: chat.ultimaVez.toISOString(),
    en: new Date().toISOString(),
  };
  const value = JSON.stringify(valor);
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  return { estado };
}

const NOMBRE_DEL_TURNO: Record<QuienHabla, string> = {
  paciente: 'Paciente',
  bot: 'Bot',
  recepcion: 'Recepción (panel)',
  aviso: 'Aviso automático',
  equipo: 'Equipo (por WhatsApp)',
};

/** Un chat en texto: quién dijo qué, con sus alarmas y la nota de qué debió pasar. */
function bloqueDeTexto(c: Chat, nota: string | null, titulo: string): string {
  const lineas = c.turnos.map((t) => {
    const marca = t.alarmas.length ? `   ⚑ ${t.alarmas.map((a) => ETIQUETA_DE_ALARMA[a]).join(', ')}` : '';
    return `[${NOMBRE_DEL_TURNO[t.de]} · ${t.hora}] ${t.texto}${marca}`;
  });
  return [
    `${titulo} — ${c.nombre} (chat ${c.id})`,
    `Alarmas: ${c.alarmas.map((a) => ETIQUETA_DE_ALARMA[a]).join(', ') || 'ninguna'}`,
    `Qué debió pasar: ${nota ?? '(sin nota)'}`,
    '',
    ...lineas,
  ].join('\n');
}

/* ------------------------------------------------------------------ *
 * Desde la bandeja de WhatsApp
 *
 * 21/10, el dueño: «hay conversaciones que leo y digo "esto está
 * descarriado" y no salen en Calidad del bot». Desde la conversación misma
 * (solo con el usuario de soporte) se marca, se anota y se copia.
 * ------------------------------------------------------------------ */

/** Lo más atrás que se mira una conversación abierta desde la bandeja. */
const DIAS_DE_LA_BANDEJA = 31;

async function laConversacion(clave: string): Promise<Chat> {
  const chat = (await leerChats(DIAS_DE_LA_BANDEJA, clave))[0];
  if (!chat) throw HttpError.notFound('Esa conversación no tiene mensajes del último mes');
  return chat;
}

/** Cómo está la revisión de esa conversación y, ya en texto, lo que se copia. */
export async function revisionDeLaConversacion(clave: string) {
  const chat = await laConversacion(clave);
  const rev = (await revisiones([chat.id])).get(chat.id);
  const estado = estadoDe(chat, rev);
  const nota = rev?.nota ?? null;
  return {
    id: chat.id,
    estado,
    nota,
    alarmas: chat.alarmas.map((a) => ETIQUETA_DE_ALARMA[a]),
    texto: [
      'Conversación del bot para revisar. Sin teléfonos ni cédulas.',
      bloqueDeTexto(chat, nota, 'CASO'),
    ].join('\n\n'),
  };
}

export async function marcarLaConversacion(clave: string, estado: EstadoDeRevision, nota: string | null) {
  return marcarElChat(await laConversacion(clave), estado, nota);
}

/** Los chats marcados como error, en texto, para pegarlos y corregirlos. */
export async function textoDeLosErrores(dias: number): Promise<{ texto: string; cuantos: number }> {
  const chats = await leerChats(dias);
  const revs = await revisiones(chats.map((c) => c.id));
  const errores = chats.filter((c) => estadoDe(c, revs.get(c.id)) === 'error');
  const bloques = errores.map((c, i) => bloqueDeTexto(c, revs.get(c.id)?.nota ?? null, `CASO ${i + 1}`));
  const encabezado = `Casos del bot marcados como error (últimos ${dias} días). Sin teléfonos ni cédulas.`;
  return { texto: [encabezado, ...bloques].join('\n\n────────\n\n'), cuantos: errores.length };
}
