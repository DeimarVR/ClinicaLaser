'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ArrowLeft, CheckCircle2, FolderInput, Loader2 } from 'lucide-react';
import type JSZip from 'jszip';
import { subirWord } from '@/components/admin/HistoriaAbierta';
import { api } from '@/lib/apiClient';
import { telefonoLocal } from '@/lib/format';
import { TIPOS_WORD, tipoDeWord, type PersonaCruzada, type PersonaPorTraer } from '@/lib/historiaEnWord';

/**
 * Traer las historias que la clínica tenía en su computador (27/12). Primero se
 * ve de quién es cada una; no se sube nada hasta confirmar. Se puede cortar y
 * volver a empezar: lo que ya quedó en la ficha no se repite.
 */

type Destino = '' | 'nuevo' | 'no' | string;

interface Fila extends PersonaPorTraer {
  cruce: PersonaCruzada;
  destino: Destino;
  estado: 'pendiente' | 'subiendo' | 'lista' | 'error';
  hechos: number;
  fallo?: string;
}

const PORQUE: Record<string, string> = { cédula: 'misma cédula', celular: 'mismo celular', nombre: 'nombre igual o parecido' };

/** El Word completo: con sus imágenes comunes puestas otra vez en su sitio. */
async function sacarWord(zip: JSZip, a: PersonaPorTraer['archivos'][number]): Promise<Blob | null> {
  const contenido = await zip.file(a.en)?.async('arraybuffer');
  if (!contenido) return null;
  const { default: Zip } = await import('jszip');
  const word = await Zip.loadAsync(contenido);
  for (const [donde, cual] of Object.entries(a.comunes ?? {})) {
    const imagen = await zip.file(cual)?.async('arraybuffer');
    if (!imagen) return null;
    word.file(donde, imagen);
  }
  return word.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: TIPOS_WORD.docx });
}

