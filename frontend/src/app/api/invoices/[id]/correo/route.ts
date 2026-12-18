import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireAuth, route } from '@/server/http';
import { obtener } from '@/server/modules/invoices/invoices.service';
import { pdfDeLaFactura } from '@/server/modules/invoices/pdf';
import { correoConfigurado, enviarCorreo } from '@/server/services/correo';
import { TITULOS, numeroFormateado } from '@/lib/facturacion';
import { correoDeLaFactura } from '@/server/modules/invoices/correoDeLaFactura';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

/**
 * ENVIAR LA FACTURA POR CORREO (5/11). Varios pacientes pidieron que se la
 * compartieran. Sale en PDF (ver `invoices/pdf.ts`) al correo de su ficha o al
 * que se escriba en el momento, que entonces queda guardado en la ficha.
 *
 * Mientras no esté configurado el correo del centro (ver `services/correo.ts`)
 * el GET lo dice y el POST no intenta nada.
 */

const PREFIJO = 'factura:correo:';

interface Envio {
  para: string;
  en: string;
}

async function ultimoEnvio(id: string): Promise<Envio | null> {
  const fila = await prisma.setting.findUnique({ where: { key: `${PREFIJO}${id}` } }).catch(() => null);
  if (!fila) return null;
  try {
    return JSON.parse(fila.value) as Envio;
  } catch {
    return null;
  }
}

export const GET = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  const documento = await obtener(params.id);
  const paciente = documento.patientId
    ? await prisma.patient.findUnique({ where: { id: documento.patientId }, select: { email: true } })
    : null;
  return {
    configurado: correoConfigurado(),
    sugerido: paciente?.email ?? null,
    ultimoEnvio: await ultimoEnvio(params.id),
  };
});

const envioSchema = z.object({
  email: z.string().trim().toLowerCase().email('Ese correo no es válido').max(160),
});

export const POST = route<Ctx>(async (req, { params }) => {
  requireAuth(req);
  const { email } = await body(req, envioSchema);
  const documento = await obtener(params.id);

  if (documento.status === 'ANULADA') {
    throw HttpError.conflict('Es un documento anulado: no se le manda al paciente.');
  }
  if (!correoConfigurado()) {
    throw HttpError.serviceUnavailable(
      'Todavía no está configurado el correo del centro. Cuando se conecte el correo del dominio, este botón ' +
        'enviará la factura en PDF.',
    );
  }

  const numero = numeroFormateado(documento);
  const titulo = TITULOS[documento.type];
  const pdf = await pdfDeLaFactura(documento);
  /* El correo con el logo y la tarjeta del total (18/11, ver `correoDeLaFactura.ts`). */
  const correo = correoDeLaFactura(documento);
  const resultado = await enviarCorreo({
    para: email,
    asunto: correo.asunto,
    texto: correo.texto,
    html: correo.html,
    adjuntos: [{ nombre: `${titulo === 'FACTURA' ? 'Factura' : 'Cotizacion'}-${numero}.pdf`, contenido: pdf }],
  });

  if (!resultado.enviado) {
    throw new HttpError(502, `No se envió: ${resultado.motivo}.`, 'correo_no_salio');
  }

  /* El correo que se escribió aquí queda en la ficha (lo dice el diálogo). */
  if (documento.patientId) {
    await prisma.patient
      .updateMany({ where: { id: documento.patientId, OR: [{ email: null }, { NOT: { email } }] }, data: { email } })
      .catch(() => {});
  }
  const envio: Envio = { para: email, en: new Date().toISOString() };
  await prisma.setting
    .upsert({
      where: { key: `${PREFIJO}${params.id}` },
      create: { key: `${PREFIJO}${params.id}`, value: JSON.stringify(envio) },
      update: { value: JSON.stringify(envio) },
    })
    .catch(() => {});
  return envio;
});
