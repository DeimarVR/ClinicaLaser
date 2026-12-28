import { Role } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireRole, route } from '@/server/http';
import { env } from '@/server/config/env';
import { lineaDelMedico } from '@/server/modules/whatsapp/lineas';
import { exigirQueSeaSuMedico, olvidarMedicos } from '@/server/modules/medicos/medicos.service';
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
 * Vale igual para la doctora y para el doctor: cada uno tiene su número. El que
 * la doctora deja (el de `WHATSAPP_PHONE_NUMBER_ID`) no se le puede dar a otro:
 * sus chats de antes están guardados con él.
 */
export const POST = route<Ctx>(async (req, { params }) => {
  await exigirQueSeaSuMedico(requireRole(req, Role.ADMIN), params.id);
  const { phoneId, pin } = await body(req, esquema);
  const medico = await prisma.professional.findUnique({ where: { id: params.id } });
  if (!medico) throw HttpError.notFound('Ese médico no existe');
  if (!medico.isDefault && (phoneId === env.WHATSAPP_PHONE_NUMBER_ID || phoneId === (await lineaDelMedico(null)).phoneId)) {
    throw HttpError.conflict('Ese número es de la doctora: sus chats están guardados con él.');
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

/** Quitarle la línea: lo suyo vuelve a contestarse por el número de la doctora; y ella, por el que tenía antes. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  await exigirQueSeaSuMedico(requireRole(req, Role.ADMIN), params.id);
  const medico = await prisma.professional.findUnique({ where: { id: params.id } });
  if (!medico) throw HttpError.notFound('Ese médico no existe');
  /* Si estaba conectado con coexistencia: Meta deja de mandarnos lo del número y su token se borra. */
  await desconectar(medico.whatsappPhoneId);
  await prisma.professional.update({ where: { id: medico.id }, data: { whatsappPhoneId: null, whatsappNumber: null } });
  olvidarMedicos();
  return { ok: true };
});
