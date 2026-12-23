import { NextResponse } from 'next/server';
import { z } from 'zod';
import { body, requireAuth, route } from '@/server/http';
import * as formatos from '@/server/modules/formatos/formatos.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

/**
 * EL PDF DE UN FORMATO, sobre el documento del doctor (23/12/2026). POST y no
 * GET: los impresos mandan los datos del paciente, y esos no van en la
 * dirección (quedarían en el historial y en los registros).
 */
const pedido = z.object({
  clave: z.string().min(1).max(40),
  id: z.string().optional(),
  data: z.record(z.unknown()).optional(),
});

export const POST = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  const datos = await body(req, pedido);
  const { bytes, nombre } = await formatos.armarPdf(params.id, datos);
  const seguro = nombre.replace(/[^\w .()-]+/g, '').slice(0, 120) || 'formato.pdf';
  return new NextResponse(Buffer.from(bytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${seguro}"; filename*=UTF-8''${encodeURIComponent(nombre)}`,
      'Cache-Control': 'no-store',
    },
  });
});
