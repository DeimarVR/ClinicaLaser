import { z } from 'zod';
import { body, requireAuth, route } from '@/server/http';
import * as formatos from '@/server/modules/formatos/formatos.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string; formId: string } };

const cambio = z.object({ data: z.record(z.unknown()) });

/** Corregir un formato (la trimestral se completa mes a mes). */
export const PUT = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  const { data } = await body(req, cambio);
  return formatos.actualizar(params.id, params.formId, data);
});

export const DELETE = route<Ctx>(async (req, { params }) => {
  const sesion = requireAuth(req);
  await formatos.borrar(params.id, params.formId, sesion.role);
  return { ok: true };
});
