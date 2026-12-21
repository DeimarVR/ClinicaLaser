import { Role } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { body, requireRole, route } from '@/server/http';
import { refrescarLaPaginaPublica } from '@/server/lib/paginaPublica';
import { aSlug, slugLibre } from '@/server/lib/tratamientos';
import { serviceSchema } from '../esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

export const PUT = route<Ctx>(async (req, { params }) => {
  requireRole(req, Role.ADMIN);
  const datos = await body(req, serviceSchema.partial());
  // Si cambia el nombre, la dirección en la web lo sigue.
  const slug = datos.name ? await slugLibre(aSlug(datos.name), params.id) : undefined;
  const actualizado = await prisma.service.update({
    where: { id: params.id },
    data: slug ? { ...datos, slug } : datos,
  });
  refrescarLaPaginaPublica();
  return actualizado;
});

export const DELETE = route<Ctx>(async (req, { params }) => {
  requireRole(req, Role.ADMIN);
  // Se desactiva en lugar de borrar: hay citas y planes que lo referencian.
  await prisma.service.update({ where: { id: params.id }, data: { active: false } });
  refrescarLaPaginaPublica();
  return { message: 'Tratamiento desactivado' };
});
