import { enLaLineaDeLaCita, filtroDeLinea, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { AppointmentStatus } from '@prisma/client';
import { env } from '@/server/config/env';
import { addDays, toZonedDateKey } from '@/server/lib/datetime';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { sendTemplate, sendText } from '@/server/services/whatsapp';
import { CLASE_DEL_AVISO_AL_EQUIPO, CLASE_DEL_EQUIPO, CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA } from '@/lib/conversacionWhatsapp';
import { festivoDe, type Festivo } from '@/lib/festivos';
import { fechaEnPalabras, primerNombre } from '@/lib/mensajesCita';
import { marcarPorMover, marcasPorMover } from './cierres';
import { PREFIJO_A_PROPOSITO, textoDelFestivo } from './festivosMarcas';
import { avisarAlEquipo } from '../bot/equipo';

const log = createLogger('agenda-festivos');

/**
 * LAS CITAS QUE CAEN EN UN FESTIVO (31/10).
 *
 * El centro no atiende los festivos, pero nadie los tenía cargados: había
 * siete citas el lunes 16 de noviembre y una el lunes 2. Desde ahora el bot y
 * la web no ofrecen esos días (`availability.ts`), y esto se encarga de las
 * citas que ya estaban:
 *
 *  1. A cada paciente se le escribe —con la plantilla `WHATSAPP_TEMPLATE_CITA_FESTIVO`—
 *     que ese día es festivo y que escoja otro.
 *  2. La cita queda MARCADA «por mover», igual que cuando la doctora cierra un
 *     día: así no le llega el recordatorio de un día en que no se atiende, y
 *     cuando conteste «el martes», el bot sabe qué cita mover.
 *  3. Si no se le pudo escribir y la cita es en los próximos dos días, se
 *     avisa al equipo para que lo llame.
 *
 * Lo que el equipo agendó A PROPÓSITO en un festivo desde el panel (ver
 * `festivosMarcas.ts`) no se toca: abrir un festivo es una decisión suya.
 *
 * Corre en la tarea diaria, antes de los recordatorios. Se puede repetir sin
 * duplicar nada.
 */

const PREFIJO_AVISADA = 'agenda:festivo-avisada:';
/** Ya se le pasó al equipo para que lo llame: una vez, aunque se siga reintentando. */
const PREFIJO_AL_EQUIPO = 'agenda:festivo-al-equipo:';
/** Hasta dónde se miran citas: un poco más que lo que se puede agendar por la web. */
const DIAS_A_MIRAR = 75;
/** Sin cómo escribirle, el equipo se entera si la cita es en este plazo. */
const AVISAR_AL_EQUIPO_DESDE_MS = 2 * 24 * 60 * 60_000;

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

interface CitaEnFestivo {
  id: string;
  startsAt: Date;
  contactName: string;
  contactPhone: string;
  message: string | null;
  servicio: string;
  festivo: Festivo;
}

async function anotar(c: CitaEnFestivo, nota: string): Promise<void> {
  await prisma.appointment
    .update({ where: { id: c.id }, data: { message: `${c.message ?? ''}\n${nota}`.trim() } })
    .catch(() => {});
}

async function guardar(key: string, valor: unknown): Promise<void> {
  const value = JSON.stringify(valor);
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** Le escribe al paciente, por el WhatsApp del médico de la cita (26/12). Nunca lanza. */
async function escribirle(
  citas: CitaEnFestivo[],
): Promise<{ ok: true } | { ok: false; porque: string }> {
  return enLaLineaDeLaCita(citas[0]?.id, () => escribirleEnSuLinea(citas)).catch((fallo: unknown) => ({
    ok: false as const,
    porque: String(fallo).slice(0, 120),
  }));
}

async function escribirleEnSuLinea(
  citas: CitaEnFestivo[],
): Promise<{ ok: true } | { ok: false; porque: string }> {
  const c = citas[0];
  const servicio = [...new Set(citas.map((x) => x.servicio))].join(' y ');
  const cuando = fechaEnPalabras(c.startsAt, env.CLINIC_TIMEZONE);
  const texto = textoDelFestivo(c.contactName, servicio, cuando, c.festivo);
  const plantilla = env.WHATSAPP_TEMPLATE_CITA_FESTIVO;
  try {
    let envio = plantilla
      ? await sendTemplate(c.contactPhone, plantilla, [primerNombre(c.contactName) || 'paciente', servicio, cuando])
      : null;
    if (!envio?.sent) {
      if (!(await ventanaAbierta(c.contactPhone))) {
        return plantilla
          ? { ok: false, porque: 'WhatsApp no entregó la plantilla' }
          : { ok: false, porque: 'falta la plantilla aprobada y no ha escrito en las últimas 24 h' };
      }
      envio = await sendText(c.contactPhone, texto);
    }
    if (!envio.sent) return { ok: false, porque: 'WhatsApp no lo entregó' };

    /* En la conversación, con la cita colgada: el panel lo enseña y el bot sabe de qué cita le hablan. */
    const ahora = new Date();
    for (const [i, x] of citas.entries()) {
      await prisma.whatsappMessage
        .create({
          data: {
            wamid: i === 0 && envio.messageId ? envio.messageId : `festivo.${x.id}`,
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
            raw: { origen: 'festivo', citaId: x.id, festivo: x.festivo.fecha },
          },
        })
        .catch((fallo) =>
          log.warn('el aviso de festivo salió pero no se guardó en la conversación', {
            detalle: String(fallo).slice(0, 150),
          }),
        );
    }
    return { ok: true };
  } catch (fallo) {
    log.warn('no se pudo avisar a un paciente con cita en festivo', { detalle: String(fallo).slice(0, 150) });
    return { ok: false, porque: 'el número no es válido o falló el envío' };
  }
}

/** Las citas vigentes que caen en festivo, sin las que ya se trataron. */
export async function citasEnFestivoPorAvisar(ahora = new Date()): Promise<CitaEnFestivo[]> {
  const filas = await prisma.appointment.findMany({
    where: {
      startsAt: { gte: ahora, lt: addDays(ahora, DIAS_A_MIRAR) },
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
    },
    orderBy: { startsAt: 'asc' },
    select: {
      id: true,
      startsAt: true,
      contactName: true,
      contactPhone: true,
      message: true,
      service: { select: { name: true } },
    },
  });
  const enFestivo = filas
    .map((f) => ({ f, festivo: festivoDe(toZonedDateKey(f.startsAt, env.CLINIC_TIMEZONE)) }))
    .filter((x): x is { f: (typeof filas)[number]; festivo: Festivo } => Boolean(x.festivo));
  if (!enFestivo.length) return [];

  const ids = enFestivo.map((x) => x.f.id);
  const [marcas, tratadas] = await Promise.all([
    marcasPorMover(ids),
    prisma.setting.findMany({
      where: {
        key: { in: [...ids.map((id) => `${PREFIJO_A_PROPOSITO}${id}`), ...ids.map((id) => `${PREFIJO_AVISADA}${id}`)] },
      },
      select: { key: true, value: true },
    }),
  ]);
  /*
   * Solo cuentan como «ya avisadas» las que de verdad recibieron el aviso. La
   * versión del 31/10 guardaba también los fallos (`ok: false`) y con eso la
   * cita de (nombre) quedó fuera para siempre aunque la plantilla ya estuviera
   * aprobada (2/11): esas se vuelven a intentar.
   */
  const yaVistas = new Set(
    tratadas
      .filter((t) => t.key.startsWith(PREFIJO_A_PROPOSITO) || !/"ok"\s*:\s*false/.test(t.value))
      .map((t) => t.key.replace(PREFIJO_A_PROPOSITO, '').replace(PREFIJO_AVISADA, '')),
  );
  /*
   * Las marcadas SIN avisar (no salió el mensaje) siguen en la lista: se
   * reintenta en cada pasada hasta que le llegue o pase la cita.
   */
  return enFestivo
    .filter(({ f }) => (!marcas.has(f.id) || marcas.get(f.id)?.avisado === false) && !yaVistas.has(f.id))
    .map(({ f, festivo }) => ({
      id: f.id,
      startsAt: f.startsAt,
      contactName: f.contactName,
      contactPhone: f.contactPhone,
      message: f.message,
      servicio: f.service.name,
      festivo,
    }));
}

/**
 * La tarea: avisa a los pacientes con cita en festivo. Devuelve un resumen
 * para el registro del cron.
 */
export async function avisarCitasEnFestivo(ahora = new Date()): Promise<string> {
  const pendientes = await citasEnFestivoPorAvisar(ahora);
  if (!pendientes.length) return 'sin citas en festivo por avisar';

  const porPaciente = new Map<string, CitaEnFestivo[]>();
  for (const c of pendientes) {
    const lista = porPaciente.get(c.contactPhone) ?? [];
    lista.push(c);
    porPaciente.set(c.contactPhone, lista);
  }

  let avisados = 0;
  let alEquipo = 0;
  let esperan = 0;
  for (const citas of porPaciente.values()) {
    const resultado = await escribirle(citas);
    if (resultado.ok) {
      for (const c of citas) {
        await marcarPorMover(c.id, c.festivo.fecha, true, 'festivo').catch(() => {});
        await guardar(`${PREFIJO_AVISADA}${c.id}`, { ok: true, creado: Date.now() }).catch(() => {});
        await anotar(c, `[Agenda] Cae en festivo (${c.festivo.nombre}): se le pidió al paciente escoger otro día.`);
      }
      avisados += 1;
      continue;
    }

    /*
     * Si no salió —falta la plantilla, Meta todavía no la aprueba, un fallo
     * pasajero—, se reintenta en la próxima pasada (hay cinco al día). Cuando
     * la cita ya es en dos días, además se le avisa al equipo UNA vez para que
     * lo llame, y la cita queda marcada para que no le llegue el recordatorio
     * de un día en que no se atiende.
     */
    const pronto = citas[0].startsAt.getTime() - ahora.getTime() <= AVISAR_AL_EQUIPO_DESDE_MS;
    if (!pronto) {
      esperan += 1;
      continue;
    }
    const yaAlEquipo = await prisma.setting
      .findUnique({ where: { key: `${PREFIJO_AL_EQUIPO}${citas[0].id}` } })
      .catch(() => null);
    for (const c of citas) await marcarPorMover(c.id, c.festivo.fecha, false, 'festivo').catch(() => {});
    if (yaAlEquipo) {
      esperan += 1;
      continue;
    }
    for (const c of citas) {
      await guardar(`${PREFIJO_AL_EQUIPO}${c.id}`, { porque: resultado.porque, creado: Date.now() }).catch(() => {});
      await anotar(
        c,
        `[Agenda] Cae en festivo (${c.festivo.nombre}) y NO se le pudo avisar por WhatsApp (${resultado.porque}): hay que llamarlo.`,
      );
    }
    const c = citas[0];
    await avisarAlEquipo({
      clave: c.contactPhone,
      bsuid: null,
      telefono: c.contactPhone,
      nombre: c.contactName,
      pregunta: `Su cita de ${c.servicio} del ${fechaEnPalabras(c.startsAt, env.CLINIC_TIMEZONE)} cae en festivo (${c.festivo.nombre}).`,
      motivo:
        `Cita en día festivo: no le llegó el aviso automático (${resultado.porque}). ` +
        'Responda «reagenda» y le escribo para que escoja otro día',
    }).catch(() => false);
    alEquipo += 1;
  }

  const partes = [`${avisados} paciente(s) avisado(s)`];
  if (alEquipo) partes.push(`${alEquipo} pasado(s) al equipo para llamar`);
  if (esperan) partes.push(`${esperan} se reintentan en la próxima pasada`);
  log.info('citas en festivo', { avisados, alEquipo, esperan });
  return partes.join(', ');
}
