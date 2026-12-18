import { normalizar } from '../asistente/lenguaje';

/**
 * LAS DUDAS DE LACTANCIA Y EMBARAZO VAN A LA DOCTORA (23/11, (nombre)). Tenía cita
 * de diagnóstico y escribió «Quería hacerle una pregunta», «Me encuentro
 * lactando a mi bebé de un mes de nacido», «Es posible en ese caso», «La verdad
 * estoy interesada en el botox». El bot le contestó que solo atendía consultas
 * del centro, después que «no podemos brindar orientación médica por este
 * medio», y la duda nunca le llegó a la doctora, que es quien la puede contestar.
 *
 * Si se puede hacer un tratamiento estando embarazada o lactando no lo decide
 * el bot ni se le manda al paciente a otro número: la pregunta, con lo que
 * contó, le llega a la doctora por WhatsApp, y lo que ella conteste el bot se lo
 * pasa al paciente (ver `atenderAlEquipo`).
 */
export const MOTIVO_CONSULTA_A_LA_DOCTORA = 'Duda del paciente para la doctora';

/**
 * TODA DUDA QUE EL BOT NO SABE, A LA DOCTORA (23/11, el dueño): «cuando el bot no
 * sabe qué responder se le debe mandar a la doctora; dudas que tengan los
 * pacientes se le deben enviar a la doctora». No «eso lo ve la profesional en la
 * valoración», no «solo le ayudo con citas», no el mismo texto de precios
 * cuatro veces: la pregunta le llega a ella y el paciente lo sabe.
 */
export const RESPUESTA_CONSULTA_A_LA_DOCTORA =
  'Esa pregunta se la paso a la doctora para que le responda con su caso. En cuanto nos conteste, le escribimos por aquí.';

/** La pregunta para la doctora: lo que escribió ahora y lo que venía contando. */
export function preguntaConLoQueConto(texto: string, anterioresDeLaPersona: string[]): string {
  const recientes = anterioresDeLaPersona.slice(-3).filter((x) => !/^(hola|buen[oa]s?\s*(dias|tardes|noches)?|ok|gracias)[\s.!]*$/i.test(normalizar(x)));
  return [...recientes, texto].map((x) => x.trim()).filter(Boolean).join(' / ').slice(-300);
}

const LACTANCIA_O_EMBARAZO =
  /\b(lactando|lactancia|lactante|lacto|amamant\w*|dando\s+(el\s+)?(pecho|seno)|embarazad[ao]s?|embarazo|gestante|gestacion)\b/;

/** Que pregunta si se puede, o que avisó que iba a preguntar. */
const PREGUNTA_SI_SE_PUEDE =
  /[?¿]|\b(es\s+posible|seria\s+posible|se\s+puede|se\s+podria|puedo|podria|me\s+puedo|quisiera\s+saber|queria\s+saber|quiero\s+saber|una\s+pregunta|pregunta|duda|consulta(rle)?|hay\s+(algun\s+)?(problema|riesgo)|afecta\w*|contraindic\w*|es\s+seguro|en\s+ese\s+caso|en\s+mi\s+caso)\b/;

/** Lo que es de la cita, no de la duda: eso lo sigue atendiendo el bot. */
const ES_DE_LA_CITA = /\b(agend\w*|reserv\w*|cancel\w*|reagend\w*|reprogram\w*|mover|muev\w*|confirm\w*|horario|que\s+horas|direccion|donde\s+queda)\b/;

/**
 * ¿Es una duda de lactancia o embarazo? Devuelve la pregunta para la doctora
 * —lo que escribió ahora y lo que contó en sus últimos mensajes—, o null.
 */
export function consultaDeLactanciaOEmbarazo(texto: string, anterioresDeLaPersona: string[]): string | null {
  const t = normalizar(texto);
  if (ES_DE_LA_CITA.test(t)) return null;
  const recientes = anterioresDeLaPersona.slice(-3);
  const planos = recientes.map((x) => normalizar(x));
  const loNombraAhora = LACTANCIA_O_EMBARAZO.test(t);
  const loNombroAntes = planos.some((x) => LACTANCIA_O_EMBARAZO.test(x));
  const preguntaAhora = PREGUNTA_SI_SE_PUEDE.test(t);
  const avisoQuePreguntaba = planos.some((x) => PREGUNTA_SI_SE_PUEDE.test(x));
  const es = (loNombraAhora && (preguntaAhora || avisoQuePreguntaba)) || (preguntaAhora && loNombroAntes);
  if (!es) return null;
  /* Desde el primer mensaje de la duda («Quería hacerle una pregunta»), sin saludos sueltos. */
  const desde = recientes.findIndex((x) => PREGUNTA_SI_SE_PUEDE.test(normalizar(x)) || LACTANCIA_O_EMBARAZO.test(normalizar(x)));
  const partes = [...(desde >= 0 ? recientes.slice(desde) : []), texto].map((x) => x.trim()).filter(Boolean);
  return partes.join(' / ').slice(0, 300);
}

