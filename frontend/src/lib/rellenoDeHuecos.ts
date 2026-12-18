/**
 * Cómo se rellenan a mano los huecos de un mensaje del panel.
 *
 * EL PROBLEMA QUE RESUELVE. Cuando la conversación de WhatsApp no tiene ninguna
 * cita asociada, los tres botones de «Contestar desde el panel» escriben la
 * plantilla con los datos en hueco: `[NOMBRE DEL PACIENTE]`, `[TRATAMIENTO]`,
 * `[DÍA Y HORA DE LA CITA]`, `[HORA DE LA CITA]`. Hasta ahora había que
 * seleccionar esos corchetes con el ratón, borrarlos y escribir encima. Son
 * cuatro borrados a mano por mensaje, quince mensajes al día, y cada uno es una
 * oportunidad de escribir la fecha de otra forma —«el 11 de sept», «11/09», «el
 * martes»— o de dejarse media palabra dentro.
 *
 * Así que los huecos se eligen de un control y este archivo decide QUÉ TEXTO
 * entra en cada uno. No pinta nada: es lógica pura, y por eso se puede probar
 * sin navegador.
 *
 * LA REGLA QUE GOBIERNA TODO ESTE ARCHIVO: el texto que entra en el hueco tiene
 * que ser carácter por carácter el que habría escrito el mensaje automático con
 * esa misma cita. Si la fecha elegida a mano se ve distinta de la que pone el
 * bot, el centro acaba mandando dos formatos de fecha y el paciente que recibe
 * los dos cree que son dos citas. Por eso aquí no se formatea nada nuevo: todo
 * sale de `mensajesCita.ts`, que es la misma fuente que usa `textoParaElPanel`.
 *
 * Y UNA TRAMPA QUE NO SE VE A SIMPLE VISTA. El hueco
 * `[DÍA Y HORA DE LA CITA]` sale en DOS de las tres plantillas, y cada una
 * escribe la fecha con un formato distinto:
 *
 *   · la confirmación, con `fechaEnPalabras` → «viernes 11 de septiembre a las
 *     6:30 pm», que es como lo escribe el centro desde siempre;
 *   · el aviso de que la cita se movió, con `fechaLargaEnEspanol` → «viernes,
 *     11 de septiembre de 2026, 6:30 p. m.», que es el formato del aviso
 *     automático de cita reprogramada.
 *
 * Los dos están así a propósito —lo explica `textoParaElPanel`— así que un
 * único «formato de fecha» para el hueco se equivocaría en la mitad de los
 * casos. La solución está en `formatoDeLaFecha`: se mira la LÍNEA en la que
 * está el hueco y se reconoce de qué plantilla es.
 */

import {
  fechaEnPalabras,
  fechaLargaEnEspanol,
  horaEnPalabras,
  primerNombre,
  textoReagendamientoCita,
} from '@/lib/mensajesCita';
import {
  HUECOS,
  HUECO_CUANDO,
  HUECO_HORA,
  HUECO_NOMBRE,
  HUECO_TRATAMIENTO,
  ZONA_DE_LA_CLINICA,
  type HuecoDeLaPlantilla,
} from '@/lib/mensajesDelPanel';

/**
 * Los datos con los que se rellenan los huecos.
 *
 * Todos opcionales porque se rellenan de uno en uno: recepción puede haber
 * elegido ya el paciente y todavía no la hora, y el mensaje tiene que quedar
 * con el nombre puesto y el día en hueco, no bloqueado hasta tenerlo todo.
 */
export interface DatosDelRelleno {
  /**
   * El nombre COMPLETO, no el de pila.
   *
   * El recorte a primer nombre lo hace este archivo, con `primerNombre`, que es
   * la misma función que usa el mensaje automático. Si quien llama pasara ya el
   * nombre recortado, el día que el centro decidiera saludar con nombre y
   * apellido habría que acordarse de dos sitios.
   */
  nombre?: string;
  /** El tratamiento, tal como se llama en el catálogo. */
  tratamiento?: string;
  /** El instante de la cita, en UTC o como lo serializa la API. */
  cuando?: Date | string | null;
}

/**
 * El prefijo de la línea donde el aviso de cita movida pone la fecha.
 *
 * Se SACA DE LA PROPIA PLANTILLA en vez de escribirlo aquí a mano («📅 Nueva
 * fecha: »). Es la diferencia entre una copia y una derivación: el día que
 * alguien cambie ese emoji o esa palabra en `mensajesCita.ts`, esta detección
 * lo sigue sin que nadie se acuerde de venir. Una copia literal se habría
 * quedado desincronizada en silencio, y el síntoma sería una fecha con el
 * formato de la otra plantilla — nada que haga ruido en ninguna prueba que no
 * fuera exactamente esta.
 *
 * La marca es un carácter de control: no puede aparecer por casualidad dentro
 * del texto del centro, así que localizarla no tiene falsos positivos.
 */
const MARCA = '\u0001';

const PREFIJO_DE_LA_FECHA_LARGA = (() => {
  const texto = textoReagendamientoCita({
    nombre: 'N',
    centro: 'C',
    tratamiento: 'T',
    cuando: MARCA,
  });
  const linea = texto.split('\n').find((renglon) => renglon.includes(MARCA)) ?? '';
  return linea.slice(0, linea.indexOf(MARCA));
})();

