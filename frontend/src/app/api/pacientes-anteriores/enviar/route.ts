import { Role } from '@prisma/client';
import { z } from 'zod';
import { body, requireRole, route } from '@/server/http';
import { normalizePhone } from '@/server/lib/phone';
import { enviarTanda, probar, volverAEncolar } from '@/server/modules/pacientesAnteriores/campana.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Lo que se hace a mano desde el panel:
 *  · `tanda`: manda ya la de hoy (respeta el cupo del día; cuenta para la de la mañana).
 *  · `probar`: manda la plantilla a un número cualquiera, sin tocar la cola.
 *  · `encolar`: devuelve a la cola a alguien omitido o fallido.
 */
const accion = z.discriminatedUnion('accion', [
  z.object({ accion: z.literal('tanda') }),
  z.object({ accion: z.literal('probar'), telefono: z.string().trim().min(7).max(20), nombre: z.string().trim().max(80).optional() }),
  z.object({ accion: z.literal('encolar'), telefono: z.string().trim().min(7).max(20) }),
]);

export const POST = route(async (req) => {
  requireRole(req, Role.ADMIN);
  const datos = await body(req, accion);
  if (datos.accion === 'tanda') return enviarTanda('panel');
  if (datos.accion === 'probar') return probar(normalizePhone(datos.telefono), datos.nombre || 'Prueba');
  return { encolado: await volverAEncolar(normalizePhone(datos.telefono)) };
});
