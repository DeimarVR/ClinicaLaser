import { z } from 'zod';
import {
  TAMANO_MAXIMO,
  construirClave,
  esCarpetaValida,
  firmarSubida,
  rutaPublica,
  tipoAdmitido,
  type Carpeta,
} from '@/server/storage';
import { HttpError } from '@/server/lib/httpError';
import { body, requireAuth, requireRole, route } from '@/server/http';
import { Role } from '@prisma/client';

export const runtime = 'nodejs';

const TOPE_IMAGEN_WHATSAPP = 5 * 1024 * 1024;
export const dynamic = 'force-dynamic';

const subidaSchema = z.object({
  carpeta: z.string().refine(esCarpetaValida, 'Carpeta no válida'),
  /*
   * Cualquier texto corto: lo que decide si se admite es la CARPETA (abajo,
   * `tipoAdmitido`). Con la lista global no entraban los audios del historial
   * que se importa del celular (26/12), que son de la carpeta `historial`.
   */
  contentType: z.string().trim().min(3).max(80),
  /** Tamaño declarado por el navegador, para rechazar antes de subir. */
  size: z.coerce.number().int().positive(),
});

/**
 * Entrega una URL firmada para subir un archivo directo al bucket.
 *
 * El archivo no pasa por aquí: esta ruta solo autoriza. Así se esquiva el
 * límite de 4,5 MB por petición de las funciones, que una foto de celular
 * supera sin problema.
 *
 * El tamaño que llega es el que declara el navegador y no se puede confiar en
 * él, así que sirve para dar un error claro y temprano, no como candado. El
 * candado de verdad es la política del bucket.
 */
export const POST = route(async (req) => {
  requireAuth(req);
  const datos = await body(req, subidaSchema);

  // `whatsapp` la llena solo el servidor, con lo que llega de Meta.
  if (datos.carpeta === 'whatsapp') {
    throw HttpError.unprocessable('A esa carpeta no se sube desde el panel.');
  }
  // `sitio` es pública y se guarda en caché un año: la toca quien edita el sitio.
  if (datos.carpeta === 'sitio') requireRole(req, Role.ADMIN);

  // El tipo se valida CONTRA LA CARPETA, no contra la lista global: subir un
  // PDF a la galería de fotos rompería la vista previa sin decir por qué.
  if (!tipoAdmitido(datos.carpeta as Carpeta, datos.contentType)) {
    throw HttpError.unprocessable(
      `Esa carpeta no admite archivos de tipo ${datos.contentType}.`,
    );
  }

  if (datos.size > TAMANO_MAXIMO) {
    throw HttpError.unprocessable(
      `El archivo pesa más de ${Math.round(TAMANO_MAXIMO / 1024 / 1024)} MB. Comprímelo antes de subirlo.`,
    );
  }

  // WhatsApp no entrega imágenes de más de 5 MB: la del bot fallaría siempre.
  if (datos.carpeta === 'preguntas' && datos.contentType.startsWith('image/') && datos.size > TOPE_IMAGEN_WHATSAPP) {
    throw HttpError.unprocessable('WhatsApp no envía imágenes de más de 5 MB. Comprímela antes de subirla.');
  }

  const clave = construirClave(datos.carpeta, datos.contentType);

  return {
    urlDeSubida: await firmarSubida(clave, datos.contentType),
    clave,
    /** Lo que hay que guardar en la base. Nunca la URL del bucket. */
    ruta: rutaPublica(clave),
  };
});
