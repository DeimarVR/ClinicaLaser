import { firmantesDe, rellenar } from '@/lib/consentimientoCampos';
import { medicoPorId } from '@/server/modules/medicos/medicos.service';

async function dondeConsentimientoDe(medicoId: string) {
  const medico = await medicoPorId(medicoId);
  if (!medico) return {};
  return medico.isDefault ? { OR: [{ professionalId: medico.id }, { professionalId: null }] } : { professionalId: medico.id };
}
import { prisma } from '../../lib/prisma';
import { HttpError } from '../../lib/httpError';
import { construirClave, guardarObjeto } from '../../storage';
import { armarPdf } from './documento';

/**
 * Consentimientos informados.
 *
 * Dos cosas distintas que conviene no confundir:
 *
 *   PLANTILLA  el texto que redactó el centro. Se corrige, se versiona y se
 *              archiva.
 *   FIRMADO    lo que un paciente concreto firmó un día concreto. Es un
 *              documento CERRADO: se genera una vez y no se toca nunca más.
 *
 * La distinción es el corazón del módulo. Si el firmado fuera solo «plantilla X
 * + firma de Fulano», corregir mañana el texto cambiaría retroactivamente lo
 * que Fulano aceptó, y eso no es un consentimiento: es un papel en blanco con
 * una firma. Por eso al firmar se produce un PDF propio y se congelan dentro
 * los datos del paciente y la versión del texto.
 *
 * La plantilla es TEXTO, no un PDF subido. Antes era un archivo que cargaba el
 * centro y sobre el que se pegaba la firma, y era un pozo de fallos: los PDF
 * que salen de plataformas de firma vienen cifrados y la librería ni los abre,
 * los escaneados pesan de más, los que traen fuentes raras revientan al
 * guardarse. Todo eso aparecía con el paciente delante y el documento ya leído.
 * Con el texto en la base de datos no hay archivo ajeno que pueda estar mal.
 */

/* ------------------------------------------------------------------ *
 * Plantillas
 * ------------------------------------------------------------------ */

export interface PlantillaEntrada {
  name: string;
  description?: string | null;
  /** El consentimiento en sí. Párrafos separados por saltos de línea. */
  body: string;
  serviceIds: string[];
  active?: boolean;
}

/**
 * Con un médico elegido (23/12), solo los suyos; los que no dicen de quién son
 * van con el de por defecto (la doctora).
 */
export async function listarPlantillas(incluirInactivas = false, medicoId: string | null = null) {
  const deQuien = medicoId ? await dondeConsentimientoDe(medicoId) : {};
  return prisma.consentTemplate.findMany({
    where: { ...(incluirInactivas ? {} : { active: true }), ...deQuien },
    include: {
      services: { select: { id: true, name: true } },
      _count: { select: { signatures: true } },
    },
    orderBy: { name: 'asc' },
  });
}

export function crearPlantilla(datos: PlantillaEntrada, createdById?: string, professionalId: string | null = null) {
  return prisma.consentTemplate.create({
    data: {
      professionalId,
      name: datos.name.trim(),
      description: datos.description?.trim() || null,
      body: datos.body.trim(),
      createdById: createdById ?? null,
      services: { connect: datos.serviceIds.map((id) => ({ id })) },
    },
    include: { services: { select: { id: true, name: true } } },
  });
}

export async function actualizarPlantilla(id: string, datos: PlantillaEntrada) {
  const existente = await prisma.consentTemplate.findUnique({
    where: { id },
    select: { id: true, body: true, version: true },
  });
  if (!existente) throw HttpError.notFound('Plantilla no encontrada');

  const cuerpo = datos.body.trim();

  /**
   * Cambiar el texto sube la versión.
   *
   * Es lo que permite responder «qué versión firmó este paciente» cuando el
   * consentimiento se corrige a mitad de año. Cambiar el nombre, la
   * descripción o a qué tratamientos aplica no cuenta: el documento que se
   * firma no cambió.
   */
  const textoNuevo = cuerpo !== existente.body;

  return prisma.consentTemplate.update({
    where: { id },
    data: {
      name: datos.name.trim(),
      description: datos.description?.trim() || null,
      body: cuerpo,
      ...(textoNuevo ? { version: existente.version + 1 } : {}),
      ...(datos.active === undefined ? {} : { active: datos.active }),
      services: { set: datos.serviceIds.map((id) => ({ id })) },
    },
    include: { services: { select: { id: true, name: true } } },
  });
}

