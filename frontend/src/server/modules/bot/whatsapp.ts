import { CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO } from '@/lib/conversacionWhatsapp';
import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { createLogger } from '@/server/lib/logger';
import { sendText, type Destino } from '@/server/services/whatsapp';
import { comoSeLlamaElArchivo, mandarAdjunto } from '../whatsapp/adjuntos';
import {
  archivoDe,
  comoSeDiceElArchivo,
  enlaceAlChat,
  guardarArchivo,
  reenviarAlEquipo,
  type ArchivoEntrante,
} from '../whatsapp/archivosDelChat';
import { conexionDe } from '../whatsapp/conexiones';
import type { MensajeEntrante } from '../whatsapp/webhook.service';
import {
  conLinea,
  esLineaDeOtroMedico,
  filtroDeLaLinea,
  filtroDeLinea,
  hayVariasLineas,
  lineaDeEsteNumero,
  lineaDelPhoneId,
  numeroAnteriorDeLaDoctora,
  paraLaLinea,
  phoneIdsDeOtrosMedicos,
} from '../whatsapp/lineas';
import { esSoloUnaCortesia, esUnAcuseDelAviso, responder, type Salida } from './cerebro.service';
import {
  atenderAlEquipo,
  avisarAlEquipo,
  citaUnAviso,
  conSuNumeroSiEsDelEquipo,
  esRespuestaDelEquipo,
  numeroDeLaDoctora,
  numerosParaAvisar,
  MARCA_AVISO_NO_SALIO,
} from './equipo';
import { atenderALaDoctora, esOrdenDeLaDoctora } from './doctora';
import { avisoAlQueContesta, citaDelUltimoAviso, citaPorMoverDe, comoSeDice } from './citasDelPaciente';
import { esValoracionVirtual } from '@/lib/valoracionVirtual';
import { BIENVENIDA, leTocaLaBienvenida, soloSaludo } from './bienvenida';
import { transcribirNotaDeVoz } from './notaDeVoz';
import { juntarMotivos, motivoConDetalle } from '@/lib/motivoEscalado';

const log = createLogger('bot-whatsapp');

/**
 * El enchufe entre el webhook de WhatsApp y el cerebro.
 *
 * El cerebro no sabe nada de Meta ni de `wamid`: entra un texto y sale una
 * respuesta. Todo lo que es «esto llegó por WhatsApp» vive aquí, y es lo que
 * permite que el chat de la página pública use el mismo cerebro sin tocarlo.
 */

/**
 * Cuántas conversaciones distintas se atienden en una entrega.
 *
 * Meta puede mandar varios mensajes de varias personas en una sola llamada, y
 * cada conversación cuesta una o dos vueltas a Groq. Sin tope, una entrega con
 * ocho personas dentro se iría de los 60 segundos que da Vercel y se cortaría
 * por la mitad: unas contestadas, otras no, y ninguna forma de saber cuáles.
 * Con el tope, las que no entran quedan marcadas para una persona —que es una
 * respuesta honesta— en vez de quedarse en el limbo.
 */
const CONVERSACIONES_POR_ENTREGA = 3;

/**
 * Cuántos turnos viejos se le pasan al modelo.
 *
 * DIEZ, y el número está medido. Un «turno» es media línea —lo que dijo la
 * persona O lo que contestó el bot—, así que diez turnos son CINCO intercambios.
 * Eran seis, o sea tres intercambios, y eso se quedó corto en una conversación
 * real: el paciente dio su nombre, y cinco intercambios después el bot se lo
 * volvió a pedir porque ya no lo veía. Esa confusión entre «turnos» e
 * «intercambios» es fácil de cometer leyendo el número a secas, y es la que
 * costó la conversación.
 *
 * El número no es más alto porque el historial viaja ENTERO en cada llamada a
 * Groq y hay hasta tres llamadas por mensaje (`VUELTAS` en el cerebro). Medido
 * sobre la conversación real que originó esto, con turnos de los que escribe de
 * verdad un paciente y las respuestas de verdad del bot, cada turno de más
 * cuesta unos 80 caracteres de media: pasar de 6 a 10 añade unos 320 caracteres
 * por llamada, o sea menos de 1.000 por mensaje contando las tres vueltas. Con
 * el tope de 400 caracteres por turno que pone el cerebro, el peor caso son 4.000
 * por llamada, y eso ya sería mucho — pero un turno de 400 caracteres por
 * WhatsApp no lo escribe nadie y el bot tiene su respuesta topada en 600.
 *
 * Y no hace falta que sea más alto porque lo que no se puede perder —el nombre,
 * el tratamiento, el día y la hora— ya no depende de esta ventana: viaja aparte
 * y siempre, en `loQueYaSeSabe`. La ventana sirve para el hilo de la charla, no
 * para guardar datos.
 */
const TURNOS_DE_HISTORIAL = 10;

/**
 * Cuántas FILAS se leen de la base para reconstruir la conversación.
 *
 * Más que turnos a propósito: de estas filas sale la ventana (recortada a
 * `TURNOS_DE_HISTORIAL`) y también los datos que se recuerdan siempre, y esos
 * segundos tienen que poder venir del principio de la charla. Cuarenta filas son
 * una conversación larguísima por WhatsApp y una consulta que el índice de
 * `fromPhone` resuelve igual de rápido que seis.
 */
const FILAS_A_LEER = 40;

export interface Atencion {
  contestados: number;
  escalados: number;
  enviados: number;
  /** Conversaciones que no se contestaron porque la persona siguió escribiendo. */
  cedidos: number;
}

/**
 * Atiende lo que acabó de entrar.
 *
 * Los mensajes se agrupan POR NÚMERO y se contesta una vez por conversación,
 * no una vez por mensaje. La gente escribe por WhatsApp como habla: «hola»,
 * «quiero una cita», «para mañana si se puede», tres mensajes en seis
 * segundos. Meta los entrega juntos, y contestar a cada uno manda tres
 * respuestas encima de la otra, cada una respondiendo medio contexto. Juntos
 * son una sola cosa, y es como los lee una persona.
 *
 * Y agrupa TAMBIÉN entre entregas distintas, que es lo que faltaba. Meta no
 * garantiza mandarlos juntos: tres mensajes en seis segundos pueden llegar en
 * tres llamadas, y el paciente recibía tres respuestas encima de la otra.
 *
 * Cómo se arregla, sin cerrojos: antes de contestar se espera un momento
 * (`BOT_ESPERA_ANTES_DE_CONTESTAR_MS`) y después se mira si de esa misma
 * persona llegó algo MÁS NUEVO y todavía sin atender. Si llegó, esta entrega
 * se calla y no marca nada; la entrega que trae el mensaje nuevo recogerá
 * también estos —siguen con `handledAt` en nulo, que es lo que busca
 * `rezagadosDe`— y contestará una sola vez, con todo delante.
 *
 * Por qué esto no deja a nadie sin respuesta, que es el riesgo de verdad:
 * «más nuevo» se decide comparando fecha y, en el empate exacto, el `wamid`.
 * Es un orden total, así que de dos entregas simultáneas siempre hay
 * exactamente una que no ve nada más nuevo que lo suyo, y esa contesta. No
 * puede pasar que las dos se callen esperando a la otra.
 */
const dormir = (ms: number) => new Promise((seguir) => setTimeout(seguir, ms));

/**
 * ¿Uno es posterior al otro? Fecha, y en el empate exacto el `wamid`.
 *
 * El desempate no es manía: dos mensajes pueden traer el mismo milisegundo, y
 * sin un criterio que los ordene las dos entregas se verían la una a la otra
 * como «más nueva» y ninguna contestaría. Con un orden total eso es imposible.
 */
function esPosterior(
  a: { sentAt: Date; wamid: string },
  b: { sentAt: Date; wamid: string },
): boolean {
  const unoMs = a.sentAt.getTime();
  const otroMs = b.sentAt.getTime();
  if (unoMs !== otroMs) return unoMs > otroMs;
  return a.wamid > b.wamid;
}

/** Suma al grupo los mensajes sin atender de esa persona que no estaban. */
async function sumarLoQueLlego(telefono: string, mensajes: MensajeEntrante[]): Promise<void> {
  try {
    const desde = Math.min(...mensajes.map((m) => m.sentAt.getTime()));
    const yaEstan = new Set(mensajes.map((m) => m.wamid));
    const filas = await prisma.whatsappMessage.findMany({
      where: { ...(await filtroDeLinea()), fromPhone: telefono, handledAt: null, sentAt: { gte: new Date(desde) } },
      orderBy: { sentAt: 'asc' },
      take: 20,
    });
    for (const fila of filas) {
      if (yaEstan.has(fila.wamid)) continue;
      mensajes.push({
        wamid: fila.wamid,
        fromPhone: fila.fromPhone,
        fromUserId: fila.fromUserId,
        toPhoneId: fila.toPhoneId,
        kind: fila.kind,
        body: fila.body,
        profileName: fila.profileName,
        sentAt: fila.sentAt,
        raw: fila.raw as MensajeEntrante['raw'],
      });
    }
    mensajes.sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
  } catch (fallo) {
    // Si no se puede mirar, se contesta con lo que hay: no vale callarse.
    log.warn('no se pudo sumar lo que llegó durante la espera', {
      detalle: String(fallo).slice(0, 150),
    });
  }
}

