import { Role } from '@prisma/client';
import { z } from 'zod';
import { body, requireRole, route } from '@/server/http';
import { cambiarConfig, resumen } from '@/server/modules/pacientesAnteriores/campana.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Cómo va el saludo a los pacientes anteriores. Solo administración: son datos de 300 personas. */
export const GET = route(async (req) => {
  requireRole(req, Role.ADMIN);
  return resumen();
});

const cambio = z.object({
  activa: z.boolean().optional(),
  porDia: z.number().int().min(1).max(200).optional(),
  plantilla: z
    .string()
    .trim()
    .max(512)
    .regex(/^[a-z0-9_]*$/, 'El nombre de la plantilla va en minúsculas, sin espacios (como en Meta)')
    .optional(),
  idioma: z.string().trim().min(2).max(10).optional(),
  texto: z.string().trim().max(1024).optional(),
});

export const PUT = route(async (req) => {
  requireRole(req, Role.ADMIN);
  return { config: await cambiarConfig(await body(req, cambio)) };
});
