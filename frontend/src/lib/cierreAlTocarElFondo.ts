import type { MouseEvent } from 'react';

/**
 * Para las ventanas del panel que se cierran al tocar el fondo oscuro.
 *
 * Se cerraban con `onClick` y «si el clic fue en el fondo». El problema: al
 * seleccionar texto dentro de un campo y soltar el botón fuera de la ventana,
 * el navegador manda el clic al ancestro común —el fondo— y la ventana se
 * cerraba con todo lo escrito (21/12, «Nuevo tratamiento»). Ahora se cierra
 * solo si el botón se APRETÓ y se SOLTÓ sobre el fondo.
 *
 * Uso: `<div className="fixed inset-0 …" {...cierreAlTocarElFondo(onCerrar)}>`
 */
export function cierreAlTocarElFondo(cerrar: () => void) {
  return {
    onMouseDown: (evento: MouseEvent<HTMLElement>) => {
      evento.currentTarget.dataset.empezoEnElFondo = evento.target === evento.currentTarget ? '1' : '';
    },
    onClick: (evento: MouseEvent<HTMLElement>) => {
      const empezoEnElFondo = evento.currentTarget.dataset.empezoEnElFondo === '1';
      evento.currentTarget.dataset.empezoEnElFondo = '';
      if (empezoEnElFondo && evento.target === evento.currentTarget) cerrar();
    },
  };
}
