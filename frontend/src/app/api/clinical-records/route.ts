import { NextResponse } from 'next/server';
import { body, query, requireAuth, route } from '@/server/http';
import {
  crear,
  listar,
  obtener,
  sincronizarProximosControles,
} from '@/server/modules/clinical/clinical.service';
import { fichaSchema, listadoSchema } from './esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/* Guardar puede llevar varias citas a la agenda (Google y WhatsApp): más margen que el de serie. */
export const maxDuration = 60;

export const GET = route(async (req) => {
  requireAuth(req);
  const q = query(req, listadoSchema);
  return listar(q);
});

export const POST = route(async (req) => {
  const usuario = requireAuth(req);
  const datos = await body(req, fichaSchema);
  const { ficha, cambios, repetida } = await crear(datos, usuario.sub);

  // La agenda se toca DESPUÉS de guardar: si un horario choca, la ficha ya
  // está a salvo y la persona solo ve un aviso. Si era la misma creación
  // repetida, ya se agendó la primera vez.
  const avisos = repetida ? [] : await sincronizarProximosControles(ficha.id, cambios.controlesCambiados);

  return NextResponse.json({ ...(await obtener(ficha.id)), avisos }, { status: repetida ? 200 : 201 });
});
