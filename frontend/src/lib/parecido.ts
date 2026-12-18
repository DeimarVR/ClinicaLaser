/**
 * Encontrar a una persona por un nombre escrito a la carrera.
 *
 * Quien escribe en el chat está con un paciente delante o con el teléfono en la
 * oreja. Escribe «juan moncay» sin la o, «maria» sin tilde, «muñoz» con n, o el
 * apellido primero. Una búsqueda que exige el nombre exacto le contesta «no
 * está» a alguien que sí está, y entonces se crea una ficha repetida — que es
 * el peor resultado posible, porque parte el historial del paciente en dos.
 *
 * Esto NO sustituye a la consulta a la base: la base trae candidatos y esto los
 * ordena y descarta los que no se parecen lo suficiente.
 *
 * DÓNDE ESTÁ EL PELIGRO. Quien llama a esto (`Asistente.tsx`) enlaza la cita
 * SIN preguntar cuando sobrevive un candidato, y pregunta cuándo sobreviven
 * dos o más. O sea que:
 *  - no encontrar a nadie cuesta que haya que escribir el nombre a mano, que es
 *    lo que pasaba antes de esto;
 *  - devolver a dos cuesta una pregunta en el chat;
 *  - devolver a UNO equivocado agenda la cita en la ficha de otra persona, y no
 *    se descubre hasta que uno llega y el otro no.
 * Por eso, cada vez que hay que elegir entre encontrar más y equivocarse menos,
 * aquí se elige equivocarse menos, y queda escrito por qué al lado de la regla.
 */

/** Sin tildes, sin eñe, en minúsculas y sin signos. */
export function aplanar(texto: string): string {
  // El nombre llega de una acción que armó el intérprete o un modelo, y de ahí
  // puede salir un null o un número. Reventar aquí tumba el chat entero, así
  // que lo que no es texto se trata como texto vacío.
  if (typeof texto !== 'string') return '';

  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Las palabras que cuentan de un nombre.
 *
 * Se van los números: en el chat se pega la cédula o la hora junto al nombre
 * («juan moncayo 1032…»), y un número nunca ayuda ni estorba para saber de
 * quién se habla.
 */
function enPalabras(texto: string): string[] {
  return aplanar(texto)
    .split(' ')
    .filter((palabra) => palabra.length > 0 && !/^[0-9]+$/.test(palabra));
}

/**
 * Cuántos cambios de una sola letra separan dos palabras, contando el cambio de
 * sitio de dos letras seguidas como UNO.
 *
 * Es la distancia de edición de toda la vida más la transposición
 * (Damerau-Levenshtein restringida). La transposición hace falta porque el
 * dedazo de verdad en un mostrador es justo ese: los dedos llegan en otro orden
 * («jaun» por «juan», «mocnayo» por «moncayo», «marai» por «maria»). Contándolo
 * como dos errores habría que dar un presupuesto de dos errores a palabras de
 * cuatro letras — y con dos errores en cuatro letras «luis» pasa por «lucia» y
 * «wang» por «ana», que son otras personas.
 *
 * `tope` es el presupuesto de quien pregunta: en cuanto se sabe que la
 * distancia lo pasa se devuelve `tope + 1` y se deja de calcular. Eso es lo que
 * evita llenar una tabla de doscientas mil celdas cuando alguien pega media
 * historia clínica en la casilla del nombre.
 */
export function distancia(a: string, b: string, tope: number): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  // Solo la diferencia de largo ya cuesta esa cantidad de inserciones.
  if (Math.abs(a.length - b.length) > tope) return tope + 1;

  let dosAntes: number[] = [];
  let antes = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 1; i <= a.length; i += 1) {
    const actual = [i];
    let menorDeLaFila = i;
    for (let j = 1; j <= b.length; j += 1) {
      const coste = a[i - 1] === b[j - 1] ? 0 : 1;
      let valor = Math.min(actual[j - 1] + 1, antes[j] + 1, antes[j - 1] + coste);
      // Dos letras seguidas cambiadas de sitio: un solo error.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        valor = Math.min(valor, dosAntes[j - 2] + 1);
      }
      actual[j] = valor;
      if (valor < menorDeLaFila) menorDeLaFila = valor;
    }
    // Ninguna fila siguiente puede bajar de lo mejor de esta: si toda la fila
    // ya pasó el tope, la respuesta es «más que el tope» y no hace falta seguir.
    if (menorDeLaFila > tope) return tope + 1;
    dosAntes = antes;
    antes = actual;
  }

  return antes[b.length];
}

