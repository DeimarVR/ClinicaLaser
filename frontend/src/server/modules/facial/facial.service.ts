import { prisma } from '../../lib/prisma';
import { HttpError } from '../../lib/httpError';
import {
  comprobarFilasPropias,
  comprobarMismoPaciente,
  comprobarVersion,
  crearUnaVez,
  versionTomada,
} from '../../lib/envioUnico';

/**
 * Ficha facial y estética.
 *
 * Documento aparte de la ficha capilar. Lo que comparten es el paciente y el
 * criterio: los datos personales se congelan al abrirla, y las sesiones se
 * cotejan por id al guardar en vez de borrarse y recrearse.
 */

export interface LineaEntrada {
  id?: string;
  sessionDate: Date;
  sessionLabel?: string | null;
  serviceId?: string | null;
  zones: string[];
  productId?: string | null;
  productName?: string | null;
  lotNumber?: string | null;
  quantity?: number | null;
  quantityUnit?: string | null;
  technique?: string | null;
  findings?: string | null;
  homeCare?: string | null;
  weightKg?: string | null;
  heightCm?: string | null;
  heartRate?: string | null;
  bloodPressure?: string | null;
  nextControl?: Date | null;
  nextControlTime?: string | null;
  nextControlServiceId?: string | null;
  professionalSignature?: string | null;
  patientSignature?: string | null;
}

export interface FichaEntrada {
  patientId: string;
  openedAt: Date;
  patientName: string;
  patientDocument?: string | null;
  patientAge?: number | null;
  patientPhone?: string | null;
  skinType?: string | null;
  skinCondition?: string | null;
  concerns: string[];
  allergies?: string | null;
  contraindications?: string | null;
  notes?: string | null;
  entries: LineaEntrada[];
  /** `updatedAt` con que se cargó el formulario (ver `comprobarVersion`). */
  version?: string | null;
  /** Una por intento de crear (ver `crearUnaVez`). */
  claveDeEnvio?: string | null;
}

const CON_TODO = {
  patient: { select: { id: true, fullName: true, phone: true, documentId: true } },
  createdBy: { select: { fullName: true } },
  entries: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      service: { select: { id: true, name: true } },
      nextControlService: { select: { id: true, name: true } },
      product: { select: { id: true, name: true, unit: true } },
    },
  },
};

/** Los campos de una línea, listos para crear o actualizar. */
function datosDeLinea(linea: LineaEntrada, indice: number) {
  return {
    sessionDate: linea.sessionDate,
    sessionLabel: linea.sessionLabel?.trim() || null,
    serviceId: linea.serviceId || null,
    zones: linea.zones,
    productId: linea.productId || null,
    productName: linea.productName?.trim() || null,
    lotNumber: linea.lotNumber?.trim() || null,
    quantity: linea.quantity ?? null,
    quantityUnit: linea.quantityUnit?.trim() || null,
    technique: linea.technique?.trim() || null,
    findings: linea.findings?.trim() || null,
    homeCare: linea.homeCare?.trim() || null,
    // Signos vitales de la sesión (5/11), ya normalizados por el esquema.
    weightKg: linea.weightKg?.trim() || null,
    heightCm: linea.heightCm?.trim() || null,
    heartRate: linea.heartRate?.trim() || null,
    bloodPressure: linea.bloodPressure?.trim() || null,
    nextControl: linea.nextControl ?? null,
    nextControlTime: linea.nextControlTime?.trim() || null,
    nextControlServiceId: linea.nextControlServiceId || null,
    professionalSignature: linea.professionalSignature ?? null,
    patientSignature: linea.patientSignature ?? null,
    sortOrder: indice,
  };
}

