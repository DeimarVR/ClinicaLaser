import { requireAuth, route } from '@/server/http';
import { diasDe, exigirSoporte, textoDeLosErrores } from '@/server/modules/calidad/calidad.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Los chats marcados como error, en texto y sin datos personales. Solo soporte. */
export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  await exigirSoporte(sesion.sub);
  return textoDeLosErrores(diasDe(new URL(req.url)));
});