/** Lo escrito es esa palabra. */
const EXACTA = 1;
/** Lo escrito es esa palabra a medias o con un dedazo. */
const PARECIDA = 0.8;
/**
 * Lo escrito es solo la inicial de esa palabra: «d» por «(nombre)».
 *
 * El número no se usa para nada —una inicial nunca suma a la nota, ver
 * `parecido`— y solo hace falta que sea mayor que cero para marcar que esa
 * palabra de la ficha ya tiene dueño.
 */
const INICIAL = 0.5;

/**
 * Qué tan bien una palabra escrita a la carrera corresponde a otra de la ficha.
 *
 * Devuelve 0 cuando no corresponde. Las reglas están en orden de confianza y la
 * primera que acierta manda.
 */
function nota(escrita: string, real: string): number {
  if (escrita === real) return EXACTA;

  /*
   * 1) Lo escrito es el PRINCIPIO de lo de la ficha: «moncay» de «moncayo»,
   *    «roser» de «rosero», «benavide» de «benavides». Es el caso del día a
   *    día: se come la última letra, o abrevia.
   *
   *    Se exigen CUATRO letras. Con menos, el prefijo le pone un 0,8 a media
   *    clínica y cualquiera de esos puede quedarse solo en la lista — y el que
   *    se queda solo se agenda sin preguntar. Así devolvía «ma» a (nombre), «ne» a
   *    Nelly y «ben» a (nombre). Tres letras tampoco alcanzan aunque falte
   *    poco: con Nelly (nombre) y (nombre) (nombre) en la base, «nel» se iba derecho a
   *    Nelly, que es la cita en la ficha equivocada de toda la vida. Cuatro
   *    letras seguidas bien escritas ya son una decisión de quien escribe.
   */
  if (escrita.length >= 4 && real.startsWith(escrita)) return PARECIDA;

  /*
   * 2) Lo escrito está DENTRO: «cayo» de «moncayo», cuando se come el
   *    principio. Mínimo cuatro letras: con menos, «oz» encontraba a (nombre),
   *    «os» a (nombre) y una «ñ» sola (que aplana a «n») devolvía a cinco fichas,
   *    porque casi todo nombre lleva una n por dentro.
   *
   *    Ojo con el sentido: aquí NO se mira si la ficha está dentro de lo
   *    escrito. Eso hacía que «josefina» encontrara a (nombre) y «lilian» a Li;
   *    escribir más letras de las que tiene la ficha no es comerse una letra,
   *    es otro nombre. Si de verdad es un dedazo con una letra de más, lo coge
   *    la regla 3.
   */
  if (escrita.length >= 4 && real.includes(escrita)) return PARECIDA;

  /*
   * 3) Dedazo: una letra cambiada, una de más, una de menos, o dos cambiadas de
   *    sitio.
   *
   *    Presupuesto: UN error hasta siete letras, DOS desde ocho. Antes era
   *    «uno cada cuatro letras», que daba dos errores a cualquier palabra de
   *    cuatro a siete — y con dos errores ahí dentro «luis» es «lucia»,
   *    «juana» es «ana», «rosario» es «rosero», «moncada» es «moncayo» y
   *    «wang» es «ana». Son apellidos distintos de personas distintas, y cada
   *    uno de esos era una cita en la ficha equivocada.
   *
   *    Las palabras de menos de cuatro letras no admiten ningún error, porque
   *    «ana» y «ane» son dos nombres y no un dedazo.
   */
  if (escrita.length >= 4) {
    const tope = escrita.length >= 8 ? 2 : 1;
    /*
     * Y en una palabra corta, el error no puede ser una letra de MÁS. Escribir
     * más letras de las que tiene la ficha no es comerse una letra: «juana» no
     * es «juan», «luisa» no es «luis», «anna» no es «ana» — son otras personas,
     * y con una sola ficha de (nombre) en la base «juana» se quedaba solo en la
     * lista y se agendaba sin preguntar. Al revés sí vale («muoz» por «munoz»),
     * que es el caso de todos los días. Desde seis letras se admiten las dos
     * cosas, porque ahí una letra de más ya es casi siempre un dedazo
     * («nellly», «moncayoo») y no otro apellido.
     */
    const cabeUnaDeMas = escrita.length >= 6 || escrita.length <= real.length;
    if (cabeUnaDeMas && distancia(escrita, real, tope) <= tope) return PARECIDA;
  }

  // 4) La inicial: «juan d» por «(nombre) (nombre)». Ver INICIAL.
  if (escrita.length <= 2 && real.startsWith(escrita)) return INICIAL;

  return 0;
}

export interface ConNombre {
  fullName: string;
}

