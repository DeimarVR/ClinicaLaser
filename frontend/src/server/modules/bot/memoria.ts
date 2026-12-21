import { fechaDeLaFrase, horaDeLaFrase, hoyEnLaClinica, normalizar } from '../asistente/lenguaje';
import { tratamientoQueDijo, type Conocimiento } from './conocimiento';
import { nombreDePersona } from './herramientas';

/**
 * LO QUE YA SE SABE DE UNA CONVERSACIÓN, aunque se haya salido de la ventana.
 *
 * ------------------------------------------------------------------------
 * El fallo del que sale esto
 * ------------------------------------------------------------------------
 *
 * Conversación real, un paciente de verdad. Se presentó al principio —«juan david
 * moncayo muñoz»— y el bot le contestó «Perfecto, (nombre) (nombre) (nombre) (nombre)».
 * Cinco intercambios después, cuando el paciente eligió la hora, el bot le
 * preguntó: «¿Cuál es tu nombre completo para agendar la cita?». Ya se lo había
 * dicho. El paciente lo repitió, y la conversación acabó escalada.
 *
 * La causa no era el modelo: era la ventana. Al modelo se le pasan los últimos
 * N turnos, y un turno es media línea —lo que dijo la persona O lo que contestó
 * el bot—, así que una ventana de seis turnos son TRES intercambios. El nombre
 * se había dicho cinco intercambios antes: no estaba en lo que el modelo veía.
 * Desde dentro del modelo, nadie le había dicho su nombre nunca.
 *
 * ------------------------------------------------------------------------
 * Por qué esto y no simplemente una ventana más grande
 * ------------------------------------------------------------------------
 *
 * Subir la ventana arregla el caso de hoy y no el de la semana que viene: el
 * historial viaja ENTERO en cada llamada a Groq, y hay hasta tres llamadas por
 * mensaje, así que cada turno que se añade se paga en todos los mensajes
 * siguientes de esa conversación y en todas sus vueltas. Una conversación de
 * veinte intercambios no cabe en ninguna ventana que se pueda pagar con el plan
 * gratuito, que mide por minuto.
 *
 * Lo que sí cabe siempre son los CUATRO DATOS que la conversación ya estableció:
 * cómo se llama, de qué tratamiento habló, qué día dijo y a qué hora. Eso son
 * unos 150 caracteres, cuestan lo mismo en el mensaje tres y en el treinta, y no
 * se caen nunca de la ventana porque no están dentro de ella. La ventana sigue
 * sirviendo para lo que sirve —el hilo de la charla, el matiz, lo que se acaba de
 * decir— y deja de ser el único sitio donde vive un dato que no se puede perder.
 *
 * ------------------------------------------------------------------------
 * Lo que NO hace
 * ------------------------------------------------------------------------
 *
 * No adivina. Cada uno de los cuatro datos sale de una señal explícita y, cuando
 * no la hay, el dato simplemente no viaja: un nombre inventado en el prompt es
 * mucho peor que un nombre que falta, porque el bot agendaría a ese nombre sin
 * volver a preguntar y recepción llamaría a alguien que no existe.
 *
 * Y lo que viaja va etiquetado como lo que es —«lo dijo la persona»—, no como un
 * hecho confirmado: el día y la hora se siguen comprobando contra la agenda con
 * «ver_horarios_libres» antes de agendar nada. Esto quita una pregunta repetida,
 * no un paso de verificación.
 */

export interface Turno {
  de: 'persona' | 'bot';
  texto: string;
}

export interface LoSabido {
  /** El nombre con el que se presentó, tal como lo escribió. */
  nombre?: string;
  /** El tratamiento del catálogo que nombró, si nombró uno. */
  tratamiento?: string;
  /** El día que mencionó, en YYYY-MM-DD. Sin confirmar contra la agenda. */
  dia?: string;
  /** La hora que mencionó, en HH:MM. Sin confirmar contra la agenda. */
  hora?: string;
  /**
   * El nombre con el que ya confirmó quién es (3/11): el bot le preguntó
   * «¿Es usted (nombre), con cédula terminada en 4401?» y dijo que sí. Con la
   * terminación en la pregunta, ese sí identifica (ver `ficha.ts`).
   */
  confirmoQueEs?: { nombre: string; conTerminacion: boolean };
  /**
   * Los nombres por los que el bot le preguntó «¿es usted X?» y contestó que
   * NO (7/12, (nombre): «No, soy (nombre) (nombre)», y el bot se lo volvió a
   * preguntar dos días después y lo saludó como (nombre)).
   */
  dijoQueNoEs?: string[];
}

/*
 * «¿Es usted (nombre), con cédula terminada en 4401?» / «¿Eres (nombre) (nombre)?».
 * El nombre es lo que va entre «es usted» (o «eres») y la coma o el signo.
 */
