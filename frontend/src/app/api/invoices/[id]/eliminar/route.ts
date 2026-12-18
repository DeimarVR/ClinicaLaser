import { Role } from '@prisma/client';
import { requireAuth, requireRole, route } from '@/server/http';
import { borrarFactura, queTieneLaFactura } from '@/server/modules/invoices/borrado.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

/** Qué pasaría si se borra. Lo pide el diálogo antes de preguntar nada. */
export const GET = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  return queTieneLaFactura(params.id);
});

/**
 * La borra. Solo el administrador.
 *
 * Aquí sí se exige el rol, al revés que con los pacientes. La diferencia es
 * qué protege cada cosa: un paciente duplicado está vacío y no hay nada que
 * perder, mientras que esto toca la numeración de los documentos del centro.
 * Que decida quien responde por ella.
 */
export const DELETE = route<Ctx>(async (req, { params }) => {
  requireRole(req, Role.ADMIN);
  const { numero, numeroReutilizable } = await borrarFactura(params.id);

  return {
    message: numeroReutilizable
      ? `Se borró ${numero}. La próxima factura vuelve a llevar ese número.`
      : `Se borró ${numero}.`,
    numeroReutilizable,
  };
});
