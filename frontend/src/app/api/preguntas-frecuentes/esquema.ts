import { z } from 'zod';
import { TOPE_RESPUESTA_PREGUNTA } from '@/server/modules/bot/conocimiento';

/**
 * Esquemas de las preguntas frecuentes del centro.
 *
 * Viven aquí y no en `route.ts` porque Next solo admite exportaciones con
 * nombres conocidos en un archivo de ruta.
 */

export const preguntaSchema = z.object({
  /**
   * La pregunta.
   *
   * El mínimo de ocho caracteres descarta lo que no es una pregunta —«ok»,
   * «pelo», «...»—, y el máximo de 160 no es un número redondo: esta línea es
   * lo ÚNICO de la fila que viaja en el prompt del bot, en cada mensaje. Con
   * 160 caracteres caben las doce preguntas dentro del presupuesto; con 500,
   * una sola se comería el bloque entero y echaría del prompt a las demás.
   */
  question: z
    .string()
    .trim()
    .min(8, 'Escribe la pregunta como la hace la gente, por ejemplo «¿Hay parqueadero?»')
    .max(160, 'La pregunta es muy larga: resúmela, que el bot la lleva en cada mensaje'),

  /**
   * La respuesta. PUEDE IR VACÍA, y es la decisión importante del esquema.
   *
   * Es lo que permite sembrar las preguntas de siempre sin contestar, para que
   * el centro las vea y las responda. Exigir aquí un mínimo obligaría a
   * inventarse la respuesta para poder guardar la pregunta, y una respuesta
   * inventada es el bot afirmando en nombre de la clínica algo que nadie del
   * centro ha dicho. Lo que no se puede es ACTIVAR una fila sin respuesta, y de
   * eso se encarga el servicio.
   *
   * El tope sale de `TOPE_RESPUESTA_PREGUNTA`: es un mensaje de WhatsApp, no un
   * folleto, y el bot además recorta sus propias respuestas en 600.
   */
  answer: z
    .string()
    .trim()
    .max(
      TOPE_RESPUESTA_PREGUNTA,
      `La respuesta no puede pasar de ${TOPE_RESPUESTA_PREGUNTA} caracteres: el bot contesta por WhatsApp y recorta lo que se pase`,
    )
    .default(''),

  active: z.boolean().optional(),

  /** De qué médico es (26/12). Nulo = la dicen los dos bots. */
  professionalId: z.string().trim().min(1).max(60).nullable().optional(),
});

/**
 * El orden nuevo: los ids de arriba abajo.
 *
 * Con tope de filas por lo de siempre con las listas que llegan de fuera: sin
 * él, un cuerpo con cien mil ids se convierte en cien mil `UPDATE` dentro de
 * una transacción y deja la base sin conexiones para todo el panel.
 */
export const ordenSchema = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1, 'Manda al menos una pregunta')
    .max(200, 'Son demasiadas preguntas para reordenar de una vez'),
});
