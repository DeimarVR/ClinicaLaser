'use client';

import { useEffect } from 'react';

/**
 * Lee los filtros que vienen en la dirección y los aplica a la pantalla.
 *
 * Existe porque el asistente navega con los filtros puestos —«cuántos kapilsan
 * quedan» lleva a `/admin/inventario?q=kapilsan`— y las pantallas los estaban
 * ignorando: llegaban a la pantalla correcta y mostraban todo, como si no se
 * hubiera pedido nada.
 *
 * Tres decisiones, y las tres tienen motivo:
 *
 * 1. Se lee de `window.location.search` y NO con `useSearchParams`. Ese hook
 *    obliga a envolver la pantalla en un `Suspense` y la saca del
 *    prerenderizado; las pantallas del panel se construyen estáticas y romper
 *    eso por un filtro que se aplica una vez no sale a cuenta.
 *
 * 2. Después se limpia la dirección. Así, recargar la página no vuelve a
 *    aplicar un filtro viejo que la persona ya quitó a mano.
 *
 * 3. Se escucha además el evento `clinilaser:parametros`. Es lo que resuelve el
 *    caso que de otro modo falla en silencio: si ya estás EN inventario y
 *    pides «cuántos kapilsan quedan», React no vuelve a montar la pantalla
 *    —es la misma— y un efecto de montaje no se enteraría nunca. El asistente
 *    dispara ese evento al navegar y aquí se vuelve a leer.
 *
 *    El evento lleva dentro la dirección a la que se va. No es un adorno: la
 *    dirección del navegador no ha cambiado todavía cuando el evento sale, así
 *    que leerla en ese momento daría la anterior. Y sirve para descartar los
 *    avisos que van a otra pantalla.
 */
export const EVENTO_PARAMETROS = 'clinilaser:parametros';

export function useParametrosDeLaUrl(aplicar: (parametros: URLSearchParams) => void) {
  useEffect(() => {
    const leer = (evento?: Event) => {
      const destino = (evento as CustomEvent<string> | undefined)?.detail;

      let busqueda: string;
      if (typeof destino === 'string') {
        // El ancla no es parte de la ruta ni de los filtros; fuera antes de nada.
        const sinAncla = destino.split('#')[0];
        const corte = sinAncla.indexOf('?');
        const ruta = (corte === -1 ? sinAncla : sinAncla.slice(0, corte)).replace(/\/+$/, '') || '/';
        const cola = corte === -1 ? '' : sinAncla.slice(corte + 1);
        // El aviso es para otra pantalla: aquí no se toca nada.
        if (ruta !== (window.location.pathname.replace(/\/+$/, '') || '/')) return;
        busqueda = cola;
      } else {
        busqueda = window.location.search;
      }

      const parametros = new URLSearchParams(busqueda);

      /*
       * Al MONTAR, una dirección sin parámetros no es una orden: es alguien que
       * entró por el menú. No se toca nada.
       *
       * Pero si el aviso viene del asistente y trae la pantalla SIN filtros,
       * eso sí es una orden —«llévame a inventario»— y hay que atenderla
       * aunque esté vacía: es la única forma de soltar un filtro que quedó
       * puesto de la pregunta anterior. Sin esto, pedir «qué hay que comprar» y
       * después «llévame a inventario» dejaba la pantalla clavada en los
       * mínimos mientras el chat decía que te llevaba.
       */
      const vieneDelAsistente = typeof destino === 'string';
      if (![...parametros.keys()].length && !vieneDelAsistente) return;

      aplicar(parametros);

      /*
       * Y se limpia la dirección, SIEMPRE y además en diferido.
       *
       * Había un `if (window.location.search)` y se saltaba justo el caso más
       * frecuente: cuando el asistente navega estando ya en esta pantalla, el
       * aviso llega ANTES de que Next haya escrito la dirección nueva, así que
       * aquí todavía se lee la vieja —vacía— y no se limpiaba nada. Un segundo
       * después, Next pintaba en la barra la cédula, el teléfono y el correo
       * del paciente, y ahí se quedaban: a la vista en la pantalla del
       * mostrador y guardados en el historial del navegador, que en un equipo
       * compartido los autocompleta después a cualquiera.
       *
       * La limpieza en diferido corre cuando la dirección ya es la definitiva.
       * La inmediata cubre el montaje normal, donde no hay nada que esperar.
       */
      const limpiar = () => {
        if (window.location.search) {
          window.history.replaceState(null, '', window.location.pathname);
        }
      };
      limpiar();
      setTimeout(limpiar, 0);
    };

    /*
     * El oyente se registra ANTES de la primera lectura. Al revés, si `aplicar`
     * fallaba, no llegaba a registrarse y el camino del evento quedaba muerto
     * para toda la vida de la pantalla; además la función de limpieza no se
     * devolvía y el error se llevaba la pantalla por delante. Lo que llega aquí
     * lo escribió un modelo: puede venir cualquier cosa.
     */
    window.addEventListener(EVENTO_PARAMETROS, leer);
    try {
      leer();
    } catch (fallo) {
      console.error('[parametros] no se pudieron aplicar los filtros de la dirección', fallo);
    }
    return () => window.removeEventListener(EVENTO_PARAMETROS, leer);
    /*
     * A propósito sin `aplicar` en las dependencias: casi siempre llega como
     * una función nueva en cada render, y meterla aquí volvería a aplicar el
     * filtro en bucle.
     */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Lee un booleano escrito como lo escribe una dirección: `?soloBajos=true`. */
export function siDice(parametros: URLSearchParams, clave: string): boolean {
  const valor = parametros.get(clave);
  return valor === 'true' || valor === '1';
}

/** Un texto con algo dentro, ya recortado, o null. */
export function texto(parametros: URLSearchParams, clave: string): string | null {
  const valor = parametros.get(clave)?.trim();
  return valor ? valor : null;
}

/** Una fecha YYYY-MM-DD, o null si viene cualquier otra cosa. */
export function fecha(parametros: URLSearchParams, clave: string): string | null {
  const valor = parametros.get(clave)?.trim();
  return valor && /^\d{4}-\d{2}-\d{2}$/.test(valor) ? valor : null;
}