/**
 * Qué formato de fecha le toca al hueco `[DÍA Y HORA DE LA CITA]` en ESTE texto.
 *
 * Se decide mirando el texto escrito y no una bandera que guarde qué botón se
 * pulsó, por el mismo motivo por el que `huecosQueFaltan` mira el texto: lo
 * único que es verdad es lo que está en la caja. Recepción puede haber pulsado
 * un botón, haberlo pisado con otro, haber pegado un mensaje de otro sitio o
 * haber borrado media plantilla. Una bandera habría ido quedándose vieja sin
 * que nada lo delatara.
 *
 * Si el prefijo saliera vacío —porque alguien reescribiera la plantilla y la
 * fecha quedara al principio de su línea— se devuelve el formato CORTO para
 * todo. Es lo prudente: con un prefijo vacío, `startsWith('')` es cierto
 * siempre y todos los mensajes pasarían a la fecha larga, incluida la
 * confirmación, que es el mensaje que más se manda.
 */
function formatoDeLaFecha(textoDeLaCaja: string): 'corta' | 'larga' {
  if (!PREFIJO_DE_LA_FECHA_LARGA) return 'corta';

  const linea = textoDeLaCaja
    .split('\n')
    .find((renglon) => renglon.includes(HUECO_CUANDO));

  return linea?.startsWith(PREFIJO_DE_LA_FECHA_LARGA) ? 'larga' : 'corta';
}

/**
 * El texto que va a entrar en un hueco concreto, o `null` si todavía no hay
 * dato con el que rellenarlo.
 *
 * `textoDeLaCaja` hace falta para el hueco de la fecha y solo para él: es de
 * donde sale a qué plantilla pertenece. Se pide siempre, y no solo en ese caso,
 * para que quien llama no tenga que saber cuál de los cuatro huecos es especial.
 */
export function textoParaElHueco(
  hueco: HuecoDeLaPlantilla,
  datos: DatosDelRelleno,
  textoDeLaCaja: string,
): string | null {
  switch (hueco) {
    case HUECO_NOMBRE: {
      /*
       * El saludo del aviso de cita movida es «Hola {nombre},» y lleva el
       * primer nombre, no el completo: así lo escribe el mensaje automático.
       * Un «Hola (nombre) (nombre) (nombre) (nombre),» en un WhatsApp suena a carta
       * del banco, que es justo lo contrario de lo que busca ese texto.
       */
      const nombre = primerNombre(datos.nombre ?? '');
      return nombre || null;
    }

    case HUECO_TRATAMIENTO:
      return datos.tratamiento?.trim() || null;

    case HUECO_CUANDO:
      if (!datos.cuando) return null;
      return formatoDeLaFecha(textoDeLaCaja) === 'larga'
        ? fechaLargaEnEspanol(datos.cuando, ZONA_DE_LA_CLINICA)
        : fechaEnPalabras(datos.cuando, ZONA_DE_LA_CLINICA);

    case HUECO_HORA:
      if (!datos.cuando) return null;
      return horaEnPalabras(datos.cuando, ZONA_DE_LA_CLINICA);
  }
}

/**
 * Pone el valor en TODAS las apariciones del hueco.
 *
 * Todas y no la primera: una plantilla trae cada hueco una sola vez, pero el
 * texto de la caja no tiene por qué ser una plantilla intacta —se puede pegar,
 * duplicar un párrafo o rellenar dos veces—. Si se sustituyera solo la primera,
 * la segunda se quedaría dentro, el envío seguiría bloqueado por
 * `huecosQueFaltan` y el selector ya no la ofrecería: recepción se quedaría con
 * un mensaje imposible de enviar y sin ningún botón que lo arregle.
 *
 * Se usa `split`/`join` y no una expresión regular a propósito: los huecos
 * llevan corchetes, que en una regex significan otra cosa, y escaparlos a mano
 * es una línea más que puede salir mal.
 */
export function rellenarHueco(
  textoDeLaCaja: string,
  hueco: HuecoDeLaPlantilla,
  valor: string,
): string {
  return textoDeLaCaja.split(hueco).join(valor);
}

/**
 * Rellena de golpe los huecos para los que ya hay dato, y deja los demás.
 *
 * Es lo que llama el diálogo al aceptar: recepción elige lo que puede y el
 * resto sigue en hueco, a la vista y con el envío bloqueado. Un «rellena todo o
 * nada» obligaría a tener paciente, tratamiento y hora para poder poner
 * siquiera el nombre, y hay mensajes —el recordatorio— que solo necesitan la
 * hora.
 *
 * El orden del recorrido importa: la fecha se mira ANTES de sustituir nada que
 * pudiera cambiar la línea en la que está, y como ningún valor que se inserta
 * contiene un salto de línea, el `[DÍA Y HORA DE LA CITA]` sigue en su renglón
 * mientras se le busca el formato. Por eso `textoParaElHueco` recibe el texto
 * que hay en ese momento y no el original.
 */
export function rellenarHuecos(textoDeLaCaja: string, datos: DatosDelRelleno): string {
  let texto = textoDeLaCaja;

  for (const hueco of HUECOS) {
    if (!texto.includes(hueco)) continue;
    const valor = textoParaElHueco(hueco, datos, texto);
    if (valor === null) continue;
    texto = rellenarHueco(texto, hueco, valor);
  }

  return texto;
}

/**
 * ¿Para rellenar los huecos que quedan hace falta una cita, o basta un nombre?
 *
 * Lo necesita la pantalla para no pedir el tratamiento y la hora cuando el
 * único hueco pendiente es el nombre —el caso del aviso de cita movida al que
 * solo le falta a quién va dirigido—. Pedir cuatro datos para rellenar uno es
 * la clase de formulario que acaba rellenándose a mano otra vez.
 */
export function quePideCadaHueco(hueco: HuecoDeLaPlantilla): 'nombre' | 'tratamiento' | 'cita' {
  if (hueco === HUECO_NOMBRE) return 'nombre';
  if (hueco === HUECO_TRATAMIENTO) return 'tratamiento';
  return 'cita';
}
