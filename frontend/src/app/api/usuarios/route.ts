import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, route } from '@/server/http';
import { CAMPOS, exigirAdministracion, exigirQueExistaElMedico, usuarioNuevoSchema } from './esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Quién entra al panel y qué ve (26/12). */
export const GET = route(async (req) => {
  const sesion = await exigirAdministracion(req);
  const items = await prisma.user.findMany({ where: { active: true }, select: CAMPOS, orderBy: { fullName: 'asc' } });
  return { yo: sesion.sub, items };
});

export const POST = route(async (req) => {
  await exigirAdministracion(req);
  const { password, ...datos } = await body(req, usuarioNuevoSchema);
  await exigirQueExistaElMedico(datos.professionalId);
  if (await prisma.user.findUnique({ where: { email: datos.email }, select: { id: true } })) {
    throw HttpError.conflict('Ya hay un usuario con ese correo.');
  }
  const creado = await prisma.user.create({
    data: { ...datos, passwordHash: await bcrypt.hash(password, 10) },
    select: CAMPOS,
  });
  return NextResponse.json(creado, { status: 201 });
});
