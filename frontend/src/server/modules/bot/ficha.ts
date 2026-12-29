import { ensayo } from './ensayo';
import { z } from 'zod';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { tokenDeEnlace } from '@/server/lib/tokens';
import {
  buscarFichas,
  elNombreEncaja,
  cedulaEncaja,
  fichaPorCedula,
  fichaPorTelefono,
  fichaQueYaTiene,
  soloDigitos,
  puedeSerSuNombre,
  telefonoONada,
  terminacionDeLaCedula,
  type FichaEncontrada,
} from '../patients/busqueda.service';

const log = createLogger('bot-ficha');

/**
 * IDENTIFICAR AL PACIENTE QUE ESCRIBE, y registrarlo si no está.
 *
 * ------------------------------------------------------------------------
 * El fallo que esto cierra, dicho como lo dijo el dueño
 * ------------------------------------------------------------------------
 *
 * «La idea es que recepción no toque nada si la idea es que el bot pueda
 * detectar el paciente y si no lo encuentra pregunte como primera vez.»
 *
 * Hasta ahora el bot agendaba con `contactName` y `contactPhone` y nada más: la
 * cita quedaba suelta, sin `patientId`, y en `/admin/citas` era una fila sin
 * «Ver ficha», con el nombre tal como lo tecleó alguien por WhatsApp. Es
 * exactamente el mismo fallo que se acababa de arreglar en el panel —ver
 * `src/lib/pacienteDeLaCita.ts`—, con la diferencia de que aquí no hay nadie
 * mirando: el bot es el único que puede ligar la cita a la ficha, y si no lo
 * hace, no lo hace nadie.
 *
 * ------------------------------------------------------------------------
 * Por qué este archivo está separado de `herramientas.ts`
 * ------------------------------------------------------------------------
 *
 * Porque aquí vive lo que se puede DECIDIR sin hablar con el modelo: a qué
 * ficha corresponde lo que dijo la persona, qué se le puede contestar y qué no.
 * Eso es lo que hay que poder probar sin un doble de Groq de por medio, y es
 * también lo que no puede depender de que el modelo pase bien un argumento.
 *
 * ------------------------------------------------------------------------
 * LA REGLA QUE MANDA SOBRE TODAS: lo que NO sale de aquí hacia el modelo
 * ------------------------------------------------------------------------
 *
 * De este archivo NUNCA sale hacia el modelo:
 *
 *   · la cédula completa de nadie. Solo los cuatro últimos dígitos, y solo de
 *     la ficha que la propia persona está confirmando.
 *   · el nombre de ningún OTRO paciente. Cuando hay varios parecidos no se
 *     devuelve ni uno: se devuelve «hay varios» y la orden de pedir la cédula.
 *   · ningún correo, ningún teléfono guardado, ningún id de ficha.
 *
 * Eso no es una capa más de filtro: es que el dato no llega. Un modelo no puede
 * filtrar lo que nunca le dieron, y es la única garantía que no depende de que
 * el modelo se porte bien. El filtro de salida (`politica.ts`) sigue detrás por
 * si el modelo se inventa una cédula o la persona le escribe la suya y él la
 * repite.
 */

/* ------------------------------------------------------------------ *
 * El nombre con el que se le habla
 * ------------------------------------------------------------------ */

/**
 * «juan david moncayo muñoz» → «(nombre) (nombre)». Y «ana rosero» → «(nombre)».
 *
 * Esto es lo que el bot dice en voz alta cuando confirma, así que hay dos cosas
 * que resolver a la vez y tiran para lados distintos.
 *
 * SONAR A PERSONA. Las fichas están escritas en minúsculas tal como se teclean
 * en el mostrador, y un bot que contesta «¿eres juan david?» se lee como un
 * volcado de la base. Se capitaliza cada palabra.
 *
 * NO REGALAR EL APELLIDO. Quien escribe puede ser cualquiera: el teléfono de la
 * casa, un hijo, alguien que se equivocó de número. Si el bot le contesta el
 * nombre completo con los dos apellidos, le acaba de dar el apellido de un
 * tercero a cambio de haber acertado un nombre de pila. Así que el segundo
 * nombre solo se añade cuando el nombre guardado tiene CUATRO palabras o más,
 * que es la forma colombiana completa —dos nombres y dos apellidos— y la única
 * en la que la segunda palabra es seguro otro nombre de pila y no un apellido.
 *
 *   «juan david moncayo muñoz» (4) → «(nombre) (nombre)»   ← el ejemplo del dueño
 *   «maria jose rosero»       (3) → «(nombre)»
 *   «ana rosero»              (2) → «(nombre)»
 *
 * Con tres palabras se pierde el «(nombre)» de «(nombre) (nombre)», y es un precio que se
 * paga a gusto: equivocarse por lo corto deja al bot llamándola (nombre), y
 * equivocarse por lo largo deja al bot diciéndole el apellido de otra persona a
 * un desconocido.
 */
