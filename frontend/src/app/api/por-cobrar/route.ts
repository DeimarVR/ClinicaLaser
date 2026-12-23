import { z } from 'zod';
import * as porCobrar from '@/server/modules/invoices/porCobrar.service';
import { query, requireAuth, route } from '@/server/http';
import { filtroDeMedico } from '@/server/modules/medicos/medicos.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const consultaSchema = z.object({
  q: z.string().trim().min(1).optional(),
});

/**
 * Quién debe plata. Lo ve cualquiera que entre al panel: cobrar es el trabajo
 * de recepción, no una decisión de administración.
 */
export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  const medicoId = await filtroDeMedico(req, sesion);
  return porCobrar.clientesQueDeben({ ...query(req, consultaSchema), medicoId });
});
