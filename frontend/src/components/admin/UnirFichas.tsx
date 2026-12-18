'use client';

import { useEffect, useState } from 'react';
import { Loader2, Merge, X } from 'lucide-react';
import { api, ApiError } from '@/lib/apiClient';
import { formatDateShort, formatPhone } from '@/lib/format';

/**
 * LA MISMA PERSONA CON DOS FICHAS (13/11). En la ficha del paciente, si hay
 * otra que parece de la misma persona —el mismo nombre escrito de otra forma
 * y el mismo celular, o el mismo nombre con otro celular—, sale un aviso con
 * el botón «Unir fichas». Todo lo de una pasa a la otra y la que sobra se
 * borra (ver `unir.service.ts`).
 */

interface Duplicado {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
  createdAt: string;
  active: boolean;
  motivo: 'mismo-celular' | 'otro-celular';
  resumen: string[];
}

interface Esta {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
  createdAt: string;
}

interface Props {
  paciente: Esta;
  /** Ya se unieron: `id` es la ficha que quedó. */
  onUnidas: (id: string) => void;
}

export function UnirFichas({ paciente, onUnidas }: Props) {
  const [duplicados, setDuplicados] = useState<Duplicado[]>([]);
  const [abierto, setAbierto] = useState<Duplicado | null>(null);

  useEffect(() => {
    let vivo = true;
    api
      .get<{ duplicados: Duplicado[] }>(`/api/patients/${paciente.id}/unir`)
      .then((r) => {
        if (vivo) setDuplicados(r.duplicados);
      })
      .catch(() => {
        /* sin el aviso, la ficha se ve igual */
      });
    return () => {
      vivo = false;
    };
  }, [paciente.id]);

  if (!duplicados.length) return null;

  return (
    <>
      <div className="mt-6 rounded-2xl border border-accent-200 bg-accent-100/60 p-4 sm:p-5">
        <p className="text-sm font-medium text-brand-900">
          {duplicados.length === 1 ? 'Parece que esta persona tiene otra ficha' : 'Parece que esta persona tiene otras fichas'}
        </p>
        <ul className="mt-3 space-y-2">
          {duplicados.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface px-4 py-3"
            >
              <div className="min-w-0 text-sm">
                <a href={`/admin/pacientes/${d.id}`} className="font-medium text-brand-900 hover:underline">
                  {d.fullName}
                </a>
                <p className="mt-0.5 text-xs text-muted">
                  {d.motivo === 'mismo-celular' ? 'Mismo celular' : `Mismo nombre, otro celular: ${formatPhone(d.phone)}`}
                  {' · '}
                  {d.resumen.length ? d.resumen.join(', ') : 'sin nada guardado'}
                </p>
              </div>
              <button type="button" onClick={() => setAbierto(d)} className="btn-outline shrink-0 text-sm">
                <Merge className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Unir fichas
              </button>
            </li>
          ))}
        </ul>
      </div>

      {abierto && (
        <UnirDialog
          esta={paciente}
          otra={abierto}
          onCerrar={() => setAbierto(null)}
          onUnidas={(id) => {
            setAbierto(null);
            onUnidas(id);
          }}
        />
      )}
    </>
  );
}

function UnirDialog({
  esta,
  otra,
  onCerrar,
  onUnidas,
}: {
  esta: Esta;
  otra: Duplicado;
  onCerrar: () => void;
  onUnidas: (id: string) => void;
}) {
  /* Por defecto queda la más vieja: suele ser la del mostrador, con los datos completos. */
  const [queda, setQueda] = useState<'esta' | 'otra'>(
    new Date(otra.createdAt).getTime() < new Date(esta.createdAt).getTime() ? 'otra' : 'esta',
  );
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function alTeclear(evento: KeyboardEvent) {
      if (evento.key === 'Escape' && !trabajando) onCerrar();
    }
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [onCerrar, trabajando]);

  const quedaId = queda === 'esta' ? esta.id : otra.id;
  const sobra = queda === 'esta' ? otra : esta;

  async function unir() {
    setTrabajando(true);
    setError(null);
    try {
      const r = await api.post<{ id: string }>(`/api/patients/${quedaId}/unir`, { sobra: sobra.id });
      onUnidas(r.id);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'No pudimos unir las fichas. Intenta de nuevo.');
      setTrabajando(false);
    }
  }

  const opcion = (cual: 'esta' | 'otra', f: { fullName: string; phone: string; documentId: string | null; createdAt: string }) => (
    <label
      className={`flex cursor-pointer gap-3 rounded-2xl border p-4 transition-colors ${
        queda === cual ? 'border-brand-500 bg-brand-50' : 'border-line hover:bg-brand-50/50'
      }`}
    >
      <input
        type="radio"
        name="queda"
        className="mt-1 accent-brand-700"
        checked={queda === cual}
        onChange={() => setQueda(cual)}
        disabled={trabajando}
      />
      <span className="min-w-0 text-sm">
        <span className="block font-medium text-brand-900">{f.fullName}</span>
        <span className="mt-0.5 block text-xs text-muted">
          {formatPhone(f.phone)}
          {f.documentId ? ` · CC ${f.documentId}` : ' · sin cédula'}
          {` · creada el ${formatDateShort(f.createdAt)}`}
        </span>
      </span>
    </label>
  );

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unir-fichas-titulo"
    >
      <div className="max-h-[90vh] w-full min-w-0 max-w-md overflow-y-auto rounded-3xl bg-surface p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <h2 id="unir-fichas-titulo" className="font-display text-2xl leading-tight">
            Unir fichas
          </h2>
          <button
            type="button"
            onClick={onCerrar}
            disabled={trabajando}
            aria-label="Cerrar"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-brand-50 disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <p className="mt-4 text-sm font-medium text-brand-900">¿Con cuál ficha se queda?</p>
        <div className="mt-3 space-y-2.5">
          {opcion('esta', esta)}
          {opcion('otra', otra)}
        </div>

        <p className="mt-5 text-sm leading-relaxed text-muted">
          Todo lo de <strong className="text-brand-900">{sobra.fullName}</strong> —citas, planes, fotos,
          facturas, fichas y consentimientos— pasa a la ficha que queda, y se completan los datos que le
          falten. Después esa ficha se borra. Esto no se puede deshacer.
        </p>

        {error && <p className="mt-5 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

        <div className="mt-7 flex flex-col gap-3 sm:flex-row">
          <button type="button" onClick={onCerrar} disabled={trabajando} className="btn-outline sm:flex-1">
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void unir()}
            disabled={trabajando}
            className="btn-primary sm:flex-1"
          >
            {trabajando ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <>
                <Merge className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Sí, unirlas
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