export function nombreParaHablar(nombreCompleto: string): string {
  const palabras = String(nombreCompleto ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!palabras.length) return '';
  const cuantas = palabras.length >= 4 ? 2 : 1;
  return palabras.slice(0, cuantas).map(conMayuscula).join(' ');
}

function conMayuscula(palabra: string): string {
  if (!palabra) return palabra;
  return palabra[0].toLocaleUpperCase('es-CO') + palabra.slice(1);
}

/* ------------------------------------------------------------------ *
 * Qué se encontró
 * ------------------------------------------------------------------ */

/**
 * El resultado de buscar la ficha de quien escribe.
 *
 * Son cinco desenlaces y cada uno tiene una conducta distinta decidida por el
 * dueño. Van como un tipo cerrado y no como «la ficha o null» justamente por
 * eso: «no encontré ninguna» y «encontré tres» llevan al bot a hacer cosas
 * opuestas —registrar a alguien nuevo o pedir la cédula— y confundirlas es
 * crear una ficha duplicada de un paciente que ya existe.
 */
export type Desenlace =
  /** Una sola, y es ella. Se confirma con la cédula tapada. */
  | { tipo: 'una'; ficha: FichaEncontrada; porQue: 'cedula' | 'telefono' | 'nombre' }
  /** Varias parecidas. NO se escala: se pide la cédula y se desempata. */
  | { tipo: 'varias'; cuantas: number }
  /** Se pidió la cédula, la dio, y aun así no se distingue. Ahora sí se escala. */
  | { tipo: 'no-desempata'; cuantas: number }
  /** Hay una cédula pero no el nombre, y sin nombre no se puede decidir nada. */
  | { tipo: 'falta-nombre' }
  /** Ninguna. Es primera vez: se registra. */
  | { tipo: 'ninguna' };

export interface LoQueDijo {
  /** El nombre tal como lo escribió, entero o un trozo. */
  nombre?: string;
  /** La cédula, si la dio. Se usa para desempatar, nunca se repite entera. */
  cedula?: string;
  /** Un teléfono que ESCRIBIÓ. No es el del canal. */
  telefono?: string;
}

/**
 * ¿De quién es esta conversación?
 *
 * ------------------------------------------------------------------------
 * El orden de las pistas, de la más fuerte a la más débil
 * ------------------------------------------------------------------------
 *
 *   1. LA CÉDULA que la persona acaba de escribir. Es el dato con el que la
 *      clínica distingue a dos pacientes que se llaman igual, y nadie teclea la
 *      cédula de otro por casualidad.
 *
 *   2. UN TELÉFONO que escribió. Lo mismo, más flojo: un número se comparte.
 *
 *   3. EL NOMBRE, palabra por palabra y sin tildes. Es lo que la persona está
 *      afirmando, así que manda sobre lo que podamos deducir nosotros.
 *
 *   4. EL TELÉFONO DEL CANAL, el que manda Meta verificado. Va al final y no al
 *      principio a propósito: es la pista más fiable sobre el APARATO y la menos
 *      fiable sobre la PERSONA. El teléfono de la casa lo usan la mamá, la hija
 *      y el nieto, y mirarlo primero haría que el bot le contestara «¿eres
 *      Rosa?» a quien dijo llamarse (nombre). Pero sirve para dos cosas de verdad:
 *      desempatar entre homónimos y encontrar la ficha de quien se presenta con
 *      un diminutivo que no está escrito en ninguna parte («soy (nombre)» cuando
 *      la ficha dice «juan david moncayo muñoz»).
 *
 * Y lo que NUNCA hace: dar por buena una ficha sin que la persona lo confirme.
 * Lo que devuelve «una» es una CANDIDATA; quien llama la confirma con la cédula
 * tapada antes de agendarle nada.
 */
