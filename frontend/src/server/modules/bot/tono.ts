import { env } from '@/server/config/env';
import { normalizar } from '../asistente/lenguaje';

/**
 * QUE NO SUENE A ROBOT.
 *
 * ------------------------------------------------------------------------
 * La conversación real de la que sale este archivo
 * ------------------------------------------------------------------------
 *
 *   «Claro, para agendar la cita necesito tu nombre completo. ¿Cuál es tu
 *    nombre y apellido, por favor?»
 *   «Perfecto, (nombre) (nombre) (nombre) (nombre). ¿Qué día y hora te gustaría para la
 *    cita?»
 *   «Tenemos disponible el viernes 9 de octubre a las 3:30 p. m. ¿Te sirve esa
 *    hora?»
 *   «Solo tengo disponible el viernes 9 de octubre a las 3:30 p. m. ¿Te sirve
 *    esa hora?»
 *
 * El dueño lo dijo así: «las respuestas ahora del bot se sienten como un bot».
 * Y si se mira la lista, lo que suena a máquina son cuatro cosas concretas, no
 * una sensación:
 *
 *   1. REPETIR EL NOMBRE COMPLETO con los dos apellidos, como un formulario que
 *      te lee lo que acabas de rellenar. Nadie en un mostrador de Pasto le dice
 *      «perfecto, (nombre) (nombre) (nombre) (nombre)» a nadie: le dice «listo (nombre)».
 *
 *   2. REPETIR LA MISMA FRASE PALABRA POR PALABRA cuando la persona insiste.
 *      Esa es la señal que de verdad delata a un bot: una persona que te ha
 *      entendido y no tiene más que ofrecerte te lo dice de otra manera.
 *
 *   3. «¿Te sirve esa hora?» en cada turno.
 *
 *   4. Pedir «nombre y apellido» como si fuera una casilla.
 *
 * ------------------------------------------------------------------------
 * Qué se arregla en el prompt y qué se arregla aquí, y por qué
 * ------------------------------------------------------------------------
 *
 * Lo de (4) y el tono en general van en el prompt (`cerebro.service.ts`): son
 * cosas que el modelo sabe hacer si se le piden bien, y escribirlas a mano en
 * código produciría un bot con frases nuestras pegadas, que suena a otra clase
 * de robot.
 *
 * Aquí viven (1) y (2), y están aquí porque son los dos únicos que se pueden
 * GARANTIZAR. Un prompt es una petición: el modelo la cumple casi siempre, y
 * «casi siempre» en un chat con pacientes significa que el dueño va a volver a
 * leer su nombre completo en una conversación de verdad. Estas dos funciones se
 * aplican sobre el texto ya escrito, justo antes de enviarlo, y no dependen de
 * que el modelo haya hecho caso.
 *
 * ------------------------------------------------------------------------
 * LO QUE ESTE ARCHIVO NO HACE, que es la mitad de su diseño
 * ------------------------------------------------------------------------
 *
 * No añade información. Ninguna de estas funciones mete una frase que afirme
 * algo: solo QUITA lo que ya se dijo y CAMBIA unas pocas fórmulas por otras que
 * significan lo mismo. Eso no es timidez, es la única forma de que un retoque
 * de estilo no pueda convertirse en un dato inventado: un bot que para sonar
 * natural añade «esa es la única hora que queda» cuando no lo sabe es mucho peor
 * que un bot que suena a robot.
 *
 * Y por eso todo esto corre ANTES del portero de salida (`respuestaPermitida`),
 * no después: lo que el portero inspecciona es exactamente el texto que se va a
 * enviar.
 */

/* ------------------------------------------------------------------ *
 * 1. El primer nombre, no el nombre completo
 * ------------------------------------------------------------------ */

/**
 * A partir de cuántas palabras seguidas del nombre se considera «el nombre
 * completo».
 *
 * TRES, y el número es lo que hace que esto funcione sin estorbar. Con dos se
 * rompería justo la frase que el dueño pidió —«¿Eres (nombre) (nombre), con cédula
 * terminada en 2187?»—, que es el nombre y el segundo nombre y suena bien. Con
 * cuatro se dejaría pasar «(nombre) (nombre) (nombre)», que ya es la lectura de
 * formulario. Tres palabras seguidas del nombre guardado son siempre o un
 * apellido de más o los dos.
 */
const PALABRAS_QUE_YA_SON_EL_NOMBRE_COMPLETO = 3;

/**
 * «Perfecto, (nombre) (nombre) (nombre) (nombre). ¿Qué día…» → «Perfecto, (nombre). ¿Qué día…»
 *
 * Recorta el nombre a su PRIMERA palabra allí donde aparezca completo, y deja en
 * paz todo lo demás. Trabaja por palabras y no con un `replace` de la cadena,
 * porque las dos formas en las que esto podía fallar son las dos que de verdad
 * pasan:
 *
 *   · LAS TILDES Y LAS MAYÚSCULAS. En la ficha está «juan david moncayo muñoz»
 *     y el modelo escribe «(nombre) (nombre) (nombre) (nombre)». Un `split`/`join` de la
 *     cadena no casa ni una vez.
 *
 *   · EL NOMBRE A MEDIAS. El modelo escribe «(nombre) (nombre) (nombre)» tanto como el
 *     nombre entero, y recortar solo la coincidencia exacta dejaría pasar la
 *     mitad de los casos.
 *
 * Se respeta la mayúscula que escribió el modelo: lo que queda es su «(nombre)», no
 * el «juan» de la base. Y si no hay nada que recortar, devuelve el mismo texto,
 * sin tocar un carácter.
 */
