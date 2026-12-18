/**
 * Las preguntas que la gente hace todos los días. SOLO las preguntas.
 *
 * Aquí no hay ni una respuesta, y eso no es que falte: es la regla. Las
 * respuestas las sabe el centro y nadie más. Si este archivo trajera «sí,
 * recibimos tarjeta» como valor por defecto y el centro no la recibiera, el bot
 * lo diría en nombre de la clínica y un paciente llegaría sin efectivo a pagar
 * una valoración. Una respuesta inventada es peor que ninguna: ninguna acaba en
 * «eso te lo confirma una persona del centro», y la inventada acaba en que el
 * paciente se fue con un dato falso que le dio la clínica.
 *
 * Están en el código y no en la base porque no son datos: son el guion de lo que
 * hay que preguntarle al centro. La pantalla las ofrece para añadirlas de una
 * —en blanco, desactivadas— y así quien entra por primera vez no se encuentra
 * una lista vacía sin saber qué escribir. En cuanto una está creada, deja de
 * ofrecerse; lo que el centro escriba o borre después es suyo.
 *
 * Salieron de lo que el dueño contó que le preguntan por WhatsApp, no de una
 * lista genérica de preguntas frecuentes de internet.
 */
export const PREGUNTAS_SUGERIDAS = [
  '¿Cómo llego al centro?',
  '¿Hay parqueadero?',
  '¿Reciben tarjeta?',
  '¿Hay que pedir cita previa o puedo llegar?',
  '¿Quién atiende la consulta?',
  '¿Qué tengo que llevar a la primera consulta?',
  '¿Atienden a menores de edad?',
  '¿Tengo que ir con el pelo lavado?',
] as const;
