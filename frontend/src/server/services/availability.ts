import { HORARIO_PUBLICO } from '@/lib/config';
import {
  nombreDelDia,
  esDiaSoloDeTrasplantes,
  esCirugiaDeTrasplante,
  cirugiaFueraDeFinDeSemana,
  esControlDeTrasplante,
  horaMinimaDelServicio,
  soloLaDoctora,
} from '@/lib/quienAtiende';
import { laHaceLaDoctora } from '@/server/modules/agenda/quienAtiendeLaCita';
import { diasCerradosDeLaDoctora } from '@/server/modules/agenda/cierres';
import { AppointmentStatus } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { HttpError } from '../lib/httpError';
import {
  addDays,
  addMinutes,
  getZonedDayOfWeek,
  minutesToTime,
  overlaps,
  parseZonedDateTime,
  timeToMinutes,
  toZonedDateKey,
  toZonedTime,
} from '../lib/datetime';
import { getBusyIntervals, ocupadosDelCalendario } from './googleCalendar';
import { festivoDe, festivosEntre } from '@/lib/festivos';
import { dondeServicioDe, medicoDelServicio, type HorarioDelDia, type Medico } from '@/server/modules/medicos/medicos.service';
import { medicoDeLaLinea } from '@/server/modules/whatsapp/lineas';

/** Granularidad de la grilla de horarios que se ofrece en la web. */
const SLOT_STEP_MINUTES = 30;

/**
 * Cuánto ocupa un procedimiento dentro de UN día de atención.
 *
 * Hay tratamientos que duran más que la jornada: un trasplante capilar es de
 * día completo y puede irse a dos. Comparar esa duración contra el horario tal
 * cual deja el día sin un solo hueco —ningún día dura 24 horas de atención—, y
 * en pantalla sale «no hay horarios disponibles» para siempre, sin explicar por
 * qué.
 *
 * Un procedimiento así no se mete en un hueco: se lleva el día. Así que para
 * decidir qué horas ofrecer se mide contra la jornada, y el que sea más largo
 * que ella simplemente arranca al abrir. Lo que dura de verdad sigue siendo lo
 * que dice el tratamiento; esto es solo para dibujar la grilla.
 */
function duracionDentroDelDia(duracion: number, aperturaMin: number, cierreMin: number): number {
  return Math.min(duracion, Math.max(0, cierreMin - aperturaMin));
}

/** No se aceptan reservas con menos de este margen. */
const MIN_LEAD_TIME_MINUTES = 120;

/**
 * Cuántos pacientes puede haber A LA VEZ en el centro.
 *
 * Doble agenda: mientras uno está en el procedimiento, el otro está en
 * preparación o en reposo. Dos es lo que da el sitio y las manos.
 *
 * Se cuenta quién está DENTRO en cada momento, no a qué hora empezó. Una cita
 * de las 3:30 que dura una hora sigue contando a las 4:00, así que a las 4:00
 * solo queda un cupo aunque a esa hora no haya empezado nadie. Contar por hora
 * de inicio dejaría entrar a tres personas solapadas sin que nada avisara.
 *
 * Sube a 3 cambiando este número y nada más, pero antes de subirlo hay que
 * saber si de verdad caben tres: el sistema no sabe cuántas camillas hay.
 */
const PACIENTES_A_LA_VEZ = 2;

/**
 * Cuántas citas hay A LA VEZ, como máximo, dentro de [desde, hasta).
 *
 * Contar todas las que se cruzan con el hueco era demasiado estricto: una
 * valoración de 5 a 6 se rechazaba con una cita de 5:00 a 5:30 y otra de 5:30 a
 * 6:00, aunque nunca hay más de una persona dentro (revisión del 20/10). Lo que
 * importa es el momento más lleno.
 */
export function maximoALaVez(citas: Array<{ start: Date; end: Date }>, desde: Date, hasta: Date): number {
  const marcas: Array<[number, number]> = [];
  for (const c of citas) {
    const ini = Math.max(c.start.getTime(), desde.getTime());
    const fin = Math.min(c.end.getTime(), hasta.getTime());
    if (ini < fin) marcas.push([ini, 1], [fin, -1]);
  }
  // A la misma hora, primero las que salen: 5:30 de salida y 5:30 de entrada no se pisan.
  marcas.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let ahora = 0;
  let maximo = 0;
  for (const [, paso] of marcas) {
    ahora += paso;
    maximo = Math.max(maximo, ahora);
  }
  return maximo;
}

/** Ventana máxima hacia el futuro para reservar. */
export const MAX_ADVANCE_DAYS = 60;

/**
 * Horario por defecto si la tabla `business_hours` está vacía.
 *
 * 0 es domingo (`Date#getUTCDay`). PENDIENTE: es un horario de relleno, igual
 * al de `prisma/seed.ts`, hasta tener el real de Clinilaser.
 *
 * Esto es solo el respaldo. Manda `business_hours`: si esa tabla tiene filas,
 * lo de aquí no se mira. Cambiar el horario de verdad es cambiar la tabla.
 */
