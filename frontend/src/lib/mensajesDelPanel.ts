/**
 * Los mensajes que los botones rápidos escriben en la caja de «Contestar desde
 * el panel».
 *
 * Qué problema resuelve: contestarle a un paciente que pregunta por su cita son
 * doce renglones con la sede, el día, el teléfono y la despedida del centro.
 * Escribirlos a mano quince veces al día garantiza dos cosas —que se escriban
 * mal y que se escriban distinto cada vez—, y el centro lleva años cuidando que
 * ese texto suene exactamente igual salga por donde salga. Los botones rellenan
 * la caja con el texto ya hecho y recepción solo revisa y envía.
 *
 * RELLENAR NO ENVÍA, y eso es la mitad del diseño. El texto cae en la caja, se
 * puede leer, corregir, añadirle una frase o borrarlo entero. Un botón que
 * mandara el mensaje de un clic sería un botón que manda el mensaje equivocado
 * de un clic, y por WhatsApp no hay forma de retirarlo.
 *
 * Aquí NO se escribe ningún texto nuevo: todo sale de `mensajesCita.ts`, que es
 * donde vive la redacción del centro, palabra por palabra. Este archivo solo
 * decide con qué datos se rellena y qué hacer cuando no hay datos.
 *
 * Y lo que estos textos NO dicen, por las reglas del bot: no hay precios, no hay
 * diagnósticos y no hay promesas de resultado. No es una restricción de estilo
 * —un precio por WhatsApp se convierte en una reclamación en el mostrador, y
 * cualquier frase sobre lo que va a pasar con el pelo de alguien es un acto
 * médico que no se hace por chat—. Los tres mensajes hablan solo de logística:
 * cuándo, dónde y a qué número llamar.
 */

import {
  fechaEnPalabras,
  fechaLargaEnEspanol,
  horaEnPalabras,
  primerNombre,
  textoConfirmacionCita,
  textoReagendamientoCita,
  textoRecordatorioCita,
  whatsappEnPalabras,
} from '@/lib/mensajesCita';
import { MEMBRETE } from '@/lib/facturacion';
import { SITE } from '@/lib/config';
import type { ClaveDePlantilla } from '@/lib/plantillasWhatsapp';

/**
 * La zona de la clínica, escrita y no leída del navegador.
 *
 * Es el mismo criterio que la agenda y los recordatorios: alguien revisando el
 * panel desde otro país no puede hacer que el mensaje le diga al paciente una
 * hora que no es. Va como constante y no como parámetro porque no hay ningún
 * caso en que sea otra: la clínica está en Pasto.
 */
export const ZONA_DE_LA_CLINICA = 'America/Bogota';

/**
 * El mismo valor con el nombre corto, para no reescribir las llamadas de abajo.
 *
 * Se exporta el de arriba y no este porque `rellenoDeHuecos.ts` —que completa
 * los huecos a mano— tiene que escribir las fechas en la MISMA zona que estas
 * plantillas. Con dos constantes, una cita escrita por el botón y la misma
 * cita escrita a mano podían salir con una hora de diferencia el día que
 * alguien tocara una de las dos.
 */
const ZONA = ZONA_DE_LA_CLINICA;

/**
 * Lo que la pantalla sabe de la cita de la conversación.
 *
 * Es exactamente el campo `cita` que devuelve el `GET` de la conversación, sin
 * nada más. En concreto NO tiene el `manageToken`, y por eso el mensaje de
 * reagendamiento sale sin el enlace para gestionar la cita: no se inventa un
 * enlace con un token que no tenemos.
 */
export interface CitaDeLaConversacion {
  paciente: string;
  tratamiento: string;
  /** El instante de la cita, como lo serializa la API. */
  cuando: string | Date;
}

/**
 * Los huecos de la plantilla a mano.
 *
 * CÓMO SE DECIDIÓ ESTO. Cuando la conversación no tiene ninguna cita asociada
 * —porque la cita se agendó por teléfono, o porque el paciente escribe por otra
 * cosa— había dos salidas: apagar los botones con una explicación, o rellenar la
 * plantilla con huecos. Se eligió lo segundo, y por un motivo que se ve en el
 * mostrador: la mayoría de las citas de este centro NO las agenda el bot, las
 * agenda la recepcionista por teléfono, así que apagar los botones los apagaría
 * justo en el caso más frecuente y dejaría a recepción escribiendo doce
 * renglones a mano otra vez. El texto largo —la sede, el teléfono, la
 * despedida— es lo que de verdad cuesta escribir, y ese sí lo tenemos.
 *
 * Lo que compensa el riesgo es que los huecos GRITAN: van en mayúsculas, entre
 * corchetes, y la pantalla no deja enviar un mensaje que todavía los tenga
 * dentro (ver `huecosQueFaltan`). Un hueco sin rellenar no sale al paciente: se
 * convierte en un aviso que dice cuál falta.
 *
 * Con las PLANTILLAS de Meta la decisión es la contraria y está en la ruta: una
 * plantilla no se puede revisar antes de enviarla ni corregir después, así que
 * ahí sin cita no hay botón.
 */
export const HUECO_NOMBRE = '[NOMBRE DEL PACIENTE]';
export const HUECO_TRATAMIENTO = '[TRATAMIENTO]';
export const HUECO_CUANDO = '[DÍA Y HORA DE LA CITA]';
export const HUECO_HORA = '[HORA DE LA CITA]';