export async function buscarLaFicha(
  dijo: LoQueDijo,
  telefonoDelCanal?: string,
): Promise<Desenlace> {
  const cedula = soloDigitos(dijo.cedula ?? '');
  const nombre = (dijo.nombre ?? '').trim();
  const dioUnDatoParaDesempatar = Boolean(cedula.length >= 4 || dijo.telefono);

  /*
   * 1. La cédula ENTERA, exacta. Una terminación no entra aquí: con cuatro
   * dígitos no se identifica a nadie, solo se descarta (ver `fichaPorCedula`).
   */
  if (cedula.length >= 6) {
    const porCedula = await fichaPorCedula(cedula);
    if (porCedula) return { tipo: 'una', ficha: porCedula, porQue: 'cedula' };
  }

  /* En el ensayo, quien ya se registró en él. */
  const deEnsayo = ensayo()?.fichas.find((f) => nombre && elNombreEncaja(nombre, f.fullName));
  if (deEnsayo) return { tipo: 'una', ficha: deEnsayo, porQue: 'nombre' };

  // 2. Un teléfono que escribió.
  if (dijo.telefono) {
    const porTelefono = await fichaPorTelefono(dijo.telefono);
    if (porTelefono) return { tipo: 'una', ficha: porTelefono, porQue: 'telefono' };
  }

  /*
   * Sin nombre y con una cédula que no encontró nada, no se decide NADA.
   *
   * Tentación: decir «ninguna» y registrarlo como primera vez. Sería el peor
   * error posible de este archivo, porque pasa justo en el peor momento: el bot
   * encontró tres homónimos, le pidió la cédula para desempatar, la persona la
   * escribió sola («1085312187») y el modelo vuelve a llamar solo con ese dato.
   * Si eso se leyera como «no existe», el bot crearía una ficha nueva del
   * paciente que acabamos de encontrar tres veces. Se pide el nombre y ya está.
   */
  if (!nombre) return { tipo: 'falta-nombre' };

  // 3. El nombre.
  const porNombre = (await buscarFichas(nombre)).filter((f) => laCedulaCuadra(f, cedula));

  if (porNombre.length === 1) return { tipo: 'una', ficha: porNombre[0], porQue: 'nombre' };

  if (porNombre.length > 1) {
    /*
     * El teléfono del canal desempata entre homónimos, y es la razón de que
     * «recepción no toque nada» en el caso más corriente: dos (nombre) (nombre) en la
     * base, uno de ellos escribiendo desde el número que tiene guardado.
     */
    const normalizado = telefonoONada(telefonoDelCanal);
    const elDelCanal = normalizado ? porNombre.filter((f) => f.phone === normalizado) : [];
    if (elDelCanal.length === 1) return { tipo: 'una', ficha: elDelCanal[0], porQue: 'telefono' };

    /*
     * Si ya había dado la cédula o un teléfono y seguimos con varios, se acabó
     * lo que el bot puede hacer: ahí SÍ se escala, que es lo que pidió el dueño.
     * Sin ese dato todavía no: se le pide y se vuelve a intentar.
     */
    return dioUnDatoParaDesempatar
      ? { tipo: 'no-desempata', cuantas: porNombre.length }
      : { tipo: 'varias', cuantas: porNombre.length };
  }

  /*
   * 4. El nombre no encontró nada. Antes de darla por nueva, el teléfono del
   * canal: es el caso del diminutivo («soy (nombre)») y el de quien escribe el
   * nombre con una errata. La ficha que salga se confirma igual que las demás,
   * así que una coincidencia mala se cae en la confirmación y no en la cita.
   */
  const porElCanal = telefonoDelCanal ? await fichaPorTelefono(telefonoDelCanal) : null;
  /*
   * …SI EL NOMBRE PUEDE SER EL SUYO (23/11, (nombre)): pidió una cita para su
   * hermana «(nombre) Santander» y el bot le preguntó «¿Eres (nombre) Maria, con
   * cédula terminada en 6603?», la ficha de este celular. «(nombre)» por «(nombre)»
   * o «Angla» por «(nombre)» sí; un nombre de pila que no se parece a ninguno de
   * la ficha es otra persona de la familia, y esa es nueva.
   */
  if (porElCanal && laCedulaCuadra(porElCanal, cedula) && puedeSerSuNombre(nombre, porElCanal.fullName)) {
    return { tipo: 'una', ficha: porElCanal, porQue: 'telefono' };
  }

  return { tipo: 'ninguna' };
}

/* Ver `puedeSerSuNombre` en `patients/busqueda.service.ts` (se usa también al unir fichas). */
export { puedeSerSuNombre };