const DEFAULT_HOURS: Record<number, { open: string; close: string; breakStart?: string; breakEnd?: string }> = {
  1: { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  2: { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  3: { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  4: { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  5: { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  6: { open: '08:00', close: '12:00' },
};

/**
 * Por qué un horario no se puede reservar.
 *
 * No es lo mismo «ya lo tomaron» que «a esa hora está cerrado». El primero se
 * dibuja en la grilla, tachado, para que el paciente entienda que ese espacio
 * existe y está tomado —si no, la hora desaparece sin explicación y parece un
 * error—. Los demás no se muestran: llenar la pantalla de casillas muertas por
 * la pausa del mediodía no le aporta nada a nadie.
 */
export type MotivoNoDisponible = 'ocupado' | 'pausa' | 'muy-pronto' | 'muy-lejos';

export interface TimeSlot {
  /** "08:30" en hora local de la clínica. */
  time: string;
  /** Instante exacto en UTC, que es lo que se manda al crear la reserva. */
  startsAt: string;
  endsAt: string;
  available: boolean;
  /** Solo viene cuando `available` es false. */
  motivo?: MotivoNoDisponible;
  /** Cuántos pacientes caben a la vez. Hoy son 2 (doble agenda). */
  cupos: number;
  /**
   * Cuántos de esos cupos siguen libres a esta hora.
   *
   * Es lo que permite que el panel distinga «vacío» de «ya hay uno, este sería
   * el segundo». Sin el número, recepción dobla una agenda sin saber que la
   * está doblando.
   */
  cuposLibres: number;
}

export interface DayAvailability {
  /** "2026-03-14" */
  date: string;
  dayOfWeek: number;
  open: boolean;
  slots: TimeSlot[];
  availableCount: number;
}

interface BusyRange {
  start: Date;
  end: Date;
  /** Solo en las citas: para no contar contra sí misma la que se está moviendo. */
  id?: string;
}

/**
 * Lo ocupado, separado en dos montones que NO valen lo mismo.
 *
 * Antes iba todo en una sola lista y cualquier cosa tapaba el horario entero.
 * Desde que se atiende a dos pacientes a la vez eso deja de servir: una cita ya
 * no tapa, ocupa uno de los dos cupos. Pero un bloqueo —vacaciones, un festivo,
 * un congreso— y un evento propio de la agenda de Google sí tapan del todo:
 * esos días no se atiende a nadie, ni a uno ni a dos.
 *
 * Mezclarlos otra vez sería ofrecer un segundo cupo en mitad de las vacaciones.
 */
interface Ocupacion {
  /** Citas del centro. Cada una gasta UN cupo del horario. */
  citas: BusyRange[];
  /** Bloqueos y agenda de Google. Cada uno tapa el horario COMPLETO. */
  tapones: BusyRange[];
}

/**
 * Lo que Google tiene ocupado y NO es ya una cita de la base. Los eventos que
 * el sistema crea para cada cita se descartan: la cita ya gasta su cupo, y
 * contarlos otra vez como tapón llenaba la franja con un solo paciente (ver
 * `ocupadosDelCalendario`). Lo que se escribió a mano en Google sigue tapando.
 */
async function ocupadoEnGoogle(from: Date, to: Date): Promise<BusyRange[]> {
  const eventos = await ocupadosDelCalendario(from, to);
  if (eventos === null) return getBusyIntervals(from, to);
  if (!eventos.length) return [];
  const propias = await prisma.appointment.findMany({
    where: { googleEventId: { in: eventos.map((e) => e.id) } },
    select: { googleEventId: true },
  });
  const deCitas = new Set(propias.map((p) => p.googleEventId));
  return eventos.filter((e) => !deCitas.has(e.id)).map(({ start, end }) => ({ start, end }));
}

async function collectBusyRanges(from: Date, to: Date, medico: Medico | null = null): Promise<Ocupacion> {
  /*
   * DOS MÉDICOS (23/12): cada uno tiene su agenda. Las citas del otro no le
   * quitan cupo, y el Google Calendar conectado tapa solo al médico que lo usa.
   * Los bloqueos del centro (vacaciones, cierres) tapan a los dos.
   */
  const deEseMedico = medico ? { service: await dondeServicioDe(medico.id) } : {};
  const conGoogle = !medico || medico.usesGoogleCalendar;
  const [appointments, blackouts, googleBusy] = await Promise.all([
    prisma.appointment.findMany({
      where: {
        startsAt: { lt: to },
        endsAt: { gt: from },
        status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
        ...deEseMedico,
      },
      select: { id: true, startsAt: true, endsAt: true },
    }),
    prisma.blackout.findMany({
      where: { startsAt: { lt: to }, endsAt: { gt: from } },
      select: { startsAt: true, endsAt: true },
    }),
    conGoogle ? ocupadoEnGoogle(from, to) : Promise.resolve([] as BusyRange[]),
  ]);

  return {
    citas: appointments.map((a) => ({ start: a.startsAt, end: a.endsAt, id: a.id })),
    tapones: [
      ...blackouts.map((b) => ({ start: b.startsAt, end: b.endsAt })),
      ...googleBusy,
    ],
  };
}

/**
 * EL DÍA DEL TRASPLANTE ES SOLO DEL TRASPLANTE (17/11, el dueño): «cuando hay
 * trasplante capilar no se puede agendar ninguna otra cita». La cirugía ocupa
 * a la doctora y al equipo el día entero, aunque en el catálogo dure una hora.
 * Devuelve los días (AAAA-MM-DD, hora de la clínica) que tienen un trasplante
 * —capilar, de barba o de cejas— pendiente o confirmado, con quién es.
 */
export async function diasConTrasplante(
  desde: Date,
  hasta: Date,
  excluir: Array<string | undefined> = [],
): Promise<Map<string, string>> {
  /* Regla opcional de la clínica (TRASPLANTE_OCUPA_EL_DIA). Apagada: ningún día se bloquea. */
  if (String(env.TRASPLANTE_OCUPA_EL_DIA) !== 'true') return new Map();
  const fuera = excluir.filter((id): id is string => Boolean(id));
  const citas = await prisma.appointment.findMany({
    where: {
      startsAt: { lt: hasta },
      endsAt: { gt: desde },
      status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
      service: { name: { contains: 'trasplante', mode: 'insensitive' } },
      ...(fuera.length ? { id: { notIn: fuera } } : {}),
    },
    select: { startsAt: true, contactName: true, service: { select: { name: true } } },
  });
  const dias = new Map<string, string>();
  for (const c of citas) {
    if (!esCirugiaDeTrasplante(c.service.name)) continue;
    dias.set(toZonedDateKey(c.startsAt, env.CLINIC_TIMEZONE), `${c.service.name} de ${c.contactName}`);
  }
  return dias;
}

export async function getHoursByDay(): Promise<
  Record<number, { open: string; close: string; breakStart?: string; breakEnd?: string } | undefined>
> {
  /*
   * Se leen TODAS las filas y después se filtran las activas, en vez de pedir
   * solo las activas a la base. Parece lo mismo y no lo es.
   *
   * Antes se pedía `where: { active: true }` y se caía al respaldo cuando la
   * consulta volvía vacía. Eso confundía dos cosas distintas: «la tabla está
   * vacía» —una instalación nueva, donde el respaldo tiene sentido— y «el
   * centro apagó todos sus días», que es una decisión explícita de no atender.
   *
   * En el segundo caso el sistema ignoraba esa decisión y aplicaba el horario
   * escrito aquí arriba, que incluye el DOMINGO. El resultado medido: con el
   * horario del centro desactivado, el bot ofrecía las 15:30 de un lunes
   * —hora que no existe en el centro— y dejaba una cita guardada en domingo,
   * mientras la pantalla de horarios decía, correctamente, que no se atiende
   * ningún día. Dos verdades en desacuerdo, y la que ganaba era la del código.
   *
   * Con filas en la tabla manda la tabla, aunque el mapa quede vacío: vacío
   * quiere decir cerrado, y cerrado es una respuesta válida.
   */
  const todas = await prisma.businessHour.findMany();
  if (todas.length === 0) return DEFAULT_HOURS;

  const map: Record<number, { open: string; close: string; breakStart?: string; breakEnd?: string }> = {};
  for (const row of todas.filter((fila) => fila.active)) {
    map[row.dayOfWeek] = {
      open: row.openTime,
      close: row.closeTime,
      breakStart: row.breakStart ?? undefined,
      breakEnd: row.breakEnd ?? undefined,
    };
  }
  return map;
}

/**
 * LAS HORAS DEL DOCTOR (29/12, nota de voz de la clínica): llega a las 9 y
 * atiende hasta las 12, de lunes a sábado; por la tarde la clínica no abre.
 * Después de las 12 es una excepción que se paga por adelantado y la agenda el
 * equipo desde el panel, donde esto no aplica. La última cita termina a las 12.
 */
export const DOCTOR_DESDE = '09:00';
export const DOCTOR_HASTA = '12:00';

function conLasHorasDelDoctor(medico: Medico | null, h: HorarioDelDia): HorarioDelDia {
  if (!medico || medico.isDefault) return h;
  const open = timeToMinutes(h.open) < timeToMinutes(DOCTOR_DESDE) ? DOCTOR_DESDE : h.open;
  const hasta = h.webUntil ?? h.close;
  const webUntil = timeToMinutes(hasta) > timeToMinutes(DOCTOR_HASTA) ? DOCTOR_HASTA : hasta;
  return { ...h, open, webUntil };
}

/**
 * El horario de un médico: el suyo si lo tiene, si no el del centro. Para la
 * web y el bot (`publico`), el día termina donde dice `webUntil`: el resto de
 * la tarde se agenda solo desde el panel (el doctor, con pago anticipado).
 */
export async function horarioDe(
  medico: Medico | null,
  publico: boolean,
): Promise<Record<number, HorarioDelDia | undefined>> {
  const base: Record<number, HorarioDelDia | undefined> = medico?.horario ?? (await getHoursByDay());
  if (!publico) return base;
  const recortado: Record<number, HorarioDelDia | undefined> = {};
  for (const [dia, original] of Object.entries(base)) {
    if (!original) continue;
    const h = conLasHorasDelDoctor(medico, original);
    if (!h.webUntil || timeToMinutes(h.webUntil) >= timeToMinutes(h.close)) {
      recortado[Number(dia)] = h;
      continue;
    }
    const cierre = h.webUntil;
    const sinPausa = h.breakStart && timeToMinutes(h.breakStart) >= timeToMinutes(cierre);
    recortado[Number(dia)] = {
      open: h.open,
      close: cierre,
      ...(h.breakStart && h.breakEnd && !sinPausa ? { breakStart: h.breakStart, breakEnd: h.breakEnd } : {}),
    };
  }
  return recortado;
}

/** Cada cuánto empieza una cita y cuántos pacientes caben a la vez, según el médico. */
function pasoYCupos(medico: Medico | null): { paso: number; cupos: number } {
  return medico
    ? { paso: medico.slotStepMin, cupos: medico.capacity }
    : { paso: SLOT_STEP_MINUTES, cupos: PACIENTES_A_LA_VEZ };
}

export interface AvailabilityQuery {
  /** "2026-03-14" — primer día del rango. */
  fromDate: string;
  /** Número de días a devolver (1-31). */
  days: number;
  /** Duración de la cita, en minutos. */
  durationMin: number;
  /**
   * La grilla es para el panel, no para la web.
   *
   * Cambia únicamente los dos márgenes que existen para frenar a un
   * desconocido: la anticipación mínima y el tope de días. Con ellos puestos,
   * la persona del mostrador veía en gris la cita de dentro de una hora —que
   * el servidor sí acepta desde el panel— y el control a tres meses salía como
   * «muy lejos» y el día aparecía entero vacío, sin decir por qué.
   *
   * Lo que NO cambia es el horario de atención: eso vale igual para los dos.
   * Lo pasado tampoco se ofrece; sin margen quiere decir «desde ahora», no
   * «desde esta mañana».
   */
  desdeElPanel?: boolean;
  /**
   * La reserva en línea de la web: solo mientras la clínica está abierta al
   * público (`HORARIO_PUBLICO`). Juan, 29/12: por la tarde no se agenda en
   * línea. El bot y el panel no lo pasan y siguen con el horario de cada médico.
   */
  enLaWeb?: boolean;
  /**
   * El nombre del servicio. Con él, los días que la doctora cerró su agenda
   * salen cerrados para lo que solo hace ella, y abiertos para lo de la
   * auxiliar y enfermería (ver `quienAtiende`). Sin él, nada cambia.
   */
  servicio?: string;
  /**
   * De quién es la cita, si se sabe. Solo cuenta para el control de trasplante
   * en los días que la doctora cerró: el del día 4 y el 7 lo hace la auxiliar,
   * el de después, ella. Sin paciente esos días se dejan abiertos y decide
   * `assertSlotIsFree` al guardar, que siempre lo sabe.
   */
  paciente?: { patientId?: string | null; telefono?: string | null };
}

/** «17:00» → «5:00 p. m.». */
function horaEnDoce(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

/**
 * ¿Lo hace la doctora ESE día? Por el nombre, salvo el control de trasplante,
 * que depende de los días desde la operación (ver `laHaceLaDoctora`). Sin
 * paciente, el control cuenta como de la doctora: el lado seguro.
 */
async function esDeLaDoctoraEseDia(
  servicio: string,
  cuando: Date,
  paciente?: { patientId?: string | null; telefono?: string | null },
): Promise<boolean> {
  if (!soloLaDoctora(servicio)) return false;
  if (!esControlDeTrasplante(servicio) || (!paciente?.patientId && !paciente?.telefono)) return true;
  return laHaceLaDoctora({ servicio, startsAt: cuando, ...paciente }).catch(() => true);
}

/**
 * Los días cerrados por la doctora que le tocan a ESTE servicio (y paciente).
 */
async function cerradosPara(
  query: AvailabilityQuery,
  desde: string,
  hasta: string,
): Promise<Set<string>> {
  if (!query.servicio || !soloLaDoctora(query.servicio)) return new Set();
  const cerrados = await diasCerradosDeLaDoctora(desde, hasta);
  if (!esControlDeTrasplante(query.servicio) || !cerrados.size) return cerrados;
  if (!query.paciente?.patientId && !query.paciente?.telefono) return new Set();
  const suyos = new Set<string>();
  for (const dia of cerrados) {
    const aMediodia = parseZonedDateTime(dia, '12:00', env.CLINIC_TIMEZONE);
    if (await laHaceLaDoctora({ servicio: query.servicio, startsAt: aMediodia, ...query.paciente })) {
      suyos.add(dia);
    }
  }
  return suyos;
}

/**
 * Calcula la disponibilidad real día por día.
 *
 * Un horario se ofrece solo si: (1) cae dentro del horario de atención,
 * (2) la cita completa termina antes del cierre, (3) no choca con ninguna cita
 * ni bloqueo, y (4) respeta el margen mínimo de anticipación.
 */
export async function getAvailability(query: AvailabilityQuery): Promise<DayAvailability[]> {
  const timeZone = env.CLINIC_TIMEZONE;
  const days = Math.min(Math.max(query.days, 1), 31);
  const duration = Math.max(query.durationMin, 15);

  const rangeStart = parseZonedDateTime(query.fromDate, '00:00', timeZone);
  const rangeEnd = addDays(rangeStart, days);

  const ahora = new Date();
  const maxBookable = query.desdeElPanel ? null : addDays(ahora, MAX_ADVANCE_DAYS);
  const earliest = query.desdeElPanel ? ahora : addMinutes(ahora, MIN_LEAD_TIME_MINUTES);

  /* Sin tratamiento dicho, el médico de la línea por la que se habla (26/12); si no, la doctora. */
  const medico = query.servicio
    ? await medicoDelServicio({ name: query.servicio }).catch(() => null)
    : ((await medicoDeLaLinea()) ?? (await medicoDelServicio(null).catch(() => null)));
  const { paso, cupos } = pasoYCupos(medico);
  const [busy, hoursByDay, cerradosParaLaDoctora, conTrasplante] = await Promise.all([
    collectBusyRanges(rangeStart, rangeEnd, medico),
    horarioDe(medico, !query.desdeElPanel),
    /* Lo que cierra la doctora no le cierra la agenda al doctor (29/12). */
    medico && !medico.isDefault
      ? new Set<string>()
      : cerradosPara(query, query.fromDate, toZonedDateKey(addDays(rangeStart, days - 1), timeZone)),
    diasConTrasplante(rangeStart, rangeEnd).catch(() => new Map<string, string>()),
  ]);

  const result: DayAvailability[] = [];

  for (let dayIndex = 0; dayIndex < days; dayIndex += 1) {
    const dayStart = addDays(rangeStart, dayIndex);
    const dateKey = toZonedDateKey(dayStart, timeZone);
    const dayOfWeek = getZonedDayOfWeek(dayStart, timeZone);
    const hours = hoursByDay[dayOfWeek];

    /*
     * Cerrado igual que un día sin horario, pero solo para lo de la doctora. Y
     * el domingo, para todo lo que no sea un trasplante: ese día el centro solo
     * opera.
     */
    const domingoSinTrasplante =
      (esDiaSoloDeTrasplantes(dayOfWeek) && Boolean(query.servicio) && !esCirugiaDeTrasplante(query.servicio)) ||
      // Y el trasplante, solo el fin de semana.
      cirugiaFueraDeFinDeSemana(query.servicio, dayOfWeek);
    /*
     * Los FESTIVOS (31/10) no se ofrecen ni al bot ni a la web. En el panel sí
     * salen: el equipo puede agendar en uno si de verdad lo necesita, y el
     * calendario lo avisa (ver `festivos.ts`).
     */
    const festivo = !query.desdeElPanel && Boolean(festivoDe(dateKey));
    /* El día de un trasplante no se agenda nada más (17/11). */
    const diaDeTrasplante = conTrasplante.has(dateKey);
    if (!hours || cerradosParaLaDoctora.has(dateKey) || domingoSinTrasplante || festivo || diaDeTrasplante) {
      result.push({ date: dateKey, dayOfWeek, open: false, slots: [], availableCount: 0 });
      continue;
    }

    /* Lo de la doctora, entre semana, desde las 5 p. m. (ver `horaMinimaDelServicio`). */
    const desdeLas =
      query.servicio && env.AGENDA_DOCTORA_DESDE
        ? horaMinimaDelServicio(
            query.servicio,
            dayOfWeek,
            await esDeLaDoctoraEseDia(query.servicio, dayStart, query.paciente),
            env.AGENDA_DOCTORA_DESDE,
          )
        : null;
    const openMin = Math.max(timeToMinutes(hours.open), desdeLas ? timeToMinutes(desdeLas) : 0);
    const closeMin = query.enLaWeb
      ? Math.min(timeToMinutes(hours.close), timeToMinutes(HORARIO_PUBLICO.franja.close))
      : timeToMinutes(hours.close);
    const breakStartMin = hours.breakStart ? timeToMinutes(hours.breakStart) : null;
    const breakEndMin = hours.breakEnd ? timeToMinutes(hours.breakEnd) : null;

    const slots: TimeSlot[] = [];

    // Lo que ocupa dentro de ESTE día. Para casi todo es la duración a secas;
    // solo cambia en los procedimientos de día completo.
    const ocupa = duracionDentroDelDia(duration, openMin, closeMin);

    /* Las citas arrancan en múltiplos del paso desde la apertura (la doctora: en punto). */
    for (let minute = openMin; minute + ocupa <= closeMin; minute += paso) {
      const slotStart = parseZonedDateTime(dateKey, minutesToTime(minute), timeZone);
      /**
       * El hueco se compara con lo que ocupa en el día, no con la duración
       * total: un trasplante que empieza el lunes no puede tachar el martes
       * entero por chocar consigo mismo.
       */
      const slotEnd = addMinutes(slotStart, ocupa);

      const insideBreak =
        breakStartMin !== null &&
        breakEndMin !== null &&
        minute < breakEndMin &&
        minute + ocupa > breakStartMin;

      const tooSoon = slotStart < earliest;
      const tooFar = maxBookable !== null && slotStart > maxBookable;

      /**
       * Un bloqueo o un evento de Google tapan el horario entero, aunque no
       * haya ni una cita: en vacaciones no se atiende a nadie.
       */
      const tapado = busy.tapones.some((r) => overlaps(slotStart, slotEnd, r.start, r.end));

      /**
       * Cuántos pacientes estarían dentro si alguien reservara este horario.
       *
       * Se cuentan las citas que se SOLAPAN con el hueco, no las que empiezan
       * a esa hora: una de las 3:30 de una hora sigue dentro a las 4:00 y tiene
       * que restar cupo ahí también.
       */
      const encima = maximoALaVez(busy.citas, slotStart, slotEnd);
      const cuposLibres = Math.max(0, cupos - encima);
      const collides = tapado || cuposLibres === 0;

      /**
       * El orden importa. Un horario de hoy dentro del margen de anticipación
       * y ADEMÁS ocupado se marca «muy-pronto», no «ocupado»: así se esconde,
       * en vez de mostrarle al paciente una hora tachada que de todos modos
       * nunca habría podido reservar.
       */
      const motivo: MotivoNoDisponible | undefined = tooSoon
        ? 'muy-pronto'
        : tooFar
          ? 'muy-lejos'
          : insideBreak
            ? 'pausa'
            : collides
              ? 'ocupado'
              : undefined;

      slots.push({
        time: minutesToTime(minute),
        startsAt: slotStart.toISOString(),
        endsAt: slotEnd.toISOString(),
        available: motivo === undefined,
        ...(motivo ? { motivo } : {}),
        cupos,
        // Si está tapado por vacaciones no queda ningún cupo, por mucho que no
        // haya citas: decir «quedan 2» ahí sería mentir.
        cuposLibres: tapado ? 0 : cuposLibres,
      });
    }

    result.push({
      date: dateKey,
      dayOfWeek,
      open: true,
      slots,
      availableCount: slots.filter((slot) => slot.available).length,
    });
  }

  return result;
}

/**
 * Vuelve a verificar el horario justo antes de guardar.
 *
 * Es imprescindible: entre que la persona vio la grilla y pulsó "reservar"
 * pudieron pasar minutos, y otro paciente pudo tomar el mismo espacio.
 */
export interface OpcionesDisponibilidad {
  /**
   * Salta los dos márgenes que solo protegen al formulario público: la
   * anticipación mínima y el tope de días.
   *
   * Existen para que un desconocido no reserve dentro de diez minutos ni con
   * un año de anticipación. Cuando la cita la agenda el centro con el paciente
   * delante, estorban: el próximo control puede caer a más de 60 días y la cita
   * de esta tarde se agenda en el mostrador media hora antes.
   *
   * El horario de atención NO se salta, ni desde el panel. Antes sí, y el
   * resultado era una agenda donde cabía cualquier hora: la regla vivía solo en
   * lo que cada quien se acordara de no escribir. Si algún día hay que atender
   * fuera de horario, se cambia el horario de ese día —o se abre esa franja—,
   * que es una decisión visible y no un descuido.
   *
   * Lo que NUNCA se salta es el cruce con otra cita: eso no es política, es
   * agendar dos personas a la misma hora.
   */
  desdeElPanel?: boolean;
  /** El nombre del servicio: ver `AvailabilityQuery.servicio`. Vale también desde el panel. */
  servicio?: string;
  /**
   * De quién es la cita. Solo hace falta para el control de trasplante, que
   * lo hace la auxiliar o la doctora según los días desde la operación.
   */
  paciente?: { patientId?: string | null; telefono?: string | null };
  /**
   * La cita que se está MOVIENDO. No cuenta como ocupación: si no, pasarla de
   * las 10:00 a las 10:30 chocaba consigo misma y decía «ya hay 2 pacientes».
   */
  excluirCita?: string;
  /** Varias, para la comprobación de después de guardar (ver `createBooking`). */
  excluirCitas?: string[];
}

export async function assertSlotIsFree(
  startsAt: Date,
  endsAt: Date,
  opciones: OpcionesDisponibilidad = {},
): Promise<void> {
  const timeZone = env.CLINIC_TIMEZONE;
  const publico = !opciones.desdeElPanel;

  if (publico && startsAt < addMinutes(new Date(), MIN_LEAD_TIME_MINUTES)) {
    throw HttpError.conflict(
      'Ese horario ya está muy próximo. Elige otro o escríbenos por WhatsApp.',
    );
  }

  if (publico && startsAt > addDays(new Date(), MAX_ADVANCE_DAYS)) {
    throw HttpError.badRequest(
      `Solo se pueden agendar citas con ${MAX_ADVANCE_DAYS} días de anticipación.`,
    );
  }

  /*
   * Un FESTIVO no entra por el bot ni por la web (31/10). Desde el panel sí: el
   * equipo puede abrir uno a propósito. Todos los días que ocupa, como abajo.
   */
  if (publico) {
    const primero = toZonedDateKey(startsAt, timeZone);
    const ultimo = toZonedDateKey(new Date(Math.max(startsAt.getTime(), endsAt.getTime() - 1)), timeZone);
    const festivo = festivosEntre(primero, ultimo)[0];
    if (festivo) {
      throw HttpError.conflict(
        `Ese día es festivo (${festivo.nombre}) y el centro no atiende. Elige otro día.`,
      );
    }
  }

  /*
   * La doctora cerró ese día: lo que solo hace ella no entra, tampoco desde el
   * panel. Si hace falta atender ese día, ella lo vuelve a abrir.
   */
  const medico = opciones.servicio
    ? await medicoDelServicio({ name: opciones.servicio }).catch(() => null)
    : ((await medicoDeLaLinea()) ?? (await medicoDelServicio(null).catch(() => null)));
  /* Y lo del doctor no: tiene su agenda aparte (29/12). */
  if (opciones.servicio && (!medico || medico.isDefault) && soloLaDoctora(opciones.servicio)) {
    /*
     * TODOS los días que ocupa, no solo el primero: un procedimiento de dos
     * días que empieza el martes no puede comerse el miércoles cerrado.
     */
    const primero = toZonedDateKey(startsAt, timeZone);
    const ultimo = toZonedDateKey(new Date(Math.max(startsAt.getTime(), endsAt.getTime() - 1)), timeZone);
    const cerrados = await diasCerradosDeLaDoctora(primero, ultimo);
    if (
      cerrados.size &&
      (await laHaceLaDoctora({ servicio: opciones.servicio, startsAt, ...opciones.paciente }))
    ) {
      throw HttpError.conflict('Ese día la doctora no atiende: su agenda está cerrada. Elige otro día.');
    }
  }

  const dayOfWeek = getZonedDayOfWeek(startsAt, timeZone);

  /* Los domingos solo trasplantes, también desde el panel (lo pidió el centro). */
  if (opciones.servicio && cirugiaFueraDeFinDeSemana(opciones.servicio, dayOfWeek)) {
    /* Solo los días del fin de semana que de verdad abren: el domingo puede estar cerrado. */
    const abiertos = await getHoursByDay();
    const cuales = [6, 0].filter((d) => abiertos[d]).map((d) => (d === 6 ? 'un sábado' : 'un domingo'));
    throw HttpError.conflict(
      `El trasplante se hace solo los fines de semana (ocupa el día entero). Elige ${cuales.join(' o ') || 'un sábado'}.`,
    );
  }
  if (
    esDiaSoloDeTrasplantes(dayOfWeek) &&
    opciones.servicio &&
    !esCirugiaDeTrasplante(opciones.servicio)
  ) {
    throw HttpError.conflict(
      `Los ${nombreDelDia(dayOfWeek)} solo se atienden trasplantes (capilar, de barba o de cejas). Elige otro día.`,
    );
  }

  /*
   * EL DÍA DE UN TRASPLANTE NO ENTRA NINGUNA OTRA CITA, si la clínica lo pide
   * (TRASPLANTE_OCUPA_EL_DIA), tampoco desde el panel. Si de verdad hace falta, primero se mueve el
   * trasplante. La cita que se está moviendo no cuenta (no choca consigo misma).
   */
  {
    const primerDia = toZonedDateKey(startsAt, timeZone);
    const desdeDia = parseZonedDateTime(primerDia, '00:00', timeZone);
    const ultimoDia = toZonedDateKey(new Date(Math.max(startsAt.getTime(), endsAt.getTime() - 1)), timeZone);
    const hastaDia = addDays(parseZonedDateTime(ultimoDia, '00:00', timeZone), 1);
    const trasplantes = await diasConTrasplante(desdeDia, hastaDia, [
      opciones.excluirCita,
      ...(opciones.excluirCitas ?? []),
    ]);
    const deQuien = trasplantes.get(primerDia) ?? [...trasplantes.values()][0];
    if (deQuien) {
      throw HttpError.conflict(
        opciones.desdeElPanel
          ? `Ese día hay un trasplante (${deQuien}): ese día no se agenda ninguna otra cita. Elige otro día.`
          : 'Ese día no hay espacio en la agenda. Elige otro día, por favor.',
      );
    }
  }

  const { cupos } = pasoYCupos(medico);
  const hoursByDay = await horarioDe(medico, publico);
  const hours = hoursByDay[dayOfWeek];

  if (!hours) {
    throw HttpError.conflict(
      medico && !medico.isDefault ? `Ese día no hay atención con ${medico.label.toLowerCase() === 'doctor' ? 'el doctor' : medico.name}.` : 'Ese día no hay atención en el centro.',
    );
  }

  const aperturaMin = timeToMinutes(hours.open);
  const cierreMin = timeToMinutes(hours.close);

  const startMin = timeToMinutes(toZonedTime(startsAt, timeZone));
  /**
   * Cuánto dura la cita, en minutos de reloj y no en «hora del día».
   *
   * Se calcula restando las dos fechas porque `endsAt` convertido a hora del
   * día pierde la información de que cae en otro día: un trasplante que empieza
   * el lunes a las 15:30 y termina el martes a las 15:30 da `endMin` igual a
   * `startMin`, y comparar esos dos números no dice nada.
   */
  const duracion = Math.round((endsAt.getTime() - startsAt.getTime()) / 60000);

  /*
   * Lo de la doctora, de lunes a viernes, desde las 5 p. m.; también desde el
   * panel (lo mandó el centro). El sábado, todo el día.
   */
  const desdeLas =
    opciones.servicio && env.AGENDA_DOCTORA_DESDE
      ? horaMinimaDelServicio(
          opciones.servicio,
          dayOfWeek,
          await esDeLaDoctoraEseDia(opciones.servicio, startsAt, opciones.paciente),
          env.AGENDA_DOCTORA_DESDE,
        )
      : null;
  if (desdeLas && startMin < timeToMinutes(desdeLas)) {
    const enPalabras = horaEnDoce(desdeLas);
    throw HttpError.conflict(
      `De lunes a viernes, los servicios con la doctora se atienden desde las ${enPalabras} ` +
        `(el sábado, todo el día). Elige una hora desde las ${enPalabras}`,
    );
  }
  const ocupaEnElDia = duracionDentroDelDia(duracion, aperturaMin, cierreMin);
  const finEnElDia = startMin + ocupaEnElDia;

  if (duracion <= 0 || startMin < aperturaMin || finEnElDia > cierreMin) {
    throw HttpError.conflict('Ese horario está fuera del horario de atención.');
  }

  if (hours.breakStart && hours.breakEnd) {
    const breakStart = timeToMinutes(hours.breakStart);
    const breakEnd = timeToMinutes(hours.breakEnd);
    if (startMin < breakEnd && finEnElDia > breakStart) {
      throw HttpError.conflict('Ese horario cae en la pausa del mediodía.');
    }
  }

  const busy = await collectBusyRanges(startsAt, endsAt, medico);

  if (busy.tapones.some((r) => overlaps(startsAt, endsAt, r.start, r.end))) {
    throw HttpError.conflict('Ese día está bloqueado en la agenda del centro.');
  }

  /**
   * La comprobación de verdad, la que decide.
   *
   * La grilla también cuenta cupos, pero eso es solo para pintar la pantalla:
   * entre que alguien la ve y pulsa «reservar» pueden pasar minutos, y en el
   * mostrador hay dos personas agendando a la vez. Aquí se vuelve a contar
   * contra la base, que es lo único que no puede estar desactualizado.
   */
  const excluidas = new Set([opciones.excluirCita, ...(opciones.excluirCitas ?? [])].filter(Boolean));
  const encima = maximoALaVez(
    busy.citas.filter((r) => !excluidas.has(r.id)),
    startsAt,
    endsAt,
  );

  if (encima >= cupos) {
    throw HttpError.conflict(
      opciones.desdeElPanel
        ? cupos === 1
          ? 'A esa hora ya hay un paciente con ese médico. Elige otro horario o mueve la otra cita.'
          : `A esa hora ya hay ${encima} pacientes, que es el máximo. Elige otro horario o mueve una de las citas.`
        : 'Ese horario acaba de llenarse. Elige otro, por favor.',
    );
  }
}