const PREGUNTA_SI_ES = /¿?\s*(?:es\s+usted|usted\s+es|eres)\s+(?:el\s+|la\s+)?([a-záéíóúñü]+(?:\s+[a-záéíóúñü]+)?)\s*(,|\?)/i;
const DICE_QUE_NO_ES = /^(no|nop|negativo)\b(?!\s+(s[eé]|recuerdo|entiendo|me\s+acuerdo)\b)/i;
const DICE_QUE_SI_ES =
  /^(si|sí|sii+|claro|correcto|exacto|asi es|así es|ese soy yo|esa soy yo|soy yo|el mismo|la misma|afirmativo)\b/i;

/** Si este turno del bot pregunta «¿es usted X?», el nombre X. */
export function preguntaSiEs(texto: string): { nombre: string; conTerminacion: boolean } | null {
  const m = PREGUNTA_SI_ES.exec(texto);
  if (!m) return null;
  return { nombre: m[1].trim(), conTerminacion: /terminada\s+en\s+\d{3,4}/i.test(texto) };
}

/**
 * ¿Este turno del bot está pidiendo el nombre?
 *
 * Es la puerta de todo el reconocimiento del nombre, y por eso es estrecha a
 * propósito. Sin ella habría que decidir «¿es esto un nombre?» mirando solo lo
 * que escribió la persona, y eso no se puede: «muchas gracias» son dos palabras
 * sin cifras que pasan cualquier comprobación de forma de nombre.
 *
 * Con la puerta, lo que se busca es otra cosa y mucho más fiable: la respuesta
 * INMEDIATA a una pregunta que hizo el bot. Si el bot acaba de preguntar «¿cuál
 * es tu nombre y apellido?» y la persona contesta algo con forma de nombre, es
 * su nombre.
 */
function pideElNombre(texto: string): boolean {
  const t = normalizar(texto);
  if (!/\bnombre|apellido/.test(t)) return false;
  /*
   * «a nombre de quién», «tu nombre completo», «cómo te llamas». Lo que se
   * descarta es el bot NOMBRANDO a la persona («Perfecto, (nombre) (nombre)»), que
   * también lleva la palabra dentro cuando el bot confirma el dato: ahí no hay
   * pregunta, y el turno siguiente de la persona no es su nombre.
   */
  return /\?|dime|indicame|necesito|cual es|a nombre de|como te llamas/.test(t);
}

/**
 * Cortesías de dos palabras que pasan por nombre y no lo son.
 *
 * La lista es corta porque solo tiene que cubrir lo que de verdad contesta
 * alguien justo después de que le pidan el nombre: un «muchas gracias» rezagado,
 * un «buenas tardes» de quien no leyó la pregunta, un «sí señora». Todas pasan
 * `nombreDePersona` —dos palabras, sin cifras— y ninguna es el nombre de nadie.
 */
const NO_ES_UNA_PRESENTACION = new Set([
  'muchas gracias',
  'mil gracias',
  'gracias',
  'ok gracias',
  'listo gracias',
  'buenas tardes',
  'buenos dias',
  'buenas noches',
  'buenas',
  'si senora',
  'si senor',
  'no gracias',
  'esta bien',
  'muy amable',
  'de acuerdo',
  'con gusto',
  'por favor',
  'claro que si',
  'esa hora',
  'esa me sirve',
  'si me sirve',
]);

/**
 * ¿Lo que escribió la persona es una presentación?
 *
 * Tres cifras, no una: cuántas palabras tiene (un nombre completo colombiano son
 * dos, tres o cuatro: nombre, segundo nombre y dos apellidos), que no lleve
 * signos de pregunta ni cifras, y que pase el filtro de nombres que ya usa
 * «agendar» —el que descarta «el paciente», «LAS» y «mañana por la tarde»—.
 *
 * El tope de seis palabras no sobra: sin él, «quiero una cita para mi mamá que
 * se llama rosa» entraba entero como nombre y la cita quedaba a nombre de la
 * frase. Y el de 60 caracteres tampoco: el nombre sale impreso en la agenda.
 */
function esUnaPresentacion(texto: string): boolean {
  const limpio = texto.trim().replace(/\s+/g, ' ');
  if (limpio.length < 4 || limpio.length > 60) return false;
  if (/[\d?¿]/.test(limpio)) return false;
  const palabras = limpio.split(' ');
  if (palabras.length < 2 || palabras.length > 6) return false;
  if (NO_ES_UNA_PRESENTACION.has(normalizar(limpio))) return false;
  return nombreDePersona(limpio);
}

/**
 * EL NOMBRE DICHO DENTRO DE LA FRASE (12/12, (nombre)): «De (nombre) (nombre) es
 * para control», y el bot: «¿a nombre de quién dejo la cita?». También «a
 * nombre de (nombre) (apellido)», «mi nombre es…» y «me llamo…». Solo si lo que queda
 * pasa por un nombre de persona (dos a cuatro palabras), igual que la respuesta
 * a la pregunta del nombre.
 */
const CORTE_DEL_NOMBRE = '(?=\\s*[,.!?]|\\s+(?:es|para|por|el|la|que|y|con|porque|pero)\\b|\\s*$)';
const NOMBRE_EN_LA_FRASE = [
  /^(?:la\s+cita\s+)?(?:es\s+)?de\s+(.+?)\s+(?:es\s+)?para\b/i,
  new RegExp(`\\ba\\s+nombre\\s+de\\s+(.+?)${CORTE_DEL_NOMBRE}`, 'i'),
  new RegExp(`\\b(?:mi\\s+nombre\\s+es|me\\s+llamo)\\s+(.+?)${CORTE_DEL_NOMBRE}`, 'i'),
];

