import { Role } from '@prisma/client';
import { z } from 'zod';
import { body, requireRole, route } from '@/server/http';
import { cruzarPersonas } from '@/server/modules/formatos/historias-lista.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const persona = z.object({
  clave: z.string().min(1).max(200),
  nombre: z.string().trim().min(3).max(200),
  documento: z.string().max(40),
  celular: z.string().max(40),
});

/** De qué ficha es cada historia del zip. No guarda nada. */
export const POST = route(async (req) => {
  requireRole(req, Role.ADMIN);
  const { personas } = await body(req, z.object({ personas: z.array(persona).min(1).max(500) }));
  return { items: await cruzarPersonas(personas) };
});