/**
 * ¿Siguió escribiendo mientras esperábamos?
 *
 * Ante la duda —si la consulta falla— se contesta igual. Contestar de más es
 * lo que hacíamos hasta ahora y se nota poco; callarse por un hipo de la base
 * deja a alguien sin respuesta, que es otra cosa.
 */
async function siguioEscribiendo(
  telefono: string,
  ultimo: { sentAt: Date; wamid: string },
  mios: Set<string>,
): Promise<boolean> {
  try {
    const filas = await prisma.whatsappMessage.findMany({
      where: { ...(await filtroDeLinea()), fromPhone: telefono, handledAt: null, sentAt: { gte: ultimo.sentAt } },
      select: { wamid: true, sentAt: true },
      take: 20,
    });
    return filas.some((fila) => !mios.has(fila.wamid) && esPosterior(fila, ultimo));
  } catch (fallo) {
    log.error('no se pudo mirar si siguió escribiendo', { detalle: String(fallo).slice(0, 200) });
    return false;
  }
}

/**
 * CUANDO HAY UNA PERSONA ATENDIENDO, EL BOT SE CALLA.
 *
 * Esto salió de una prueba del dueño, y es de los fallos que más feo se ven:
 * recepción contestó desde el panel «¿quieres cancelar?», el paciente escribió
 * «sí»… y el bot contestó encima con su frase de siempre. Dos voces en el mismo
 * chat, una de ellas pisando a una persona de verdad que estaba en medio de una
 * conversación. Para el paciente, el centro parece desorganizado; para quien
 * está en el mostrador, es que el sistema le discute.
 *
 * La regla es la que aplicaría cualquiera: quien empezó a atender, atiende. Si
 * del panel salió una respuesta hace poco, lo que llegue se guarda y se marca
 * para esa persona, y el bot no manda nada.
 *
 * «Hace poco» es `HUECO_QUE_REINICIA_MS`, el mismo hueco con el que se decide
 * que una conversación es nueva. No es casualidad: pasado ese rato la
 * conversación anterior se da por cerrada —para el historial que ve el modelo y
 * para esto—, así que el bot vuelve a atender solo. Un silencio permanente
 * tendría el problema contrario: la primera vez que recepción contesta algo, el
 * bot queda mudo para siempre en ese número y nadie se entera.
 */
/**
 * Lo último que se le escribió a este número, si fue una PERSONA desde el
 * panel en las últimas 24 horas y el bot no habló después. El texto, o null.
 * Las plantillas que se mandan desde el panel (un aviso de cita) no cuentan:
 * esas las contesta el bot como cualquier aviso. Nunca lanza.
 */
export async function leContestaAlPanel(telefono: string, antesDe: Date): Promise<string | null> {
  try {
    const filas = await prisma.whatsappMessage.findMany({
      where: { ...(await filtroDeLinea()), fromPhone: telefono, sentAt: { gte: new Date(antesDe.getTime() - 24 * 60 * 60_000), lt: antesDe } },
      orderBy: { sentAt: 'desc' },
      take: 15,
      select: { kind: true, replyText: true, raw: true, sentAt: true },
    });
    const ultimaNuestra = filas.find((f) => f.replyText?.trim());
    if (!ultimaNuestra || ultimaNuestra.kind !== CLASE_DEL_PANEL) return null;
    if ((ultimaNuestra.raw as { origen?: unknown } | null)?.origen === 'panel-plantilla') return null;
    // «Ya la atendí» después de escribirle: la conversación vuelve al bot.
    const liberada = await prisma.whatsappMessage.findFirst({
      where: { ...(await filtroDeLinea()), fromPhone: telefono, humanHandledAt: { gt: ultimaNuestra.sentAt } },
      select: { id: true },
    });
    if (liberada) return null;
    return (ultimaNuestra.replyText ?? '').trim() || null;
  } catch {
    return null;
  }
}

async function hayAlguienAtendiendo(telefono: string): Promise<boolean> {
  try {
    const ultima = await prisma.whatsappMessage.findFirst({
      where: { ...(await filtroDeLinea()), fromPhone: telefono, kind: CLASE_DEL_PANEL },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    });
    if (!ultima) return false;
    if (Date.now() - ultima.sentAt.getTime() >= HUECO_QUE_REINICIA_MS) return false;

    /*
     * EL BOTÓN «YA LA ATENDÍ» DEVUELVE LA CONVERSACIÓN AL BOT, en el acto.
     *
     * Sin esto, quien atendió tenía que esperar tres horas a que el silencio
     * se levantara solo, y mientras tanto el paciente escribía y no le
     * contestaba nadie —ni el bot, porque estaba callado, ni el mostrador,
     * porque ya había dado la conversación por cerrada—. Justo el hueco que
     * este silencio existía para evitar.
     *
     * Se compara contra la ÚLTIMA respuesta del panel y no contra cualquier
     * marca: si después de darle a «ya la atendí» la persona vuelve a
     * escribirle desde el panel, es que la retomó, y el bot se calla otra vez.
     */
    const liberada = await prisma.whatsappMessage.findFirst({
      where: { ...(await filtroDeLinea()), fromPhone: telefono, humanHandledAt: { gt: ultima.sentAt } },
      select: { humanHandledAt: true },
    });
    return !liberada;
  } catch (fallo) {
    /*
     * Ante la duda, el bot contesta. Quedarse callado por un hipo de la base
     * deja a un paciente sin respuesta y sin que nadie lo sepa; contestar de
     * más, como mucho, repite algo.
     */
    log.error('no se pudo mirar si hay alguien atendiendo', {
      detalle: String(fallo).slice(0, 200),
    });
    return false;
  }
}

/** El número de la doctora, como lista para `avisarAlEquipo`. Vacía si no hay. */
function soloALaDoctora(): string[] {
  return [numeroDeLaDoctora()].filter((n): n is string => Boolean(n));
}

/**
 * A quién va el aviso de este paciente. Si tiene una cita que la doctora movió
 * al cerrar su día, SOLO a ella —por cualquier motivo, también si el bot
 * falló—; si no, al equipo entero (undefined). Nunca lanza.
 */
async function aQuienAvisar(
  telefonoReal: string | undefined,
  clave: string,
): Promise<string[] | undefined> {
  const movida = await citaPorMoverDe(telefonoReal, clave).catch(() => null);
  const doctora = soloALaDoctora();
  /* Si la que pidió moverla fue la paciente (6/11), no es asunto de la agenda de la doctora. */
  return movida && !movida.porElPaciente && doctora.length ? doctora : undefined;
}

/** Lo que va delante del texto de una nota de voz transcrita, en la base y en el panel. */
export const MARCA_DE_VOZ = '🎤 ';

/** Así llama Meta a una reacción con emoji sobre un mensaje. */
const TIPO_REACCION = 'reaction';

function esReaccion(m: MensajeEntrante): boolean {
  return m.kind === TIPO_REACCION;
}

/** Lo que no pide respuesta: una reacción, un mensaje que borró, o uno que editó sin texto (29/12). */
function noPideRespuesta(m: MensajeEntrante): boolean {
  return esReaccion(m) || m.kind === 'revoke' || (m.kind === 'edit' && !m.body?.trim());
}

/**
 * EL 👍 AL AVISO DE LA CITA (12/11, (nombre) y (nombre)). Le pusieron 👍🏻 y 😊 a la
 * confirmación y al recordatorio, y el bot no dijo nada: la cita siguió sin
 * confirmar. Una reacción de «ok» SOBRE el aviso de su cita, si el aviso es lo
 * último del chat, se atiende como si hubiera escrito ese emoji: un 👍 al
 * recordatorio confirma la cita, un 😊 recibe su «con gusto» (ver el atajo del
 * «gracias» al aviso en `responder`).
 * Las demás reacciones siguen sin contestarse. Nunca lanza.
 */
export async function esReaccionAlAviso(m: MensajeEntrante): Promise<boolean> {
  if (!m.body || !esUnAcuseDelAviso(m.body)) return false;
  const reaccion = (m.raw as { reaction?: { message_id?: unknown } } | null)?.reaction;
  const sobre = typeof reaccion?.message_id === 'string' ? reaccion.message_id : '';
  if (!sobre) return false;
  try {
    const aviso = await prisma.whatsappMessage.findFirst({
      where: { wamid: sobre, kind: { in: [CLASE_DEL_RECORDATORIO, CLASE_DEL_PANEL] }, appointmentId: { not: null } },
      select: { fromPhone: true, sentAt: true, toPhoneId: true },
    });
    if (!aviso) return false;
    const despues = await prisma.whatsappMessage.count({
      where: {
        ...((await hayVariasLineas()) ? await filtroDeLaLinea(await lineaDelPhoneId(aviso.toPhoneId)) : {}),
        fromPhone: aviso.fromPhone,
        sentAt: { gt: aviso.sentAt },
        AND: [{ replyText: { not: null } }, { NOT: { replyText: '' } }],
      },
    });
    return despues === 0;
  } catch {
    return false;
  }
}

/**
 * Lo que sale DETRÁS de la respuesta del bot: los textos del centro y los
 * archivos (ver `Salida.adjuntos` y `Salida.mensajesDelCentro`). Devuelve qué
 * salió, para dejarlo anotado en la conversación. Nunca lanza.
 */
