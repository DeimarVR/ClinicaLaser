/**
 * El texto de los mensajes de cita, en un solo sitio.
 *
 * Lo escriben dos partes distintas del sistema: el servidor cuando el envío
 * automático está activo, y el panel cuando hay que mandarlo a mano por un
 * enlace de wa.me. Si cada una tuviera su propia versión, el día que se
 * corrigiera una frase el paciente recibiría un texto u otro según por dónde
 * hubiera salido, y nadie se enteraría.
 *
 * La redacción es la que ya usaba el centro por WhatsApp, palabra por palabra:
 * trato de usted, sede completa y despedida formal. No se «mejoró» al pasarla
 * aquí a propósito — un paciente que recibió el mensaje escrito a mano el mes
 * pasado y el automático este mes tiene que reconocer el mismo remitente.
 *
 * Por eso son funciones puras: reciben los datos ya resueltos —el nombre del
 * centro, la sede, la fecha ya escrita— en vez de leerlos, porque el servidor
 * los saca de las variables de entorno y el navegador de la configuración.
 */

export interface DatosMensajeCita {
  centro: string;
  /** La sede completa, tal como la dicta el centro por teléfono. */
  sede: string;
  /** «viernes 11 de septiembre a las 6:30 pm». Sin año: así lo escriben ellos. */
  cuando: string;
  /** El WhatsApp de contacto, en grupos de tres: «300 910 0015». */
  whatsapp: string;
}

/**
 * «Carrera 35 # 17-68, tercer piso» → «el edificio Clinilaser, Carrera 35…».
 *
 * Lo pidió el centro (26/12): el paciente llega a la cuadra y lo que reconoce es
 * el nombre del edificio. Va aquí y no en la dirección del centro porque esa
 * también la leen Google y las facturas, que quieren la calle sola.
 */
export function conElEdificio(sede: string): string {
  return /edificio/i.test(sede) ? sede : `el edificio Clinilaser, ${sede}`;
}

export function textoConfirmacionCita(datos: DatosMensajeCita): string {
  return [
    `Estimada/o paciente.`,
    ``,
    `Le confirmamos su cita en ${datos.centro}. La cita tendrá lugar en nuestra sede ubicada en ${conElEdificio(datos.sede)}.`,
    ``,
    `El día ${datos.cuando}.`,
    ``,
    `En caso de que necesite reprogramar o cancelar su cita, por favor comuníquese con nosotros al WhatsApp ${datos.whatsapp}.`,
    ``,
    `Agradecemos su confianza en nuestros servicios y esperamos su visita.`,
    ``,
    `Saludos cordiales,`,
    datos.centro,
  ].join('\n');
}

export interface DatosRecordatorioCita {
  centro: string;
  /** Solo la hora: «7:30pm». El día no va, porque el texto dice «mañana». */
  hora: string;
  /** La sede completa, tal como la dicta el centro por teléfono. */
  sede: string;
  /** El WhatsApp de contacto, en grupos de tres: «300 910 0015». */
  whatsapp: string;
}

/**
 * El mensaje de la víspera: recuerda la cita, dice dónde es y PIDE respuesta.
 *
 * Antes esto eran dos mensajes. El primero preguntaba si venía y el segundo,
 * cuando contestaba, traía la dirección y el teléfono. En el papel tenía
 * sentido; en el mostrador significaba abrir WhatsApp dos veces por paciente,
 * y con quince citas al día eso son treinta envíos a mano. Ahora va todo en
 * uno: el paciente tiene la dirección desde el primer mensaje y sigue habiendo
 * un solo sí o no que esperar.
 *
 * Sigue terminando con una pregunta a propósito. Lo que hace falta de vuelta es
 * saber si viene —esa hora se le puede ofrecer a alguien más— y un mensaje que
 * solo informa no lo consigue.
 *
 * Dice «mañana» y no la fecha porque siempre sale la víspera: tanto la tarea
 * automática como la pantalla de recordatorios trabajan sobre las citas del día
 * siguiente. Si algún día se mandara con más antelación, esta frase deja de ser
 * cierta y hay que cambiarla.
 *
 * Los asteriscos alrededor de la hora son de WhatsApp: la ponen en negrita, que
 * es el dato que el paciente tiene que ver de un vistazo. Van a propósito.
 */
export function textoRecordatorioCita(datos: DatosRecordatorioCita): string {
  return [
    `Estimado/a paciente,`,
    ``,
    `Reciba un cordial saludo de parte ${datos.centro}. Le recordamos amablemente su cita programada para el día de mañana a las *${datos.hora}*, en nuestra sede ubicada en ${conElEdificio(datos.sede)}.`,
    ``,
    `Agradecemos confirmar si podrá asistir a la cita o, en caso de no ser posible, informarnos si desea reagendarla al WhatsApp ${datos.whatsapp}.`,
    ``,
    `Quedamos atentos a su confirmación.`,
    ``,
    `Cordialmente,`,
    `${datos.centro}.`,
  ].join('\n');
}