/**
 * ¿La cédula que dio la persona es compatible con esta ficha?
 *
 * Compatible, no igual, y la diferencia tiene consecuencias. Una ficha SIN
 * cédula guardada —hay muchas: el mostrador la deja en blanco cuando el
 * paciente no la lleva— es compatible con cualquiera, porque no contradice
 * nada. Una ficha CON cédula distinta de la que acaba de escribir la persona no
 * es esa persona, aunque el nombre encaje: son dos pacientes con nombres
 * parecidos, que es justo lo que la cédula existe para distinguir.
 *
 * Sin esto, «soy (nombre) (nombre), cédula 1122…» encontraba al OTRO (nombre) (nombre)
 * por el nombre y el bot le contestaba «¿eres (nombre), con cédula terminada en
 * 2187?» a alguien que acababa de escribir otra cédula. Eso es confirmarle a un
 * desconocido la terminación de la cédula de un tercero.
 */
function laCedulaCuadra(ficha: FichaEncontrada, cedula: string): boolean {
  /*
   * «Cuadra» sabe distinguir la cédula entera de su terminación, y de eso
   * depende que el bot reconozca a alguien que ya existe.
   *
   * El bot enseña la cédula tapada —«terminada en 2187»— y por eso, cuando
   * necesita desempatar, lo que pide son los últimos cuatro dígitos. Eso es lo
   * que la persona escribe. Comparándolo como si fuera la cédula completa,
   * «2187» nunca iguala a «1089992187»: la ficha que el nombre había
   * encontrado se descartaba aquí, y el bot seguía adelante tratando como
   * nuevo a un paciente de siempre. Pasó en producción, con una conversación
   * dando vueltas pidiéndole datos para una ficha repetida.
   */
  return cedulaEncaja(ficha.documentId, cedula);
}

/* ------------------------------------------------------------------ *
 * Qué se le dice al modelo
 * ------------------------------------------------------------------ */

/**
 * Lo que `buscar_mi_ficha` le devuelve al modelo, desenlace por desenlace.
 *
 * Es un texto y no un objeto porque es lo que entra en la conversación con el
 * modelo, y está escrito como una ORDEN y no como un dato: «confírmaselo así»,
 * «no le digas», «vuelve a llamar». Un resultado redactado como información
 * —«hay 3 coincidencias»— deja que el modelo decida qué hacer con ella, y lo que
 * decide un modelo con tres fichas delante es enseñar las tres.
 *
 * El `escalar` va aparte y no dentro del texto: lo lee nuestro código para
 * marcar la conversación en la bandeja del panel, y eso no puede depender de
 * cómo redacte el modelo.
 */
