import { Role } from '@prisma/client';
import { requireRole, route } from '@/server/http';
import { env } from '@/server/config/env';
import { listarMedicos } from '@/server/modules/medicos/medicos.service';
import { numerosDeLaCuenta } from '@/server/modules/whatsapp/numerosDeMeta';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Los números de la cuenta de WhatsApp, para escoger el de cada médico (26/12). */
export const GET = route(async (req) => {
  requireRole(req, Role.ADMIN);
  const [numeros, medicos] = await Promise.all([numerosDeLaCuenta(), listarMedicos({ incluirInactivos: true })]);
  return {
    items: numeros.map((n) => ({
      ...n,
      /* El principal (el de la doctora) no se le puede dar a otro médico. */
      principal: n.id === env.WHATSAPP_PHONE_NUMBER_ID,
      de: medicos.find((m) => m.whatsappPhoneId === n.id)?.label ?? null,
    })),
  };
});
