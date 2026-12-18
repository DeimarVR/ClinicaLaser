'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, MessageCircleQuestion } from 'lucide-react';

/**
 * Las preguntas del panel («¿borrar esto?», «¿lo mandamos?»), con el aspecto
 * del panel.
 *
 * Eran `window.confirm` y `window.prompt`: la caja gris del navegador que dice
 * «clinilaser.vercel.app dice», en otro idioma según el equipo, sin título y
 * con el botón de aceptar igual para «enviar un recordatorio» que para «borrar
 * una ficha clínica». Ahora es una sola pieza, montada una vez en el layout, y
 * se usa igual de fácil:
 *
 *   if (!(await confirmar({ titulo: 'Borrar la ficha', mensaje: '…', peligro: true }))) return;
 *
 * Si por lo que sea no está montada (una pantalla fuera del layout), cae a la
 * caja del navegador: peor de ver, pero la pregunta nunca se salta.
 */

interface Opciones {
  titulo: string;
  mensaje: string;
  /** Texto del botón que sigue adelante. */
  aceptar?: string;
  cancelar?: string;
  /** Borrar, anular, descartar: el botón va en rojo y con aviso. */
  peligro?: boolean;
}

interface OpcionesDeTexto extends Opciones {
  placeholder?: string;
}

type Pedido =
  | (Opciones & { tipo: 'confirmar'; resolver: (si: boolean) => void })
  | (OpcionesDeTexto & { tipo: 'texto'; resolver: (texto: string | null) => void });

let mostrar: ((pedido: Pedido) => void) | null = null;

/** Pregunta sí o no. `true` si aceptó. */
export function confirmar(opciones: Opciones): Promise<boolean> {
  if (!mostrar) return Promise.resolve(window.confirm(`${opciones.titulo}\n\n${opciones.mensaje}`));
  const abrir = mostrar;
  return new Promise((resolver) => abrir({ ...opciones, tipo: 'confirmar', resolver }));
}

/** Pide un texto. `null` si canceló; cadena (quizá vacía) si aceptó. */
export function pedirTexto(opciones: OpcionesDeTexto): Promise<string | null> {
  if (!mostrar) return Promise.resolve(window.prompt(`${opciones.titulo}\n\n${opciones.mensaje}`));
  const abrir = mostrar;
  return new Promise((resolver) => abrir({ ...opciones, tipo: 'texto', resolver }));
}

/** Se monta UNA vez, en el layout del panel. */
export function DialogoHost() {
  const [pedido, setPedido] = useState<Pedido | null>(null);
  const [texto, setTexto] = useState('');
  const botonAceptar = useRef<HTMLButtonElement>(null);
  const campo = useRef<HTMLInputElement>(null);

  useEffect(() => {
    mostrar = (nuevo) => {
      setTexto('');
      setPedido(nuevo);
    };
    return () => {
      mostrar = null;
    };
  }, []);

  useEffect(() => {
    if (!pedido) return;
    // El foco va a donde se responde: el campo, o «aceptar» (Enter acepta, Esc cancela).
    const t = setTimeout(() => (pedido.tipo === 'texto' ? campo.current : botonAceptar.current)?.focus(), 0);
    const tecla = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape') cerrar(false);
    };
    window.addEventListener('keydown', tecla);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', tecla);
    };
    // `cerrar` depende de `pedido` y `texto`; basta con re-suscribir al abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pedido]);

  if (!pedido) return null;

  function cerrar(acepto: boolean) {
    if (!pedido) return;
    if (pedido.tipo === 'confirmar') pedido.resolver(acepto);
    else pedido.resolver(acepto ? texto.trim() : null);
    setPedido(null);
  }

  const Icono = pedido.peligro ? AlertTriangle : MessageCircleQuestion;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="dialogo-titulo"
      aria-describedby="dialogo-mensaje"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(evento) => {
        if (evento.target === evento.currentTarget) cerrar(false);
      }}
    >
      <form
        className="w-full max-w-md rounded-2xl bg-surface p-6 shadow-lift"
        onSubmit={(evento) => {
          evento.preventDefault();
          cerrar(true);
        }}
      >
        <div className="flex items-start gap-4">
          <span
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${
              pedido.peligro ? 'bg-red-50 text-red-600' : 'bg-brand-100 text-brand-700'
            }`}
          >
            <Icono className="h-5 w-5" strokeWidth={1.9} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="dialogo-titulo" className="font-display text-xl leading-tight">
              {pedido.titulo}
            </h2>
            <p id="dialogo-mensaje" className="mt-2 whitespace-pre-line text-sm leading-relaxed text-muted">
              {pedido.mensaje}
            </p>
            {pedido.tipo === 'texto' && (
              <input
                ref={campo}
                value={texto}
                onChange={(evento) => setTexto(evento.target.value)}
                placeholder={pedido.placeholder}
                maxLength={300}
                className="mt-4 w-full rounded-xl border border-line bg-white px-3 py-2.5 text-sm outline-none transition-colors focus:border-brand-400 focus:ring-2 focus:ring-brand-400/25"
              />
            )}
          </div>
        </div>

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={() => cerrar(false)}
            className="rounded-xl border border-line px-5 py-2.5 text-sm font-medium transition-colors hover:bg-cream"
          >
            {pedido.cancelar ?? 'Cancelar'}
          </button>
          <button
            ref={botonAceptar}
            type="submit"
            className={
              pedido.peligro
                ? 'rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2'
                : 'btn-primary justify-center text-sm'
            }
          >
            {pedido.aceptar ?? 'Aceptar'}
          </button>
        </div>
      </form>
    </div>
  );
}
