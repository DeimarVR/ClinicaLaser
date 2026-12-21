import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { body, requireAuth, requireRole, route } from '@/server/http';
import { refrescarLaPaginaPublica } from '@/server/lib/paginaPublica';
import { aSlug, slugLibre } from '@/server/lib/tratamientos';
import { serviceSchema } from './esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async (req) => {
  requireAuth(req);
  return {
    items: await prisma.service.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { plans: true, appointments: true } } },
    }),
  };
});

export const POST = route(async (req) => {
  requireRole(req, Role.ADMIN);
  const datos = await body(req, serviceSchema);
  const creado = await prisma.service.create({
    data: { ...datos, slug: await slugLibre(aSlug(datos.name)) },
  });
  refrescarLaPaginaPublica();
  return NextResponse.json(creado, { status: 201 });
});