/**
 * Archiva la plantilla: deja de ofrecerse al firmar, pero sigue existiendo.
 *
 * Archivar es lo único que se hace desde la lista, tenga firmas o no. Antes
 * este mismo botón borraba cuando nadie había firmado y archivaba cuando sí,
 * así que la misma acción tenía dos finales distintos según un dato que no
 * estaba a la vista. Un solo concepto se explica solo.
 */
export async function archivarPlantilla(id: string) {
  await prisma.consentTemplate.update({ where: { id }, data: { active: false } });
  return { archivado: true };
}

export async function reactivarPlantilla(id: string) {
  await prisma.consentTemplate.update({ where: { id }, data: { active: true } });
  return { archivado: false };
}

/**
 * Borra la plantilla de verdad. Solo desde la vista de archivados.
 *
 * Se pide estar archivada primero a propósito: obliga a dos pasos separados en
 * el tiempo para algo que no tiene vuelta, y el segundo se da mirando una lista
 * de cosas que ya se quería limpiar, no en medio del trabajo del día.
 *
 * Lo que los pacientes firmaron NO se toca: cada firmado guarda su propio PDF y
 * su copia del nombre y la versión, y la relación es `onDelete: SetNull`. Lo
 * que se pierde es el texto de la plantilla y poder agrupar los firmados por
 * ella; por eso se avisa de cuántas firmas quedan sueltas.
 */
export async function eliminarPlantilla(id: string) {
  const plantilla = await prisma.consentTemplate.findUnique({
    where: { id },
    select: { id: true, active: true },
  });
  if (!plantilla) throw HttpError.notFound('Plantilla no encontrada');
  if (plantilla.active) {
    throw HttpError.unprocessable('Archiva el consentimiento antes de borrarlo.');
  }

  const firmas = await prisma.signedConsent.count({ where: { templateId: id } });
  await prisma.consentTemplate.delete({ where: { id } });
  return { borrado: true, firmas };
}

/* ------------------------------------------------------------------ *
 * Firma
 * ------------------------------------------------------------------ */

export interface FirmaEntrada {
  templateId: string;
  patientId: string;
  /** PNG en data URL, tal cual sale del pad de firma. */
  signature: string;
  signedAt: Date;
  professionalName?: string | null;
  notes?: string | null;
  /** La versión que se le mostró al paciente (ver `firmaSchema`). */
  templateVersion?: number;
  /** Lo escrito en los espacios en blanco del documento, en orden (23/12). */
  campos?: string[];
  /** Las firmas de los demás que nombra el documento (23/12). */
  otrasFirmas?: Array<{ rol: string; nombre: string; documento?: string | null; signature: string }>;
}

/** Una firma en data URL → los bytes del PNG. */
function pngDeLaFirma(dataUrl: string): Buffer {
  const coincide = /^data:image\/png;base64,(.+)$/.exec(dataUrl.trim());
  if (!coincide) throw HttpError.unprocessable('Una de las firmas no llegó en el formato esperado.');
  return Buffer.from(coincide[1], 'base64');
}