/** Los tratamientos por los que suele preguntar: si los nombra, se le agrega a la consulta. */
const NOMBRA_UN_TRATAMIENTO =
  /\b(botox|toxina|acido|hialuronico|relleno\w*|peeling|plasma|prp|mesoterapia|laser|depilacion|limpieza|sueroterapia|suero|trasplante|hilos|exosomas|minoxidil|vitaminas?|inyecc\w*)\b/;

/**
 * Lo que escribe mientras espera la respuesta de la doctora («Quedo atenta a
 * la respuesta», «Por eso quería saber si era posible»): no se le vuelve a
 * mandar a una valoración ni se le dice que no se da orientación médica.
 * `agrega` dice si trae algo nuevo para la doctora (un tratamiento, otra
 * pregunta, lo que contó en una nota de voz): eso también le llega a ella.
 * Las cortesías («gracias», «ok») no pasan por aquí.
 */
const SOLO_ESPERA =
  /\b(atent[oa]s?|respuesta|respond\w*|quer[ií]a\s+saber|quiero\s+saber|es\s+posible|era\s+posible|se\s+puede|en\s+mi\s+caso|me\s+interesa\w*|interesad[ao]|doctora|doc|una\s+duda|una\s+pregunta)\b/;

/**
 * HABLA DE SU CITA, NO DE LA DUDA (30/11, (nombre)). Con la consulta a la doctora
 * abierta escribió «Es de mesoterapia la sesión que tengo, mira aquí está la
 * confirmación», «Pero ya son 5.32», «Es para quedarme por el centro», y cada
 * mensaje se agregó a la consulta: hablaba de la hora de su cita. Lo que nombra
 * la cita, la sesión que tiene, una hora o un día lo sigue atendiendo el bot.
 */
const HABLA_DE_SU_CITA =
  /\b(citas?|sesion(es)?\s+(que\s+)?(tengo|tenia|me\s+dieron|agend\w*)|confirmacion|agend\w*|reserv\w*|reprogram\w*|hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|son\s+las|ya\s+son|llegar|llego|voy\s+(para|al)|estoy\s+(en\s+el\s+centro|por\s+el\s+centro|cerca|afuera|llegando)|quedarme|esperar\w*\s+(alla|aqui|en\s+el\s+centro))\b|\b\d{1,2}([:.]\d{2})\b|\b\d{1,2}\s*(am|pm|a\s*m|p\s*m)\b/;

export function hablaDeSuCita(texto: string): boolean {
  const t = normalizar(texto);
  return ES_DE_LA_CITA.test(t) || HABLA_DE_SU_CITA.test(t);
}

/**
 * Lo mismo, más estrecho, para el guardia de «DESVIAR LA DUDA» del cerebro:
 * si pide algo de su cita (agendar, la confirmación, una hora), la respuesta
 * del bot es de la cita y no una duda desviada.
 */
export function pideAlgoDeSuCita(texto: string): boolean {
  const t = normalizar(texto);
  return ES_DE_LA_CITA.test(t) || /\b(citas?|confirmacion)\b|\b\d{1,2}([:.]\d{2})\b|\b\d{1,2}\s*(am|pm|a\s*m|p\s*m)\b/.test(t);
}

export function esSeguimientoDeLaConsulta(texto: string): { agrega: boolean } | null {
  const t = normalizar(texto);
  if (hablaDeSuCita(texto)) return null;
  const palabras = t.split(/\s+/).filter(Boolean).length;
  /*
   * Agrega SOLO lo que trae algo para la doctora: un tratamiento, la lactancia
   * o el embarazo, una pregunta, o un mensaje largo contando su caso. Antes
   * bastaban seis palabras, y «Mira es lo que me refirieron» o «Es para
   * quedarme por el centro» le llegaban a ella como parte de la consulta.
   */
  const agrega =
    NOMBRA_UN_TRATAMIENTO.test(t) ||
    LACTANCIA_O_EMBARAZO.test(t) ||
    palabras >= 15 ||
    (/[?¿]/.test(texto) && palabras >= 4);
  if (agrega) return { agrega: true };
  return SOLO_ESPERA.test(t) ? { agrega: false } : null;
}
