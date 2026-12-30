import { filtroDeLinea } from '../whatsapp/lineas';
import { ensayo } from './ensayo';
import { AppointmentStatus } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { normalizePhone } from '@/server/lib/phone';
import { formatLongEs, getZonedParts } from '@/server/lib/datetime';
import { env } from '@/server/config/env';
import { marcasPorMover } from '../agenda/cierres';
import { CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO } from '@/lib/conversacionWhatsapp';

/**
 * LAS CITAS QUE UNA PERSONA PUEDE TOCAR DESDE EL CHAT.
 *
 * ------------------------------------------------------------------------
 * Por qué esto existe
 * ------------------------------------------------------------------------
 *
 * El bot sabía agendar y no sabía nada más. Cuando alguien escribía «quiero
 * cancelar una cita», la única salida era pasárselo a una persona: «alguien del
 * equipo le contactará pronto». Eso es exactamente el trabajo que el bot venía
 * a quitarle al mostrador, y encima es el caso con prisa —quien cancela suele
 * avisar el mismo día— así que «pronto» puede llegar tarde y la silla se queda
 * vacía igual.
 *
 * ------------------------------------------------------------------------
 * Las tres reglas que no se negocian
 * ------------------------------------------------------------------------
 *
 * 1. SOLO SUS CITAS. Se buscan por la ficha que se identificó en la
 *    conversación y por el teléfono desde el que escribe; nunca por el nombre
 *    suelto. «Cancélame la cita de (nombre) (nombre)» escrito por un desconocido no
 *    puede cancelar nada: un nombre lo sabe cualquiera.
 *
 * 2. SOLO LAS QUE TODAVÍA NO PASARON. Una cita de ayer no se cancela ni se
 *    mueve: lo que ya ocurrió es historia clínica, y lo que se cambia ahí lo
 *    cambia el centro, no el paciente por WhatsApp.
 *
 * 3. NADA SE TOCA SIN QUE LO CONFIRME. Las herramientas piden un `confirmado`
 *    aparte: la primera llamada solo MIRA y devuelve qué cita es, y hasta la
 *    segunda no se cancela ni se mueve nada. Sin eso, un modelo que entiende
 *    mal un «no sé si podré ir» deja a alguien sin cita, y de una cancelación
 *    no se vuelve sola.
 */

/** Una cita como la necesita el bot. Lo mínimo, y nada de datos clínicos. */
export interface CitaDelPaciente {
  id: string;
  manageToken: string;
  startsAt: Date;
  servicio: string;
  minutos: number;
  estado: AppointmentStatus;
  /**
   * El número con el que se guardó la cita. NUNCA sale hacia el modelo.
   *
   * Está aquí por una sola cosa: saber si quien escribe lo hace desde el número
   * de la cita. Ese es el dato que decide si hace falta pedirle la cédula
   * entera antes de dejarle tocar nada.
   */
  telefonoDeLaCita: string | null;
  /**
   * El nombre con el que se guardó la cita. NUNCA sale hacia el modelo.
   *
   * Está por lo mismo que el teléfono: para comprobar, no para contar. Cuando
   * una cita entra en la lista solo por haber nacido en esta conversación
   * —y no por la ficha ni por el número— hay que poder mirar si el nombre que
   * pidieron es el de esa cita. Sin eso, «cancélame la cita de (nombre)» acababa
   * cancelando la de quien escribe, que es otra persona.
   */
  nombreDeLaCita: string;
  /**
   * El nombre de la ficha enlazada, si la hay. Para SALUDAR se prefiere a
   * `nombreDeLaCita`: el de la cita lo teclea recepción o sale del título del
   * calendario, y ahí aparecían «Beunos» o «gabriel» por «(nombre)» (2-4/12).
   */
  nombreDeLaFicha?: string | null;
}

/**
 * AQUÍ HABÍA UN TOPE DE 60 DÍAS Y ESTABA MAL. Se quitó.
 *
 * El razonamiento que lo puso era este: «sesenta días es el mismo horizonte con
 * el que se agenda desde la web, así que no puede haber una cita futura más
 * allá». La primera mitad es cierta y la conclusión no: el tope de sesenta días
 * (`MAX_ADVANCE_DAYS`) solo rige para la WEB. El panel agenda con
 * `desdeElPanel: true`, que lo levanta a propósito —está escrito en
 * `availability.ts`: sin eso, «el control a tres meses salía como muy lejos y
 * el día aparecía entero vacío»—.
 *
 * O sea que el centro SÍ agenda más allá, y se comprobó mirando la agenda de
 * producción: hay citas a tres meses. Para esas, el bot contestaba «no le
 * aparece ninguna cita próxima» a quien pedía cancelarla —y ese es el peor
 * error posible aquí, porque la persona se queda creyendo que no tiene cita—.
 *
 * Lo que acota la lista no es el calendario, es el `take: 10` de abajo, y ese
 * sí tiene sentido: diez citas son más de las que nadie necesita elegir.
 */

/**
 * Las citas próximas de una persona, de la más cercana a la más lejana.
 *
 * Se busca por ficha Y por teléfono, no por una sola de las dos, y las dos
 * hacen falta de verdad: hay citas viejas creadas desde el panel que nunca
 * quedaron ligadas a una ficha —solo tienen el nombre y el número—, y hay
 * pacientes con ficha que escriben desde un número que no es el que tienen
 * guardado. Pedir las dos cosas a la vez dejaría fuera a unos y a otros.
 *
 * Sin ficha Y sin teléfono no se devuelve nada: sin ninguno de los dos no hay
 * forma de saber que quien escribe es quien dice ser.
 */
