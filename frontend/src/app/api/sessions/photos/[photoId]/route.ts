import { prisma } from '@/server/lib/prisma';
import { Role } from '@prisma/client';
import { requireRole, route } from '@/server/http';
import { borrarArchivosSinUso } from '@/server/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const DELETE = route<{ params: { photoId: string } }>(async (req, { params }) => {
  // Material clínico: solo ADMIN, igual que los registros de fotos.
  requireRole(req, Role.ADMIN);
  const foto = await prisma.sessionPhoto.delete({ where: { id: params.photoId } });
  await borrarArchivosSinUso([foto.url]);
  return { message: 'Foto eliminada' };
});
