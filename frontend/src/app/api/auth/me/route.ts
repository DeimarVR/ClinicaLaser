import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireAuth, route, signToken } from '@/server/http';
import { firmaSchema } from '@/app/api/usuarios/esquema';
import { esDeSoporte } from '@/server/modules/calidad/calidad.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async (req) => {
  const sesion = requireAuth(req);

  const user = await prisma.user.findUnique({
    where: { id: sesion.sub },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      active: true,
      lastLoginAt: true,
      signature: true,
      professional: { select: { name: true, specialty: true } },
    },
  });
  if (!user) throw HttpError.unauthorized('El usuario ya no existe');

  const { active, ...suyo } = user;
  /*
   * El permiso viaja dentro del token, así que quien ya estaba adentro cuando se
   * lo cambiaron seguía con el anterior hasta volver a entrar (28/12: «Tu rol no
   * tiene permiso» con el permiso ya puesto). Si cambió, va un token al día.
   */
  const token =
    active && user.role !== sesion.role
      ? signToken({ sub: user.id, email: user.email, role: user.role, fullName: user.fullName })
      : undefined;

  return { user: { ...suyo, soporte: esDeSoporte(user.email) }, ...(token ? { token } : {}) };
});

/**
 * Lo que cada quien puede cambiar de su propia cuenta: su nombre y su firma.
 *
 * El correo y el ROL no están aquí a propósito. El correo es con lo que se
 * entra, y el rol es el permiso: si alguien pudiera cambiarse el suyo, los
 * candados de `requireRole` no valdrían nada. Eso lo toca un administrador
 * desde la base, que es donde debe doler cambiarlo.
 *
 * La firma se valida como PNG y con tope de tamaño, igual que las de los
 * documentos: este valor termina en el `src` de una etiqueta `img`, y aceptar
 * cualquier cadena dejaría meter ahí un `data:text/html` con script dentro.
 */
const perfilSchema = z
  .object({
    fullName: z.string().trim().min(3, 'El nombre debe tener al menos 3 caracteres').max(120),
    signature: firmaSchema,
  })
  .partial();

export const PUT = route(async (req) => {
  const sesion = requireAuth(req);
  const datos = await body(req, perfilSchema);

  // Solo se escriben las claves que llegaron: mandar únicamente el nombre no
  // puede borrar la firma, ni al revés.
  const user = await prisma.user.update({
    where: { id: sesion.sub },
    data: {
      ...(datos.fullName !== undefined ? { fullName: datos.fullName } : {}),
      ...(datos.signature !== undefined ? { signature: datos.signature } : {}),
    },
    select: { id: true, email: true, fullName: true, role: true, signature: true },
  });

  return { user };
});
