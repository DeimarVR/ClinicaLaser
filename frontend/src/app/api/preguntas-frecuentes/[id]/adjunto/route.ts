import { z } from 'zod';
import * as preguntas from '@/server/modules/bot/preguntas.service';
import { body, requireAuth, route } from '@/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * El archivo que el bot manda detrás de una respuesta: el video de cómo llegar,
 * la imagen de los medios de pago. Lo sube el navegador al bucket (carpeta
 * `preguntas`, con `/api/uploads`) y aquí solo se cuelga de la pregunta.
 *
 * Mismo permiso que editar la respuesta: cualquiera con sesión.
 */
const adjuntoSchema = z.object({
  ruta: z.string().trim().min(1).max(300),
  contentType: z.string().trim().min(1).max(100),
  nombre: z.string().trim().min(1).max(120),
});

export const PUT = route(async (req, { params }: { params: { id: string } }) => {
  requireAuth(req);
  const adjunto = await body(req, adjuntoSchema);
  return preguntas.ponerAdjunto(params.id, adjunto);
});

export const DELETE = route(async (req, { params }: { params: { id: string } }) => {
  requireAuth(req);
  return preguntas.ponerAdjunto(params.id, null);
});
