import { Role } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireAuth, requireRole, route } from '@/server/http';
import { CON_FOTOS, registroSchema } from '../esquema';
import {
  comprobarFilasPropias,
  comprobarMismoPaciente,
  comprobarVersion,
  versionTomada,
} from '@/server/lib/envioUnico';
import { borrarArchivosSinUso } from '@/server/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async (req, { params }: { params: { id: string } }) => {
  requireAuth(req);

  const registro = await prisma.photoRecord.findUnique({
    where: { id: params.id },
    include: CON_FOTOS,
  });
  if (!registro) throw HttpError.notFound('Registro no encontrado');

  return registro;
});

export const PUT = route(async (req, { params }: { params: { id: string } }) => {
  requireAuth(req);
  const datos = await body(req, registroSchema);

  const existente = await prisma.photoRecord.findUnique({
    where: { id: params.id },
    select: { id: true, patientId: true, updatedAt: true, photos: { select: { id: true, url: true } } },
  });
  if (!existente) throw HttpError.notFound('Registro no encontrado');
  comprobarVersion(datos.version, existente.updatedAt);
  comprobarMismoPaciente(datos.patientId, existente.patientId);
  comprobarFilasPropias(
    existente.photos.map((foto) => foto.id),
    datos.fotos.map((foto) => foto.id),
  );

  /**
   * Las fotos se cotejan POR ID, no se borran todas para volver a crearlas.
   *
   * Borrar y recrear cambiaría el id de cada foto en cada guardado, y con él
   * cualquier referencia que apunte a ella. Además dejaría huérfanos los
   * archivos del bucket sin que nadie lleve la cuenta.
   */
  const llegan = new Set(datos.fotos.map((foto) => foto.id).filter(Boolean));
  const aBorrar = existente.photos.filter((foto) => !llegan.has(foto.id)).map((foto) => foto.id);

  await prisma.$transaction(async (tx) => {
    const { count } = await tx.photoRecord.updateMany({
      where: { id: existente.id, updatedAt: existente.updatedAt },
      data: {
        /* El paciente no cambia al editar: las fotos de uno no pasan a otro. */
        serviceId: datos.serviceId || null,
        title: datos.title,
        notes: datos.notes || null,
        consentSigned: datos.consentSigned,
        updatedAt: new Date(),
      },
    });
    versionTomada(count);
    if (aBorrar.length > 0) await tx.photoRecordItem.deleteMany({ where: { id: { in: aBorrar } } });
    for (const [indice, foto] of datos.fotos.entries()) {
      const comun = {
        url: foto.url,
        type: foto.type,
        angle: foto.angle,
        caption: foto.caption || null,
        ...(foto.takenAt ? { takenAt: new Date(foto.takenAt) } : {}),
        sortOrder: foto.sortOrder || indice,
      };
      if (foto.id) await tx.photoRecordItem.update({ where: { id: foto.id }, data: comun });
      else await tx.photoRecordItem.create({ data: { ...comun, recordId: existente.id } });
    }
  }, { timeout: 20_000, maxWait: 10_000 });

  await borrarArchivosSinUso(existente.photos.filter((f) => aBorrar.includes(f.id)).map((f) => f.url));

  return prisma.photoRecord.findUnique({ where: { id: existente.id }, include: CON_FOTOS });
});

export const DELETE = route(async (req, { params }: { params: { id: string } }) => {
  // Borrar material clínico no es cosa de cualquiera con sesión.
  requireRole(req, Role.ADMIN);

  // Las fotos caen con el registro por la cascada declarada en el esquema.
  const fotos = await prisma.photoRecordItem.findMany({ where: { recordId: params.id }, select: { url: true } });
  await prisma.photoRecord.delete({ where: { id: params.id } });
  await borrarArchivosSinUso(fotos.map((f) => f.url));

  return { ok: true };
});