export function conElPrimerNombre(texto: string, nombreCompleto?: string | null): string {
  const delNombre = enPalabras(String(nombreCompleto ?? ''));
  if (delNombre.length < PALABRAS_QUE_YA_SON_EL_NOMBRE_COMPLETO) return texto;

  const enElTexto = [...texto.matchAll(/[\p{L}\p{M}'’-]+/gu)];
  if (!enElTexto.length) return texto;

  const planas = enElTexto.map((m) => sinAdornos(m[0]));

  /*
   * Se recorren las apariciones de la PRIMERA palabra del nombre y se mira
   * cuántas le siguen seguidas. Se empieza por la primera palabra y no por
   * cualquiera porque lo que se deja en su sitio es justamente esa: buscar runs
   * que empiecen por «(nombre)» obligaría a decidir con qué se sustituyen, y la
   * respuesta («(nombre)») no está donde estaba el texto.
   */
  const cortes: Array<{ desde: number; hasta: number }> = [];
  for (let i = 0; i < planas.length; i += 1) {
    if (planas[i] !== delNombre[0]) continue;
    let cuantas = 1;
    while (
      cuantas < delNombre.length &&
      i + cuantas < planas.length &&
      planas[i + cuantas] === delNombre[cuantas]
    ) {
      cuantas += 1;
    }
    if (cuantas >= PALABRAS_QUE_YA_SON_EL_NOMBRE_COMPLETO) {
      cortes.push({ desde: finDe(enElTexto, i), hasta: finDe(enElTexto, i + cuantas - 1) });
      i += cuantas - 1;
    }
  }

  if (!cortes.length) return texto;

  /*
   * Se corta de atrás hacia delante para que los índices de los recortes
   * anteriores sigan valiendo. Lo que se quita es desde el final de la primera
   * palabra hasta el final de la última, así que la primera palabra queda tal
   * como la escribió el modelo y lo que venga detrás —la coma, el punto, el
   * resto de la frase— tampoco se toca.
   */
  let salida = texto;
  for (const corte of [...cortes].reverse()) {
    salida = salida.slice(0, corte.desde) + salida.slice(corte.hasta);
  }
  return salida;
}

/**
 * Dónde acaba, en el texto original, la palabra número `indice`.
 *
 * El `?? 0` no sobra aunque `matchAll` siempre traiga el índice: el tipo lo
 * declara opcional, y un `!` aquí sería decirle al compilador que se calle sobre
 * el único dato con el que se decide dónde cortar una cadena.
 */
function finDe(palabras: RegExpMatchArray[], indice: number): number {
  const palabra = palabras[indice];
  return (palabra.index ?? 0) + palabra[0].length;
}

function enPalabras(texto: string): string[] {
  return texto
    .trim()
    .split(/\s+/)
    .map(sinAdornos)
    .filter(Boolean);
}

function sinAdornos(palabra: string): string {
  return palabra
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ]/g, '');
}

/* ------------------------------------------------------------------ *
 * 3. Las muletillas de apertura
 * ------------------------------------------------------------------ */

/**
 * «Perfecto, …», «¡Claro! …», «Entendido, …» al empezar CADA mensaje.
 *
 * Es la tercera cosa que delata a una máquina, y la más fácil de ver una vez se
 * sabe: una conversación entera donde todos los mensajes del bot arrancan con
 * la misma palabra de relleno. Una persona no dice «perfecto» cuatro veces
 * seguidas; dice «listo» una vez y las otras tres va al grano.
 *
 * Se quita solo al PRINCIPIO y solo cuando lo que sigue es una frase de verdad:
 * un «Claro» suelto como respuesta entera sí es una contestación, y quitarlo
 * dejaría el mensaje vacío. Y se quita UNA sola, no en cadena: «Perfecto.
 * Claro que sí» es una frase escrita así a propósito.
 *
 * Como todo en este archivo, solo QUITA. No cambia el significado de nada: lo
 * que queda detrás es la frase que el modelo iba a decir igual.
 */
const MULETILLA_DE_APERTURA =
  /^[¡!]*\s*(perfecto|claro que s[ií]|claro|listo|entendido|de acuerdo|excelente|genial|por supuesto|con gusto|vale)\b[!,.\s]*[¡!]*\s*/iu;

export function sinMuletillaDeApertura(texto: string): string {
  const limpio = texto.trimStart();
  const sinElla = limpio.replace(MULETILLA_DE_APERTURA, '');

  /*
   * Si lo que queda no tiene cuerpo, la muletilla ERA el mensaje. Pasa con un
   * «Listo.» a secas contestando a «gracias», y ahí quitarla deja al paciente
   * mirando un globo vacío.
   */
  if (sinElla.trim().length < 12) return texto;

  /*
   * «Perfecto, (nombre). Veo que…» quedaba en «(nombre). Veo que…», un nombre suelto
   * como si fuera una frase (se vio en producción). Si lo que sigue es una
   * sola palabra con punto, es el vocativo: se une a la frase con una coma.
   */
  const vocativo = sinElla.match(/^((?:(?:[Dd]on|[Dd]oña)\s+)?[\p{Lu}][\p{Ll}]+)[.!]\s+(¿?\p{L})/u);
  if (vocativo && !NO_ES_UN_NOMBRE.has(vocativo[1].toLowerCase())) {
    const resto = sinElla.slice(vocativo[0].length - vocativo[2].length);
    const nombre = vocativo[1].charAt(0).toLocaleUpperCase('es-CO') + vocativo[1].slice(1);
    return `${nombre}, ${vocativo[2].toLocaleLowerCase('es-CO')}${resto.slice(vocativo[2].length)}`;
  }

  /* La primera letra vuelve a ser mayúscula: antes la llevaba la muletilla. */
  return sinElla.charAt(0).toLocaleUpperCase('es-CO') + sinElla.slice(1);
}

/** Palabras que pueden ir solas con punto y no son el nombre de nadie. */
const NO_ES_UN_NOMBRE = new Set(['gracias', 'hola', 'bien', 'bueno', 'buenas', 'listo', 'ok', 'vale', 'disculpe', 'perdone']);

/* ------------------------------------------------------------------ *
 * 2. No decir dos veces lo mismo
 * ------------------------------------------------------------------ */

/**
 * Cuánto se tienen que parecer dos frases para que sea la misma frase.
 *
 * El 0,85 es el mismo umbral que usa `sinRepetir` en `asistente/lenguaje.ts`.
 * Se copia a propósito: un parecido que vale para no repetirse dentro de un
 * mensaje vale para no repetirse de un mensaje al siguiente, y dos umbrales
 * distintos para la misma idea acabarían dando dos criterios que nadie sabría
 * explicar.
 *
 * Lo que NO se reutiliza es la función, y el motivo está escrito debajo, en
 * `enFrases`: `sinRepetir` parte el texto detrás de cualquier punto y mete un
 * espacio dentro de «250.000». Además compara las frases de UN texto entre
 * ellas y no tiene por dónde recibir el mensaje anterior, que es justo lo que
 * hace falta aquí.
 */
const PARECIDO_QUE_YA_ES_REPETIR = 0.85;

/**
 * Las frases de un texto, SIN partir un número ni una dirección web por la
 * mitad.
 *
 * ------------------------------------------------------------------------
 * ESTO ES UN FALLO MEDIDO, no una precaución: por qué no se usa `sinRepetir`
 * ------------------------------------------------------------------------
 *
 * La primera versión de este archivo llamaba a `sinRepetir` de
 * `asistente/lenguaje.ts`, que es la función que ya hace esto DENTRO de un
 * mensaje. Parecía lo correcto —no escribir dos veces lo mismo— y rompió el
 * portero de precios en la primera pasada de las pruebas:
 *
 *   «La valoración cuesta 80.000 pesos»  →  «La valoración cuesta 80. 000 pesos»
 *   «https://clinilaser.vercel.app»    →  «https://clinilaser. vercel. app»
 *
 * `sinRepetir` corta en `(?<=[.!?…])` —detrás de CUALQUIER punto— y vuelve a unir
 * con un espacio, así que mete un espacio dentro de cada punto de millar y de
 * cada punto de un dominio. Y ese espacio es exactamente lo que necesita un
 * precio para esquivar `PLATA_INEQUIVOCA`, que busca `\d{1,3}[.,]\d{3}`: «250.
 * 000 pesos» ya no casa, y el bot le dice el precio al paciente con las tres
 * capas de `politica.ts` mirando. Lo cazaron las pruebas del cerebro que ya
 * existían, no una revisión.
 *
 * (El mismo fallo está vivo en el asistente del panel, que es el otro sitio que
 * llama a `sinRepetir` —`agente.service.ts`—. Ahí no hay portero de precios
 * detrás, así que lo que sale es un importe escrito «250. 000». Queda apuntado;
 * arreglarlo es tocar un archivo que está fuera de este cambio.)
 *
 * Aquí se corta donde acaba una frase DE VERDAD: detrás de un signo de cierre,
 * seguido de un espacio y de algo que empieza una frase —una mayúscula, un «¿»,
 * un «¡» o una comilla—. Esa condición es la que resuelve de una vez los tres
 * casos que rompían:
 *
 *   «250.000 pesos»      el punto no va seguido de espacio          → no corta
 *   «clinilaser.vercel.app»  tampoco                              → no corta
 *   «a las 3:00 p. m. ¿Te sirve?»  detrás de «p.» viene «m», en
 *                        minúscula, así que el meridiano no se parte;
 *                        detrás de «m.» viene «¿»                    → corta ahí
 *
 * Lo del meridiano no es un detalle: con un corte detrás de cualquier punto, «a
 * las 3:00 p. m.» se partía en «…3:00 p.» + «m.», y al quitar una frase repetida
 * quedaba un «m.» huérfano pegado al final del mensaje. Eso es un bot escribiendo
 * «a las 3:00 p. m. m.» a un paciente.
 *
 * Lo que se pierde es la frase que empieza en minúscula —«listo. te espero»—, que
 * no se separa. Es un precio pequeño y va en la dirección segura: menos cortes es
 * menos texto quitado, nunca texto estropeado.
 *
 * Y las frases se vuelven a unir ÚNICAMENTE cuando se ha quitado alguna: si no
 * hay nada que quitar, se devuelve el texto original sin tocar un carácter, que
 * es lo que le pasa a la gran mayoría de los mensajes.
 */
/*
 * La segunda alternativa es para cuando el modelo escribe las preguntas
 * pegadas: «¿Qué día?¿A qué hora?¿Y el motivo?» —sin espacio detrás del cierre—
 * llegaba aquí como UNA sola frase, así que ni se veía que fueran tres
 * preguntas ni el recorte se activaba nunca. Solo se permite para `?`, `!` y
 * los puntos suspensivos: hacerlo con el punto partiría «p. m.» y los decimales
 * de un precio, que es justo lo que el espacio obligatorio protege.
 *
 * Y la TERCERA corta delante de cualquier «¿». En castellano esa señal no es
 * ambigua: donde hay una apertura de interrogación empieza una pregunta, venga
 * detrás de lo que venga. Sin ella se escapaba la forma más común de todas —«¿qué
 * día te sirve? y ¿a qué hora? también ¿cuál es el motivo?»—, donde detrás del
 * cierre va una conjunción en minúscula y el patrón de arriba pide mayúscula.
 */
const FIN_DE_FRASE =
  /(?<=[.!?…])\s+(?=[«"'¿¡A-ZÁÉÍÓÚÜÑ])|(?<=[!?…])(?=[«¿¡A-ZÁÉÍÓÚÜÑ])|(?<=\S)\s*(?=¿)/;

function enFrases(texto: string): string[] {
  return texto
    .split(FIN_DE_FRASE)
    .map((f) => f.trim())
    .filter(Boolean);
}

/**
 * El mismo mensaje sin las frases que ya dice otra frase del mismo mensaje.
 *
 * El modelo lo hace más de lo que parece: «¿Qué día te sirve? ¿Qué día quieres
 * venir?» en el mismo mensaje. Es el caso más tonto de sonar a robot y el más
 * fácil de quitar.
 *
 * Se deja SIEMPRE la primera de las parecidas y nunca se queda vacío.
 */
export function sinFrasesRepetidas(texto: string): string {
  const frases = enFrases(texto.trim());
  if (frases.length < 2) return texto.trim();

  const vistas: Array<Set<string>> = [];
  const buenas: string[] = [];

  for (const frase of frases) {
    const bolsa = enBolsa(frase);
    /*
     * Las frases de una o dos palabras no se comparan: «Listo.», «Claro.» y
     * «Perfecto.» son demasiado cortas para que el parecido signifique algo, y
     * repetir un «claro» no molesta a nadie.
     */
    if (bolsa.size > 2 && vistas.some((v) => jaccard(bolsa, v) >= PARECIDO_QUE_YA_ES_REPETIR)) {
      continue;
    }
    vistas.push(bolsa);
    buenas.push(frase);
  }

  if (buenas.length === frases.length) return texto.trim();
  return buenas.join(' ');
}

/**
 * Lo que escribió el modelo, sin lo que ya había dicho en su mensaje anterior.
 *
 * ------------------------------------------------------------------------
 * Qué hace, en orden, y por qué en ese orden
 * ------------------------------------------------------------------------
 *
 *   1. QUITA las frases que ya estaban en el mensaje anterior. Es lo que hace
 *      una persona: no te vuelve a explicar lo que acabas de leer. Si el mensaje
 *      repetía la información y cambiaba la pregunta, con esto ya queda bien.
 *
 *   2. Si TODO era repetido —el caso del dueño, el mismo mensaje dos veces—
 *      queda solo la última frase, que es la pregunta, y se le cambia la fórmula
 *      por otra que significa lo mismo. «¿Te sirve esa hora?» dicho dos veces
 *      seguidas es la frase que más delata al bot.
 *
 *   3. Y si incluso así el mensaje sigue siendo el mismo —porque el anterior era
 *      ya solo esa pregunta— se le pone delante una muletilla de las que usa
 *      cualquiera al retomar: «Mira,», «A ver,». No afirma nada; solo hace que
 *      no sea la misma línea otra vez.
 *
 * NUNCA devuelve vacío. Un mensaje vacío es peor que un mensaje repetido: el
 * cerebro lo trataría como una respuesta en blanco y escalaría la conversación.
 */
/**
 * A partir de CUÁNTAS preguntas en un mismo mensaje se deja de creer que son
 * intencionadas.
 *
 * Dos son normales y a veces mejores que una: «¿Qué día le sirve? ¿Por la
 * mañana o por la tarde?» es una sola idea partida en dos, y recortarla
 * empobrece la conversación. Tres ya no le pasa a nadie que escriba pensando:
 * es el modelo soltando de golpe todo lo que le falta.
 */
const PREGUNTAS_QUE_YA_SON_DEMASIADAS = 3;

/**
 * Deja UNA pregunta, la primera, y se queda con lo demás.
 *
 * Esto salió de una captura del panel. A «juan moncayo» el asistente contestó,
 * en un solo mensaje:
 *
 *   «¿Qué día y a qué hora lo agendamos? ¿Cuál es el motivo de la cita? ¿Qué
 *    día lo quieres? ¿A qué hora? ¿Y el motivo de la cita? Necesito el día, la
 *    hora y el motivo para crear la cita de (nombre) (nombre). ¿Puedes indicarme el
 *    día, la hora y el motivo?»
 *
 * POR QUÉ NO LO ARREGLA `sinFrasesRepetidas`, que para eso existe: porque esas
 * frases no se repiten, se PARECEN en lo que piden y no en lo que dicen. «¿Qué
 * día y a qué hora lo agendamos?» y «¿Qué día lo quieres?» comparten una
 * palabra de cuatro; cualquier umbral que las juntara se comería frases que no
 * tienen nada que ver. Lo que delata esto no es el parecido: es la cantidad.
 *
 * Las frases que NO son preguntas se quedan todas. Ahí no hay nada raro que
 * detectar, y quitarlas sería inventarse qué sobra de lo que el modelo dijo.
 *
 * CUÁL de las preguntas se queda: la primera que lleve un dato dentro —una
 * hora, un día, una fecha— y, si ninguna lo lleva, la primera. Quedarse
 * siempre con la primera costaba conversaciones enteras: a «¿Qué día te sirve?
 * ¿Te va bien el jueves 15 a las 3:00 p. m.? ¿O prefieres otra hora?» se le
 * quitaba justo la única que ofrecía algo, y la persona volvía a leer la
 * pregunta que ya había contestado. La oferta concreta es lo que mueve la
 * conversación; la pregunta genérica se puede repetir sin coste.
 */
const PREGUNTA_CON_UN_DATO =
  /\d|\b(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|ma[ñn]ana|hoy|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/i;

export function conUnaSolaPregunta(texto: string): string {
  const frases = enFrases(texto.trim());
  const preguntas = frases.filter((f) => f.includes('?'));
  if (preguntas.length < PREGUNTAS_QUE_YA_SON_DEMASIADAS) return texto.trim();

  const laQueSeQueda = preguntas.find((f) => PREGUNTA_CON_UN_DATO.test(f)) ?? preguntas[0];

  let yaHuboUna = false;
  const buenas = frases.filter((frase) => {
    if (!frase.includes('?')) return true;
    if (yaHuboUna || frase !== laQueSeQueda) return false;
    yaHuboUna = true;
    return true;
  });

  return buenas.join(' ');
}

export function sinRepetirElTurnoAnterior(texto: string, anterior?: string | null): string {
  const limpio = texto.trim();
  const previo = String(anterior ?? '').trim();
  if (!limpio || !previo) return limpio;

  const frasesPrevias = enFrases(previo).map(enBolsa);
  const frases = enFrases(limpio);
  if (!frases.length) return limpio;

  const nuevas = frases.filter((frase) => {
    const bolsa = enBolsa(frase);
    /*
     * Las frases de una o dos palabras no se comparan, igual que en
     * `sinRepetir`: «Listo.» y «Claro.» son demasiado cortas para que el
     * parecido signifique algo, y quitarlas deja el mensaje seco.
     */
    if (bolsa.size <= 2) return true;
    return !frasesPrevias.some((previa) => jaccard(bolsa, previa) >= PARECIDO_QUE_YA_ES_REPETIR);
  });

  if (nuevas.length && nuevas.length < frases.length) return nuevas.join(' ');
  if (nuevas.length === frases.length) {
    /*
     * No se repitió nada. Se devuelve igual, sin tocar: la mayoría de los
     * mensajes pasan por aquí y no tienen nada de malo.
     */
    return limpio;
  }

  // Todo era repetido: queda la pregunta, dicha de otra forma.
  const laPregunta = frases[frases.length - 1];
  const variado = conOtraFormula(laPregunta, previo);
  if (sonElMismoTexto(variado, previo)) return `${muletilla(previo)} ${variado}`;
  return variado;
}

/**
 * Fórmulas que significan lo mismo, para no decirla dos veces igual.
 *
 * Son grupos de frases INTERCAMBIABLES, y eso es lo único que puede haber aquí:
 * cambiar «¿Te sirve esa hora?» por «¿Te la dejo?» no cambia lo que se está
 * preguntando. Lo que no puede entrar en esta tabla es una alternativa que diga
 * algo de más —«¿miramos otro día?» afirma que no hay más horas ese día, y eso
 * esta función no lo sabe—. Esa frase es correcta en el caso del dueño y la pide
 * el prompt, que es donde está el modelo que sí sabe si quedan horas.
 *
 * El grupo se reconoce por las palabras de la pregunta y no por la frase entera,
 * porque el modelo la escribe de diez formas distintas.
 */
const FORMULAS: Array<{ reconoce: RegExp; opciones: string[] }> = [
  {
    // DE USTED, como todo el bot (estaban de tú: revisión del 20/10).
    reconoce: /\b((te|le) sirve|(te|le) queda bien|(te|le) parece|esta bien)\b.*\b(hora|horario|esa|ese)\b/,
    opciones: ['¿Se la dejo?', '¿La tomamos?', '¿Le queda bien así?', '¿La aparto entonces?'],
  },
  {
    reconoce: /\bqu[eé] (d[ií]a|hora)\b|\b(d[ií]a y hora)\b/,
    opciones: [
      '¿Qué día le queda mejor?',
      '¿Cuándo le sirve venir?',
      '¿Le va mejor en la mañana o en la tarde?',
    ],
  },
  {
    reconoce: /\b(tu nombre|su nombre|a nombre de|c[oó]mo te llamas|c[oó]mo se llama|nombre completo)\b/,
    opciones: [
      '¿A nombre de quién se la dejo?',
      '¿Cómo se llama?',
      '¿Me dice su nombre para dejarla apuntada?',
    ],
  },
  {
    reconoce: /\bc[eé]dula\b/,
    opciones: [
      '¿Me dice su número de cédula?',
      '¿Cuál es su cédula? Es para no confundirlo con otro paciente.',
    ],
  },
];

/** Muletillas de retomar. No dicen nada; solo no son la línea de antes. */
const MULETILLAS = ['Mire,', 'A ver,', 'Cuénteme,', 'Bueno,'];

/**
 * La misma pregunta con otra fórmula, o la misma si no hay ninguna equivalente.
 *
 * La elección es DETERMINISTA y sale del mensaje anterior, no de un azar: así
 * dos turnos seguidos no pueden caer en la misma variante —el mensaje anterior
 * es distinto cada vez— y la misma conversación se comporta igual cada vez que
 * se prueba, que es lo que permite que haya una prueba de esto.
 */
function conOtraFormula(pregunta: string, previo: string): string {
  const plana = normalizar(pregunta);
  for (const formula of FORMULAS) {
    if (!formula.reconoce.test(plana)) continue;
    const distintas = formula.opciones.filter((o) => !sonElMismoTexto(o, previo));
    if (!distintas.length) continue;
    return distintas[huella(previo) % distintas.length];
  }
  return pregunta;
}

function muletilla(previo: string): string {
  return MULETILLAS[huella(previo) % MULETILLAS.length];
}

/** Un número estable sacado de un texto. No es un hash criptográfico ni lo pretende. */
function huella(texto: string): number {
  let suma = 0;
  for (let i = 0; i < texto.length; i += 1) suma = (suma * 31 + texto.charCodeAt(i)) % 100_000;
  return suma;
}

/**
 * ¿Este mensaje es, a efectos de quien lo lee, el mismo de antes?
 *
 * Se expone porque es la aserción que hay que poder escribir en las pruebas: lo
 * que el dueño señaló no es «se parecen», es «es la misma frase otra vez».
 */
export function sonElMismoTexto(a: string, b: string): boolean {
  return normalizar(a).replace(/[^a-z0-9ñ ]/g, '') === normalizar(b).replace(/[^a-z0-9ñ ]/g, '');
}

function enBolsa(frase: string): Set<string> {
  return new Set(
    normalizar(frase)
      .replace(/[^a-z0-9ñ ]/g, '')
      .split(' ')
      .filter(Boolean),
  );
}

/** Palabras en común sobre palabras en total. El gemelo del de `lenguaje.ts`. */
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let comunes = 0;
  for (const palabra of a) if (b.has(palabra)) comunes += 1;
  return comunes / (a.size + b.size - comunes);
}

/**
 * ¿ESTO QUE ESCRIBIÓ LA PERSONA ES UN SÍ?
 *
 * Existe por un agujero que encontró una auditoría: las herramientas que
 * cancelan, mueven o confirman una cita se fían de un argumento `confirmado`
 * que rellena EL MODELO. O sea que el modelo puede darse permiso a sí mismo, y
 * lo hace: en una conversación real el asistente contestó «indícame cuál de las
 * dos citas quieres mover» y, en el mismo turno, movió una.
 *
 * Esto mira lo único que el modelo no puede inventarse: lo que la persona
 * tecleó. No sustituye al `confirmado` —hacen falta los dos—, le pone debajo
 * un hecho.
 *
 * SOLO AL PRINCIPIO de la frase, y nunca si empieza por «no». Buscar un «sí»
 * suelto en cualquier parte del texto es lo que convertiría «no, si yo no
 * quería cancelarla» en una confirmación.
 */
/*
 * «Procedamos por favor», «estoy de acuerdo» (10/11, (nombre)): el bot le pidió
 * confirmar el cambio CUATRO veces, porque ninguna de esas empieza por «sí», y
 * la herramienta no dejaba moverla hasta un «si». «Quiero reagendar…» sigue sin
 * contar: es el pedido, no el sí a un cambio ya leído (ver `t-rep-pegado`).
 */
const EMPIEZA_POR_SI =
  /^\s*(s[ií]+|sip|claro|listo|dale|ok|okey|okay|vale|hazlo|h[aá]galo|h[aá]gale|hag[aá]moslo|co[mn]firmo|co[mn]firmado|correcto|exacto|as[ií] es|de una|eso es|perfecto|adelante|proced\w*|(estoy\s+)?de\s+acuerdo|est[aá]\s+bien|me\s+parece\s+(bien|perfecto)|autorizo)\b/i;
const EMPIEZA_POR_NO = /^\s*no\b/i;

/*
 * «QUE SÍ, HERMANO!» (16/11, (nombre)): era su tercer «sí» a cancelar la cita y,
 * como empieza por «que», no contaba. El «que» enfático delante del «sí» se
 * quita; «que si me pueden atender» no, porque detrás no va un cierre.
 */
const QUE_SI_ENFATICO = /^\s*que\s+(?=s[ii]+\s*(hermano|hermana|senor|senora|senorita|por\s+favor|claro|gracias|[!.,]|$))/i;

export function pareceUnSiDeLaPersona(texto: string | null | undefined): boolean {
  const limpio = sinLetrasDeAdorno(String(texto ?? ''))
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(QUE_SI_ENFATICO, '');
  if (!limpio || EMPIEZA_POR_NO.test(limpio)) return false;
  /*
   * «POR FAVOR» A SECAS (15/12, (nombre)): a «¿me confirma si la cambio para el
   * sábado a la 1?» contestó «Por favor», y el bot volvió a preguntar. Solo
   * cuando es TODO el mensaje: «por favor me la cambia para la mañana» pide otra
   * cosa.
   */
  if (POR_FAVOR_SOLO.test(limpio)) return true;
  return EMPIEZA_POR_SI.test(limpio);
}

const POR_FAVOR_SOLO =
  /^\s*(por\s*favor|porfa|porfi|porfis|porfavor|xfa|x\s+favor)\s*[.!🙏👍]*\s*(,?\s*(muchas\s+)?gracias)?\s*[.!🙏👍]*\s*$/iu;

const NOMBRE_DEL_DIA = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const NOMBRE_DEL_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/**
 * ¿REPITE EL DÍA Y LA HORA QUE SE LE PROPUSIERON? (17/12, (nombre); 15/12, (nombre))
 *
 * A «¿me confirma si la pasamos para el lunes 21 de diciembre a las 5:00
 * p. m.?» (nombre) contestó tres veces «para el día lunes 21 de diciembre a las 5
 * pm», y (nombre) «para el sábado 1 de la tarde». Es su forma de decir que sí, y el
 * bot lo tomaba como otra petición y volvía a preguntar.
 *
 * Cuenta si nombra la MISMA hora y, si nombra un día (número, día de la semana,
 * «hoy» o «mañana»), es el mismo. Sin hora no cuenta: «el lunes» solo no basta.
 */
export function repiteElDiaYLaHora(
  texto: string | null | undefined,
  fecha: string | null | undefined,
  hora: string | null | undefined,
  ahora = new Date(),
): boolean {
  if (!texto || !fecha || !hora || /[?¿]/.test(texto)) return false;
  const t = sinLetrasDeAdorno(texto).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (EMPIEZA_POR_NO.test(t) || /\b(no|mejor|otra|otro|cambi\w*)\b/.test(t.replace(/^\s*(si|ok|listo|dale|confirmo)\b/, ''))) return false;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hora);
  const f = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
  if (!m || !f) return false;
  const propuesta = Number(m[1]) * 60 + Number(m[2]);

  /* La hora que dice: «a las 5 pm», «5:00», «1 de la tarde», «a la 1». */
  const conMarca = /\b(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\b\.?|p\.?\s?m\b\.?|de\s+la\s+(manana|tarde|noche))/.exec(t);
  const conLas = /\ba\s+las?\s+(\d{1,2})(?::(\d{2}))?\b/.exec(t);
  const suelta = /\b(\d{1,2}):(\d{2})\b/.exec(t);
  const dicha = conMarca ?? conLas ?? suelta;
  if (!dicha) return false;
  let h = Number(dicha[1]);
  const min = Number(dicha[2] ?? 0);
  if (h > 23 || min > 59) return false;
  const marca = conMarca ? conMarca[3] : '';
  if (/^p|tarde|noche/.test(marca) && h < 12) h += 12;
  else if (!marca && h >= 1 && h <= 7) h += 12;
  if (h * 60 + min !== propuesta) return false;

  /* El día, si lo dice. */
  const anio = Number(f[1]);
  const mes = Number(f[2]);
  const dia = Number(f[3]);
  const diaDeLaSemana = new Date(Date.UTC(anio, mes - 1, dia)).getUTCDay();
  const sinLaHora = t.replace(dicha[0], ' ');
  const conMes = new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${NOMBRE_DEL_MES.join('|')})\\b`).exec(sinLaHora);
  if (conMes && (Number(conMes[1]) !== dia || NOMBRE_DEL_MES.indexOf(conMes[2]) + 1 !== mes)) return false;
  const nombrado = new RegExp(`\\b(${NOMBRE_DEL_DIA.join('|')})\\b`).exec(sinLaHora);
  if (nombrado && NOMBRE_DEL_DIA.indexOf(nombrado[1]) !== diaDeLaSemana) return false;
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: env.CLINIC_TIMEZONE }).format(ahora);
  const manana = new Intl.DateTimeFormat('en-CA', { timeZone: env.CLINIC_TIMEZONE }).format(new Date(ahora.getTime() + 86_400_000));
  if (/\bhoy\b/.test(sinLaHora) && fecha !== hoy) return false;
  if (/(?<!\b(la|en\s+la|por\s+la|de\s+la)\s)\bmanana\b/.test(sinLaHora) && fecha !== manana) return false;
  return true;
}

/**
 * LAS LETRAS «CON ESTILO» DEL CELULAR, a letras normales (18/11, J.): contestó
 * el recordatorio con «𝘉𝘶𝘦𝘯𝘰𝘴 𝘥𝘪𝘢𝘴 𝘨𝘳𝘢𝘤𝘪𝘢𝘴», que son otros caracteres
 * (las cursivas matemáticas de Unicode), y ningún patrón lo reconocía. NFKC los
 * pasa a sus letras de siempre y deja igual las tildes y los emojis.
 */
export function sinLetrasDeAdorno(texto: string): string {
  return /[^\u0000-\u024f\s]/.test(texto) ? texto.normalize('NFKC') : texto;
}

/**
 * La hora que nombra al principio («5:00 p.m está bien», «a las 5 pm sí»), en
 * minutos del día, o null. Sirve para no confirmar con eso una cita de OTRA
 * hora (12/11, (nombre): le llegaron dos recordatorios, de las 5 y de las 6).
 */
const HORA_AL_PRINCIPIO =
  /^(?:a\s+las?\s+)?(\d{1,2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?|de\s+la\s+(?:manana|tarde|noche))?(?=[\s,.!]|$)[\s,.!]*/;

export function horaQueNombra(texto: string | null | undefined): number | null {
  let t = sinLetrasDeAdorno(String(texto ?? ''))
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  for (let i = 0; i < 5; i += 1) t = t.replace(SALUDO_DE_ENTRADA, '');
  const m = t.match(HORA_AL_PRINCIPIO);
  if (!m || (!m[2] && !m[3])) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 23 || min > 59) return null;
  const tarde = m[3] ? /p|tarde|noche/.test(m[3]) : h >= 1 && h <= 7;
  if (tarde && h < 12) h += 12;
  if (m[3] && /a/.test(m[3][0]) && h === 12) h = 0;
  return h * 60 + min;
}

/**
 * ¿Contesta al recordatorio diciendo que SÍ viene?
 *
 * Pasó el 20/10: «Buenos días si dios quiere allí estaré» al recordatorio, y
 * el bot contestó «Buenas tardes, ¿en qué le puedo ayudar?» sin confirmar
 * nada. `pareceUnSiDeLaPersona` no lo veía: empieza por el saludo, y «allí
 * estaré» no es un «sí» de palabra.
 *
 * Es más ancho que `pareceUnSiDeLaPersona` A PROPÓSITO y solo sirve para
 * confirmar la cita del recordatorio: «allí estaré» no puede valer como «sí»
 * para cancelar o mover. Cualquier duda —una pregunta, un «pero», un «no
 * puedo», pedir otro día— y no es una confirmación.
 */
const SALUDO_DE_ENTRADA =
  /^(hola|ola|buen[oa]s?(\s+(dias|tardes|noches))?|como\s+esta[ns]?|que\s+tal|doctora|dra|doctor|senorita|senora|senor|gracias|muchas\s+gracias)[\s,.!:;]*/;
const NO_VIENE =
  /\bno\s*asist|\bno\s+(puedo|podre|podria|voy|ire|asistire|alcanzo|llego|creo|se(?!\s+preocup)|estoy\s+segur)|cancel|reagend|reprogram|\bmover|\bcambiar|\bcambio\b|apla[zs]|otro\s+dia|otra\s+hora|\bpero\b|\bmejor\b|\btarde\b|\bimposible\b/;
const VIENE =
  /asisto\b|\b(all[ií]|ah[ií]|alla|aca|aya)\s+(estare|estaremos|estere|estete|voy|vamos|llego|nos\s+vemos)\b|\b(asistire|asistiremos|ire|voy\s+a\s+(ir|asistir|estar)|cuente(n)?\s+conmigo|confirmo|confirmada|confirmado|estare\s+(puntual|alla|ahi|alli|presente|ahi)|nos\s+vemos|si\s+se[nñ]or(a)?|perfecto|de\s+acuerdo|claro\s+que\s+si|con\s+gusto|listo|dios\s+mediante|si\s+dios\s+quiere|con\s+(la\s+)?ayuda\s+de\s+dios|primero\s+dios|^manana\s+si\b(?!\s+se\s+puede)|si\s+seguro|ya\s+(bajo|voy|salgo|llego)|no\s+(se\s+)?preocupe(n)?|sin\s+novedad(es)?|sin\s+falta|sin\s+problemas?)\b/;

/*
 * «SIN NOVEDAD» (4/12, (nombre)): a «¿nos confirma si podrá asistir?» quiere
 * decir que todo sigue igual y viene. El bot le volvió a preguntar.
 */
/*
 * «AYA ESTARÉ», «AYA ESTETE», «CON LA AYUDA DE DIOS» (18/11, (nombre)): así
 * escribió dos veces que venía, y el bot le preguntó si venía y después le
 * contestó «¿en qué puedo ayudarle?».
 */
/**
 * «MEJOR SÍ VOY», «AL FINAL SÍ ASISTO» (6/11, (nombre)): había pedido moverla
 * y cambió de idea. El «mejor» de «mejor otro día» no es este: aquí va pegado
 * a que sí viene, y se deja como un «sí voy» para que lo vea `VIENE`.
 */
function sinElCambioDeIdea(t: string): string {
  return t.replace(/\b(mejor|al\s+final|finalmente|siempre)\s+(si\s+)?(voy|asisto|ire|llego|puedo\s+(ir|asistir))\b/g, 'si $3');
}

export function confirmaQueAsiste(texto: string | null | undefined): boolean {
  let t = sinElCambioDeIdea(
    sinLetrasDeAdorno(String(texto ?? ''))
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, ''),
  );
  if (!t || t.length > 140) return false;
  if (NO_VIENE.test(t) || OTRO_DIA_DICHO.test(t)) return false;
  /*
   * EL «¿CÓMO ESTÁ?» DEL SALUDO NO ES UNA PREGUNTA (3/11, (nombre) (nombre)): «Hola
   * Doctora como está? Si claro si voy» no confirmaba por el signo de
   * pregunta, y el bot le volvió a preguntar si venía. El saludo se quita
   * primero, con sus signos, y el signo se mira en lo que queda.
   */
  t = t.replace(/^[¿\s]+/, '');
  for (let i = 0; i < 5; i += 1) t = t.replace(SALUDO_DE_ENTRADA, '').replace(/^[¿?\s]+/, '');
  if (!t || /[?¿]/.test(t)) return false;
  /*
   * «5:00 P.M ESTÁ BIEN, MUCHAS GRACIAS» (12/11, (nombre)): la hora de su cita
   * delante del «está bien». Se quita para leer el sí; que sea la hora de la
   * cita lo mira quien confirma (ver `horaQueNombra`).
   */
  if (horaQueNombra(t) !== null) t = t.replace(HORA_AL_PRINCIPIO, '');
  if (!t) return false;
  return pareceUnSiDeLaPersona(t) || VIENE.test(t);
}

/*
 * «SÍ, PARA EL MIÉRCOLES» NO ES QUE VIENE A LA DE MAÑANA (3/11, (nombre)): pidió
 * pasar su cita del martes al miércoles, y su «Si para el miércoles» confirmó
 * la del martes. Nombrar otro día o una fecha es hablar de un cambio: eso lo
 * decide el modelo con la conversación delante, no este atajo.
 */
const OTRO_DIA_DICHO =
  /\bpara\s+(el|este|el\s+proximo|la\s+otra|el\s+otro)?\s*(lunes|martes|miercoles|jueves|viernes|sabado|domingo|semana|\d{1,2}\b)|\b(el|este|el\s+proximo)\s+(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b|\bpasado\s+manana\b/;

/**
 * ¿Dice que este WhatsApp NO es del paciente? (29/10, (nombre) S.)
 *
 * Al recordatorio de «(nombre)» le contestó «Este no es el celular de (nombre)»
 * y «yo no soy (nombre) ni nunca he tenido contacto con ustedes», y el bot le
 * siguió pidiendo el número correcto, si cancelaba la cita y su nombre. No es
 * un paciente: se le pide disculpas una vez y se avisa para que corrijan el
 * teléfono (ver `cerebro.service.ts`).
 *
 * «No es mi cita», «No conozco a la persona» (12/11): la cita la sacó alguien
 * con el número de un familiar, y el bot le preguntaba una y otra vez si la
 * cancelaba. Tampoco es su cita: lo mismo, disculpas y aviso al equipo.
 */
const NUMERO_EQUIVOCADO =
  /\b(numero\s+equivocad\w*|equivocad[oa]s?\s+de\s+numero|se\s+equivoca\w*\s+de\s+(numero|celular|persona)|(este|ese)\s+no\s+es\s+(el|mi)\s+(celular|numero|whatsapp|telefono)|no\s+es\s+el\s+(celular|numero|whatsapp|telefono)\s+de|yo\s+no\s+soy\s+(?!capaz\b|de\b|muy\b|tan\b|bien\b|la\s+que\b|el\s+que\b|quien\b)[a-z]{3,}|no\s+conozco\s+a\s+(ningun|ese|esa|esta|este|[a-z]{3,})|nunca\s+he\s+tenido\s+(ningun\s+)?contacto|no\s+soy\s+(el\s+|la\s+)?paciente|no\s+es\s+mi\s+cita|(esa|esta)\s+cita\s+no\s+es\s+mia|no\s+conozco\s+a\s+(la|esa|esta)\s+(persona|senora|senor|paciente|muchacha|muchacho)|no\s+se\s+quien\s+es\s+(esa|ese|la|el)\s+(persona|senora|senor|paciente))/;

export function diceQueEsNumeroEquivocado(texto: string | null | undefined): boolean {
  const t = String(texto ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return NUMERO_EQUIVOCADO.test(t);
}

/**
 * «PERDÓN, ESTE NÚMERO NO ERA» (14/12, (nombre)): le escribió al centro algo que
 * era para otro chat y se disculpó. El bot le contestó «dejaré de enviarle
 * mensajes», como si el número estuviera mal en la ficha. No es eso: él es el
 * paciente, solo se equivocó de chat.
 */
const SE_EQUIVOCO_DE_CHAT =
  /\b(este|ese)\s+(numero|chat|mensaje|whatsapp)\s+no\s+era\b|\bno\s+era\s+(para\s+)?(ustedes|aqui|aca|este\s+(numero|chat))\b|\bme\s+equivoque\s+de\s+(chat|numero|contacto|conversacion|persona)\b|\b(mensaje|eso)\s+no\s+era\s+para\s+(ustedes|aca|aqui|usted)\b|\bera\s+para\s+otr[oa]\s+(persona|numero|chat|contacto)\b/;

export function seEquivocoDeChat(texto: string | null | undefined): boolean {
  return SE_EQUIVOCO_DE_CHAT.test(normalizar(String(texto ?? '')));
}

/**
 * «LA CITA ME LA MOVIERON PARA LAS 5» (15/12, (nombre)). En el sistema seguía a
 * las 7:30; el bot le preguntó si confirmaba «a las 5», él dijo «sí» y le
 * confirmó la de las 7:30. Lo movieron fuera del sistema y él no tiene cómo
 * saberlo: eso lo tiene que mirar el equipo.
 */
const SE_LA_MOVIERON =
  /\b(me\s+la|me\s+lo|se\s+la|nos\s+la|la)\s+(movieron|cambiaron|pasaron|corrieron|reprogramaron|reagendaron|adelantaron|atrasaron)\b|\bme\s+(dijeron|informaron|avisaron|confirmaron)\s+que\s+(la\s+cita\s+)?(era|es|quedo|seria|estaba)\s+(a\s+las|para\s+las)\b/;

export function diceQueSeLaMovieron(texto: string | null | undefined): boolean {
  return SE_LA_MOVIERON.test(normalizar(String(texto ?? '')));
}

/** «Regálame el número de cuenta» (15/12, (nombre)): el bot dijo «no puedo proporcionar esa información». */
const PIDE_DATOS_DE_PAGO =
  /\b(numero|#)\s+de\s+(la\s+)?(cuenta|nequi|daviplata)\b|\bcuenta\s+(bancaria|de\s+ahorros|corriente|para\s+(consignar|transferir|pagar))\b|\b(a\s+)?(donde|que\s+cuenta)\s+(le\s+|les\s+)?(consigno|transfiero|deposito|giro)\b|\bdatos\s+(para|de)\s+(la\s+)?(transferencia|consignacion)\b|\b(la\s+)?(llave|cuenta)\s+(de\s+)?(nequi|daviplata|bre-?b)\b/;

export function pideDatosDePago(texto: string | null | undefined): boolean {
  return PIDE_DATOS_DE_PAGO.test(normalizar(String(texto ?? '')));
}

/** «¿Me puedes mandar los videos del progreso?» (14/12, (nombre)): el filtro tapó la respuesta. */
const PIDE_SUS_FOTOS =
  /\b(me|nos)\s+(puede[ns]?\s+|podria[ns]?\s+|puedes\s+|podrias\s+)?(mandar|enviar|pasar|compartir|regalar)\s+(los|las|mis|el|la|unos?|unas?)?\s*(videos?|fotos?|fotografias?|imagenes?)\b|\b(mand|envi|pas|compart|regal)(e|a|en|ame|eme|enme|anme|ele|ales)\s+(los|las|mis)\s+(videos?|fotos?|fotografias?)\b|\b(videos?|fotos?|fotografias?)\s+(del|de\s+mi|de\s+su|de\s+la)\s+(progreso|avance|evolucion|proceso|tratamiento|antes|sesion)\b/;

export function pideSusFotosOVideos(texto: string | null | undefined): boolean {
  return PIDE_SUS_FOTOS.test(normalizar(String(texto ?? '')));
}

/**
 * ¿Pide mover, cancelar o cambiar la cita? Lo contrario de confirmarla.
 *
 * Sirve para no tomar como confirmación un «sí» que contesta a OTRA cosa
 * (ver `elSiContestaAlRecordatorio`) y para la alarma de «Calidad del bot» que
 * busca citas confirmadas a quien había pedido moverlas.
 */
/*
 * «Aplasarla» con s (23/10, (nombre) (nombre)) y «pasarla para el sábado»
 * también son moverla: sin eso su «sí, por favor» al cambio se tomó como
 * «sí, voy» y la cita del sábado 24 quedó CONFIRMADA en vez de movida.
 */
const PIDE_MOVER =
  /\b(cancel\w*|reagend\w*|reprogram\w*|mover\w*|muev\w*|cambi(ar|arla|arme|o|e)\b|corr(er|erla|erlo|erme|ernos|amos|ala|anla)\b|apla[zs]\w*|pospon\w*|adelant(ar|arla|arlo|arme|arnos|amos|emos)\b|atras(ar|arla|arlo|emos)\b|pasar(la|lo)?\s+(para|al|a\s+el)\b|dej(ar|amos|emos)(la|lo)?\s+para\b|\b(la|lo)\s+(podemos|puede[ns]?|podria[ns]?)\s+(dejar|pasar|poner|correr)\b|otro\s+dia|otra\s+(hora|fecha)|no\s+(puedo|podre|podria|alcanzo|voy\s+a\s+poder|voy\s+a\s+alcanzar)|no\s+pude\s+(ir|asistir|llegar|venir)|(me\s+fue|me\s+es|me\s+queda|fue|es)\s+imposible)/;

export function pideMoverOCancelar(texto: string | null | undefined): boolean {
  const t = String(texto ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
  return PIDE_MOVER.test(t);
}

/**
 * DICE QUE LA CANCELA, con palabras: «la cancelo, gracias», «deseo
 * cancelarla», «sí, cancélela». Pasó el 27/10 ((nombre)): el bot le preguntó si
 * la movía o la cancelaba, ella contestó «La cancelo gracias», y el bot le pidió
 * confirmar DOS veces más hasta que escribió un «sí» suelto. Eso ya es un sí.
 * No cuenta si lo niega («no la cancele») ni si pregunta («¿la puedo cancelar?»).
 */
export function confirmaQueCancela(texto: string | null | undefined): boolean {
  const t = String(texto ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!t || t.length > 160 || /[?¿]/.test(t)) return false;
  if (/^\s*no\b|\bno\s+(la\s+|lo\s+|me\s+la\s+)?cancel|\bmejor\s+no\b|\bpero\b|\bmover|\breagend|\bcambi/.test(t)) return false;
  return /\b(la|lo|me\s+la)\s+cancel(o|a|e|en|amos)\b|\bcancel(ela|enla|ala|arla|amela|emela)\b|\b(deseo|quiero|prefiero|voy\s+a|vamos\s+a|mejor)\s+cancel\w*|\b(si|claro|listo|dale),?\s+(por\s+favor\s+)?cancel\w*|^cancel(ar|arla|ela|enla|ada|ado)?\b/.test(t);
}

/**
 * Dice CON PALABRAS que viene («allí estaré», «confirmo», «sí voy»), no un
 * «sí» suelto. Es lo único que vale para confirmar después de haber pedido
 * moverla: ahí un «sí, por favor» es a moverla.
 */
export function diceQueViene(texto: string | null | undefined): boolean {
  let t = sinElCambioDeIdea(
    String(texto ?? '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, ''),
  );
  if (!t || /[?¿]/.test(t) || NO_VIENE.test(t)) return false;
  for (let i = 0; i < 3; i += 1) t = t.replace(SALUDO_DE_ENTRADA, '');
  return VIENE_CON_PALABRAS.test(t);
}
/*
 * Como `VIENE`, sin los «sí» de cortesía («listo», «perfecto», «de acuerdo»,
 * «con gusto»): después de pedir moverla, «listo» contesta a eso.
 */
const VIENE_CON_PALABRAS =
  /\b(all[ií]|ah[ií]|alla|aca|aya)\s+(estare|estaremos|estere|estete|voy|vamos|llego|nos\s+vemos)\b|\b(asistire|asistiremos|ire|voy\s+a\s+(ir|asistir|estar)|cuente(n)?\s+conmigo|confirmo|estare\s+(puntual|alla|ahi|alli|presente)|nos\s+vemos|dios\s+mediante|si\s+dios\s+quiere|con\s+(la\s+)?ayuda\s+de\s+dios|si\s+(voy|asisto|llego|estare))\b/;

/** Los mensajes de cuando el bot falla (`respaldo` y `NO_ALCANCE` en cerebro, la disculpa de whatsapp.ts). */
const ES_UNA_DISCULPA_DEL_BOT = /tuve\s+un\s+problema\s+para\s+responderle|no\s+alcance\s+a\s+responderle|le\s+escribimos\s+por\s+aqui\s+en\s+cuanto/;

/** Una pregunta del bot que sí es sobre venir a la cita. */
const PREGUNTA_SI_VIENE = /confirm|asist|podra\s+(venir|ir|llegar)|contamos\s+con|l[oae]s?\s+esperamos|vendra|nos\s+acompana/;
/*
 * …salvo que pregunte por un CAMBIO: «¿Me confirma el cambio?», «le cambiaría su
 * cita… para el sábado 31» (23/10). Ahí «confirma» es confirmar el cambio, no
 * que viene, y el «sí» es a moverla.
 */
const PREGUNTA_POR_VENIR = /asist|podra\s+(venir|ir|llegar)|contamos\s+con|vendra|nos\s+acompana/;
const PREGUNTA_DE_CAMBIO =
  /\bcambi\w*|\bmov(er|emos|amos|ida|ido|erla|erlo|erle)\w*|\bmuev\w*|\bdej(ar|amos|emos|arla|arlo)\s+(su\s+cita\s+)?para\b|\breagend\w*|\breprogram\w*|\bcancel\w*|\bpas(e|o|ar|arla|arlo|aria)\s+(su\s+cita\s+)?(para|al)\b|\botro\s+dia|\botra\s+(hora|fecha)/;

/**
 * ¿El «sí» de ahora contesta AL RECORDATORIO, o a otra cosa?
 *
 * Pasó el 20/10 ((nombre)): al recordatorio contestó «para moverla», el bot
 * preguntó «¿Desea mover la cita del 21…?», él dijo «Si porfavor», y como
 * había un recordatorio esperando, ese «sí» se tomó como «sí, voy» y la cita
 * quedó CONFIRMADA. El «sí» era para moverla.
 *
 * No contesta al recordatorio si en esta conversación ya pidió moverla o
 * cancelarla, ni si lo último que preguntó el bot es otra cosa que si viene.
 */
export function elSiContestaAlRecordatorio(
  historial: ReadonlyArray<{ de: 'persona' | 'bot'; texto: string }> | null | undefined,
  /**
   * Lo que acaba de escribir. Con él, quien pidió moverla y luego dice CON
   * PALABRAS que al final sí viene (6/11, (nombre): «mejor voy hoy») confirma,
   * si lo último del bot fue preguntarle si viene o decirle que lo esperan.
   */
  texto?: string | null,
): boolean {
  const turnos = historial ?? [];
  const ultimo = [...turnos].reverse().find((t) => t.de === 'bot');
  const t = (ultimo?.texto ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
  const preguntaba = /[?¿]/.test(t) || /\bsi\s+(quiere|gusta|desea|le\s+parece)\b/.test(t);
  if (turnos.some((x) => x.de === 'persona' && pideMoverOCancelar(x.texto))) {
    if (!ultimo || !texto || pideMoverOCancelar(texto)) return false;
    /*
     * Si el bot ya le dijo «lo esperamos hoy» sin preguntar nada, un «sí,
     * gracias» es a eso (6/11, (nombre): el bot le volvió a ofrecer moverla).
     */
    if (!preguntaba && /\bl[oae]s?\s+esperamos\b/.test(t)) return true;
    return diceQueViene(texto) && PREGUNTA_POR_VENIR.test(t);
  }
  if (!ultimo) return true;
  /*
   * «OK» A LA DISCULPA DEL BOT NO ES «SÍ, VOY» (14/11, (nombre)): el bot falló, le
   * dijo «no alcancé a responderle bien… le escribimos por aquí», ella contestó
   * «Ok», y ese «Ok» confirmó su cita de enero. Contestaba a la disculpa.
   */
  if (ES_UNA_DISCULPA_DEL_BOT.test(t)) return false;
  /*
   * «SÍ POR FAVOR» AL CAMBIO, CON OTRA RESPUESTA EN MEDIO (17/12, (nombre)): el bot
   * le preguntó «¿le muevo su cita para el lunes 18 de enero?», ella preguntó
   * otra cosa, el bot la contestó sin preguntar nada, y su «si por favor»
   * confirmó la cita de mañana en vez de moverla. Si la pregunta de antes fue la
   * de un cambio, el «sí» es al cambio.
   */
  if (!preguntaba) {
    const bots = turnos.filter((x) => x.de === 'bot');
    const anterior = (bots[bots.length - 2]?.texto ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (/[?¿]/.test(anterior) && PREGUNTA_DE_CAMBIO.test(anterior) && !PREGUNTA_POR_VENIR.test(anterior)) return false;
    return true;
  }
  /*
   * Si pregunta por VENIR («confirmar si podrá asistir… o reagendarla», el
   * recordatorio de siempre), un «sí» es que viene aunque ofrezca moverla. Un
   * «confirma» a secas solo cuenta si no es el de un cambio.
   */
  if (PREGUNTA_POR_VENIR.test(t)) return true;
  return PREGUNTA_SI_VIENE.test(t) && !PREGUNTA_DE_CAMBIO.test(t);
}

/* ------------------------------------------------------------------ *
 * El saludo de la hora que es
 * ------------------------------------------------------------------ */

/**
 * «Buenas tardes» a las cinco de la mañana, visto en producción. El modelo no
 * sabe qué hora es en Pasto y saluda a ojo. Se corrige a la salida, con la
 * hora de la clínica: de 5 a 12 «buenos días», de 12 a 19 «buenas tardes»,
 * y el resto «buenas noches». Se respeta la mayúscula del original.
 */
const SALUDO_DE_HORA = /\b(buen[oa]s)\s+(d[ií]as|tardes|noches)\b/gi;

/**
 * «Hola, buen día» a las 11:56 p. m. (20/12, primera prueba de Clinilaser): el
 * saludo en singular se escapaba del de arriba. Solo se corrige cuando ABRE el
 * mensaje, sola o detrás de «Hola»: el «Que tenga un buen día» de las
 * despedidas es un deseo, no un saludo, y se deja quieto.
 */
const BUEN_DIA_AL_SALUDAR = /^(\s*¡?(?:hola)?[,!.]?\s*)(buen\s+d[ií]a)\b/i;

export function conElSaludoDeLaHora(texto: string, hora: number): string {
  const correcto =
    /* Desde las 6 p. m. ya es «buenas noches» en Pasto (5/12, J C.: «bns noches» a las 6:24 y el bot «buenas tardes»). */
    hora >= 5 && hora < 12 ? 'buenos días' : hora >= 12 && hora < 18 ? 'buenas tardes' : 'buenas noches';
  const conMayuscula = (original: string) =>
    original.charAt(0) === original.charAt(0).toUpperCase()
      ? correcto.charAt(0).toUpperCase() + correcto.slice(1)
      : correcto;
  return texto
    .replace(BUEN_DIA_AL_SALUDAR, (_entero, antes: string, saludo: string) =>
      hora >= 5 && hora < 12 ? antes + saludo : antes + conMayuscula(saludo),
    )
    .replace(SALUDO_DE_HORA, (entero) => conMayuscula(entero));
}
