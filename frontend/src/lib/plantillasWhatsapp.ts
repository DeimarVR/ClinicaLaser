/**
 * Las tres plantillas aprobadas en Meta, en un solo sitio.
 *
 * Existe por el mismo motivo que `mensajesCita.ts`: las dos puntas del cable
 * necesitan exactamente la misma lista. La ruta del servidor tiene que validar
 * contra una lista CERRADA —si el navegador pudiera mandar el nombre de la
 * plantilla, cualquiera con sesión podría disparar cualquier plantilla de la
 * cuenta de Meta, incluidas las de marketing, que se cobran y que arruinan la
 * calificación del número— y la pantalla tiene que pintar un botón por cada una
 * con su explicación. Si cada lado tuviera su propia lista, añadir una cuarta
 * plantilla sería tocar dos archivos y descubrir el que se olvidó en producción.
 *
 * Lo que NO está aquí es el nombre real de la plantilla en Meta. Ese vive en
 * una variable de entorno a propósito: Meta obliga a crear una plantilla nueva
 * para cambiarle una coma al texto, y entonces el nombre cambia —
 * «confirmacion_cita_v2»—. Con el nombre escrito en el código eso serían un
 * commit y un despliegue; con la variable es un campo en Vercel. Lo que sí está
 * aquí es QUÉ VARIABLE mirar, que es lo que no cambia nunca.
 */

/**
 * Las claves que viajan en el cuerpo del `POST`.
 *
 * Son nuestras, no de Meta: el navegador pide «la de confirmación» y el
 * servidor decide qué plantilla es eso. Van en castellano porque es lo que lee
 * quien depura una petición en el panel del navegador.
 *
 * El `as const` y el tipo que sale de él son lo que permite que el `z.enum` de
 * la ruta y los botones de la pantalla no puedan desincronizarse: añadir una
 * cuarta clave aquí hace que TypeScript exija su entrada en `PLANTILLAS` y que
 * la pantalla la pinte sola.
 */
export const CLAVES_DE_PLANTILLA = ['confirmacion', 'recordatorio', 'reagendamiento'] as const;

export type ClaveDePlantilla = (typeof CLAVES_DE_PLANTILLA)[number];

/**
 * Las variables de entorno donde está el nombre de cada plantilla.
 *
 * Escritas como literales y no como `string` para que un error de dedo en el
 * nombre de la variable sea un error de compilación y no un «plantilla no
 * configurada» en el mostrador.
 */
export type VariableDePlantilla =
  | 'WHATSAPP_TEMPLATE_CONFIRMATION'
  | 'WHATSAPP_TEMPLATE_REMINDER'
  | 'WHATSAPP_TEMPLATE_RESCHEDULE';

export interface DefinicionDePlantilla {
  /** El botón, tal como lo lee recepción. Un verbo: dice qué va a pasar. */
  etiqueta: string;
  /**
   * Qué le llega al paciente, en una línea.
   *
   * Hace falta porque una plantilla NO se puede editar antes de mandarla: Meta
   * solo acepta el texto aprobado con sus tres huecos rellenos. Quien pulsa el
   * botón no va a ver el mensaje en una caja antes de enviarlo, así que la
   * única oportunidad de saber qué manda es esta frase.
   */
  explicacion: string;
  /** Dónde está el nombre real, para poder decirlo cuando falta. */
  variableDeEntorno: VariableDePlantilla;
  /**
   * Cómo se llama en el panel de Meta, SOLO para los mensajes de error.
   *
   * No se usa para enviar —para eso está la variable de entorno— porque el
   * nombre de verdad lo decide quien administra la cuenta de Meta y puede no
   * coincidir con esto. Sirve para que un «falta configurar la plantilla» pueda
   * decir cuál es, que es lo que hay que buscar en el panel de Meta.
   */
  nombreEnMeta: string;
}

