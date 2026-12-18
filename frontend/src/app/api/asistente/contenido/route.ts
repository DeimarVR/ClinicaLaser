import { z } from 'zod';
import { Role } from '@prisma/client';
import { body, LIMITES, limitar, requireRole, route } from '@/server/http';
import {
  comoSeLoDigo,
  generarIdeas,
  generarTexto,
  ideasSchema,
  textoSchema,
} from '@/server/modules/asistente/contenido.service';
import { devolver, reservar } from '@/server/modules/asistente/gasto';
import { ErrorDeIA } from '@/server/modules/asistente/groq';
import { HttpError } from '@/server/lib/httpError';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const peticionSchema = z.discriminatedUnion('que', [
  z.object({ que: z.literal('texto') }).merge(textoSchema),
  z.object({ que: z.literal('ideas') }).merge(ideasSchema),
]);

/**
 * Redactar con la IA.
 *
 * Solo ADMIN y PROFESIONAL: estos textos acaban en la página pública o en un
 * mensaje a un paciente, y eso es voz del centro. Recepción escribe en el
 * sistema todo el día, pero no decide cómo le habla la clínica a la gente.
 */
export const POST = route(async (req) => {
  requireRole(req, Role.ADMIN, Role.PROFESIONAL);
  /*
   * Freno de ritmo. Esta ruta es la más cara del sistema —hasta 110 segundos
   * de espera y la temperatura más alta— y hoy no la llama ninguna pantalla:
   * sin un límite, una sesión cualquiera la convierte en un modelo de uso
   * general facturado a la clínica.
   */
  limitar(req, 'asistente-contenido', LIMITES.asistenteContenido);
  const peticion = await body(req, peticionSchema);

  if (!(await reservar(1))) {
    throw HttpError.unprocessable('Se alcanzó el tope de uso de la IA por hoy.');
  }

  try {
    if (peticion.que === 'ideas') {
      return { ideas: await generarIdeas(peticion.tema, peticion.cantidad) };
    }
    return { texto: await generarTexto(peticion) };
  } catch (fallo) {
    /*
     * Igual que en el chat: si la llamada se cortó por tiempo o Groq contestó
     * algo ilegible, Groq ya trabajó y lo cobra. Devolver el cupo ahí sería
     * gastar sin que el contador avance.
     */
    const causa = fallo instanceof ErrorDeIA ? fallo.causa : 'proveedor';
    if (causa !== 'timeout' && causa !== 'formato') await devolver(1);
    throw comoSeLoDigo(fallo);
  }
});