export async function citasProximasDe(
  patientId: string | null | undefined,
  telefono: string | null | undefined,
  /**
   * LAS CITAS QUE SE AGENDARON EN ESTA MISMA CONVERSACIÓN.
   *
   * El tercer camino para encontrar una cita, y hace falta por lo que Meta no
   * manda: en la mitad de las conversaciones no viene el teléfono, viene un
   * identificador suyo («CO.1349…»). En esas, el bot agenda la cita y acto
   * seguido no puede reconocerla como suya —no hay número que comparar— así
   * que a «cancélame la que acabas de agendar» contestaba «por reserva no
   * puedo dar información de las citas de otra persona». Pasó con el dueño
   * delante, dos minutos después de agendarle.
   *
   * Los ids salen de las filas de ESTA conversación (`appointmentId` en
   * `whatsapp_messages`, que escribe el propio bot al agendar), así que decir
   * «es suya» aquí es tan firme como el teléfono: la cita nació de este chat.
   */
  idsDeEstaConversacion: string[] = [],
  /**
   * LA QUE ACABA DE PASAR, PARA MOVERLA (16/12, (nombre); 11/12, (nombre)). «Estoy
   * en una cita médica con mi hijo, me la reagenda» a las 5:39 para su cita de
   * las 6:00: cuando escogió la hora nueva ya eran las 6:24, su cita había
   * «pasado» y el bot empezó a pedirle nombre y cédula para una cita nueva.
   * Con esto, quien mueve una cita también ve la de las últimas horas que
   * sigue pendiente o confirmada (no vino). Solo para mover: para todo lo
   * demás, una cita que pasó no es próxima.
   */
  opciones: { recienPasadasHoras?: number } = {},
): Promise<CitaDelPaciente[]> {
  /* En el ensayo solo existen las suyas: las de los pacientes no se ven ni se tocan. */
  const prueba = ensayo();
  if (prueba) {
    return prueba.citas
      .filter((c) => c.estado !== AppointmentStatus.CANCELADA && c.startsAt > new Date())
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
      .map((c) => ({
        id: c.id,
        manageToken: c.id,
        startsAt: c.startsAt,
        servicio: c.servicio,
        minutos: c.minutos,
        estado: c.estado,
        telefonoDeLaCita: c.telefono,
        nombreDeLaCita: c.nombre,
        nombreDeLaFicha: null,
      }));
  }
  const numero = (() => {
    if (!telefono) return null;
    try {
      return normalizePhone(telefono);
    } catch {
      return null;
    }
  })();

  if (!patientId && !numero && !idsDeEstaConversacion.length) return [];

  const desde = new Date(Date.now() - (opciones.recienPasadasHoras ?? 0) * 3_600_000);

  const filas = await prisma.appointment.findMany({
    where: {
      startsAt: { gte: desde },
      /*
       * PENDIENTE y CONFIRMADA, no «todas menos cancelada». Da el mismo
       * resultado hoy y deja de darlo el día que alguien añada un estado nuevo
       * —«no vino», «en curso»—, que es justo cuando nadie se acuerda de venir
       * a mirar aquí. Nombrar los que valen falla hacia el lado seguro.
       */
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
      OR: [
        ...(patientId ? [{ patientId }] : []),
        ...(numero ? [{ contactPhone: numero }] : []),
        ...(idsDeEstaConversacion.length ? [{ id: { in: idsDeEstaConversacion } }] : []),
      ],
    },
    orderBy: { startsAt: 'asc' },
    take: 10,
    select: {
      id: true,
      manageToken: true,
      startsAt: true,
      status: true,
      contactPhone: true,
      contactName: true,
      patient: { select: { fullName: true } },
      service: { select: { name: true, durationMin: true } },
    },
  });

  return filas.map((f) => ({
    id: f.id,
    manageToken: f.manageToken,
    startsAt: f.startsAt,
    servicio: f.service.name,
    minutos: f.service.durationMin,
    estado: f.status,
    telefonoDeLaCita: f.contactPhone ?? null,
    nombreDeLaCita: f.contactName,
    nombreDeLaFicha: f.patient?.fullName ?? null,
  }));
}

/**
 * LA ÚLTIMA CITA QUE SE CANCELÓ desde este número o este chat, si fue hace
 * poco. Con su tratamiento (id incluido), para dos cosas:
 *
 *   · Que el bot no diga «no le aparece ninguna cita» justo después de
 *     cancelarla. Pasó el 13/10: la cita quedó cancelada a las 3:19:28 y en
 *     ese mismo mensaje el bot le dijo al paciente que no encontraba ninguna,
 *     porque al volver a buscarla ya no estaba entre las próximas.
 *   · Que «agéndemela para el 11 de noviembre», dicho después de cancelar,
 *     sea el MISMO tratamiento (un control de trasplante) y no la valoración
 *     por defecto.
 *
 * Misma prueba de identidad que `citasProximasDe`: el número de la cita o que
 * haya nacido en este chat.
 */
