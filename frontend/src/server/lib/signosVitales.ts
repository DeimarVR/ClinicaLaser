import { z } from 'zod';
import { ERROR_DEL_CAMPO, normalizarSigno, type CampoVital } from '@/lib/signosVitales';

/**
 * El campo de un signo vital en los esquemas de las fichas: acepta vacío,
 * rechaza con un mensaje en castellano lo que no tiene forma de peso, talla,
 * pulso o presión, y lo deja escrito como se guarda («80,5» → «80.5»).
 */
export function signoSchema(clave: CampoVital) {
  return z
    .string()
    .max(20)
    .nullish()
    .superRefine((valor, ctx) => {
      if (normalizarSigno(clave, valor) === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: ERROR_DEL_CAMPO[clave] });
      }
    })
    .transform((valor) => normalizarSigno(clave, valor) ?? null);
}
