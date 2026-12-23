import { NextResponse } from 'next/server';
import { z } from 'zod';
import { body, requireAuth, route } from '@/server/http';
import * as formatos from '@/server/modules/formatos/formatos.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

/** Los formatos de historia clínica del paciente (23/12/2026). */
export const GET = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  await formatos.pacienteDelFormato(params.id);
  return { items: await formatos.listar(params.id) };
});

const nuevo = z.object({ clave: z.string().min(1).max(40), data: z.record(z.unknown()) });

export const POST = route<Ctx>(async (req, { params }) => {
  const sesion = requireAuth(req);
  const { clave, data } = await body(req, nuevo);
  const creado = await formatos.crear(params.id, clave, data, { id: sesion.sub, nombre: sesion.fullName });
  return NextResponse.json(creado, { status: 201 });
});