export function nombreEnLaFrase(texto: string): string | null {
  for (const patron of NOMBRE_EN_LA_FRASE) {
    const m = patron.exec(texto.trim());
    const nombre = m?.[1]?.trim().replace(/\s+/g, ' ');
    if (nombre && nombre.split(' ').length <= 4 && esUnaPresentacion(nombre)) return nombre;
  }
  return null;
}

/**
 * Recorre la conversación entera y saca los cuatro datos.
 *
 * Entra la conversación COMPLETA —la que ya pasó el corte de las 24 horas y el
 * del silencio de tres horas, pero antes de recortarla a la ventana— y sale lo
 * que se sabe. Que el recorte sea posterior es todo el punto: si se le pasara la
 * ventana ya recortada, esto perdería exactamente los datos que existe para no
 * perder.
 *
 * Gana siempre lo ÚLTIMO que se dijo. Si la persona se corrigió —«perdón, es
 * para mi hija», «mejor el sábado»— lo que vale es la corrección, no el primer
 * dato. Por eso no se sale del bucle al encontrar algo.
 */
export function loQueYaSeSabe(
  conversacion: Turno[],
  tratamientos: Conocimiento['tratamientos'] = [],
  ahora = new Date(),
): LoSabido {
  const sabido: LoSabido = {};
  const hoy = hoyEnLaClinica(ahora);
  let acabanDePedirElNombre = false;

  let preguntoSiEs: { nombre: string; conTerminacion: boolean } | null = null;
  for (const turno of conversacion) {
    if (turno.de === 'bot') {
      acabanDePedirElNombre = pideElNombre(turno.texto);
      preguntoSiEs = preguntaSiEs(turno.texto);
      continue;
    }

    /*
     * YA DIJO QUE SÍ ES ÉL (3/11, (nombre)): «¿Es usted (nombre), con cédula
     * terminada en 4401?» — «Si claro» — y el bot le pidió los cuatro
     * dígitos; esa noche se lo volvió a preguntar dos veces más.
     */
    if (preguntoSiEs && DICE_QUE_SI_ES.test(turno.texto.trim())) {
      sabido.confirmoQueEs = preguntoSiEs;
    }
    /* «No, soy (nombre)» a «¿Es usted (nombre)…?»: (nombre) no es. Ver `dijoQueNoEs`. */
    if (preguntoSiEs && DICE_QUE_NO_ES.test(turno.texto.trim())) {
      sabido.dijoQueNoEs = [...new Set([...(sabido.dijoQueNoEs ?? []), preguntoSiEs.nombre])];
    }
    preguntoSiEs = null;

    const dichoEnLaFrase = nombreEnLaFrase(turno.texto);
    if (dichoEnLaFrase) sabido.nombre = dichoEnLaFrase;
    if (acabanDePedirElNombre && esUnaPresentacion(turno.texto)) {
      sabido.nombre = turno.texto.trim().replace(/\s+/g, ' ');
    }
    /*
     * La bandera se baja SIEMPRE tras el primer turno de la persona, haya
     * servido o no. Lo que se reconoce es la respuesta inmediata a la pregunta;
     * dos mensajes después la persona ya está hablando de otra cosa y cualquier
     * par de palabras suyas pasaría por nombre.
     */
    acabanDePedirElNombre = false;

    const elegido = tratamientoQueDijo(turno.texto, tratamientos);
    if (elegido) sabido.tratamiento = elegido.nombre;

    /*
     * El día y la hora salen de los lectores de frases que ya usa el resto del
     * sistema. Un día que queda en el pasado se descarta: `fechaDeLaFrase` lee
     * «hace 3 meses» o «el 20» como fechas, y una fecha pasada en el prompt haría
     * que el bot propusiera un día que no existe para agendar.
     */
    const dia = fechaDeLaFrase(turno.texto, ahora);
    const hora = horaDeLaFrase(turno.texto);

    /*
     * CAMBIAR DE DÍA BORRA LA HORA, y esto no es un detalle.
     *
     * Sin esta línea, el día y la hora se cogían de turnos distintos y salía un
     * dato que la persona nunca dijo. En la conversación real: «el día de mañana
     * a las 5» y, dos turnos después, «para el sábado». Guardando cada cosa por
     * separado, el bloque acababa diciendo «habló del sábado a las 5:00 p. m.» —
     * una combinación inventada: las cinco eran para el viernes, y del sábado no
     * dijo hora ninguna.
     *
     * Al cambiar de día la hora se olvida; una hora dicha SIN día nuevo sí
     * refina el día que ya había, que es exactamente lo que hace un «dame las 6»
     * después de haber pedido el sábado.
     */
    if (dia && dia >= hoy) {
      if (dia !== sabido.dia) sabido.hora = undefined;
      sabido.dia = dia;
    }
    if (hora) sabido.hora = hora;
  }

  return sabido;
}
