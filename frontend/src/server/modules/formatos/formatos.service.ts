import { Role } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { camposDelFormato, formatoPorClave, type FormatoClinico } from '@/lib/formatosClinicos';
import { pdfDelFormato, type PacienteDelFormato } from './pdf';

/**
 * LOS FORMATOS DEL DOCTOR (23/12/2026): guardar lo que se llenó y armar su PDF.
 * Ver `lib/formatosClinicos.ts` y `formatos/pdf.ts`.
 */

export function formatoGuardable(clave: string): FormatoClinico {
  const f = formatoPorClave(clave);
  if (!f) throw HttpError.badRequest('Ese formato no existe');
  if (f.clase === 'impreso') throw HttpError.badRequest('Ese formato se imprime y se llena a mano: no se guarda.');
  return f;
}

/** Solo las claves del formato, en texto y con un tope: nada más entra a la historia. */
export function limpiarDatos(f: FormatoClinico, crudo: Record<string, unknown>): Record<string, string> {
  const datos: Record<string, string> = {};
  for (const c of camposDelFormato(f)) {
    const v = crudo[c.claveCompleta];
    if (v === undefined || v === null) continue;
    const texto = String(v).slice(0, c.tipo === 'parrafo' ? 4000 : 300).trim();
    if (c.tipo === 'sino' && texto && !['SI', 'NO'].includes(texto.toUpperCase())) continue;
    if (c.tipo === 'fecha' && texto && !/^\d{4}-\d{2}-\d{2}$/.test(texto)) throw HttpError.unprocessable(`${c.etiqueta}: la fecha no es válida`);
    if (c.tipo === 'hora' && texto && !/^\d{2}:\d{2}$/.test(texto)) throw HttpError.unprocessable(`${c.etiqueta}: la hora no es válida`);
    datos[c.claveCompleta] = c.tipo === 'sino' ? texto.toUpperCase() : texto;
  }
  return datos;
}

export async function pacienteDelFormato(patientId: string) {
  const p = await prisma.patient.findUnique({
    where: { id: patientId },
    select: { id: true, fullName: true, documentId: true },
  });
  if (!p) throw HttpError.notFound('Paciente no encontrado');
  return p;
}

export function listar(patientId: string) {
  return prisma.clinicalForm.findMany({
    where: { patientId },
    orderBy: { createdAt: 'desc' },
    take: 300,
  });
}

export async function crear(
  patientId: string,
  clave: string,
  crudo: Record<string, unknown>,
  quien: { id: string; nombre: string },
) {
  const f = formatoGuardable(clave);
  await pacienteDelFormato(patientId);
  if (f.unoPorPaciente) {
    const ya = await prisma.clinicalForm.findFirst({ where: { patientId, kind: f.clave }, select: { id: true } });
    if (ya) throw HttpError.conflict(`Este paciente ya tiene ${f.nombre.toLowerCase()}: ábrela y corrígela.`);
  }
  return prisma.clinicalForm.create({
    data: { patientId, kind: f.clave, data: limpiarDatos(f, crudo), createdById: quien.id, createdByName: quien.nombre },
  });
}

export async function actualizar(patientId: string, formId: string, crudo: Record<string, unknown>) {
  const existente = await prisma.clinicalForm.findFirst({ where: { id: formId, patientId } });
  if (!existente) throw HttpError.notFound('Ese formato no existe');
  const f = formatoGuardable(existente.kind);
  return prisma.clinicalForm.update({ where: { id: formId }, data: { data: limpiarDatos(f, crudo) } });
}

/** Borrar lo de una historia clínica: solo la administración. */
export async function borrar(patientId: string, formId: string, rol: Role) {
  if (rol !== Role.ADMIN) throw HttpError.forbidden('Solo un administrador puede borrar un formato de la historia.');
  const existente = await prisma.clinicalForm.findFirst({ where: { id: formId, patientId }, select: { id: true } });
  if (!existente) throw HttpError.notFound('Ese formato no existe');
  await prisma.clinicalForm.delete({ where: { id: formId } });
}

/** El PDF: de un formato guardado, de toda la bitácora, o de uno impreso con lo que se escribió. */
export async function armarPdf(
  patientId: string,
  pedido: { clave: string; id?: string; data?: Record<string, unknown> },
): Promise<{ bytes: Uint8Array; nombre: string }> {
  const f = formatoPorClave(pedido.clave);
  if (!f) throw HttpError.badRequest('Ese formato no existe');
  const p = await pacienteDelFormato(patientId);
  const paciente: PacienteDelFormato = { nombre: p.fullName, documento: p.documentId ?? '', tipoDocumento: p.documentId ? 'CC' : '' };
  const nombre = `${f.nombre} - ${p.fullName}.pdf`;

  if (f.clase === 'impreso') {
    const datos = limpiarDatosImpreso(f, pedido.data ?? {});
    return { bytes: await pdfDelFormato(f, { data: datos }, paciente), nombre };
  }
  if (f.clase === 'bitacora') {
    const filas = await prisma.clinicalForm.findMany({ where: { patientId, kind: f.clave }, orderBy: { createdAt: 'asc' } });
    return {
      bytes: await pdfDelFormato(
        f,
        { filas: filas.map((x) => ({ data: x.data as Record<string, string>, firma: x.createdByName ?? '' })) },
        paciente,
      ),
      nombre,
    };
  }
  const guardado = pedido.id ? await prisma.clinicalForm.findFirst({ where: { id: pedido.id, patientId, kind: f.clave } }) : null;
  if (!guardado) throw HttpError.notFound('Ese formato no existe');
  /* La fórmula lleva la firma que tiene guardada en su cuenta quien la hizo (la de las facturas). */
  const autor =
    f.clave === 'formula' && guardado.createdById
      ? await prisma.user.findUnique({ where: { id: guardado.createdById }, select: { signature: true } })
      : null;
  const firmaPng = autor?.signature ? pngDeDataUrl(autor.signature) : null;
  return { bytes: await pdfDelFormato(f, { data: guardado.data as Record<string, string>, firmaPng }, paciente), nombre };
}

function limpiarDatosImpreso(f: FormatoClinico, crudo: Record<string, unknown>): Record<string, string> {
  const datos: Record<string, string> = {};
  for (const c of camposDelFormato(f)) {
    const v = crudo[c.claveCompleta];
    if (v !== undefined && v !== null) datos[c.claveCompleta] = String(v).slice(0, 300).trim();
  }
  return datos;
}

function pngDeDataUrl(dataUrl: string): Uint8Array | null {
  const m = /^data:image\/png;base64,(.+)$/.exec(dataUrl.trim());
  return m ? Uint8Array.from(Buffer.from(m[1], 'base64')) : null;
}
