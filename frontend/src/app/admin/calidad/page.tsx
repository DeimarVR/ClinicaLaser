'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Check,
  ClipboardCopy,
  Flag,
  Loader2,
  RotateCcw,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { ApiError, api } from '@/lib/apiClient';
import { formatRelative } from '@/lib/format';

/**
 * CALIDAD DEL BOT — solo soporte (ver `server/modules/calidad`).
 *
 * Los chats donde algo pudo salir mal, marcados solos. Se abren, se marcan
 * («Está bien» / «Es un error», con una nota de qué debió pasar) y los errores
 * se copian sin datos personales para corregir el bot. La clínica no ve nada
 * de esto: no sale en su menú y la API les contesta «no existe».
 */

type Estado = 'sin-revisar' | 'bien' | 'error';
type Filtro = Estado | 'todas';

interface Item {
  id: string;
  nombre: string;
  ultimoMensaje: string;
  ultimaVez: string;
  alarmas: string[];
  estado: Estado;
  nota: string | null;
}

interface Resumen {
  dias: number;
  conversaciones: number;
  conAlarma: number;
  /** Con alarma o marcados a mano desde la bandeja de WhatsApp. */
  total: number;
  sinRevisar: number;
  errores: number;
  bien: number;
  items: Item[];
}

interface Turno {
  de: 'paciente' | 'bot' | 'recepcion' | 'aviso' | 'equipo';
  texto: string;
  hora: string;
  alarmas: string[];
}

interface Detalle {
  id: string;
  nombre: string;
  estado: Estado;
  nota: string | null;
  turnos: Turno[];
}

const ESTADO: Record<Estado, { texto: string; clase: string }> = {
  'sin-revisar': { texto: 'sin revisar', clase: 'bg-accent-100 text-accent-700' },
  error: { texto: 'error', clase: 'bg-red-50 text-red-700' },
  bien: { texto: 'bien', clase: 'bg-leaf-100 text-leaf-700' },
};

const FIRMA: Record<Turno['de'], string> = {
  paciente: 'Paciente',
  bot: 'Bot',
  recepcion: 'Recepción',
  aviso: 'Aviso automático',
  equipo: 'Equipo',
};

const DIAS = [7, 14, 30];

