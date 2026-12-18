import { AppointmentSource, AppointmentStatus, CareType, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { HttpError } from '../../lib/httpError';
import { fechaDesdeClave } from '../../lib/fechaDia';
import { parseZonedDateTime } from '../../lib/datetime';
import { env } from '../../config/env';
import { createLogger } from '../../lib/logger';
import { variantesDeAcento } from '../../lib/acentos';
import * as citas from '../appointments/appointments.service';
import * as calendar from '../../services/googleCalendar';
import { quitarMarcaPorMover } from '../agenda/cierres';
import { comprobarMismoPaciente, crearUnaVez, versionTomada } from '../../lib/envioUnico';

const log = createLogger('control-pacientes');

/**
 * Ficha de control evolutivo.
 *
 * Reproduce la hoja de papel del centro: un bloque de datos del paciente y una
 * tabla con una fila por sesión.
 *
 * Es INDEPENDIENTE de los planes y sesiones que ya existen. Se decidió así
 * para no tocar el portal de seguimiento del paciente, que hoy funciona. El
 * costo, asumido a conciencia, es que una visita puede quedar registrada en
 * los dos lados.
 */

type LineaEntrada = {
  sessionDate: string;
  controlLabel?: string | null;
  alopeciaType?: string | null;
  treatment?: string | null;
  treatedZone?: string | null;
  oralMedication?: string | null;
  topicalMedication?: string | null;
  shampoo?: string | null;
  findings?: string | null;
  weightKg?: string | null;
  heightCm?: string | null;
  heartRate?: string | null;
  bloodPressure?: string | null;
  nextControl?: string | null;
  nextControlTime?: string | null;
  nextControlServiceId?: string | null;
  professionalSignature?: string | null;
  patientSignature?: string | null;
  /*
   * Las firmas pueden venir AUSENTES (undefined) en una fila que ya existía:
   * quiere decir «la misma de antes». El formulario deja de reenviar en cada
   * guardado las firmas que no cambiaron, que eran casi todo el peso de la
   * petición y lo que hacía lento el guardado de las fichas largas.
   */
  /**
   * Id de la fila si ya existía.
   *
   * Se usa para CASAR las filas al actualizar en vez de borrarlas todas: si se
   * borraran, se perdería el vínculo con la cita ya agendada y al guardar de
   * nuevo se crearía una cita repetida.
   */
  id?: string | null;
};

export type FichaEntrada = {
  patientId: string;
  procedureDate: string;
  patientName: string;
  patientDocument?: string | null;
  patientAge?: number | null;
  patientPhone?: string | null;
  careType: CareType;
  totalSessions?: number | null;
  transplantBeard: boolean;
  transplantEyebrows: boolean;
  transplantScalp: boolean;
  transplantZones: number[];
  follicles?: number | null;
  folliclesLost?: number | null;
  warranty?: string | null;
  markedZones: string[];
  notes?: string | null;
  entries: LineaEntrada[];
  /**
   * El `updatedAt` de la ficha tal como la cargó el formulario. Si alguien la
   * guardó después, se rechaza en vez de pisar lo que esa persona agregó.
   */
  version?: string | null;
  /**
   * Una clave por intento de CREAR, que el formulario genera una vez. Si la
   * misma creación llega dos veces —se cortó la conexión y la persona volvió a
   * darle a guardar— se devuelve la ficha ya creada en vez de crear otra.
   */
  claveDeEnvio?: string | null;
};

const limpio = (valor: string | null | undefined) => valor?.trim() || null;

/** Traduce las filas del formulario a lo que espera Prisma. */
function prepararLineas(entries: LineaEntrada[]) {
  return entries.map((linea, indice) => ({
    sessionDate: fechaDesdeClave(linea.sessionDate),
    controlLabel: limpio(linea.controlLabel),
    alopeciaType: limpio(linea.alopeciaType),
    treatment: limpio(linea.treatment),
    treatedZone: limpio(linea.treatedZone),
    oralMedication: limpio(linea.oralMedication),
    topicalMedication: limpio(linea.topicalMedication),
    shampoo: limpio(linea.shampoo),
    findings: limpio(linea.findings),
    weightKg: limpio(linea.weightKg),
    heightCm: limpio(linea.heightCm),
    heartRate: limpio(linea.heartRate),
    bloodPressure: limpio(linea.bloodPressure),
    nextControl: linea.nextControl ? fechaDesdeClave(linea.nextControl) : null,
    nextControlTime: limpio(linea.nextControlTime),
    nextControlServiceId: limpio(linea.nextControlServiceId),
    // undefined = «la misma de antes» (solo en filas que ya existían).
    professionalSignature:
      linea.professionalSignature === undefined ? undefined : linea.professionalSignature,
    patientSignature: linea.patientSignature === undefined ? undefined : linea.patientSignature,
    sortOrder: indice,
  }));
}

/** Los campos de cabecera, comunes a crear y actualizar. */
function prepararCabecera(datos: FichaEntrada) {
  return {
    procedureDate: fechaDesdeClave(datos.procedureDate),
    patientName: datos.patientName.trim(),
    patientDocument: limpio(datos.patientDocument),
    patientAge: datos.patientAge ?? null,
    patientPhone: limpio(datos.patientPhone),
    careType: datos.careType,
    totalSessions: datos.totalSessions ?? null,
    transplantBeard: datos.transplantBeard,
    transplantEyebrows: datos.transplantEyebrows,
    transplantScalp: datos.transplantScalp,
    // Ordenadas y sin repetidos: el formulario alterna casillas y un doble
    // clic no puede dejar [1,1,2] guardado.
    transplantZones: [...new Set(datos.transplantZones)].sort((a, b) => a - b),
    follicles: datos.follicles ?? null,
    folliclesLost: datos.folliclesLost ?? null,
    warranty: limpio(datos.warranty),
    markedZones: [...new Set(datos.markedZones)],
    notes: limpio(datos.notes),
  };
}

const CON_DETALLE = {
  entries: {
    orderBy: { sortOrder: 'asc' },
    include: {
      nextControlAppointment: {
        select: { id: true, startsAt: true, status: true, googleHtmlLink: true },
      },
    },
  },
  patient: { select: { id: true, fullName: true } },
  createdBy: { select: { id: true, fullName: true } },
} satisfies Prisma.ClinicalRecordInclude;

/** Lo que cambió en un guardado, para que la agenda toque SOLO eso. */
export interface CambiosDeLaFicha {
  /** Filas cuyo próximo control (fecha, hora o tratamiento) es nuevo o cambió. */
  controlesCambiados: Set<string>;
  /** Citas de filas que se quitaron: se cancelan si siguen vivas. */
  citasDeFilasQuitadas: string[];
}


export async function crear(
  datos: FichaEntrada,
  createdById?: string,
): Promise<{ ficha: Awaited<ReturnType<typeof obtener>>; cambios: CambiosDeLaFicha; repetida: boolean }> {
  const paciente = await prisma.patient.findUnique({ where: { id: datos.patientId } });
  if (!paciente) throw HttpError.unprocessable('El paciente no existe');

  /*
   * LA MISMA CREACIÓN DOS VECES NO HACE DOS FICHAS. Pasaba de verdad: la
   * conexión se cortaba a mitad del guardado, el servidor terminaba igual, y
   * al volver a darle a «Crear ficha» salía una segunda ficha con sus citas y
   * sus WhatsApp repetidos. La clave se reserva ANTES de crear: si otra
   * petición con la misma clave ya pasó, se devuelve su ficha.
   */
  const resultado = await crearUnaVez('ficha', datos.claveDeEnvio, () =>
    prisma.clinicalRecord.create({
      data: {
        ...prepararCabecera(datos),
        patientId: datos.patientId,
        createdById: createdById ?? null,
        entries: { create: prepararLineas(datos.entries) },
      },
      include: CON_DETALLE,
    }),
  );
  if (resultado.repetida) {
    return {
      ficha: await obtener(resultado.idPrevio),
      cambios: { controlesCambiados: new Set(), citasDeFilasQuitadas: [] },
      repetida: true,
    };
  }
  const creada = resultado.creada;

  return {
    ficha: creada,
    cambios: {
      controlesCambiados: new Set(creada.entries.filter((e) => e.nextControl).map((e) => e.id)),
      citasDeFilasQuitadas: [],
    },
    repetida: false,
  };
}

/** La llave del próximo control de una fila, para saber si cambió. */
function llaveDelControl(fila: {
  nextControl: Date | null;
  nextControlTime: string | null;
  nextControlServiceId: string | null;
}): string {
  return [
    fila.nextControl ? fila.nextControl.toISOString().slice(0, 10) : '',
    fila.nextControlTime ?? '',
    fila.nextControlServiceId ?? '',
  ].join('|');
}

const CAMPOS_DE_TEXTO = [
  'controlLabel',
  'alopeciaType',
  'treatment',
  'treatedZone',
  'oralMedication',
  'topicalMedication',
  'shampoo',
  'findings',
  'weightKg',
  'heightCm',
  'heartRate',
  'bloodPressure',
  'nextControlTime',
  'nextControlServiceId',
] as const;

export async function actualizar(
  id: string,
  datos: FichaEntrada,
): Promise<{ ficha: Awaited<ReturnType<typeof obtener>>; cambios: CambiosDeLaFicha }> {
  const existente = await prisma.clinicalRecord.findUnique({
    where: { id },
    include: { entries: true },
  });
  if (!existente) throw HttpError.notFound('Ficha no encontrada');

  /*
   * DOS PERSONAS CON LA MISMA FICHA ABIERTA. Sin esto, la que guardaba de
   * última borraba sin aviso lo que la otra había agregado —la sesión de hoy,
   * con sus firmas—, porque las filas que no venían se daban por quitadas.
   */
  if (datos.version && new Date(datos.version).getTime() !== existente.updatedAt.getTime()) {
    throw HttpError.conflict(
      'Alguien más guardó esta ficha mientras la tenías abierta, y lo tuyo NO se guardó para no ' +
        'borrar lo suyo. Copia lo que escribiste, recarga la página y vuelve a agregarlo.',
    );
  }

  comprobarMismoPaciente(datos.patientId, existente.patientId);

  /*
   * Cada fila que dice ser de antes tiene que ser DE ESTA FICHA, y una sola
   * vez. Un id ajeno modificaba la fila de otro paciente.
   */
  const deEstaFicha = new Map(existente.entries.map((e) => [e.id, e]));
  const vistos = new Set<string>();
  for (const linea of datos.entries) {
    if (!linea.id) continue;
    if (!deEstaFicha.has(linea.id) || vistos.has(linea.id)) {
      throw HttpError.conflict(
        'Una de las filas ya no corresponde a esta ficha (quizá se borró desde otro equipo). ' +
          'Recarga la página antes de guardar.',
      );
    }
    vistos.add(linea.id);
  }

  const preparadas = prepararLineas(datos.entries);
  const quitadas = existente.entries.filter((e) => !vistos.has(e.id));
  const controlesCambiados = new Set<string>();

  const actualizada = await prisma.$transaction(
    async (tx) => {
      const { count } = await tx.clinicalRecord.updateMany({
        where: { id, updatedAt: existente.updatedAt },
        data: { updatedAt: new Date() },
      });
      versionTomada(count);

      if (quitadas.length) {
        await tx.clinicalEntry.deleteMany({ where: { id: { in: quitadas.map((e) => e.id) } } });
      }

      for (const [indice, linea] of preparadas.entries()) {
        const idLinea = datos.entries[indice].id;
        if (!idLinea) {
          const nueva = await tx.clinicalEntry.create({
            data: {
              ...linea,
              professionalSignature: linea.professionalSignature ?? null,
              patientSignature: linea.patientSignature ?? null,
              recordId: id,
            },
          });
          if (nueva.nextControl) controlesCambiados.add(nueva.id);
          continue;
        }

        /*
         * Solo se escribe lo que cambió. Antes se reescribían TODAS las filas
         * con sus firmas en cada guardado, dentro de una transacción de cinco
         * segundos: una ficha larga con la base lenta no alcanzaba y no se
         * guardaba nada.
         */
        const antes = deEstaFicha.get(idLinea)!;
        const igual =
          antes.sessionDate.getTime() === linea.sessionDate.getTime() &&
          (antes.nextControl?.getTime() ?? null) === (linea.nextControl?.getTime() ?? null) &&
          antes.sortOrder === linea.sortOrder &&
          CAMPOS_DE_TEXTO.every((campo) => (antes[campo] ?? null) === (linea[campo] ?? null)) &&
          (linea.professionalSignature === undefined ||
            linea.professionalSignature === antes.professionalSignature) &&
          (linea.patientSignature === undefined || linea.patientSignature === antes.patientSignature);
        if (llaveDelControl(antes) !== llaveDelControl(linea)) controlesCambiados.add(idLinea);
        if (igual) continue;
        await tx.clinicalEntry.update({ where: { id: idLinea }, data: linea });
      }

      return tx.clinicalRecord.update({
        where: { id },
        data: { ...prepararCabecera(datos), patientId: existente.patientId },
        include: CON_DETALLE,
      });
    },
    { timeout: 20_000, maxWait: 10_000 },
  );

  return {
    ficha: actualizada,
    cambios: {
      controlesCambiados,
      citasDeFilasQuitadas: quitadas
        .map((e) => e.nextControlAppointmentId)
        .filter((v): v is string => Boolean(v)),
    },
  };
}

export async function obtener(id: string) {
  const ficha = await prisma.clinicalRecord.findUnique({ where: { id }, include: CON_DETALLE });
  if (!ficha) throw HttpError.notFound('Ficha no encontrada');
  return ficha;
}

/**
 * Las palabras de la búsqueda, todas obligatorias.
 *
 * Antes se buscaba la frase entera como un solo pedazo de texto: escribir
 * «(nombre) (nombre)» no encontraba a «juan david moncayo muñoz» —porque esas dos
 * palabras no van pegadas— y en cambio, mientras se terminaba de escribir, la
 * respuesta de «(nombre)» llegaba tarde y pintaba a todos los (nombre) del centro. El
 * resultado era una lista llena de gente que no se estaba buscando.
 *
 * Ahora cada palabra tiene que aparecer en ALGÚN dato del paciente: nombre,
 * documento o teléfono. «(nombre) (nombre)» encuentra a (nombre) (nombre) (nombre) (nombre) y
 * NO a (nombre) (nombre) España, porque a ese le falta «moncayo». Y si no hay nadie,
 * no sale nadie: es lo que se pidió.
 */
function palabrasDe(q: string | undefined): string[] {
  return (q ?? '').trim().split(/\s+/).filter(Boolean);
}

function condicionDeBusqueda(q: string | undefined): Prisma.ClinicalRecordWhereInput[] {
  return palabrasDe(q).map((palabra) => ({
    OR: variantesDeAcento(palabra).flatMap((v) => [
      { patientName: { contains: v, mode: 'insensitive' as const } },
      { patientDocument: { contains: v } },
      { patientPhone: { contains: v } },
    ]),
  }));
}

/** Lo mismo, para la tabla de fichas faciales. */
function condicionFacial(q: string | undefined): Prisma.FacialRecordWhereInput[] {
  return palabrasDe(q).map((palabra) => ({
    OR: variantesDeAcento(palabra).flatMap((v) => [
      { patientName: { contains: v, mode: 'insensitive' as const } },
      { patientDocument: { contains: v } },
      { patientPhone: { contains: v } },
    ]),
  }));
}

/** Los tres tipos de ficha que se pueden filtrar en el listado. */
export type TipoDeFicha = CareType | 'FACIAL';

/**
 * El listado junta las fichas capilares y las faciales.
 *
 * Viven en tablas distintas —la facial no tiene zonas ni folículos, y forzarlas
 * en una sola tabla habría llenado cada fila de columnas vacías—, pero para
 * quien busca a un paciente eso es un detalle interno: quiere ver sus fichas,
 * no dos listas. Se piden las dos y se mezclan acá.
 *
 * El precio: la paginación se hace sobre la mezcla, así que se piden `take +
 * skip` de cada tabla y se corta después. Con el volumen del centro —decenas de
 * fichas, no millones— eso es más barato que la alternativa, y es exacto.
 */
export async function listar(filtro: {
  q?: string;
  patientId?: string;
  careType?: TipoDeFicha;
  take: number;
  skip: number;
}) {
  const hasta = filtro.take + filtro.skip;
  const soloFaciales = filtro.careType === 'FACIAL';
  const soloCapilares = Boolean(filtro.careType) && !soloFaciales;

  const whereCapilar: Prisma.ClinicalRecordWhereInput = {
    ...(filtro.patientId ? { patientId: filtro.patientId } : {}),
    ...(soloCapilares ? { careType: filtro.careType as CareType } : {}),
    ...(condicionDeBusqueda(filtro.q).length
      ? { AND: condicionDeBusqueda(filtro.q) }
      : {}),
  };

  const whereFacial: Prisma.FacialRecordWhereInput = {
    ...(filtro.patientId ? { patientId: filtro.patientId } : {}),
    ...(condicionFacial(filtro.q).length ? { AND: condicionFacial(filtro.q) } : {}),
  };

  const [capilares, totalCapilar, faciales, totalFacial] = await Promise.all([
    soloFaciales
      ? []
      : prisma.clinicalRecord.findMany({
          where: whereCapilar,
          // Las firmas viven en las filas y pesan; el listado no las necesita.
          include: {
            patient: { select: { id: true, fullName: true } },
            _count: { select: { entries: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { procedureDate: 'desc' }, { id: 'desc' }],
          take: hasta,
        }),
    soloFaciales ? 0 : prisma.clinicalRecord.count({ where: whereCapilar }),
    soloCapilares
      ? []
      : prisma.facialRecord.findMany({
          where: whereFacial,
          include: {
            patient: { select: { id: true, fullName: true } },
            _count: { select: { entries: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { openedAt: 'desc' }, { id: 'desc' }],
          take: hasta,
        }),
    soloCapilares ? 0 : prisma.facialRecord.count({ where: whereFacial }),
  ]);

  /**
   * Las dos tablas se traducen a una sola forma antes de mezclarlas. La ficha
   * facial guarda la fecha en `openedAt` y no tiene tipo de atención; acá pasa
   * a `procedureDate` y a un `careType` de «FACIAL», para que la pantalla no
   * tenga que saber de qué tabla vino cada fila.
   */
  const unificadas = [
    ...capilares.map((ficha) => ({
      id: ficha.id,
      procedureDate: ficha.procedureDate,
      createdAt: ficha.createdAt,
      patientName: ficha.patientName,
      patientDocument: ficha.patientDocument,
      patientPhone: ficha.patientPhone,
      careType: ficha.careType as TipoDeFicha,
      patient: ficha.patient,
      _count: ficha._count,
    })),
    ...faciales.map((ficha) => ({
      id: ficha.id,
      procedureDate: ficha.openedAt,
      createdAt: ficha.createdAt,
      patientName: ficha.patientName,
      patientDocument: ficha.patientDocument,
      patientPhone: ficha.patientPhone,
      careType: 'FACIAL' as TipoDeFicha,
      patient: ficha.patient,
      _count: ficha._count,
    })),
  ].sort((a, b) => {
    const porCreacion = b.createdAt.getTime() - a.createdAt.getTime();
    if (porCreacion !== 0) return porCreacion;
    const porFecha = b.procedureDate.getTime() - a.procedureDate.getTime();
    return porFecha !== 0 ? porFecha : b.id.localeCompare(a.id);
  });

  return {
    items: unificadas.slice(filtro.skip, hasta),
    total: totalCapilar + totalFacial,
    take: filtro.take,
    skip: filtro.skip,
  };
}

/**
 * Borrar una ficha clínica es destruir historia médica, así que solo ADMIN
 * puede y la ruta lo exige. Aquí no hay baja lógica porque, a diferencia de
 * una factura, no hay consecutivo que cuadrar: lo que protege el dato es el
 * permiso, no un estado.
 */
export async function eliminar(id: string) {
  const ficha = await prisma.clinicalRecord.findUnique({
    where: { id },
    select: { entries: { select: { nextControlAppointmentId: true } } },
  });
  if (!ficha) throw HttpError.notFound('Ficha no encontrada');
  await prisma.clinicalRecord.delete({ where: { id } });
  /* Sus controles que seguían agendados ya no tienen de dónde colgar. */
  await cancelarCitasDeControl(
    ficha.entries.map((e) => e.nextControlAppointmentId).filter((v): v is string => Boolean(v)),
  );
}

/* -------------------------------------------------------------------------
 * Próximo control → cita en la agenda
 * ---------------------------------------------------------------------- */

/**
 * Combina la fecha del próximo control con su hora, en la zona de la clínica.
 *
 * La fecha se guarda a medianoche UTC; pegarle la hora sin más daría un
 * instante corrido cinco horas y una cita de las 3 de la tarde caería a las 10
 * de la mañana. `parseZonedDateTime` ya resuelve eso bien —y sin depender de
 * la zona en la que corra el servidor, que es donde fallan las versiones
 * caseras—, así que se reutiliza.
 */
function instanteEnLaClinica(fecha: Date, hora: string): Date | null {
  try {
    return parseZonedDateTime(fecha.toISOString().slice(0, 10), hora, env.CLINIC_TIMEZONE);
  } catch {
    return null;
  }
}

export interface AvisoAgenda {
  sesion: number;
  /** Cómo se llama esa fila en la hoja («3H», «sesión del 9 oct»), para encontrarla. */
  etiqueta?: string;
  mensaje: string;
}

const VIVAS: AppointmentStatus[] = [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA];

/**
 * Cancela, SIN escribirle al paciente, citas de próximos controles que se
 * quitaron de la ficha. Solo las que siguen vivas y no han pasado; una cita
 * atendida o ya pasada no se toca. Sin `cancelledAt` a propósito: esa fecha es
 * la que dispara el «¿la reagendamos?» a la semana, y aquí quien la quitó fue
 * el centro. Nunca lanza.
 */
export async function cancelarCitasDeControl(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const vivas = await prisma.appointment.findMany({
    where: { id: { in: ids }, status: { in: VIVAS }, startsAt: { gt: new Date() } },
    select: { id: true, googleEventId: true },
  });
  for (const cita of vivas) {
    try {
      if (cita.googleEventId) await calendar.deleteEvent(cita.googleEventId);
      await prisma.appointment.update({
        where: { id: cita.id },
        data: { status: AppointmentStatus.CANCELADA, googleEventId: null },
      });
      await quitarMarcaPorMover(cita.id);
    } catch (error) {
      log.warn('No se pudo cancelar la cita de un control quitado', error);
    }
  }
}

/**
 * Lleva a la agenda los próximos controles QUE CAMBIARON en este guardado.
 *
 * ANTES recorría todas las filas en cada guardado y trataba la ficha como la
 * verdad: una cita que el paciente había cancelado volvía a crearse (con su
 * WhatsApp de confirmación), una que recepción o el bot habían movido volvía a
 * la hora vieja —aunque ya hubiera pasado—, y una atendida volvía a quedar
 * pendiente. Guardar una ficha para corregir una tilde movía la agenda.
 *
 * Ahora una fila solo toca la agenda si su fecha, hora o tratamiento del
 * próximo control son nuevos o cambiaron. Y nunca se agenda en el pasado.
 *
 * Devuelve avisos en vez de lanzar: la ficha ya está guardada cuando esto
 * corre, y un choque de horarios no puede hacer que se pierda lo escrito.
 */
export async function sincronizarProximosControles(
  recordId: string,
  cambiadas: Set<string>,
): Promise<AvisoAgenda[]> {
  if (!cambiadas.size) return [];
  const ficha = await prisma.clinicalRecord.findUnique({
    where: { id: recordId },
    include: {
      patient: true,
      entries: { orderBy: { sortOrder: 'asc' }, include: { nextControlAppointment: true } },
    },
  });
  if (!ficha) return [];

  const avisos: AvisoAgenda[] = [];

  for (const [indice, linea] of ficha.entries.entries()) {
    if (!cambiadas.has(linea.id)) continue;
    const sesion = indice + 1;
    const etiqueta = linea.controlLabel?.trim() || `fila ${sesion}`;
    const avisar = (mensaje: string) => avisos.push({ sesion, etiqueta, mensaje });
    const quiereCita = Boolean(linea.nextControl && linea.nextControlTime && linea.nextControlServiceId);
    const cita = linea.nextControlAppointment;
    const viva = Boolean(cita && VIVAS.includes(cita.status));

    // --- Ya no quiere cita: se cancela la que había, si sigue viva ---------
    if (!quiereCita) {
      if (cita && viva) {
        await cancelarCitasDeControl([cita.id]);
        await prisma.clinicalEntry
          .update({ where: { id: linea.id }, data: { nextControlAppointmentId: null } })
          .catch(() => {});
      }
      continue;
    }

    const inicio = instanteEnLaClinica(linea.nextControl!, linea.nextControlTime!);
    if (!inicio) {
      avisar('La hora del próximo control no es válida.');
      continue;
    }
    if (inicio.getTime() <= Date.now()) {
      avisar('Esa fecha y hora ya pasaron: no se agendó nada.');
      continue;
    }

    // --- Ya existe y sigue viva -------------------------------------------
    if (cita && viva) {
      const mismoMomento = cita.startsAt.getTime() === inicio.getTime();
      const mismoServicio = cita.serviceId === linea.nextControlServiceId;
      if (mismoMomento && mismoServicio) continue;

      if (mismoServicio) {
        try {
          await citas.reschedule(cita.id, inicio, { desdeElPanel: true });
        } catch (error) {
          log.warn('No se pudo mover la cita del próximo control', error);
          avisar(
            error instanceof HttpError
              ? `No pudimos mover la cita: ${error.message} La cita sigue en su hora anterior.`
              : 'No pudimos mover la cita en la agenda; sigue en su hora anterior.',
          );
        }
        continue;
      }
      /*
       * Cambió el tratamiento: se agenda la NUEVA primero y solo si entra se
       * cancela la vieja. Al revés, si la nueva no cabía, el paciente se quedaba
       * sin ninguna cita y sin enterarse.
       */
    }

    // --- Crear (y, si había una viva de otro tratamiento, cambiarla) -----
    try {
      const reserva = await citas.createBooking({
        serviceId: linea.nextControlServiceId!,
        contactName: ficha.patientName,
        contactPhone: ficha.patientPhone ?? ficha.patient.phone,
        patientId: ficha.patientId,
        startsAt: inicio,
        source: AppointmentSource.PRESENCIAL,
        message: `Próximo control · ficha del ${ficha.procedureDate.toISOString().slice(0, 10)}`,
        desdeElPanel: true,
      });

      await prisma.clinicalEntry.update({
        where: { id: linea.id },
        data: { nextControlAppointmentId: reserva.appointment.id },
      });
      if (cita && viva) await cancelarCitasDeControl([cita.id]);
    } catch (error) {
      log.warn('No se pudo agendar el próximo control', error);
      const porQue = error instanceof HttpError ? `: ${error.message}` : '.';
      avisar(
        cita && viva
          ? `No pudimos cambiar el tratamiento de la cita${porQue} La cita anterior se dejó como estaba.`
          : `No pudimos agendar el próximo control${porQue}`,
      );
    }
  }

  return avisos;
}
