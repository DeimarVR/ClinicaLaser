import { conLinea, lineaDelMedico, phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { DocumentStatus, DocumentType } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { body, requireAuth, route } from '@/server/http';
import { buildSaldoPendienteText, sendSaldoPendiente } from '@/server/services/whatsapp';
import { registrarRecordatorio } from '@/server/modules/whatsapp/salidaDelPanel';
import { env } from '@/server/config/env';
import { normalizePhone } from '@/server/lib/phone';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const esquema = z.object({ facturas: z.array(z.string().min(1)).min(1).max(50) });

/**
 * EL RECORDATORIO DE SALDO DESDE EL BOT (23/12). Recepción lo manda a mano,
 * con un botón y una confirmación, desde «Por cobrar»: nada sale solo. El
 * saldo, el nombre y el teléfono los saca el servidor de las facturas, no los
 * manda el navegador, para que nadie pueda escribirle a un número cualquiera
 * con el nombre de la clínica.
 */
export const POST = route(async (req) => {
  requireAuth(req);
  const { facturas: ids } = await body(req, esquema);
  const facturas = await prisma.invoice.findMany({
    where: { id: { in: ids }, type: DocumentType.FACTURA, status: DocumentStatus.EMITIDA, balance: { gt: 0 } },
    select: {
      series: true,
      number: true,
      balance: true,
      clientName: true,
      clientPhone: true,
      patientId: true,
      professionalId: true,
      items: { select: { description: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
    },
    orderBy: { issueDate: 'asc' },
  });
  if (facturas.length === 0) throw HttpError.unprocessable('Esas facturas ya no tienen saldo.');

  const quien = new Set(facturas.map((f) => f.patientId ?? f.clientName.trim().toLowerCase()));
  if (quien.size > 1) throw HttpError.unprocessable('Las facturas son de personas distintas.');

  const telefono = normalizePhone(facturas.find((f) => f.clientPhone)?.clientPhone ?? '');
  if (!telefono) throw HttpError.unprocessable('Esta persona no tiene un celular en sus facturas.');

  const saldo = facturas.reduce((suma, f) => suma + f.balance, 0);
  const numero = (f: (typeof facturas)[number]) => `${f.series}-${String(f.number).padStart(4, '0')}`;
  const concepto =
    facturas.length === 1
      ? `la factura ${numero(facturas[0])}${facturas[0].items[0] ? ` de ${facturas[0].items[0].description.toLowerCase()}` : ''}`
      : `las facturas ${facturas.map(numero).join(', ')}`;
  const datos = { contactName: facturas[0].clientName, contactPhone: telefono, saldo, concepto: concepto.slice(0, 200) };

  /* Por el WhatsApp del médico que facturó (26/12): cada uno cobra lo suyo. */
  const linea = await lineaDelMedico(facturas[0].professionalId);
  const envio = await conLinea(linea, () => sendSaldoPendiente(datos));
  if (!envio.sent) {
    throw HttpError.unprocessable(
      `No salió el mensaje: ${envio.reason ?? 'WhatsApp no respondió'}. Puedes usar «Recordar» para mandarlo desde tu celular.`,
    );
  }
  await registrarRecordatorio({
    telefono,
    toPhoneId: linea.phoneId || phoneIdActual(),
    texto: buildSaldoPendienteText(datos),
    messageId: envio.messageId ?? null,
    citaId: null,
    ahora: new Date(),
    origen: 'saldo-pendiente',
  }).catch(() => {});
  return { ok: true, saldo, telefono };
});