/**
 * Las tres, con el orden en que se pintan.
 *
 * El orden no es alfabético: es el de la vida de una cita —se confirma, se
 * recuerda, y solo a veces se mueve—. Reagendar va última porque es la que
 * menos se usa y la que más confunde si se pulsa por error.
 */
export const PLANTILLAS: Record<ClaveDePlantilla, DefinicionDePlantilla> = {
  confirmacion: {
    etiqueta: 'Confirmar la cita',
    explicacion: 'Le llega la confirmación con su tratamiento y el día y la hora.',
    variableDeEntorno: 'WHATSAPP_TEMPLATE_CONFIRMATION',
    nombreEnMeta: 'confirmacion_cita',
  },
  recordatorio: {
    etiqueta: 'Recordarle la cita',
    explicacion: 'Le llega el recordatorio con su tratamiento y el día y la hora.',
    variableDeEntorno: 'WHATSAPP_TEMPLATE_REMINDER',
    nombreEnMeta: 'recordatorio_cita',
  },
  reagendamiento: {
    etiqueta: 'Avisar que se movió',
    explicacion: 'Le avisa de que su cita cambió, con la fecha y la hora nuevas.',
    variableDeEntorno: 'WHATSAPP_TEMPLATE_RESCHEDULE',
    nombreEnMeta: 'cita_reprogramada',
  },
};

/** La lista en el orden de `CLAVES_DE_PLANTILLA`, para recorrerla en pantalla. */
export const PLANTILLAS_EN_ORDEN = CLAVES_DE_PLANTILLA.map(
  (clave) => [clave, PLANTILLAS[clave]] as const,
);

/**
 * Qué se guarda en el hilo cuando sale una plantilla.
 *
 * NO se guarda el texto que leyó el paciente, y no es un descuido: ese texto
 * vive en el panel de Meta, lo aprueba Meta, y aquí solo mandamos el nombre de
 * la plantilla y las tres variables. Inventar el texto completo para guardarlo
 * sería escribir en el historial clínico de la conversación algo que nadie ha
 * leído —y que dejaría de ser cierto en cuanto alguien edite la plantilla en
 * Meta, sin que nosotros nos enteráramos—.
 *
 * Así que se guarda lo que SÍ es verdad: qué aviso se mandó y con qué datos. En
 * el hilo sale como una burbuja nuestra, y quien la lee entiende a la vez que
 * fue un aviso de cita y qué decía.
 */
export function resumenDeLaPlantilla(
  clave: ClaveDePlantilla,
  nombreEnviado: string,
  variables: string[],
): string {
  return [
    `[Aviso de cita enviado con la plantilla «${nombreEnviado}»: ${PLANTILLAS[clave].etiqueta.toLowerCase()}]`,
    variables.join(' · '),
  ].join('\n');
}

/**
 * Qué hay que poner y dónde, cuando la plantilla no está configurada.
 *
 * Es un texto y no un «error de configuración» porque quien lo va a leer es la
 * recepcionista, y lo que necesita es poder reenviarle esta frase a quien
 * administra el despliegue. Dice el nombre de la variable, el nombre de la
 * plantilla en Meta y dónde se escribe, que son las tres cosas que hacen falta
 * para arreglarlo sin preguntar nada más.
 *
 * Vive aquí y no en la ruta para que la pantalla pueda decir lo mismo cuando se
 * adelanta a avisar, en vez de dos frases parecidas que no se parecen.
 */
export function porqueFaltaLaPlantilla(clave: ClaveDePlantilla): string {
  const plantilla = PLANTILLAS[clave];
  return (
    `El panel no sabe cómo se llama en Meta la plantilla de «${plantilla.etiqueta.toLowerCase()}», ` +
    `así que no la puede mandar. Falta la variable ${plantilla.variableDeEntorno} ` +
    `—su valor es el nombre de la plantilla en Meta, normalmente «${plantilla.nombreEnMeta}»—. ` +
    'Se escribe en Vercel, en Settings › Environment Variables del proyecto, y hay que ' +
    'volver a desplegar para que surta efecto.'
  );
}
