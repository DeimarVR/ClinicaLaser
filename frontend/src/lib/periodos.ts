/**
 * Día, semana y mes: la misma aritmética para Caja y para Facturación.
 *
 * Vivía suelta dentro de la pantalla de Caja. Al necesitarla también en
 * Facturación, copiarla habría sido la forma más rápida de terminar con dos
 * definiciones de «semana» —una empezando el lunes y otra el domingo— diciendo
 * números distintos del mismo periodo en dos pantallas del mismo panel.
 */

export type Periodo = 'dia' | 'semana' | 'mes';

/** El periodo, más la opción de no filtrar por fecha. Solo lo usa Facturación. */
export type PeriodoOTodo = Periodo | 'todo';

export const PERIODOS: Array<{ valor: Periodo; etiqueta: string }> = [
  { valor: 'dia', etiqueta: 'Día' },
  { valor: 'semana', etiqueta: 'Semana' },
  { valor: 'mes', etiqueta: 'Mes' },
];

/**
 * Mueve la fecha de referencia un periodo hacia atrás o hacia adelante.
 *
 * Se opera a mediodía UTC a propósito: a medianoche, cualquier ajuste de zona
 * horaria de un día concreto puede correr la fecha al día anterior, y el botón
 * «anterior» saltaría dos días o ninguno sin motivo aparente.
 *
 * El paso de mes NO usa `setUTCMonth`: ese desborda cuando el día no existe en
 * el mes destino, y la flecha se saltaba un mes entero sin avisar. Con el 31 de
 * octubre, «siguiente» caía en el 1 de diciembre y «anterior» en el 1 de
 * octubre; con el 31 de enero, «siguiente» caía en el 3 de marzo. En el cierre
 * de Caja y de Facturación eso es un mes que nadie llega a mirar. Aquí el día se
 * sujeta al último del mes destino: 31 de octubre + 1 mes = 30 de noviembre.
 *
 * Sujetar hace que ida y vuelta no siempre devuelva al día de partida —31 oct →
 * 30 nov → 30 oct—, porque el 31 de noviembre no existe y hay que elegir. Lo que
 * sí se cumple siempre es lo que la flecha promete: el MES es el contiguo, nunca
 * se salta ninguno, y desde un día sujetado (≤ 30) la vuelta ya es exacta.
 */
export function desplazar(clave: string, periodo: Periodo, pasos: number): string {
  const [anio, mes, dia] = clave.split('-').map(Number);
  const base = new Date(Date.UTC(anio, mes - 1, dia, 12));

  if (periodo === 'dia') base.setUTCDate(base.getUTCDate() + pasos);
  if (periodo === 'semana') base.setUTCDate(base.getUTCDate() + pasos * 7);
  if (periodo === 'mes') {
    // `Date.UTC` normaliza un mes fuera de rango, así que diciembre + 1 cae en
    // enero del año siguiente y enero − 1 en diciembre del anterior sin cuentas.
    const destino = new Date(Date.UTC(anio, mes - 1 + pasos, 1, 12));
    // El día 0 del mes siguiente es el último del destino: 30, 31, 28 o 29.
    const ultimo = new Date(
      Date.UTC(destino.getUTCFullYear(), destino.getUTCMonth() + 1, 0, 12),
    ).getUTCDate();
    // Los tres a la vez: por separado, el día viejo volvería a desbordar el mes
    // nuevo antes de que se le pusiera el día sujetado.
    base.setUTCFullYear(destino.getUTCFullYear(), destino.getUTCMonth(), Math.min(dia, ultimo));
  }

  return base.toISOString().slice(0, 10);
}