export interface DatosReagendamientoCita {
  /** El nombre con el que se le habla. Ya recortado: ver `primerNombre`. */
  nombre: string;
  centro: string;
  /** El tratamiento, tal como se llama en el catálogo. */
  tratamiento: string;
  /** La fecha y hora NUEVAS, ya escritas. */
  cuando: string;
  /**
   * El enlace para ver y gestionar la cita, si se tiene.
   *
   * Es opcional y no por comodidad: el enlace se arma con el `manageToken` de
   * la cita, y hay sitios que tienen la cita delante sin tener ese token —el
   * panel de WhatsApp lo es: la conversación le da el tratamiento, el día y la
   * hora, pero no el token—. Antes que mandar un enlace roto o inventado, el
   * mensaje se queda sin esa línea: dice lo mismo, solo que sin el atajo.
   */
  enlace?: string | null;
}

/**
 * «Reprogramamos su cita», con el tratamiento y la fecha nueva.
 *
 * ESTE TEXTO ESTÁ DUPLICADO, y conviene saberlo antes de tocarlo. El gemelo es
 * `buildRescheduleText` en `src/server/services/whatsapp.ts`, que es el que sale
 * cuando una cita se mueve desde la agenda y no hay plantilla aprobada. Los dos
 * tienen que decir exactamente lo mismo: un paciente al que se le movió la cita
 * dos veces no puede recibir dos mensajes que suenen a dos centros distintos.
 *
 * La duplicación es temporal y tiene culpa concreta: ese archivo lo está
 * cambiando otra persona ahora mismo, así que no se puede hacer lo correcto —que
 * `buildRescheduleText` llame a esta función pasándole el enlace—. Cuando se
 * pueda, esa es la línea que hay que escribir, y entonces esta duplicación
 * desaparece. Mientras exista, está sujetada por una prueba que compara los dos
 * textos carácter por carácter, para que no puedan separarse sin que algo falle.
 *
 * Los emojis son los que ya usa el mensaje automático. No son decoración: en una
 * lista de chats de WhatsApp son lo que hace que el paciente distinga de un
 * vistazo el aviso de su cita entre veinte conversaciones.
 */
export function textoReagendamientoCita(datos: DatosReagendamientoCita): string {
  const lineas = [
    `Hola ${datos.nombre}, reprogramamos su cita en ${datos.centro}.`,
    '',
    `🧴 ${datos.tratamiento}`,
    `📅 Nueva fecha: ${datos.cuando}`,
  ];

  // Sin enlace no se deja el renglón en blanco colgando al final: un mensaje
  // que termina en una línea vacía se ve en WhatsApp como si faltara algo.
  if (datos.enlace) lineas.push('', datos.enlace);

  return lineas.join('\n');
}

/**
 * «(nombre) (nombre) (nombre)» → «(nombre)».
 *
 * Vive aquí porque es parte de cómo suena un mensaje al paciente, y porque la
 * usan las tres puntas que escriben esos mensajes: el servidor al rellenar las
 * variables de una plantilla, el panel al preparar un texto para contestar, y
 * el aviso de reagendamiento. Estaba escrita tres veces, una por archivo.
 *
 * Devuelve el nombre completo cuando no hay nada que recortar —un nombre de una
 * sola palabra, o un campo con espacios raros— en vez de una cadena vacía: un
 * «Hola , reprogramamos su cita» es peor que un nombre largo.
 */
export function primerNombre(nombreCompleto: string): string {
  const limpio = String(nombreCompleto ?? '').trim();
  return limpio.split(/\s+/)[0] || limpio;
}

const MESES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const;

/**
 * Va indexado por el `weekday: 'short'` que pide el formateador de más abajo,
 * que al formatear en `en-US` da «Sun»…«Sat».
 *
 * Antes era una lista indexada por `getDay()`. El día en castellano lo escribe
 * el centro, así que se traduce a mano de todos modos; indexar por el valor que
 * el formateador YA devuelve ahorra tener que averiguar el número del día por
 * otro camino.
 */
const DIAS: Record<string, string> = {
  Sun: 'domingo',
  Mon: 'lunes',
  Tue: 'martes',
  Wed: 'miércoles',
  Thu: 'jueves',
  Fri: 'viernes',
  Sat: 'sábado',
};

/**
 * «viernes 11 de septiembre a las 6:30 pm», que es como lo escribe el centro.
 *
 * Se arma a mano y no con `toLocaleString` porque ningún formato de `Intl`
 * da exactamente esto: los de es-CO meten el año, ponen coma tras el día y
 * escriben «6:30 p. m.» con puntos y espacios. Aquí la forma del texto no es un
 * detalle estético — es la firma del centro, y el paciente la reconoce.
 *
 * `zonaHoraria` es obligatoria: sin ella, el servidor —que corre en UTC—
 * escribiría una cita de las 6:30 pm de Pasto como las 11:30 pm.
 */
