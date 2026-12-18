import { NextResponse } from 'next/server';
import { PaymentMethod, Role } from '@prisma/client';
import { z } from 'zod';
import { env } from '@/server/config/env';
import * as caja from '@/server/modules/caja/caja.service';
import { HttpError } from '@/server/lib/httpError';
import { parseZonedDateTime } from '@/server/lib/datetime';
import { body, query, requireAuth, requireRole, route } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Pagos de una factura.
 *
 * La fecha llega partida en `fecha` + `hora`, en hora de la clínica, y no como
 * un instante ya resuelto: si la armara el navegador usaría SU zona, y un pago
 * anotado desde un equipo mal configurado caería en el cierre del día
 * equivocado. Aquí manda la zona del centro.
 */
const firmaSchema = z
  .string()
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, 'La firma debe ser una imagen PNG')
  .max(600_000, 'La firma es demasiado pesada')
  .optional()
  .nullable();

const pagoSchema = z.object({
  amount: z.coerce.number().int().positive('El pago tiene que ser mayor que cero'),
  method: z.nativeEnum(PaymentMethod).default(PaymentMethod.EFECTIVO),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Elige la fecha del pago'),
  hora: z.string().regex(/^\d{2}:\d{2}$/).default('12:00'),
  reference: z.string().trim().max(80).optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),

  /**
   * Las firmas del cobro, en data URL.
   *
   * Se exige que sean exactamente un PNG en base64, igual que la firma de la
   * factura. No es paranoia de más: este valor termina en el `src` de una
   * etiqueta `<img>`, y aceptar cualquier cadena dejaría meter ahí un
   * `data:text/html` con script dentro. El tope de tamaño evita además que
   * alguien guarde la foto original del celular dentro de cada abono.
   */
  patientSignature: firmaSchema,
  receivedSignature: firmaSchema,
  receivedBy: z.string().trim().max(120).optional().nullable(),
});

export const POST = route(async (req, { params }: { params: { id: string } }) => {
  const sesion = requireAuth(req);
  const datos = await body(req, pagoSchema);

  let paidAt: Date;
  try {
    paidAt = parseZonedDateTime(datos.fecha, datos.hora, env.CLINIC_TIMEZONE);
  } catch {
    throw HttpError.badRequest('La fecha del pago no es válida');
  }

  const pago = await caja.registrarPago(
    params.id,
    {
      amount: datos.amount,
      method: datos.method,
      paidAt,
      reference: datos.reference,
      notes: datos.notes,
      patientSignature: datos.patientSignature,
      receivedSignature: datos.receivedSignature,
      receivedBy: datos.receivedBy,
    },
    sesion.sub,
  );

  return NextResponse.json(pago, { status: 201 });
});

const borradoSchema = z.object({ pagoId: z.string().min(1) });

/**
 * Quitar un pago mal anotado. Solo el administrador.
 *
 * No se edita el importe: un pago es un hecho. Si se anotó mal, se quita y se
 * vuelve a anotar, y así el histórico dice lo que pasó.
 */
export const DELETE = route(async (req) => {
  requireRole(req, Role.ADMIN);
  return caja.borrarPago(query(req, borradoSchema).pagoId);
});