export async function firmar(datos: FirmaEntrada, usuarioId?: string) {
  const [plantilla, paciente] = await Promise.all([
    prisma.consentTemplate.findUnique({ where: { id: datos.templateId } }),
    prisma.patient.findUnique({
      where: { id: datos.patientId },
      select: { id: true, fullName: true, documentId: true },
    }),
  ]);

  if (!plantilla) throw HttpError.notFound('Consentimiento no encontrado');
  if (!plantilla.active) throw HttpError.unprocessable('Ese consentimiento está archivado.');
  if (!plantilla.body.trim()) {
    throw HttpError.unprocessable('Ese consentimiento no tiene texto. Escríbelo antes de firmar.');
  }
  if (!paciente) throw HttpError.notFound('Paciente no encontrado');
  if (datos.templateVersion !== undefined && datos.templateVersion !== plantilla.version) {
    throw HttpError.conflict(
      'El texto de este consentimiento se corrigió mientras el paciente lo tenía en pantalla. ' +
        'Recarga para mostrarle la versión nueva y que firme esa.',
    );
  }

  const coincide = /^data:image\/png;base64,(.+)$/.exec(datos.signature.trim());
  if (!coincide) throw HttpError.unprocessable('La firma no llegó en el formato esperado.');

  const firmaPng = Buffer.from(coincide[1], 'base64');

  /*
   * LOS DOCUMENTOS TAL CUAL (23/12): los espacios en blanco se llenan con lo
   * que se escribió, y firman todos los que el documento nombra. Los que no
   * son opcionales tienen que firmar; los demás, si firmaron, salen.
   */
  const cuerpo = rellenar(plantilla.body, datos.campos ?? []);
  const firmantes = firmantesDe(plantilla.body);
  const otras = datos.otrasFirmas ?? [];
  for (const f of firmantes) {
    if (f.esPaciente || f.opcional) continue;
    if (!otras.some((o) => o.rol.toLowerCase() === f.rol.toLowerCase())) {
      throw HttpError.unprocessable(`Falta la firma de: ${f.rol.toLowerCase()}.`);
    }
  }
  const rolDelPaciente = firmantes.find((f) => f.esPaciente)?.rol ?? 'Paciente';
  const firmas = [
    { rol: rolDelPaciente, nombre: paciente.fullName, documento: paciente.documentId, png: firmaPng },
    ...otras
      .filter((o) => firmantes.some((f) => !f.esPaciente && f.rol.toLowerCase() === o.rol.toLowerCase()))
      .map((o) => ({ rol: o.rol, nombre: o.nombre, documento: o.documento ?? null, png: pngDeLaFirma(o.signature) })),
  ];
  /* Quien atendió: el profesional que firmó, si firmó alguno. */
  const profesional = otras.find((o) => /m[eé]dic|profesional|doctor/i.test(o.rol))?.nombre;

  let pdfFirmado: Uint8Array;
  try {
    pdfFirmado = await armarPdf({
      templateName: plantilla.name,
      version: plantilla.version,
      body: cuerpo,
      patientName: paciente.fullName,
      patientDocument: paciente.documentId,
      professionalName: profesional ?? datos.professionalName ?? null,
      signedAt: datos.signedAt,
      signaturePng: firmaPng,
      notes: datos.notes ?? null,
      firmas,
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    /**
     * Ya no hay archivo ajeno que pueda venir mal, así que si esto falla es un
     * fallo nuestro y el mensaje genérico de antes solo mandaba a revisar algo
     * que no era. Se deja el detalle real: es información para arreglarlo, no
     * una instrucción imposible para quien está en el mostrador.
     */
    const detalle = error instanceof Error ? error.message : String(error);
    throw HttpError.unprocessable(`No pudimos armar el PDF del consentimiento (${detalle}).`);
  }

  const clave = construirClave('consentimientos', 'application/pdf');
  const fileUrl = await guardarObjeto(clave, pdfFirmado, 'application/pdf');

  return prisma.signedConsent.create({
    data: {
      templateId: plantilla.id,
      patientId: paciente.id,
      // Congelados: lo firmado no puede cambiar porque cambie el catálogo.
      templateName: plantilla.name,
      templateVersion: plantilla.version,
      patientName: paciente.fullName,
      patientDocument: paciente.documentId,
      signedAt: datos.signedAt,
      fileUrl,
      signature: datos.signature,
      professionalName: profesional ?? datos.professionalName ?? null,
      signedById: usuarioId ?? null,
      notes: datos.notes ?? null,
    },
    include: { patient: { select: { id: true, fullName: true } } },
  });
}

export async function listarFirmados(params: { patientId?: string; take?: number; medicoId?: string | null } = {}) {
  /*
   * En la ficha del paciente salen TODOS sus firmados. En la lista general, los
   * del médico elegido; el de una plantilla borrada no dice de quién era y sale.
   */
  const deQuien =
    params.medicoId && !params.patientId
      ? { OR: [{ template: await dondeConsentimientoDe(params.medicoId) }, { templateId: null }] }
      : {};
  return prisma.signedConsent.findMany({
    where: params.patientId ? { patientId: params.patientId } : deQuien,
    include: {
      patient: { select: { id: true, fullName: true } },
      signedBy: { select: { fullName: true } },
    },
    orderBy: { signedAt: 'desc' },
    take: params.take ?? 100,
  });
}
