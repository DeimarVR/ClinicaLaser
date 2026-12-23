import { NextResponse } from 'next/server';
import { z } from 'zod';
import * as consentimientos from '@/server/modules/consentimientos/consentimientos.service';
import { body, booleanoDeConsulta, query, requireAuth, route } from '@/server/http';
import { plantillaSchema } from './esquema';
import { filtroDeMedico } from '@/server/modules/medicos/medicos.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const consultaSchema = z.object({
  incluirInactivas: booleanoDeConsulta.optional(),
});

export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  const q = query(req, consultaSchema);
  /* Con el selector del panel en un médico, sus consentimientos (23/12). */
  const medicoId = await filtroDeMedico(req, sesion);
  return { items: await consentimientos.listarPlantillas(q.incluirInactivas ?? false, medicoId) };
});

export const POST = route(async (req) => {
  const sesion = requireAuth(req);
  const datos = await body(req, plantillaSchema);
  /* De quién es: el médico elegido arriba en el panel; con «Todos», de la doctora (23/12). */
  const medicoId = await filtroDeMedico(req, sesion);
  return NextResponse.json(await consentimientos.crearPlantilla(datos, sesion.sub, medicoId), {
    status: 201,
  });
});
