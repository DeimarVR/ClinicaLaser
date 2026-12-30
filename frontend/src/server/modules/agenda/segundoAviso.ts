import { conLinea, filtroDeLinea, lineaDeLaCita, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { AppointmentStatus } from '@prisma/client';
import { env } from '@/server/config/env';
import { toZonedDateKey } from '@/server/lib/datetime';
import { createLogger } from '@/server/lib/logger';
import { normalizePhone } from '@/server/lib/phone';
import { prisma } from '@/server/lib/prisma';
import { sendTemplate, sendText } from '@/server/services/whatsapp';
import { CLASE_DEL_AVISO_AL_EQUIPO, CLASE_DEL_EQUIPO, CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA } from '@/lib/conversacionWhatsapp';
import { festivoDe } from '@/lib/festivos';
import { fechaEnPalabras, primerNombre } from '@/lib/mensajesCita';
import { anotarSegundoAviso, todasLasMarcasPorMover, type PorMover } from './cierres';

const log = createLogger('agenda-segundo-aviso');

/**
 * EL SEGUNDO AVISO A QUIEN NO CONTESTÓ (3/11).
 *
 * Cuando la doctora cierra un día, una cita cae en festivo o el equipo pide
 * «reagenda», al paciente se le escribe una vez y la cita queda marcada «por
 * mover» (sin recordatorio). Si no contestaba, nadie insistía: la cita se
 * quedaba en un día en que no se atiende hasta que alguien la viera a mano.
 *
 * Ahora, si pasados dos días no ha escrito NADA, se le escribe una segunda y
 * última vez. Las reglas:
 *  - solo a quien SÍ recibió el primero (los que no, los reintenta su propia
 *    tarea o los llama el equipo);
 *  - si escribió algo después del primero —aunque no haya escogido día— no se
 *    le insiste: ya hay conversación y la lleva el bot o el equipo;
 *  - si la cita es muy pronto, no se esperan dos días: basta con uno;
 *  - marcas de hace más de diez días no se tocan (las viejas, de antes de que
 *    existiera esto, no reciben un aviso de golpe);
 *  - un aviso por paciente, aunque tenga dos citas ese día.
 *
 * Nunca lanza. Corre con la pasada de cada hora, solo en horario de escribir.
 */

const HORA = 60 * 60_000;
const DIA = 24 * HORA;
/** Lo normal: dos días después del primero. */
export const ESPERA_MS = 2 * DIA;
/** Si la cita es en menos de un día y medio, basta con esperar un día. */
const ESPERA_SI_ES_PRONTO_MS = 20 * HORA;
const PRONTO_MS = 36 * HORA;
/** Marcas más viejas que esto no reciben segundo aviso. */
const MAS_VIEJA_MS = 10 * DIA;

const CLASES_NUESTRAS = [CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_DEL_EQUIPO, CLASE_DEL_AVISO_AL_EQUIPO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA];

interface CitaPorInsistir {
  id: string;
  startsAt: Date;
  contactName: string;
  contactPhone: string;
  message: string | null;
  servicio: string;
  marca: PorMover;
}

function variantes(telefono: string): string[] {
  let normal = '';
  try {
    normal = normalizePhone(telefono);
  } catch {
    /* un número raro se busca tal cual */
  }
  return [...new Set([telefono, telefono.replace(/\D/g, ''), normal].filter(Boolean))];
}

/** ¿El paciente escribió algo (suyo, no nuestro) desde el primer aviso? */
async function contestoDesde(telefono: string, desde: Date): Promise<boolean> {
  const fila = await prisma.whatsappMessage.findFirst({
    where: { fromPhone: { in: variantes(telefono) }, kind: { notIn: CLASES_NUESTRAS }, sentAt: { gt: desde } },
    select: { id: true },
  });
  return Boolean(fila);
}

async function ventanaAbierta(telefono: string, ahora: Date): Promise<boolean> {
  const fila = await prisma.whatsappMessage.findFirst({
    where: {
      ...(await filtroDeLinea()),
      fromPhone: { in: variantes(telefono) },
      kind: { notIn: CLASES_NUESTRAS },
      sentAt: { gte: new Date(ahora.getTime() - 23 * HORA) },
    },
    select: { id: true },
  });
  return Boolean(fila);
}

/** Las citas a las que ya toca insistirles. Exportado para las pruebas. */
export async function citasPorInsistir(ahora = new Date()): Promise<CitaPorInsistir[]> {
  const marcas = await todasLasMarcasPorMover();
  const candidatas = [...marcas.entries()].filter(
    ([, m]) => m.avisado !== false && !m.segundoAviso && ahora.getTime() - m.creado <= MAS_VIEJA_MS,
  );
  if (!candidatas.length) return [];

  const citas = await prisma.appointment.findMany({
    where: {
      id: { in: candidatas.map(([id]) => id) },
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
    },
    select: {
      id: true,
      startsAt: true,
      contactName: true,
      contactPhone: true,
      message: true,
      service: { select: { name: true } },
    },
  });

  const salida: CitaPorInsistir[] = [];
  for (const c of citas) {
    const marca = marcas.get(c.id);
    if (!marca) continue;
    const espero = ahora.getTime() - marca.creado;
    const esPronto = c.startsAt.getTime() - ahora.getTime() <= PRONTO_MS;
    if (espero < (esPronto ? ESPERA_SI_ES_PRONTO_MS : ESPERA_MS)) continue;
    if (await contestoDesde(c.contactPhone, new Date(marca.creado))) continue;
    salida.push({
      id: c.id,
      startsAt: c.startsAt,
      contactName: c.contactName,
      contactPhone: c.contactPhone,
      message: c.message,
      servicio: c.service.name,
      marca,
    });
  }
  return salida;
}

/** El porqué, como lo dijo el primer aviso. */
function porque(citas: CitaPorInsistir[]): string {
  const c = citas[0];
  if (c.marca.motivo === 'festivo') {
    const festivo = festivoDe(toZonedDateKey(c.startsAt, env.CLINIC_TIMEZONE));
    return festivo ? `cae en día festivo (${festivo.nombre}) y ese día el centro no atiende` : 'debe pasarse a otro día';
  }
  if (c.marca.motivo === 'cierre') return 'debe pasarse a otro día porque ese día no hay atención en la clínica';
  if (c.marca.motivo === 'equipo') return 'necesita reprogramarse';
  if (c.marca.motivo === 'paciente') return 'quedó pendiente por reprogramar, como nos indicó';
  return 'debe pasarse a otro día por un ajuste en la agenda de la doctora';
}

export function textoDelSegundoAviso(citas: CitaPorInsistir[]): { texto: string; cuerpo: string; cuando: string; servicio: string } {
  const c = citas[0];
  const servicio = citas.map((x) => x.servicio).filter((v, i, a) => a.indexOf(v) === i).join(' y ');
  const cuando = fechaEnPalabras(c.startsAt, env.CLINIC_TIMEZONE);
  const cuerpo =
    `le recordamos que su cita de ${servicio} del ${cuando} ${porque(citas)}. ` +
    'Todavía no la hemos reagendado: por favor respóndanos por este chat qué día y hora le quedan mejor ' +
    'y con gusto se la reagendamos.';
  const nombre = primerNombre(c.contactName);
  const texto = `${nombre ? `Hola ${nombre}` : 'Hola'}, le escribimos de nuevo de ${env.CLINIC_NAME}: ${cuerpo}`;
  return { texto, cuerpo, cuando, servicio };
}

async function escribirle(
  citas: CitaPorInsistir[],
  ahora: Date,
): Promise<{ ok: true; messageId?: string; texto: string } | { ok: false; porque: string }> {
  const c = citas[0];
  const { texto, cuerpo, cuando, servicio } = textoDelSegundoAviso(citas);
  const nombre = primerNombre(c.contactName) || 'paciente';
  try {
    if (await ventanaAbierta(c.contactPhone, ahora)) {
      const envio = await sendText(c.contactPhone, texto);
      if (envio.sent) return { ok: true, messageId: envio.messageId, texto };
    }
    /*
     * Fuera de las 24 horas, la plantilla del mismo motivo que el primero (el
     * paciente reconoce el mensaje), y si esa no sale, la de respuesta del
     * centro con el texto del segundo aviso.
     */
    const propia =
      c.marca.motivo === 'festivo'
        ? env.WHATSAPP_TEMPLATE_CITA_FESTIVO
        : c.marca.motivo === 'equipo' || c.marca.motivo === 'paciente' || c.marca.motivo === 'cierre'
          ? undefined
          : env.WHATSAPP_TEMPLATE_CITA_POR_MOVER || 'cita_por_reprogramar';
    if (propia) {
      const envio = await sendTemplate(c.contactPhone, propia, [nombre, servicio, cuando]);
      if (envio.sent) return { ok: true, messageId: envio.messageId, texto };
    }
    if (env.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO) {
      const envio = await sendTemplate(c.contactPhone, env.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO, [nombre, cuerpo]);
      if (envio.sent) return { ok: true, messageId: envio.messageId, texto };
      return { ok: false, porque: envio.reason.slice(0, 120) };
    }
    return { ok: false, porque: 'no hay plantilla para escribirle fuera de las 24 horas' };
  } catch (fallo) {
    return { ok: false, porque: String(fallo).slice(0, 120) };
  }
}

/** La tarea. Devuelve un resumen para el registro del cron. */
export async function mandarSegundosAvisos(ahora = new Date()): Promise<string> {
  try {
    const pendientes = await citasPorInsistir(ahora);
    if (!pendientes.length) return 'nadie por insistir';

    const porPaciente = new Map<string, CitaPorInsistir[]>();
    for (const c of pendientes) {
      const clave = variantes(c.contactPhone).at(-1) ?? c.contactPhone;
      const lista = porPaciente.get(clave) ?? [];
      lista.push(c);
      porPaciente.set(clave, lista);
    }

    let enviados = 0;
    let fallidos = 0;
    for (const citas of porPaciente.values()) {
      /* Por el WhatsApp del médico de la cita (26/12). */
      const linea = await lineaDeLaCita(citas[0].id);
      const r = await conLinea(linea, () => escribirle(citas, ahora));
      if (!r.ok) {
        // Se reintenta en la próxima pasada; al paciente no le llegó nada.
        fallidos += 1;
        log.warn('no salió el segundo aviso', { cita: citas[0].id, porque: r.porque });
        continue;
      }
      enviados += 1;
      const c = citas[0];
      for (const [i, x] of citas.entries()) {
        await anotarSegundoAviso(x.id, ahora.getTime()).catch(() => {});
        await prisma.appointment
          .update({
            where: { id: x.id },
            data: { message: `${x.message ?? ''}\n[Agenda] No contestó el aviso de reprogramar: se le escribió por segunda vez.`.trim() },
          })
          .catch(() => {});
        await prisma.whatsappMessage
          .create({
            data: {
              wamid: i === 0 && r.messageId ? r.messageId : `segundo-aviso.${x.id}.${ahora.getTime()}`,
              fromPhone: c.contactPhone,
              fromUserId: null,
              toPhoneId: linea.phoneId || phoneIdActual(),
              kind: CLASE_DEL_RECORDATORIO,
              body: null,
              replyText: r.texto,
              sentAt: ahora,
              handledAt: ahora,
              needsHuman: false,
              appointmentId: x.id,
              raw: { origen: 'segundo-aviso', citaId: x.id },
            },
          })
          .catch((fallo) =>
            log.warn('el segundo aviso salió pero no se guardó', { detalle: String(fallo).slice(0, 150) }),
          );
      }
    }
    return `segundos avisos: ${enviados} enviados${fallidos ? `, ${fallidos} sin salir` : ''}`;
  } catch (fallo) {
    log.warn('falló la tarea del segundo aviso', { detalle: String(fallo).slice(0, 150) });
    return `error: ${String(fallo).slice(0, 120)}`;
  }
}
