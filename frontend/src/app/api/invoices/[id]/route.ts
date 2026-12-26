import { Role } from '@prisma/client';
import { body, requireAuth, requireRole, route } from '@/server/http';
import { actualizar, anular, obtener } from '@/server/modules/invoices/invoices.service';
import { exigirQueSeaSuyo } from '@/server/modules/medicos/medicos.service';
import { documentoSchema, fechaDesdeClave } from '../esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

export const GET = route<Ctx>(async (req, { params }) => {
  const sesion = requireAuth(req);
  const documento = await obtener(params.id);
  await exigirQueSeaSuyo(sesion, documento.professionalId);
  return documento;
});

export const PUT = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  // El médico no cambia al editar: la factura ya tiene su número en la numeración de él.
  const { medico: _medico, ...datos } = await body(req, documentoSchema);

  return actualizar(params.id, { ...datos, issueDate: fechaDesdeClave(datos.issueDate) });
});

/**
 * Anular. No borra: el consecutivo tiene que seguir siendo continuo.
 *
 * Se exige rol ADMIN porque anular es la única acción de este módulo que
 * cierra un documento de forma definitiva.
 */
export const DELETE = route<Ctx>(async (req, { params }) => {
  requireRole(req, Role.ADMIN);
  await anular(params.id);
  return { message: 'Documento anulado' };
});