async function mandarLoQueSigue(destino: Destino, salida: Salida): Promise<string[]> {
  const anotado: string[] = [];
  for (const texto of salida.mensajesDelCentro ?? []) {
    const envio = await sendText(destino, texto).catch(() => null);
    if (envio?.sent) anotado.push(texto);
  }
  for (const adjunto of salida.adjuntos ?? []) {
    const envio = await mandarAdjunto(destino, adjunto);
    const cual = `${comoSeLlamaElArchivo(adjunto.contentType)} «${adjunto.nombre}»`;
    anotado.push(envio.sent ? `📎 Se le envió ${cual}.` : `📎 No se le pudo enviar ${cual}.`);
  }
  return anotado;
}

/** Un acuse por conversación cada tanto: diez fotos seguidas no son diez «recibí». */
const ENTRE_ACUSES_MS = 10 * 60_000;

/**
 * ¿Son las fotos de su VALORACIÓN VIRTUAL? (13/11) Si el último aviso de este
 * chat es el de una valoración virtual, lo que manda son las fotos que se le
 * pidieron: se dice así, al paciente y al equipo. Nunca lanza.
 */
async function esFotosDeLaVirtual(clave: string): Promise<boolean> {
  const cita = await citaDelUltimoAviso(clave).catch(() => null);
  return Boolean(cita && esValoracionVirtual(cita.servicio));
}

async function acuseDeArchivos(clave: string, archivos: ArchivoEntrante[]): Promise<string> {
  const key = `wa:acuse-archivo:${clave}`;
  const antes = await prisma.setting.findUnique({ where: { key } }).catch(() => null);
  if (antes && Date.now() - Number(antes.value) < ENTRE_ACUSES_MS) return '';
  await prisma.setting
    .upsert({ where: { key }, create: { key, value: String(Date.now()) }, update: { value: String(Date.now()) } })
    .catch(() => {});
  const varios = archivos.length > 1;
  const cual = comoSeDiceElArchivo(archivos[0].tipo, varios);
  if (!varios && archivos[0].tipo === 'audio') {
    return (
      'Recibí su nota de voz. Por aquí no puedo escucharla, así que ya se la pasé al equipo del ' +
      'centro. Si es sobre su cita, también me lo puede escribir y le ayudo de una vez.'
    );
  }
  const lo = varios ? 'los' : archivos[0].tipo === 'document' || archivos[0].tipo === 'video' ? 'lo' : 'la';
  if (await esFotosDeLaVirtual(clave)) {
    return `Recibí ${cual} para su valoración virtual. Ya se ${lo} pasé al equipo, que le escribe para cuadrar los detalles.`;
  }
  return `Recibí ${cual}. Ya se ${lo} pasé al equipo del centro para que ${lo} revise.`;
}

/**
 * El aviso al equipo por los archivos: el de siempre (`avisarAlEquipo`, que
 * deja responderle al paciente desde el WhatsApp), con el enlace al panel, y
 * los archivos mismos a quien tenga la ventana abierta.
 */
async function pasarArchivosAlEquipo(
  clave: string,
  telefonoReal: string | undefined,
  bsuid: string | null,
  mensajes: MensajeEntrante[],
  archivos: ArchivoEntrante[],
): Promise<void> {
  const guardados = [];
  for (const a of archivos) guardados.push({ entrante: a, guardado: await guardarArchivo(a) });
  const nombre = mensajes.find((m) => m.profileName)?.profileName ?? undefined;
  const numeros = (await aQuienAvisar(telefonoReal, clave)) ?? numerosParaAvisar();
  const pies = archivos.map((a) => a.pie).filter(Boolean).join(' / ');
  const tipos = [...new Set(archivos.map((a) => comoSeDiceElArchivo(a.tipo)))].join(', ');
  await avisarAlEquipo({
    clave,
    bsuid,
    telefono: telefonoReal,
    nombre,
    pregunta: pies || `(mandó ${tipos}, sin texto)`,
    motivo: (await esFotosDeLaVirtual(clave))
      ? `Mandó ${archivos.length > 1 ? `${archivos.length} archivos` : tipos} para su VALORACIÓN VIRTUAL. ` +
        `Véalo en el panel: ${enlaceAlChat(clave)}`
      : `Mandó ${archivos.length > 1 ? `${archivos.length} archivos` : tipos} (puede ser un comprobante de pago). ` +
        `Véalo en el panel: ${enlaceAlChat(clave)}`,
    numeros,
  });
  const quien = `${nombre?.trim() || 'un paciente'}${telefonoReal ? ` (+${telefonoReal})` : ''}`;
  /* En la línea del doctor las fotos ya están en su celular, en ese mismo chat. */
  if (!esLineaDeOtroMedico()) await reenviarAlEquipo(numeros, guardados, quien);
}

export async function atenderEntrantes(
  llegados: MensajeEntrante[],
  /**
   * `retomando`: lo manda `retomarLasQueEsperan`, pasadas cinco horas sin que
   * nadie del centro le contestara. Ahí no se cede a quien atendía: ya no está.
   */
  opciones: { retomando?: boolean } = {},
): Promise<Atencion> {
  const entrantes = await sinLosDeBotApagado(await sinLosNuestros(llegados));
  if (!entrantes.length) return { contestados: 0, escalados: 0, enviados: 0, cedidos: 0 };
  /*
   * LAS DOS LÍNEAS (26/12). Con un solo número, todo como siempre. Con dos,
   * cada mensaje se atiende en la línea a la que llegó: el bot del médico de
   * ese número contesta, con lo suyo, y por ese mismo número.
   */
  /* Lo que todavía llega al número anterior de la doctora se contesta por ese número. */
  const anterior = await numeroAnteriorDeLaDoctora();
  const alAnterior = Boolean(anterior) && entrantes.some((m) => m.toPhoneId === anterior);
  if (!alAnterior && !(await hayVariasLineas().catch(() => false))) return atenderEntrantesDeLaLinea(entrantes, opciones);
  const porLinea = new Map<string, MensajeEntrante[]>();
  for (const m of entrantes) porLinea.set(m.toPhoneId, [...(porLinea.get(m.toPhoneId) ?? []), m]);
  /* Lo que no llegó por un número conocido (filas viejas sin número) es de la doctora. */
  const total: Atencion = { contestados: 0, escalados: 0, enviados: 0, cedidos: 0 };
  for (const [phoneId, lista] of porLinea) {
    const r = await conLinea(await lineaDelPhoneId(phoneId), () => atenderEntrantesDeLaLinea(lista, opciones));
    total.contestados += r.contestados;
    total.escalados += r.escalados;
    total.enviados += r.enviados;
    total.cedidos += r.cedidos;
  }
  return total;
}

/**
 * LO QUE UN NÚMERO DEL CENTRO LE ESCRIBE AL OTRO (29/12). Los avisos del doctor
 * salen por el número de la doctora y le entran a su celular: si su bot los
 * contestara, los dos bots se quedarían hablando. Se marca atendido. Solo sigue
 * lo que responde (deslizando) a un aviso, que es para el paciente.
 */
async function sinLosNuestros(llegados: MensajeEntrante[]): Promise<MensajeEntrante[]> {
  const siguen: MensajeEntrante[] = [];
  for (const m of llegados) {
    const nuestra = await lineaDeEsteNumero(m.fromPhone).catch(() => null);
    if (!nuestra) {
      siguen.push(m);
    } else if (await citaUnAviso(m).catch(() => false)) {
      await atenderAlEquipo(m);
    } else {
      await prisma.whatsappMessage
        .updateMany({ where: { wamid: m.wamid }, data: { handledAt: new Date(), needsHuman: false } })
        .catch(() => {});
    }
  }
  return siguen;
}

/**
 * EL BOT APAGADO EN EL NÚMERO DE UN MÉDICO (28/12). Al conectar su celular los
 * chats entran al panel, pero el bot no contesta hasta que se encienda en
 * Configuración › Médicos. Lo que llega queda esperando a una persona, y se
 * quita solo cuando el médico contesta desde su celular o alguien desde el panel.
 */
async function sinLosDeBotApagado(llegados: MensajeEntrante[]): Promise<MensajeEntrante[]> {
  const siguen: MensajeEntrante[] = [];
  const apagados: MensajeEntrante[] = [];
  for (const m of llegados) {
    const conexion = await conexionDe(m.toPhoneId);
    (conexion?.botEncendido === false ? apagados : siguen).push(m);
  }
  const reacciones = apagados.filter(noPideRespuesta);
  if (reacciones.length) {
    await prisma.whatsappMessage.updateMany({
      where: { wamid: { in: reacciones.map((m) => m.wamid) } },
      data: { handledAt: new Date(), needsHuman: false },
    });
  }
  const mensajes = apagados.filter((m) => !noPideRespuesta(m));
  if (mensajes.length) await marcarLoMinimo(mensajes, MOTIVO_BOT_APAGADO);
  return siguen;
}

