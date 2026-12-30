import { AppointmentStatus, Prisma } from '@prisma/client';
import { env } from '@/server/config/env';
import { addDays, toZonedDateKey } from '@/server/lib/datetime';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { sendTemplate, sendText } from '@/server/services/whatsapp';
import { conLinea, filtroDeLinea, lineaDelMedico, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { CLASE_DEL_AVISO_AL_EQUIPO, CLASE_DEL_EQUIPO, CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA } from '@/lib/conversacionWhatsapp';
import { fechaEnPalabras, primerNombre } from '@/lib/mensajesCita';
import { textoParaElPaciente } from '../bot/doctora';
import { marcarPorMover, marcasPorMover } from './cierres';

const log = createLogger('agenda-citas-en-bloqueo');

/**
 * LAS CITAS QUE QUEDAN DENTRO DE UN BLOQUEO DE LA AGENDA (30/12, juan).
 *
 * El bloqueo (`Blackout`) impide agendar, pero a quien YA tenía cita nadie le
 * escribía, y encima le llegaba el recordatorio. Ahora se le pide escoger otro
 * día, igual que cuando la doctora cierra el suyo: la cita queda «por mover»
 * (sin recordatorio) y, cuando conteste, el bot se la reagenda.
 *
 * Solo las citas que existían cuando se vio el bloqueo por primera vez: una que
 * aparezca después (anotada en Google Calendar) es a propósito y no se toca.
 *
 * Corre cada hora, de día, y en la tarea diaria antes de los recordatorios.
 */

const PREFIJO_VISTO = 'agenda:bloqueo-visto:';
/** Con el id del bloqueo: si la cita se mueve y cae en otro, ese también se avisa. */
const PREFIJO_AVISADA = 'agenda:bloqueo-avisada:';
const DIAS_A_MIRAR = 90;

const seleccion = {
  id: true,
  startsAt: true,
  endsAt: true,
  createdAt: true,
  contactName: true,
  contactPhone: true,
  message: true,
  service: { select: { name: true, professionalId: true, professional: { select: { isDefault: true } } } },
} satisfies Prisma.AppointmentSelect;
type Cita = Prisma.AppointmentGetPayload<{ select: typeof seleccion }>;

/** Desde cuándo se conoce ese bloqueo. La primera vez, desde ahora. */
async function vistoDesde(bloqueoId: string, ahora: Date): Promise<number> {
  const key = `${PREFIJO_VISTO}${bloqueoId}`;
  const fila = await prisma.setting.upsert({ where: { key }, create: { key, value: String(ahora.getTime()) }, update: {} });
  return Number(fila.value) || ahora.getTime();
}

/** Aparta el aviso: solo una pasada lo logra, aunque dos corran a la vez. */
async function apartar(key: string): Promise<boolean> {
  try {
    await prisma.setting.create({ data: { key, value: String(Date.now()) } });
    return true;
  } catch (fallo) {
    if (fallo instanceof Prisma.PrismaClientKnownRequestError && fallo.code === 'P2002') return false;
    throw fallo;
  }
}

async function ventanaAbierta(telefono: string): Promise<boolean> {
  const fila = await prisma.whatsappMessage.findFirst({
    where: {
      ...(await filtroDeLinea()),
      fromPhone: telefono,
      kind: { notIn: [CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_DEL_EQUIPO, CLASE_DEL_AVISO_AL_EQUIPO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA] },
      sentAt: { gte: new Date(Date.now() - 23 * 60 * 60_000) },
    },
    select: { wamid: true },
  });
  return Boolean(fila);
}

/** Le escribe por la línea fijada. Devuelve si salió, y deja el mensaje en su conversación. */
async function escribirle(c: Cita): Promise<boolean> {
  if (!c.contactPhone) return false;
  const servicio = c.service.name;
  const cuando = fechaEnPalabras(c.startsAt, env.CLINIC_TIMEZONE);
  const nombre = primerNombre(c.contactName);
  const cuerpo =
    `ese día no habrá atención en la clínica, así que su cita de ${servicio} del ${cuando} debe pasarse a otro día. ` +
    'Le ofrecemos disculpas por el cambio. Por favor respóndanos por este chat qué día y hora le quedan mejor ' +
    'y con gusto se la reagendamos.';
  let texto = `${nombre ? `Hola ${nombre}` : 'Hola'}, le saludamos de ${env.CLINIC_NAME}: ${cuerpo}`;

  let envio = (await ventanaAbierta(c.contactPhone)) ? await sendText(c.contactPhone, texto) : null;
  /* La plantilla dice «la agenda de la doctora»: no sirve para lo del doctor. */
  if (!envio?.sent && (!c.service.professionalId || c.service.professional?.isDefault)) {
    envio = await sendTemplate(c.contactPhone, env.WHATSAPP_TEMPLATE_CITA_POR_MOVER || 'cita_por_reprogramar', [
      nombre || 'paciente',
      servicio,
      cuando,
    ]);
    if (envio.sent) texto = textoParaElPaciente(c.contactName, servicio, cuando);
  }
  if (!envio?.sent && env.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO) {
    envio = await sendTemplate(c.contactPhone, env.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO, [nombre || 'paciente', cuerpo]);
  }
  if (!envio?.sent) {
    log.warn('no salió el aviso de cita en un bloqueo', { cita: c.id, razon: envio?.reason?.slice(0, 120) ?? 'sin plantilla' });
    return false;
  }

  const ahora = new Date();
  await prisma.whatsappMessage
    .create({
      data: {
        wamid: envio.messageId ?? `bloqueo.${c.id}.${ahora.getTime()}`,
        fromPhone: c.contactPhone,
        fromUserId: null,
        toPhoneId: phoneIdActual(),
        kind: CLASE_DEL_RECORDATORIO,
        body: null,
        replyText: texto,
        sentAt: ahora,
        handledAt: ahora,
        needsHuman: false,
        appointmentId: c.id,
        raw: { origen: 'cierre-centro', citaId: c.id },
      },
    })
    .catch((fallo) => log.warn('el aviso salió pero no se guardó en la conversación', { detalle: String(fallo).slice(0, 150) }));
  return true;
}

/** La tarea. Se puede repetir: lo avisado no se repite y lo que no salió se reintenta. */
export async function avisarCitasEnBloqueo(ahora = new Date()): Promise<string> {
  const bloqueos = await prisma.blackout.findMany({
    where: { endsAt: { gt: ahora }, startsAt: { lt: addDays(ahora, DIAS_A_MIRAR) } },
    orderBy: { startsAt: 'asc' },
  });
  let avisados = 0;
  let sinAviso = 0;
  for (const b of bloqueos) {
    const desde = await vistoDesde(b.id, ahora);
    const citas = await prisma.appointment.findMany({
      where: {
        startsAt: { gte: ahora, lt: b.endsAt },
        endsAt: { gt: b.startsAt },
        createdAt: { lte: new Date(desde) },
        status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
      },
      orderBy: { startsAt: 'asc' },
      select: seleccion,
    });
    const marcas = await marcasPorMover(citas.map((c) => c.id));
    for (const c of citas) {
      const marca = marcas.get(c.id);
      if (marca && marca.avisado !== false) continue;
      const clave = `${PREFIJO_AVISADA}${b.id}:${c.id}`;
      if (!(await apartar(clave))) continue;

      const salio = await lineaDelMedico(c.service.professionalId)
        .then((linea) => conLinea(linea, () => escribirle(c)))
        .catch((fallo: unknown) => {
          log.warn('falló el aviso de cita en un bloqueo', { cita: c.id, detalle: String(fallo).slice(0, 150) });
          return false;
        });
      /* Marcada siempre: sin la marca le saldría el recordatorio de un día cerrado. */
      await marcarPorMover(c.id, toZonedDateKey(c.startsAt, env.CLINIC_TIMEZONE), salio, 'cierre');
      if (salio) avisados += 1;
      else {
        sinAviso += 1;
        await prisma.setting.deleteMany({ where: { key: clave } });
      }
      if (salio || !marca) {
        const nota = salio
          ? '[Agenda] La clínica no atiende ese día: se le pidió al paciente escoger otro.'
          : '[Agenda] La clínica no atiende ese día y NO se le pudo avisar por WhatsApp: hay que llamarlo.';
        await prisma.appointment
          .update({ where: { id: c.id }, data: { message: `${c.message ?? ''}\n${nota}`.trim() } })
          .catch(() => {});
      }
    }
  }
  if (!avisados && !sinAviso) return 'sin citas en días bloqueados por avisar';
  return `${avisados} avisada(s)${sinAviso ? `, ${sinAviso} sin poder avisar` : ''}`;
}