export async function citaRecienCancelada(
  telefono: string | null | undefined,
  idsDeEstaConversacion: string[] = [],
  dentroDeMinutos = 60,
): Promise<(CitaDelPaciente & { servicioId: string; canceladaEn: Date }) | null> {
  const numero = (() => {
    if (!telefono) return null;
    try {
      return normalizePhone(telefono);
    } catch {
      return null;
    }
  })();
  if (!numero && !idsDeEstaConversacion.length) return null;

  const fila = await prisma.appointment.findFirst({
    where: {
      status: AppointmentStatus.CANCELADA,
      cancelledAt: { gte: new Date(Date.now() - dentroDeMinutos * 60_000) },
      OR: [
        ...(numero ? [{ contactPhone: numero }] : []),
        ...(idsDeEstaConversacion.length ? [{ id: { in: idsDeEstaConversacion } }] : []),
      ],
    },
    orderBy: { cancelledAt: 'desc' },
    select: {
      id: true,
      manageToken: true,
      startsAt: true,
      status: true,
      contactPhone: true,
      contactName: true,
      cancelledAt: true,
      serviceId: true,
      patient: { select: { fullName: true } },
      service: { select: { name: true, durationMin: true } },
    },
  });
  if (!fila?.cancelledAt) return null;
  return {
    id: fila.id,
    manageToken: fila.manageToken,
    startsAt: fila.startsAt,
    servicio: fila.service.name,
    minutos: fila.service.durationMin,
    estado: fila.status,
    telefonoDeLaCita: fila.contactPhone ?? null,
    nombreDeLaCita: fila.contactName,
    nombreDeLaFicha: fila.patient?.fullName ?? null,
    servicioId: fila.serviceId,
    canceladaEn: fila.cancelledAt,
  };
}

/** «el martes 13 de octubre a las 4:00 p. m. (diagnóstico tricológico)». */
export function comoSeDice(cita: CitaDelPaciente): string {
  return `${formatLongEs(cita.startsAt, env.CLINIC_TIMEZONE)} (${cita.servicio})`;
}

const DIAS_DE_LA_SEMANA = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];

/**
 * «QUIERO PASAR MI CITA PARA EL JUEVES»: el jueves es A DÓNDE va, no CUÁL es.
 *
 * Al reagendar, la frase de la persona trae las dos cosas y `laQueDijo` no las
 * distingue. Con una cita el jueves y otra el domingo, «para el jueves»
 * escogía la del jueves —la que NO quería mover—. Lo destapó la prueba del
 * 21/10 (un miércoles: la cita de «dentro de 8 días» caía en jueves).
 *
 * Se quitan de la frase el día, el número y la hora del destino cuando van
 * detrás de «para / al / a». Si con eso ya no se sabe cuál, se pregunta:
 * preguntar es seguro; mover la que no era, no.
 */
export function sinElDestino(
  frase: string,
  destino: { fecha?: string | null; hora?: string | null } | null | undefined,
): string {
  if (!destino) return frase;
  let plano = frase
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  /*
   * Solo detrás de «para / al / a / hacia»: «para el jueves», «al martes»,
   * «a las 7:30». «La DEL lunes» dice cuál es y se queda, aunque se mueva al
   * mismo lunes (producción: «mi cita del lunes de las 7 a las 7:30»).
   */
  const hacia = '\\b(?:para|pa|al|a|hacia)\\s+';
  if (destino.fecha && /^\d{4}-\d{2}-\d{2}$/.test(destino.fecha)) {
    const f = new Date(`${destino.fecha}T12:00:00Z`);
    plano = plano
      .replace(new RegExp(`${hacia}(?:el\\s+)?(?:proximo\\s+)?${DIAS_DE_LA_SEMANA[f.getUTCDay()]}\\b`, 'g'), ' ')
      .replace(new RegExp(`${hacia}(?:el\\s+)?(?:dia\\s+)?0?${f.getUTCDate()}\\b(?![:.]\\d)`, 'g'), ' ');
  }
  const hora = /^(\d{1,2}):(\d{2})$/.exec(destino.hora ?? '');
  if (hora) {
    const h = Number(hora[1]);
    const m = Number(hora[2]);
    const horas = [...new Set([h, h % 12 || 12])].join('|');
    const minutos = m === 0 ? '(?:[:.]00)?' : `[:.]${String(m).padStart(2, '0')}`;
    plano = plano.replace(new RegExp(`${hacia}las?\\s+(?:${horas})${minutos}\\b(?![:.]\\d)`, 'g'), ' ');
  }
  return plano;
}

/**
 * De varias citas, la que la persona quiso decir.
 *
 * Con una sola no hay nada que elegir. Con varias se mira lo que escribió
 * —«la del martes», «la de las 4»— contra el texto de cada una, y solo se
 * devuelve algo si encaja con UNA. Si encaja con dos no se adivina: se
 * pregunta, porque elegir mal aquí es cancelarle a alguien la cita que sí
 * pensaba usar.
 */
