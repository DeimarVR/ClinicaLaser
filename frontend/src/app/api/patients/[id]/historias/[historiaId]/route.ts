import { requireAuth, route } from '@/server/http';
import { borrarHistoria } from '@/server/modules/formatos/historias.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string; historiaId: string } };

export const DELETE = route<Ctx>(async (req, { params }) => {
  const sesion = requireAuth(req);
  await borrarHistoria(params.id, params.historiaId, sesion.role);
  return { ok: true };
});
