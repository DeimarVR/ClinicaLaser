import { Role } from '@prisma/client';
import { body, requireAuth, requireRole, route } from '@/server/http';
import { anular, marcarPagada, reabrir } from '@/server/modules/invoices/invoices.service';
import { estadoSchema } from '../../esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

export const PATCH = route<Ctx>(async (req, { params }) => {
  const { accion, method } = await body(req, estadoSchema);

  // Anular exige ADMIN; cobrar y corregir un cobro los hace cualquiera del
  // mostrador, que es quien recibe la plata.
  if (accion === 'anular') {
    requireRole(req, Role.ADMIN);
    return anular(params.id);
  }

  const sesion = requireAuth(req);
  return accion === 'pagar'
    ? marcarPagada(params.id, method, sesion.sub)
    : reabrir(params.id);
});
