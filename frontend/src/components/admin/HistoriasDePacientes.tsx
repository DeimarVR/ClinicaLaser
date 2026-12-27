'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Eye, FileText, FolderInput, Loader2, Pencil, Plus, Search, UserPlus } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { fechaLarga, telefonoLocal } from '@/lib/format';
import type { PacienteConHistoria } from '@/lib/historiaEnWord';
import { HistoriaAbierta } from './HistoriaAbierta';
import { PacienteDialog } from './PacienteDialog';

/**
 * Los pacientes y su historia clínica (27/12, juan): nombre, celular y cédula,
 * y al lado la historia para verla y editarla, o el botón para crearla. Van
 * primero los que ya la tienen.
 */
export function HistoriasDePacientes() {
  const [datos, setDatos] = useState<{ items: PacienteConHistoria[]; conHistoria: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [abierta, setAbierta] = useState<{ id: string; inicial?: string } | null>(null);
  const [editando, setEditando] = useState<string | 'nuevo' | null>(null);
  const [esAdmin, setEsAdmin] = useState(false);

  const cargar = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setDatos(await api.get(`/api/historias?${new URLSearchParams({ q: busqueda.trim() })}`, { signal }));
        setError(null);
      } catch (fallo) {
        if (signal?.aborted || (fallo as Error)?.name === 'AbortError') return;
        setError(fallo instanceof Error ? fallo.message : 'No pudimos cargar los pacientes');
      }
    },
    [busqueda],
  );

  useEffect(() => {
    const control = new AbortController();
    const espera = setTimeout(() => void cargar(control.signal), 300);
    return () => {
      clearTimeout(espera);
      control.abort();
    };
  }, [cargar]);

  useEffect(() => {
    api
      .get<{ user: { role: string } }>('/api/auth/me')
      .then((d) => setEsAdmin(d.user.role === 'ADMIN'))
      .catch(() => undefined);
  }, []);

  const cerrar = useCallback(
    (cambio: boolean) => {
      setAbierta(null);
      if (cambio) void cargar();
    },
    [cargar],
  );

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-[240px] flex-1 items-center gap-2 rounded-xl border border-line bg-white px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} aria-hidden />
          <input
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Nombre, cédula o celular…"
            aria-label="Buscar pacientes"
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted"
          />
        </div>
        <button type="button" onClick={() => setEditando('nuevo')} className="btn-primary px-4 py-2.5 text-sm">
          <UserPlus className="h-4 w-4" strokeWidth={1.8} aria-hidden />
          Nuevo paciente
        </button>
        {esAdmin && (
          <Link href="/admin/control-pacientes/traer-historias" className="btn-outline px-4 py-2.5 text-sm">
            <FolderInput className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            Traer historias
          </Link>
        )}
      </div>

      {error && <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>}

      {!datos ? (
        !error && (
          <p className="flex items-center gap-3 py-20 text-muted">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Cargando…
          </p>
        )
      ) : (
        <>
          <p className="mt-4 text-sm text-muted">
            {datos.conHistoria} de {datos.total} pacientes tienen historia clínica.
          </p>
          {datos.items.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-dashed border-line bg-surface px-6 py-16 text-center text-sm text-muted">
              No hay pacientes con esa búsqueda.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-line/60 overflow-hidden rounded-2xl border border-line bg-surface">
              {datos.items.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
                  <div className="min-w-0 flex-1 basis-56">
                    <Link href={`/admin/pacientes/${p.id}`} className="font-medium text-brand-800 hover:underline">
                      {p.fullName}
                    </Link>
                    <p className="mt-0.5 text-sm tabular-nums text-muted">
                      {p.phone ? telefonoLocal(p.phone) : 'Sin celular'} · {p.documentId ? `CC ${p.documentId}` : 'Sin cédula'}
                    </p>
                  </div>
                  <div className="basis-full text-sm sm:basis-52">
                    {p.historias ? (
                      <p className="flex items-start gap-2">
                        <FileText className="mt-0.5 h-4 w-4 shrink-0 text-brand-700" strokeWidth={1.8} aria-hidden />
                        <span>
                          {p.historias === 1 ? '1 visita' : `${p.historias} visitas`}
                          {p.ultima && <span className="block text-xs text-muted">Última: {fechaLarga(p.ultima)}</span>}
                        </span>
                      </p>
                    ) : (
                      <p className="text-muted">Sin historia clínica</p>
                    )}
                  </div>
                  <div className="flex w-full gap-2 sm:w-auto">
                    <button type="button" onClick={() => setEditando(p.id)} className="btn-outline px-4 py-2 text-sm">
                      <Pencil className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                      Editar datos
                    </button>
                    <button
                      type="button"
                      onClick={() => setAbierta({ id: p.id, ...(p.historias ? {} : { inicial: 'nueva' }) })}
                      className={`${p.historias ? 'btn-primary' : 'btn-outline'} flex-1 whitespace-nowrap px-4 py-2 text-sm sm:w-40 sm:flex-none`}
                    >
                      {p.historias ? <Eye className="h-4 w-4" strokeWidth={1.8} aria-hidden /> : <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden />}
                      {p.historias ? 'Ver historia' : 'Crear historia'}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {abierta && <HistoriaAbierta patientId={abierta.id} inicial={abierta.inicial} onCerrar={cerrar} />}
      {editando && (
        <PacienteDialog
          pacienteId={editando === 'nuevo' ? undefined : editando}
          nombreInicial={editando === 'nuevo' && !/\d/.test(busqueda) ? busqueda.trim() : undefined}
          onCerrar={() => setEditando(null)}
          onGuardado={() => {
            setEditando(null);
            void cargar();
          }}
        />
      )}
    </div>
  );
}