export function laQueDijo(
  citas: CitaDelPaciente[],
  dicho: string | undefined,
): CitaDelPaciente | null {
  if (citas.length === 1) return citas[0];
  const pista = (dicho ?? '').trim().toLowerCase();
  if (!pista || citas.length === 0) return null;

  const normal = (t: string) =>
    t
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/\s+/g, ' ');

  const pistaLimpia = normal(pista);
  /*
   * Las palabras de una sola letra o dos se tiran: «la», «de», «el» encajan con
   * todo y convertirían cualquier frase en una coincidencia múltiple.
   */
  const trozos = pistaLimpia.split(/[\s,]+/).filter((p) => p.length > 2);
  if (!trozos.length) return null;

  const encajan = citas.filter((c) => {
    const texto = normal(comoSeDice(c));
    return trozos.some((t) => texto.includes(t));
  });
  if (encajan.length === 1) return encajan[0];

  /*
   * LO QUE LAS PALABRAS NO DESEMPATAN: «la de las 4», «la del 27», «la de (nombre)».
   * Las cifras de una o dos letras se tiraban arriba, y el nombre no estaba en
   * el texto que se compara, así que el bot preguntaba «¿cuál?» sin fin a dos
   * hermanos con cita el mismo día (revisión del 20/10). Cada pista que se dé
   * tiene que cuadrar; si alguna no cuadra con ninguna cita, se pregunta.
   */
  let quedan = encajan.length > 1 ? encajan : citas;
  let afino = false;
  const partes = (c: CitaDelPaciente) => getZonedParts(c.startsAt, env.CLINIC_TIMEZONE);

  const hora = /\blas?\s+(\d{1,2})(?:[:.](\d{2}))?\b/.exec(pistaLimpia);
  if (hora) {
    const h = Number(hora[1]);
    const m = hora[2] === undefined ? null : Number(hora[2]);
    quedan = quedan.filter((c) => {
      const p = partes(c);
      return (p.hour % 12 || 12) === (h % 12 || 12) && (m === null || p.minute === m);
    });
    afino = true;
  }
  const dia = /\b(?:del|el|dia)\s+(\d{1,2})\b(?![:.]\d)/.exec(pistaLimpia);
  if (dia) {
    quedan = quedan.filter((c) => partes(c).day === Number(dia[1]));
    afino = true;
  }
  const delNombre = trozos.filter((t) => !/\d/.test(t) && citas.some((c) => normal(c.nombreDeLaCita).split(' ').includes(t)));
  if (delNombre.length) {
    quedan = quedan.filter((c) => delNombre.some((t) => normal(c.nombreDeLaCita).split(' ').includes(t)));
    afino = true;
  }

  return afino && quedan.length === 1 ? quedan[0] : null;
}

/**
 * LA CITA A LA QUE SE LE MANDÓ UN RECORDATORIO Y SIGUE SIN CONFIRMAR.
 *
 * Existe para que un «sí» pelado signifique algo.
 *
 * El recordatorio sale a las nueve de la mañana y queda escrito en la
 * conversación, así que si el paciente contesta enseguida el modelo lo lee en
 * el historial y entiende perfectamente a qué dice que sí. El problema es el
 * que contesta a las tres de la tarde: la ventana del historial se corta en el
 * primer silencio de tres horas —y eso está bien, es lo que impide arrastrar
 * conversaciones viejas—, así que a esa hora el recordatorio ya no está y al
 * modelo le llega un «sí» suelto.
 *
 * Por eso este dato NO sale de la conversación, sale de la base: mientras la
 * cita siga pendiente y el recordatorio esté mandado, el bot sabe de qué se
 * está hablando a cualquier hora del día.
 *
 * Solo PENDIENTE: una ya confirmada no espera nada, y volver a nombrarla
 * haría que el bot la «confirmara» otra vez cada vez que el paciente escriba
 * por cualquier motivo.
 */
/** Hasta cuándo un aviso nuestro sigue diciendo de qué cita se habla. */
const VIDA_DEL_AVISO_MS = 14 * 86_400_000;

/**
 * LA CITA DEL ÚLTIMO AVISO QUE LE MANDAMOS en este chat (confirmación,
 * recordatorio o plantilla del panel), si sigue viva y no ha pasado.
 *
 * Es de qué cita habla un «sí» suelto. Se vio el 10/10: alguien con dos citas
 * recibió el recordatorio de la del 26, contestó «sí iré», y el bot confirmó
 * la de ese mismo día —la primera que encontró por el nombre— y encima le dijo
 * que la del 26 ya estaba confirmada. El aviso es lo que la persona tiene
 * delante: su «sí» es a ESA cita.
 *
 * La identidad no se relaja: el aviso salió a esta conversación, así que la
 * cita es de quien escribe por aquí, igual que en `citasDeEstaConversacion`.
 */
