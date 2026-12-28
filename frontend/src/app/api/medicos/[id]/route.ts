import { Role } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireRole, route } from '@/server/http';
import { exigirQueSeaSuMedico, leerHorario, olvidarMedicos } from '@/server/modules/medicos/medicos.service';
import { normalizePhone } from '@/server/lib/phone';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const horaOpcional = z.string().regex(HORA, 'La hora va como HH:MM').optional();

const diaSchema = z
  .object({
    open: z.string().regex(HORA, 'La hora va como HH:MM'),
    close: z.string().regex(HORA, 'La hora va como HH:MM'),
    breakStart: horaOpcional,
    breakEnd: horaOpcional,
    webUntil: horaOpcional,
  })
  .refine((d) => d.open < d.close, { message: 'La hora de cierre tiene que ser después de la de apertura' })
  .refine((d) => !d.breakStart === !d.breakEnd, { message: 'La pausa necesita inicio y fin' })
  .refine((d) => !d.breakStart || !d.breakEnd || (d.open < d.breakStart && d.breakStart < d.breakEnd && d.breakEnd < d.close), {
    message: 'La pausa tiene que quedar dentro del horario',
  });

const medicoSchema = z.object({
  name: z.string().trim().min(3).max(120).optional(),
  label: z.string().trim().min(2).max(30).optional(),
  specialty: z.string().trim().min(2).max(60).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'El color va como #RRGGBB').optional(),
  /** Por día de la semana, 0 (domingo) a 6 (sábado). Un día que no está, no se atiende. */
  horario: z.record(z.string().regex(/^[0-6]$/), diaSchema).nullable().optional(),
  slotStepMin: z.coerce.number().int().min(5).max(240).optional(),
  capacity: z.coerce.number().int().min(1).max(20).optional(),
  billingName: z.string().trim().max(160).nullable().optional(),
  billingDocument: z.string().trim().max(40).nullable().optional(),
  billingAddress: z.string().trim().max(200).nullable().optional(),
  billingPhone: z.string().trim().max(40).nullable().optional(),
  billingEmail: z.string().trim().email('Correo inválido').max(120).nullable().optional().or(z.literal('')),
  invoiceSeries: z.string().trim().min(1).max(6).regex(/^[A-Z0-9]+$/, 'La serie va en mayúsculas y números').optional(),
  /** Su WhatsApp personal, a donde el bot le pasa las dudas médicas de su línea (26/12). */
  whatsappNotifyPhone: z.string().trim().max(30).nullable().optional(),
});

/**
 * Los datos de un médico: nombre, color, horario y facturación. Solo la
 * administración. La serie de facturas se puede cambiar, pero solo mientras el
 * médico no haya facturado nada: cambiarla después partiría su numeración en
 * dos series que nadie sabría conciliar.
 */
export const PUT = route<Ctx>(async (req, { params }) => {
  await exigirQueSeaSuMedico(requireRole(req, Role.ADMIN), params.id);
  const datos = await body(req, medicoSchema);
  const existente = await prisma.professional.findUnique({ where: { id: params.id } });
  if (!existente) throw HttpError.notFound('Ese médico no existe');

  if (datos.invoiceSeries && datos.invoiceSeries !== existente.invoiceSeries) {
    const facturas = await prisma.invoice.count({ where: { professionalId: existente.id } });
    if (facturas > 0) {
      throw HttpError.unprocessable('Ese médico ya tiene facturas: su serie no se puede cambiar.');
    }
  }

  const { horario, billingEmail, whatsappNotifyPhone, ...resto } = datos;
  let personal: string | null | undefined = undefined;
  if (whatsappNotifyPhone !== undefined) {
    if (!whatsappNotifyPhone) personal = null;
    else {
      try {
        personal = normalizePhone(whatsappNotifyPhone);
      } catch {
        throw HttpError.badRequest('Ese WhatsApp personal no parece un celular.');
      }
    }
  }
  const actualizado = await prisma.professional.update({
    where: { id: params.id },
    data: {
      ...resto,
      ...(billingEmail !== undefined ? { billingEmail: billingEmail || null } : {}),
      ...(personal !== undefined ? { whatsappNotifyPhone: personal } : {}),
      ...(horario !== undefined ? { hours: horario === null ? undefined : (leerHorario(horario) as object) } : {}),
    },
  });
  olvidarMedicos();
  return actualizado;
});