async function atenderEntrantesDeLaLinea(
  entrantes: MensajeEntrante[],
  opciones: { retomando?: boolean },
): Promise<Atencion> {
  /*
   * Lo que escribe el EQUIPO no es un paciente: es la respuesta a un aviso del
   * bot, y se le pasa al paciente que la esperaba (ver `equipo.ts`).
   */
  const nuevos: MensajeEntrante[] = [];
  for (const llegado of entrantes) {
    /*
     * UNA REACCIÓN NO SE CONTESTA. Pasó el 12/10: la paciente confirmó, le
     * puso un 👍 a la respuesta del bot, y el bot —que trata todo mensaje sin
     * texto como una foto o un audio— le contestó «no puedo abrir fotos». Una
     * reacción no pide nada: se marca atendida y queda solo para el panel. Da
     * igual si llega antes o después de confirmar: no confirma ni deshace nada.
     * Salvo el 👍 al aviso de su cita, que es su respuesta (`esReaccionAlAviso`).
     */
    if (esReaccion(llegado) && (await esReaccionAlAviso(llegado))) {
      nuevos.push({ ...llegado, kind: 'text' });
      continue;
    }
    if (noPideRespuesta(llegado)) {
      await prisma.whatsappMessage
        .updateMany({ where: { wamid: llegado.wamid }, data: { handledAt: new Date(), needsHuman: false } })
        .catch(() => {});
      continue;
    }
    /* Si escribe sin número pero es del equipo, se la reconoce igual. */
    const m = await conSuNumeroSiEsDelEquipo(llegado);
    /* La doctora cerrando o abriendo un día de su agenda (ver `doctora.ts`). */
    if (!esLineaDeOtroMedico() && (await esOrdenDeLaDoctora(m).catch(() => false))) {
      await atenderALaDoctora(m);
    } else if (await esRespuestaDelEquipo(m).catch(() => false)) {
      await atenderAlEquipo(m);
    } else {
      nuevos.push(m);
    }
  }
  const todos = [...(await rezagadosDe(nuevos)), ...nuevos];
  /* Lo que trajo ESTA entrega, aparte de lo que recogió de la base. */
  const deEstaEntrega = new Set(nuevos.map((m) => m.wamid));

  const porNumero = new Map<string, MensajeEntrante[]>();
  for (const mensaje of todos) {
    const lista = porNumero.get(mensaje.fromPhone) ?? [];
    lista.push(mensaje);
    porNumero.set(mensaje.fromPhone, lista);
  }

  const resultado: Atencion = { contestados: 0, escalados: 0, enviados: 0, cedidos: 0 };
  let atendidas = 0;

  /*
   * Las conversaciones se atienden por ANTIGÜEDAD, no por el orden en que Meta
   * las puso en el array. Importa cuando se llega al tope: con el orden de
   * llegada, el que quedaba fuera podía ser quien escribió primero, mientras se
   * atendía a alguien que escribió cuarenta segundos después.
   */
  const grupos = [...porNumero.entries()].sort(
    (a, b) =>
      Math.min(...a[1].map((m) => m.sentAt.getTime())) -
      Math.min(...b[1].map((m) => m.sentAt.getTime())),
  );

  /*
   * La espera va AQUÍ, una sola vez para toda la entrega, y no dentro del
   * bucle: metida en el bucle, tres conversaciones a la vez costarían quince
   * segundos de los sesenta que da Vercel, y las últimas se quedarían sin
   * atender por esperar a personas que no tienen nada que ver entre sí.
   */
  if (grupos.length && env.BOT_ESPERA_ANTES_DE_CONTESTAR_MS > 0) {
    await dormir(env.BOT_ESPERA_ANTES_DE_CONTESTAR_MS);
  }

  for (const [telefono, mensajes] of grupos) {
    mensajes.sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());

    /*
     * Si mientras esperábamos llegó algo más nuevo de esta misma persona, esta
     * entrega se calla. No se marca nada a propósito: los mensajes se quedan
     * sin atender y los recoge la otra entrega, que contestará una sola vez con
     * la frase entera delante.
     */
    /*
     * La comparación es contra MIS mensajes, no contra todo el grupo, y la
     * diferencia decide si el arreglo funciona o no.
     *
     * El grupo lleva también los rezagados, que son los mensajes sin atender
     * que esta entrega recogió de la base. Si tres entregas arrancan casi a la
     * vez, las tres recogen los tres mensajes y las tres se ven «completas»:
     * ninguna encuentra nada más nuevo y las tres contestan, que es justo lo
     * que había que evitar.
     *
     * Mirando solo lo que trajo ESTA entrega, la regla queda: contesta quien
     * trae el mensaje más nuevo de esa persona. De tres entregas simultáneas
     * eso lo cumple exactamente una, y las otras dos ceden sin marcar nada.
     */
    const propios = mensajes.filter((m) => deEstaEntrega.has(m.wamid));
    const ultimo = propios[propios.length - 1];
    if (
      env.BOT_ESPERA_ANTES_DE_CONTESTAR_MS > 0 &&
      ultimo !== undefined &&
      (await siguioEscribiendo(telefono, ultimo, deEstaEntrega))
    ) {
      log.info('siguió escribiendo: contesta la otra entrega', { mensajes: mensajes.length });
      resultado.cedidos += 1;
      continue;
    }

    /*
     * LO QUE LLEGÓ MIENTRAS SE ESPERABA entra en este mismo grupo.
     *
     * Se vio en producción con tres mensajes seguidos —«hola», «quisiera
     * saber», «si atienden el domingo…»— escritos en el mismo segundo. Cada uno
     * llegó en su entrega; la que tenía que contestar (por el desempate de
     * `esPosterior`) había recogido sus rezagados ANTES de que el tercero
     * estuviera guardado, así que contestó «¿en qué le puedo colaborar?» a un
     * «hola, quisiera saber», y la entrega del tercero cedió. La pregunta se
     * quedó sin contestar. Ahora, ya decidido que contesta esta, se vuelve a
     * mirar la base y se suma lo que haya llegado de esa persona.
     */
    if (env.BOT_ESPERA_ANTES_DE_CONTESTAR_MS > 0) {
      await sumarLoQueLlego(telefono, mensajes);
    }

    if (!opciones.retomando && (await hayAlguienAtendiendo(telefono))) {
      /*
       * El comprobante que pidió recepción llega justo ahora: se guarda igual,
       * para que se vea en el panel. Sin esto, con alguien atendiendo, el
       * archivo no se bajaba nunca (el enlace de Meta caduca en minutos).
       * `guardarArchivo` no lanza y no repite lo ya guardado.
       */
      for (const m of mensajes) {
        const a = archivoDe(m);
        if (a && a.tipo !== 'sticker') await guardarArchivo(a);
      }
      /*
       * Se marca igual que cualquier escalado —`handledAt` y el aviso— para que
       * la conversación siga saliendo en la bandeja de quien la está
       * atendiendo. Lo único que no se hace es MANDAR nada.
       */
      await marcar(mensajes, {
        respuesta: '',
        escalar: true,
        motivoEscalado: MOTIVO_ALGUIEN_ATIENDE,
        origen: 'respaldo',
      }).catch((fallo) =>
        log.error('no se pudo marcar la conversación que atiende una persona', {
          detalle: String(fallo).slice(0, 200),
        }),
      );
      resultado.cedidos += 1;
      continue;
    }

    if (atendidas >= CONVERSACIONES_POR_ENTREGA) {
      /*
       * SE DEJA SIN MARCAR, a propósito. Antes se marcaba para la bandeja
       * («el bot no alcanzó, contéstale tú»), pero nadie mira la bandeja: el
       * dueño quiere el chat automático. Sin `handledAt`, estos mensajes los
       * recoge `rezagadosDe` en cuanto esa persona vuelva a escribir —o la
       * siguiente entrega de Meta, que suele llegar en segundos— y se
       * contestan con todo delante. Pasadas seis horas, ahí sí van a la
       * bandeja, que es lo mismo que pasa con cualquier rezagado.
       */
      log.warn('tope de conversaciones por entrega: se deja para la siguiente', {
        mensajes: mensajes.length,
      });
      resultado.cedidos += 1;
      continue;
    }
    atendidas += 1;

    /*
     * ¿Sabemos el teléfono de esta persona, o solo su BSUID?
     *
     * `fromPhone` guarda el teléfono cuando Meta lo da y el BSUID cuando no, así
     * que si coincide con `fromUserId` es que teléfono no hay. La diferencia no
     * es cosmética: con teléfono el bot puede agendar sin preguntar nada más, y
     * sin él tiene que pedirlo —una clínica no puede dejar una cita sin un
     * número al que llamar si hay que mover la hora—. La herramienta de agendar
     * ya lo pide sola cuando no lo recibe, así que basta con no mentirle.
     */
    const bsuid = mensajes.find((m) => m.fromUserId)?.fromUserId ?? null;
    const telefonoReal = bsuid && telefono === bsuid ? undefined : telefono;
    /** Si al paciente ya le salió algo. El `catch` de abajo lo necesita. */
    let yaSeLeEscribio = false;

    /*
     * NOTAS DE VOZ (27/10): se transcriben y se contestan como si las hubiera
     * escrito (ver `notaDeVoz.ts`). En la base queda lo que dijo, con un 🎤
     * delante, para que el panel lo enseñe junto al audio y el bot lo tenga en
     * el historial. Si no se pudo transcribir, sigue como archivo, como antes.
     */
    for (const m of mensajes) {
      const audio = archivoDe(m);
      if (!audio || audio.tipo !== 'audio') continue;
      const yaEscrito = m.body?.startsWith(MARCA_DE_VOZ) ? m.body.slice(MARCA_DE_VOZ.length).trim() : null;
      const dicho = yaEscrito || (await transcribirNotaDeVoz(audio));
      if (!dicho) continue;
      m.body = dicho;
      m.kind = 'text';
      if (!yaEscrito) {
        await prisma.whatsappMessage
          .updateMany({ where: { wamid: m.wamid }, data: { body: `${MARCA_DE_VOZ}${dicho}` } })
          .catch((fallo) => log.warn('no se pudo guardar la transcripción', { detalle: String(fallo).slice(0, 150) }));
      }
    }

    /*
     * FOTOS, DOCUMENTOS Y NOTAS DE VOZ: se guardan, se le pasan al equipo y al
     * paciente se le dice eso (ver `archivosDelChat.ts`). Si en el grupo hay
     * además texto suelto, ese texto lo contesta el bot como siempre.
     */
    const conArchivo = mensajes.map((m) => ({ m, a: archivoDe(m) }));
    const archivos = conArchivo.filter((x): x is { m: MensajeEntrante; a: ArchivoEntrante } => x.a !== null);
    if (archivos.length) {
      const deVerdad = archivos.filter((x) => x.a.tipo !== 'sticker');
      /*
       * Con pie de foto («quiero una cita para esto») hay algo que contestar:
       * eso lo contesta el bot como siempre, y el archivo igual va al equipo.
       */
      /*
       * Un mensaje sin texto que no es archivo («unsupported», 23/11, (nombre):
       * mandó las fotos de su valoración virtual y una llegó así) no es algo que
       * contestar: con él en el grupo se le decía «no puedo abrir fotos».
       */
      const soloArchivos = conArchivo.every((x) => (x.a !== null && !x.a.pie) || (x.a === null && !x.m.body?.trim()));
      try {
        if (deVerdad.length) {
          await pasarArchivosAlEquipo(telefono, telefonoReal, bsuid, mensajes, deVerdad.map((x) => x.a));
        }
        if (soloArchivos) {
          /*
           * UN STICKER AL RECORDATORIO (30/11, (nombre)): no se contestaba nada y la
           * cita se quedaba sin confirmar. Si lo último del chat es el
           * recordatorio de una cita por confirmar, se le pregunta si viene.
           */
          const respuesta = paraLaLinea(
            deVerdad.length ? await acuseDeArchivos(telefono, deVerdad.map((x) => x.a)) : await alStickerDelRecordatorio(telefono),
          );
          if (respuesta) {
            const envio = await sendText({ telefono: telefonoReal, userId: bsuid }, respuesta);
            if (envio.sent) resultado.enviados += 1;
          }
          await marcar(mensajes, { respuesta, escalar: false, origen: 'politica' });
          resultado.contestados += 1;
          continue;
        }
      } catch (fallo) {
        log.error('falló pasar los archivos al equipo', { detalle: String(fallo).slice(0, 200) });
        if (soloArchivos) {
          await marcarLoMinimo(mensajes, 'Mandó un archivo y no se pudo pasar al equipo: revísalo.').catch(() => {});
          continue;
        }
      }
    }

    /*
     * LE CONTESTA A UNA PERSONA DEL CENTRO, aunque haya pasado más de tres
     * horas (3/11, (nombre)). Recepción le escribió por el panel «se puede a
     * partir de las 4:30»; ella contestó al día siguiente «está bien, a esa
     * hora estoy ahí», y el bot —que ya no veía ese mensaje— le dijo «la
     * esperamos hoy a las 7:30», que es lo que seguía en el sistema. Si lo
     * último que se le escribió fue de una persona (en las últimas 24 horas),
     * la respuesta es para esa persona: el bot no contesta y le avisa al equipo
     * por WhatsApp para que le respondan desde ahí. Un «gracias» suelto ni
     * siquiera se avisa.
     */
    const delPanel = opciones.retomando ? null : await leContestaAlPanel(telefono, mensajes[0].sentAt);
    if (delPanel) {
      const loQueDijo = mensajes
        .map((m) => m.body?.trim())
        .filter(Boolean)
        .join(' / ');
      if (loQueDijo && !esSoloUnaCortesia(loQueDijo)) {
        const avisado = await avisarAlEquipo({
          clave: telefono,
          bsuid,
          telefono: telefonoReal,
          nombre: mensajes.find((m) => m.profileName)?.profileName ?? undefined,
          pregunta: loQueDijo,
          motivo:
            `Le contestó a lo que le escribieron desde el panel («${delPanel.slice(0, 140)}»). ` +
            'El bot no le contestó para no contradecirlos',
        }).catch(() => false);
        if (!avisado) await anotarQueElAvisoNoSalio(mensajes).catch(() => {});
      }
      await marcar(mensajes, {
        respuesta: '',
        escalar: true,
        motivoEscalado: MOTIVO_LE_CONTESTA_AL_PANEL,
        origen: 'respaldo',
      }).catch((fallo) =>
        log.error('no se pudo marcar la respuesta a una persona del centro', { detalle: String(fallo).slice(0, 200) }),
      );
      resultado.cedidos += 1;
      continue;
    }

    /*
     * LA PRIMERA VEZ QUE ESCRIBE (26/12): el saludo de la clínica, solo. Si lo
     * único que dijo fue «hola», con eso queda contestado; si además preguntó
     * algo, el bot le contesta enseguida, sabiendo que ya se saludó.
     */
    let saludo = '';
    try {
      if (await leTocaLaBienvenida(telefono, bsuid, mensajes.map((m) => m.wamid))) {
        const envio = await sendText({ telefono: telefonoReal, userId: bsuid }, BIENVENIDA);
        if (envio.sent) {
          saludo = BIENVENIDA;
          resultado.enviados += 1;
        }
      }
    } catch (fallo) {
      log.warn('no se pudo mandar el saludo de bienvenida', { detalle: String(fallo).slice(0, 150) });
    }
    const loQueEscribio = mensajes
      .map((m) => m.body?.trim())
      .filter(Boolean)
      .join('\n');
    if (saludo && loQueEscribio && soloSaludo(loQueEscribio)) {
      await marcar(mensajes, { respuesta: saludo, escalar: false, origen: 'politica' }).catch((fallo) =>
        log.error('no se pudo marcar el saludo', { detalle: String(fallo).slice(0, 150) }),
      );
      resultado.contestados += 1;
      continue;
    }

    try {
      /*
       * Una sola lectura de la conversación, dos usos: la ventana que se le
       * manda al modelo y la charla completa de la que se sacan los datos que no
       * se pueden perder (el nombre, sobre todo). Ver `conversacionDe`.
       */
      const charla = await conversacionDe(telefono, mensajes[0].sentAt);

      let salida = await responder({
        canal: 'whatsapp',
        /*
         * Los mensajes del grupo se juntan en uno. Se separan con un salto de
         * línea y no con un espacio para que el modelo vea que fueron turnos
         * distintos: «hola quiero una cita para mañana» y «hola / quiero una
         * cita / para mañana» se entienden igual, pero el segundo deja claro
         * que el último es el que manda.
         */
        texto: loQueEscribio,
        telefono: telefonoReal,
        /*
         * La clave de la conversación va ADEMÁS del teléfono, y no es lo
         * mismo: aquí `telefono` es la clave con la que se agrupan las filas
         * —el número de Meta o su BSUID— mientras que `telefonoReal` se queda
         * vacío justo cuando es un BSUID. El cerebro necesita la clave para
         * saber qué citas nacieron de este chat, que es lo único que prueba
         * quién escribe cuando Meta no manda el número.
         */
        claveDeLaConversacion: telefono,
        nombrePerfil: mensajes.find((m) => m.profileName)?.profileName ?? undefined,
        historial: saludo ? [...charla.turnos, { de: 'bot' as const, texto: saludo }] : charla.turnos,
        conversacion: charla.completa,
      });

      /*
       * En la línea del doctor, las frases FIJAS del bot que hablan de «la
       * doctora» se dicen de él (26/12). Lo que redactó el modelo no se toca:
       * ya leyó un prompt dicho del doctor, y si nombra a la doctora es porque
       * habla de ella (por ejemplo, para darle su número).
       */
      if (salida.origen !== 'ia') {
        salida = {
          ...salida,
          respuesta: paraLaLinea(salida.respuesta),
          motivoEscalado: salida.motivoEscalado && paraLaLinea(salida.motivoEscalado),
        };
      }

      /*
       * ALGUIEN CONTESTÓ MIENTRAS EL BOT PENSABA (29/12, coexistencia). Se miraba
       * solo antes de pensar; si en esos segundos escribían desde el celular o el
       * panel, le llegaban las dos respuestas. Si el bot ya dejó una cita hecha,
       * sí se le dice: callarlo sería peor.
       */
      if (!salida.citaId && (await hayAlguienAtendiendo(telefono))) {
        await marcar(mensajes, { respuesta: saludo, escalar: true, motivoEscalado: MOTIVO_ALGUIEN_ATIENDE, origen: 'respaldo' });
        resultado.cedidos += 1;
        continue;
      }
      resultado.contestados += 1;

      /*
       * Primero se ENVÍA y después se marca. Al revés, un fallo al marcar
       * dejaría el mensaje como no contestado y la siguiente pasada —o el
       * reintento de Meta— le escribiría otra vez al paciente. Marcar de más es
       * un mensaje perdido en la bandeja; enviar de más es el bot hablando dos
       * veces.
       */
      if (salida.respuesta) {
        // Con teléfono se manda a `to`; sin él, al BSUID. Lo resuelve `sendText`.
        let envio = await sendText({ telefono: telefonoReal, userId: bsuid }, salida.respuesta);
        if (!envio.sent) {
          /*
           * UN reintento antes de rendirse: un 429 o un corte de red de Meta se
           * curan en un segundo, y nadie va a reenviarlo a mano.
           */
          await dormir(1_500);
          envio = await sendText({ telefono: telefonoReal, userId: bsuid }, salida.respuesta);
        }
        if (envio.sent) {
          yaSeLeEscribio = true;
          resultado.enviados += 1;
          /*
           * Lo que va DETRÁS: los textos del centro (el aviso de la valoración
           * gratuita) y los archivos (el video de cómo llegar). Se anota en la
           * respuesta guardada para que el panel enseñe que salió.
           */
          const extras = await mandarLoQueSigue({ telefono: telefonoReal, userId: bsuid }, salida);
          if (extras.length) salida = { ...salida, respuesta: [salida.respuesta, ...extras].join('\n\n') };
        } else {
          /*
           * Un envío que no sale es EXACTAMENTE el caso que tiene que ver una
           * persona, y antes solo dejaba un aviso en el log. La fila quedaba
           * con `replyText` puesto, como si la respuesta se hubiera entregado:
           * el paciente escribió, no recibió nada, y en la base parecía
           * contestado. Un token caducado o un 429 de Meta vaciaban el buzón en
           * silencio.
           */
          log.warn('no se pudo enviar la respuesta', { razon: envio.reason.slice(0, 120) });
          salida = {
            ...salida,
            escalar: true,
            /*
             * Se juntan con `juntarMotivos` y no con un `join`: cada motivo
             * lleva dentro una frase para el mostrador y un detalle técnico
             * detrás de una marca. Pegándolos a lo bruto, el detalle del
             * primero se quedaba en medio y, al recortarlo para la bandeja, se
             * llevaba por delante la frase del segundo —que aquí es la más
             * importante de las dos: que al paciente no le llegó nada—.
             */
            motivoEscalado: juntarMotivos(
              salida.motivoEscalado,
              motivoConDetalle(
                'La respuesta no le llegó al paciente por WhatsApp. Escríbele tú.',
                envio.reason.slice(0, 80),
              ),
            ),
          };
        }
      }

      if (salida.escalar) resultado.escalados += 1;

      /* En el panel se ve también el saludo que le salió delante. */
      await marcar(mensajes, saludo ? { ...salida, respuesta: [saludo, salida.respuesta].filter(Boolean).join('\n\n') } : salida);

      if (salida.pedirAyuda) {
        const avisado = await avisarAlEquipo({
          clave: telefono,
          bsuid,
          telefono: telefonoReal,
          nombre: mensajes.find((m) => m.profileName)?.profileName ?? undefined,
          pregunta:
            salida.pedirAyuda.pregunta ??
            (mensajes
              .map((m) => m.body?.trim())
              .filter(Boolean)
              .join(' / ') ||
              '(mandó un archivo o un audio)'),
          motivo: paraLaLinea(salida.pedirAyuda.motivo),
          cadaPreguntaCuenta: salida.pedirAyuda.cadaPreguntaCuenta,
          /*
           * 24/10: a la doctora ya no se le reenvían pacientes (se les da el
           * WhatsApp del asistente clínico). Lo que se avisa va al equipo.
           * 30/10: y a ella también (undefined = equipo + doctora, ver
           * `numerosParaAvisar`).
           */
          numeros: salida.pedirAyuda.soloLaDoctora
            ? soloALaDoctora()
            : salida.pedirAyuda.tambienLaDoctora
              ? numerosParaAvisar()
              : undefined,
        });
        if (!avisado) await anotarQueElAvisoNoSalio(mensajes);
      }
    } catch (fallo) {
      /*
       * Que una conversación revienta no puede llevarse las demás por delante.
       * Se anota, se marca para que la vea una persona, y se sigue con la
       * siguiente: el paciente de al lado no tiene culpa.
       */
      log.error('falló atender una conversación', { detalle: String(fallo).slice(0, 200) });
      /*
       * Se marca con `soloLoMinimo`: `handledAt` y el aviso, sin tocar el
       * `replyText` ni el `appointmentId`. El fallo puede haber ocurrido
       * DESPUÉS de enviarle la respuesta al paciente y de crearle la cita, y
       * una marca completa los borraba: quedaba una cita creada sin rastro en
       * la conversación y una respuesta entregada que en la base no existía.
       */
      /*
       * Si al paciente no le salió nada, se le dice algo. Nadie del centro va a
       * contestar por el bot, y un silencio es lo peor que le puede pasar a
       * quien escribe. Si el fallo vino DESPUÉS de enviarle la respuesta, no se
       * le escribe dos veces.
       */
      if (!yaSeLeEscribio) {
        const disculpa =
          'Disculpe, tuve un problema para responderle. Ya se lo pasé al equipo del centro y le ' +
          'escribimos por aquí en cuanto podamos.';
        await sendText({ telefono: telefonoReal, userId: bsuid }, disculpa).catch(() => null);
      }
      await marcarLoMinimo(mensajes, 'El bot falló atendiendo este mensaje.').catch(() => {});
      await avisarAlEquipo({
        clave: telefono,
        bsuid,
        telefono: telefonoReal,
        nombre: mensajes.find((m) => m.profileName)?.profileName ?? undefined,
        pregunta: mensajes.map((m) => m.body?.trim()).filter(Boolean).join(' / ') || '(sin texto)',
        motivo: 'Falla técnica del bot atendiendo el mensaje',
        numeros: await aQuienAvisar(telefonoReal, telefono),
      });
      resultado.escalados += 1;
    }
  }

  return resultado;
}

