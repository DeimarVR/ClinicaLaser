import { Role } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireRole, route } from '@/server/http';
import { olvidarMedicos } from '@/server/modules/medicos/medicos.service';
import { conectarNumero, numerosDeLaCuenta } from '@/server/modules/whatsapp/numerosDeMeta';
import { desconectar } from '@/server/modules/whatsapp/coexistencia';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

const esquema = z.object({
  /** El «Identificador del número de teléfono» escogido de la lista de la cuenta. */
  phoneId: z.string().trim().regex(/^\d{5,30}$/, 'Ese identificador no es de Meta'),
  /** El PIN de verificación en dos pasos: 6 números. No se guarda. */
  pin: z.string().trim().regex(/^\d{6}$/, 'El PIN son 6 números'),
});

/**
 * CONECTAR EL WHATSAPP DE UN MÉDICO (26/12).
 *
 * Se escoge el número de la lista de la cuenta (así no hay identificadores
 * copiados a mano), se registra en la Cloud API con el PIN y queda puesto como
 * la línea del médico. Desde ese momento, lo que le escriban a ese número lo
 * contesta el bot de ese médico.
 *
 * La doctora no pasa por aquí: su línea es la principal, la de
 * `WHATSAPP_PHONE_NUMBER_ID`.
 */
export const POST = route<Ctx>(async (req, { params }) => {
  requireRole(req, Role.ADMIN);
  const { phoneId, pin } = await body(req, esquema);
  const medico = await prisma.professional.findUnique({ where: { id: params.id } });
  if (!medico) throw HttpError.notFound('Ese médico no existe');
  if (medico.isDefault) {
    throw HttpError.unprocessable('La doctora usa el número principal del centro: ese no se cambia aquí.');
  }
  const otro = await prisma.professional.findFirst({ where: { whatsappPhoneId: phoneId, NOT: { id: medico.id } } });
  if (otro) throw HttpError.conflict(`Ese número ya es la línea de ${otro.label.toLowerCase()}.`);

  const numeros = await numerosDeLaCuenta();
  const elegido = numeros.find((n) => n.id === phoneId);
  if (!elegido) throw HttpError.unprocessable('Ese número no está en la cuenta de WhatsApp del centro.');

  await conectarNumero(phoneId, pin, elegido.cuenta);
  /* Si antes tenía otro número conectado con coexistencia, esa conexión se suelta. */
  if (medico.whatsappPhoneId && medico.whatsappPhoneId !== phoneId) await desconectar(medico.whatsappPhoneId);

  const actualizado = await prisma.professional.update({
    where: { id: medico.id },
    data: {
      whatsappPhoneId: phoneId,
      whatsappNumber: elegido.numero.replace(/\D/g, '') || null,
    },
  });
  olvidarMedicos();
  return { ok: true, numero: elegido.numero, nombre: elegido.nombre, medico: actualizado.label };
});

/** Quitarle la línea: vuelve a contestar todo por el número principal. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  requireRole(req, Role.ADMIN);
  const medico = await prisma.professional.findUnique({ where: { id: params.id } });
  if (!medico) throw HttpError.notFound('Ese médico no existe');
  /* Si estaba conectado con coexistencia: Meta deja de mandarnos lo del número y su token se borra. */
  await desconectar(medico.whatsappPhoneId);
  await prisma.professional.update({ where: { id: medico.id }, data: { whatsappPhoneId: null } });
  olvidarMedicos();
  return { ok: true };
});
