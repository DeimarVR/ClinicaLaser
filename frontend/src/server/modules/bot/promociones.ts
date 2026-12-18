import { comoSeDiceLaPromocion, tratamientoNombrado, type Promocion } from '@/lib/promociones';

/**
 * Las promociones, dichas por el bot. Solo el porcentaje y hasta cuándo: los
 * precios siguen sin salir por el chat (es la regla del dueño, y la del filtro
 * de salida). Lo que cambia es que «¿tienen promociones?» ya no se contesta
 * con un «los valores se los dan en el centro» cuando sí las hay.
 */

const PIDE_PROMOCION = /\b(promo|promos|promocion|promociones|descuento|descuentos|oferta|ofertas|rebaja|rebajas)\b/;

function sinTildes(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * La frase fija de precios, con las promociones vigentes dentro. Sin
 * promociones devuelve null y sale la frase de siempre.
 *
 * `tratamientos`: el catálogo, para saber si nombró un tratamiento que NO
 * tiene promoción. Entonces se le dice que ese no —«sí, hay descuento» sobre
 * otro tratamiento sería engañarlo—, y después lo que sí hay.
 */
export function respuestaDePrecioConPromociones(
  texto: string,
  promos: Promocion[],
  hoy: string,
  tratamientos: Array<{ nombre: string }> = [],
): string | null {
  if (!promos.length) return null;
  const generales = promos.filter((p) => !p.servicio);
  const deTratamiento = promos.filter((p) => p.servicio);
  const nombres = [...new Set([...tratamientos.map((t) => t.nombre), ...deTratamiento.map((p) => p.servicio as string)])];
  const nombrado = tratamientoNombrado(
    texto,
    nombres.map((nombre) => ({ nombre })),
  );
  const suyas = nombrado
    ? deTratamiento.filter((p) => p.servicio === nombrado.nombre || tratamientoNombrado(nombrado.nombre, [{ nombre: p.servicio as string }]))
    : [];
  const pidePromo = PIDE_PROMOCION.test(sinTildes(texto));
  const dichas = (lista: Promocion[]) => lista.map((p) => comoSeDiceLaPromocion(p, hoy)).join('; ');

  // Nombró un tratamiento que no tiene promoción (ni hay una general).
  if (nombrado && !suyas.length && !generales.length) {
    const otras = dichas(promos);
    return (
      `En ${nombrado.nombre} no tenemos promoción en este momento` +
      (otras ? `; sí tenemos ${otras}` : '') +
      '. Los valores se los dan en el centro, según su caso. ¿Le agendo la cita? ¿Le queda mejor en ' +
      'la mañana o en la tarde?'
    );
  }

  const cuales = nombrado ? [...suyas, ...generales] : promos;
  if (pidePromo) {
    return (
      `Sí, en este momento tenemos ${dichas(cuales)}. Los valores exactos se los dan en el centro, ` +
      'según su caso. ¿Le agendo la cita? ¿Le queda mejor en la mañana o en la tarde?'
    );
  }
  return (
    'Los valores se los dan en el centro, porque dependen de lo que se vea en consulta y de ' +
    `cuántas sesiones hagan falta. Eso sí, le cuento que ahora tenemos ${dichas(cuales)}. Si quiere, ` +
    'le agendo la cita y ahí se lo explican con su caso delante. ¿Le queda mejor en la mañana o en ' +
    'la tarde?'
  );
}

/** Las líneas del prompt. Vacío sin promociones. */
export function lasPromocionesEnElPrompt(promos: Promocion[], hoy: string): string[] {
  if (!promos.length) return [];
  return [
    'PROMOCIONES VIGENTES (la ÚNICA excepción a no hablar de promociones: estas sí las cuentas, ' +
      'solo el porcentaje y hasta cuándo, NUNCA un precio): ' +
      promos.map((p) => comoSeDiceLaPromocion(p, hoy)).join('; ') +
      '. Menciónala cuando pregunten por ese tratamiento o por promociones, o al agendarlo. Si ' +
      'preguntan por un tratamiento que no está aquí, ese no tiene promoción.',
    '',
  ];
}
