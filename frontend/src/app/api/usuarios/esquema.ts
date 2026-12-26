import type { NextRequest } from 'next/server';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { requireRole, type AuthPayload } from '@/server/http';

export const usuarioNuevoSchema = z.object({
  fullName: z.string().trim().min(3, 'Escribe el nombre completo').max(120),
  email: z.string().trim().toLowerCase().email('Ese correo no es válido').max(160),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres').max(100),
  role: z.nativeEnum(Role),
  /** El médico que ES: con él puesto, ve solo lo suyo. Nulo = ve a los dos. */
  professionalId: z.string().min(1).nullable(),
});

export const usuarioCambioSchema = usuarioNuevoSchema.pick({ role: true, professionalId: true }).partial();

export const CAMPOS = {
  id: true,
  email: true,
  fullName: true,
  role: true,
  professionalId: true,
  lastLoginAt: true,
} as const;

/**
 * La administración del CENTRO. Se mira en la base y no en el token: un
 * administrador al que ya se le asignó un médico no puede quitarse el límite.
 */
export async function exigirAdministracion(req: NextRequest): Promise<AuthPayload> {
  const sesion = requireRole(req, Role.ADMIN);
  const yo = await prisma.user.findUnique({
    where: { id: sesion.sub },
    select: { role: true, active: true, professionalId: true },
  });
  if (!yo?.active || yo.role !== Role.ADMIN || yo.professionalId) {
    throw HttpError.forbidden('Los usuarios los maneja la administración del centro');
  }
  return sesion;
}

export async function exigirQueExistaElMedico(id: string | null | undefined): Promise<void> {
  if (!id) return;
  if (!(await prisma.professional.findUnique({ where: { id }, select: { id: true } }))) {
    throw HttpError.badRequest('Ese médico no existe');
  }
}
