import { Role } from '@prisma/client';
import { requireAuth, route } from '@/server/http';
import { lineaDelMedico } from '@/server/modules/whatsapp/lineas';
import { listarMedicos, medicoDelUsuario } from '@/server/modules/medicos/medicos.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Los médicos, para el selector del panel (23/12).
 *
 * `propio` dice si quien pregunta ES uno de ellos: entonces el panel no le
 * pone selector, porque el servidor le va a mostrar siempre lo suyo. Los datos
 * de facturación y el horario completo solo los ve la administración, que es
 * quien los edita.
 */
export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  const [medicos, propioId] = await Promise.all([listarMedicos(), medicoDelUsuario(sesion.sub)]);
  const admin = sesion.role === Role.ADMIN;
  const doctora = await lineaDelMedico(null);
  return {
    propio: medicos.find((m) => m.id === propioId)?.slug ?? null,
    items: medicos.map((m) => ({
      id: m.id,
      slug: m.slug,
      name: m.name,
      label: m.label,
      specialty: m.specialty,
      color: m.color,
      isDefault: m.isDefault,
      /* Si contesta por un WhatsApp suyo (la doctora tiene uno siempre). */
      conWhatsapp: m.isDefault || Boolean(m.whatsappPhoneId),
      ...(admin
        ? {
            horario: m.horario,
            slotStepMin: m.slotStepMin,
            capacity: m.capacity,
            usesGoogleCalendar: m.usesGoogleCalendar,
            billingName: m.billingName,
            billingDocument: m.billingDocument,
            billingAddress: m.billingAddress,
            billingPhone: m.billingPhone,
            billingEmail: m.billingEmail,
            invoiceSeries: m.invoiceSeries,
            /* Su línea de WhatsApp (26/12). La doctora siempre tiene una. */
            whatsappPhoneId: m.isDefault ? doctora.phoneId || null : m.whatsappPhoneId,
            whatsappNumber: m.isDefault ? doctora.numero : m.whatsappNumber,
            whatsappNotifyPhone: m.isDefault ? doctora.avisos : m.whatsappNotifyPhone,
          }
        : {}),
    })),
  };
});
