import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireAuth, requireRole, route } from '@/server/http';
import { medicoPorSlug } from '@/server/modules/medicos/medicos.service';
import { CONSENTIMIENTOS_DE_LA_CLINICA } from '@/lib/consentimientosDeLaClinica';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Quita tildes y mayúsculas, para comparar nombres. */
const llano = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * LOS CONSENTIMIENTOS DE LA CLÍNICA, TAL CUAL (23/12). GET dice cuáles ya
 * están agregados; POST agrega uno, a nombre de su médico y ligado a sus
 * tratamientos. No pisa nada: si ya hay uno con ese nombre, no lo duplica.
 */
export const GET = route(async (req) => {
  requireAuth(req);
  const existentes = await prisma.consentTemplate.findMany({ select: { name: true } });
  const nombres = new Set(existentes.map((e) => llano(e.name)));
  return {
    items: CONSENTIMIENTOS_DE_LA_CLINICA.map((c) => ({
      clave: c.clave,
      nombre: c.nombre,
      descripcion: c.descripcion,
      medico: c.medico,
      agregado: nombres.has(llano(c.nombre)),
    })),
  };
});

const pedido = z.object({ clave: z.string().min(1) });

export const POST = route(async (req) => {
  const sesion = requireRole(req, Role.ADMIN);
  const { clave } = await body(req, pedido);
  const doc = CONSENTIMIENTOS_DE_LA_CLINICA.find((c) => c.clave === clave);
  if (!doc) throw HttpError.notFound('Ese consentimiento no existe');

  const ya = await prisma.consentTemplate.findFirst({ where: { name: { equals: doc.nombre, mode: 'insensitive' } } });
  if (ya) throw HttpError.conflict('Ese consentimiento ya está agregado.');

  const medico = await medicoPorSlug(doc.medico);
  const servicios = doc.servicios.length
    ? (
        await prisma.service.findMany({
          where: medico ? { OR: [{ professionalId: medico.id }, ...(medico.isDefault ? [{ professionalId: null }] : [])] } : {},
          select: { id: true, name: true },
        })
      ).filter((s) => doc.servicios.some((trozo) => llano(s.name).includes(trozo)))
    : [];

  const creada = await prisma.consentTemplate.create({
    data: {
      name: doc.nombre,
      description: doc.descripcion,
      body: doc.cuerpo,
      createdById: sesion.sub,
      professionalId: medico?.id ?? null,
      services: { connect: servicios.map((s) => ({ id: s.id })) },
    },
    include: { services: { select: { id: true, name: true } } },
  });
  return NextResponse.json(creada, { status: 201 });
});
