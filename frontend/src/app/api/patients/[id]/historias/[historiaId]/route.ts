import { z } from 'zod';
import { body, requireAuth, route } from '@/server/http';
import { borrarHistoria, editarHistoria, textoDeHistoria } from '@/server/modules/formatos/historias.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string; historiaId: string } };

/** El texto de un .doc, para verlo en pantalla. */
export const GET = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  return { texto: await textoDeHistoria(params.id, params.historiaId) };
});

const cambio = z.object({
  ruta: z.string().min(1).max(300),
  tamano: z.number().int().nonnegative(),
  /** El archivo que se estaba editando: si ya es otro, alguien guardó antes. */
  sobre: z.string().min(1).max(300),
});

/** Guarda lo que se cambió en pantalla, sin perder lo anterior. */
export const PUT = route<Ctx>(async (req, { params }) => {
  const sesion = requireAuth(req);
  return editarHistoria(params.id, params.historiaId, await body(req, cambio), { nombre: sesion.fullName });
});

export const DELETE = route<Ctx>(async (req, { params }) => {
  const sesion = requireAuth(req);
  await borrarHistoria(params.id, params.historiaId, sesion.role);
  return { ok: true };
});
