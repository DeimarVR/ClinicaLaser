'use client';

import { useEffect, useRef } from 'react';

/**
 * Volver a preguntar cada pocos segundos, para que una pantalla se parezca a
 * WhatsApp sin recargar.
 *
 * POR QUÉ UNA CONSULTA REPETIDA Y NO UNA CONEXIÓN ABIERTA. Lo natural para esto
 * sería SSE o un websocket: el servidor avisa y la pantalla se entera en el
 * momento. No se puede. Esto se despliega en Vercel Hobby, donde una función
 * tiene un tope de duración y la conexión se corta sola a los pocos segundos; la
 * pantalla pasaría la mitad del tiempo reconectando y la otra mitad sin avisos,
 * que es peor que preguntar cada quince segundos. Un websocket además necesita un
 * servicio aparte que hay que pagar y mantener.
 *
 * Y POR QUÉ ESTE ARCHIVO EXISTE en vez de un `setInterval` en la pantalla. Un
 * `setInterval` que pide datos es fácil de escribir y tiene cuatro problemas que
 * solo se ven en producción, los cuatro resueltos aquí:
 *
 * 1. CON LA PESTAÑA ESCONDIDA SIGUE PREGUNTANDO. El panel se queda abierto en una
 *    pestaña del mostrador toda la tarde mientras se trabaja en otra. Cada
 *    consulta es una invocación de función en Vercel, y en Hobby están contadas:
 *    una pestaña olvidada el fin de semana se come la cuota del mes entero sin que
 *    nadie esté mirando la pantalla. Aquí el reloj se para cuando la pestaña deja
 *    de estar visible y arranca con una consulta inmediata al volver, que además
 *    es lo que la persona espera: vuelve a la pestaña y lo ve al día.
 *
 * 2. SE APILAN. Si la consulta tarda más que el intervalo —una red mala del
 *    mostrador, una función fría— el `setInterval` lanza la siguiente encima. Tres
 *    minutos después hay doce peticiones en vuelo, y las respuestas llegan
 *    desordenadas: la pantalla puede acabar enseñando datos más viejos que los que
 *    ya tenía. Aquí no se dispara una consulta si la anterior no ha terminado.
 *
 * 3. UN FALLO DE RED PINTA LA PANTALLA DE ROJO. Un corte de dos segundos no es
 *    una noticia, y un aviso de error cada quince segundos hace que se dejen de
 *    leer los avisos de verdad. Aquí los fallos se reintentan en silencio y solo
 *    se avisa cuando se encadenan varios: si falla tres veces seguidas ya no es
 *    un hipo, es que no hay red o el servidor está caído, y entonces sí hay que
 *    decirlo porque lo que se ve en pantalla está viejo.
 *
 * 4. EL CIERRE SE QUEDA CON LA FUNCIÓN VIEJA. Si `consultar` se pasa tal cual a
 *    `setInterval`, el reloj se reinicia cada vez que esa función cambia de
 *    identidad —y una función que depende de un filtro cambia en cada tecla—.
 *    Aquí se guarda en una referencia: el reloj no se reinicia nunca y siempre
 *    llama a la versión de ahora.
 */

/**
 * Cada cuánto se pregunta.
 *
 * Quince segundos es lo acordado con el centro, y es un acuerdo entre dos cosas
 * que tiran en sentidos opuestos: un mensaje de WhatsApp que tarda medio minuto
 * en aparecer ya se siente roto, y cada consulta cuesta una invocación de función.
 * Con quince segundos, una pantalla abierta ocho horas son unas dos mil
 * consultas; con cinco, seis mil.
 */
export const CADA_CUANTO_MS = 15_000;

/** Cuántos fallos seguidos hacen falta para decir algo en pantalla. */
const FALLOS_PARA_AVISAR = 3;

export interface OpcionesDeRefresco {
  /**
   * La consulta. Recibe una señal para poder abortar cuando la pantalla se
   * cierra: una respuesta que llega después de desmontar intenta escribir en un
   * estado que ya no existe.
   */
  consultar: (signal: AbortSignal) => Promise<void>;
  /**
   * `false` apaga el refresco sin desmontar nada.
   *
   * Hace falta de verdad: la pantalla de WhatsApp tiene dos pestañas, y estando
   * en la de la web no hay ninguna razón para seguir preguntando por
   * conversaciones. Y la lista no se refresca hasta que no se ha leído la
   * dirección, para no pedir sin filtro algo que se va a volver a pedir.
   */
  activo?: boolean;
  cadaMs?: number;
  /**
   * Se llama cuando los fallos se encadenan, y en cada fallo a partir de ahí.
   * Recibe cuántos van seguidos.
   */
  alFallarVariasVeces?: (seguidos: number) => void;
  /**
   * Se llama en la primera consulta que vuelve a salir bien después de haber
   * avisado. Sirve para quitar el aviso: un error que se queda en pantalla cuando
   * ya hay red hace creer que los datos están viejos cuando no lo están.
   */
  alVolverAFuncionar?: () => void;
}