export function loQueSeLeDice(
  desenlace: Desenlace,
  hayTelefonoDelCanal: boolean,
  /**
   * Si quien escribe lo hace desde el número que está guardado en ESA ficha.
   *
   * Cambia lo que se le pide después del «¿eres tú?». Con el número cuadrando,
   * un sí basta y la cita se liga a su historia. Sin él —y Meta no nos da el
   * teléfono en cerca de la mitad de las conversaciones— ese sí es cortesía,
   * no identificación: la pregunta regala los cuatro dígitos con los que se
   * contesta. Para ligar la cita hace falta la cédula completa; si no la da,
   * la cita se crea igual, suelta, y la liga recepción.
   */
  escribeDesdeSuNumero = false,
): { paraElModelo: string; escalar?: string } {
  if (desenlace.tipo === 'una') {
    const nombre = nombreParaHablar(desenlace.ficha.fullName);
    const terminacion = terminacionDeLaCedula(desenlace.ficha.documentId);

    /*
     * La confirmación va con la cédula TAPADA cuando se puede, y con el nombre a
     * secas cuando no. Las fichas sin cédula guardada son muchas, y las que la
     * tienen con menos de seis dígitos —cédulas viejas, documentos de menores—
     * no se pueden tapar sin regalar casi el número entero. En esos casos se
     * confirma con el nombre, que es menos fuerte; lo que no se hace es
     * inventarse una terminación ni soltar el número corto.
     */
    /*
     * LOS CUATRO DÍGITOS SOLO SI ESCRIBE DESDE EL NÚMERO DE LA FICHA.
     *
     * Antes se decían siempre, y probando el bot de verdad se vio lo que eso
     * significa: a quien dijo un nombre ajeno, el propio bot le dio la pista
     * con la que confirmarlo —«¿es usted (nombre) (nombre), con cédula terminada en
     * 2187?»— y bastó contestar «sí». La pregunta regalaba su propia
     * respuesta. Y no es un caso raro: Meta manda su identificador interno en
     * vez del teléfono en cerca de la mitad de las conversaciones, así que ahí
     * el sistema no sabe quién escribe.
     *
     * Con el número cuadrando, la terminación sigue estando bien: a quien ya
     * sabemos que es él, cuatro dígitos le sirven para reconocerse y no le
     * dicen nada que no sepa. Sin él, se pregunta por el nombre a secas, que
     * confirma menos pero no entrega nada.
     */
    /*
     * «Ya sabemos quién es» significa una de dos: escribe desde el número
     * guardado en la ficha, o acaba de dar la cédula COMPLETA. Con cualquiera
     * de las dos, los cuatro dígitos no le dicen nada que no sepa y le sirven
     * para reconocerse. Sin ninguna, se los estaríamos regalando.
     */
    const yaSabemosQuienEs = escribeDesdeSuNumero || desenlace.porQue === 'cedula';

    const comoConfirmar = !terminacion
      ? `Pregúntale si es ${nombre}, el paciente que está registrado con ese nombre. Esa ficha ` +
        'no tiene cédula guardada, así que no nombres ninguna cédula ni te la inventes.'
      : yaSabemosQuienEs
        ? `Pregúntale TAL CUAL: «¿Eres ${nombre}, con cédula terminada en ${terminacion}?». ` +
          'Los CUATRO últimos dígitos y ni uno más: la cédula completa no se dice NUNCA, ni ' +
          'aunque te la pidan.'
        : `Pregúntale si es ${nombre}, el paciente que está registrado con ese nombre. NO ` +
          'nombres ninguna cédula, ni entera ni en parte: todavía no sabes quién te escribe, y ' +
          'decirle los últimos dígitos sería darle la respuesta de la pregunta.';

    /*
     * La frase de más, cuando no escribe desde el número de la ficha. Pide la
     * cédula ENTERA para ligar, y deja claro que no ligarla no impide agendar:
     * si no la quiere dar, la cita se hace igual y el centro la liga después.
     * Sin esa última mitad, el modelo convierte la petición en un requisito y
     * deja al paciente sin cita por no querer dar un número.
     */
    const paraLigarla = yaSabemosQuienEs
      ? ''
      : ' No escribe desde el número de esa ficha, así que si te dice que sí, pídele la cédula ' +
        'completa para ligar la cita a su historia sin equivocarte de paciente. Si no la quiere ' +
        'dar, agéndale igual y no insistas: la cita se crea y el centro la liga después.';

    return {
      paraElModelo:
        `Hay UNA ficha que encaja. ${comoConfirmar} ` +
        `Si te dice que sí, llámalo ${nombreParaHablar(desenlace.ficha.fullName).split(' ')[0]} ` +
        'de aquí en adelante y sigue con la cita, sin volver a pedirle el nombre. ' +
        /*
         * «Si claro», «Si soy» (3/11, (nombre) y (nombre) (nombre)): el bot preguntó con
         * la terminación, le dijeron que sí, y aun así pidió los cuatro dígitos.
         */
        (yaSabemosQuienEs && terminacion
          ? '«Sí», «sí claro», «sí soy yo» o «correcto» ya son el sí: NO le pidas después la cédula ' +
            'ni los últimos dígitos, porque la pregunta ya los llevaba. '
          : '') +
        'Si te dice que NO es esa persona, trátalo como paciente nuevo y pídele su nombre completo. ' +
        'No le digas los apellidos de la ficha, ni su teléfono, ni su correo.' +
        paraLigarla,
    };
  }

  if (desenlace.tipo === 'varias') {
    return {
      paraElModelo:
        'Hay MÁS DE UNA ficha con un nombre parecido, así que todavía no sabes quién es. ' +
        'NO le enseñes los nombres que encontraste, ni cuántos son, ni ningún dato de ellos. ' +
        'Pídele su número de cédula para poder distinguirlo —dile que es para no confundirlo con ' +
        'otro paciente— y vuelve a llamar a «buscar_mi_ficha» con el nombre Y la cédula. ' +
        'Si prefiere no dar la cédula, pídele el número de teléfono que tiene registrado.',
    };
  }

  if (desenlace.tipo === 'no-desempata') {
    return {
      paraElModelo:
        'Sigue habiendo más de una ficha que podría ser, incluso con lo que te dio, así que no ' +
        'puedes saber cuál es. No le enseñes ningún nombre ni ningún dato. NO lo pases a nadie: ' +
        'si quiere una cita, agéndala igual con el nombre que te dio y SIN cédula —queda sin ' +
        'ligar a ninguna ficha y el centro la liga cuando llegue—. Si quería tocar una cita que ' +
        'ya tiene, dile que por seguridad eso se hace escribiendo desde el número con el que la ' +
        'sacó, o en el centro con su documento.',
    };
  }

  if (desenlace.tipo === 'falta-nombre') {
    return {
      paraElModelo:
        'Me falta el nombre para poder buscar. Vuelve a llamar a «buscar_mi_ficha» poniendo el ' +
        'nombre que te dio la persona —aunque sea solo el de pila— junto con la cédula o el ' +
        'teléfono. Si todavía no te ha dicho cómo se llama, pregúntaselo.',
    };
  }

  /*
   * Ninguna ficha: primera vez. El teléfono cambia lo que hay que pedir, y por
   * eso entra como parámetro en vez de deducirse aquí.
   *
   * En la mitad de las conversaciones Meta no manda el teléfono sino un BSUID
   * («CO.1349…»), y `Patient.phone` es obligatorio en el schema: sin número no
   * hay ficha que crear. Así que en esas conversaciones el bot lo PIDE, y se le
   * dice por qué para que no suene a trámite. En las otras no se pide nada: a
   * quien te está escribiendo desde su número no se le pregunta su número.
   */
  const queLePide = hayTelefonoDelCanal
    ? 'Pídele el nombre completo. La cédula y el correo son opcionales: ofréceselos como algo ' +
      'que ayuda para su historia, y si no los quiere dar, no insistas ni se los vuelvas a pedir. ' +
      'El teléfono NO se lo pidas: ya te está escribiendo desde el suyo.'
    : 'Pídele el nombre completo Y un número de teléfono —ese no es opcional: es el número al ' +
      'que el centro lo llama si hay que mover la cita, y por este chat no nos llega. La cédula y ' +
      'el correo sí son opcionales; si no los quiere dar, no insistas.';

  return {
    paraElModelo:
      'No hay ninguna ficha con esos datos, así que es la primera vez que viene. ' +
      `${queLePide} ` +
      'Cuando tengas el nombre (y el teléfono si te hacía falta), llama a «registrar_paciente» ' +
      'y después agenda. Pídeselo todo en UN mensaje corto, no de uno en uno como un formulario.',
  };
}

