'use client';

import { useRef, useState } from 'react';
import { FileText, Film, ImageIcon, Loader2, Paperclip, X } from 'lucide-react';
import { ApiError, api } from '@/lib/apiClient';
import { confirmar } from '@/components/admin/Dialogo';

/**
 * El archivo que el bot manda DETRÁS de una respuesta: el video de cómo
 * llegar, la imagen de los medios de pago, un PDF.
 *
 * Solo los tipos que WhatsApp entrega tal cual (JPG, PNG, MP4, PDF): uno
 * distinto saldría de aquí bien y no le llegaría al paciente. Y hasta 15 MB,
 * que es lo que deja subir el panel (WhatsApp admite 16 en video).
 */

export interface AdjuntoDeLaPregunta {
  ruta: string;
  contentType: string;
  nombre: string;
}

const TIPOS = ['image/jpeg', 'image/png', 'video/mp4', 'application/pdf'];
const TOPE = 15 * 1024 * 1024;
/** Lo que WhatsApp deja mandar como imagen. */
const TOPE_IMAGEN = 5 * 1024 * 1024;

function Icono({ contentType }: { contentType: string }) {
  const clase = 'h-4 w-4 shrink-0 text-brand-700';
  if (contentType.startsWith('video/')) return <Film className={clase} strokeWidth={1.8} aria-hidden />;
  if (contentType.startsWith('image/')) return <ImageIcon className={clase} strokeWidth={1.8} aria-hidden />;
  return <FileText className={clase} strokeWidth={1.8} aria-hidden />;
}

export function AdjuntoDePregunta({
  preguntaId,
  adjunto,
  onCambio,
}: {
  preguntaId: string;
  adjunto: AdjuntoDeLaPregunta | null | undefined;
  onCambio: () => void;
}) {
  const entrada = useRef<HTMLInputElement>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function subir(archivo: File) {
    setError(null);
    if (!TIPOS.includes(archivo.type)) {
      setError('Ese formato no le llega bien por WhatsApp. Usa JPG, PNG, MP4 o PDF.');
      return;
    }
    if (archivo.type.startsWith('image/') && archivo.size > TOPE_IMAGEN) {
      setError('WhatsApp no envía imágenes de más de 5 MB. Comprímela antes de subirla.');
      return;
    }
    if (archivo.size > TOPE) {
      setError('El archivo pesa más de 15 MB. Comprímelo antes de subirlo.');
      return;
    }
    setOcupado(true);
    try {
      const { urlDeSubida, ruta } = await api.post<{ urlDeSubida: string; ruta: string }>('/api/uploads', {
        carpeta: 'preguntas',
        contentType: archivo.type,
        size: archivo.size,
      });
      const subida = await fetch(urlDeSubida, {
        method: 'PUT',
        body: archivo,
        headers: { 'Content-Type': archivo.type },
      });
      if (!subida.ok) throw new Error(`El almacenamiento rechazó el archivo (${subida.status}).`);
      await api.put(`/api/preguntas-frecuentes/${preguntaId}/adjunto`, {
        ruta,
        contentType: archivo.type,
        nombre: archivo.name.slice(0, 120),
      });
      onCambio();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'No se pudo subir el archivo');
    } finally {
      setOcupado(false);
      if (entrada.current) entrada.current.value = '';
    }
  }

  async function quitar() {
    if (
      !(await confirmar({
        titulo: 'Quitar el archivo',
        mensaje: 'El bot dejará de mandarlo con esta respuesta. La respuesta escrita se queda igual.',
        aceptar: 'Quitar',
        peligro: true,
      }))
    ) {
      return;
    }
    setOcupado(true);
    try {
      await api.delete(`/api/preguntas-frecuentes/${preguntaId}/adjunto`);
      onCambio();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'No se pudo quitar');
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="mt-3">
      {adjunto ? (
        <div className="inline-flex max-w-full items-center gap-2 rounded-xl border border-brand-100 bg-brand-50/60 px-3 py-2 text-sm">
          <Icono contentType={adjunto.contentType} />
          <span className="min-w-0 truncate">
            Con la respuesta se manda{' '}
            <a
              href={adjunto.ruta}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-brand-700 underline underline-offset-2"
            >
              {adjunto.nombre}
            </a>
          </span>
          <button
            type="button"
            onClick={() => void quitar()}
            disabled={ocupado}
            aria-label="Quitar el archivo"
            className="rounded-lg p-1 text-ink/50 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-40"
          >
            {ocupado ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
            )}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => entrada.current?.click()}
          disabled={ocupado}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline disabled:opacity-50"
        >
          {ocupado ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <Paperclip className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
          )}
          {ocupado ? 'Subiendo…' : 'Adjuntar video, imagen o PDF'}
        </button>
      )}
      <input
        ref={entrada}
        type="file"
        accept={TIPOS.join(',')}
        className="hidden"
        onChange={(evento) => {
          const archivo = evento.target.files?.[0];
          if (archivo) void subir(archivo);
        }}
      />
      {error && <p className="mt-1.5 text-xs text-red-600">{error}</p>}
    </div>
  );
}