/**
 * LOS QUE SE QUEDARON SIN CONTESTAR, de cualquier número.
 *
 * El dueño dejó el chat en automático —«haz de cuenta que nadie estará
 * pendiente»—, así que un mensaje sin contestar ya no lo recoge nadie del
 * mostrador. Pasa en tres casos, todos reales:
 *
 *   · la entrega llegó con más conversaciones que `CONVERSACIONES_POR_ENTREGA`
 *     y las que sobraron se dejaron para después;
 *   · Vercel cortó la función a los 60 segundos con el bot a medias;
 *   · el guardado del webhook se cayó y Meta reintentó (ver `rezagadosDe`).
 *
 * `rezagadosDe` ya los arrastraba, pero solo cuando ESA persona volvía a
 * escribir. Esto se llama en cada entrega del webhook —también en las de
 * estados (enviado, entregado, leído), que llegan a los pocos segundos de
 * cada respuesta del bot—, así que lo pendiente se contesta en cuestión de un
 * minuto aunque la persona no vuelva a escribir.
 *
 * Tres cuidados para no contestar dos veces:
 *   · solo mensajes de más de `PENDIENTE_DESDE_MS`: lo más nuevo puede estar
 *     en manos de otra entrega que todavía no ha terminado (60 s como mucho);
 *   · un número con algo más nuevo que eso se deja entero: la entrega que lo
 *     atiende arrastrará también lo viejo;
 *   · cada conversación se RECLAMA antes de contestarla, sellando `handledAt`
 *     con una marca propia. Si otra entrega se adelantó en algún mensaje, se
 *     devuelve lo reclamado y se deja.
 */