/* ------------------------------------------------------------------ *
 * Registrar al que viene por primera vez
 * ------------------------------------------------------------------ */

/**
 * El nombre tiene que ser un nombre COMPLETO: nombre y por lo menos un apellido.
 *
 * Esto es más estricto que `nombreDePersona` —el filtro que ya usa «agendar»— y
 * la diferencia importa porque lo que se crea aquí es una ficha permanente. Una
 * cita a nombre de «(nombre)» se entiende; una FICHA llamada «(nombre)» es una ficha que
 * nadie va a volver a encontrar en el buscador, y el siguiente que escriba
 * diciendo que se llama (nombre) va a chocar con ella.
 */
const MINIMO_DE_PALABRAS = 2;

const correoValido = z.string().trim().toLowerCase().email();

export interface ParaRegistrar {
  nombre: string;
  cedula?: string;
  correo?: string;
  /** El teléfono: el del canal si lo hay, o el que la persona escribió. */
  telefono: string;
}

export type Registro =
  | { tipo: 'creada'; ficha: FichaEncontrada }
  /** Esa cédula ya es de una ficha: no es nuevo, hay que confirmar la que existe. */
  | { tipo: 'ya-existe'; ficha: FichaEncontrada }
  | { tipo: 'falta'; que: string };

/**
 * Crea la ficha del paciente nuevo.
 *
 * ------------------------------------------------------------------------
 * Lo que se guarda y lo que no
 * ------------------------------------------------------------------------
 *
 * Nombre, teléfono, y —si los dio— cédula y correo. NADA MÁS. No se guarda el
 * nombre del perfil de WhatsApp, ni la ciudad, ni nada que el bot haya podido
 * deducir: lo que entra en una ficha clínica es lo que la persona dijo
 * expresamente que era suyo. `city` y `gender` los pone el schema con su valor
 * por defecto, que para este centro es «Pasto» y «no declara», y los corrige el
 * mostrador cuando la persona venga.
 *
 * El `publicToken` se pone a mano y no se deja al valor por defecto de Prisma,
 * por lo mismo que en el `POST /api/patients`: ese token abre la historia del
 * paciente sin pedir contraseña, así que tiene que salir del generador seguro y
 * no de un `cuid()` (ver `lib/tokens.ts`).
 *
 * UNA CÉDULA REPETIDA NO ES UN ERROR, ES UN HALLAZGO. `Patient.documentId` es
 * único en el schema, así que si la cédula ya está, la creación falla. Eso no se
 * trata como una avería: significa que el paciente SÍ existe y que la búsqueda
 * por nombre no lo encontró —se escribe distinto, tiene una errata, se registró
 * con el nombre de casada—. Se devuelve esa ficha para que el bot la confirme,
 * que es lo que había que hacer desde el principio. Sin esto, el bot le diría
 * «no se pudo registrar» a un paciente que lleva años en la clínica.
 */
