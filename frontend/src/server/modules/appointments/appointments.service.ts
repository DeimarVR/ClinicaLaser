import { cambiarEnEnsayo, comoCita, ensayo, type CitaDeEnsayo } from '../bot/ensayo';
import { conLinea, enLaLineaDelMedico, leerWhatsappDelCentro, lineaDelMedico, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { quitarMarcaPorMover } from '@/server/modules/agenda/cierres';
import { marcarAgendadaEnFestivo } from '@/server/modules/agenda/festivosMarcas';
import { AppointmentSource, AppointmentStatus, type Appointment } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { HttpError } from '../../lib/httpError';
import { addMinutes, formatLongEs } from '../../lib/datetime';
import { normalizePhone } from '../../lib/phone';
import { tokenDeEnlace } from '../../lib/tokens';
import { assertSlotIsFree } from '../../services/availability';
import * as calendar from '../../services/googleCalendar';
import { medicoDelServicio } from '@/server/modules/medicos/medicos.service';
import * as whatsapp from '../../services/whatsapp';
import { createLogger } from '../../lib/logger';
import { registrarRecordatorio } from '../whatsapp/salidaDelPanel';
import { esValoracionVirtual } from '@/lib/valoracionVirtual';
import { citaQueYaEstaba } from './citaRepetida';

const log = createLogger('appointments');

export interface CreateBookingInput {
  serviceId: string;
  contactName: string;
  contactPhone: string;
  contactEmail?: string;
  message?: string;
  startsAt: Date;
  source?: AppointmentSource;
  patientId?: string;
  /** La autorización de datos que dio en la web: se guarda como prueba (Ley 1581). */
  autorizacionDeDatos?: { en: Date; version: string };
  /**
   * La agenda el centro, no el formulario público.
   *
   * Salta la anticipación mínima, el tope de 60 días y el horario publicado;
   * el cruce con otra cita se sigue comprobando igual.
   */
  desdeElPanel?: boolean;
  /**
   * ¿Se le manda al paciente el mensaje automático de confirmación?
   *
   * Por defecto sí, que es lo que necesita el formulario de la web: la persona
   * reservó en el navegador y el WhatsApp es la única señal de que salió bien.
   *
   * El bot de WhatsApp lo pone en `false`, y no es un detalle de estilo: ahí la
   * conversación YA está abierta y el bot acaba de escribir en ese mismo chat.
   * Con el aviso puesto, el paciente recibía dos mensajes seguidos diciendo lo
   * mismo con palabras distintas, y el segundo —que sale de una plantilla— se
   * lee como si la cita fuera otra.
   */
  avisarAlPaciente?: boolean;
  /**
   * @deprecated Ya no hace nada. Pendiente de borrar junto con su único envío.
   *
   * Decía de dónde salía la reserva («la web», «el bot de WhatsApp») y era el
   * texto que iba dentro del aviso interno a la clínica. Ese aviso se quitó
   * —Meta no lo aceptaba y el fallo se perdía en silencio; está explicado abajo,
   * en `createBooking`— así que este campo se lee y se tira.
   *
   * Sigue declarado porque queda un sitio que lo manda,
   * `server/modules/bot/herramientas.ts`, y ese archivo está fuera de este
   * cambio. Borrar el campo sin borrar antes esa línea rompe la compilación: es
   * una propiedad de más en un objeto literal. Son dos líneas en dos archivos y
   * hay que hacerlas a la vez.
   *
   * Si algún día hace falta volver a saber el origen, el dato ya está guardado
   * y en mejor sitio: la columna `source` de la cita (WEB / WHATSAPP /
   * TELEFONO / PRESENCIAL), que además sobrevive a la petición.
   */
  origenTexto?: string;
}

export interface BookingResult {
  appointment: Appointment;
  calendarSynced: boolean;
  whatsappSent: boolean;
  /** Enlace wa.me listo por si el envío automático no está disponible. */
  whatsappLink: string;
  manageUrl: string;
}

/**
 * El evento tal y como se ve en la agenda de Google.
 *
 * Vive aparte porque lo usan dos caminos: el alta de la cita y el reintento
 * manual desde el panel. Si cada uno armara el suyo, el día que se cambie el
 * texto solo cambiaría en uno de los dos y nadie se daría cuenta.
 */
function datosDelEvento(
  cita: Pick<
    Appointment,
    'contactName' | 'contactPhone' | 'contactEmail' | 'message' | 'startsAt' | 'endsAt'
  >,
  servicio: { name: string; durationMin: number },
): calendar.CalendarEventInput {
  return {
    summary: `${servicio.name} — ${cita.contactName}`,
    description: [
      `Paciente: ${cita.contactName}`,
      `Teléfono: ${cita.contactPhone}`,
      cita.contactEmail ? `Correo: ${cita.contactEmail}` : null,
      `Tratamiento: ${servicio.name} (${servicio.durationMin} min)`,
      cita.message ? `Nota: ${cita.message}` : null,
      '',
      `Reservado desde ${env.PUBLIC_WEB_URL}`,
    ]
      .filter(Boolean)
      .join('\n'),
    startsAt: cita.startsAt,
    endsAt: cita.endsAt,
    attendeeEmail: cita.contactEmail,
    attendeeName: cita.contactName,
    /* La virtual se hace por Google Meet: Google crea el enlace con el evento (23/12). */
    conMeet: esValoracionVirtual(servicio.name),
  };
}

/**
 * ¿ESTA CITA ES UNA VALORACIÓN QUE SE PAGA ANTES? (23/12). La de la doctora:
 * tiene precio y es una valoración (presencial o virtual). Queda apartada sin
 * confirmar hasta que llegue el comprobante.
 */
export function esValoracionConPago(
  servicio: { name: string; priceCop: number | null },
  medico: { isDefault: boolean } | null,
): boolean {
  return Boolean(medico?.isDefault) && (servicio.priceCop ?? 0) > 0 && /valoraci/i.test(servicio.name);
}

/** ¿Es la primera cita de esta persona? La valoración solo se cobra la primera vez. */
async function esPrimeraCita(citaId: string, telefono: string | null, patientId: string | null): Promise<boolean> {
  const quien = [...(patientId ? [{ patientId }] : []), ...(telefono ? [{ contactPhone: telefono }] : [])];
  if (!quien.length) return true;
  const otras = await prisma.appointment
    .count({
      where: {
        id: { not: citaId },
        OR: quien,
        AND: [{ OR: [{ status: { not: AppointmentStatus.CANCELADA } }, { cancelledAt: { not: null } }] }],
      },
    })
    .catch(() => 1);
  return otras === 0;
}

/**
 * EL AVISO DEL PAGO PARA EL CHAT (23/12): lo que el bot le manda detrás de
 * «quedó agendada» cuando es la primera valoración de la doctora. Sin números
 * de cuenta: esos están en las preguntas del centro y el bot los da si se los
 * piden. `null` cuando no aplica.
 */
export async function avisoDePagoDeValoracion(citaId: string): Promise<string | null> {
  const cita = await prisma.appointment
    .findUnique({ where: { id: citaId }, select: { contactPhone: true, patientId: true, service: true } })
    .catch(() => null);
  if (!cita) return null;
  const medico = await medicoDelServicio({ id: cita.service.id }).catch(() => null);
  if (!esValoracionConPago(cita.service, medico)) return null;
  if (!(await esPrimeraCita(citaId, cita.contactPhone, cita.patientId))) return null;
  return [
    `La valoración tiene un valor de ${whatsapp.pesos(cita.service.priceCop ?? 0)} y se paga antes de la cita por transferencia (Bancolombia o Davivienda). Si inicia un tratamiento capilar, ese valor se le descuenta.`,
    '',
    'Cuando haga el pago, envíenos por aquí la foto del comprobante y le confirmamos la cita. Si necesita los números de cuenta, pídanoslos por este chat.',
  ].join('\n');
}

/**
 * EL TELÉFONO CORREGIDO EN LA FICHA LLEGA A SUS CITAS (13/12, (nombre) (nombre)).
 * Lo agendaron con un número errado; un mes después se corrigió en la ficha,
 * pero su cita siguió con el número viejo —en la agenda y en Google
 * Calendar— y los avisos le llegaban a otro teléfono.
 *
 * Al cambiar el número de la ficha, las citas que vienen (pendientes o
 * confirmadas) que tenían el número VIEJO, o ninguno, pasan al nuevo, y su
 * evento de Google se reescribe con el número nuevo. Las que tienen OTRO
 * número (la mamá que agenda al hijo) no se tocan. Devuelve cuántas cambió.
 * Nunca lanza.
 */
export async function cambiarElTelefonoDeSusCitas(
  patientId: string,
  anterior: string | null | undefined,
  nuevo: string,
): Promise<number> {
  try {
    const viejos = new Set<string>(['']);
    if (anterior) {
      viejos.add(anterior);
      try {
        const n = normalizePhone(anterior);
        viejos.add(n);
        viejos.add(n.replace(/^57/, ''));
      } catch {
        /* un número raro se compara tal cual */
      }
    }
    viejos.delete(nuevo);
    const citas = await prisma.appointment.findMany({
      where: {
        patientId,
        contactPhone: { in: [...viejos] },
        startsAt: { gte: new Date() },
        status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
      },
      include: { service: { select: { name: true, durationMin: true } } },
    });
    for (const cita of citas) {
      await prisma.appointment.update({ where: { id: cita.id }, data: { contactPhone: nuevo } });
      if (cita.googleEventId) {
        const { description } = datosDelEvento({ ...cita, contactPhone: nuevo }, cita.service);
        await calendar.updateEvent(cita.googleEventId, { description }).catch(() => false);
      }
    }
    if (citas.length) log.info('teléfono nuevo de la ficha pasado a sus citas', { citas: citas.length });
    return citas.length;
  } catch (fallo) {
    log.warn('no se pudo pasar el teléfono nuevo a las citas', { detalle: String(fallo).slice(0, 150) });
    return 0;
  }
}

/**
 * Manda al calendario una cita que se quedó sin evento.
 *
 * Existe porque la sincronización es deliberadamente silenciosa: si Google no
 * responde, la cita se guarda igual y `googleEventId` queda en null —perder una
 * reserva porque falló una integración sería mucho peor—. El precio de esa
 * decisión es que alguien tiene que poder reintentarlo después, y esto es ese
 * botón. Es idempotente: si la cita ya tiene evento, no crea un segundo.
 */
export async function sincronizarConCalendario(id: string) {
  const cita = await prisma.appointment.findUnique({
    where: { id },
    include: { service: { select: { name: true, durationMin: true } } },
  });
  if (!cita) throw HttpError.notFound('Cita no encontrada');

  if (cita.googleEventId) {
    return { appointment: cita, yaEstaba: true };
  }
  if (cita.status === AppointmentStatus.CANCELADA) {
    throw HttpError.unprocessable('Una cita cancelada no se manda al calendario.');
  }
  const medico = await medicoDelServicio({ id: cita.serviceId }).catch(() => null);
  if (medico && !medico.usesGoogleCalendar) {
    throw HttpError.unprocessable(`${medico.label} todavía no tiene un Google Calendar conectado.`);
  }

  const resultado = await calendar.createEvent(datosDelEvento(cita, cita.service));

  if (!resultado) {
    // El servicio devuelve null tanto si no hay conexión como si Google falló;
    // el estado distingue los dos casos y decide qué se le dice a la persona.
    const estado = await calendar.getStatus();
    if (!estado.configured) {
      throw HttpError.serviceUnavailable(
        'Google Calendar no está configurado en el servidor.',
      );
    }
    if (!estado.connected) {
      throw HttpError.serviceUnavailable(
        'La agenda de Google no está conectada. Un administrador puede conectarla en Integraciones.',
      );
    }
    throw HttpError.serviceUnavailable(
      estado.lastError
        ? `Google rechazó el evento: ${estado.lastError}`
        : 'Google no aceptó el evento. Vuelve a intentarlo en un momento.',
    );
  }

  const actualizada = await prisma.appointment.update({
    where: { id: cita.id },
    data: { googleEventId: resultado.eventId, googleHtmlLink: resultado.htmlLink },
    include: { service: { select: { name: true, durationMin: true } } },
  });

  return { appointment: actualizada, yaEstaba: false };
}

/**
 * LA SEGUNDA MIRADA, ya con la cita guardada. Si el bot y el mostrador
 * reservan el último cupo a la vez, las dos comprobaciones de antes ven un
 * cupo libre y entran las dos: tres pacientes a la misma hora. Aquí cada una
 * vuelve a contar sin ella misma ni las que se guardaron DESPUÉS que ella; la
 * que llegó tarde no cabe, se borra y recibe el «se acaba de llenar».
 *
 * No es un candado de Postgres a propósito: con `connection_limit=1` una
 * transacción que esperara otra consulta se bloquearía a sí misma.
 */
async function quedaSiCabe(
  cita: { id: string; startsAt: Date; endsAt: Date; createdAt: Date },
  opciones: Parameters<typeof assertSlotIsFree>[2],
): Promise<void> {
  const despues = await prisma.appointment.findMany({
    where: {
      id: { not: cita.id },
      startsAt: { lt: cita.endsAt },
      endsAt: { gt: cita.startsAt },
      OR: [{ createdAt: { gt: cita.createdAt } }, { createdAt: cita.createdAt, id: { gt: cita.id } }],
    },
    select: { id: true },
  });
  try {
    await assertSlotIsFree(cita.startsAt, cita.endsAt, {
      ...opciones,
      // La hora ya se comprobó: aquí solo se cuentan los cupos.
      desdeElPanel: true,
      excluirCitas: [cita.id, ...despues.map((d) => d.id)],
    });
  } catch (fallo) {
    // Solo un «no cabe» borra la cita. Un hipo de la base no tumba una reserva buena.
    if (!(fallo instanceof HttpError) || fallo.status !== 409) {
      log.warn('no se pudo hacer la segunda comprobación de cupo: la cita se queda', {
        detalle: String(fallo).slice(0, 150),
      });
      return;
    }
    await prisma.appointment.delete({ where: { id: cita.id } }).catch(() => null);
    throw HttpError.conflict(
      opciones?.desdeElPanel
        ? 'Alguien acaba de ocupar ese cupo al mismo tiempo. Elige otro horario.'
        : 'Ese horario acaba de llenarse. Elige otro, por favor.',
    );
  }
}

/**
 * Crea una reserva completa: valida el horario, guarda, sincroniza con Google
 * Calendar y avisa por WhatsApp.
 *
 * Orden deliberado: primero se persiste la cita y después se intentan las
 * integraciones. Si Google o Meta fallan, la reserva ya está a salvo en la
 * base de datos y la clínica la ve igual en el panel.
 */
export async function createBooking(input: CreateBookingInput): Promise<BookingResult> {
  const service = await prisma.service.findUnique({ where: { id: input.serviceId } });
  if (!service || !service.active) {
    throw HttpError.badRequest('El tratamiento seleccionado no está disponible');
  }

  const phone = normalizePhone(input.contactPhone);
  const startsAt = input.startsAt;
  const endsAt = addMinutes(startsAt, service.durationMin);

  await assertSlotIsFree(startsAt, endsAt, {
    desdeElPanel: input.desdeElPanel,
    servicio: service.name,
    paciente: { patientId: input.patientId, telefono: phone },
  });

  /* En el ensayo del bot la cita vive en la memoria: ni base, ni calendario, ni mensajes. */
  const prueba = ensayo();
  if (prueba) {
    const nueva: CitaDeEnsayo = {
      id: `ensayo-${prueba.citas.length + 1}`,
      servicio: service.name,
      servicioId: service.id,
      minutos: service.durationMin,
      startsAt,
      nombre: input.contactName.trim(),
      telefono: phone,
      estado: AppointmentStatus.PENDIENTE,
      tocadaEn: new Date(),
    };
    prueba.citas.push(nueva);
    return { appointment: comoCita(nueva), calendarSynced: false, whatsappSent: false, whatsappLink: '', manageUrl: '' };
  }

  /*
   * LA MISMA CITA DOS VECES (17/11, (nombre) Mazzillo): en el centro una persona
   * la escribió en el calendario y otra la agendó en el panel. Si esa persona
   * ya tiene una cita viva a esa hora (±30 min), no se crea otra.
   */
  const repetida = await citaQueYaEstaba(startsAt, input.contactName).catch(() => null);
  if (repetida) {
    const cual = await prisma.appointment
      .findUnique({ where: { id: repetida.id }, select: { contactName: true, startsAt: true, service: { select: { name: true } } } })
      .catch(() => null);
    throw HttpError.conflict(
      input.desdeElPanel && cual
        ? `${cual.contactName} ya tiene una cita a esa hora (${cual.service.name}, ${formatLongEs(cual.startsAt, env.CLINIC_TIMEZONE)}): ábrela en Citas en vez de crear otra.`
        : 'Ya tiene una cita agendada a esa hora.',
    );
  }

  const appointment = await prisma.appointment.create({
    data: {
      serviceId: service.id,
      patientId: input.patientId ?? null,
      contactName: input.contactName.trim(),
      contactPhone: phone,
      contactEmail: input.contactEmail?.trim().toLowerCase() || null,
      message: input.message?.trim() || null,
      startsAt,
      endsAt,
      // La llave del enlace de «confirmar o cancelar» que recibe el paciente.
      manageToken: tokenDeEnlace(),
      status: AppointmentStatus.PENDIENTE,
      source: input.source ?? AppointmentSource.WEB,
      dataConsentAt: input.autorizacionDeDatos?.en ?? null,
      dataConsentVersion: input.autorizacionDeDatos?.version ?? null,
    },
  });

  await quedaSiCabe(appointment, {
    desdeElPanel: input.desdeElPanel,
    servicio: service.name,
    paciente: { patientId: input.patientId, telefono: phone },
  });

  /* Desde el panel en un festivo: el equipo lo abrió a propósito (ver `festivosMarcas.ts`). */
  if (input.desdeElPanel) await marcarAgendadaEnFestivo(appointment.id, startsAt);

  const messageData: whatsapp.AppointmentMessageData = {
    contactName: appointment.contactName,
    contactPhone: appointment.contactPhone,
    serviceName: service.name,
    startsAt: appointment.startsAt,
    manageToken: appointment.manageToken,
  };

  const avisar = input.avisarAlPaciente !== false;

  /* Al Google Calendar conectado solo van las citas del médico que lo usa (23/12). */
  const medico = await medicoDelServicio({ id: service.id }).catch(() => null);
  const alCalendario = !medico || medico.usesGoogleCalendar;

  /*
   * Primero el evento: de ahí sale el enlace de Meet de la virtual (23/12), y
   * el mensaje lo necesita. Después, qué se le manda al paciente:
   *  - la valoración de la doctora se paga antes: va el mensaje del pago y la
   *    cita queda sin confirmar hasta el comprobante;
   *  - la virtual ya pagada (la agendó recepción confirmada): el enlace;
   *  - lo demás: la confirmación de siempre, con la dirección.
   */
  const calendarResult = alCalendario ? await calendar.createEvent(datosDelEvento(appointment, service)) : null;
  const meetLink = calendarResult?.meetLink ?? null;
  const conPago =
    esValoracionConPago(service, medico) &&
    appointment.status !== AppointmentStatus.CONFIRMADA &&
    (await esPrimeraCita(appointment.id, appointment.contactPhone, appointment.patientId ?? null));
  const virtual = esValoracionVirtual(service.name);
  /* Sale por el WhatsApp del médico de la cita (26/12): la del doctor, por el suyo. */
  const lineaDeLaCita = await lineaDelMedico(medico?.id ?? null);
  const whatsappResult = await conLinea(lineaDeLaCita, () =>
    avisar
      ? conPago
        ? whatsapp.sendValoracionPago(messageData, service.priceCop ?? 0)
        : virtual
          ? whatsapp.sendCitaVirtual({ ...messageData, meetLink })
          : whatsapp.sendAppointmentConfirmation(messageData)
      : Promise.resolve<whatsapp.SendResult>({ sent: false, reason: 'Avisado en la conversación', fallbackLink: '' }),
  );

  /*
   * Aquí iba un WhatsApp al número del propio centro, «🔔 Nueva reserva desde
   * …». Ya no se manda ninguno, y no es un olvido.
   *
   * No podía funcionar: Meta solo acepta texto libre dentro de las 24 h desde
   * que ESE número te escribió a ti, y el número del centro casi nunca le
   * escribe al bot, así que el envío se rechazaba. Y el fallo era invisible —el
   * aviso iba con `void` y `.catch()` para no tumbar la reserva, que es lo
   * correcto, pero el precio era que nadie se enteraba de nada—. Mientras la
   * Cloud API no estuvo configurada de verdad no se notó; en cuanto lo estuvo,
   * empezaron a perderse reservas en silencio.
   *
   * Recepción se entera por la campana del panel: la reserva entra PENDIENTE y
   * `avisosDe` la saca como «cita sin confirmar», en rojo si es de las próximas
   * 48 h. Un aviso del panel es un ESTADO, así que mientras siga sin confirmar
   * sigue ahí; el WhatsApp era un evento y perderlo era perderlo para siempre.
   *
   * Lo que SÍ se sigue mandando es el mensaje al PACIENTE, arriba: ese va a un
   * número que acaba de interactuar con nosotros y es el único acuse que recibe
   * quien reservó desde el navegador.
   */

  const updated = await prisma.appointment.update({
    where: { id: appointment.id },
    data: {
      googleEventId: calendarResult?.eventId ?? null,
      googleHtmlLink: calendarResult?.htmlLink ?? null,
      meetLink,
      whatsappConfirmationSentAt: whatsappResult.sent ? new Date() : null,
    },
  });

  /*
   * La confirmación queda en la conversación, igual que el recordatorio. Sin
   * esta fila no salía en el panel: no había hilo donde mirar si Meta la
   * entregó, ni donde pulsar «Recordarle la cita». Nunca lanza.
   */
  if (whatsappResult.sent) {
    await registrarRecordatorio({
      telefono: appointment.contactPhone,
      toPhoneId: lineaDeLaCita.phoneId || phoneIdActual(),
      texto: conPago
        ? whatsapp.buildValoracionPagoText(messageData, service.priceCop ?? 0)
        : virtual
          ? meetLink
            ? whatsapp.buildCitaVirtualText({ ...messageData, meetLink })
            : whatsapp.buildValoracionVirtualText(messageData)
          : whatsapp.buildConfirmationText(messageData),
      messageId: whatsappResult.messageId ?? null,
      citaId: appointment.id,
      ahora: new Date(),
      origen: virtual ? 'valoracion-virtual' : 'confirmacion',
    });
  }

  return {
    appointment: updated,
    calendarSynced: Boolean(calendarResult),
    whatsappSent: whatsappResult.sent,
    whatsappLink: whatsappResult.fallbackLink,
    manageUrl: `${env.PUBLIC_WEB_URL}/cita/${appointment.manageToken}`,
  };
}

/** Datos que puede ver quien tenga el enlace de gestión de la cita. */
export async function getByManageToken(manageToken: string) {
  const appointment = await prisma.appointment.findUnique({
    where: { manageToken },
    include: { service: { select: { name: true, durationMin: true, slug: true } } },
  });

  if (!appointment) throw HttpError.notFound('No encontramos esa cita');

  return {
    id: appointment.id,
    contactName: appointment.contactName,
    service: appointment.service,
    startsAt: appointment.startsAt,
    endsAt: appointment.endsAt,
    status: appointment.status,
    formattedDate: formatLongEs(appointment.startsAt, env.CLINIC_TIMEZONE),
    clinic: {
      name: env.CLINIC_NAME,
      address: env.CLINIC_ADDRESS,
      whatsapp: await leerWhatsappDelCentro(),
    },
  };
}

export async function confirmByToken(manageToken: string) {
  if (ensayo()) return cambiarEnEnsayo(manageToken, { estado: AppointmentStatus.CONFIRMADA });
  const appointment = await prisma.appointment.findUnique({
    where: { manageToken },
    include: { service: true },
  });
  if (!appointment) throw HttpError.notFound('No encontramos esa cita');

  if (appointment.status === AppointmentStatus.CANCELADA) {
    throw HttpError.conflict('Esta cita ya fue cancelada');
  }

  const confirmada = await prisma.appointment.update({
    where: { id: appointment.id },
    data: { status: AppointmentStatus.CONFIRMADA },
  });

  /*
   * Aquí iba un «✅ Cita confirmada por el paciente» al número del centro. Se
   * quitó por lo mismo que el de la reserva nueva: Meta no acepta texto libre
   * hacia un número que no nos ha escrito en las últimas 24 h, y el fallo se lo
   * tragaba el `.catch()`.
   *
   * Aquí además no hace falta sustituirlo por nada: confirmar es justamente lo
   * que APAGA el aviso de la campana. La cita sale de PENDIENTE, deja de contar
   * como «sin confirmar» y la lista se acorta sola — que es una señal más
   * fiable que un mensaje, porque se ve aunque nadie estuviera mirando el
   * teléfono en ese momento.
   */

  return confirmada;
}

export async function cancelByToken(manageToken: string, reason?: string) {
  if (ensayo()) return cambiarEnEnsayo(manageToken, { estado: AppointmentStatus.CANCELADA });
  const appointment = await prisma.appointment.findUnique({
    where: { manageToken },
    include: { service: true },
  });
  if (!appointment) throw HttpError.notFound('No encontramos esa cita');

  if (appointment.status === AppointmentStatus.CANCELADA) {
    return appointment;
  }

  if (appointment.googleEventId) {
    await calendar.deleteEvent(appointment.googleEventId);
  }

  const cancelled = await prisma.appointment.update({
    where: { id: appointment.id },
    data: {
      status: AppointmentStatus.CANCELADA,
      /*
       * La HORA de la cancelación, y se apunta aquí porque este es el único
       * sitio por el que pasan las tres formas de cancelar que ve el paciente:
       * el enlace del mensaje, el bot y el botón del panel.
       *
       * De aquí se cuentan los siete días del aviso de «¿la reagendamos?».
       * `updatedAt` no sirve para eso: lo mueve cualquier cambio posterior de
       * la fila, así que una cancelación de hace un mes pasaría por reciente
       * y el aviso saldría cuando ya no viene a cuento.
       */
      cancelledAt: new Date(),
      googleEventId: null,
      message: reason
        ? `${appointment.message ?? ''}\n[Cancelación] ${reason}`.trim()
        : appointment.message,
    },
  });

  await quitarMarcaPorMover(appointment.id);

  /*
   * Aquí iba un «⚠️ Cita cancelada desde la web» al número del centro. Mismo
   * motivo que los otros dos: Meta lo rechazaba por la ventana de 24 h y el
   * fallo no se veía en ninguna parte.
   *
   * Esta es la que más importaba de las tres —una cancelación es un hueco en la
   * agenda que alguien puede ofrecer a quien está esperando turno— así que es
   * la que el aviso del panel tenía que cubrir antes de quitar nada:
   * `avisosDe` saca las canceladas de las últimas 48 h por su `updatedAt`, con
   * el nombre y la hora que se liberó. Y el motivo no se pierde: queda escrito
   * en la nota de la cita, justo arriba.
   */

  return cancelled;
}

/** Reprograma manteniendo el mismo evento de Google. */
export async function reschedule(
  appointmentId: string,
  newStartsAt: Date,
  opciones: {
    desdeElPanel?: boolean;
    avisarAlPaciente?: boolean;
    /**
     * La cita queda CONFIRMADA y no PENDIENTE. Para cuando la movió el propio
     * paciente eligiendo la hora: ya dijo que viene, y si quedara pendiente el
     * bot tomaría su «ok» de despedida como la respuesta a «¿confirma?».
     */
    quedaConfirmada?: boolean;
    /**
     * OTRO TRATAMIENTO en la misma cita (11/11, (nombre): «cambiar el plasma por
     * una limpieza facial»). La duración, las reglas de la agenda y el título
     * del evento de Google pasan a ser los del nuevo.
     */
    nuevoServicioId?: string;
  } = {},
) {
  if (ensayo()) return moverEnEnsayo(appointmentId, newStartsAt, opciones.nuevoServicioId);
  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: { service: true },
  });
  if (!appointment) throw HttpError.notFound('Cita no encontrada');

  const nuevoServicio =
    opciones.nuevoServicioId && opciones.nuevoServicioId !== appointment.serviceId
      ? await prisma.service.findUnique({ where: { id: opciones.nuevoServicioId } })
      : null;
  if (opciones.nuevoServicioId && opciones.nuevoServicioId !== appointment.serviceId && !nuevoServicio?.active) {
    throw HttpError.badRequest('El tratamiento seleccionado no está disponible');
  }
  const servicio = nuevoServicio ?? appointment.service;

  const newEndsAt = addMinutes(newStartsAt, servicio.durationMin);
  await assertSlotIsFree(newStartsAt, newEndsAt, {
    desdeElPanel: opciones.desdeElPanel,
    servicio: servicio.name,
    paciente: { patientId: appointment.patientId, telefono: appointment.contactPhone },
    excluirCita: appointment.id,
  });

  if (appointment.googleEventId) {
    await calendar.updateEvent(appointment.googleEventId, {
      startsAt: newStartsAt,
      endsAt: newEndsAt,
      ...(nuevoServicio ? { summary: `${nuevoServicio.name} — ${appointment.contactName}` } : {}),
    });
  }

  const updated = await prisma.appointment.update({
    where: { id: appointment.id },
    data: {
      ...(nuevoServicio ? { serviceId: nuevoServicio.id } : {}),
      startsAt: newStartsAt,
      endsAt: newEndsAt,
      status: opciones.quedaConfirmada ? AppointmentStatus.CONFIRMADA : AppointmentStatus.PENDIENTE,
      whatsappReminderSentAt: null,
      /*
       * Mover una cita cancelada la devuelve a la vida, así que la fecha de
       * cancelación deja de ser verdad y se borra. Si se quedara puesta, la
       * tarea del reenganche vería una cita «cancelada hace siete días» que en
       * realidad está agendada para el jueves, y le escribiría al paciente
       * preguntándole si quiere reagendar lo que acaba de reagendar.
       */
      cancelledAt: null,
    },
  });

  /* Si la doctora había cerrado su día, esta cita ya no está por mover. */
  await quitarMarcaPorMover(appointment.id);
  /* Movida a un festivo desde el panel: a propósito, como al agendar. */
  if (opciones.desdeElPanel) await marcarAgendadaEnFestivo(appointment.id, newStartsAt);

  /*
   * El aviso al paciente va por PLANTILLA, no en texto libre.
   *
   * Estaba suelto, y era el peor sitio para dejarlo: una cita se mueve días
   * después de que el paciente escribiera, así que la ventana de 24 horas de
   * Meta está cerrada casi siempre y el envío se rechazaba. Como el fallo se
   * tragaba aquí mismo en el `.catch()`, la cita cambiaba de hora, el paciente
   * no se enteraba, y en el panel no quedaba constancia de que no se le había
   * avisado. Alguien se presentaba a la hora vieja.
   *
   * `sendAppointmentReschedule` usa la plantilla si está configurada y cae al
   * texto libre si no, igual que la confirmación y el recordatorio.
   */
  /*
   * El aviso se puede apagar, y hay un caso en que hay que apagarlo: cuando
   * quien movió la cita fue el propio paciente hablando con el bot. Ahí la
   * conversación YA le está diciendo la hora nueva, así que el aviso llega
   * detrás repitiendo lo que acaba de leer —y encima gasta una plantilla de
   * pago—. Por defecto sigue encendido: el que mueve la cita desde el panel es
   * el centro, y entonces el paciente no se ha enterado de nada.
   */
  if (opciones.avisarAlPaciente === false) return updated;

  void enLaLineaDelMedico(servicio.professionalId, () =>
    whatsapp.sendAppointmentReschedule({
      contactName: appointment.contactName,
      contactPhone: appointment.contactPhone,
      serviceName: servicio.name,
      startsAt: newStartsAt,
      manageToken: appointment.manageToken,
    }),
  )
    .then((envio) => {
      if (!envio.sent) {
        log.warn('no se pudo avisar de la reprogramación', {
          cita: appointment.id,
          razon: envio.reason.slice(0, 120),
        });
      }
    })
    .catch((error) => log.warn('No se pudo avisar de la reprogramación', error));

  return updated;
}

/** Mover una cita del ensayo del bot: con las mismas reglas de la agenda, sin guardar nada. */
async function moverEnEnsayo(id: string, startsAt: Date, nuevoServicioId?: string) {
  const cita = ensayo()?.citas.find((c) => c.id === id);
  if (!cita) throw HttpError.notFound('Esa cita no es de este ensayo');
  const servicio = await prisma.service.findUnique({ where: { id: nuevoServicioId ?? cita.servicioId } });
  if (!servicio?.active) throw HttpError.badRequest('El tratamiento seleccionado no está disponible');
  await assertSlotIsFree(startsAt, addMinutes(startsAt, servicio.durationMin), {
    servicio: servicio.name,
    paciente: { patientId: null, telefono: cita.telefono },
  });
  return cambiarEnEnsayo(id, {
    startsAt,
    servicio: servicio.name,
    servicioId: servicio.id,
    minutos: servicio.durationMin,
    estado: AppointmentStatus.CONFIRMADA,
  });
}
