'use client';

import { useEffect, useState } from 'react';
import { Copy, Flag, Loader2 } from 'lucide-react';
import { ApiError, api } from '@/lib/apiClient';
import type { AdminUser } from '@/lib/types';

/**
 * REVISAR EL BOT DESDE LA CONVERSACIÓN — solo para el usuario de SOPORTE.
 *
 * 21/10, el dueño: «hay conversaciones que leo y digo "esto está descarriado"
 * y no salen en Calidad del bot». Las alarmas son reglas y no lo ven todo; el
 * que lee los chats es él. Desde la conversación misma se marca como error,
 * se anota qué debió pasar y se copia, sin teléfonos ni cédulas, para
 * pegarlo y corregir el bot. Lo marcado sale también en «Calidad del bot».
 *
 * La clínica no lo ve: el botón solo aparece si `/api/auth/me` dice
 * `soporte`, y la API de todos modos contesta 404 a cualquier otro.
 */

let esSoporteGuardado: boolean | null = null;

/** Si el usuario de esta sesión es de soporte. Se pregunta una vez por carga. */
export function useEsDeSoporte(): boolean {
  const [es, setEs] = useState(esSoporteGuardado ?? false);
  useEffect(() => {
    if (esSoporteGuardado !== null) return;
    let vivo = true;
    api
      .get<{ user: AdminUser }>('/api/auth/me')
      .then((d) => {
        esSoporteGuardado = Boolean(d.user.soporte);
        if (vivo) setEs(esSoporteGuardado);
      })
      .catch(() => {
        /* sin respuesta, no se enseña: es una herramienta de soporte, no de la clínica */
      });
    return () => {
      vivo = false;
    };
  }, []);
  return es;
}

export function BotonRevisarBot({ abierto, onClick }: { abierto: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={abierto}
      className={`inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-sm font-medium transition-colors ${
        abierto
          ? 'border-accent-300 bg-accent-100/60 text-accent-700 ring-2 ring-accent-400/60'
          : 'border-line text-muted hover:bg-brand-50'
      }`}
    >
      <Flag className="h-4 w-4" strokeWidth={1.8} aria-hidden />
      Revisar bot
    </button>
  );
}

type Estado = 'sin-revisar' | 'bien' | 'error';

interface Revision {
  id: string;
  estado: Estado;
  nota: string | null;
  alarmas: string[];
  texto: string;
}

const ESTADO: Record<Estado, string> = {
  'sin-revisar': 'Sin revisar',
  error: 'Marcado como error',
  bien: 'Está bien',
};

export function PanelRevisionDelBot({ clave }: { clave: string }) {
  const ruta = `/api/soporte/calidad/conversacion/${encodeURIComponent(clave)}`;
  const [rev, setRev] = useState<Revision | null>(null);
  const [nota, setNota] = useState('');
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiaManual, setCopiaManual] = useState<string | null>(null);

  async function leer(): Promise<Revision | null> {
    try {
      const r = await api.get<Revision>(ruta);
      setRev(r);
      return r;
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status === 404
          ? 'Esta conversación no tiene mensajes del último mes.'
          : caught instanceof Error
            ? caught.message
            : 'No se pudo leer la revisión',
      );
      return null;
    }
  }

  useEffect(() => {
    let vivo = true;
    void leer().then((r) => {
      if (!vivo) return;
      setNota(r?.nota ?? '');
      setCargando(false);
    });
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ruta]);

  async function marcar(estado: Estado) {
    setGuardando(true);
    setError(null);
    setAviso(null);
    try {
      await api.put(ruta, { estado, nota: nota.trim() || null });
      await leer();
      setAviso(
        estado === 'error'
          ? 'Marcada como error. Sale también en Calidad del bot → Copiar los errores.'
          : estado === 'bien'
            ? 'Marcada como bien.'
            : 'Volvió a «sin revisar».',
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo guardar');
    } finally {
      setGuardando(false);
    }
  }

  async function copiar() {
    setError(null);
    setAviso(null);
    // Se vuelve a leer: el chat pudo seguir y la nota pudo cambiar.
    const r = await leer();
    if (!r) return;
    // La nota escrita y aún sin guardar también va en lo copiado.
    const escrita = nota.trim();
    const texto =
      escrita && escrita !== (r.nota ?? '')
        ? r.texto.replace(/^Qué debió pasar: .*$/m, () => `Qué debió pasar: ${escrita}`)
        : r.texto;
    try {
      await navigator.clipboard.writeText(texto);
      setAviso('Copiada, sin teléfonos ni cédulas. Pégala en el chat con Claude.');
    } catch {
      setCopiaManual(texto);
    }
  }

  return (
    <div className="mt-3 rounded-2xl border border-accent-300 bg-accent-100/40 p-4">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-semibold text-accent-700">
          Revisión del bot <span className="font-normal text-muted">· solo la ve soporte</span>
        </p>
        {rev && (
          <span className="shrink-0 whitespace-nowrap rounded-full bg-white px-2 py-0.5 text-xs text-muted">
            {ESTADO[rev.estado]}
          </span>
        )}
      </div>

      {cargando ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Cargando…
        </p>
      ) : rev ? (
        <>
          {rev.alarmas.length > 0 && (
            <p className="mt-2 text-xs text-muted">Alarmas: {rev.alarmas.join(' · ')}</p>
          )}
          <label htmlFor="nota-revision" className="mt-3 block text-xs font-medium text-muted">
            ¿Qué hizo mal o qué debió responder?
          </label>
          <textarea
            id="nota-revision"
            rows={2}
            maxLength={500}
            value={nota}
            onChange={(e) => setNota(e.target.value)}
            className="mt-1 w-full rounded-xl border border-line bg-white px-3 py-2 text-sm"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={guardando}
              onClick={() => void marcar('error')}
              className="inline-flex h-9 items-center rounded-xl bg-red-600 px-3 text-sm font-medium text-white disabled:opacity-60"
            >
              Marcar como error
            </button>
            <button
              type="button"
              disabled={guardando}
              onClick={() => void marcar('bien')}
              className="inline-flex h-9 items-center rounded-xl border border-line bg-white px-3 text-sm font-medium disabled:opacity-60"
            >
              Está bien
            </button>
            {rev.estado !== 'sin-revisar' && (
              <button
                type="button"
                disabled={guardando}
                onClick={() => void marcar('sin-revisar')}
                className="inline-flex h-9 items-center rounded-xl px-3 text-sm text-muted hover:bg-white disabled:opacity-60"
              >
                Quitar la marca
              </button>
            )}
            <button
              type="button"
              onClick={() => void copiar()}
              className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-xl border border-line bg-white px-3 text-sm font-medium"
            >
              <Copy className="h-4 w-4" strokeWidth={1.8} aria-hidden />
              Copiar para Claude
            </button>
          </div>
        </>
      ) : null}

      {aviso && <p className="mt-2 text-xs text-brand-800">{aviso}</p>}
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
      {copiaManual && (
        <div className="mt-2">
          <p className="text-xs text-muted">El navegador no dejó copiar. Selecciona el texto y cópialo:</p>
          <textarea
            readOnly
            rows={6}
            value={copiaManual}
            onFocus={(e) => e.currentTarget.select()}
            className="mt-1 w-full rounded-xl border border-line bg-white px-3 py-2 font-mono text-xs"
          />
        </div>
      )}
      {!copiaManual && (
        <p className="mt-2 text-xs text-muted">
          Se copia sin teléfonos ni cédulas. Lo marcado como error también sale en «Calidad del bot → Copiar los
          errores».
        </p>
      )}
    </div>
  );
}