/**
 * LO QUE EL BOT NO CONTESTÓ PORQUE ALGUIEN DEL CENTRO ESTABA ATENDIENDO, Y QUE
 * NADIE CONTESTÓ DESPUÉS (23/11, el dueño, con Luz (nombre)). Recepción le contestó
 * desde el panel «sí puede usar ese sérum», ella dijo «Muchas gracias», y como
 * alguien estaba atendiendo, el bot no contestó. Nadie le dio a «Ya la atendí»
 * y la conversación se quedó tres días en la bandeja.
 *
 * Pasadas CINCO HORAS sin que nadie del centro le escriba, el bot retoma: le
 * contesta lo que dejó escrito, con la conversación delante (lo que le dijo
 * recepción incluido). Solo dentro de las 20 horas: después, WhatsApp ya no
 * deja escribirle texto libre y una respuesta de un día para otro no ayuda.
 * Lo llama la pasada de cada hora (ver `api/cron/calendario`), solo de día.
 */
export const MOTIVO_BOT_APAGADO = 'El bot está apagado en este número. Contéstele usted.';
export const MOTIVO_ALGUIEN_ATIENDE = 'Lo está atendiendo alguien del centro: el bot no contestó.';
export const MOTIVO_LE_CONTESTA_AL_PANEL = 'Le contesta a lo que le escribió una persona del centro: el bot no contestó.';
const MOTIVO_RETOMA = 'El bot retomó la conversación: nadie del centro contestó en 5 horas.';
export const ESPERA_ANTES_DE_RETOMAR_MS = 5 * 60 * 60_000;
const RETOMAR_HASTA_MS = 20 * 60 * 60_000;
const RETOMADAS_POR_PASADA = 5;