export async function registrarFicha(datos: ParaRegistrar): Promise<Registro> {
  const nombre = datos.nombre.trim().replace(/\s+/g, ' ');
  if (nombre.split(' ').length < MINIMO_DE_PALABRAS) {
    return {
      tipo: 'falta',
      que:
        'el nombre completo. Tienes solo un nombre de pila, y una ficha necesita también el ' +
        'apellido para que el centro pueda encontrarlo después. Pregúntale cómo se llama ' +
        'completo, sin que suene a formulario.',
    };
  }

  const telefono = telefonoONada(datos.telefono);
  if (!telefono) {
    return {
      tipo: 'falta',
      que:
        'un número de teléfono válido de diez dígitos. Es el número al que el centro lo llama si ' +
        'hay que mover la cita. Pídeselo otra vez, diciéndole para qué es.',
    };
  }

  const cedula = soloDigitos(datos.cedula ?? '');
  /*
   * Una cédula de menos de cuatro dígitos no es una cédula: es un número que el
   * modelo puso ahí porque lo tenía a mano. Se tira sin avisar en vez de
   * devolver un error, porque es un dato OPCIONAL y hacer que el bot vuelva a
   * preguntarlo convertiría lo opcional en obligatorio.
   */
  const documentId = cedula.length >= 5 && cedula.length <= 20 ? cedula : null;

  const leido = datos.correo ? correoValido.safeParse(datos.correo) : null;
  const email = leido?.success ? leido.data : null;

  /*
   * Si la cédula ya está, esa ficha es la del paciente: se devuelve para
   * confirmarla ANTES de intentar crear nada. Se mira primero en vez de dejar
   * que choque el índice único porque así el bot puede confirmar la ficha que
   * ya existe, con su nombre y su terminación, en vez de contestar un error.
   */
  if (documentId) {
    const yaEsta = await fichaPorCedula(documentId);
    if (yaEsta) return { tipo: 'ya-existe', ficha: yaEsta };
  }

  /*
   * LA MISMA PERSONA YA TIENE FICHA con este celular (13/11): el mostrador la
   * creó sin cédula y el bot, al pedírsela, creaba otra —«Jesús Pantoja Ramos»
   * y «jesus pantoja ramos», cinco pacientes así—. Se usa la que hay y se le
   * completa la cédula y el correo que le falten.
   */
  const yaTiene = await fichaQueYaTiene(nombre, telefono);
  if (yaTiene) {
    const completar = {
      ...(documentId && !yaTiene.documentId ? { documentId } : {}),
      ...(email && !yaTiene.email ? { email } : {}),
    };
    if (Object.keys(completar).length && !ensayo()) {
      await prisma.patient.update({ where: { id: yaTiene.id }, data: completar }).catch(() => null);
    }
    log.info('ya tenía ficha con ese celular y ese nombre: no se crea otra', { paciente: yaTiene.id });
    /* Para el bot es lo mismo que registrarlo: «ya quedó registrado», y sigue con la cita. */
    return { tipo: 'creada', ficha: { ...yaTiene, ...completar } };
  }

  /* En el ensayo del bot no se crea ninguna ficha. */
  const prueba = ensayo();
  if (prueba) {
    const ficha = { id: 'ensayo', fullName: nombre, phone: telefono, documentId, email, active: true };
    if (!prueba.fichas.some((f) => f.fullName.toLowerCase() === nombre.toLowerCase())) prueba.fichas.push(ficha);
    return { tipo: 'creada', ficha };
  }

  try {
    const creada = await prisma.patient.create({
      data: {
        fullName: nombre,
        phone: telefono,
        documentId,
        email,
        publicToken: tokenDeEnlace(),
      },
      select: {
        id: true,
        fullName: true,
        phone: true,
        documentId: true,
        email: true,
        active: true,
      },
    });

    log.info('ficha creada por el bot', { paciente: creada.id, conCedula: Boolean(documentId) });
    return { tipo: 'creada', ficha: creada };
  } catch (fallo) {
    /*
     * El único choque esperable es el de la cédula, y aquí llega solo si otra
     * conversación la registró entre la comprobación de arriba y este `create`.
     * Se vuelve a buscar: si está, se confirma; si no, que suba y lo trate quien
     * llama como el fallo que es.
     */
    if (documentId) {
      const yaEsta = await fichaPorCedula(documentId);
      if (yaEsta) return { tipo: 'ya-existe', ficha: yaEsta };
    }
    throw fallo;
  }
}

