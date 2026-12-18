/**
 * EL TRATAMIENTO QUE SE PIDIÓ AL ASISTENTE, de la mano al formulario.
 *
 * «Agéndale una mesoterapia el martes a las 7:30» abría el formulario de cita
 * con todo puesto menos el tratamiento —se vio en producción—, y sin
 * tratamiento no sale la grilla de horas. El tratamiento no viaja en la
 * dirección a propósito (ver `accionDelAsistente`: es un dato de salud y no
 * tiene por qué quedar en el historial del navegador), así que pasa por aquí,
 * en memoria del navegador, y se consume una sola vez al abrir el formulario.
 */
let pendiente: string | undefined;

export function guardarTratamientoPedido(tratamiento: unknown): void {
  pendiente = typeof tratamiento === 'string' && tratamiento.trim() ? tratamiento.trim() : undefined;
}

export function tomarTratamientoPedido(): string | undefined {
  const t = pendiente;
  pendiente = undefined;
  return t;
}
