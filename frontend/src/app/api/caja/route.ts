import { z } from 'zod';
import * as caja from '@/server/modules/caja/caja.service';
import { query, requireAuth, route } from '@/server/http';
import { filtroDeMedico, listarMedicos } from '@/server/modules/medicos/medicos.service';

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
  const sesion = requireAuth(req);
  const q = query(req, consultaSchema);
  /* Cada médico tiene su caja (23/12). «Todos» suma las dos y muestra el cierre de cada una. */
  const medicoId = await filtroDeMedico(req, sesion);

  const { desde, hasta } = caja.rangoDelPeriodo(q.fecha, q.periodo);

  const [resumen, pagos, cierre, cierres] = await Promise.all([
    caja.resumenCaja(desde, hasta, medicoId),
    caja.listarPagos(desde, hasta, medicoId),
    q.periodo === 'dia' && medicoId ? caja.cierreDelDia(q.fecha, medicoId) : Promise.resolve(null),
    q.periodo === 'dia' && !medicoId
      ? listarMedicos().then((medicos) =>
          Promise.all(
            medicos.map(async (m) => ({
              medico: { slug: m.slug, label: m.label, color: m.color },
              cierre: await caja.cierreDelDia(q.fecha, m.id),
            })),
          ),
        )
      : Promise.resolve(null),
  ]);

  return { periodo: q.periodo, fecha: q.fecha, resumen, pagos, cierre, cierres };
});
