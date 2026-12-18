'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';

/**
 * Un campo de texto con una lista de sugerencias que se puede tocar.
 *
 * Existe porque el `<datalist>` del navegador no sirve en el teléfono. En el
 * escritorio se comporta; en el móvil se abre como una lámina a pantalla
 * completa, se sale del formulario y tapa lo que se estaba llenando. Y no hay
 * forma de darle estilo: es el navegador quien lo dibuja.
 *
 * Esto es lo mismo pero dibujado por nosotros: pegado al campo, del ancho del
 * campo, con altura máxima y su propio scroll. Se ve igual en el computador del
 * mostrador y en el celular.
 *
 * Lo que NO cambia es que se puede escribir cualquier cosa. La lista ayuda; no
 * obliga. En el mostrador se cobran conceptos que no están en ningún catálogo,
 * y un desplegable cerrado dejaría de servir el día que cobren algo nuevo.
 */

export interface Sugerencia {
  /** Lo que queda escrito en el campo al elegirla. */
  valor: string;
  /** La línea de abajo, más chica: «Tratamiento · $ 180.000». */
  detalle?: string;
}

interface Props {
  valor: string;
  onEscribir: (valor: string) => void;
  sugerencias: Sugerencia[];
  placeholder?: string;
  /** Las clases del `<input>`, para que se vea igual que los de al lado. */
  className?: string;
  etiqueta: string;
  id?: string;
  inputMode?: 'text' | 'search';
  /** Cuántas se dibujan como mucho. Las demás aparecen al seguir escribiendo. */
  tope?: number;
}

/** Sin tildes y en minúscula, para comparar como compara la gente. */
function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Cuántos píxeles hacen falta debajo del campo para que valga la pena abrir
 * hacia abajo. Menos que esto y solo se verían una o dos opciones cortadas.
 */
const ESPACIO_MINIMO = 200;

export function CampoConSugerencias({
  valor,
  onEscribir,
  sugerencias,
  placeholder,
  className,
  etiqueta,
  id,
  inputMode,
  tope = 40,
}: Props) {
  const generado = useId();
  const idLista = `${id ?? generado}-sugerencias`;

  const contenedor = useRef<HTMLDivElement>(null);
  const campo = useRef<HTMLInputElement>(null);
  const lista = useRef<HTMLUListElement>(null);

  const [abierto, setAbierto] = useState(false);
  const [activo, setActivo] = useState(-1);
  const [haciaArriba, setHaciaArriba] = useState(false);

  /**
   * Filtra por palabras sueltas, no por el texto entero: escribir «capilar
   * meso» encuentra «Mesoterapia capilar». Con `includes` a secas habría que
   * acertar el orden, que es justo lo que uno no recuerda.
   */
  const visibles = useMemo(() => {
    const palabras = normalizar(valor).split(/\s+/).filter(Boolean);
    if (palabras.length === 0) return sugerencias.slice(0, tope);

    return sugerencias
      .filter((sugerencia) => {
        const texto = normalizar(`${sugerencia.valor} ${sugerencia.detalle ?? ''}`);
        return palabras.every((palabra) => texto.includes(palabra));
      })
      .slice(0, tope);
  }, [sugerencias, valor, tope]);

  // Si la lista cambia bajo los pies, la opción marcada deja de tener sentido.
  useEffect(() => setActivo(-1), [valor]);

  /**
   * En el teléfono, con el teclado abierto, abajo casi no queda sitio. Se mide
   * al abrir y, si arriba hay más aire, la lista sale hacia arriba.
   */
  useEffect(() => {
    if (!abierto || !campo.current) return;
    const caja = campo.current.getBoundingClientRect();
    const abajo = window.innerHeight - caja.bottom;
    setHaciaArriba(abajo < ESPACIO_MINIMO && caja.top > abajo);
  }, [abierto]);

  // La opción marcada con las flechas tiene que quedar a la vista.
  useEffect(() => {
    if (!abierto || activo < 0) return;
    lista.current?.children[activo]?.scrollIntoView({ block: 'nearest' });
  }, [activo, abierto]);

  function elegir(sugerencia: Sugerencia) {
    onEscribir(sugerencia.valor);
    setAbierto(false);
    setActivo(-1);
    campo.current?.focus();
  }

  function alTeclear(evento: React.KeyboardEvent<HTMLInputElement>) {
    if (evento.key === 'Escape') {
      setAbierto(false);
      setActivo(-1);
      return;
    }

    if (evento.key === 'ArrowDown' || evento.key === 'ArrowUp') {
      evento.preventDefault();
      if (!abierto) {
        setAbierto(true);
        return;
      }
      if (visibles.length === 0) return;
      const paso = evento.key === 'ArrowDown' ? 1 : -1;
      setActivo((anterior) => {
        const siguiente = anterior + paso;
        if (siguiente < 0) return visibles.length - 1;
        if (siguiente >= visibles.length) return 0;
        return siguiente;
      });
      return;
    }

    /**
     * Enter elige solo si hay una opción marcada con las flechas. Sin eso,
     * escribir un concepto libre y darle Enter para pasar al siguiente campo
     * cambiaría el texto por la primera sugerencia que se le pareciera.
     */
    if (evento.key === 'Enter' && abierto && activo >= 0 && visibles[activo]) {
      evento.preventDefault();
      elegir(visibles[activo]);
    }
  }

  const desplegada = abierto && visibles.length > 0;

  return (
    <div ref={contenedor} className="relative">
      <input
        ref={campo}
        id={id}
        value={valor}
        onChange={(evento) => {
          onEscribir(evento.target.value);
          setAbierto(true);
        }}
        onFocus={() => setAbierto(true)}
        /**
         * Se cierra al salir del campo, pero no cuando el foco se va a la
         * propia lista: tocar una opción sacaría el foco del input y la lista
         * se cerraría antes de registrar el toque.
         */
        onBlur={(evento) => {
          if (contenedor.current?.contains(evento.relatedTarget as Node | null)) return;
          setAbierto(false);
          setActivo(-1);
        }}
        onKeyDown={alTeclear}
        className={className}
        placeholder={placeholder}
        aria-label={etiqueta}
        inputMode={inputMode}
        autoComplete="off"
        role="combobox"
        aria-expanded={desplegada}
        aria-controls={idLista}
        aria-autocomplete="list"
        aria-activedescendant={activo >= 0 ? `${idLista}-${activo}` : undefined}
      />

      {desplegada && (
        <ul
          ref={lista}
          id={idLista}
          role="listbox"
          aria-label={`Sugerencias para ${etiqueta}`}
          className={`absolute inset-x-0 z-30 max-h-64 overflow-y-auto overscroll-contain rounded-xl border border-line bg-white py-1 shadow-lg ${
            haciaArriba ? 'bottom-full mb-1' : 'top-full mt-1'
          }`}
        >
          {visibles.map((sugerencia, indice) => (
            <li
              key={`${sugerencia.valor}-${indice}`}
              id={`${idLista}-${indice}`}
              role="option"
              aria-selected={indice === activo}
              // Sin esto, el campo pierde el foco antes del clic y la lista se
              // cierra sin haber elegido nada.
              onMouseDown={(evento) => evento.preventDefault()}
              onClick={() => elegir(sugerencia)}
              className={`cursor-pointer px-3 py-2 text-sm leading-snug transition-colors ${
                indice === activo ? 'bg-brand-50' : 'hover:bg-brand-50'
              }`}
            >
              <span className="block break-words font-medium">{sugerencia.valor}</span>
              {sugerencia.detalle && (
                <span className="block text-xs text-muted">{sugerencia.detalle}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