export default function CalidadDelBot() {
  const [dias, setDias] = useState(7);
  const [filtro, setFiltro] = useState<Filtro>('sin-revisar');
  const [datos, setDatos] = useState<Resumen | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [elegido, setElegido] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [copiaManual, setCopiaManual] = useState<string | null>(null);
  const [copiando, setCopiando] = useState(false);

  const cargar = useCallback(
    async ({ silencioso = false }: { silencioso?: boolean } = {}) => {
      if (!silencioso) setCargando(true);
      setError(null);
      try {
        setDatos(await api.get<Resumen>(`/api/soporte/calidad?dias=${dias}`));
      } catch (caught) {
        setError(caught instanceof ApiError || caught instanceof Error ? caught.message : 'No se pudo cargar');
      } finally {
        setCargando(false);
      }
    },
    [dias],
  );

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const visibles = (datos?.items ?? []).filter((i) => filtro === 'todas' || i.estado === filtro);

  async function copiar() {
    setCopiando(true);
    setAviso(null);
    try {
      const { texto, cuantos } = await api.get<{ texto: string; cuantos: number }>(
        `/api/soporte/calidad/copiar?dias=${dias}`,
      );
      if (!cuantos) {
        setAviso('No hay chats marcados como error en este periodo.');
        return;
      }
      try {
        await navigator.clipboard.writeText(texto);
        setAviso(`Se copiaron ${cuantos} ${cuantos === 1 ? 'caso' : 'casos'}, sin teléfonos ni cédulas.`);
      } catch {
        // Sin permiso para el portapapeles: se enseña el texto para copiarlo a mano.
        setCopiaManual(texto);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudieron copiar');
    } finally {
      setCopiando(false);
    }
  }

  /** Tras marcar uno: se actualiza la lista y se pasa al siguiente sin revisar. */
  function alMarcar(id: string, estado: Estado, nota: string | null) {
    setDatos((d) => {
      if (!d) return d;
      const items = d.items.map((i) => (i.id === id ? { ...i, estado, nota } : i));
      return {
        ...d,
        items,
        sinRevisar: items.filter((i) => i.estado === 'sin-revisar').length,
        errores: items.filter((i) => i.estado === 'error').length,
        bien: items.filter((i) => i.estado === 'bien').length,
      };
    });
    if (estado !== 'sin-revisar') {
      const siguiente = (datos?.items ?? []).find((i) => i.id !== id && i.estado === 'sin-revisar');
      setElegido(siguiente?.id ?? null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted">
            <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
            Solo visible para soporte
          </p>
          <h1 className="mt-2 text-3xl">Calidad del bot</h1>
          <p className="mt-2 max-w-2xl text-muted">
            Las conversaciones donde algo pudo salir mal, y las que marcaste desde WhatsApp con
            «Revisar bot». Ábrelas, márcalas y copia las que sean error.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="dias">
            Periodo
          </label>
          <select
            id="dias"
            value={dias}
            onChange={(e) => {
              setDias(Number(e.target.value));
              setElegido(null);
            }}
            className="field w-auto py-2.5 text-sm"
          >
            {DIAS.map((d) => (
              <option key={d} value={d}>
                Últimos {d} días
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void copiar()} disabled={copiando} className="btn-primary shrink-0">
            {copiando ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <ClipboardCopy className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            )}
            Copiar casos ({datos?.errores ?? 0})
          </button>
        </div>
      </div>

      {aviso && <p className="mt-5 rounded-2xl bg-brand-50 px-5 py-3 text-sm text-brand-800">{aviso}</p>}
      {error && <p className="mt-5 rounded-2xl bg-red-50 px-5 py-3 text-sm text-red-700">{error}</p>}

      {cargando && !datos ? (
        <div className="flex items-center gap-3 py-20 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Revisando las conversaciones…
        </div>
      ) : datos ? (
        <>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(
              [
                [datos.conversaciones, 'conversaciones'],
                [datos.conAlarma, 'con alarma'],
                [datos.sinRevisar, 'sin revisar'],
                [datos.errores, 'errores por copiar'],
              ] as const
            ).map(([n, t]) => (
              <div key={t} className="rounded-2xl border border-line bg-surface px-5 py-4">
                <p className="font-display text-2xl">{n}</p>
                <p className="text-sm text-muted">{t}</p>
              </div>
            ))}
          </div>

          <div className="mt-6 flex flex-wrap gap-2 text-sm" role="tablist" aria-label="Filtrar">
            {(
              [
                ['sin-revisar', `Sin revisar (${datos.sinRevisar})`],
                ['error', `Errores (${datos.errores})`],
                ['bien', `Están bien (${datos.bien})`],
                ['todas', `Todas (${datos.total})`],
              ] as Array<[Filtro, string]>
            ).map(([valor, texto]) => (
              <button
                key={valor}
                type="button"
                role="tab"
                aria-selected={filtro === valor}
                onClick={() => setFiltro(valor)}
                className={`rounded-full px-4 py-1.5 transition-colors ${
                  filtro === valor ? 'bg-brand-700 text-white' : 'border border-line bg-surface text-muted hover:bg-brand-50'
                }`}
              >
                {texto}
              </button>
            ))}
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
            {/* En el celular, con uno abierto, la lista se esconde y vuelve con «Volver». */}
            <ul className={`min-w-0 space-y-2.5 ${elegido ? 'hidden lg:block' : ''}`}>
              {visibles.length === 0 && (
                <li className="rounded-2xl border border-dashed border-line px-5 py-10 text-center text-sm text-muted">
                  {filtro === 'sin-revisar' ? 'No queda nada por revisar en este periodo.' : 'No hay chats aquí.'}
                </li>
              )}
              {visibles.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setElegido(c.id)}
                    className={`w-full min-w-0 rounded-2xl border bg-surface px-5 py-4 text-left transition-colors hover:border-brand-300 ${
                      elegido === c.id ? 'border-brand-500 ring-2 ring-brand-100' : 'border-line'
                    }`}
                  >
                    <span className="flex items-center justify-between gap-3">
                      <span className="truncate font-medium">{c.nombre}</span>
                      <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${ESTADO[c.estado].clase}`}>
                        {ESTADO[c.estado].texto}
                      </span>
                    </span>
                    <span className="mt-1 block truncate text-sm text-muted">
                      «{c.ultimoMensaje}» · {formatRelative(c.ultimaVez)}
                    </span>
                    <span className="mt-2.5 flex flex-wrap gap-1.5">
                      {c.alarmas.map((a) => (
                        <span key={a} className="flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-0.5 text-xs text-brand-800">
                          <Flag className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                          {a}
                        </span>
                      ))}
                    </span>
                    {c.nota && <span className="mt-2 block text-xs text-red-700">Nota: {c.nota}</span>}
                  </button>
                </li>
              ))}
            </ul>

            {elegido ? (
              <DetalleDelChat
                key={`${elegido}-${dias}`}
                id={elegido}
                dias={dias}
                onVolver={() => setElegido(null)}
                onMarcado={alMarcar}
              />
            ) : (
              <div className="hidden rounded-3xl border border-dashed border-line px-6 py-16 text-center text-sm text-muted lg:block">
                Elige una conversación para verla.
              </div>
            )}
          </div>
        </>
      ) : null}

      {copiaManual && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Copiar los casos"
          className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5"
        >
          <div className="w-full max-w-2xl rounded-3xl bg-surface p-6">
            <p className="font-display text-xl">Cópialos a mano</p>
            <p className="mt-1 text-sm text-muted">El navegador no dejó usar el portapapeles.</p>
            <textarea readOnly value={copiaManual} rows={14} className="field mt-4 font-mono text-xs" onFocus={(e) => e.target.select()} />
            <button type="button" onClick={() => setCopiaManual(null)} className="btn-outline mt-4">
              Cerrar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function DetalleDelChat({
  id,
  dias,
  onVolver,
  onMarcado,
}: {
  id: string;
  dias: number;
  onVolver: () => void;
  onMarcado: (id: string, estado: Estado, nota: string | null) => void;
}) {
  const [chat, setChat] = useState<Detalle | null>(null);
  const [nota, setNota] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState<Estado | null>(null);

  useEffect(() => {
    let vigente = true;
    api
      .get<Detalle>(`/api/soporte/calidad/${id}?dias=${dias}`)
      .then((d) => {
        if (!vigente) return;
        setChat(d);
        setNota(d.nota ?? '');
      })
      .catch((caught) => {
        if (vigente) setError(caught instanceof Error ? caught.message : 'No se pudo abrir');
      });
    return () => {
      vigente = false;
    };
  }, [id, dias]);

  async function marcar(estado: Estado) {
    setGuardando(estado);
    setError(null);
    try {
      const limpia = nota.trim() || null;
      await api.put(`/api/soporte/calidad/${id}?dias=${dias}`, { estado, nota: limpia });
      setChat((c) => (c ? { ...c, estado, nota: limpia } : c));
      onMarcado(id, estado, estado === 'sin-revisar' ? null : limpia);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo guardar');
    } finally {
      setGuardando(null);
    }
  }

  return (
    <div className="min-w-0 rounded-3xl border border-line bg-brand-50/40 p-5">
      <button type="button" onClick={onVolver} className="mb-3 inline-flex items-center gap-1.5 text-sm text-brand-700 lg:hidden">
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Volver a la lista
      </button>

      {!chat ? (
        error ? (
          <p className="text-sm text-red-700">{error}</p>
        ) : (
          <div className="flex items-center gap-3 py-12 text-muted">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Abriendo…
          </div>
        )
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="truncate font-display text-lg">{chat.nombre}</p>
            <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${ESTADO[chat.estado].clase}`}>
              {ESTADO[chat.estado].texto}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted">Teléfono y cédulas ocultos.</p>

          <ul className="mt-4 max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            {chat.turnos.map((t, i) => {
              const nuestro = t.de !== 'paciente';
              const color =
                t.de === 'bot'
                  ? 'bg-brand-700 text-white'
                  : t.de === 'recepcion'
                    ? 'bg-leaf-700 text-white'
                    : t.de === 'paciente'
                      ? 'bg-surface text-ink/85 shadow-sm'
                      : 'bg-brand-100 text-brand-900';
              return (
                <li key={i} className={`flex ${nuestro ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 ${nuestro ? 'rounded-br-sm' : 'rounded-bl-sm'} ${color} ${
                      t.alarmas.length ? 'ring-2 ring-accent-300' : ''
                    }`}
                  >
                    <p className="whitespace-pre-line break-words text-sm leading-relaxed">{t.texto}</p>
                    <p className={`mt-1.5 flex items-center gap-1.5 text-[0.7rem] ${nuestro && t.de !== 'aviso' && t.de !== 'equipo' ? 'text-white/70' : 'text-muted'}`}>
                      {t.de === 'paciente' ? <User className="h-3 w-3" aria-hidden /> : <Bot className="h-3 w-3" aria-hidden />}
                      {FIRMA[t.de]} · {t.hora}
                    </p>
                    {t.alarmas.length > 0 && (
                      <p className={`mt-1 flex items-center gap-1 text-[0.7rem] font-medium ${t.de === 'paciente' ? 'text-accent-700' : 'text-accent-100'}`}>
                        <Flag className="h-3 w-3" aria-hidden />
                        {t.alarmas.join(' · ')}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="mt-5 rounded-2xl border border-line bg-surface p-4">
            <label className="field-label" htmlFor="nota-calidad">
              Qué debió pasar <span className="font-normal text-muted">(opcional)</span>
            </label>
            <textarea
              id="nota-calidad"
              rows={2}
              maxLength={500}
              value={nota}
              onChange={(e) => setNota(e.target.value)}
              className="field resize-none text-base sm:text-sm"
              placeholder="Era una pregunta de cuidados: pasarla al especialista."
            />
            {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => void marcar('bien')} disabled={guardando !== null} className="btn-outline flex-1">
                {guardando === 'bien' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
                Está bien
              </button>
              <button
                type="button"
                onClick={() => void marcar('error')}
                disabled={guardando !== null}
                className="btn-primary flex-1 !bg-red-600 hover:!bg-red-700"
              >
                {guardando === 'error' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <X className="h-4 w-4" aria-hidden />}
                Es un error
              </button>
            </div>
            {chat.estado !== 'sin-revisar' && (
              <button
                type="button"
                onClick={() => void marcar('sin-revisar')}
                disabled={guardando !== null}
                className="mt-3 inline-flex items-center gap-1.5 text-xs text-muted hover:text-brand-700"
              >
                <RotateCcw className="h-3 w-3" aria-hidden />
                Volver a «sin revisar»
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