export function fechaEnPalabras(fecha: Date | string, zonaHoraria: string): string {
  const valor = typeof fecha === 'string' ? new Date(fecha) : fecha;

  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: zonaHoraria,
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(valor);

  const dato = (tipo: string) => partes.find((parte) => parte.type === tipo)?.value ?? '';

  /**
   * El día de la semana sale del propio formateador, que ya lo pide arriba.
   *
   * Antes se formateaba la fecha a una cadena localizada y se volvía a parsear
   * con `new Date(...)` para pedirle `getDay()`. Dos problemas en una línea: ese
   * texto no es un formato que `Date` esté obligado a saber leer, y el `getDay()`
   * del resultado acaba siendo de la zona del runtime, no de la de la clínica. Si
   * el parseo fallaba, `DIAS[NaN]` era `undefined` y al paciente le llegaba por
   * WhatsApp «undefined 7 de octubre a las 6:30 pm».
   *
   * Se recorta a tres letras porque alguna versión de ICU escribe el día corto
   * con punto final («Fri.»), y eso no debe decidir el texto del mensaje.
   */
  const diaSemana = DIAS[dato('weekday').slice(0, 3)] ?? '';
  const dia = Number(dato('day'));
  const mes = MESES[Number(dato('month')) - 1];

  // `hour12: false` da 00–23; de ahí salen las 12 horas y el am/pm.
  const hora24 = Number(dato('hour')) % 24;
  const minuto = dato('minute');
  const sufijo = hora24 < 12 ? 'am' : 'pm';
  const hora12 = hora24 % 12 === 0 ? 12 : hora24 % 12;

  // Se une filtrando en vez de interpolar a secas: si el día de la semana
  // faltara, el mensaje sigue siendo correcto, pero no con un hueco delante.
  const fechaSola = [diaSemana, `${dia} de ${mes}`].filter(Boolean).join(' ');

  return `${fechaSola} a las ${hora12}:${minuto} ${sufijo}`;
}

/**
 * «7:30pm», la hora sola, pegada y en minúscula.
 *
 * Es la forma que usa el recordatorio, y no coincide con ninguna de `Intl`:
 * es-CO escribe «7:30 p. m.», con espacios y puntos. Sale de la misma cuenta
 * que `fechaEnPalabras` para que las dos no puedan discrepar.
 */
export function horaEnPalabras(fecha: Date | string, zonaHoraria: string): string {
  const completa = fechaEnPalabras(fecha, zonaHoraria);
  const [, hora] = completa.split(' a las ');
  // «6:30 pm» -> «6:30pm».
  return (hora ?? '').replace(' ', '');
}

/**
 * «viernes, 11 de septiembre de 2026, 6:30 p. m.» — el formato largo de es-CO.
 *
 * No es el mismo que `fechaEnPalabras`, y la diferencia es deliberada: este es
 * el que usan los avisos de cita REPROGRAMADA y las variables de las plantillas
 * de Meta, y lleva el año y los puntos de «p. m.». El otro es el que el centro
 * escribe a mano desde siempre en la confirmación y el recordatorio.
 *
 * SEGUNDA DUPLICACIÓN CONSCIENTE, hermana de `textoReagendamientoCita`: el
 * original es `formatLongEs` en `src/server/lib/datetime.ts`, y no se importa
 * porque esta función la necesita el navegador y ningún archivo del cliente
 * cruza a `src/server` —ahí viven módulos que no deben acabar en el paquete que
 * descarga el mostrador—. Las opciones de `Intl` son las mismas a propósito, y
 * hay una prueba que compara las dos salidas para que no puedan separarse.
 *
 * El formateador se guarda en caché por zona igual que el original: construir un
 * `Intl.DateTimeFormat` es de las cosas caras que hace el navegador, y esto se
 * llama una vez por cada tarjeta de una lista.
 */
const FORMATEADORES_LARGOS = new Map<string, Intl.DateTimeFormat>();

export function fechaLargaEnEspanol(fecha: Date | string, zonaHoraria: string): string {
  let formateador = FORMATEADORES_LARGOS.get(zonaHoraria);
  if (!formateador) {
    formateador = new Intl.DateTimeFormat('es-CO', {
      timeZone: zonaHoraria,
      dateStyle: 'full',
      timeStyle: 'short',
    });
    FORMATEADORES_LARGOS.set(zonaHoraria, formateador);
  }
  return formateador.format(typeof fecha === 'string' ? new Date(fecha) : fecha);
}

/** «573009100015» → «300 910 0015», como se escribe en el mensaje. */
export function whatsappEnPalabras(numero: string): string {
  const digitos = String(numero ?? '').replace(/\D/g, '');
  const local = digitos.startsWith('57') && digitos.length === 12 ? digitos.slice(2) : digitos;

  return local.length === 10
    ? `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`
    : local || '—';
}
