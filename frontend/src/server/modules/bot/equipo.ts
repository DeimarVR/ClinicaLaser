import { conLinea, esLineaDeOtroMedico, filtroDeLinea, lineaActual, lineaDeEsteNumero, lineaDelPhoneId, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { env } from '@/server/config/env';
import { createLogger } from '@/server/lib/logger';
import { normalizePhone } from '@/server/lib/phone';
import { toZonedDateKey } from '@/server/lib/datetime';
import { festivoDe } from '@/lib/festivos';
import { fechaEnPalabras, primerNombre } from '@/lib/mensajesCita';
import { prisma } from '@/server/lib/prisma';
import { sendTemplate, sendText } from '@/server/services/whatsapp';
import { CLASE_DEL_AVISO_AL_EQUIPO, CLASE_DEL_EQUIPO, CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA } from '@/lib/conversacionWhatsapp';
import type { MensajeEntrante } from '../whatsapp/webhook.service';
import { normalizar } from '../asistente/lenguaje';
import { respuestaPermitida } from './politica';
import { citasDeEstaConversacion, citasProximasDe } from './citasDelPaciente';
import { marcarPorMover } from '../agenda/cierres';
import { textoDelFestivo } from '../agenda/festivosMarcas';

const log = createLogger('bot-equipo');

/**
 * EL BOT LE PIDE AYUDA AL EQUIPO, por WhatsApp, y le pasa la respuesta al
 * paciente.
 *
 * Lo pidió el dueño: «en caso de que falle algo o no sepa qué contestar, la IA
 * escriba a estos números para que tenga una respuesta y no conteste cualquier
 * cosa». Tres casos lo disparan (ver `Salida.pedirAyuda` en el cerebro): lo que
 * el bot no sabe, una falla técnica y lo grave (salud, quejas, insistencia).
 *
 * El viaje completo:
 *   1. Al paciente se le dice «déjeme consultarlo con el equipo».
 *   2. A cada número del equipo le llega el aviso con quién es y qué escribió.
 *   3. Alguien del equipo RESPONDE a ese aviso (deslizando sobre el mensaje).
 *   4. El bot reconoce que es una respuesta del equipo —por el número, o
 *      porque cita el aviso— y se la pasa al paciente.
 *   5. Al equipo se le confirma que salió.
 *
 * Dónde se guarda qué aviso es de qué paciente: en `settings`, sin tocar el
 * esquema. `equipo:aviso:<wamid del aviso>` dice de qué conversación es cada
 * aviso, y `equipo:abierto:<clave del chat>` marca que ese paciente espera
 * respuesta (y sirve para no avisar dos veces por lo mismo).
 */

const PREFIJO_AVISO = 'equipo:aviso:';
const PREFIJO_ABIERTO = 'equipo:abierto:';
/** Un paciente con un aviso abierto no vuelve a avisar en este rato. */
const ENTRE_AVISOS_MS = 2 * 60 * 60_000;
/** Tope de avisos por hora, por si algo se cae y cada mensaje quisiera avisar. */
const AVISOS_POR_HORA = 30;
/** Lo que no se contestó en este tiempo ya no se reenvía. */
const VIDA_DEL_AVISO_MS = 24 * 60 * 60_000;

export interface CasoParaElEquipo {
  /** La clave de la conversación (teléfono o BSUID), como se guarda en la base. */
  clave: string;
  /** El BSUID, si Meta lo mandó: con él se le contesta cuando no hay teléfono. */
  bsuid: string | null;
  /** El teléfono del paciente, si se tiene. */
  telefono?: string;
  /** Cómo se llama, si se sabe (el nombre del perfil de WhatsApp sirve). */
  nombre?: string;
  /** Lo que escribió el paciente. */
  pregunta: string;
  /** Por qué se pide ayuda, en una frase. */
  motivo: string;
  /**
   * A quién, si no es a todo el equipo. Los pacientes de una cita que la
   * doctora movió le llegan SOLO a ella: es su agenda y su decisión.
   */
  numeros?: string[];
  /** Ver `Salida.pedirAyuda.cadaPreguntaCuenta` en el cerebro. */
  cadaPreguntaCuenta?: boolean;
}

interface AvisoGuardado extends CasoParaElEquipo {
  creado: number;
}

/**
 * ¿El aviso abierto ya cubre este? Solo si va a las mismas personas y por el
 * mismo motivo. Antes bastaba con que hubiera uno abierto: tras un «pidió
 * hablar con una persona», un problema de salud grave media hora después no
 * avisaba a nadie, y una pregunta de cuidados no le llegaba nunca a la doctora.
 */
function esElMismoAviso(abierto: AvisoGuardado, caso: CasoParaElEquipo, numeros: string[]): boolean {
  const destino = (n: string[] | undefined) => [...(n ?? [])].sort().join(',');
  if (destino(abierto.numeros ?? numerosParaAvisar()) !== destino(numeros)) return false;
  if (abierto.motivo !== caso.motivo) return false;
  if (caso.cadaPreguntaCuenta && enUnaLinea(abierto.pregunta, 300) !== enUnaLinea(caso.pregunta, 300)) return false;
  return true;
}

/** Lo que se anota en la fila del paciente cuando su aviso al equipo no salió (ver `whatsapp.ts`). */
export const MARCA_AVISO_NO_SALIO = '⟦aviso al equipo NO salió⟧';

/**
 * El aviso que sigue abierto para esta conversación (el equipo no ha
 * contestado), con su motivo y su pregunta. Sirve para no volver a preguntar
 * lo mismo y decirle al paciente que ya se consultó. Nunca lanza.
 */
export async function avisoAbiertoDe(
  clave: string | null | undefined,
): Promise<{ motivo: string; pregunta: string; creado: number } | null> {
  if (!clave) return null;
  try {
    const fila = await prisma.setting.findUnique({ where: { key: `${PREFIJO_ABIERTO}${clave}` } });
    if (!fila) return null;
    const aviso = JSON.parse(fila.value) as AvisoGuardado;
    if (!aviso.creado || Date.now() - aviso.creado > VIDA_DEL_AVISO_MS) return null;
    return { motivo: aviso.motivo, pregunta: aviso.pregunta, creado: aviso.creado };
  } catch {
    return null;
  }
}

/** Los números del equipo, normalizados (57…). */
export function numerosDelEquipo(): string[] {
  return (env.BOT_NUMEROS_DEL_EQUIPO ?? '')
    .split(/[,;\s]+/)
    .map((n) => n.trim())
    .filter(Boolean)
    .map((n) => {
      try {
        return normalizePhone(n);
      } catch {
        return null;
      }
    })
    .filter((n): n is string => Boolean(n));
}

/**
 * El número de la doctora, normalizado, o null si no hay (ver
 * `BOT_NUMERO_DE_LA_DOCTORA`). Desde ese número se cierran días de su agenda
 * (`doctora.ts`), y a él solo llegan los pacientes de esas citas.
 */
export function numeroDeLaDoctora(): string | null {
  /*
   * En la línea del doctor (26/12), «el médico» es él: sus dudas médicas van a
   * su WhatsApp personal, si se configuró, y si no, al equipo.
   */
  const linea = lineaActual();
  const crudo = (linea && !linea.esDeLaDoctora ? linea.avisos ?? '' : env.BOT_NUMERO_DE_LA_DOCTORA ?? '').trim();
  if (!crudo) return null;
  try {
    const numero = normalizePhone(crudo);
    /* Si puso el mismo número de su línea (29/12), el bot se escribiría a sí mismo: va al equipo. */
    if (linea?.numero && numero === normalizePhone(linea.numero)) return null;
    return numero;
  } catch {
    return null;
  }
}

/**
 * A quién le llega un aviso cuando no se dice otra cosa: los números del
 * equipo Y la doctora (la doctora). Pasó el 30/10: (nombre) preguntó si la doctora ya
 * había llegado y el aviso solo les llegó a los dos del equipo; la doctora, que
 * era quien sabía, no se enteró. Desde entonces le llega todo a los tres, y
 * quien conteste primero (deslizando sobre el aviso) le responde al paciente.
 */
export function numerosParaAvisar(): string[] {
  const doctora = numeroDeLaDoctora();
  return [...new Set([...numerosDelEquipo(), ...(doctora ? [doctora] : [])])];
}

/**
 * Solo por el TELÉFONO: si Meta manda únicamente el BSUID no se puede saber
 * que es ella, y entonces no se le deja cerrar nada. Cerrar una agenda desde un
 * número que no se pudo comprobar es justo lo que no puede pasar.
 */
export function esDeLaDoctora(
  telefono: string | null | undefined,
  /** El BSUID del mensaje. Si la clave ES el BSUID, no hay teléfono que comprobar. */
  userId?: string | null,
): boolean {
  /* Lo que solo puede la doctora (cerrar su agenda) no se hace desde la línea de otro médico. */
  if (esLineaDeOtroMedico()) return false;
  const suyo = numeroDeLaDoctora();
  if (!suyo || !telefono) return false;
  if (userId && telefono === userId) return false;
  if (!/^\+?\d+$/.test(telefono.trim())) return false;
  try {
    return normalizePhone(telefono) === suyo;
  } catch {
    return false;
  }
}

/**
 * ¿Puede manejar la agenda de la doctora por WhatsApp (cerrar, abrir, ver y
 * agendar)? La doctora y, desde el 26/10, también los números del equipo:
 * lo pidió el dueño. Con la misma regla que la doctora: solo por el TELÉFONO,
 * nunca por un BSUID que no se pudo comprobar.
 *
 * Los avisos que son SOLO para la doctora (sus pacientes, la salud grave)
 * siguen yendo solo a ella: eso lo decide `esDeLaDoctora`.
 */
export function puedeManejarLaAgenda(
  telefono: string | null | undefined,
  userId?: string | null,
): boolean {
  if (esDeLaDoctora(telefono, userId)) return true;
  if (!telefono || (userId && telefono === userId)) return false;
  if (!/^\+?\d+$/.test(telefono.trim())) return false;
  return esNumeroDelEquipo(telefono);
}

/** La clave de quien escribe, para que la pregunta o la cita a medias de uno no la conteste otro. */
export function claveDeQuien(telefono: string): string {
  try {
    return normalizePhone(telefono);
  } catch {
    return telefono.replace(/\D/g, '');
  }
}

export function esNumeroDelEquipo(telefono: string | null | undefined): boolean {
  if (!telefono) return false;
  let normal: string;
  try {
    normal = normalizePhone(telefono);
  } catch {
    return false;
  }
  return numerosDelEquipo().includes(normal);
}

/**
 * La doctora o alguien del equipo que escribe SIN número.
 *
 * Meta a veces manda solo el BSUID (el identificador opaco) y no el teléfono.
 * Pasó el 10/10: «cierra el dia 26» llegó así, no se reconoció como la
 * doctora, el bot lo atendió como a un paciente desconocido y acabó
 * escalándoselo… a ella misma. Pero ese BSUID ya había llegado otras veces
 * JUNTO con su número: con eso se sabe de quién es.
 *
 * Solo se reescribe si el número detrás es del equipo o de la doctora; a un
 * paciente no se le toca nada. Nunca lanza.
 */
export async function conSuNumeroSiEsDelEquipo(m: MensajeEntrante): Promise<MensajeEntrante> {
  const bsuid = m.fromUserId;
  if (!bsuid || m.fromPhone !== bsuid) return m;
  try {
    const visto = await prisma.whatsappMessage.findFirst({
      where: { fromUserId: bsuid, NOT: { fromPhone: bsuid } },
      orderBy: { sentAt: 'desc' },
      select: { fromPhone: true },
    });
    if (!visto) return m;
    if (!esNumeroDelEquipo(visto.fromPhone) && !esDeLaDoctora(visto.fromPhone)) return m;
    return { ...m, fromPhone: visto.fromPhone };
  } catch (fallo) {
    log.warn('no se pudo buscar el número detrás de un BSUID', { detalle: String(fallo).slice(0, 150) });
    return m;
  }
}

/** El id del mensaje que se está citando, si la persona respondió a uno. */
function citaDe(m: MensajeEntrante): string | null {
  const raw = m.raw as { context?: { id?: unknown } } | null;
  const id = raw && typeof raw === 'object' ? raw.context?.id : undefined;
  return typeof id === 'string' && id ? id : null;
}

async function leer<T>(clave: string): Promise<T | null> {
  const fila = await prisma.setting.findUnique({ where: { key: clave } });
  if (!fila) return null;
  try {
    return JSON.parse(fila.value) as T;
  } catch {
    return null;
  }
}

async function guardar(clave: string, valor: unknown): Promise<void> {
  const value = JSON.stringify(valor);
  await prisma.setting.upsert({ where: { key: clave }, create: { key: clave, value }, update: { value } });
}

/**
 * ¿Este mensaje es una RESPUESTA del equipo? Por el número, o porque cita un
 * aviso nuestro (eso cubre al del equipo que escribe con identificador de
 * Meta y no con número).
 */
export async function esRespuestaDelEquipo(m: MensajeEntrante): Promise<boolean> {
  if (esNumeroDelEquipo(m.fromPhone) || esDeLaDoctora(m.fromPhone)) return true;
  return citaUnAviso(m);
}

/**
 * El nombre del paciente que espera una respuesta del equipo (el aviso abierto
 * más reciente), o null si no hay ninguno. Con un paciente esperando, un
 * mensaje sin citar puede ser la respuesta para él: ver `doctora.ts`.
 */
export async function pacienteEsperando(): Promise<string | null> {
  const fila = await prisma.setting
    .findFirst({
      where: { key: { startsWith: PREFIJO_ABIERTO }, updatedAt: { gte: new Date(Date.now() - VIDA_DEL_AVISO_MS) } },
      orderBy: { updatedAt: 'desc' },
    })
    .catch(() => null);
  if (!fila) return null;
  try {
    return (JSON.parse(fila.value) as AvisoGuardado).nombre?.trim() || 'un paciente';
  } catch {
    return 'un paciente';
  }
}

/** ¿El mensaje responde (deslizando) a un aviso que mandó el bot? */
export async function citaUnAviso(m: MensajeEntrante): Promise<boolean> {
  const citado = citaDe(m);
  if (!citado) return false;
  return Boolean(await prisma.setting.findUnique({ where: { key: `${PREFIJO_AVISO}${citado}` } }));
}

/** Una línea, sin saltos ni espacios de más: así lo exige Meta en las plantillas. */
function enUnaLinea(texto: string, tope: number): string {
  return texto.replace(/\s+/g, ' ').trim().slice(0, tope);
}

/** «Fulano (+57…)», o «Un paciente» si no se sabe el nombre. */
function quienEs(caso: CasoParaElEquipo): string {
  /* Con dos números, el equipo tiene que saber por cuál escribió (26/12). */
  const linea = lineaActual();
  const deLinea = linea && !linea.esDeLaDoctora ? ` · línea del ${linea.etiqueta.toLowerCase()}` : '';
  return `${caso.nombre?.trim() || 'Un paciente'}${caso.telefono ? ` (+${caso.telefono})` : ''}${deLinea}`;
}

/** Lo que va en la variable {{1}} de la plantilla del aviso. */
function resumenDelAviso(caso: CasoParaElEquipo): string {
  return enUnaLinea(`${quienEs(caso)} · ${caso.motivo} · Escribió: «${enUnaLinea(caso.pregunta, 300)}»`, 900);
}

/**
 * Margen de la ventana de 24 h. Se toma un poco menos para que un aviso que
 * sale justo en el borde no caiga del lado equivocado.
 */
const VENTANA_MS = 23 * 60 * 60_000;

/**
 * ¿Ese número del equipo nos escribió hace menos de 24 h? Solo entonces se le
 * puede mandar texto libre. Cuenta lo que ESCRIBIÓ la persona (no los avisos
 * ni las respuestas del bot), por su número o por su BSUID. Ante la duda
 * (falla la base), dice que no: la plantilla llega siempre.
 */
async function tieneLaVentanaAbierta(numero: string): Promise<boolean> {
  try {
    const telefonos = [...new Set([numero, normalizePhone(numero)].filter(Boolean))];
    const desde = new Date(Date.now() - VENTANA_MS);
    const propias = { notIn: [CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_DEL_EQUIPO, CLASE_DEL_AVISO_AL_EQUIPO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA] };
    const suyo = await prisma.whatsappMessage.findFirst({
      /* La ventana es con UN número del centro: con el del doctor se abre aparte (26/12). */
      where: { ...(await filtroDeLinea()), fromPhone: { in: telefonos }, kind: propias, sentAt: { gte: desde } },
      select: { id: true },
    });
    if (suyo) return true;
    // Si escribió solo con su identificador de Meta, se reconoce por el BSUID.
    const conocido = await prisma.whatsappMessage.findFirst({
      where: { fromPhone: { in: telefonos }, fromUserId: { not: null } },
      orderBy: { sentAt: 'desc' },
      select: { fromUserId: true },
    });
    if (!conocido?.fromUserId) return false;
    const porBsuid = await prisma.whatsappMessage.findFirst({
      where: { ...(await filtroDeLinea()), fromUserId: conocido.fromUserId, kind: propias, sentAt: { gte: desde } },
      select: { id: true },
    });
    return Boolean(porBsuid);
  } catch (fallo) {
    log.warn('no se pudo ver la ventana de 24 h de un número del equipo', { detalle: String(fallo).slice(0, 150) });
    return false;
  }
}

/**
 * ¿Lo que escribió el equipo es la ORDEN de reagendar («reagenda», «escríbele
 * para reprogramar», «que escoja otro día»), y no un mensaje para el paciente?
 * Corto a propósito: una respuesta larga que menciona «otro día» es un mensaje.
 */
const PIDE_REAGENDAR =
  /\b(re ?agend\w*|re ?progra\w*|re ?program\w*|mover(la|le|lo)?|muev\w*|cambi\w*\s+(la\s+)?(cita|fecha|hora)|(escoja|elija|escojan)\s+otro\s+dia)\b/;
export function esOrdenDeReagendar(texto: string): boolean {
  const t = normalizar(texto);
  return t.length <= 90 && PIDE_REAGENDAR.test(t);
}

/**
 * Le manda al paciente lo que dijo el equipo. Dentro de sus 24 h, en texto
 * libre; fuera, con una plantilla —la propia si la hay (la del festivo) o la
 * de respuesta del equipo—, porque el texto libre Meta lo acepta y lo rechaza
 * minutos después, y al equipo se le decía «Listo, se lo envié» (1/11).
 */
async function enviarAlPaciente(
  caso: AvisoGuardado,
  textoLibre: string,
  /** Lo mismo, sin saludo, para el hueco {{2}} de la plantilla del equipo. */
  cuerpo: string,
  plantillaPropia?: { nombre: string; variables: string[] },
): Promise<{ sent: true; messageId?: string } | { sent: false; reason: string }> {
  const destino = { telefono: caso.telefono, userId: caso.bsuid };
  const conVentana =
    (await tieneLaVentanaAbierta(caso.clave)) || Boolean(caso.telefono && (await tieneLaVentanaAbierta(caso.telefono)));
  if (conVentana) {
    const envio = await sendText(destino, textoLibre);
    return envio.sent ? { sent: true, messageId: envio.messageId } : { sent: false, reason: envio.reason };
  }
  if (plantillaPropia) {
    const envio = await sendTemplate(destino, plantillaPropia.nombre, plantillaPropia.variables);
    if (envio.sent) return { sent: true, messageId: envio.messageId };
  }
  const generica = env.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO;
  if (!generica) {
    return {
      sent: false,
      reason:
        'no ha escrito en las últimas 24 horas y para eso WhatsApp exige una plantilla aprobada, que todavía no ' +
        'está configurada',
    };
  }
  const nombre = primerNombre(caso.nombre ?? '') || 'paciente';
  const envio = await sendTemplate(destino, generica, [nombre, enUnaLinea(cuerpo, 900)]);
  return envio.sent
    ? { sent: true, messageId: envio.messageId }
    : { sent: false, reason: `WhatsApp no entregó la plantilla (${envio.reason.slice(0, 80)})` };
}

/**
 * «Reagenda»: le escribe al paciente para que escoja otro día y deja su cita
 * marcada por mover, para que el bot se la reagende cuando conteste. Null si
 * no tiene ninguna cita próxima. Nunca lanza.
 */
async function pedirleQueReagende(
  caso: AvisoGuardado,
): Promise<{ ok: true; cuando: string } | { ok: false; porque: string } | null> {
  try {
    const delChat = await citasDeEstaConversacion(caso.clave).catch(() => []);
    const suyas = await citasProximasDe(null, caso.telefono ?? caso.clave, delChat).catch(() => []);
    const cita = suyas[0];
    if (!cita) return null;

    const dia = toZonedDateKey(cita.startsAt, env.CLINIC_TIMEZONE);
    const festivo = festivoDe(dia);
    const cuando = fechaEnPalabras(cita.startsAt, env.CLINIC_TIMEZONE);
    const nombre = primerNombre(cita.nombreDeLaCita) || primerNombre(caso.nombre ?? '') || '';
    const pedido =
      'Por favor respóndanos por este chat qué día y hora le quedan mejor y con gusto se la reagendamos.';
    const cuerpo = festivo
      ? `su cita de ${cita.servicio} del ${cuando} cae en día festivo (${festivo.nombre}) y ese día el centro no atiende. ${pedido}`
      : `necesitamos reprogramar su cita de ${cita.servicio} del ${cuando}. ${pedido}`;
    const texto = festivo
      ? textoDelFestivo(cita.nombreDeLaCita, cita.servicio, cuando, festivo)
      : `${nombre ? `Hola ${nombre}` : 'Hola'}, le escribimos de ${env.CLINIC_NAME}: ${cuerpo}`;
    const envio = await enviarAlPaciente(
      { ...caso, nombre: caso.nombre ?? cita.nombreDeLaCita },
      texto,
      cuerpo,
      festivo && env.WHATSAPP_TEMPLATE_CITA_FESTIVO
        ? { nombre: env.WHATSAPP_TEMPLATE_CITA_FESTIVO, variables: [nombre || 'paciente', cita.servicio, cuando] }
        : undefined,
    );
    if (!envio.sent) return { ok: false, porque: envio.reason };

    await marcarPorMover(cita.id, dia, true, festivo ? 'festivo' : 'equipo').catch(() => {});
    const ahora = new Date();
    await prisma.whatsappMessage
      .create({
        data: {
          wamid: envio.messageId ?? `reagendar.${cita.id}.${ahora.getTime()}`,
          fromPhone: caso.clave,
          fromUserId: caso.bsuid,
          toPhoneId: phoneIdActual(),
          kind: CLASE_DEL_RECORDATORIO,
          body: null,
          replyText: texto,
          sentAt: ahora,
          handledAt: ahora,
          needsHuman: false,
          appointmentId: cita.id,
          raw: { origen: festivo ? 'festivo' : 'reagendar-equipo', citaId: cita.id },
        },
      })
      .catch((fallo) =>
        log.warn('el aviso de reagendar salió pero no se guardó', { detalle: String(fallo).slice(0, 150) }),
      );
    return { ok: true, cuando };
  } catch (fallo) {
    log.warn('no se pudo pedirle al paciente que reagende', { detalle: String(fallo).slice(0, 150) });
    return { ok: false, porque: 'falló el envío' };
  }
}

/**
 * Meta devolvió un aviso al equipo con el error 131047 (pasaron más de 24 h):
 * se le reenvía a ese número con la plantilla. Se llama desde el webhook de
 * acuses. Una sola vez por aviso. Nunca lanza.
 */
export async function reenviarAvisoConPlantilla(wamid: string): Promise<void> {
  try {
    const plantilla = env.WHATSAPP_TEMPLATE_AVISO_EQUIPO;
    if (!plantilla) return;
    const aviso = await leer<AvisoGuardado>(`${PREFIJO_AVISO}${wamid}`);
    if (!aviso || Date.now() - aviso.creado > VIDA_DEL_AVISO_MS) return;
    const yaSeHizo = `equipo:reenvio:${wamid}`;
    if (await leer<number>(yaSeHizo)) return;
    await guardar(yaSeHizo, Date.now());

    const fila = await prisma.whatsappMessage.findUnique({ where: { wamid }, select: { fromPhone: true } });
    const numero = fila?.fromPhone;
    if (!numero) return;

    const envio = await sendTemplate(numero, plantilla, [resumenDelAviso(aviso)]);
    if (!envio.sent) {
      log.warn('tampoco salió la plantilla del aviso al equipo', { razon: envio.reason.slice(0, 120) });
      return;
    }
    if (envio.messageId) await guardar(`${PREFIJO_AVISO}${envio.messageId}`, aviso);
    log.info('aviso al equipo reenviado con plantilla (el texto no llegó por las 24 h)');
  } catch (fallo) {
    log.error('no se pudo reenviar el aviso con plantilla', { detalle: String(fallo).slice(0, 200) });
  }
}

/**
 * LOS AVISOS DEL DOCTOR LE LLEGAN A SU MISMO CELULAR (29/12, el dueño: «a ese
 * mismo»). Por su línea no se puede —WhatsApp no deja escribirse a uno mismo—,
 * así que salen por el otro número del centro. Nulo si no aplica: la línea de la
 * doctora, o un doctor que puso aparte su WhatsApp personal.
 */
function suMismoCelular(): string | null {
  const linea = lineaActual();
  if (!linea || linea.esDeLaDoctora || !linea.numero || numeroDeLaDoctora()) return null;
  try {
    return normalizePhone(linea.numero);
  } catch {
    return null;
  }
}

/** El aviso al celular del médico, por el otro número del centro. */
async function avisarASuCelular(numero: string, caso: CasoParaElEquipo, guardado: AvisoGuardado): Promise<boolean> {
  const porCual = await lineaDelPhoneId('');
  if (!porCual.phoneId || porCual.phoneId === phoneIdActual()) return false;
  const resumen = resumenDelAviso(caso);
  const texto =
    `Clinilaser · un paciente necesita que le contesten\n\n${quienEs(caso)}\nMotivo: ${caso.motivo}\n` +
    `Escribió: «${enUnaLinea(caso.pregunta, 300)}»\n\n` +
    (caso.telefono ? `Contéstele en su chat: https://wa.me/${caso.telefono.replace(/\D/g, '')}` : 'Contéstele en su chat, desde este celular.');
  return conLinea(porCual, async () => {
    const plantilla = env.WHATSAPP_TEMPLATE_AVISO_EQUIPO;
    const conVentana = !plantilla || (await tieneLaVentanaAbierta(numero));
    let envio = conVentana ? await sendText(numero, texto) : await sendTemplate(numero, plantilla, [resumen]);
    if (!envio.sent && conVentana && plantilla) envio = await sendTemplate(numero, plantilla, [resumen]);
    if (!envio.sent) {
      log.warn('no salió el aviso al celular del médico', { razon: envio.reason.slice(0, 120) });
      return false;
    }
    if (envio.messageId) await guardar(`${PREFIJO_AVISO}${envio.messageId}`, guardado);
    await anotarElAviso(numero, envio.messageId ?? null, texto);
    return true;
  });
}

/**
 * Avisa al equipo. Nunca lanza: si no sale, el caso igual queda marcado en
 * el panel por el escalado de siempre.
 */
export async function avisarAlEquipo(caso: CasoParaElEquipo): Promise<boolean> {
  try {
    const suCelular = suMismoCelular();
    const delEquipo = caso.numeros?.length ? caso.numeros : numerosParaAvisar();
    const numeros = suCelular ? [suCelular] : delEquipo;
    if (!numeros.length) return false;

    const ahora = Date.now();
    // Limpieza de lo viejo, de paso.
    await prisma.setting
      .deleteMany({
        where: {
          key: { startsWith: 'equipo:' },
          updatedAt: { lt: new Date(ahora - 3 * VIDA_DEL_AVISO_MS) },
        },
      })
      .catch(() => {});

    const abierto = await leer<AvisoGuardado>(`${PREFIJO_ABIERTO}${caso.clave}`);
    if (abierto && ahora - abierto.creado < ENTRE_AVISOS_MS && esElMismoAviso(abierto, caso, numeros)) {
      log.info('ya hay un aviso abierto para este paciente: no se repite');
      return true;
    }

    const enLaUltimaHora = await prisma.setting.count({
      where: { key: { startsWith: PREFIJO_AVISO }, updatedAt: { gte: new Date(ahora - 60 * 60_000) } },
    });
    if (enLaUltimaHora >= AVISOS_POR_HORA * numeros.length) {
      log.warn('tope de avisos al equipo por hora: no se avisa');
      return false;
    }

    const quien = quienEs(caso);
    const pregunta = enUnaLinea(caso.pregunta, 300);
    const texto =
      `Clinilaser · el bot necesita ayuda\n\n` +
      `${quien}\nMotivo: ${caso.motivo}\nEscribió: «${pregunta}»\n\n` +
      'Responda a ESTE mensaje (deslice y responda) con lo que se le debe decir, y el bot se ' +
      'lo envía. Si no hay que enviarle nada, responda «no».';
    const resumen = resumenDelAviso(caso);

    const guardado: AvisoGuardado = { ...caso, numeros, creado: ahora };
    let alguno = suCelular ? await avisarASuCelular(suCelular, caso, guardado) : false;
    /* Si a su celular no le salió, que no se pierda: al equipo, como antes. */
    for (const numero of alguno ? [] : delEquipo) {
      /*
       * Fuera de la ventana de 24 h WhatsApp no deja mandar texto libre a quien
       * no nos ha escrito: ahí solo sale una plantilla aprobada.
       *
       * OJO, no basta con mirar si el texto «salió». Pasó el 29/10: Meta ACEPTA
       * el texto libre (devuelve su id, `sent` queda en true) y minutos después
       * avisa por el webhook que no lo entregó (error 131047). La plantilla
       * nunca se intentaba y al equipo no le llegaba nada. Por eso se mira
       * ANTES si ese número nos escribió en las últimas horas; si no, va
       * directo la plantilla. Y si aun así llega el 131047, ver
       * `reenviarAvisoConPlantilla`.
       */
      const plantilla = env.WHATSAPP_TEMPLATE_AVISO_EQUIPO;
      const conVentana = !plantilla || (await tieneLaVentanaAbierta(numero));
      let envio = conVentana
        ? await sendText(numero, texto)
        : await sendTemplate(numero, plantilla, [resumen]);
      if (!envio.sent && conVentana && plantilla) {
        envio = await sendTemplate(numero, plantilla, [resumen]);
      }
      if (envio.sent) {
        alguno = true;
        if (envio.messageId) await guardar(`${PREFIJO_AVISO}${envio.messageId}`, guardado);
        await anotarElAviso(numero, envio.messageId ?? null, texto);
      } else {
        log.warn('no salió el aviso a un número del equipo', { razon: envio.reason.slice(0, 120) });
      }
    }

    if (alguno) await guardar(`${PREFIJO_ABIERTO}${caso.clave}`, guardado);
    log.info('aviso al equipo', { enviado: alguno, motivo: caso.motivo.slice(0, 80) });
    return alguno;
  } catch (fallo) {
    log.error('no se pudo avisar al equipo', { detalle: String(fallo).slice(0, 200) });
    return false;
  }
}

/**
 * Deja el aviso en la conversación de quien lo recibió, para que en el panel
 * se vea qué le escribió el bot (24/10: en el chat de la doctora solo salía
 * «Listo, se lo envié a (nombre) (nombre)», sin el aviso al que contestaba).
 * Nunca lanza.
 */
async function anotarElAviso(numero: string, messageId: string | null, texto: string): Promise<void> {
  const ahora = new Date();
  await prisma.whatsappMessage
    .create({
      data: {
        wamid: messageId ?? `aviso-equipo.${numero}.${ahora.getTime()}`,
        fromPhone: numero,
        fromUserId: null,
        toPhoneId: phoneIdActual(),
        kind: CLASE_DEL_AVISO_AL_EQUIPO,
        body: null,
        replyText: texto,
        sentAt: ahora,
        handledAt: ahora,
        needsHuman: false,
        raw: { origen: 'aviso-equipo' },
      },
    })
    .catch((fallo) => log.warn('el aviso salió pero no se guardó en el chat', { detalle: String(fallo).slice(0, 150) }));
}

/**
 * Lo que contestó alguien del equipo: se busca de qué paciente es y se le
 * pasa. Nunca lanza.
 */
/**
 * Deja escrito en la fila de su mensaje lo que el bot le contestó a alguien
 * del equipo o a la doctora.
 *
 * Pasó el 17/10: en el panel, el chat de la doctora enseñaba sus mensajes
 * («cierra del 17 al 26…», «sí») pero NO lo que el bot le respondía, así que
 * no había forma de saber si el cierre se hizo. A los pacientes eso sale de
 * `replyText`; a ella y al equipo se les contestaba por fuera, sin anotarlo.
 * Si en un mismo mensaje se le contesta dos veces, se juntan. Nunca lanza.
 */
export async function anotarLoQueSeLeContesto(wamid: string, texto: string): Promise<void> {
  try {
    const fila = await prisma.whatsappMessage.findUnique({ where: { wamid }, select: { replyText: true } });
    if (!fila) return;
    const replyText = fila.replyText ? `${fila.replyText}\n\n${texto}` : texto;
    await prisma.whatsappMessage.update({ where: { wamid }, data: { replyText } });
  } catch (fallo) {
    log.warn('no se pudo anotar la respuesta al equipo', { detalle: String(fallo).slice(0, 150) });
  }
}

/** «¿Qué opciones de sueroterapia tienes?», «cuáles tratamientos hay»: le pregunta al bot. */
export function esPreguntaParaElBot(texto: string): boolean {
  const t = normalizar(texto);
  return (
    /^(?:(?:hola|buenas|bot|oye|y)\b[\s,.!]*)*(?:que|cuales?|cuantos?|como|donde)\b/.test(t) &&
    /*
     * Dirigida al bot: de tú («tienes», «manejas»), o por el catálogo («qué
     * opciones / tratamientos hay»). «¿Qué tratamiento le interesa?» es para el
     * paciente y sí se le pasa.
     */
    (/\b(tienes|manejas|ofreces|me\s+(das|dices|muestras|pasas))\b/.test(t) ||
      /\b(opciones|tratamientos|servicios)\b.*\b(hay|tenemos|manejamos|ofrecemos)\b/.test(t))
  );
}

/** «Hola», «buenas noches», «bnas»: solo un saludo, sin nada que pasarle al paciente. */
const ES_SOLO_UN_SALUDO =
  /^(hola|ola|holi|buen[oa]s?|bnas?|bns|wenas|buen\s+dia|(dias?|tardes?|noches?)|saludos|que\s+tal|[\s,.!¡¿?👋🙂😊])+$/u;

/** «Gracias», «muchas gracias, sigue normal…»: no hace falta explicarle nada. */
const ES_UN_GRACIAS = /^(ok\s*,?\s*)?(muchas\s+|mil\s+)?gracias\b|^(ok|listo|perfecto|vale|dale|entendido)\W*$/;

export async function atenderAlEquipo(m: MensajeEntrante): Promise<void> {
  /* Contestó desde el celular del doctor: al paciente se le escribe por la línea del doctor (29/12). */
  const suya = await lineaDeEsteNumero(m.fromPhone).catch(() => null);
  if (suya && !suya.esDeLaDoctora && lineaActual()?.phoneId !== suya.phoneId) {
    return conLinea(suya, () => atenderAlEquipo(m));
  }
  const responderAlEquipo = async (texto: string) => {
    /* A él se le responde por donde escribió: por su propia línea no se puede. */
    if (suya) {
      const envio = await conLinea(await lineaDelPhoneId(m.toPhoneId), () => sendText(m.fromPhone, texto)).catch(() => null);
      if (envio?.sent) await anotarLoQueSeLeContesto(m.wamid, texto);
      return envio;
    }
    const envio = await sendText(
      {
        telefono: esNumeroDelEquipo(m.fromPhone) || esDeLaDoctora(m.fromPhone) ? m.fromPhone : undefined,
        userId: m.fromUserId,
      },
      texto,
    ).catch(() => null);
    if (envio?.sent) await anotarLoQueSeLeContesto(m.wamid, texto);
    return envio;
  };

  try {
    await prisma.whatsappMessage
      .updateMany({ where: { wamid: m.wamid }, data: { handledAt: new Date(), needsHuman: false } })
      .catch(() => {});

    const texto = (m.body ?? '').trim();
    if (!texto) {
      await responderAlEquipo('Escríbame la respuesta en texto, por favor: no puedo pasarle audios ni fotos al paciente.');
      return;
    }

    /* De qué paciente es: el aviso citado, o el único abierto. */
    const citado = citaDe(m);

    /*
     * UNA PREGUNTA PARA EL BOT NO ES LA RESPUESTA AL PACIENTE (10/12). El
     * equipo escribió «Qué opciones de servicio de sueroterapia tienes» y el
     * bot contestó «Listo, se lo envié a (nombre)»: había un aviso abierto y
     * todo lo que llegaba se le pasaba a ese paciente. Si NO está respondiendo
     * un aviso y lo que escribe es una pregunta para el bot, no se le pasa a
     * nadie: si pregunta por tratamientos, se le dicen; si no, se le explica
     * cómo responderle al paciente.
     */
    if (!citado && esPreguntaParaElBot(texto)) {
      const { tratamientosDe } = await import('./agendaDeLaDoctora');
      const servicios = await prisma.service.findMany({
        where: { active: true },
        select: { id: true, name: true, slug: true, durationMin: true },
        orderBy: { name: 'asc' },
      });
      const nombrados = tratamientosDe(texto, servicios);
      if (nombrados.length) {
        await responderAlEquipo(
          `Estos son los que hay:\n${nombrados.map((s, i) => `${i + 1}. ${s.name}`).join('\n')}` +
            '\n\nPara agendar, escríbame por ejemplo: «agenda a Ana López 3001234567, ' +
            `${nombrados[0].name.toLowerCase()}, el miércoles 28 a las 4 pm».`,
        );
        return;
      }
      if (/\b(tratamientos?|servicios?|opciones)\b/.test(normalizar(texto))) {
        await responderAlEquipo(`Estos son los tratamientos activos:\n${servicios.map((s) => `• ${s.name}`).join('\n')}`);
        return;
      }
    }
    let caso = citado ? await leer<AvisoGuardado>(`${PREFIJO_AVISO}${citado}`) : null;
    if (!caso) {
      const abiertos = await prisma.setting.findMany({
        where: {
          key: { startsWith: PREFIJO_ABIERTO },
          updatedAt: { gte: new Date(Date.now() - VIDA_DEL_AVISO_MS) },
        },
        orderBy: { updatedAt: 'desc' },
        take: 5,
      });
      if (!abiertos.length) {
        /*
         * Un «gracias» (17/10: «Gracias, sigue agendado normalmente enfermería»)
         * se contestaba con «no hay ningún paciente esperando» y la explicación
         * de cómo cerrar días. Basta con un «con gusto».
         */
        if (ES_UN_GRACIAS.test(normalizar(texto))) {
          await responderAlEquipo('Con gusto.');
          return;
        }
        /*
         * Alguien que NO puede manejar la agenda y escribe una orden de
         * agenda. Pasó el 17/10: se escribió «Cierra el 17 de octubre, voy de
         * viaje» y la respuesta fue «no hay ningún paciente esperando», sin
         * decir por qué no se cerró. Desde el 26/10 el equipo también puede
         * (ver `puedeManejarLaAgenda`), así que esto queda para quien llega
         * citando un aviso sin número comprobado.
         */
        const { leerOrden } = await import('./doctora');
        if (!puedeManejarLaAgenda(m.fromPhone, m.fromUserId) && leerOrden(texto)) {
          const suyo = numeroDeLaDoctora();
          await responderAlEquipo(
            'No cerré ni abrí nada: la agenda de la doctora solo se puede cerrar o abrir desde ' +
              `el número de la doctora${suyo ? ` (+${suyo})` : ''}. Pídale que me lo escriba desde allá, ` +
              'por ejemplo: «cierra del 17 al 26 de octubre, capacitación».',
          );
          return;
        }
        await responderAlEquipo(
          'No hay ningún paciente esperando respuesta en este momento.' +
            (puedeManejarLaAgenda(m.fromPhone, m.fromUserId)
              ? '\n\nPara agendar una cita, escríbame por ejemplo: «agenda a Ana López 3001234567, ' +
                'valoración capilar, el miércoles 28 a las 4 pm».' +
                `\n\nPara cerrar ${esDeLaDoctora(m.fromPhone) ? 'su agenda' : 'la agenda de la doctora'}: «cierra el sábado 17, voy de viaje» o, para varios días, ` +
                '«cierra del 17 al 26 de octubre». Para volver a abrir: «abre el sábado 17». Y para ver lo ' +
                'que tiene cerrado: «qué días tengo cerrados».'
              : ''),
        );
        return;
      }
      if (abiertos.length > 1) {
        await responderAlEquipo(
          `Hay ${abiertos.length} pacientes esperando respuesta. Responda deslizando sobre el aviso ` +
            'del paciente que corresponde, para no equivocarme de persona.',
        );
        return;
      }
      try {
        caso = JSON.parse(abiertos[0].value) as AvisoGuardado;
      } catch {
        caso = null;
      }
      if (!caso) return;
    }

    if (Date.now() - caso.creado > VIDA_DEL_AVISO_MS) {
      await responderAlEquipo('Ese aviso ya tiene más de un día: escríbale directamente desde el panel.');
      return;
    }

    const quien = caso.nombre?.trim() || 'el paciente';

    if (/^(no|nada|no gracias|ninguno)[.!]*$/.test(normalizar(texto))) {
      await prisma.setting.deleteMany({ where: { key: `${PREFIJO_ABIERTO}${caso.clave}` } });
      await responderAlEquipo(`Listo, no le envío nada a ${quien}.`);
      return;
    }

    /*
     * UN SALUDO NO ES LA RESPUESTA (23/10, (nombre)). Alguien del equipo escribió
     * «Hola» (iba a escribir algo más), el bot se lo mandó al paciente como «Le
     * cuento lo que me respondieron en el centro: Hola», él contestó «Si?», y
     * de ahí salió una cita confirmada que nadie confirmó. Un saludo suelto no
     * se le pasa: se le pide al equipo la respuesta completa, y el aviso sigue
     * abierto para cuando la escriba.
     */
    if (ES_SOLO_UN_SALUDO.test(normalizar(texto))) {
      await responderAlEquipo(
        `No le envié eso a ${quien}: parece solo un saludo. Escríbame la respuesta completa que ` +
          'se le debe dar y se la paso.',
      );
      return;
    }

    /*
     * Las mismas reglas que el bot: ni precios ni diagnósticos por el chat
     * (lo eligió el dueño). Si la respuesta lleva uno, no sale y se avisa.
     */
    const revision = respuestaPermitida(texto);
    if (!revision.permitida) {
      await responderAlEquipo(
        `No se lo envié a ${quien}: por el chat no se dan precios, diagnósticos ni promesas de ` +
          'resultado. Escríbalo de otra forma, o llámelo directamente.',
      );
      return;
    }

    /*
     * «REAGENDA» ES UNA ORDEN, NO UN MENSAJE (1/11, (nombre)). El equipo
     * contestó «Escribe para reprogramar» y el bot se lo pasó tal cual a la
     * paciente. Lo que quería el equipo era que el bot le escribiera para
     * reagendar: eso se hace aquí, con su cita, y queda marcada para que
     * cuando conteste «el martes» el bot se la mueva.
     */
    if (esOrdenDeReagendar(texto)) {
      const hecho = await pedirleQueReagende(caso);
      if (hecho) {
        if (!hecho.ok) {
          await responderAlEquipo(`No le pude escribir a ${quien}: ${hecho.porque}.`);
          return;
        }
        await prisma.setting.deleteMany({ where: { key: `${PREFIJO_ABIERTO}${caso.clave}` } });
        await responderAlEquipo(
          `Listo, le escribí a ${quien} para reprogramar su cita del ${hecho.cuando}. Cuando conteste, se la reagendo.`,
        );
        return;
      }
      // Sin cita próxima no hay qué reagendar: sigue como un mensaje más.
    }

    /*
     * Fuera de sus 24 h el texto libre no le llega (Meta lo acepta y lo
     * rechaza después): ahí sale con la plantilla de respuesta del equipo.
     */
    const paraElPaciente = `Le cuento lo que me respondieron en el centro: ${texto}`;
    const envio = await enviarAlPaciente(caso, paraElPaciente, texto);
    if (!envio.sent) {
      await responderAlEquipo(`No le pude enviar el mensaje a ${quien}: ${envio.reason.slice(0, 160)}.`);
      return;
    }

    /*
     * Queda en la conversación, para que el panel lo enseñe y el bot lo lea en
     * el historial. Con su propia clase, NO la del panel: la del panel hace
     * que el bot se calle tres horas, y aquí quien sigue atendiendo es el bot.
     */
    await prisma.whatsappMessage
      .create({
        data: {
          wamid: envio.messageId ?? `equipo.${m.wamid}`,
          fromPhone: caso.clave,
          fromUserId: caso.bsuid,
          toPhoneId: phoneIdActual(),
          kind: CLASE_DEL_EQUIPO,
          body: null,
          replyText: paraElPaciente,
          sentAt: new Date(),
          handledAt: new Date(),
          needsHuman: false,
          raw: { origen: 'equipo', respondio: m.fromPhone },
        },
      })
      .catch((fallo) =>
        log.warn('la respuesta del equipo salió pero no se guardó', { detalle: String(fallo).slice(0, 150) }),
      );

    await prisma.setting.deleteMany({ where: { key: `${PREFIJO_ABIERTO}${caso.clave}` } });
    await responderAlEquipo(`Listo, se lo envié a ${quien}.`);
    log.info('respuesta del equipo enviada al paciente');
  } catch (fallo) {
    log.error('no se pudo atender la respuesta del equipo', { detalle: String(fallo).slice(0, 200) });
  }
}
