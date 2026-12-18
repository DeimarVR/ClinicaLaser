import { z } from 'zod';
import { body, requireAuth, route } from '@/server/http';
import { HttpError } from '@/server/lib/httpError';
import {
  exigirSoporte,
  marcarLaConversacion,
  revisionDeLaConversacion,
} from '@/server/modules/calidad/calidad.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** La clave de la bandeja: un teléfono o un BSUID. Nada de rutas ni espacios. */
const CLAVE = /^[\w.:-]{3,100}$/;

const revisionSchema = z.object({
  estado: z.enum(['sin-revisar', 'bien', 'error']),
  nota: z.string().max(500).nullable().optional(),
});

/**
 * La revisión de una conversación abierta en la bandeja de WhatsApp, con el
 * texto listo para copiar (sin teléfonos ni cédulas). Solo soporte: a los
 * demás, 404.
 */
export const GET = route<{ params: { clave: string } }>(async (req, { params }) => {
  const sesion = requireAuth(req);
  await exigirSoporte(sesion.sub);
  if (!CLAVE.test(params.clave)) throw HttpError.notFound('No encontrado');
  return revisionDeLaConversacion(params.clave);
});

/** Marcarla desde la bandeja: es un error, está bien, o volver a «sin revisar». Solo soporte. */
export const PUT = route<{ params: { clave: string } }>(async (req, { params }) => {
  const sesion = requireAuth(req);
  await exigirSoporte(sesion.sub);
  if (!CLAVE.test(params.clave)) throw HttpError.notFound('No encontrado');
  const datos = await body(req, revisionSchema);
  return marcarLaConversacion(params.clave, datos.estado, datos.nota ?? null);
});