export default function TraerHistoriasPage() {
  const entrada = useRef<HTMLInputElement>(null);
  const zip = useRef<JSZip | null>(null);
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [leyendo, setLeyendo] = useState(false);
  const [subiendo, setSubiendo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!subiendo) return;
    const antesDeIrse = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', antesDeIrse);
    return () => window.removeEventListener('beforeunload', antesDeIrse);
  }, [subiendo]);

  async function leer(archivo: File) {
    setLeyendo(true);
    setError(null);
    try {
      const { default: Zip } = await import('jszip');
      zip.current = await Zip.loadAsync(archivo);
      const indice = await zip.current.file('historias.json')?.async('string');
      if (!indice) throw new Error('Ese archivo no es el de las historias. Escoge «historias-clinilaser.zip».');
      const { personas } = JSON.parse(indice) as { personas: PersonaPorTraer[] };
      const { items } = await api.post<{ items: PersonaCruzada[] }>('/api/historias/cruzar', {
        personas: personas.map(({ clave, nombre, documento, celular }) => ({ clave, nombre, documento, celular })),
      });
      setFilas(
        personas
          .map((p, i): Fila => {
            const cruce = items[i];
            /* El mismo celular con otro nombre es otra persona (27/12, juan): va en su propia ficha. */
            const porNombre = cruce.candidatos.filter((c) => c.porque.includes('nombre') || c.porque.includes('cédula'));
            /* Un solo paciente con ese nombre y sin otra cédula: se propone ese, y se puede cambiar. */
            const unico = porNombre.length === 1 && (!porNombre[0].documentId || porNombre[0].documentId === p.documento) ? porNombre[0].id : '';
            return { ...p, celular: cruce.celularDeSuCita ? telefonoLocal(cruce.celularDeSuCita) : p.celular, cruce, destino: cruce.seguro ?? (porNombre.length ? unico : 'nuevo'), estado: 'pendiente', hechos: 0 };
          })
          .sort((a, b) => Number(b.destino === '') - Number(a.destino === '') || Number(b.avisos.length > 0) - Number(a.avisos.length > 0) || a.nombre.localeCompare(b.nombre)),
      );
    } catch (fallo) {
      setError(fallo instanceof Error ? fallo.message : 'No pudimos leer ese archivo');
    } finally {
      setLeyendo(false);
      if (entrada.current) entrada.current.value = '';
    }
  }

  const cambiar = (clave: string, con: Partial<Fila>) => setFilas((antes) => antes?.map((f) => (f.clave === clave ? { ...f, ...con } : f)) ?? null);

  async function subirPersona(f: Fila) {
    cambiar(f.clave, { estado: 'subiendo', fallo: undefined });
    try {
      const { id, yaTiene } = await api.post<{ id: string; yaTiene: string[] }>('/api/historias/ficha', {
        patientId: f.destino === 'nuevo' ? null : f.destino,
        nombre: f.nombre,
        documento: f.documento,
        celular: f.celular,
        nacimiento: f.nacimiento,
        avisos: f.avisos,
      });
      /* Si se corta a la mitad, al reintentar sigue en esta misma ficha y no crea otra. */
      cambiar(f.clave, { destino: id, ...(f.destino === 'nuevo' ? { cruce: { ...f.cruce, candidatos: [{ id, fullName: f.nombre, phone: f.celular, documentId: f.documento || null, porque: [] }] } } : {}) });
      let hechos = 0;
      for (const a of f.archivos) {
        if (!yaTiene.includes(a.nombre)) {
          const tipo = tipoDeWord(a.nombre);
          const contenido = zip.current && (await sacarWord(zip.current, a));
          if (!tipo || !contenido) throw new Error(`Falta «${a.nombre}» en el archivo.`);
          const subido = await subirWord(contenido, tipo);
          await api.post(`/api/patients/${id}/historias`, { ...subido, nombre: a.nombre, ...(a.fecha ? { fecha: a.fecha } : {}) });
        }
        hechos += 1;
        cambiar(f.clave, { hechos });
      }
      cambiar(f.clave, { estado: 'lista' });
    } catch (fallo) {
      cambiar(f.clave, { estado: 'error', fallo: fallo instanceof Error ? fallo.message : 'No pudimos subirla' });
    }
  }

  const porSubir = filas?.filter((f) => f.destino && f.destino !== 'no' && f.estado !== 'lista') ?? [];
  const porEscoger = filas?.filter((f) => !f.destino).length ?? 0;
  const listas = filas?.filter((f) => f.estado === 'lista').length ?? 0;

  async function subirTodo() {
    setSubiendo(true);
    for (const f of porSubir) await subirPersona(f);
    setSubiendo(false);
  }

  return (
    <div className="mx-auto max-w-4xl pb-28">
      <Link href="/admin/control-pacientes" className="inline-flex items-center gap-2 text-sm text-muted hover:text-brand-800">
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Control de pacientes
      </Link>
      <h1 className="mt-4 text-3xl">Traer historias clínicas</h1>
      <p className="mt-2 text-muted">Primero revisas de quién es cada historia. No se sube nada hasta que confirmes.</p>

      <input ref={entrada} type="file" accept=".zip" aria-label="Archivo de historias" className="sr-only" onChange={(e) => e.target.files?.[0] && void leer(e.target.files[0])} />
      {error && <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>}

      {!filas ? (
        <button type="button" onClick={() => entrada.current?.click()} disabled={leyendo} className="btn-primary mt-8">
          {leyendo ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FolderInput className="h-4 w-4" strokeWidth={1.8} aria-hidden />}
          {leyendo ? 'Leyendo…' : 'Escoger el archivo'}
        </button>
      ) : (
        <>
          <ul className="mt-8 space-y-3">
            {filas.map((f) => (
              <li key={f.clave} className={`rounded-2xl border bg-surface p-4 sm:p-5 ${f.destino ? 'border-line' : 'border-amber-400'}`}>
                <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="font-medium">{f.nombre}</p>
                    <p className="mt-0.5 text-sm tabular-nums text-muted">
                      {f.celular || 'Sin celular'} · {f.documento ? `CC ${f.documento}` : 'Sin cédula'} · {f.archivos.length === 1 ? '1 archivo' : `${f.archivos.length} archivos`}
                    </p>
                  </div>
                  <div className="w-full sm:w-80">
                    {f.estado === 'lista' ? (
                      <p className="flex items-center gap-2 text-sm font-medium text-emerald-700">
                        <CheckCircle2 className="h-4 w-4" aria-hidden />
                        <Link href={`/admin/pacientes/${f.destino}`} className="hover:underline">Lista, ver la ficha</Link>
                      </p>
                    ) : f.estado === 'subiendo' ? (
                      <p className="flex items-center gap-2 text-sm text-muted">
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                        Subiendo {f.hechos} de {f.archivos.length}
                      </p>
                    ) : (
                      <select
                        aria-label={`Dónde va la historia de ${f.nombre}`}
                        value={f.destino}
                        disabled={subiendo}
                        onChange={(e) => cambiar(f.clave, { destino: e.target.value })}
                        className="w-full rounded-xl border border-line bg-white px-3 py-2 text-sm outline-none"
                      >
                        {!f.destino && <option value="">¿Es alguno de estos? Escoge…</option>}
                        {f.cruce.candidatos.map((c) => (
                          <option key={c.id} value={c.id}>
                            Es {c.fullName}, {telefonoLocal(c.phone) || 'sin celular'}
                            {c.porque.length ? ` (${c.porque.map((x) => PORQUE[x] ?? x).join(' y ')})` : ''}
                          </option>
                        ))}
                        <option value="nuevo">Crear paciente nuevo</option>
                        <option value="no">No subir por ahora</option>
                      </select>
                    )}
                  </div>
                </div>
                {f.avisos.map((a) => (
                  <p key={a} className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
                    {a}
                  </p>
                ))}
                {f.fallo && <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{f.fallo}</p>}
              </li>
            ))}
          </ul>
          <div className="sticky bottom-4 mt-6 flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface p-4 shadow-lift">
            <p className="flex-1 basis-52 text-sm">
              {listas > 0 && `${listas} listas. `}
              {porEscoger > 0 ? `Falta escoger de quién ${porEscoger === 1 ? 'es 1 historia' : `son ${porEscoger} historias`}.` : porSubir.length ? 'Todo escogido.' : 'Terminado.'}
            </p>
            <button type="button" onClick={() => void subirTodo()} disabled={subiendo || !porSubir.length} className="btn-primary">
              {subiendo && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {subiendo ? 'Subiendo, no cierres esta página' : `Subir ${porSubir.length} ${porSubir.length === 1 ? 'paciente' : 'pacientes'}`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
