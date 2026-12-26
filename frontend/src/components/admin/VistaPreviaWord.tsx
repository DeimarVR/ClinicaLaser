'use client';

import { useEffect, useRef, useState } from 'react';
import { Download, Loader2, X } from 'lucide-react';
import { traerArchivo } from '@/lib/apiClient';

/**
 * Un Word a pantalla completa, sin descargarlo (26/12).
 *
 * Se dibuja en el navegador: la historia de un paciente no sale a ningún visor
 * de afuera (los de Google y Office piden que el archivo sea público).
 */
export function VistaPreviaWord({
  nombre,
  ruta,
  onDescargar,
  onCerrar,
}: {
  nombre: string;
  ruta: string;
  onDescargar: () => void;
  onCerrar: () => void;
}) {
  const hoja = useRef<HTMLDivElement>(null);
  const [estado, setEstado] = useState<'cargando' | 'listo' | 'error'>('cargando');

  useEffect(() => {
    let vigente = true;
    (async () => {
      try {
        const [archivo, { renderAsync }] = await Promise.all([traerArchivo(ruta), import('docx-preview')]);
        if (!vigente || !hoja.current) return;
        await renderAsync(archivo, hoja.current, undefined, { inWrapper: false, renderAltChunks: false, useBase64URL: true });
        if (!vigente || !hoja.current) return;
        /* Un enlace dentro del Word es de quien lo escribió: solo se abren los de web y correo, y aparte. */
        hoja.current.querySelectorAll('a[href]').forEach((a) => {
          const destino = a.getAttribute('href') ?? '';
          if (/^(https?:|mailto:|tel:)/i.test(destino)) {
            a.setAttribute('target', '_blank');
            a.setAttribute('rel', 'noopener noreferrer');
          } else if (!destino.startsWith('#')) {
            a.removeAttribute('href');
          }
        });
        setEstado('listo');
      } catch {
        if (vigente) setEstado('error');
      }
    })();
    return () => {
      vigente = false;
    };
  }, [ruta]);

  /* En un celular la hoja no cabe: se achica entera, sin mover nada de sitio. */
  useEffect(() => {
    if (estado !== 'listo') return;
    const ajustar = () => {
      const el = hoja.current;
      const marco = el?.parentElement;
      if (!el || !marco) return;
      el.style.setProperty('zoom', '1');
      const { paddingLeft, paddingRight } = getComputedStyle(marco);
      const cabe = marco.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      el.style.setProperty('zoom', String(Math.min(1, cabe / el.offsetWidth)));
    };
    ajustar();
    window.addEventListener('resize', ajustar);
    return () => window.removeEventListener('resize', ajustar);
  }, [estado]);

  useEffect(() => {
    const tecla = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape') onCerrar();
    };
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, [onCerrar]);

  return (
    <div role="dialog" aria-modal="true" aria-label={nombre} className="fixed inset-0 z-50 flex flex-col bg-brand-900/60 backdrop-blur-sm">
      <div className="flex items-center gap-3 border-b border-line bg-surface px-4 py-3 sm:px-6">
        <p className="min-w-0 flex-1 truncate font-medium">{nombre}</p>
        <button type="button" onClick={onDescargar} className="btn-outline px-4 py-2 text-sm">
          <Download className="h-4 w-4" strokeWidth={1.8} aria-hidden />
          <span className="hidden sm:inline">Descargar</span>
        </button>
        <button type="button" onClick={onCerrar} aria-label="Cerrar" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted hover:bg-brand-50">
          <X className="h-5 w-5" strokeWidth={1.8} aria-hidden />
        </button>
      </div>
      <div className="flex-1 overflow-auto p-3 sm:p-8">
        {estado === 'cargando' && (
          <p className="flex items-center justify-center gap-3 py-20 text-white">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Abriendo el Word…
          </p>
        )}
        {estado === 'error' && (
          <p className="mx-auto max-w-md rounded-2xl bg-surface p-6 text-center text-sm">
            No pudimos mostrar este Word aquí. Descárgalo para abrirlo en tu computador.
          </p>
        )}
        <div
          ref={hoja}
          className={`mx-auto w-fit text-black [&>section]:mb-6 [&>section]:bg-white [&>section]:shadow-lift ${estado === 'listo' ? '' : 'hidden'}`}
        />
      </div>
    </div>
  );
}
