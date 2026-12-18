import { z } from 'zod';
import { body, requireAuth, route } from '@/server/http';
import { posiblesDuplicados, unirFichas } from '@/server/modules/patients/unir.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

/** Las otras fichas que parecen de la misma persona (ver `unir.service.ts`). */
export const GET = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  return { duplicados: await posiblesDuplicados(params.id) };
});

const esquema = z.object({ sobra: z.string().trim().min(1) });

/** Pasa todo de la ficha `sobra` a esta y borra `sobra`. */
export const POST = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  const { sobra } = await body(req, esquema);
  return unirFichas(params.id, sobra);
});