/** Todos los huecos, para poder buscarlos en un texto ya escrito. */
export const HUECOS = [HUECO_NOMBRE, HUECO_TRATAMIENTO, HUECO_CUANDO, HUECO_HORA] as const;

/**
 * Uno de los cuatro huecos, como tipo.
 *
 * Existe para que quien rellena un hueco no pueda pasar una cadena cualquiera:
 * los selectores de la pantalla trabajan con ESTOS cuatro valores y con
 * ninguno más, y un `string` suelto habría dejado que un typo —«[TRATAMIENTOS]»—
 * compilara y no sustituyera nada, que es el fallo más difícil de ver aquí
 * porque la pantalla se queda igual sin decir nada.
 */
export type HuecoDeLaPlantilla = (typeof HUECOS)[number];

/**
 * Los huecos que siguen sin rellenar en lo que hay escrito en la caja.
 *
 * Es lo que impide que un «[DÍA Y HORA DE LA CITA]» le llegue a un paciente. Se
 * mira el texto de la caja y no una bandera interna a propósito: recepción puede
 * haber rellenado la mitad, haber borrado el mensaje y escrito otro, o haber
 * pegado algo de otro sitio. Lo único que es verdad es lo que está escrito.
 */
export function huecosQueFaltan(texto: string): HuecoDeLaPlantilla[] {
  /*
   * Devuelve los huecos CON TIPO y no un `string[]`, que es lo que devolvía
   * antes. El cambio es para quien los rellena: los selectores preguntan «¿está
   * el hueco del nombre?» comparando contra las constantes, y con una lista de
   * cadenas sueltas una comparación con un valor que no fuera ninguno de los
   * cuatro compilaba sin protestar y simplemente no encontraba nada.
   */
  return HUECOS.filter((hueco) => texto.includes(hueco));
}

/** El pie común de los mensajes: cómo firma el centro y dónde atiende. */
function datosDelCentro() {
  return {
    centro: SITE.nombreEnMensajes,
    sede: SITE.addressFallback,
    whatsapp: whatsappEnPalabras(MEMBRETE.telefono),
  };
}

/**
 * El texto de uno de los tres botones, listo para caer en la caja.
 *
 * `cita` puede ser nula y eso NO es un error: devuelve la misma plantilla con
 * los huecos puestos. Quien llama no tiene que decidir nada.
 *
 * Las claves son las mismas que las de las plantillas de Meta
 * (`ClaveDePlantilla`) y eso es a propósito: los tres botones son los mismos
 * tres mensajes, y lo único que cambia es por dónde salen —texto libre dentro de
 * las 24 horas, plantilla aprobada fuera—. Con dos juegos de claves, el día que
 * se añadiera un cuarto mensaje habría que acordarse de los dos.
 */
export function textoParaElPanel(
  clave: ClaveDePlantilla,
  cita: CitaDeLaConversacion | null,
): string {
  const centro = datosDelCentro();

  switch (clave) {
    case 'confirmacion':
      return textoConfirmacionCita({
        ...centro,
        cuando: cita ? fechaEnPalabras(cita.cuando, ZONA) : HUECO_CUANDO,
      });

    case 'recordatorio':
      /*
       * El recordatorio dice «mañana» en su primera línea, que es cierto cuando
       * lo manda la tarea de la víspera. Mandado a mano puede no serlo, y por eso
       * lo que se rellena es solo la hora: si recepción lo usa dos días antes,
       * la frase que hay que corregir está a la vista en la caja antes de enviar.
       * Cambiar el texto aquí para que no dijera «mañana» sería tener dos
       * recordatorios distintos circulando, que es justo lo que `mensajesCita`
       * viene a evitar.
       */
      return textoRecordatorioCita({
        ...centro,
        hora: cita ? horaEnPalabras(cita.cuando, ZONA) : HUECO_HORA,
      });

    case 'reagendamiento':
      /*
       * Este sale con `fechaLargaEnEspanol` y no con `fechaEnPalabras` porque es
       * el formato del aviso automático de cita movida (`buildRescheduleText`).
       * El paciente a quien se le movió la cita una vez por la agenda y otra
       * desde aquí recibe el mismo mensaje las dos veces.
       */
      return textoReagendamientoCita({
        nombre: cita ? primerNombre(cita.paciente) : HUECO_NOMBRE,
        centro: centro.centro,
        tratamiento: cita ? cita.tratamiento : HUECO_TRATAMIENTO,
        cuando: cita ? fechaLargaEnEspanol(cita.cuando, ZONA) : HUECO_CUANDO,
      });
  }
}

/**
 * Qué dice cada botón de texto libre, y qué avisa cuando no hay cita.
 *
 * Las etiquetas NO son las mismas que las de `PLANTILLAS`: aquí el mensaje se
 * va a poder leer y corregir antes de enviarlo, así que el botón promete
 * «escribir», no «mandar». La diferencia importa porque los dos juegos de
 * botones aparecen en el mismo sitio de la pantalla según la hora del día, y
 * confundirlos sería creer que se mandó algo que está esperando en una caja.
 */
export const BOTONES_DE_TEXTO: Record<ClaveDePlantilla, string> = {
  confirmacion: 'Escribir la confirmación',
  recordatorio: 'Escribir el recordatorio',
  reagendamiento: 'Escribir que se movió',
};
