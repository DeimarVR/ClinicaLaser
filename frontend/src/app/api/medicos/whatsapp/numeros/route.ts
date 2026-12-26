import { Role } from '@prisma/client';
import { requireRole, route } from '@/server/http';
import { env } from '@/server/config/env';
import { listarMedicos } from '@/server/modules/medicos/medicos.service';
import { lineaDelMedico } from '@/server/modules/whatsapp/lineas';
import { numerosDeLaCuenta } from '@/server/modules/whatsapp/numerosDeMeta';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Los números de la cuenta de WhatsApp, para escoger el de cada médico (26/12). */
export const GET = route(async (req) => {
  requireRole(req, Role.ADMIN);
  const [numeros, medicos] = await Promise.all([numerosDeLaCuenta(), listarMedicos({ incluirInactivos: true })]);
  const doctora = await lineaDelMedico(null);
  return {
    items: numeros.map((n) => ({
      ...n,
      de: n.id === doctora.phoneId ? doctora.etiqueta : (medicos.find((m) => m.whatsappPhoneId === n.id)?.label ?? null),
      /* El que la doctora dejó: solo ella puede volver a usarlo (sus chats de antes son de ese número). */
      eraDe: n.id === env.WHATSAPP_PHONE_NUMBER_ID && n.id !== doctora.phoneId ? doctora.etiqueta : null,
    })),
  };
});