/* ------------------------------------------------------------------ *
 * La ficha de la cita, en el momento de agendar
 * ------------------------------------------------------------------ */

/**
 * ¿A qué ficha se liga la cita que se está creando?
 *
 * ------------------------------------------------------------------------
 * POR QUÉ ESTO SE VUELVE A RESOLVER AQUÍ Y NO SE ARRASTRA DESDE LA BÚSQUEDA
 * ------------------------------------------------------------------------
 *
 * Porque entre «buscar_mi_ficha» y «agendar» pueden pasar varios MENSAJES, y
 * cada mensaje es una llamada nueva a `responder()` con un contexto nuevo: lo
 * que se encontró en el mensaje tres no existe en el mensaje cinco. La
 * alternativa era devolverle al modelo el id de la ficha y pedirle que lo
 * mandara de vuelta al agendar, y eso se descartó por dos motivos, el segundo
 * más fuerte que el primero:
 *
 *   · un id que viaja por el modelo es un id que el modelo puede escribir en el
 *     chat, inventarse o confundir con el de otra conversación.
 *
 *   · y no hace falta. Lo que identifica a la persona —su cédula, el teléfono
 *     desde el que escribe, su nombre— ya está, y volver a buscar con eso da la
 *     misma ficha. La base de datos es la fuente, no la memoria del modelo.
 *
 * Devuelve `null` cuando no hay nada que ligar, y eso NO es un fallo: la cita se
 * crea igual, con el nombre y el teléfono, como se creaba antes de todo esto. Es
 * mejor una cita sin ficha que una cita ligada a la ficha de otro paciente, que
 * es lo que pasaría si esto adivinara.
 */
export async function fichaParaLaCita(
  dijo: LoQueDijo,
  telefonoDelCanal?: string,
): Promise<FichaEncontrada | null> {
  const desenlace = await buscarLaFicha(dijo, telefonoDelCanal);
  if (desenlace.tipo !== 'una') return null;

  /*
   * AQUÍ SE EXIGE MÁS QUE AL BUSCAR, y la asimetría es deliberada.
   *
   * `buscarLaFicha` da por candidata la ficha del teléfono aunque el nombre no
   * cuadre, porque ese es justo el caso del diminutivo: la ficha dice «juan
   * david moncayo muñoz» y la persona escribe «soy (nombre)». Ahí la candidata
   * sirve, porque después se le PREGUNTA —«¿eres (nombre) (nombre)?»— y una coincidencia
   * mala se cae en la confirmación.
   *
   * Al LIGAR una cita no hay nadie a quien preguntar: lo que se decide se queda
   * escrito en la historia clínica de alguien. Y el teléfono se comparte —el de
   * la casa, el de la hija que trae a la mamá—, así que «la persona escribe
   * desde el teléfono de (nombre) (nombre) y dice llamarse (nombre) (nombre)» no es (nombre)
   * (nombre): es (nombre) (nombre) usando ese teléfono. Sin esta comprobación, su cita
   * entraría en la ficha de él.
   *
   * La cédula es la excepción, y es la única: no se parece a nada, coincide o no.
   * Quien escribe una cédula está diciendo cuál es su ficha.
   *
   * Y el nombre por sí solo tampoco basta tal cual: `buscarFichas` busca con
   * `contains` palabra por palabra —hay que hacerlo para encontrar a «juan david
   * moncayo muñoz» cuando dicen «(nombre) (nombre)»— así que «juana moncayo» sale
   * cuando se busca «(nombre) (nombre)». Esa coincidencia es del buscador, no de la
   * persona.
   */
  if (desenlace.porQue !== 'cedula' && dijo.nombre) {
    if (!elNombreEncaja(dijo.nombre, desenlace.ficha.fullName)) return null;
  }

  return desenlace.ficha;
}
