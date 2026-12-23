import { z } from 'zod';

/**
 * Esquemas de consentimientos.
 *
 * Viven aquí y no en `route.ts` porque Next solo admite exportaciones con
 * nombres conocidos en un archivo de ruta.
 */

export const plantillaSchema = z.object({
  name: z.string().trim().min(3, 'Ponle un nombre al consentimiento'),
  description: z.string().trim().max(500).optional().nullable(),
  /**
   * El texto del consentimiento.
   *
   * El mínimo es alto a propósito: un consentimiento de dos líneas no informa
   * de nada, y guardarlo daría un PDF con una firma debajo de un hueco.
   */
  body: z
    .string()
    .trim()
    .min(120, 'El consentimiento está demasiado corto: escribe el texto completo')
    .max(60000, 'El texto es demasiado largo'),
  serviceIds: z.array(z.string()).default([]),
  active: z.boolean().optional(),
});

export const firmaSchema = z.object({
  templateId: z.string().min(1, 'Elige el consentimiento'),
  patientId: z.string().min(1, 'Elige el paciente'),
  /** PNG en data URL, tal cual sale del pad de firma. */
  signature: z
    .string()
    .min(50, 'Falta la firma del paciente')
    .max(600_000, 'La firma es demasiado pesada'),
  /**
   * La versión del texto que el paciente tuvo delante. Si alguien corrigió el
   * texto mientras lo leía, no se firma una versión que no vio.
   */
  templateVersion: z.number().int().min(1).optional(),
  professionalName: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  /** Lo que se escribió en cada espacio en blanco del documento, en orden (23/12). */
  campos: z.array(z.string().max(400)).max(150).optional(),
  /** Las firmas de los demás: testigo, médico, auxiliar… (23/12). */
  otrasFirmas: z
    .array(
      z.object({
        rol: z.string().trim().min(2).max(80),
        nombre: z.string().trim().min(2, 'Falta el nombre de quien firma').max(120),
        documento: z.string().trim().max(30).optional().nullable(),
        signature: z.string().min(50, 'Falta una firma').max(600_000, 'La firma es demasiado pesada'),
      }),
    )
    .max(6)
    .optional(),
});
