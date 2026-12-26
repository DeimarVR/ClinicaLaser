/**
 * Lo que hay que saber de una conversación de WhatsApp para no mentir en
 * pantalla ni mandarle un mensaje a quien no es.
 *
 * Vive en `src/lib` —y no en `src/server`— porque las dos puntas del cable
 * necesitan exactamente las mismas reglas: la ruta de la API decide por dónde
 * sale el mensaje y la bandeja decide qué enseña, y si cada una lo resolviera a
 * su manera volveríamos a tener lo que teníamos: la pantalla enseñando un
 * «+1145287538227545» que no es ningún teléfono.
 *
 * El origen de todo esto es el cambio de Meta de abril de 2026, que está
 * explicado a fondo en el comentario de `fromPhone` en `prisma/schema.prisma` y
 * en el tipo `Destino` de `src/server/services/whatsapp.ts`. En resumen: la
 * columna con la que se agrupa la conversación guarda el teléfono SI Meta lo
 * dio, y si no guarda un identificador opaco de portafolio, el BSUID. Las dos
 * cosas en el mismo sitio, y nada en el valor que lo diga.
 */

/**
 * La forma de un BSUID: dos a cuatro letras, un punto y un montón de dígitos
 * («CO.13491208655302741918»).
 *
 * NO es la regla para distinguirlo de un teléfono —esa es comparar con
 * `fromUserId`, y está abajo—. Es la red de seguridad para las filas viejas
 * que se guardaron antes de que existiera la columna `fromUserId` y que por
 * tanto la tienen en nulo: ahí no hay con qué comparar, y lo único que queda es
 * mirar si el valor puede ser un teléfono o no.
 */
const FORMA_DE_BSUID = /^[A-Za-z]{2,4}\.\d{6,32}$/;

/** Un teléfono tal como lo manda Meta: solo dígitos, con indicativo y sin «+». */
const FORMA_DE_TELEFONO = /^\d{8,15}$/;

/**
 * La clave con la que se identifica una conversación en la dirección de la API.
 *
 * Acepta las DOS cosas que de verdad hay en la columna, y ese es justamente el
 * arreglo. Antes solo aceptaba dígitos, así que a toda conversación sin
 * teléfono —un porcentaje enorme de las nuevas, porque Meta omite el número en
 * el primer contacto— la ruta le contestaba 422 y la bandeja no podía ni
 * abrirla ni marcarla: el botón de «Leer la conversación» daba un error de
 * validación y el de «Ya la atendí» otro. La bandeja existía y no se podía
 * usar para esos pacientes.
 *
 * Sigue sin pasar por `normalizePhone` a propósito, por lo mismo que antes: el
 * valor no lo escribe nadie, viene de la propia tabla, y «arreglarlo» solo
 * abriría la puerta a que una dirección escrita a mano coincida con una
 * conversación que no es la que dice.
 */
export const FORMA_DE_CLAVE_DE_CONVERSACION = /^(?:\d{8,15}|[A-Za-z]{2,4}\.\d{6,32})$/;

/**
 * El teléfono de verdad de la conversación, o `null` si no lo tenemos.
 *
 * La regla buena es la que documenta el schema: si la clave de la conversación
 * coincide con el BSUID, es que teléfono no hay. Se aplica primero porque es la
 * única que no depende del aspecto del valor.
 *
 * Devolver `null` y no la clave es el punto de todo esto: quien llame tiene que
 * ENCONTRARSE con el hueco y decidir qué hacer —no enseñar nada, no construir
 * un `wa.me`, mandar por `recipient`—. Con una función que devolviera la clave
 * «por si acaso» volveríamos al bug de la pantalla, que era exactamente eso:
 * tratar lo que había como si fuera un número.
 */
export function telefonoDeLaConversacion(
  clave: string,
  bsuid: string | null | undefined,
): string | null {
  if (bsuid && clave === bsuid) return null;
  // Fila vieja sin `fromUserId`: no hay con qué comparar, se mira la forma.
  if (FORMA_DE_BSUID.test(clave)) return null;
  return FORMA_DE_TELEFONO.test(clave) ? clave : null;
}

/**
 * Cómo se llama en pantalla una conversación de la que no sabemos el número.
 *
 * Dice lo que pasa y no se disculpa: no hay número porque Meta no lo dio, no
 * porque el panel lo haya perdido. Y no se parece a un teléfono por ningún
 * lado, que es lo que hacía daño antes.
 */
export const SIN_TELEFONO = 'WhatsApp sin número';

