import { requireAuth, route } from '@/server/http';
import { todasLasPromociones } from '@/server/modules/promociones/promociones.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Las promociones, para el formulario de la factura: propone el descuento solo
 * cuando un concepto está en promoción el día de la factura. Se mandan TODAS
 * (son pocas) y el formulario elige por la fecha, porque una factura se puede
 * emitir con fecha de ayer.
 *
 * Solo lectura: se crean y se terminan desde el asistente del panel.
 */
export const GET = route(async (req) => {
  requireAuth(req);
  return { items: await todasLasPromociones() };
});
