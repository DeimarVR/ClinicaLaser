import { Role } from '@prisma/client';
import * as preguntas from '@/server/modules/bot/preguntas.service';
import { body, requireAuth, requireRole, route } from '@/server/http';
import { preguntaSchema } from '../esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const PUT = route(async (req, { params }: { params: { id: string } }) => {
  const sesion = requireAuth(req);
  return preguntas.actualizar(params.id, await body(req, preguntaSchema), sesion.sub);
});

/**
 * Borrar, y solo el administrador.
 *
 * Aquí no hay archivado como en los consentimientos, y es a propósito: el
 * «desactivar» de la propia fila ya hace lo que hacía archivar —el bot deja de
 * usarla y el texto no se pierde— y está a un clic en la lista. Un segundo
 * concepto para lo mismo obligaría a explicar la diferencia entre desactivada y
 * archivada, y no hay ninguna.
 *
 * Así que esto borra de verdad, se pierde el texto, y por eso es de ADMIN. La
 * salida normal de una respuesta que ya no vale es desactivarla.
 */
export const DELETE = route(async (req, { params }: { params: { id: string } }) => {
  requireRole(req, Role.ADMIN);
  return preguntas.eliminar(params.id);
});
