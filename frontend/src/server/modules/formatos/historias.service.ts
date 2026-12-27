import WordExtractor from 'word-extractor';
import { Role, type ClinicalForm, type Prisma } from '@prisma/client';
import { CLAVE_WORD, fechaDeHistoria, fechaDelNombre, type HistoriaWord, type VersionDeHistoria } from '@/lib/historiaEnWord';
import { HttpError } from '@/server/lib/httpError';
import { prisma } from '@/server/lib/prisma';
import { borrarObjeto, claveDesdeRuta, esClaveValida, leerBytes } from '@/server/storage';
import { pacienteDelFormato } from './formatos.service';

/** La historia clínica en Word de un paciente. Ver `lib/historiaEnWord.ts`. */

interface DatosGuardados {
  nombre?: string;
  ruta?: string;
  tamano?: number;
  fecha?: string;
  versiones?: VersionDeHistoria[];
  editadoPor?: string;
  editadoEn?: string;
}

function comoSeVe(f: ClinicalForm): HistoriaWord {
  const d = f.data as DatosGuardados;
  return {
    id: f.id,
    nombre: d.nombre ?? 'Historia clínica.docx',
    ruta: d.ruta ?? '',
    tamano: d.tamano ?? 0,
    fecha: d.fecha ?? '',
    versiones: d.versiones ?? [],
    editadoPor: d.editadoPor ?? null,
    editadoEn: d.editadoEn ?? null,
    subidoPor: f.createdByName,
    createdAt: f.createdAt.toISOString(),
  };
}

export async function listarHistorias(patientId: string): Promise<HistoriaWord[]> {
  await pacienteDelFormato(patientId);
  const filas = await prisma.clinicalForm.findMany({ where: { patientId, kind: CLAVE_WORD }, orderBy: { createdAt: 'desc' } });
  /* Por la fecha de la atención, la más nueva arriba: así se lee una historia. */
  return filas.map(comoSeVe).sort((a, b) => fechaDeHistoria(b).localeCompare(fechaDeHistoria(a)));
}

async function comprobarArchivo(ruta: string): Promise<void> {
  /* Solo un Word subido a su carpeta: con otra ruta, la ficha serviría para abrir (o borrar) cualquier archivo. */
  const clave = claveDesdeRuta(ruta);
  if (!clave || !esClaveValida(clave) || !/^historias\/.+\.docx?$/.test(clave)) {
    throw HttpError.unprocessable('Ese archivo no es un Word subido desde la ficha.');
  }
  const usadas = await prisma.$queryRaw<unknown[]>`
    SELECT 1 FROM clinical_forms
    WHERE kind = ${CLAVE_WORD}
      AND (data->>'ruta' = ${ruta} OR data->'versiones' @> ${JSON.stringify([{ ruta }])}::jsonb)
    LIMIT 1
  `;
  if (usadas.length) throw HttpError.conflict('Ese archivo ya está guardado en una ficha.');
}

export async function guardarHistoria(
  patientId: string,
  archivo: { nombre: string; ruta: string; tamano: number; fecha?: string },
  quien: { id: string; nombre: string },
): Promise<HistoriaWord> {
  await pacienteDelFormato(patientId);
  await comprobarArchivo(archivo.ruta);
  const creada = await prisma.clinicalForm.create({
    data: { patientId, kind: CLAVE_WORD, data: { ...archivo, fecha: archivo.fecha || fechaDelNombre(archivo.nombre) }, createdById: quien.id, createdByName: quien.nombre },
  });
  return comoSeVe(creada);
}

/**
 * Guarda lo que se cambió en pantalla. El Word de antes no se borra: queda con
 * quién lo dejó así y cuándo, porque es una historia clínica.
 */
export async function editarHistoria(
  patientId: string,
  id: string,
  cambio: { ruta: string; tamano: number; sobre: string },
  quien: { nombre: string },
): Promise<HistoriaWord> {
  await comprobarArchivo(cambio.ruta);
  return prisma.$transaction(async (tx) => {
    /* Dos personas guardando a la vez: la segunda espera y ve que ya cambió. */
    await tx.$queryRaw`SELECT id FROM clinical_forms WHERE id = ${id} FOR UPDATE`;
    const fila = await tx.clinicalForm.findFirst({ where: { id, patientId, kind: CLAVE_WORD } });
    if (!fila) throw HttpError.notFound('Ese archivo ya no está');
    const antes = fila.data as DatosGuardados;
    if (antes.ruta !== cambio.sobre) {
      throw HttpError.conflict(`${antes.editadoPor ?? 'Otra persona'} cambió esta historia mientras la tenías abierta. Ciérrala y ábrela de nuevo.`);
    }
    const version: VersionDeHistoria = {
      ruta: antes.ruta,
      tamano: antes.tamano ?? 0,
      por: antes.editadoPor ?? fila.createdByName,
      en: antes.editadoEn ?? fila.createdAt.toISOString(),
    };
    const guardada = await tx.clinicalForm.update({
      where: { id },
      data: {
        data: {
          ...antes,
          /* Lo que se guarda desde la pantalla es siempre .docx. */
          nombre: (antes.nombre ?? 'Historia clínica.docx').replace(/\.docx?$/i, '.docx'),
          ruta: cambio.ruta,
          tamano: cambio.tamano,
          editadoPor: quien.nombre,
          editadoEn: new Date().toISOString(),
          versiones: [version, ...(antes.versiones ?? [])],
        } as unknown as Prisma.InputJsonObject,
      },
    });
    return comoSeVe(guardada);
  });
}

export async function borrarHistoria(patientId: string, id: string, rol: Role): Promise<void> {
  if (rol !== Role.ADMIN) throw HttpError.forbidden('Solo un administrador puede borrar una historia clínica.');
  const fila = await prisma.clinicalForm.findFirst({ where: { id, patientId, kind: CLAVE_WORD } });
  if (!fila) throw HttpError.notFound('Ese archivo ya no está');
  await prisma.clinicalForm.delete({ where: { id } });
  const vista = comoSeVe(fila);
  /* Ya no está en la ficha: si el almacenamiento falla, el archivo suelto no se ve en ninguna parte. */
  for (const { ruta } of [vista, ...vista.versiones]) {
    const clave = claveDesdeRuta(ruta);
    if (clave) await borrarObjeto(clave).catch(() => undefined);
  }
}

/**
 * Lo que dice un Word de los de antes (.doc), solo el texto: el navegador no
 * sabe dibujarlos y la clínica todavía los usa.
 */
export async function textoDeHistoria(patientId: string, id: string): Promise<string> {
  const fila = await prisma.clinicalForm.findFirst({ where: { id, patientId, kind: CLAVE_WORD } });
  const clave = fila ? claveDesdeRuta(comoSeVe(fila).ruta) : null;
  if (!clave) throw HttpError.notFound('Ese archivo ya no está');
  const { bytes } = await leerBytes(clave);
  try {
    const doc = await new WordExtractor().extract(Buffer.from(bytes));
    return doc.getBody().trim();
  } catch {
    throw HttpError.unprocessable('No pudimos leer este Word. Descárgalo para abrirlo.');
  }
}
