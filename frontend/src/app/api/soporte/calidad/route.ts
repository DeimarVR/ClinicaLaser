import { requireAuth, route } from '@/server/http';
import { diasDe, exigirSoporte, resumen } from '@/server/modules/calidad/calidad.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Calidad del bot: solo soporte (ver `calidad.service.ts`). A los demás, 404. */
export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  await exigirSoporte(sesion.sub);
  return resumen(diasDe(new URL(req.url)));
});