/**
 * El `kind` con el que se guarda un mensaje que escribió una persona del centro
 * desde el panel.
 *
 * Hace falta un marcador porque la tabla `whatsapp_messages` se diseñó para
 * guardar SOLO lo que entra: una fila es un mensaje del paciente y `replyText`
 * es lo que se le contestó. Un mensaje que escribe recepción por su cuenta —sin
 * que el paciente haya dicho nada— no tiene dónde ir, y el sitio menos malo con
 * lo que hay hoy es una fila propia con el texto en `replyText` y el `body` en
 * nulo. Esa fila NO es un mensaje del paciente, y todo lo que lee la tabla
 * tiene que poder saberlo: la bandeja para pintarla al otro lado del hilo, el
 * resumen de la lista para no enseñarla como «lo último que dijo», y el cálculo
 * de la ventana de 24 h para no creer que el paciente escribió hace un minuto
 * cuando lo que pasó es que le escribimos nosotros.
 *
 * Está en la propuesta de migración del informe: con una columna propia esto
 * dejaría de ser un `kind` especial.
 */
export const CLASE_DEL_PANEL = 'panel';

/** ¿Esta fila la escribió el centro desde el panel, en vez de llegar de Meta? */
export function esDelPanel(kind: string): boolean {
  return kind === CLASE_DEL_PANEL;
}

/**
 * El recordatorio de la cita de mañana, que también sale de aquí y no de Meta.
 *
 * Tiene clase propia y NO la del panel, y la diferencia es grande: `kind =
 * 'panel'` significa «una persona del mostrador está atendiendo esta
 * conversación» y hace que el bot se calle tres horas. Un recordatorio
 * automático no es nadie atendiendo; si se guardara como del panel, el bot se
 * quedaría mudo justo después de mandarlo —o sea, justo cuando el paciente va
 * a contestar «sí»—.
 */
export const CLASE_DEL_RECORDATORIO = 'recordatorio';

/**
 * La respuesta del EQUIPO que el bot le pasó al paciente (ver `bot/equipo.ts`).
 * Clase propia por lo mismo que el recordatorio: no es una persona atendiendo
 * desde el panel, así que el bot no se calla después.
 */
export const CLASE_DEL_EQUIPO = 'equipo';

/**
 * El AVISO que el bot le mandó a alguien del equipo o a la doctora («el bot
 * necesita ayuda: tal paciente escribió tal cosa»). Va en la conversación de
 * QUIEN LO RECIBIÓ. Hasta el 24/10 se mandaba por fuera y en el chat de
 * la doctora solo se veía lo que ella contestaba («Listo, se lo envié a…»), sin
 * saber a qué.
 */
export const CLASE_DEL_AVISO_AL_EQUIPO = 'aviso-equipo';

/**
 * ¿Esta fila la escribimos NOSOTROS?
 *
 * Las dos clases de arriba. Se pregunta junto porque hay sitios donde lo que
 * importa no es cuál de las dos fue, sino que el paciente no dijo nada: el
 * resumen de la bandeja, que si no enseña una fila nuestra como «lo último que
 * dijo» —con el texto en blanco, porque `body` va en nulo—, y la marca de
 * «Nuevo», que avisaría de mensajes nuestros.
 *
 * Donde SÍ importa cuál fue es en «hay alguien atendiendo»: ahí solo cuenta el
 * panel.
 */
export function esNuestra(kind: string): boolean {
  return clasesNuestras().includes(kind);
}

/** La lista de esas clases, para filtrarlas en la base. */
export function clasesNuestras(): string[] {
  return [CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_DEL_EQUIPO, CLASE_DEL_AVISO_AL_EQUIPO, CLASE_IMPORTADA_NUESTRA];
}

/**
 * EL HISTORIAL ANTERIOR (26/12): lo que se habló por el celular antes de pasar
 * el número al sistema, subido desde el chat exportado de WhatsApp.
 *
 * Dos clases: lo que escribió el paciente (`importado`, con el texto en `body`)
 * y lo que le escribió el centro (`importado-nuestro`, con el texto en
 * `replyText`, como las filas del panel). Entran ya atendidas: el bot no las
 * contesta, no piden a nadie, y NO abren la ventana de 24 horas —esa ventana
 * es de Meta y lo que pasó en el celular no cuenta para ella—.
 */
export const CLASE_IMPORTADA = 'importado';
export const CLASE_IMPORTADA_NUESTRA = 'importado-nuestro';

/** ¿Es del historial anterior subido desde el celular? */
export function esImportada(kind: string): boolean {
  return kind === CLASE_IMPORTADA || kind === CLASE_IMPORTADA_NUESTRA;
}

/**
 * Los estados en los que una cita todavía ES una cita.
 *
 * `PENDIENTE` es la recién creada y `CONFIRMADA` la que el paciente ya aceptó.
 * Quedan fuera `CANCELADA` y `NO_ASISTIO` —ya no va a pasar— y `COMPLETADA`
 * —ya pasó—.
 */