export async function crear(datos: FichaEntrada, createdById?: string) {
  const paciente = await prisma.patient.findUnique({
    where: { id: datos.patientId },
    select: { id: true },
  });
  if (!paciente) throw HttpError.notFound('Paciente no encontrado');

  const resultado = await crearUnaVez('facial', datos.claveDeEnvio, () => prisma.facialRecord.create({
    data: {
      patientId: datos.patientId,
      openedAt: datos.openedAt,
      patientName: datos.patientName.trim(),
      patientDocument: datos.patientDocument?.trim() || null,
      patientAge: datos.patientAge ?? null,
      patientPhone: datos.patientPhone?.trim() || null,
      skinType: (datos.skinType as never) || null,
      skinCondition: datos.skinCondition?.trim() || null,
      concerns: datos.concerns,
      allergies: datos.allergies?.trim() || null,
      contraindications: datos.contraindications?.trim() || null,
      notes: datos.notes?.trim() || null,
      createdById: createdById ?? null,
      entries: { create: datos.entries.map(datosDeLinea) },
    },
    include: CON_TODO,
  }));
  if (!resultado.repetida) return resultado.creada;
  const previa = await obtener(resultado.idPrevio);
  if (!previa) throw HttpError.notFound('La ficha que se creó con este envío ya no existe. Recarga la página.');
  return previa;
}

export async function actualizar(id: string, datos: FichaEntrada) {
  const existente = await prisma.facialRecord.findUnique({
    where: { id },
    select: { id: true, patientId: true, updatedAt: true, entries: { select: { id: true } } },
  });
  if (!existente) throw HttpError.notFound('Ficha no encontrada');
  comprobarVersion(datos.version, existente.updatedAt);
  comprobarMismoPaciente(datos.patientId, existente.patientId);
  comprobarFilasPropias(
    existente.entries.map((e) => e.id),
    datos.entries.map((linea) => linea.id),
  );

  /**
   * Las líneas se cotejan POR ID, no se borran todas para volver a crearlas.
   *
   * Recrearlas cambiaría el id de cada sesión en cada guardado, y con él
   * cualquier referencia que apunte a ella —la cita del próximo control, el
   * día que se enlace—.
   */
  const llegan = new Set(datos.entries.map((linea) => linea.id).filter(Boolean));
  const aBorrar = existente.entries.filter((linea) => !llegan.has(linea.id)).map((l) => l.id);

  await prisma.$transaction(async (tx) => {
    const { count } = await tx.facialRecord.updateMany({
      where: { id: existente.id, updatedAt: existente.updatedAt },
      data: {
        openedAt: datos.openedAt,
        patientName: datos.patientName.trim(),
        patientDocument: datos.patientDocument?.trim() || null,
        patientAge: datos.patientAge ?? null,
        patientPhone: datos.patientPhone?.trim() || null,
        skinType: (datos.skinType as never) || null,
        skinCondition: datos.skinCondition?.trim() || null,
        concerns: datos.concerns,
        allergies: datos.allergies?.trim() || null,
        contraindications: datos.contraindications?.trim() || null,
        notes: datos.notes?.trim() || null,
        updatedAt: new Date(),
      },
    });
    versionTomada(count);
    if (aBorrar.length > 0) await tx.facialEntry.deleteMany({ where: { id: { in: aBorrar } } });
    for (const [indice, linea] of datos.entries.entries()) {
      if (linea.id) {
        await tx.facialEntry.update({ where: { id: linea.id }, data: datosDeLinea(linea, indice) });
      } else {
        await tx.facialEntry.create({ data: { ...datosDeLinea(linea, indice), recordId: existente.id } });
      }
    }
  }, { timeout: 20_000, maxWait: 10_000 });

  return prisma.facialRecord.findUnique({ where: { id: existente.id }, include: CON_TODO });
}

export function obtener(id: string) {
  return prisma.facialRecord.findUnique({ where: { id }, include: CON_TODO });
}

export function listar(params: { patientId?: string; q?: string; take?: number } = {}) {
  return prisma.facialRecord.findMany({
    where: {
      ...(params.patientId ? { patientId: params.patientId } : {}),
      ...(params.q
        ? {
            OR: [
              { patientName: { contains: params.q, mode: 'insensitive' as const } },
              { patientDocument: { contains: params.q } },
            ],
          }
        : {}),
    },
    include: {
      patient: { select: { id: true, fullName: true } },
      _count: { select: { entries: true } },
    },
    orderBy: { openedAt: 'desc' },
    take: params.take ?? 50,
  });
}

export async function borrar(id: string) {
  const existe = await prisma.facialRecord.findUnique({ where: { id }, select: { id: true } });
  if (!existe) throw HttpError.notFound('Ficha no encontrada');

  // Las sesiones caen con la ficha por la cascada declarada en el esquema.
  await prisma.facialRecord.delete({ where: { id } });
  return { ok: true };
}