export async function citaDelUltimoAviso(
  clave: string | null | undefined,
): Promise<CitaDelPaciente | null> {
  if (!clave) return null;
  try {
    const aviso = await prisma.whatsappMessage.findFirst({
      where: {
        ...(await filtroDeLinea()),
        fromPhone: clave,
        kind: { in: [CLASE_DEL_RECORDATORIO, CLASE_DEL_PANEL] },
        appointmentId: { not: null },
        sentAt: { gte: new Date(Date.now() - VIDA_DEL_AVISO_MS) },
      },
      orderBy: { sentAt: 'desc' },
      select: { appointmentId: true },
    });
    if (!aviso?.appointmentId) return null;
    /* Una cita que la doctora pidió mover no se confirma con un «sí»: ese día ya no se puede. */
    if ((await marcasPorMover([aviso.appointmentId])).has(aviso.appointmentId)) return null;
    const fila = await prisma.appointment.findFirst({
      where: {
        id: aviso.appointmentId,
        status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
        startsAt: { gte: new Date() },
      },
      select: {
        id: true,
        manageToken: true,
        startsAt: true,
        status: true,
        contactPhone: true,
        contactName: true,
        patient: { select: { fullName: true } },
        service: { select: { name: true, durationMin: true } },
      },
    });
    if (!fila) return null;
    return {
      id: fila.id,
      manageToken: fila.manageToken,
      startsAt: fila.startsAt,
      nombreDeLaCita: fila.contactName,
      nombreDeLaFicha: fila.patient?.fullName ?? null,
      servicio: fila.service.name,
      minutos: fila.service.durationMin,
      estado: fila.status,
      telefonoDeLaCita: fila.contactPhone ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * EL AVISO AL QUE CONTESTA UN «GRACIAS» (12/11). La confirmación de la cita
 * («Le confirmamos su cita…») o el recordatorio de la víspera, con su texto y
 * su cita, si es lo ÚLTIMO que pasó en este chat: que después del aviso nadie
 * —ni el bot ni el equipo— le haya escrito nada. Así un «muchas gracias»
 * que llega cinco horas después, cuando la conversación ya no trae el aviso
 * en el historial, se sigue entendiendo como respuesta a él.
 *
 * Igual que `citaDelUltimoAviso`: la cita tiene que seguir viva (pendiente o
 * confirmada), no haber pasado y no estar por reprogramar. Nunca lanza.
 */
export async function avisoAlQueContesta(
  clave: string | null | undefined,
): Promise<{ cita: CitaDelPaciente; texto: string; enviado: Date } | null> {
  if (!clave) return null;
  try {
    const aviso = await prisma.whatsappMessage.findFirst({
      where: {
        ...(await filtroDeLinea()),
        fromPhone: clave,
        kind: { in: [CLASE_DEL_RECORDATORIO, CLASE_DEL_PANEL] },
        appointmentId: { not: null },
        sentAt: { gte: new Date(Date.now() - VIDA_DEL_AVISO_MS) },
      },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true, replyText: true },
    });
    if (!aviso?.replyText) return null;
    const despues = await prisma.whatsappMessage.count({
      where: { ...(await filtroDeLinea()), fromPhone: clave, sentAt: { gt: aviso.sentAt }, AND: [{ replyText: { not: null } }, { NOT: { replyText: '' } }] },
    });
    if (despues > 0) return null;
    const cita = await citaDelUltimoAviso(clave);
    return cita ? { cita, texto: aviso.replyText, enviado: aviso.sentAt } : null;
  } catch {
    return null;
  }
}

/**
 * LAS CITAS QUE NACIERON DE ESTA CONVERSACIÓN.
 *
 * Es la prueba de identidad que le faltaba al bot en las conversaciones sin
 * teléfono. Cuando el bot agenda, `cerebro.service` apunta el id de la cita en
 * la fila del mensaje (`appointmentId`), así que la conversación guarda cuáles
 * salieron de ella. Quien escribe por este chat es quien pidió esas citas: no
 * hace falta comprobarle el número para dejarle tocar LO SUYO.
 *
 * La clave es la misma con la que se agrupa la conversación en el panel: el
 * teléfono cuando Meta lo manda, y el identificador de Meta cuando no. Por eso
 * no se normaliza ni se valida como teléfono: aquí no se compara con nada, se
 * busca la fila tal cual se guardó.
 *
 * Nunca lanza: si esto falla, lo peor que puede pasar es que el bot vuelva a
 * pedir la cédula, que es lo que hacía antes. No vale tumbar la respuesta.
 */
export async function citasDeEstaConversacion(
  clave: string | null | undefined,
): Promise<string[]> {
  if (!clave) return [];
  try {
    const filas = await prisma.whatsappMessage.findMany({
      where: { ...(await filtroDeLinea()), fromPhone: clave, appointmentId: { not: null } },
      select: { appointmentId: true },
      orderBy: { sentAt: 'desc' },
      take: 20,
    });
    return [...new Set(filas.map((f) => f.appointmentId).filter((id): id is string => !!id))];
  } catch {
    return [];
  }
}

export async function citaQueEsperaConfirmacion(
  telefono: string | null | undefined,
  /**
   * La clave del chat, para cuando Meta no manda el teléfono (BSUID). Sin
   * esto, a quien escribe con identificador de Meta un «sí» al recordatorio
   * no le encontraba ninguna cita esperando: se miraba solo por número. Con
   * la clave se miran las citas que nacieron en este chat.
   */
  clave?: string | null,
): Promise<CitaDelPaciente | null> {
  const numero = (() => {
    if (!telefono) return null;
    try {
      return normalizePhone(telefono);
    } catch {
      return null;
    }
  })();
  /* Primero, la del último aviso: es a la que contesta (ver `citaDelUltimoAviso`). */
  const delAviso = await citaDelUltimoAviso(clave ?? numero);
  if (delAviso?.estado === AppointmentStatus.PENDIENTE) return delAviso;

  const delChat = !numero && clave ? await citasDeEstaConversacion(clave) : [];
  if (!numero && !delChat.length) return null;

  const fila = await prisma.appointment.findFirst({
    where: {
      ...(numero ? { contactPhone: numero } : { id: { in: delChat } }),
      status: AppointmentStatus.PENDIENTE,
      whatsappReminderSentAt: { not: null },
      startsAt: { gte: new Date() },
    },
    orderBy: { startsAt: 'asc' },
    select: {
      id: true,
      manageToken: true,
      startsAt: true,
      status: true,
      contactPhone: true,
      contactName: true,
      patient: { select: { fullName: true } },
      service: { select: { name: true, durationMin: true } },
    },
  });

  if (!fila) return null;
  return {
    id: fila.id,
    manageToken: fila.manageToken,
    startsAt: fila.startsAt,
    nombreDeLaCita: fila.contactName,
    nombreDeLaFicha: fila.patient?.fullName ?? null,
    servicio: fila.service.name,
    minutos: fila.service.durationMin,
    estado: fila.status,
    telefonoDeLaCita: fila.contactPhone ?? null,
  };
}

/**
 * La cita de esta persona que la doctora pidió mover porque cerró su día, o
 * null. Igual que `citaQueEsperaConfirmacion`: por el teléfono, y por las
 * citas del chat cuando Meta no lo manda.
 *
 * Se pregunta en cada mensaje y no solo cuando la persona dice «el martes»:
 * lo que hace falta es que el bot sepa de qué cita se habla aunque conteste
 * dos días después, cuando el aviso ya no está en el historial.
 */
export async function citaPorMoverDe(
  telefono: string | null | undefined,
  clave?: string | null,
): Promise<(CitaDelPaciente & { diaCerrado: string; porFestivo?: boolean; porCierre?: boolean; porElEquipo?: boolean; porElPaciente?: boolean }) | null> {
  const numero = (() => {
    if (!telefono) return null;
    try {
      return normalizePhone(telefono);
    } catch {
      return null;
    }
  })();
  const delChat = !numero && clave ? await citasDeEstaConversacion(clave) : [];
  if (!numero && !delChat.length) return null;

  const filas = await prisma.appointment.findMany({
    where: {
      ...(numero ? { contactPhone: numero } : { id: { in: delChat } }),
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
      startsAt: { gte: new Date() },
    },
    orderBy: { startsAt: 'asc' },
    take: 10,
    select: {
      id: true,
      manageToken: true,
      startsAt: true,
      status: true,
      contactPhone: true,
      contactName: true,
      patient: { select: { fullName: true } },
      service: { select: { name: true, durationMin: true } },
    },
  });
  if (!filas.length) return null;

  const marcas = await marcasPorMover(filas.map((f) => f.id));
  const fila = filas.find((f) => marcas.has(f.id));
  if (!fila) return null;
  return {
    id: fila.id,
    manageToken: fila.manageToken,
    startsAt: fila.startsAt,
    nombreDeLaCita: fila.contactName,
    nombreDeLaFicha: fila.patient?.fullName ?? null,
    servicio: fila.service.name,
    minutos: fila.service.durationMin,
    estado: fila.status,
    telefonoDeLaCita: fila.contactPhone ?? null,
    diaCerrado: marcas.get(fila.id)!.dia,
    porFestivo: marcas.get(fila.id)!.motivo === 'festivo',
    porCierre: marcas.get(fila.id)!.motivo === 'cierre',
    porElEquipo: marcas.get(fila.id)!.motivo === 'equipo',
    porElPaciente: marcas.get(fila.id)!.motivo === 'paciente',
  };
}

/* ------------------------------------------------------------------ *
 * «Hoy» y «mañana» bien dichos
 * ------------------------------------------------------------------ */

/**
 * Corrige «hoy» o «mañana» cuando el bot habla de una cita que es otro día.
 *
 * Pasó el 15/10 ((nombre)): el recordatorio decía «mañana», el paciente escribió
 * «la habíamos agendado para hoy a las 5 y 30» y el bot contestó «le esperamos
 * HOY a las 5:30»; volvió a preguntar y otra vez «hoy». El modelo copió lo que
 * dijo la persona en vez de la fecha de la cita.
 *
 * Solo se toca una frase que nombra la HORA de una cita suya (así se sabe de
 * qué cita habla) y que dice «hoy» o «mañana» cuando esa cita no es ese día.
 * «Por la mañana» o «en la mañana» (la franja del día) no se tocan. En su
 * lugar va el día dicho entero: «mañana, viernes 16 de octubre,» o «el
 * viernes 16 de octubre».
 */
export function conElDiaCorrecto(
  texto: string,
  citas: Array<Pick<CitaDelPaciente, 'startsAt'>>,
  ahora = new Date(),
): string {
  if (!citas.length || !/\b(hoy|ma[nñ]ana)\b/i.test(texto)) return texto;
  const zona = env.CLINIC_TIMEZONE;
  const diaYFecha = new Intl.DateTimeFormat('es-CO', { timeZone: zona, weekday: 'long', day: 'numeric', month: 'long' });
  const delDia = (d: Date) => {
    const p = getZonedParts(d, zona);
    return `${p.year}-${p.month}-${p.day}`;
  };
  const hoy = delDia(ahora);
  const manana = delDia(new Date(ahora.getTime() + 86_400_000));

  // Frase por frase, sin tocar los saltos de línea ni la puntuación.
  return texto.replace(/[^.!?\n]+[.!?]*/g, (frase) => {
    const dicho = /(?<!\b(?:la|esta|en\s+la|por\s+la|de\s+la)\s)\b(hoy|ma[nñ]ana)\b/i.exec(frase);
    if (!dicho) return frase;
    // ¿De qué cita habla? La que tiene su hora en la frase, y una sola.
    const nombradas = citas.filter((c) => {
      const p = getZonedParts(c.startsAt, zona);
      const h12 = `${p.hour % 12 || 12}:${String(p.minute).padStart(2, '0')}`;
      const h24 = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
      return new RegExp(`(^|[^\\d])(${h12}|${h24})(?!\\d)`).test(frase);
    });
    if (nombradas.length !== 1) return frase;
    const cita = nombradas[0].startsAt;
    const real = delDia(cita) === hoy ? 'hoy' : delDia(cita) === manana ? 'mañana' : null;
    const dijo = /^hoy$/i.test(dicho[1]) ? 'hoy' : 'mañana';
    if (dijo === real) return frase;
    const fecha = diaYFecha.format(cita).replace(',', '');
    const nuevo = real === 'hoy' ? 'hoy' : real === 'mañana' ? `mañana, ${fecha},` : `el ${fecha}`;
    const cambio = /^[A-ZÁÉÍÓÚÑ]/.test(dicho[1]) ? nuevo[0].toUpperCase() + nuevo.slice(1) : nuevo;
    return frase.slice(0, dicho.index) + cambio + frase.slice(dicho.index + dicho[1].length);
  });
}

/* ------------------------------------------------------------------ *
 * El día de la semana que corresponde a la fecha
 * ------------------------------------------------------------------ */

const NOMBRES_DEL_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIA_Y_NUMERO = new RegExp(
  '\\b(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)(,?\\s+(?:el\\s+)?)(\\d{1,2})' +
    /* Que el número no sea una hora ni una cantidad: «el lunes 5 p. m.», «el martes 3 sesiones». */
    '(?!\\d|\\s*(?::|\\.\\d|a\\.?\\s*m\\b|p\\.?\\s*m\\b|am\\b|pm\\b|de\\s+la\\s|horas?\\b|y\\s+media|sesion|minuto|cita|persona))' +
    `(?:\\s+de\\s+(${MESES.join('|')}|setiembre))?(?:\\s+(?:de\\s+|del\\s+)?(\\d{4}))?`,
  'gi',
);

/**
 * CORRIGE EL DÍA DE LA SEMANA cuando no es el de esa fecha (18/11, (nombre)): el
 * bot le ofreció «el lunes 28 a las 6:00 p. m.» y el 28 de noviembre era
 * sábado. Se fía del número —es el que sale de las herramientas— y cambia el
 * nombre del día. Sin mes, la fecha es la más cercana con ese número (de tres
 * días atrás en adelante); sin año, la que no quedó en el pasado.
 */
export function conElDiaDeLaSemanaBien(texto: string, ahora = new Date()): string {
  if (!/\d/.test(texto)) return texto;
  const hoy = getZonedParts(ahora, env.CLINIC_TIMEZONE);
  const hoyUtc = Date.UTC(hoy.year, hoy.month - 1, hoy.day);
  const existe = (a: number, m: number, d: number) => new Date(Date.UTC(a, m, d)).getUTCDate() === d;
  return texto.replace(DIA_Y_NUMERO, (entero: string, ...g: Array<string | undefined>) => {
    const [dicho = '', , numero, mes, anio] = g;
    const d = Number(numero);
    if (d < 1 || d > 31) return entero;
    let a = anio ? Number(anio) : hoy.year;
    let m: number;
    if (mes) {
      m = MESES.indexOf(mes.toLowerCase() === 'setiembre' ? 'septiembre' : mes.toLowerCase());
      if (!anio && Date.UTC(a, m, d) < hoyUtc - 30 * 86_400_000) a += 1;
    } else {
      m = hoy.month - 1;
      if (d < hoy.day - 3) m += 1;
      if (m > 11) {
        m = 0;
        a += 1;
      }
    }
    if (m < 0 || !existe(a, m, d)) return entero;
    const real = NOMBRES_DEL_DIA[new Date(Date.UTC(a, m, d)).getUTCDay()];
    const plano = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    if (plano(dicho) === plano(real)) return entero;
    const nuevo = /^[A-ZÁÉÍÓÚ]/.test(dicho) ? real.charAt(0).toUpperCase() + real.slice(1) : real;
    return nuevo + entero.slice(dicho.length);
  });
}

/**
 * DOS FECHAS PEGADAS (14/12, (nombre); 15/12, (nombre)). El modelo escribió «le puedo
 * pasar su cita para el jueves 17 de diciembre martes, 15 de diciembre de 2026
 * a las 6:00 p. m.» y «el sábado 16 de enero miércoles 16 de diciembre a las
 * 5:00 p. m.»: la de su cita y la nueva, una detrás de otra, sin nada en
 * medio. La buena es siempre la segunda —la que trae la herramienta—, así que
 * la primera se quita. Dos fechas con algo en medio («del jueves 17 al martes
 * 15»), o separadas por una coma (una lista de días), no se tocan.
 */
const UNA_FECHA =
  '(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo),?\\s+(?:el\\s+)?\\d{1,2}\\s+de\\s+' +
  '(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)' +
  '(?:,?\\s+(?:de\\s+|del\\s+)?\\d{4})?';
const FECHAS_PEGADAS = new RegExp(`(${UNA_FECHA})\\s+(?=${UNA_FECHA})`, 'gi');

export function sinFechasPegadas(texto: string): string {
  return texto.replace(FECHAS_PEGADAS, '');
}

/** Palabras que llegan como «nombre» en la cita y no lo son (2-4/12: «¡Gracias, Beunos!»). */
const NO_ES_UN_NOMBRE =
  /^(buen[oa]s?|beun[oa]s?|bunas?|hola|ola|saludos|gracias|sr|sra|srta|senor|senora|don|dona|doctor|doctora|dr|dra|paciente|cliente|cita|control|prueba|valoracion|nn|na|sin|nombre|mama|papa)$/;

/**
 * EL NOMBRE PARA SALUDAR, bien escrito (2-4/12): «¡Gracias, Beunos!»,
 * «Con gusto, gabriel» a (nombre), «¡Gracias, jesus!». El de la cita lo
 * teclea recepción o sale del título del calendario; el de la ficha es más
 * fiable, así que va primero. Lo que no parece un nombre se salta (y si no
 * queda ninguno, se saluda sin nombre), y la primera letra va en mayúscula.
 */
export function nombreParaSaludar(
  cita: Pick<CitaDelPaciente, 'nombreDeLaCita' | 'nombreDeLaFicha'>,
  /** Los nombres por los que dijo que NO es (7/12, (nombre): «Gracias por avisar, (nombre)»). */
  noEs: string[] = [],
): string {
  const negado = (n: string) => noEs.some((x) => x.trim().split(/\s+/)[0]?.toLowerCase() === n.toLowerCase());
  for (const crudo of [cita.nombreDeLaFicha, cita.nombreDeLaCita]) {
    const primero = String(crudo ?? '').trim().split(/\s+/)[0] ?? '';
    const plano = primero
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-zñ]/g, '');
    if (plano.length < 2 || /\d/.test(primero) || NO_ES_UN_NOMBRE.test(plano) || negado(primero)) continue;
    return primero.charAt(0).toLocaleUpperCase('es') + primero.slice(1).toLocaleLowerCase('es');
  }
  return '';
}