/**
 * Palabras que están en un nombre pero no dicen de quién es.
 *
 * «(nombre) de la Cruz» lleva un «de» y un «la» que son de todo el mundo. Sin esto,
 * escribir «la» —o «lá», que aplana igual— acertaba una palabra entera de esa
 * ficha, daba nota de sobra y la enlazaba sola, sin preguntar. Siguen contando
 * para la cobertura (escribir «ana de la cruz» completo tiene que valer más que
 * «ana cruz»), pero la nota tiene que venir de alguna palabra que sí señale a
 * una persona.
 */
const PALABRAS_DE_TODOS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'da', 'do']);

interface Comparacion {
  /** De 0 a 1: cuánto de lo escrito está en este nombre. */
  punto: number;
  /** De 0 a 1: cuánto de este nombre quedó cubierto. Solo desempata. */
  cobertura: number;
}

/**
 * Compara un nombre escrito con el de una ficha.
 *
 * Se mira palabra por palabra y en cualquier orden: «moncayo juan» tiene que
 * valer lo mismo que «juan moncayo», porque media clínica apunta los apellidos
 * primero. Cada palabra escrita busca su pareja entre las de la ficha; una
 * pareja exacta vale más que una por parecido, para que cuando haya dos
 * candidatos gane el que está bien escrito.
 */
function comparar(escrito: string, real: string): Comparacion {
  const nada = { punto: 0, cobertura: 0 };
  const palabras = enPalabras(escrito);
  const suyas = enPalabras(real);
  if (!palabras.length || !suyas.length) return nada;

  let puntos = 0;
  let contadas = 0;
  let identifica = false;
  const usadas = new Set<number>();

  for (const palabra of palabras) {
    let mejor = 0;
    let dondeMejor = -1;
    for (let i = 0; i < suyas.length; i += 1) {
      if (usadas.has(i)) continue;
      const valor = nota(palabra, suyas[i]);
      if (valor > mejor) {
        mejor = valor;
        dondeMejor = i;
      }
      if (mejor === EXACTA) break; // Mejor que una pareja exacta no hay nada.
    }
    if (dondeMejor >= 0) usadas.add(dondeMejor);

    /*
     * Una palabra de una o dos letras que no es exactamente igual a una de la
     * ficha no suma ni resta: solo AYUDA, nunca estorba.
     *
     * Dos motivos, y los dos son fallos que se vieron:
     *  - Ruido del recorte de la frase: en «agéndame a juan moncayo el día 9»
     *    quedan «el» y «a» pegados al nombre. Contándolos como fallo, un nombre
     *    perfectamente escrito se caía por debajo del umbral.
     *  - Una inicial suelta no puede valer como media palabra. Si valiera,
     *    escribir «ana l» daría MENOS nota que «ana» —una letra de más bajando
     *    la nota— y «(nombre) (nombre)» acabaría por encima de «(nombre) (nombre)» justo cuando
     *    se escribió la L de (nombre). Así no: la inicial que acierta solo cuenta
     *    para la cobertura, que es el desempate, y deja a (nombre) (nombre) arriba.
     * Dos letras EXACTAS sí cuentan: hay fichas que se llaman «Li», y
     * «de la cruz» son dos palabras de dos letras de un apellido de verdad.
     */
    if (palabra.length <= 2 && mejor !== EXACTA) continue;

    puntos += mejor;
    contadas += 1;
    if (mejor > 0 && !PALABRAS_DE_TODOS.has(palabra)) identifica = true;
  }

  // Sin una sola palabra que señale a alguien no hay a quién señalar.
  if (!contadas || !identifica) return nada;

  return { punto: puntos / contadas, cobertura: usadas.size / suyas.length };
}

/**
 * Qué tanto se parece un nombre escrito al de una ficha, de 0 a 1.
 *
 * La nota contesta UNA sola pregunta: cuánto de lo que escribí está en este
 * nombre. Nada más. Que la ficha tenga además otras palabras no baja la nota,
 * que es lo que permite encontrar a alguien escribiendo solo el apellido.
 *
 * Por eso la nota sale de dividir entre las palabras ESCRITAS y no entre las de
 * la ficha, y por eso lo de cuánto del nombre quedó cubierto se mira aparte, al
 * ordenar, y nunca aquí: mezclarlo con la nota le daba ventaja a los nombres
 * cortos y hundía a los largos. Medido: con «juanudavid mncayo munoz» (dos
 * dedazos y un espacio comido) «la doctora (nombre) (nombre)» sacaba 0,607 y el dueño
 * de verdad del nombre, «(nombre) (nombre) (nombre) (nombre)», 0,590 — o sea que la ficha
 * equivocada pasaba el umbral, la buena no, y el chat enlazaba la cita a
 * la doctora sin preguntar. Con la nota limpia los dos empatan en 0,667, los dos
 * sobreviven y el chat pregunta, que es lo correcto cuando no se sabe.
 */
