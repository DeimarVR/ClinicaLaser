'use client';

import { useCallback, useEffect, useState } from 'react';
import { ClipboardList, Download, Loader2, Pencil, Plus, Printer, X } from 'lucide-react';
import { api, ApiError } from '@/lib/apiClient';
import {
  FORMATOS_CLINICOS,
  fechaDeFormato,
  valoresIniciales,
  type FormatoClinico,
  type PacienteParaFormato,
} from '@/lib/formatosClinicos';
import type { MedicoDelPanel } from '@/lib/medicoElegido';

/**
 * LA HISTORIA CLÍNICA DEL DOCTOR, CON SUS FORMATOS (23/12/2026).
 *
 * Los formatos que mandó el doctor: se llenan aquí (con lo que ya se sabe del
 * paciente puesto solo) y el PDF sale sobre su propio documento. Los que se
 * llenan a mano en la cirugía se imprimen con los datos del paciente.
 */

interface Guardado {
  id: string;
  kind: string;
  data: Record<string, string>;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Abierto {
  formato: FormatoClinico;
  /** El guardado que se corrige; sin él es uno nuevo. */
  guardado?: Guardado;
}

export function FormatosDelPaciente({ paciente }: { paciente: PacienteParaFormato & { id: string } }) {
  const [items, setItems] = useState<Guardado[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [abierto, setAbierto] = useState<Abierto | null>(null);
  const [descargando, setDescargando] = useState<string | null>(null);
  const [yo, setYo] = useState<string>('');
  const [delDoctor, setDelDoctor] = useState<{ nombre: string; especialidad: string }>({ nombre: '', especialidad: '' });

  const cargar = useCallback(async () => {
    try {
      const d = await api.get<{ items: Guardado[] }>(`/api/patients/${paciente.id}/formatos`);
      setItems(d.items);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudieron cargar los formatos');
    } finally {
      setCargando(false);
    }
  }, [paciente.id]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    api
      .get<{ user: { fullName: string } }>('/api/auth/me')
      .then((d) => setYo(d.user.fullName))
      .catch(() => {});
    api
      .get<{ items: MedicoDelPanel[] }>('/api/medicos')
      .then((d) => {
        const doctor = d.items.find((m) => m.slug === 'doctor');
        if (doctor) setDelDoctor({ nombre: doctor.name !== doctor.label ? doctor.name : '', especialidad: doctor.specialty });
      })
      .catch(() => {});
  }, []);

  async function pdf(clave: string, id?: string, data?: Record<string, string>) {
    const formato = FORMATOS_CLINICOS.find((f) => f.clave === clave)!;
    setDescargando(id ?? clave);
    setError(null);
    try {
      await api.descargar(`/api/patients/${paciente.id}/formatos/pdf`, `${formato.nombre}.pdf`, { clave, id, data });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo armar el PDF');
    } finally {
      setDescargando(null);
    }
  }

  const deCada = (clave: string) => items.filter((i) => i.kind === clave);

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-xl">Historia clínica del doctor</h2>
          <p className="mt-1 text-sm text-muted">
            Sus formatos tal cual: se llenan aquí y el PDF sale sobre su documento.
          </p>
        </div>
      </div>

      {error && <p className="mt-4 rounded-2xl bg-red-50 px-5 py-3 text-sm text-red-700">{error}</p>}

      {cargando ? (
        <div className="flex items-center gap-3 py-10 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando…
        </div>
      ) : (
        <ul className="mt-4 grid gap-3 md:grid-cols-2">
          {FORMATOS_CLINICOS.map((f) => {
            const suyos = deCada(f.clave);
            return (
              <li key={f.clave} className="rounded-2xl border border-line bg-surface p-4">
                <div className="flex items-start gap-3">
                  <ClipboardList className="mt-0.5 h-5 w-5 shrink-0 text-brand-700" strokeWidth={1.6} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{f.nombre}</p>
                    <p className="text-xs text-muted">{f.descripcion}</p>
                  </div>
                </div>

                {/* Lo que ya tiene el paciente. */}
                {f.clase !== 'impreso' && suyos.length > 0 && (
                  <ul className="mt-3 space-y-1.5 text-sm">
                    {(f.clase === 'bitacora' ? suyos.slice(0, 3) : suyos).map((g) => (
                      <li key={g.id} className="flex items-center justify-between gap-2 rounded-xl bg-cream/60 px-3 py-1.5">
                        <span className="min-w-0 truncate">
                          {fechaDeFormato(g.data.fecha ?? g.data.fechaApertura ?? g.data.m1_fecha ?? g.createdAt.slice(0, 10))}
                          {g.data.hora ? ` · ${g.data.hora}` : ''}
                          {g.createdByName ? <span className="text-muted"> · {g.createdByName}</span> : null}
                        </span>
                        <span className="flex shrink-0 gap-1">
                          <button
                            type="button"
                            onClick={() => setAbierto({ formato: f, guardado: g })}
                            className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-surface"
                            title="Ver o corregir"
                          >
                            <Pencil className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                            <span className="sr-only">Ver o corregir</span>
                          </button>
                          {f.clase === 'registro' && (
                            <button
                              type="button"
                              onClick={() => void pdf(f.clave, g.id)}
                              disabled={descargando !== null}
                              className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-surface"
                              title="Descargar el PDF"
                            >
                              {descargando === g.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" strokeWidth={1.8} aria-hidden />}
                              <span className="sr-only">Descargar el PDF</span>
                            </button>
                          )}
                        </span>
                      </li>
                    ))}
                    {f.clase === 'bitacora' && suyos.length > 3 && (
                      <li className="px-3 text-xs text-muted">y {suyos.length - 3} más en el PDF</li>
                    )}
                  </ul>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {f.clase === 'impreso' ? (
                    <button type="button" onClick={() => setAbierto({ formato: f })} className="btn-outline px-4 py-2 text-sm">
                      <Printer className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                      Imprimir con sus datos
                    </button>
                  ) : (
                    !(f.unoPorPaciente && suyos.length > 0) && (
                      <button type="button" onClick={() => setAbierto({ formato: f })} className="btn-outline px-4 py-2 text-sm">
                        <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />
                        {f.clase === 'bitacora' ? 'Agregar atención' : f.unoPorPaciente ? 'Abrir' : 'Nueva'}
                      </button>
                    )
                  )}
                  {f.clase === 'bitacora' && suyos.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void pdf(f.clave)}
                      disabled={descargando !== null}
                      className="btn-outline px-4 py-2 text-sm"
                    >
                      {descargando === f.clave ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" strokeWidth={1.8} aria-hidden />}
                      PDF
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {abierto && (
        <DialogoFormato
          abierto={abierto}
          paciente={paciente}
          extra={{ quienAtiende: yo, medico: delDoctor.nombre, especialidad: delDoctor.especialidad }}
          onCerrar={() => setAbierto(null)}
          onGuardado={async (guardado) => {
            await cargar();
            setAbierto(null);
            if (guardado && abierto.formato.clase === 'registro') void pdf(abierto.formato.clave, guardado.id);
          }}
          onImprimir={(data) => {
            void pdf(abierto.formato.clave, undefined, data);
            setAbierto(null);
          }}
        />
      )}
    </section>
  );
}

function DialogoFormato({
  abierto,
  paciente,
  extra,
  onCerrar,
  onGuardado,
  onImprimir,
}: {
  abierto: Abierto;
  paciente: PacienteParaFormato & { id: string };
  extra: { quienAtiende: string; medico: string; especialidad: string };
  onCerrar: () => void;
  onGuardado: (guardado: Guardado | null) => void | Promise<void>;
  onImprimir: (data: Record<string, string>) => void;
}) {
  const { formato, guardado } = abierto;
  const [valores, setValores] = useState<Record<string, string>>(() =>
    guardado ? { ...guardado.data } : valoresIniciales(formato, paciente, extra),
  );
  const [pestana, setPestana] = useState(0);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const conPestanas = formato.secciones.length > 1;
  const secciones = conPestanas ? [formato.secciones[pestana]] : formato.secciones;

  async function guardar() {
    setGuardando(true);
    setError(null);
    try {
      const resultado = guardado
        ? await api.put<Guardado>(`/api/patients/${paciente.id}/formatos/${guardado.id}`, { data: valores })
        : await api.post<Guardado>(`/api/patients/${paciente.id}/formatos`, { clave: formato.clave, data: valores });
      await onGuardado(resultado);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'No se pudo guardar');
      setGuardando(false);
    }
  }

  const poner = (clave: string, v: string) => setValores((antes) => ({ ...antes, [clave]: v }));

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm">
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-surface p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl">{formato.nombre}</h2>
            <p className="mt-1 text-sm text-muted">
              {paciente.fullName}
              {formato.clase === 'impreso' ? ' · se imprime con estos datos y el resto se llena a mano' : ''}
            </p>
          </div>
          <button type="button" onClick={onCerrar} aria-label="Cerrar" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-muted hover:bg-brand-50">
            <X className="h-4 w-4" strokeWidth={1.8} aria-hidden />
          </button>
        </div>

        {conPestanas && (
          <div className="mt-5 flex rounded-xl border border-line p-1" role="tablist">
            {formato.secciones.map((s, i) => (
              <button
                key={s.titulo}
                type="button"
                role="tab"
                aria-selected={pestana === i}
                onClick={() => setPestana(i)}
                className={`flex-1 rounded-lg px-3 py-1.5 text-sm font-medium ${pestana === i ? 'bg-brand-700 text-white' : 'text-ink/70 hover:bg-brand-50'}`}
              >
                {s.titulo}
              </button>
            ))}
          </div>
        )}

        {secciones.map((s) => (
          <div key={s.titulo ?? 'unica'} className="mt-5 grid gap-4 sm:grid-cols-2">
            {s.campos.map((c) => {
              const clave = `${s.prefijo ?? ''}${c.clave}`;
              const id = `formato-${clave}`;
              const v = valores[clave] ?? '';
              return (
                <div key={clave} className={c.ancho || c.tipo === 'parrafo' ? 'sm:col-span-2' : ''}>
                  <label htmlFor={id} className="field-label">
                    {c.etiqueta}
                  </label>
                  {c.tipo === 'parrafo' ? (
                    <textarea id={id} value={v} onChange={(e) => poner(clave, e.target.value)} rows={c.clave === 'indicaciones' || c.clave === 'proceso' ? 6 : 3} className="field" />
                  ) : c.tipo === 'opciones' ? (
                    <select id={id} value={v} onChange={(e) => poner(clave, e.target.value)} className="field">
                      <option value="">—</option>
                      {c.opciones?.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  ) : c.tipo === 'sino' ? (
                    <div className="flex gap-2" role="group" aria-labelledby={id}>
                      {['SI', 'NO'].map((o) => (
                        <button
                          key={o}
                          type="button"
                          aria-pressed={v === o}
                          onClick={() => poner(clave, v === o ? '' : o)}
                          className={`h-10 flex-1 rounded-xl border text-sm font-medium ${v === o ? 'border-brand-700 bg-brand-700 text-white' : 'border-line hover:bg-brand-50'}`}
                        >
                          {o === 'SI' ? 'Sí' : 'No'}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <input
                      id={id}
                      type={c.tipo === 'fecha' ? 'date' : c.tipo === 'hora' ? 'time' : 'text'}
                      value={v}
                      onChange={(e) => poner(clave, e.target.value)}
                      className="field"
                    />
                  )}
                </div>
              );
            })}
          </div>
        ))}

        {error && <p className="mt-5 rounded-2xl bg-red-50 px-5 py-3 text-sm text-red-700">{error}</p>}

        <div className="mt-7 flex flex-wrap gap-3">
          {formato.clase === 'impreso' ? (
            <button type="button" onClick={() => onImprimir(valores)} className="btn-primary flex-1">
              <Download className="h-4 w-4" strokeWidth={2} aria-hidden />
              Descargar para imprimir
            </button>
          ) : (
            <button type="button" onClick={() => void guardar()} disabled={guardando} className="btn-primary flex-1">
              {guardando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {formato.clase === 'registro' ? 'Guardar y descargar el PDF' : 'Guardar'}
            </button>
          )}
          <button type="button" onClick={onCerrar} className="btn-outline px-6">
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
