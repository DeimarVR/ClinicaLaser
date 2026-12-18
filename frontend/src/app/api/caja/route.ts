import { z } from 'zod';
import * as caja from '@/server/modules/caja/caja.service';
import { query, requireAuth, route } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Estado de la caja para un periodo.
 *
 * Devuelve el resumen, los pagos uno por uno y —si el periodo es un día— el
 * cierre de ese día cuando ya existe. Todo junto en una llamada: el panel
 * necesita las tres cosas a la vez y pedirlas por separado solo añade parpadeo.
 */
const consultaSchema = z.object({
  /** Día de referencia, «AAAA-MM-DD». De él se deduce la semana o el mes. */
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato de fecha esperado: AAAA-MM-DD'),
  periodo: z.enum(['dia', 'semana', 'mes']).default('dia'),
});

export const GET = route(async (req) => {
  requireAuth(req);
  const q = query(req, consultaSchema);

  const { desde, hasta } = caja.rangoDelPeriodo(q.fecha, q.periodo);

  const [resumen, pagos, cierre] = await Promise.all([
    caja.resumenCaja(desde, hasta),
    caja.listarPagos(desde, hasta),
    q.periodo === 'dia' ? caja.cierreDelDia(q.fecha) : Promise.resolve(null),
  ]);

  return { periodo: q.periodo, fecha: q.fecha, resumen, pagos, cierre };
});