const ESTADOS_VIGENTES = new Set(['PENDIENTE', 'CONFIRMADA']);

/**
 * ¿La cita que cuelga de esta conversación sirve todavía para escribirle al
 * paciente sobre ella?
 *
 * ESTO SALIÓ DE UNA PRUEBA EN PRODUCCIÓN, y es de las que llegan al paciente.
 * La conversación guarda el `appointmentId` de la cita que se agendó desde
 * ella, y el panel la leía por ese id sin mirar el estado. Después de cancelar
 * esa cita, la pantalla seguía diciendo «el bot agendó Diagnóstico tricológico
 * el 14 de oct» como si nada, y el botón «Escribir la confirmación» redactaba
 * «Le confirmamos su cita el 14 de octubre a las 4:00 pm» con los datos de una
 * cita que ya no existe. Un clic más y el paciente recibe la confirmación de
 * algo cancelado.
 *
 * El id se queda en la fila a propósito —es el registro de lo que pasó en esa
 * conversación, y eso no cambia porque la cita se cancele—. Lo que no puede
 * seguir es tratarla como vigente.
 */
export function esCitaVigente(estado: string | null | undefined): boolean {
  return typeof estado === 'string' && ESTADOS_VIGENTES.has(estado);
}

/** Cómo se llama el estado de una cita que ya no está vigente, para decirlo. */
export function comoSeLlamaElEstado(estado: string): string {
  const nombres: Record<string, string> = {
    PENDIENTE: 'pendiente',
    CONFIRMADA: 'confirmada',
    COMPLETADA: 'ya atendida',
    CANCELADA: 'cancelada',
    NO_ASISTIO: 'marcada como «no asistió»',
  };
  return nombres[estado] ?? estado.toLowerCase();
}

/**
 * Las 24 horas de Meta.
 *
 * Fuera de esa ventana la Cloud API RECHAZA el texto libre y solo acepta una
 * plantilla aprobada. No es una recomendación ni un límite nuestro: es un error
 * de Meta, y si no se comprueba antes lo único que ve recepción es que el
 * mensaje «no se envió» sin ninguna pista de por qué.
 *
 * La cuenta arranca en el ÚLTIMO mensaje QUE MANDÓ EL PACIENTE. Lo que
 * escribimos nosotros no abre nada ni alarga nada —si lo hiciera, una sola
 * respuesta nuestra mantendría la ventana abierta para siempre—, y por eso el
 * cálculo tiene que saltarse las filas del panel.
 */
export const VENTANA_HORAS = 24;

export interface Ventana {
  /** Si ahora mismo se puede mandar texto libre. */
  abierta: boolean;
  /** El último mensaje del paciente, que es donde empieza a contar. */
  ultimoDelPacienteEn: string | Date | null;
  /** Cuándo se cierra. Nulo si no hay ningún mensaje del paciente. */
  cierraEn: string | Date | null;
}

/**
 * Calcula la ventana a partir del último mensaje del paciente.
 *
 * `ahora` entra como parámetro en vez de leerse de `Date.now()` para que se
 * pueda probar de verdad: los dos casos que importan son «23 horas» y «25
 * horas», y sin poder fijar el reloj no hay forma de escribirlos.
 */
export function calcularVentana(
  ultimoDelPacienteEn: Date | null,
  ahora: Date = new Date(),
): Ventana {
  if (!ultimoDelPacienteEn) {
    return { abierta: false, ultimoDelPacienteEn: null, cierraEn: null };
  }

  const cierraEn = new Date(ultimoDelPacienteEn.getTime() + VENTANA_HORAS * 60 * 60_000);
  return {
    abierta: cierraEn.getTime() > ahora.getTime(),
    ultimoDelPacienteEn,
    cierraEn,
  };
}

/**
 * Por qué no se puede escribir, dicho para el mostrador.
 *
 * El texto nombra las plantillas porque es lo que hay que pedirle a quien
 * administre la cuenta de Meta, y ahora dice además lo que SÍ se puede hacer: la
 * ruta de plantillas (`…/[telefono]/plantilla`) manda los tres avisos de cita
 * con la ventana cerrada, que es el único hueco legal que deja Meta.
 *
 * Antes esta frase terminaba en «desde el panel no se puede mandar nada», y era
 * verdad el día que se escribió. Dejarla ahí ahora sería peor que un error de
 * texto: a quien atiende se le estaría diciendo que no hay salida justo cuando
 * la pantalla le está ofreciendo tres botones que funcionan.
 */
