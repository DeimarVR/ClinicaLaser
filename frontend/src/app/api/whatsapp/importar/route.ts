import { createHash } from 'node:crypto';
import { Prisma, Role } from '@prisma/client';
import { z } from 'zod';
import { CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA } from '@/lib/conversacionWhatsapp';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { normalizePhone } from '@/server/lib/phone';
import { body, requireRole, route } from '@/server/http';
import { esClaveValida, rutaPublica, tipoAdmitido } from '@/server/storage';
import { claveConLinea, lineaDelMedico, phoneIdsDeOtrosMedicos } from '@/server/modules/whatsapp/lineas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * IMPORTAR UN CHAT DEL CELULAR (26/12).
 *
 * Antes de pasar un número al sistema hay que borrar la cuenta de WhatsApp del
 * celular, y con ella se van los chats. WhatsApp deja exportar cada uno; el
 * navegador lo lee (`lib/chatExportado.ts`), sube las fotos y audios al bucket
 * y manda aquí los mensajes por tandas. Quedan en la conversación del paciente
 * como «historial anterior»: se leen en el panel, el bot los tiene en cuenta si
 * son recientes, y nada más —no se le reenvían al paciente, no piden a nadie y
 * no abren la ventana de 24 horas de Meta—.
 *
 * Importar dos veces el mismo chat no duplica nada: cada mensaje lleva un
 * identificador sacado de su contenido.
 */

const ARCHIVO = 'wa:archivo:';

const mensajeSchema = z.object({
  /** El identificador de WhatsApp, si se conoce (los chats sacados de WhatsApp Web lo traen). */
  id: z.string().trim().min(1).max(120).optional(),
  de: z.enum(['paciente', 'centro']),
  en: z.coerce.date(),
  texto: z.string().max(8000).default(''),
  omitido: z.boolean().optional(),
  archivo: z
    .object({
      clave: z.string().max(200),
      contentType: z.string().max(80),
      nombre: z.string().max(160),
    })
    .nullable()
    .optional(),
});

const importarSchema = z.object({
  telefono: z.string().trim().min(7).max(30).optional(),
  /** Quien usa nombre de usuario y no muestra su número: su chat queda sin teléfono. */
  usuario: z.string().trim().min(1).max(120).optional(),
  /** De qué médico era el chat (su línea). Nulo = la doctora. */
  medicoId: z.string().trim().max(60).nullable().optional(),
  nombre: z.string().trim().max(120).nullable().optional(),
  mensajes: z.array(mensajeSchema).min(1).max(400),
});

function tipoDelArchivo(contentType: string): 'image' | 'video' | 'audio' | 'document' | 'sticker' {
  if (contentType === 'image/webp') return 'sticker';
  if (contentType.startsWith('image/')) return 'image';
  if (contentType.startsWith('video/')) return 'video';
  if (contentType.startsWith('audio/')) return 'audio';
  return 'document';
}

export const POST = route(async (req) => {
  const sesion = requireRole(req, Role.ADMIN, Role.RECEPCION);
  const datos = await body(req, importarSchema);

  let telefono: string;
  /** Igual que con el BSUID de Meta: si la clave es esta misma, la conversación no tiene teléfono. */
  let sinTelefono: string | null = null;
  if (!datos.telefono && datos.usuario) {
    const huella = createHash('sha256').update(datos.usuario.toLowerCase()).digest('hex').slice(0, 20);
    telefono = sinTelefono = `usuario.${huella}`;
  } else {
    try {
      telefono = normalizePhone(datos.telefono ?? '');
    } catch {
      throw HttpError.badRequest('Ese número no parece un celular. Escríbelo con sus 10 dígitos.');
    }
  }
  const nombre = datos.nombre || (sinTelefono ? datos.usuario : null) || null;

  const linea = await lineaDelMedico(datos.medicoId ?? null);
  /*
   * El chat de un médico que todavía no tiene su número conectado quedaría en el
   * de la doctora, y ahí se queda aunque después se conecte el suyo: se pide
   * conectarlo primero.
   */
  if (datos.medicoId && linea.esDeLaDoctora && linea.medicoId !== datos.medicoId) {
    throw HttpError.unprocessable(
      'Ese médico todavía no tiene su WhatsApp conectado. Conéctalo primero en Configuración › Médicos y su WhatsApp.',
    );
  }
  const otras = await phoneIdsDeOtrosMedicos();
  const ahora = new Date();
  const ahoraMs = ahora.getTime();

  const filas: Prisma.WhatsappMessageCreateManyInput[] = [];
  const archivos: Array<{ key: string; value: string }> = [];

  for (const m of datos.mensajes) {
    /* Un mensaje con fecha del futuro es un archivo mal leído: no se guarda con esa fecha. */
    const en = m.en.getTime() > ahoraMs + 5 * 60_000 ? ahora : m.en;
    const texto = m.texto.trim().slice(0, 4000);
    const archivo =
      m.archivo && m.archivo.clave.startsWith('historial/') && esClaveValida(m.archivo.clave) && tipoAdmitido('historial', m.archivo.contentType)
        ? m.archivo
        : null;
    const visible = texto || (archivo ? '' : m.omitido ? '(Mandó una foto o un audio que no vino en el chat exportado)' : '');
    if (!visible && !archivo) continue;

    const huella = createHash('sha256')
      .update([linea.phoneId, telefono, en.toISOString(), m.de, texto, archivo?.nombre ?? ''].join('\u0001'))
      .digest('hex')
      .slice(0, 40);
    /* Con el identificador de WhatsApp no se duplica aunque la doctora cambie de número entre una subida y otra. */
    const wamid = m.id ? `importado.wa.${m.id}` : `importado.${huella}`;
    const delPaciente = m.de === 'paciente';

    filas.push({
      wamid,
      fromPhone: telefono,
      fromUserId: sinTelefono,
      toPhoneId: linea.phoneId,
      kind: delPaciente ? CLASE_IMPORTADA : CLASE_IMPORTADA_NUESTRA,
      body: delPaciente ? visible || null : null,
      replyText: delPaciente ? null : visible || (archivo ? `📎 ${archivo.nombre}` : null),
      profileName: delPaciente || sinTelefono ? nombre : null,
      sentAt: en,
      handledAt: ahora,
      needsHuman: false,
      raw: { origen: 'importado', por: sesion.sub, archivo: archivo?.nombre ?? null },
    });

    if (archivo) {
      archivos.push({
        key: `${ARCHIVO}${wamid}`,
        value: JSON.stringify({
          ruta: rutaPublica(archivo.clave),
          contentType: archivo.contentType,
          tipo: tipoDelArchivo(archivo.contentType),
          nombre: archivo.nombre,
        }),
      });
    }
  }

  const { count } = filas.length
    ? await prisma.whatsappMessage.createMany({ data: filas, skipDuplicates: true })
    : { count: 0 };
  if (archivos.length) await prisma.setting.createMany({ data: archivos, skipDuplicates: true });

  return {
    guardados: count,
    repetidos: filas.length - count,
    /* La conversación donde quedó, para abrirla en el panel. */
    conversacion: claveConLinea(telefono, otras.includes(linea.phoneId) ? linea.phoneId : null),
  };
});
