import { z } from 'zod';

/**
 * Fechas SIN HORA: una factura tiene día, no instante; una sesión clínica
 * también.
 *
 * Se guardan a medianoche UTC y se leen en UTC. Si se guardara la hora local
 * del navegador, un documento creado a las 8 de la noche en Pasto (UTC-5) se
 * archivaría con la fecha del día siguiente. Es el error clásico y silencioso:
 * nadie lo nota hasta que hay que cuadrar un mes.
 */

/** "2026-08-29", validado. */
export const claveFechaSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida')
  /*
   * Que EXISTA, no solo que se pueda leer: `Date.parse` acepta «2026-02-31» y
   * lo corre al 3 de marzo, y así se guardaba una fecha que nadie escribió.
   */
  .refine((valor) => {
    // Si no tiene la forma, ya lo dijo el `regex`: no se repite el error.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return true;
    const [a, m, d] = valor.split('-').map(Number);
    const fecha = new Date(Date.UTC(a, m - 1, d));
    return fecha.getUTCFullYear() === a && fecha.getUTCMonth() === m - 1 && fecha.getUTCDate() === d;
  }, 'Esa fecha no existe');

export function fechaDesdeClave(clave: string): Date {
  return new Date(`${clave}T00:00:00.000Z`);
}
