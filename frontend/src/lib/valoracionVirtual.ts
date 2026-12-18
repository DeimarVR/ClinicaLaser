/**
 * LA VALORACIÓN VIRTUAL.
 *
 * Un tratamiento más del catálogo («Valoración virtual»), pero sin sede: no se
 * le puede mandar la confirmación ni el recordatorio de siempre, que dicen «lo
 * esperamos en la Carrera 35». En su lugar el paciente recibe, al agendar, las
 * instrucciones de las fotos y el WhatsApp de la clínica, que es donde se
 * cuadra cómo y cuándo se hace.
 *
 * El bot no la agenda: a quien la pide le da las instrucciones y el número.
 * Se reconoce por el nombre («virtual»), no por un identificador, para que
 * funcione con el nombre que le pongan en Tratamientos.
 *
 * PENDIENTE: confirmar con Clinilaser si hace valoración virtual y qué fotos
 * pide. Estas son las de una valoración capilar.
 */

export function esValoracionVirtual(nombre: string | null | undefined): boolean {
  const t = String(nombre ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
  return /\bvirtual\b/.test(t);
}

/** Las instrucciones de las fotos, igual que la plantilla `valoracion_virtual`. */
export const INSTRUCCIONES_VALORACION_VIRTUAL = [
  '💌 ¡Hola! Antes de tu valoración capilar virtual necesitamos esta información',
  '',
  '📍 Luz: busca un lugar bien iluminado, con la luz de frente y un fondo claro.',
  '💇 Cabello: seco, limpio y sin productos como gel, cera o fibras, peinado como lo llevas a diario.',
  '📷 Fotos:',
  '1️⃣ Frente: mirando a la cámara, con la línea de nacimiento del cabello a la vista.',
  '2️⃣ Coronilla: tomada desde arriba de la cabeza.',
  '3️⃣ Lado derecho y lado izquierdo.',
  '4️⃣ Parte de atrás de la cabeza.',
  '',
  '📤 Envío: mándalas en buena calidad y todas juntas en el mismo mensaje.',
].join('\n');

export interface DatosValoracionVirtual {
  /** «jueves 20 de noviembre a las 10:00 a. m.» */
  cuando: string;
  /** El WhatsApp de la clínica, en grupos de tres: «318 907 9443». */
  whatsapp: string;
}

/** Lo que recibe el paciente al agendarla: las instrucciones, su fecha y con quién cuadrarla. */
export function textoValoracionVirtual(datos: DatosValoracionVirtual): string {
  return [
    INSTRUCCIONES_VALORACION_VIRTUAL,
    '',
    `🗓️ Tu valoración virtual: ${datos.cuando}.`,
    `Para cuadrar cómo se hace, escríbenos al WhatsApp ${datos.whatsapp}.`,
  ].join('\n');
}
