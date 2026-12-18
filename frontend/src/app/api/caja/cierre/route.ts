import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { z } from 'zod';
import * as caja from '@/server/modules/caja/caja.service';
import { body, query, requireAuth, requireRole, route } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Histórico de cierres, el más reciente primero. */
const listaSchema = z.object({
  take: z.coerce.number().int().min(1).max(120).default(30),
});

export const GET = route(async (req) => {
  requireAuth(req);
  return { items: await caja.listarCierres(query(req, listaSchema).take) };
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
  const datos = await body(req, cierreSchema);

  const cierre = await caja.cerrarDia(
    datos.fecha,
    datos.countedCash,
    datos.notes ?? null,
    sesion.sub,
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
  requireRole(req, Role.ADMIN);
  return caja.reabrirDia(query(req, reaperturaSchema).fecha);
});
