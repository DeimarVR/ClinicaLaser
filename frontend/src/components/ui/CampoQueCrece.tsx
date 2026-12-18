'use client';

import { useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react';

/**
 * Un campo de texto que baja en vez de seguir de largo.
 *
 * Un `<input>` de una línea empuja lo escrito hacia la izquierda: quien escribe
 * una nota larga deja de ver el principio, y al revisar antes de guardar no
 * puede leer de un vistazo lo que puso. Con un `<textarea>` el texto se parte en
 * renglones, y ajustando la altura al contenido no aparece la barra interna que
 * vuelve a esconder la mitad.
 *
 * El alto se recalcula en cada cambio: primero se pone en `auto` para que el
 * navegador vuelva a medir de cero (si no, `scrollHeight` nunca baja al borrar
 * texto y el campo se quedaría estirado), y luego se fija al contenido real.
 * `useLayoutEffect` para que pase antes de pintar, sin parpadeo.
 */
type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows'> & {
  /** Renglones visibles cuando está vacío. */
  minimoRenglones?: number;
  /** Tope de alto antes de permitir scroll interno, en renglones. */
  maximoRenglones?: number;
};

export function CampoQueCrece({
  minimoRenglones = 1,
  maximoRenglones = 10,
  value,
  className = '',
  ...resto
}: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const campo = ref.current;
    if (!campo) return;

    const estilo = window.getComputedStyle(campo);
    const renglon = Number.parseFloat(estilo.lineHeight) || 20;
    const relleno =
      Number.parseFloat(estilo.paddingTop) +
      Number.parseFloat(estilo.paddingBottom) +
      Number.parseFloat(estilo.borderTopWidth) +
      Number.parseFloat(estilo.borderBottomWidth);

    campo.style.height = 'auto';
    const tope = renglon * maximoRenglones + relleno;
    const alto = Math.min(campo.scrollHeight, tope);
    campo.style.height = `${alto}px`;
    // Solo aparece barra si de verdad se pasó del tope.
    campo.style.overflowY = campo.scrollHeight > tope ? 'auto' : 'hidden';
  }, [value, maximoRenglones]);

  return (
    <textarea
      {...resto}
      ref={ref}
      value={value}
      rows={minimoRenglones}
      className={`resize-none break-words ${className}`}
    />
  );
}