/**
 * Todo el comportamiento, SIN React.
 *
 * Está separado del hook por una razón práctica: así se puede probar. Un hook
 * solo corre dentro de un componente montado, y para comprobar las cuatro cosas
 * de arriba —que no se apila, que para con la pestaña escondida, que reintenta en
 * silencio y que avisa al tercer fallo— habría que montar media pantalla con un
 * DOM falso. Siendo una función normal que arranca un reloj y devuelve cómo
 * pararlo, la prueba es dispararla con `cadaMs` de 20 y mirar lo que hace.
 *
 * Lee `document` del entorno porque es lo que tiene a mano un navegador; la
 * prueba le pone un doble con `visibilityState` y los dos `addEventListener`.
 *
 * Devuelve la función de parada. Llamarla deja el reloj quitado, el oyente
 * desenganchado y la consulta en vuelo abortada.
 */
export function arrancarRefresco(opciones: OpcionesDeRefresco): () => void {
  const {
    consultar,
    cadaMs = CADA_CUANTO_MS,
    alFallarVariasVeces,
    alVolverAFuncionar,
  } = opciones;

  /*
   * `enVuelo` es el antiapilamiento y `vivo` el antifantasma. Son dos cosas
   * distintas: la primera impide lanzar una consulta mientras otra va, la
   * segunda impide que una consulta que ya salió escriba algo después de que la
   * pantalla se haya cerrado.
   */
  let enVuelo = false;
  let vivo = true;
  let seguidos = 0;
  let avisado = false;
  const control = new AbortController();

  const preguntar = async () => {
    if (!vivo || enVuelo) return;
    /*
     * Con la pestaña escondida no se pregunta, ni aunque el reloj dispare. El
     * reloj se para abajo, pero entre que la pestaña se esconde y el navegador
     * entrega el evento puede quedar un disparo en cola.
     */
    if (document.visibilityState === 'hidden') return;

    enVuelo = true;
    try {
      await consultar(control.signal);
      if (!vivo) return;
      seguidos = 0;
      if (avisado) {
        avisado = false;
        alVolverAFuncionar?.();
      }
    } catch (fallo) {
      if (!vivo || control.signal.aborted) return;
      /*
       * Un aborto no es un fallo de red: lo hemos pedido nosotros al cerrar la
       * pantalla o al cambiar un filtro. Contarlo como fallo haría que cambiar
       * de pestaña tres veces seguidas sacara un aviso de «sin conexión».
       */
      if ((fallo as Error)?.name === 'AbortError') return;

      seguidos += 1;
      if (seguidos >= FALLOS_PARA_AVISAR) {
        avisado = true;
        alFallarVariasVeces?.(seguidos);
      }
    } finally {
      enVuelo = false;
    }
  };

  let reloj: ReturnType<typeof setInterval> | null = null;

  const arrancarReloj = () => {
    if (reloj === null) reloj = setInterval(() => void preguntar(), cadaMs);
  };
  const pararReloj = () => {
    if (reloj !== null) {
      clearInterval(reloj);
      reloj = null;
    }
  };

  const alCambiarVisibilidad = () => {
    if (document.visibilityState === 'visible') {
      /*
       * Al volver: una consulta YA, y después el reloj. Esperar quince segundos
       * a que el reloj dispare es lo que hace que la pantalla se sienta muerta
       * justo en el momento en que alguien vuelve a mirarla.
       */
      void preguntar();
      arrancarReloj();
    } else {
      pararReloj();
    }
  };

  document.addEventListener('visibilitychange', alCambiarVisibilidad);

  /*
   * Al arrancar NO se consulta: quien usa esto acaba de cargar los datos por su
   * cuenta, y preguntar otra vez en el mismo instante es una consulta regalada en
   * cada entrada a la pantalla. El reloj solo arranca si la pestaña está visible
   * — arrancar en una pestaña de fondo pasa de verdad, con los enlaces abiertos
   * en pestaña nueva.
   */
  if (document.visibilityState === 'visible') arrancarReloj();

  return () => {
    vivo = false;
    pararReloj();
    document.removeEventListener('visibilitychange', alCambiarVisibilidad);
    control.abort();
  };
}

export function useRefrescoPeriodico(opciones: OpcionesDeRefresco): void {
  const { activo = true, cadaMs = CADA_CUANTO_MS } = opciones;

  /*
   * Las funciones van a una referencia y se leen desde dentro del efecto. Es lo
   * que permite que el efecto dependa solo de `activo` y `cadaMs`: así el reloj no
   * se reinicia porque la pantalla se haya vuelto a pintar, que es lo que pasaría
   * con `consultar` en las dependencias —una función que depende de un filtro
   * cambia de identidad en cada tecla—.
   */
  const ultimas = useRef(opciones);
  ultimas.current = opciones;

  useEffect(() => {
    if (!activo) return;

    return arrancarRefresco({
      cadaMs,
      consultar: (signal) => ultimas.current.consultar(signal),
      alFallarVariasVeces: (seguidos) => ultimas.current.alFallarVariasVeces?.(seguidos),
      alVolverAFuncionar: () => ultimas.current.alVolverAFuncionar?.(),
    });
  }, [activo, cadaMs]);
}
