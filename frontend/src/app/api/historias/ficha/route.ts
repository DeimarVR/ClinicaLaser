import { Role } from '@prisma/client';
import { z } from 'zod';
import { body, requireRole, route } from '@/server/http';
import { fichaParaHistoria } from '@/server/modules/formatos/historias-lista.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const datos = z.object({
  patientId: z.string().max(60).nullish(),
  nombre: z.string().trim().min(3).max(200),
  documento: z.string().max(40),
  celular: z.string().max(40),
  nacimiento: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/),
  avisos: z.array(z.string().max(500)).max(10),
});

/** Crea o completa la ficha donde van las historias de una persona del zip. */
export const POST = route(async (req) => {
  requireRole(req, Role.ADMIN);
  return fichaParaHistoria(await body(req, datos));
});
