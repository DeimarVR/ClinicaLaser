import { z } from 'zod';
import * as caja from '@/server/modules/caja/caja.service';
import { query, requireAuth, route } from '@/server/http';
import { filtroDeMedico } from '@/server/modules/medicos/medicos.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * ¿Está cerrada la caja de este día?
 *
 * Existe para poder avisar ANTES y no después. El bloqueo de movimientos en un
 * día cerrado vive en el servidor, donde debe estar, pero enterarse al pulsar
 * «Emitir documento» —con la factura entera ya escrita— es una forma pésima de
 * enterarse. Con esto el formulario lo dice desde el principio.
 *
 * Es una consulta aparte y no `/api/caja` a propósito: aquella trae el resumen
 * y todos los pagos del periodo, y aquí solo hace falta un sí o un no.
 */
const consultaSchema = z.object({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato de fecha esperado: AAAA-MM-DD'),
});

export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  const { fecha } = query(req, consultaSchema);
  /* La caja de ese médico (sin médico: la del de por defecto). */
  const medicoId = await filtroDeMedico(req, sesion);

  const cierre = await caja.cierreDelDia(fecha, medicoId);

  return {
    fecha,
    cerrado: Boolean(cierre),
    cerradoPor: cierre?.closedBy?.fullName ?? null,
    cerradoEl: cierre?.closedAt ?? null,
  };
});
