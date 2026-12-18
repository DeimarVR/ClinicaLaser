import { NextResponse } from 'next/server';
import { getPatientProgress } from '@/server/modules/public/tracking.service';
import { route } from '@/server/http';
import { HttpError } from '@/server/lib/httpError';
import { FUNCIONES } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route<{ params: { publicToken: string } }>(async (_req, { params }) => {
  // Con el portal apagado la API tampoco contesta: la página ya daba 404,
  // pero con un token guardado se seguía leyendo la historia por aquí.
  if (!FUNCIONES.seguimientoPaciente) throw HttpError.notFound('No encontrado');
  const progreso = await getPatientProgress(params.publicToken);

  // Sin caché: es información personal de salud. Ni el navegador ni la CDN de
  // Vercel deben guardar una copia de esto.
  return NextResponse.json(progreso, {
    headers: { 'Cache-Control': 'no-store, private' },
  });
});
