import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { z } from 'zod';
import * as caja from '@/server/modules/caja/caja.service';
import { body, query, requireAuth, requireRole, route } from '@/server/http';
import { filtroDeMedico } from '@/server/modules/medicos/medicos.service';
import { HttpError } from '@/server/lib/httpError';

/** Para cerrar o reabrir hay que decir de qué médico es la caja: «todos» no tiene caja propia. */
async function medicoDeLaCaja(req: Parameters<typeof requireAuth>[0], sesion: ReturnType<typeof requireAuth>): Promise<string> {
  const medicoId = await filtroDeMedico(req, sesion);
  if (!medicoId) throw HttpError.badRequest('Elige arriba el médico de la caja (Doctora o Doctor): cada uno cierra la suya.');
  return medicoId;
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Histórico de cierres, el más reciente primero. */
const listaSchema = z.object({
  take: z.coerce.number().int().min(1).max(120).default(30),
});

export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  const medicoId = await filtroDeMedico(req, sesion);
  return { items: await caja.listarCierres(query(req, listaSchema).take, medicoId) };
});

const cierreSchema = z.object({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato de fecha esperado: AAAA-MM-DD'),
  /**
   * Lo contado en el cajón. Puede ser cero —un día sin efectivo es un dato
   * válido— pero no puede faltar: el cierre sin conteo no cuadra nada.
   */
  countedCash: z.coerce.number().int().min(0),
  notes: z.string().trim().max(600).optional().nullable(),
});

export const POST = route(async (req) => {
  const sesion = requireAuth(req);
  const medicoId = await medicoDeLaCaja(req, sesion);
  const datos = await body(req, cierreSchema);

  const cierre = await caja.cerrarDia(
    datos.fecha,
    datos.countedCash,
    datos.notes ?? null,
    sesion.sub,
    medicoId,
  );

  return NextResponse.json(cierre, { status: 201 });
});

const reaperturaSchema = z.object({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato de fecha esperado: AAAA-MM-DD'),
});

/**
 * Reabrir un día. Solo el administrador.
 *
 * Cerrar con un dato mal metido pasa, y dejar el error grabado no ayuda a
 * nadie. Pero tampoco puede ser algo que cualquiera deshaga sin dejar rastro:
 * al volver a cerrar queda registrado quién lo hizo y a qué hora.
 */
export const DELETE = route(async (req) => {
  const sesion = requireRole(req, Role.ADMIN);
  const medicoId = await medicoDeLaCaja(req, sesion);
  return caja.reabrirDia(query(req, reaperturaSchema).fecha, medicoId);
});
