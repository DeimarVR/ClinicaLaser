import { Role } from '@prisma/client';
import { body, requireAuth, requireRole, route } from '@/server/http';
import {
  actualizar,
  cancelarCitasDeControl,
  eliminar,
  obtener,
  sincronizarProximosControles,
} from '@/server/modules/clinical/clinical.service';
import { fichaSchema } from '../esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Ctx = { params: { id: string } };

export const GET = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  return obtener(params.id);
});

export const PUT = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  const datos = await body(req, fichaSchema);
  const { ficha, cambios } = await actualizar(params.id, datos);
  await cancelarCitasDeControl(cambios.citasDeFilasQuitadas);
  const avisos = await sincronizarProximosControles(ficha.id, cambios.controlesCambiados);
  // Leída otra vez: así el formulario recibe las citas y los ids ya al día.
  return { ...(await obtener(ficha.id)), avisos };
});

/** Borrar historia clínica es definitivo: solo ADMIN. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  requireRole(req, Role.ADMIN);
  await eliminar(params.id);
  return { message: 'Ficha eliminada' };
});
