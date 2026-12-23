import { z } from 'zod';
import { env } from '@/server/config/env';
import { query, requireAuth, route } from '@/server/http';
import { filtroDeMedico } from '@/server/modules/medicos/medicos.service';
import { toZonedDateKey } from '@/server/lib/datetime';
import { armarExcel, respuestaDeDescarga } from '@/server/modules/invoices/excel';
import { hojaPorCobrar } from '@/server/modules/invoices/exportar.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const consultaSchema = z.object({
  q: z.string().trim().min(1).optional(),
});

/**
 * Descarga en Excel lo que falta por cobrar.
 *
 * Respeta la búsqueda que esté puesta, por lo mismo que la de facturación: el
 * archivo tiene que decir lo mismo que la pantalla desde la que se pidió.
 *
 * Una fila por FACTURA pendiente, no por cliente. Para llamar a alguien hace
 * falta saber cuántas facturas arrastra y de cuándo es cada una; con una sola
 * fila por persona habría que volver al sistema a averiguarlo, que es justo lo
 * que la descarga quiere evitar.
 */
export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  const consulta = { ...query(req, consultaSchema), medicoId: await filtroDeMedico(req, sesion) };

  const hojas = await hojaPorCobrar(consulta);
  const archivo = await armarExcel(hojas);
  const hoy = toZonedDateKey(new Date(), env.CLINIC_TIMEZONE);

  // Sin tildes, por lo mismo que en el de facturación.
  return respuestaDeDescarga(archivo, `Por cobrar ${hoy}.xlsx`);
});