export async function retomarLasQueEsperan(ahora = new Date()): Promise<string> {
  const filas = await prisma.whatsappMessage.findMany({
    where: {
      needsHumanReason: { in: [MOTIVO_ALGUIEN_ATIENDE, MOTIVO_LE_CONTESTA_AL_PANEL] },
      humanHandledAt: null,
      OR: [{ replyText: null }, { replyText: '' }],
      sentAt: { gte: new Date(ahora.getTime() - RETOMAR_HASTA_MS), lte: new Date(ahora.getTime() - ESPERA_ANTES_DE_RETOMAR_MS) },
    },
    orderBy: { sentAt: 'asc' },
    take: 100,
  });
  if (!filas.length) return 'ninguna esperando';

  /* Con dos líneas, el chat con la doctora y el chat con el doctor son dos conversaciones. */
  const varias = await hayVariasLineas();
  const otras = varias ? await phoneIdsDeOtrosMedicos() : [];
  const porNumero = new Map<string, typeof filas>();
  for (const fila of filas) {
    const clave = varias ? `${fila.fromPhone}|${otras.includes(fila.toPhoneId) ? fila.toPhoneId : ''}` : fila.fromPhone;
    porNumero.set(clave, [...(porNumero.get(clave) ?? []), fila]);
  }

  const reclamados: MensajeEntrante[] = [];
  let conversaciones = 0;
  for (const [, lista] of porNumero) {
    const telefono = lista[0].fromPhone;
    if (conversaciones >= RETOMADAS_POR_PASADA) break;
    const ultimo = lista[lista.length - 1];
    /*
     * Nada después: ni otra respuesta del panel o del equipo, ni del bot, ni un
     * mensaje nuevo de la persona (ese lo atiende el camino normal y arrastra
     * lo de antes). Si alguien del centro escribió después, sigue siendo suyo.
     */
    const deSuLinea = varias ? await filtroDeLaLinea(await lineaDelPhoneId(ultimo.toPhoneId)) : {};
    const despues = await prisma.whatsappMessage.findFirst({
      where: { ...deSuLinea, fromPhone: telefono, sentAt: { gt: ultimo.sentAt } },
      select: { wamid: true },
    });
    if (despues) continue;
    const delPanel = await prisma.whatsappMessage.findFirst({
      where: { ...deSuLinea, fromPhone: telefono, kind: CLASE_DEL_PANEL },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    });
    const suyos = lista.filter((f) => !delPanel || f.sentAt > delPanel.sentAt);
    if (!suyos.length) continue;
    const ids = suyos.map((f) => f.wamid);
    /* Se reclama cambiando el motivo: dos pasadas cruzadas no contestan dos veces. */
    const { count } = await prisma.whatsappMessage.updateMany({
      where: { wamid: { in: ids }, needsHumanReason: { in: [MOTIVO_ALGUIEN_ATIENDE, MOTIVO_LE_CONTESTA_AL_PANEL] } },
      data: { needsHumanReason: MOTIVO_RETOMA },
    });
    if (count !== ids.length) continue;
    conversaciones += 1;
    reclamados.push(
      ...suyos.map((fila) => ({
        wamid: fila.wamid,
        fromPhone: fila.fromPhone,
        fromUserId: fila.fromUserId,
        toPhoneId: fila.toPhoneId,
        kind: fila.kind,
        body: fila.body,
        profileName: fila.profileName,
        sentAt: fila.sentAt,
        raw: fila.raw as MensajeEntrante['raw'],
      })),
    );
  }
  if (!reclamados.length) return 'ninguna para retomar';
  log.info('el bot retoma conversaciones que nadie del centro contestó', { conversaciones });
  const r = await atenderEntrantes(reclamados, { retomando: true });
  return `retomadas ${conversaciones} (contestadas ${r.contestados})`;
}

const PENDIENTE_DESDE_MS = 75_000;
const PENDIENTES_POR_ENTREGA = 2;

export async function atenderPendientes(): Promise<Atencion | null> {
  const ahora = Date.now();
  const filas = await prisma.whatsappMessage.findMany({
    where: {
      handledAt: null,
      kind: { not: CLASE_DEL_PANEL },
      sentAt: { gte: new Date(ahora - HORAS_DE_RESCATE * 60 * 60_000) },
    },
    orderBy: { sentAt: 'asc' },
    take: 40,
  });
  if (!filas.length) return null;

  const varias = await hayVariasLineas();
  const otras = varias ? await phoneIdsDeOtrosMedicos() : [];
  const porNumero = new Map<string, typeof filas>();
  for (const fila of filas) {
    const clave = varias ? `${fila.fromPhone}|${otras.includes(fila.toPhoneId) ? fila.toPhoneId : ''}` : fila.fromPhone;
    const lista = porNumero.get(clave) ?? [];
    lista.push(fila);
    porNumero.set(clave, lista);
  }

  const reclamados: MensajeEntrante[] = [];
  let grupos = 0;
  for (const [, lista] of porNumero) {
    if (grupos >= PENDIENTES_POR_ENTREGA) break;
    // Algo de este número es reciente: lo está atendiendo otra entrega.
    if (lista.some((f) => f.sentAt.getTime() > ahora - PENDIENTE_DESDE_MS)) continue;

    const ids = lista.map((f) => f.wamid);
    // Una marca propia, para saber luego qué filas selló ESTA entrega.
    const marca = new Date(ahora - 1 - Math.floor(Math.random() * 100_000));
    const { count } = await prisma.whatsappMessage.updateMany({
      where: { wamid: { in: ids }, handledAt: null },
      data: { handledAt: marca },
    });
    if (count !== ids.length) {
      if (count > 0) {
        await prisma.whatsappMessage.updateMany({
          where: { wamid: { in: ids }, handledAt: marca },
          data: { handledAt: null },
        });
      }
      continue;
    }

    grupos += 1;
    reclamados.push(
      ...lista.map((fila) => ({
        wamid: fila.wamid,
        fromPhone: fila.fromPhone,
        fromUserId: fila.fromUserId,
        toPhoneId: fila.toPhoneId,
        kind: fila.kind,
        body: fila.body,
        profileName: fila.profileName,
        sentAt: fila.sentAt,
        raw: fila.raw as MensajeEntrante['raw'],
      })),
    );
  }

  if (!reclamados.length) return null;
  log.warn('se contestan mensajes que se habían quedado sin respuesta', {
    conversaciones: grupos,
    mensajes: reclamados.length,
  });
  return atenderEntrantes(reclamados);
}

/**
 * Mensajes de estos mismos números que se quedaron sin atender.
 *
 * Existen de verdad, no en teoría: si el guardado se cae a mitad de un lote, la
 * ruta devuelve 500 para que Meta reintente, pero lo que ya se había guardado
 * ya no vuelve como «nuevo» en el reintento —el `wamid` único lo descarta—. Esos
 * mensajes se quedaban con `handledAt` en null para siempre: el paciente nunca
 * recibía respuesta y en la bandeja tampoco aparecían, porque la bandeja mira
 * `needsHuman` y nadie se lo había puesto. Un mensaje perdido del todo.
 *
 * Al recogerlos aquí, el siguiente mensaje de esa misma persona los arrastra y
 * se contestan juntos, que es además como los lee ella: como una conversación.
 *
 * Solo de los números que escriben ahora, y solo de las últimas horas. Barrer
 * la tabla entera convertiría cada webhook en una consulta grande, y contestar
 * a algo de hace tres días es peor que no contestar.
 */
const HORAS_DE_RESCATE = 6;

async function rezagadosDe(nuevos: MensajeEntrante[]): Promise<MensajeEntrante[]> {
  if (!nuevos.length) return [];
  const telefonos = [...new Set(nuevos.map((m) => m.fromPhone))];
  const yaEstan = new Set(nuevos.map((m) => m.wamid));

  try {
    const filas = await prisma.whatsappMessage.findMany({
      where: { ...(await filtroDeLinea()), fromPhone: { in: telefonos }, handledAt: null, kind: { not: TIPO_REACCION } },
      orderBy: { sentAt: 'asc' },
      take: 30,
    });

    const sueltos = filas
      .filter((fila) => !yaEstan.has(fila.wamid))
      .map((fila) => ({
        wamid: fila.wamid,
        fromPhone: fila.fromPhone,
        fromUserId: fila.fromUserId,
        toPhoneId: fila.toPhoneId,
        kind: fila.kind,
        body: fila.body,
        profileName: fila.profileName,
        sentAt: fila.sentAt,
        raw: fila.raw as MensajeEntrante['raw'],
      }));

    if (!sueltos.length) return [];

    /*
     * Los recientes se contestan junto con lo que acaba de llegar. Los viejos
     * NO: contestar hoy a algo de hace tres días es peor que no contestar, y
     * encima con la hora y el día de entonces. Pero tampoco se quedan tirados
     * —que es lo que pasaba antes—: se marcan para que aparezcan en la bandeja
     * y los vea una persona, que es lo único sensato que se puede hacer con un
     * mensaje viejo sin responder.
     */
    const corte = Date.now() - HORAS_DE_RESCATE * 60 * 60_000;
    const recientes = sueltos.filter((m) => m.sentAt.getTime() >= corte);
    const viejos = sueltos.filter((m) => m.sentAt.getTime() < corte);

    if (viejos.length) {
      await marcarLoMinimo(
        viejos,
        'Quedó sin contestar y ya pasó demasiado tiempo para que lo haga el bot.',
      ).catch(() => {});
      log.warn('mensajes viejos sin atender, se mandan a la bandeja', { cuantos: viejos.length });
    }

    if (recientes.length) {
      log.info('se recogen mensajes sin atender', { cuantos: recientes.length });
    }
    return recientes;
  } catch (fallo) {
    // Que no se puedan recoger no puede impedir atender lo que acaba de llegar.
    log.warn('no se pudieron buscar los mensajes sin atender', {
      detalle: String(fallo).slice(0, 150),
    });
    return [];
  }
}

