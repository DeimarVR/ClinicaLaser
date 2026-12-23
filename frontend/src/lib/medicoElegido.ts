/**
 * EL MÉDICO QUE SE ESTÁ MIRANDO EN EL PANEL (23/12/2026).
 *
 * La recepción maneja a los dos médicos desde la misma cuenta y cambia con el
 * selector «Doctora | Doctor | Todos» de la barra lateral. La elección vive en
 * este navegador (no en la cuenta: dos personas en dos computadores pueden
 * estar mirando médicos distintos) y viaja en cada llamada a la API como el
 * encabezado `X-Medico`. Así ninguna pantalla tiene que acordarse de pasarlo.
 *
 * Un usuario que ES uno de los médicos no tiene selector: el servidor le
 * muestra lo suyo mande lo que mande este encabezado.
 */
import { useEffect, useState } from 'react';

const CLAVE = 'clinilaser.medico';
const EVENTO = 'clinilaser:medico';

/** 'todos' o el slug de un médico ('doctora', 'doctor'). */
export function medicoElegido(): string {
  if (typeof window === 'undefined') return 'todos';
  try {
    return window.localStorage.getItem(CLAVE) || 'todos';
  } catch {
    return 'todos';
  }
}

export function elegirMedico(slug: string): void {
  try {
    if (slug === 'todos') window.localStorage.removeItem(CLAVE);
    else window.localStorage.setItem(CLAVE, slug);
  } catch {
    /* Sin almacenamiento (modo privado estricto) la elección dura lo que la pestaña. */
  }
  window.dispatchEvent(new CustomEvent(EVENTO, { detail: slug }));
}

/** El médico elegido, al día cuando alguien lo cambia (en esta pestaña o en otra). */
export function useMedicoElegido(): string {
  const [valor, setValor] = useState('todos');
  useEffect(() => {
    setValor(medicoElegido());
    const alCambiar = () => setValor(medicoElegido());
    window.addEventListener(EVENTO, alCambiar);
    window.addEventListener('storage', alCambiar);
    return () => {
      window.removeEventListener(EVENTO, alCambiar);
      window.removeEventListener('storage', alCambiar);
    };
  }, []);
  return valor;
}

export interface MedicoDelPanel {
  id: string;
  slug: string;
  name: string;
  label: string;
  specialty: string;
  color: string;
}
