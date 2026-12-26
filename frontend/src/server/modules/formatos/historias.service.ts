import { Role, type ClinicalForm } from '@prisma/client';
import { CLAVE_WORD, type HistoriaWord } from '@/lib/historiaEnWord';
import { HttpError } from '@/server/lib/httpError';
import { prisma } from '@/server/lib/prisma';
import { borrarObjeto, claveDesdeRuta, esClaveValida } from '@/server/storage';
import { pacienteDelFormato } from './formatos.service';

/** La historia clínica en Word de un paciente. Ver `lib/historiaEnWord.ts`. */

function comoSeVe(f: ClinicalForm): HistoriaWord {
  const d = f.data as { nombre?: string; ruta?: string; tamano?: number };
  return {
    id: f.id,
    nombre: d.nombre ?? 'Historia clínica.docx',
    ruta: d.ruta ?? '',
    tamano: d.tamano ?? 0,
    subidoPor: f.createdByName,
    createdAt: f.createdAt.toISOString(),
  };
}

export async function listarHistorias(patientId: string): Promise<HistoriaWord[]> {
  await pacienteDelFormato(patientId);
  const filas = await prisma.clinicalForm.findMany({ where: { patientId, kind: CLAVE_WORD }, orderBy: { createdAt: 'desc' } });
  return filas.map(comoSeVe);
}

export async function guardarHistoria(
  patientId: string,
  archivo: { nombre: string; ruta: string; tamano: number },
  quien: { id: string; nombre: string },
): Promise<HistoriaWord> {
  await pacienteDelFormato(patientId);
  /* Solo un Word subido a su carpeta: con otra ruta, la ficha serviría para abrir (o borrar) cualquier archivo. */
  const clave = claveDesdeRuta(archivo.ruta);
  if (!clave || !esClaveValida(clave) || !/^historias\/.+\.docx?$/.test(clave)) {
    throw HttpError.unprocessable('Ese archivo no es un Word subido desde la ficha.');
  }
  const usada = await prisma.clinicalForm.findFirst({
    where: { kind: CLAVE_WORD, data: { path: ['ruta'], equals: archivo.ruta } },
    select: { id: true },
  });
  if (usada) throw HttpError.conflict('Ese archivo ya está guardado en una ficha.');
  const creada = await prisma.clinicalForm.create({
    data: { patientId, kind: CLAVE_WORD, data: archivo, createdById: quien.id, createdByName: quien.nombre },
  });
  return comoSeVe(creada);
}

export async function borrarHistoria(patientId: string, id: string, rol: Role): Promise<void> {
  if (rol !== Role.ADMIN) throw HttpError.forbidden('Solo un administrador puede borrar una historia clínica.');
  const fila = await prisma.clinicalForm.findFirst({ where: { id, patientId, kind: CLAVE_WORD } });
  if (!fila) throw HttpError.notFound('Ese archivo ya no está');
  await prisma.clinicalForm.delete({ where: { id } });
  const clave = claveDesdeRuta(comoSeVe(fila).ruta);
  /* Ya no está en la ficha: si el almacenamiento falla, el archivo suelto no se ve en ninguna parte. */
  if (clave) await borrarObjeto(clave).catch(() => undefined);
}