/**
 * Cuánto silencio hace falta para que lo siguiente sea otra conversación.
 *
 * Tres horas. Sale de un caso real: a las 5:59 de la tarde el bot preguntó «¿a
 * nombre de quién?», nadie contestó, y a las 8:22 llegó un «hola». Con la
 * ventana de 24 horas, para el modelo ese «hola» no era un saludo: era la
 * respuesta pendiente de hacía dos horas y media, así que repitió la pregunta
 * del nombre. Quien escribió creyó que el bot solo sabía agendar citas.
 *
 * Tres y no una: alguien que sale a buscar la cédula, atiende a un paciente o
 * mira su agenda tarda bastante más de una hora en volver, y hacerle repetir
 * todo lo que ya dijo es peor que seguir el hilo de más. Y tres y no
 * veinticuatro porque volver a escribir pasada la tarde, en la práctica, es
 * empezar de nuevo.
 */
const HUECO_QUE_REINICIA_MS = 3 * 60 * 60_000;

/**
 * Los turnos anteriores de esta conversación, del más viejo al más nuevo.
 *
 * Se corta en `antesDe` —la hora del mensaje que se está atendiendo— para no
 * meter en el historial el mensaje actual, que ya va aparte. Se corta a las 24
 * horas en la consulta: una conversación de la semana pasada no es contexto, es
 * otra conversación, y arrastrarla hace que el bot conteste a lo de entonces.
 *
 * Y se corta, además, EN EL PRIMER SILENCIO LARGO. Lo que define una
 * conversación no es el día en que ocurrió, es que los mensajes vengan
 * seguidos: entre dos mensajes separados por media tarde no hay hilo que
 * continuar. El recorrido va del más nuevo al más viejo y se para en cuanto
 * encuentra un hueco, de forma que lo que queda es la última tanda y no una
 * mezcla de dos charlas distintas del mismo día.
 *
 * El hueco se mide también contra `antesDe`, no solo entre filas viejas: si el
 * mensaje que estamos atendiendo llega tres horas después del anterior, el
 * historial queda VACÍO y el bot saluda, que es justo lo que tenía que pasar.
 */
export async function historialDe(
  telefono: string,
  antesDe: Date,
): Promise<Array<{ de: 'persona' | 'bot'; texto: string }>> {
  return (await conversacionDe(telefono, antesDe)).turnos;
}

/**
 * La conversación, en sus dos formas, con UNA sola consulta.
 *
 * `turnos` es la ventana que se le manda al modelo, recortada. `completa` es todo
 * lo que sobrevivió a los dos cortes —las 24 horas y el silencio de tres horas—
 * sin recortar, y es de ahí de donde se sacan los datos que tienen que viajar
 * siempre (`loQueYaSeSabe`).
 *
 * Las dos salen de la misma consulta y de la misma lista de filas, y eso no es
 * una optimización: es lo que garantiza que no puedan discrepar. Con dos
 * consultas, un mensaje que entrara entre una y otra haría que la ventana y los
 * datos recordados hablaran de dos conversaciones distintas. Y además es lo que
 * hace que el reinicio de tres horas siga valiendo para TODO: pasado el silencio,
 * ni hay turnos ni hay datos recordados, así que un «hola» sigue siendo un
 * saludo y el bot no arranca diciéndole su nombre a alguien que acaba de empezar.
 */
export async function conversacionDe(
  telefono: string,
  antesDe: Date,
): Promise<{
  turnos: Array<{ de: 'persona' | 'bot'; texto: string }>;
  completa: Array<{ de: 'persona' | 'bot'; texto: string }>;
}> {
  const desde = new Date(antesDe.getTime() - 24 * 60 * 60_000);

  const filas = await prisma.whatsappMessage.findMany({
    /* Las reacciones no son turnos de la conversación: el modelo no las ve. */
    where: { ...(await filtroDeLinea()), fromPhone: telefono, sentAt: { gte: desde, lt: antesDe }, kind: { not: TIPO_REACCION } },
    orderBy: { sentAt: 'desc' },
    take: FILAS_A_LEER,
    select: { body: true, replyText: true, sentAt: true },
  });

  /*
   * De la más nueva a la más vieja, parando en el primer silencio largo.
   *
   * `limite` empieza en la hora del mensaje que se está atendiendo y va bajando
   * con cada fila aceptada: así el hueco se mide siempre entre dos mensajes
   * CONSECUTIVOS y no contra un punto fijo, que es lo que haría que una charla
   * seguida de dos horas y media se cortara por la mitad.
   */
  const seguidas: typeof filas = [];
  let limite = antesDe.getTime();
  for (const fila of filas) {
    if (limite - fila.sentAt.getTime() >= HUECO_QUE_REINICIA_MS) break;
    seguidas.push(fila);
    limite = fila.sentAt.getTime();
  }

  const turnos: Array<{ de: 'persona' | 'bot'; texto: string }> = [];
  for (const fila of seguidas.reverse()) {
    if (fila.body?.trim()) turnos.push({ de: 'persona', texto: fila.body.trim() });
    if (fila.replyText?.trim()) turnos.push({ de: 'bot', texto: fila.replyText.trim() });
  }
  /*
   * El tope se aplica a los TURNOS, no a las filas, y aquí al final.
   *
   * Cada fila da hasta dos turnos —lo que escribió la persona y lo que contestó
   * el bot—, así que pedir seis filas podía devolver doce turnos: el doble de
   * historial del que dice la constante, viajando entero en cada mensaje
   * siguiente de la conversación. Recortar filas en la consulta tampoco vale,
   * porque hay filas que solo dan un turno (una foto sin respuesta) y entonces
   * el bot se quedaba sin contexto justo cuando más falta hace.
   */
  return { turnos: turnos.slice(-TURNOS_DE_HISTORIAL), completa: turnos };
}

/**
 * Marca lo imprescindible y nada más.
 *
 * Para cuando algo falló a mitad: deja constancia de que el mensaje se miró y
 * de que hace falta una persona, sin pisar lo que sí llegó a pasar. Es la
 * diferencia entre «no sabemos qué ocurrió» y «no ocurrió nada», y la segunda
 * sería mentira.
 */
async function marcarLoMinimo(mensajes: MensajeEntrante[], porQue: string): Promise<void> {
  await prisma.whatsappMessage.updateMany({
    where: { wamid: { in: mensajes.map((m) => m.wamid) } },
    data: { handledAt: new Date(), needsHuman: true, needsHumanReason: porQue },
  });
}

/**
 * Deja escrito en la fila que el aviso al equipo NO salió (sin números, tope
 * por hora, WhatsApp lo rechazó). Al paciente se le dijo que se avisó, así que
 * esto es justo lo que «Calidad del bot» tiene que enseñar (20/10: «que no
 * pase que parezca que todo funciona cuando no»). Nunca lanza.
 */
async function anotarQueElAvisoNoSalio(mensajes: MensajeEntrante[]): Promise<void> {
  try {
    const filas = await prisma.whatsappMessage.findMany({
      where: { wamid: { in: mensajes.map((m) => m.wamid) } },
      select: { wamid: true, needsHumanReason: true },
    });
    for (const f of filas) {
      if (f.needsHumanReason?.includes(MARCA_AVISO_NO_SALIO)) continue;
      await prisma.whatsappMessage.update({
        where: { wamid: f.wamid },
        data: { needsHumanReason: `${f.needsHumanReason ?? ''} ${MARCA_AVISO_NO_SALIO}`.trim() },
      });
    }
  } catch (fallo) {
    log.warn('no se pudo anotar que el aviso no salió', { detalle: String(fallo).slice(0, 150) });
  }
}

/** Deja escrito en la base qué se hizo con cada mensaje del grupo. */
async function marcar(mensajes: MensajeEntrante[], salida: Salida): Promise<void> {
  await prisma.whatsappMessage.updateMany({
    where: { wamid: { in: mensajes.map((m) => m.wamid) } },
    data: {
      handledAt: new Date(),
      /*
       * La respuesta se guarda en el ÚLTIMO mensaje del grupo y no en todos:
       * así la conversación se lee en orden —tres cosas que dijo la persona y
       * una que contestó el bot— en vez de repetir la misma respuesta tres
       * veces debajo de cada línea.
       */
      needsHuman: salida.escalar,
      needsHumanReason: salida.motivoEscalado ?? null,
      appointmentId: salida.citaId ?? null,
    },
  });

  const ultimo = mensajes[mensajes.length - 1];
  if (salida.respuesta) {
    await prisma.whatsappMessage.update({
      where: { wamid: ultimo.wamid },
      data: { replyText: salida.respuesta },
    });
  }
}

/** La pregunta de si viene, cuando contesta el recordatorio con un sticker. Nunca lanza. */
async function alStickerDelRecordatorio(clave: string): Promise<string> {
  const aviso = await avisoAlQueContesta(clave).catch(() => null);
  if (!aviso || aviso.cita.estado !== 'PENDIENTE' || !/Le recordamos amablemente su cita/.test(aviso.texto)) return '';
  return `¿Nos confirma si podrá asistir a su cita de ${comoSeDice(aviso.cita)}? Si necesita moverla, con gusto le ayudo.`;
}
