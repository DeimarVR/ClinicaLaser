/**
 * LOS PAQUETES Y SU VALOR NORMAL (17/11, el dueño).
 *
 * «Paquete de shock 6 sesiones + sueroterapia» cuesta $1.050.000 por el paquete
 * entero, con descuento sobre un valor normal de $1.200.000. La página del
 * tratamiento decía «Valor por sesión $1.050.000», como si cada sesión costara
 * eso.
 *
 * El catálogo tiene un solo precio (el que se cobra), así que el valor normal
 * se escribe en la descripción: «Valor normal $1.200.000». De ahí se lee para
 * mostrarlo tachado, y esa frase se quita del texto para no decirlo dos veces.
 * Sin migración de base: basta con escribirlo en Tratamientos.
 */

/** ¿Es un paquete? Por el nombre: «Paquete …». */
export function esPaquete(nombre: string | null | undefined): boolean {
  return /\bpaquete\b/i.test(String(nombre ?? ''));
}

const VALOR_NORMAL = /valor\s+normal\s*:?\s*\$?\s*([\d.,]+)/i;

/** El valor normal escrito en la descripción, en pesos enteros, o null. */
export function valorNormalDe(descripcion: string | null | undefined): number | null {
  const m = String(descripcion ?? '').match(VALOR_NORMAL);
  if (!m) return null;
  const pesos = Number(m[1].replace(/[.,](\d{3})/g, '$1').replace(/[.,]\d{1,2}$/, '').replace(/\D/g, ''));
  return Number.isFinite(pesos) && pesos > 0 ? pesos : null;
}

/**
 * La descripción sin la frase del precio («Valor normal $1.200.000; precio del
 * paquete con descuento $1.050.000.»): eso ya lo dice la tarjeta del precio.
 */
export function sinLaFraseDelPrecio(descripcion: string): string {
  /* Hasta el punto que cierra la frase; los puntos de «1.200.000» no la cierran. */
  return descripcion
    .replace(/\s*valor\s+normal(?:[^.]|\.(?=\d))*\.?/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
