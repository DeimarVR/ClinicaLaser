import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, route } from '@/server/http';
import { olvidarUsuarioMedico } from '@/server/modules/medicos/medicos.service';
import { CAMPOS, exigirAdministracion, exigirQueExistaElMedico, usuarioCambioSchema } from '../esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

/** Cambiar qué ve un usuario, o su permiso. A uno mismo no: se quedaría sin quien lo arregle. */
export const PUT = route<Ctx>(async (req, { params }) => {
  const sesion = await exigirAdministracion(req);
  if (sesion.sub === params.id) throw HttpError.unprocessable('No puedes cambiar tu propio acceso.');
  const datos = await body(req, usuarioCambioSchema);
  await exigirQueExistaElMedico(datos.professionalId);
  if (!(await prisma.user.findUnique({ where: { id: params.id }, select: { id: true } }))) {
    throw HttpError.notFound('Ese usuario no existe');
  }
  const actualizado = await prisma.user.update({ where: { id: params.id }, data: datos, select: CAMPOS });
  olvidarUsuarioMedico(params.id);
  return actualizado;
});
