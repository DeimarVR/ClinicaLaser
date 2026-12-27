import { NextResponse } from 'next/server';
import { z } from 'zod';
import { body, requireAuth, route } from '@/server/http';
import { guardarHistoria, listarHistorias } from '@/server/modules/formatos/historias.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

/** La historia clínica en Word del paciente (26/12). */
export const GET = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  return { items: await listarHistorias(params.id) };
});

const nueva = z.object({
  nombre: z.string().trim().min(1).max(200),
  ruta: z.string().min(1).max(300),
  tamano: z.number().int().nonnegative(),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const POST = route<Ctx>(async (req, { params }) => {
  const sesion = requireAuth(req);
  const datos = await body(req, nueva);
  const creada = await guardarHistoria(params.id, datos, { id: sesion.sub, nombre: sesion.fullName });
  return NextResponse.json(creada, { status: 201 });
});
