import { z } from 'zod';
import { body, requireAuth, route } from '@/server/http';
import { HttpError } from '@/server/lib/httpError';
import { detalle, diasDe, exigirSoporte, marcar } from '@/server/modules/calidad/calidad.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID = /^[0-9a-f]{16}$/;

const revisionSchema = z.object({
  estado: z.enum(['sin-revisar', 'bien', 'error']),
  nota: z.string().max(500).nullable().optional(),
});

/** Una conversación, con sus alarmas. Solo soporte. */
export const GET = route<{ params: { id: string } }>(async (req, { params }) => {
  const sesion = requireAuth(req);
  await exigirSoporte(sesion.sub);
  if (!ID.test(params.id)) throw HttpError.notFound('No encontrado');
  return detalle(params.id, diasDe(new URL(req.url)));
});

/** Marcarla: está bien, es un error, o volver a «sin revisar». Solo soporte. */
export const PUT = route<{ params: { id: string } }>(async (req, { params }) => {
  const sesion = requireAuth(req);
  await exigirSoporte(sesion.sub);
  if (!ID.test(params.id)) throw HttpError.notFound('No encontrado');
  const datos = await body(req, revisionSchema);
  return marcar(params.id, diasDe(new URL(req.url)), datos.estado, datos.nota ?? null);
});
