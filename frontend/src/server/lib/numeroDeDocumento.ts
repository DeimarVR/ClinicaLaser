/**
 * ¿Lo que escribieron puede ser el número de una factura?
 *
 * Parece una pregunta boba y no lo es. El buscador de facturas manda a la base
 * cualquier texto que sean solo dígitos como número de documento, y un teléfono
 * también es solo dígitos: buscar «3009100001» hacía que Postgres respondiera
 * «value out of range for type integer» y la pantalla se quedaba en un error
 * rojo, en vez de buscar por teléfono, que era lo que la persona quería.
 *
 * El tope es el del entero de 32 bits, que es lo que aguanta la columna. Los
 * consecutivos de factura van por decenas; cualquier cosa más larga que eso es
 * un teléfono o una cédula, y por esos se busca en sus propios campos.
 */
const TOPE_ENTERO = 2_147_483_647;

export function numeroDeDocumento(texto: string): number | null {
  if (!/^\d+$/.test(texto)) return null;
  const numero = Number.parseInt(texto, 10);
  return Number.isSafeInteger(numero) && numero > 0 && numero <= TOPE_ENTERO ? numero : null;
}

/** Listo para meter en un `OR` de Prisma: el número, o nada. */
export function condicionPorNumero(texto: string): Array<{ number: number }> {
  const numero = numeroDeDocumento(texto);
  return numero === null ? [] : [{ number: numero }];
}