export const PORQUE_NO_SE_PUEDE_ESCRIBIR =
  'Pasaron más de 24 horas desde el último mensaje del paciente. Meta solo acepta ' +
  'texto libre dentro de esa ventana; fuera de ella únicamente deja mandar una de las ' +
  'plantillas aprobadas («confirmacion_cita», «recordatorio_cita» o «cita_reprogramada»), ' +
  'que son los botones que salen en la conversación. Para cualquier otra cosa hay que ' +
  'escribirle desde el WhatsApp del mostrador o llamarlo.';

/**
 * Una fila de `whatsapp_messages`, en lo poco que hace falta para saber a quién
 * se le contesta.
 *
 * Se declara con los campos pelados y no con el tipo de Prisma a propósito:
 * quien llama solo tiene que pedir estas cuatro columnas, y así esta función no
 * obliga a traerse la carga entera de Meta de doscientas filas para calcular un
 * teléfono.
 */
export interface FilaParaElDestino {
  kind: string;
  fromUserId: string | null;
  toPhoneId: string;
  sentAt: Date;
}

export interface DestinoDeConversacion {
  /** El teléfono si lo hay. `null` cuando lo único que tenemos es el BSUID. */
  telefono: string | null;
  bsuid: string | null;
  /** Para que la pantalla sepa que NO debe enseñar número ni enlace wa.me. */
  esBsuid: boolean;
  /** El último mensaje DEL PACIENTE: donde empieza a contar la ventana. */
  ultimoDelPacienteEn: Date | null;
  /** A cuál de nuestros números escribió, para firmar la fila de salida. */
  toPhoneId: string;
}

/**
 * A quién se le contesta, y desde cuándo cuentan las 24 horas.
 *
 * Esto es EL MISMO CRITERIO que usa el bot en `telefonoReal`
 * (`src/server/modules/bot/whatsapp.ts`) y que la función `destinoDe` del `POST`
 * de la conversación. Está aquí para que haya un solo sitio donde esté escrito:
 * si el panel y el bot resolvieran el destino de dos maneras distintas, un
 * paciente podría recibir la respuesta del bot y no la de recepción, o al revés,
 * y nadie sabría por qué.
 *
 * PENDIENTE HONESTO: el `POST` de `[telefono]/route.ts` todavía tiene su propia
 * copia de esta función, porque ese archivo lo está cambiando otra persona ahora
 * mismo y no se puede tocar. La línea que falta es borrar aquella y llamar a
 * esta. Mientras las dos existan, hay una prueba que comprueba que las dos
 * rutas resuelven el mismo destino para la misma conversación.
 *
 * Los dos detalles que parecen caprichos y no lo son:
 *
 * · El BSUID se busca en TODAS las filas, no en la última. Meta no lo manda en
 *   cada llamada —igual que no manda el nombre del perfil—, y quedarse con el de
 *   la fila más nueva deja el destino en nulo justo en las conversaciones que
 *   solo tienen BSUID, que son las que lo necesitan.
 *
 * · El último mensaje del paciente SE SALTA LAS FILAS DEL PANEL. Es el detalle
 *   del que depende todo el cálculo de la ventana: contestar no reabre la ventana
 *   de Meta, y si nuestras propias respuestas contaran, la primera dejaría la
 *   ventana abierta otras 24 horas y el panel invitaría a escribir mensajes que
 *   Meta rechaza.
 *
 * El orden de las filas da igual: nada aquí depende de si vienen de la más vieja
 * a la más nueva o al contrario. Es a propósito —el `GET` las lee en un orden y
 * el `POST` en el otro—, y es la trampa que se evita no usando `filas[0]`.
 */
export function destinoDeConversacion(
  clave: string,
  filas: FilaParaElDestino[],
): DestinoDeConversacion {
  const bsuid = filas.find((fila) => fila.fromUserId)?.fromUserId ?? null;
  const telefono = telefonoDeLaConversacion(clave, bsuid);

  /*
   * `esNuestra` y NO `esDelPanel`: el recordatorio automático también lo
   * escribimos nosotros. Con `esDelPanel` contaba como un mensaje del paciente
   * y le reabría la ventana de 24 horas cada mañana —el panel invitaba a
   * escribir texto libre a quien no había escrito, y Meta lo rechazaba—.
   */
  const delPaciente = filas.filter((fila) => !esNuestra(fila.kind));
  const ultimoDelPacienteEn = delPaciente.length
    ? delPaciente.reduce((a, b) => (a.sentAt > b.sentAt ? a : b)).sentAt
    : null;

  return {
    telefono,
    bsuid,
    esBsuid: telefono === null,
    ultimoDelPacienteEn,
    toPhoneId: filas.find((fila) => fila.toPhoneId)?.toPhoneId ?? '',
  };
}
