import { z } from 'zod';
import { query, requireAuth, route } from '@/server/http';
import { pacientesConHistoria } from '@/server/modules/formatos/historias-lista.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Los pacientes, primero los que tienen historia clínica (26/12). */
export const GET = route(async (req) => {
  requireAuth(req);
  const { q } = query(req, z.object({ q: z.string().trim().max(100).default('') }));
  return pacientesConHistoria(q);
});