export function parecido(escrito: string, real: string): number {
  return comparar(escrito, real).punto;
}

/**
 * Ordena a los candidatos por parecido y deja fuera a los que no llegan.
 *
 * El umbral de 0,6 está en el hueco que hay entre las dos cosas, y con la nota
 * limpia el hueco se ve a simple vista porque son fracciones de las palabras
 * escritas:
 *  - lo que SÍ hay que encontrar está en 0,667 o más: una palabra a medias o
 *    con un dedazo («moncay», «mocnayo», «benavide», «benavidez») vale 0,8; dos
 *    de tres palabras («juan moncayo el día 9», donde «día» es basura del
 *    recorte) 0,667; «juan moncay» 0,9; un nombre entero 1;
 *  - lo que NO hay que encontrar está en 0,5 o menos: compartir solo el
 *    apellido («nelly muñoz» contra (nombre) (nombre)) da 0,5, compartir solo el nombre
 *    de pila («ana muñoz» contra (nombre) (nombre) (nombre)) 0,5, una inicial suelta 0,
 *    un nombre que no está 0.
 * O sea que 0,6 no es un número a ojo: es el único hueco que hay entre 0,5 y
 * 0,667. Bajarlo a 0,5 mete a los dos (nombre) en cada búsqueda del otro, que es
 * exactamente el error que no se puede cometer.
 */
export function ordenarPorParecido<T extends ConNombre>(
  escrito: string,
  candidatos: T[],
  minimo = 0.6,
): T[] {
  const notas = candidatos.map((candidato) => ({
    candidato,
    ...comparar(escrito, candidato.fullName),
  }));

  /*
   * Segundo filtro, este relativo al mejor de la lista.
   *
   * El umbral solo mira cada ficha por separado, y así «(nombre) (nombre) (nombre)»
   * escrito completo y bien sobrevivía junto a «(nombre) (nombre) (nombre)»: dos
   * palabras de tres aciertan, que da 0,67 y pasa de 0,6. Lo mismo «la doctora
   * (nombre) (nombre)» con «(nombre) (nombre) (nombre) (nombre)», o «Maria Benavidez Lopez»
   * con «(nombre) (nombre) (nombre)». Son personas distintas, a las que les falta una
   * palabra ENTERA, y al lado hay una ficha que acierta en todas.
   *
   * Entonces: quien se queda a más de un cuarto de punto del mejor no es un
   * candidato, es ruido. El cuarto de punto sale de medir el hueco con los
   * nombres de la clínica: a quien hay que seguir ofreciendo se queda a 0,2 del
   * mejor («(nombre) Pena» contra «(nombre) Peña», «luis» entre (nombre) y (nombre),
   * «benavides» entre los (nombre) y el Benavidez: todos 1 contra 0,8), y a
   * quien le falta una palabra entera se queda a 0,33 (1 contra 0,667). Entre
   * 0,2 y 0,33 solo cabe un número, y es 0,25.
   *
   * Esto NO baja el listón: solo quita de la lista a los que ya estaban peor,
   * así que no puede aparecer nadie que no pasara el umbral. Lo que sí hace es
   * que un nombre escrito completo y bien enlace de una, que es el caso más
   * común de todos.
   *
   * Con `minimo` en 0 quien llama pidió SOLO ordenar —ya tiene su lista de la
   * base y la quiere entera—, y ahí no se descarta a nadie.
   */
  const MARGEN = 0.25;
  const mejor = notas.reduce((alto, { punto }) => Math.max(alto, punto), 0);
  const piso = minimo > 0 ? Math.max(minimo, mejor - MARGEN) : minimo;

  return notas
    .filter(({ punto }) => punto >= piso)
    /*
     * A igual nota manda la cobertura: con «muñoz» a secas, «(nombre) (nombre)» y
     * «Nelly (nombre)» van antes que «(nombre) (nombre) (nombre) (nombre)», donde ese
     * apellido es una cuarta parte del nombre; y con «ana l», «(nombre) (nombre)» va
     * antes que «(nombre) (nombre)». Las dos siguen en la lista: el chat pregunta,
     * porque desempatar no es decidir.
     */
    .sort((a, b) => b.punto - a.punto || b.cobertura - a.cobertura)
    .map(({ candidato }) => candidato);
}
