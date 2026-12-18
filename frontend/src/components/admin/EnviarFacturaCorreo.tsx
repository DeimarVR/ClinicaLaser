'use client';

import { useEffect, useState } from 'react';
import { Loader2, Mail, X } from 'lucide-react';
import { api } from '@/lib/apiClient';

/**
 * «ENVIAR POR CORREO» (5/11): la factura en PDF al correo del paciente.
 *
 * El correo sale de su ficha; si se cambia aquí, también se guarda en la
 * ficha. Mientras el correo del centro no esté configurado, el diálogo lo dice
 * y no deja enviar.
 */

interface Estado {
  configurado: boolean;
  sugerido: string | null;
  ultimoEnvio: { para: string; en: string } | null;
}

export function EnviarFacturaCorreo({
  facturaId,
  numero,
  onCerrar,
  onEnviada,
}: {
  facturaId: string;
  numero: string;
  onCerrar: () => void;
  onEnviada: (envio: { para: string; en: string }) => void;
}) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [correo, setCorreo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    api
      .get<Estado>(`/api/invoices/${facturaId}/correo`)
      .then((datos) => {
        if (!vivo) return;
        setEstado(datos);
        setCorreo(datos.sugerido ?? '');
      })
      .catch((caught: unknown) => {
        if (vivo) setError(caught instanceof Error ? caught.message : 'No pudimos revisar el correo');
      });
    return () => {
      vivo = false;
    };
  }, [facturaId]);

  useEffect(() => {
    function alPulsar(evento: KeyboardEvent) {
      if (evento.key === 'Escape' && !enviando) onCerrar();
    }
    window.addEventListener('keydown', alPulsar);
    return () => window.removeEventListener('keydown', alPulsar);
  }, [enviando, onCerrar]);

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();
    if (enviando) return;
    setEnviando(true);
    setError(null);
    try {
      const envio = await api.post<{ para: string; en: string }>(`/api/invoices/${facturaId}/correo`, {
        email: correo.trim(),
      });
      onEnviada(envio);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo enviar');
      setEnviando(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="correo-factura-titulo"
      className="no-imprimir fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm"
    >
      <div className="max-h-[90vh] w-full min-w-0 max-w-md overflow-y-auto rounded-3xl bg-surface p-6 sm:p-8">
        <div className="flex items-start justify-between gap-3">
          <h2 id="correo-factura-titulo" className="font-display text-2xl leading-tight">
            Enviar la factura por correo
          </h2>
          <button
            type="button"
            onClick={onCerrar}
            disabled={enviando}
            aria-label="Cerrar"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-brand-50"
          >
            <X className="h-5 w-5" strokeWidth={1.8} aria-hidden />
          </button>
        </div>

        {!estado && !error && (
          <p className="mt-6 flex items-center gap-2 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Revisando…
          </p>
        )}

        {estado && !estado.configurado && (
          <p className="mt-5 rounded-2xl bg-accent-100 px-4 py-3 text-sm text-accent-700">
            Todavía no está configurado el correo del centro. Cuando se conecte el correo del dominio, este botón
            enviará la factura {numero} en PDF sin tocar nada más.
          </p>
        )}

        {estado?.configurado && (
          <form onSubmit={(e) => void enviar(e)} className="mt-2">
            <p className="text-sm text-muted">
              Le llega en PDF, igual a la impresa, con el nombre del centro como remitente.
            </p>
            <label htmlFor="correo-paciente" className="field-label mt-5">
              Correo del paciente
            </label>
            <input
              id="correo-paciente"
              type="email"
              required
              autoComplete="off"
              value={correo}
              onChange={(e) => setCorreo(e.target.value)}
              placeholder="paciente@correo.com"
              className="field"
            />
            <p className="mt-1 text-xs text-muted">
              {estado.sugerido ? 'Sale de su ficha. ' : ''}Si lo cambia aquí, también se guarda en la ficha.
            </p>
            {estado.ultimoEnvio && (
              <p className="mt-3 text-xs text-leaf-700">
                Ya se envió a {estado.ultimoEnvio.para} el {cuando(estado.ultimoEnvio.en)}.
              </p>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={onCerrar} disabled={enviando} className="btn-outline px-4 py-2 text-sm">
                Cancelar
              </button>
              <button type="submit" disabled={enviando || !correo.trim()} className="btn-primary px-4 py-2 text-sm">
                {enviando ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <Mail className="h-4 w-4" strokeWidth={2} aria-hidden />
                )}
                Enviar
              </button>
            </div>
          </form>
        )}

        {error && <p className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      </div>
    </div>
  );
}

export function cuando(iso: string): string {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
}
