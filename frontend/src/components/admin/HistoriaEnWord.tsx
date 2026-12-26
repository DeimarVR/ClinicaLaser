'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Eye, FileText, Loader2, Trash2, Upload } from 'lucide-react';
import { api, ApiError, traerArchivo } from '@/lib/apiClient';
import { formatDateShort } from '@/lib/format';
import { seVeEnPantalla, tipoDeWord, type HistoriaWord } from '@/lib/historiaEnWord';
import { confirmar } from './Dialogo';
import { VistaPreviaWord } from './VistaPreviaWord';

/** La historia clínica en Word, en la ficha del paciente: verla, subirla y bajarla (26/12). */
export function HistoriaEnWord({ patientId }: { patientId: string }) {
  const entrada = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<HistoriaWord[] | null>(null);
  const [viendo, setViendo] = useState<HistoriaWord | null>(null);
  const [subiendo, setSubiendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [esAdmin, setEsAdmin] = useState(false);

  const cargar = useCallback(async () => {
    try {
      setItems((await api.get<{ items: HistoriaWord[] }>(`/api/patients/${patientId}/historias`)).items);
    } catch (fallo) {
      setItems([]);
      setError(fallo instanceof ApiError ? fallo.message : 'No pudimos cargar la historia en Word');
    }
  }, [patientId]);

  useEffect(() => {
    void cargar();
    api
      .get<{ user: { role: string } }>('/api/auth/me')
      .then((d) => setEsAdmin(d.user.role === 'ADMIN'))
      .catch(() => undefined);
  }, [cargar]);

  async function subir(archivos: File[]) {
    setSubiendo(true);
    setError(null);
    try {
      for (const archivo of archivos) {
        const contentType = tipoDeWord(archivo.name);
        if (!contentType) throw new Error(`«${archivo.name}» no es un Word.`);
        const { urlDeSubida, ruta } = await api.post<{ urlDeSubida: string; ruta: string }>('/api/uploads', {
          carpeta: 'historias',
          contentType,
          size: archivo.size,
        });
        const respuesta = await fetch(urlDeSubida, { method: 'PUT', body: archivo, headers: { 'Content-Type': contentType } });
        if (!respuesta.ok) throw new Error(`No pudimos subir «${archivo.name}». Intenta de nuevo.`);
        await api.post(`/api/patients/${patientId}/historias`, { nombre: archivo.name, ruta, tamano: archivo.size });
      }
    } catch (fallo) {
      setError(fallo instanceof Error ? fallo.message : 'No pudimos subir el Word');
    } finally {
      await cargar();
      setSubiendo(false);
      if (entrada.current) entrada.current.value = '';
    }
  }

  async function descargar(h: HistoriaWord) {
    try {
      const url = URL.createObjectURL(await traerArchivo(h.ruta));
      const enlace = document.createElement('a');
      enlace.href = url;
      enlace.download = h.nombre;
      enlace.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (fallo) {
      setError(fallo instanceof Error ? fallo.message : 'No pudimos descargar el Word');
    }
  }

  async function borrar(h: HistoriaWord) {
    const si = await confirmar({
      titulo: 'Borrar la historia en Word',
      mensaje: `Se borra «${h.nombre}» de esta ficha y no se puede recuperar.`,
      aceptar: 'Borrar',
      peligro: true,
    });
    if (!si) return;
    try {
      await api.delete(`/api/patients/${patientId}/historias/${h.id}`);
      await cargar();
    } catch (fallo) {
      setError(fallo instanceof ApiError ? fallo.message : 'No pudimos borrarla');
    }
  }

  const cerrar = useCallback(() => setViendo(null), []);

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-xl">Historia clínica en Word</h2>
        <button type="button" onClick={() => entrada.current?.click()} disabled={subiendo} className="btn-outline px-4 py-2 text-sm">
          {subiendo ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Upload className="h-4 w-4" strokeWidth={1.8} aria-hidden />}
          {subiendo ? 'Subiendo…' : 'Subir Word'}
        </button>
        <input
          ref={entrada}
          type="file"
          multiple
          accept=".doc,.docx"
          aria-label="Subir la historia clínica en Word"
          className="sr-only"
          onChange={(evento) => {
            const archivos = [...(evento.target.files ?? [])];
            if (archivos.length) void subir(archivos);
          }}
        />
      </div>

      {error && <p className="mt-4 rounded-2xl bg-red-50 px-5 py-3 text-sm text-red-700">{error}</p>}

      {items === null ? (
        <p className="mt-4 flex items-center gap-3 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Cargando…
        </p>
      ) : items.length === 0 ? (
        <p className="mt-4 rounded-2xl border border-dashed border-line px-5 py-6 text-center text-sm text-muted">
          Este paciente todavía no tiene su historia en Word.
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {items.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface p-4">
              <FileText className="h-5 w-5 shrink-0 text-brand-700" strokeWidth={1.6} aria-hidden />
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate font-medium">{h.nombre}</p>
                <p className="text-xs text-muted">
                  {formatDateShort(h.createdAt)}
                  {h.subidoPor ? ` · ${h.subidoPor}` : ''}
                </p>
              </div>
              {seVeEnPantalla(h.nombre) && (
                <button type="button" onClick={() => setViendo(h)} className="btn-primary px-4 py-2 text-sm">
                  <Eye className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                  Ver historia
                </button>
              )}
              <button type="button" onClick={() => void descargar(h)} className="btn-outline px-4 py-2 text-sm">
                <Download className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Descargar
              </button>
              {esAdmin && (
                <button
                  type="button"
                  onClick={() => void borrar(h)}
                  aria-label={`Borrar ${h.nombre}`}
                  className="grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-red-50 hover:text-red-700"
                >
                  <Trash2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {viendo && (
        <VistaPreviaWord nombre={viendo.nombre} ruta={viendo.ruta} onDescargar={() => void descargar(viendo)} onCerrar={cerrar} />
      )}
    </section>
  );
}