/**
 * TODAS las citas de este número que esperan confirmación por el recordatorio
 * (las de los próximos dos días). Para «Ok los dos» (3/12, (nombre): le llegaron
 * tres recordatorios y se confirmó una sola). Nunca lanza.
 */
export async function citasQueEsperanConfirmacion(
  telefono: string | null | undefined,
  clave?: string | null,
): Promise<CitaDelPaciente[]> {
  try {
    const numero = (() => {
      if (!telefono) return null;
      try {
        return normalizePhone(telefono);
      } catch {
        return null;
      }
    })();
    const delChat = clave ? await citasDeEstaConversacion(clave) : [];
    if (!numero && !delChat.length) return [];
    const ahora = new Date();
    const filas = await prisma.appointment.findMany({
      where: {
        OR: [...(numero ? [{ contactPhone: numero }] : []), ...(delChat.length ? [{ id: { in: delChat } }] : [])],
        status: AppointmentStatus.PENDIENTE,
        whatsappReminderSentAt: { not: null },
        startsAt: { gte: ahora, lte: new Date(ahora.getTime() + 2 * 86_400_000) },
      },
      orderBy: { startsAt: 'asc' },
      take: 6,
      select: {
        id: true,
        manageToken: true,
        startsAt: true,
        status: true,
        contactPhone: true,
        contactName: true,
        patient: { select: { fullName: true } },
        service: { select: { name: true, durationMin: true } },
      },
    });
    return filas.map((fila) => ({
      id: fila.id,
      manageToken: fila.manageToken,
      startsAt: fila.startsAt,
      nombreDeLaCita: fila.contactName,
      nombreDeLaFicha: fila.patient?.fullName ?? null,
      servicio: fila.service.name,
      minutos: fila.service.durationMin,
      estado: fila.status,
      telefonoDeLaCita: fila.contactPhone ?? null,
    }));
  } catch {
    return [];
  }
}

