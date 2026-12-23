import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { body, requireAuth, requireRole, route } from '@/server/http';
import { refrescarLaPaginaPublica } from '@/server/lib/paginaPublica';
import { aSlug, slugLibre } from '@/server/lib/tratamientos';
import { serviceSchema } from './esquema';
import { dondeServicioDe, filtroDeMedico, medicoDelUsuario, medicoPorDefecto } from '@/server/modules/medicos/medicos.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  /* El selector del panel (23/12): los de un médico, o los de los dos con su etiqueta. */
  const medicoId = await filtroDeMedico(req, sesion);
  return {
    items: await prisma.service.findMany({
      where: medicoId ? await dondeServicioDe(medicoId) : {},
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        _count: { select: { plans: true, appointments: true } },
        professional: { select: { id: true, slug: true, label: true, color: true } },
      },
    }),
  };
});

export const POST = route(async (req) => {
  const sesion = requireRole(req, Role.ADMIN);
  const datos = await body(req, serviceSchema);
  /* Sin médico dicho: el del usuario, y si no, el de por defecto. Nunca «de nadie». */
  const professionalId =
    datos.professionalId ??
    (await medicoDelUsuario(sesion.sub)) ??
    (await filtroDeMedico(req, sesion)) ??
    (await medicoPorDefecto())?.id ??
    null;
  const creado = await prisma.service.create({
    data: { ...datos, professionalId, slug: await slugLibre(aSlug(datos.name)) },
  });
  refrescarLaPaginaPublica();
  return NextResponse.json(creado, { status: 201 });
});