/**
 * Las citas de este número que son AHORA: empezaron hace menos de hora y media
 * o empiezan en las próximas cuatro horas. Para «me demoro unos 5 minutos»
 * (3/12, J M.). Nunca lanza.
 */
export async function citaDeAhoraMismo(
  telefono: string | null | undefined,
  clave?: string | null,
): Promise<CitaDelPaciente | null> {
  try {
    const numero = (() => {
      if (!telefono) return null;
      try {
        return normalizePhone(telefono);
      } catch {
        return null;
      }
    })();
    const delChat = clave ? await citasDeEstaConversacion(clave) : [];
    if (!numero && !delChat.length) return null;
    const ahora = Date.now();
    const fila = await prisma.appointment.findFirst({
      where: {
        OR: [...(numero ? [{ contactPhone: numero }] : []), ...(delChat.length ? [{ id: { in: delChat } }] : [])],
        status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
        startsAt: { gte: new Date(ahora - 90 * 60_000), lte: new Date(ahora + 4 * 3_600_000) },
      },
      orderBy: { startsAt: 'asc' },
      select: {
        id: true,
        manageToken: true,
        startsAt: true,
        status: true,
        contactPhone: true,
        contactName: true,
        patient: { select: { fullName: true } },
        service: { select: { name: true, durationMin: true } },
      },
    });
    if (!fila) return null;
    return {
      id: fila.id,
      manageToken: fila.manageToken,
      startsAt: fila.startsAt,
      nombreDeLaCita: fila.contactName,
      nombreDeLaFicha: fila.patient?.fullName ?? null,
      servicio: fila.service.name,
      minutos: fila.service.durationMin,
      estado: fila.status,
      telefonoDeLaCita: fila.contactPhone ?? null,
    };
  } catch {
    return null;
  }
}
