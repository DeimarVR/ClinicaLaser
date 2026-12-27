'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Loader2, Pencil, Plus, Save, X } from 'lucide-react';
import { api, ApiError, traerArchivo } from '@/lib/apiClient';
import { edadCumplida } from '@/lib/controlEvolutivo';
import { WordEditable } from '@/lib/editarWord';
import { formatDateTime, hoyEnClinica, telefonoLocal } from '@/lib/format';
import { fechaDeHistoria, seVeEnPantalla, TIPOS_WORD, type HistoriaWord, type VersionDeHistoria } from '@/lib/historiaEnWord';
import { confirmar } from './Dialogo';

/**
 * LA HISTORIA CLÍNICA ABIERTA (27/12, juan): el mismo Word de la clínica en
 * pantalla, para verlo, llenarlo y cambiarlo ahí mismo.
 *
 * Se dibuja en el navegador: la historia de un paciente no sale a ningún visor
 * de afuera (los de Google y Office piden que el archivo sea público).
 */

const FORMATO_EN_BLANCO = '/api/historias/formato';

/** Sube un Word a su carpeta privada y devuelve dónde quedó. */
export async function subirWord(archivo: Blob, tipo: string): Promise<{ ruta: string; tamano: number }> {
  const { urlDeSubida, ruta } = await api.post<{ urlDeSubida: string; ruta: string }>('/api/uploads', {
    carpeta: 'historias',
    contentType: tipo,
    size: archivo.size,
  });
  const respuesta = await fetch(urlDeSubida, { method: 'PUT', body: archivo, headers: { 'Content-Type': tipo } });
  if (!respuesta.ok) throw new Error('No pudimos subir el Word. Revisa tu internet e intenta de nuevo.');
  return { ruta, tamano: archivo.size };
}

export async function descargarWord(ruta: string, nombre: string): Promise<void> {
  const url = URL.createObjectURL(await traerArchivo(ruta));
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombre;
  enlace.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const mensajeDe = (fallo: unknown, otro: string) => (fallo instanceof ApiError || fallo instanceof Error ? fallo.message : otro);

const ddmmaaaa = (clave: string) => clave.split('-').reverse().join('/');

interface FichaMinima {
  fullName: string;
  documentId: string | null;
  phone: string;
  email: string | null;
  birthDate: string | null;
}

type Vista = { tipo: 'nueva' } | { tipo: 'ver'; id: string } | { tipo: 'version'; id: string; version: VersionDeHistoria };

export function HistoriaAbierta({
  patientId,
  inicial,
  onCerrar,
}: {
  patientId: string;
  /** El documento por el que se abre; `nueva` para empezar uno; vacío, el más reciente (o uno nuevo si no hay). */
  inicial?: string;
  /** `cambio`: se guardó algo mientras estaba abierta. */
  onCerrar: (cambio: boolean) => void;
}) {
  const hoja = useRef<HTMLDivElement>(null);
  const word = useRef<WordEditable | null>(null);
  const [paciente, setPaciente] = useState<FichaMinima | null>(null);
  const [items, setItems] = useState<HistoriaWord[]>([]);
  const [vista, setVista] = useState<Vista | null>(null);
  const [editando, setEditando] = useState(false);
  const [estado, setEstado] = useState<'cargando' | 'listo' | 'error'>('cargando');
  const [textoViejo, setTextoViejo] = useState<string | null>(null);
  const [copiaDe, setCopiaDe] = useState<string | null>(null);
  const [sinGuardar, setSinGuardar] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<{ malo: boolean; texto: string } | null>(null);
  const cambio = useRef(false);

  const indice = vista && vista.tipo !== 'nueva' ? items.findIndex((h) => h.id === vista.id) : -1;
  const abierta = indice >= 0 ? items[indice] : null;

  useEffect(() => {
    let vigente = true;
    Promise.all([
      api.get<FichaMinima>(`/api/patients/${patientId}`),
      api.get<{ items: HistoriaWord[] }>(`/api/patients/${patientId}/historias`),
    ])
      .then(([ficha, lista]) => {
        if (!vigente) return;
        setPaciente(ficha);
        setItems(lista.items);
        const primero = inicial ?? (lista.items.find((h) => h.fecha) ?? lista.items[0])?.id ?? 'nueva';
        setVista(primero === 'nueva' ? { tipo: 'nueva' } : { tipo: 'ver', id: primero });
        setEditando(primero === 'nueva');
      })
      .catch((fallo) => {
        if (!vigente) return;
        setEstado('error');
        setAviso({ malo: true, texto: mensajeDe(fallo, 'No pudimos abrir la historia') });
      });
    return () => {
      vigente = false;
    };
  }, [patientId, inicial]);

  /* Dibuja el documento elegido y, si se está editando, deja escribir en él. */
  useEffect(() => {
    if (!vista || !paciente) return;
    let vigente = true;
    let soltar: (() => void) | undefined;
    (async () => {
      setEstado('cargando');
      setTextoViejo(null);
      setSinGuardar(false);
      word.current = null;
      try {
        let archivo: Blob;
        if (vista.tipo === 'nueva') {
          /* Con una visita anterior se parte de ella, como hace la clínica: se repite casi todo. */
          /* Sin fecha en el nombre suele ser una fórmula o unas recomendaciones, no una visita. */
          const anterior = items.find((h) => h.fecha && seVeEnPantalla(h.nombre));
          setCopiaDe(anterior ? fechaDeHistoria(anterior) : null);
          const [base, yo] = await Promise.all([
            traerArchivo(anterior?.ruta ?? FORMATO_EN_BLANCO),
            api.get<{ user: { professional: { specialty: string } | null } }>('/api/auth/me'),
          ]);
          const nuevo = await WordEditable.abrir(base);
          const edad = edadCumplida(paciente.birthDate);
          nuevo.rellenar({
            nombre: paciente.fullName,
            cedula: paciente.documentId,
            celular: telefonoLocal(paciente.phone),
            correo: paciente.email,
            nacimiento: paciente.birthDate?.slice(0, 10),
            edad: edad === null ? null : `${edad} años`,
            fecha: ddmmaaaa(hoyEnClinica()),
            hora: new Date().toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: 'numeric', minute: '2-digit' }),
          });
          const especialidad = yo.user.professional?.specialty;
          if (!anterior && especialidad && !/capilar/i.test(especialidad)) nuevo.quitarSello();
          word.current = nuevo;
          archivo = await nuevo.paraDibujar();
        } else {
          const h = items.find((x) => x.id === vista.id);
          if (!h) throw new Error('Ese archivo ya no está');
          const ruta = vista.tipo === 'version' ? vista.version.ruta : h.ruta;
          if (!ruta.endsWith('.docx')) {
            if (vista.tipo === 'version') throw new Error('Esa versión es un Word antiguo. Descárgala para verla.');
            const { texto } = await api.get<{ texto: string }>(`/api/patients/${patientId}/historias/${h.id}`);
            if (vigente) {
              setTextoViejo(texto);
              setEstado('listo');
            }
            return;
          }
          archivo = await traerArchivo(ruta);
          if (editando) {
            word.current = await WordEditable.abrir(archivo);
            archivo = await word.current.paraDibujar();
          }
        }
        const { renderAsync } = await import('docx-preview');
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
        /* Century Gothic viene con Office: en un celular no está, y sin esto saldría en letra de periódico. */
        hoja.current.querySelectorAll<HTMLElement>('[style*="font-family"]').forEach((el) => {
          el.style.fontFamily += ', "Century Gothic", Questrial, Arial, sans-serif';
        });
        if (word.current) {
          soltar = word.current.activar(hoja.current, () => {
            setSinGuardar(true);
            setAviso(null);
          });
        }
        setEstado('listo');
      } catch (fallo) {
        if (!vigente) return;
        setEstado('error');
        setAviso({ malo: true, texto: mensajeDe(fallo, 'No pudimos mostrar este Word aquí. Descárgalo para abrirlo.') });
      }
    })();
    return () => {
      vigente = false;
      soltar?.();
    };
    // `items` cambia al guardar y ahí se cambia también la vista: volver a dibujar por él perdería lo escrito.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vista, editando, paciente, patientId]);

  /* En un celular la hoja no cabe: se achica entera, sin mover nada de sitio. */
  useEffect(() => {
    if (estado !== 'listo' || textoViejo !== null) return;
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
  }, [estado, textoViejo]);

  const puedeSalir = useCallback(async () => {
    if (!sinGuardar) return true;
    return confirmar({
      titulo: 'Hay cambios sin guardar',
      mensaje: 'Si sigues, se pierde lo que escribiste en esta historia.',
      aceptar: 'Salir sin guardar',
      cancelar: 'Seguir escribiendo',
      peligro: true,
    });
  }, [sinGuardar]);

  const cerrar = useCallback(async () => {
    if (await puedeSalir()) onCerrar(cambio.current);
  }, [puedeSalir, onCerrar]);

  useEffect(() => {
    const tecla = (evento: KeyboardEvent) => {
      /* Con cambios sin guardar, Escape es de la pregunta que está encima. */
      if (evento.key === 'Escape' && !sinGuardar) onCerrar(cambio.current);
    };
    const antesDeIrse = (evento: BeforeUnloadEvent) => {
      if (sinGuardar) evento.preventDefault();
    };
    window.addEventListener('keydown', tecla);
    window.addEventListener('beforeunload', antesDeIrse);
    return () => {
      window.removeEventListener('keydown', tecla);
      window.removeEventListener('beforeunload', antesDeIrse);
    };
  }, [onCerrar, sinGuardar]);

  async function ir(aVista: Vista, editar = false) {
    if (guardando || !(await puedeSalir())) return;
    setAviso(null);
    setVista(aVista);
    setEditando(editar);
  }

  async function guardar() {
    if (!word.current || !vista || vista.tipo === 'version') return;
    setGuardando(true);
    setAviso(null);
    try {
      const subido = await subirWord(await word.current.archivo(), TIPOS_WORD.docx);
      const hoy = hoyEnClinica();
      const guardada =
        vista.tipo === 'nueva'
          ? await api.post<HistoriaWord>(`/api/patients/${patientId}/historias`, {
              ...subido,
              nombre: `${hoy.split('-').reverse().join('-')} Historia clínica.docx`,
              fecha: hoy,
            })
          : await api.put<HistoriaWord>(`/api/patients/${patientId}/historias/${vista.id}`, { ...subido, sobre: abierta?.ruta ?? '' });
      cambio.current = true;
      setItems(
        [guardada, ...items.filter((h) => h.id !== guardada.id)].sort((a, b) => fechaDeHistoria(b).localeCompare(fechaDeHistoria(a))),
      );
      setSinGuardar(false);
      setEditando(false);
      setVista({ tipo: 'ver', id: guardada.id });
      setAviso({ malo: false, texto: 'Historia guardada.' });
    } catch (fallo) {
      setAviso({ malo: true, texto: mensajeDe(fallo, 'No pudimos guardar la historia') });
    } finally {
      setGuardando(false);
    }
  }

  async function descargar() {
    if (!abierta || vista?.tipo === 'nueva') return;
    try {
      await descargarWord(vista?.tipo === 'version' ? vista.version.ruta : abierta.ruta, abierta.nombre);
    } catch (fallo) {
      setAviso({ malo: true, texto: mensajeDe(fallo, 'No pudimos descargar el Word') });
    }
  }

  const escribiendo = editando && vista?.tipo !== 'version' && textoViejo === null;

  return (
    <div role="dialog" aria-modal="true" aria-label={`Historia clínica de ${paciente?.fullName ?? 'paciente'}`} className="fixed inset-0 z-50 flex flex-col bg-brand-900/60 backdrop-blur-sm">
      <div className="border-b border-line bg-surface px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <div className="min-w-0 flex-1 basis-40">
            <p className="truncate font-medium">{paciente?.fullName ?? 'Historia clínica'}</p>
            <p className="truncate text-xs text-muted">
              {paciente ? [paciente.documentId ? `CC ${paciente.documentId}` : 'Sin cédula', paciente.phone ? telefonoLocal(paciente.phone) : 'Sin celular'].join(' · ') : ''}
            </p>
          </div>
          {escribiendo ? (
            <>
              {vista?.tipo === 'ver' && (
                <button type="button" onClick={() => void ir(vista)} disabled={guardando} className="btn-outline px-4 py-2 text-sm">
                  Cancelar
                </button>
              )}
              <button type="button" onClick={() => void guardar()} disabled={guardando || estado !== 'listo' || (vista?.tipo === 'ver' && !sinGuardar)} className="btn-primary px-4 py-2 text-sm">
                {guardando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" strokeWidth={1.8} aria-hidden />}
                {guardando ? 'Guardando…' : 'Guardar'}
              </button>
            </>
          ) : (
            <>
              {vista?.tipo === 'ver' && textoViejo === null && estado === 'listo' && (
                <button type="button" onClick={() => void ir(vista, true)} className="btn-primary px-4 py-2 text-sm">
                  <Pencil className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                  Editar
                </button>
              )}
              {vista && (
                <button type="button" onClick={() => void ir({ tipo: 'nueva' }, true)} className="btn-outline px-4 py-2 text-sm">
                  <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                  Nueva visita
                </button>
              )}
              {abierta && (
                <button type="button" onClick={() => void descargar()} aria-label="Descargar" className="btn-outline px-4 py-2 text-sm">
                  <Download className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                  <span className="hidden sm:inline">Descargar</span>
                </button>
              )}
            </>
          )}
          <button type="button" onClick={() => void cerrar()} aria-label="Cerrar" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted hover:bg-brand-50">
            <X className="h-5 w-5" strokeWidth={1.8} aria-hidden />
          </button>
        </div>

        {vista?.tipo !== 'nueva' && abierta && !escribiendo && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <button
              type="button"
              aria-label="Visita anterior"
              disabled={indice >= items.length - 1}
              onClick={() => void ir({ tipo: 'ver', id: items[indice + 1].id })}
              className="grid h-9 w-9 place-items-center rounded-xl border border-line disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>
            <select
              aria-label="Visita"
              value={abierta.id}
              onChange={(e) => void ir({ tipo: 'ver', id: e.target.value })}
              className="h-9 min-w-0 max-w-full flex-1 rounded-xl border border-line bg-white px-3 outline-none sm:max-w-md"
            >
              {items.map((h) => (
                <option key={h.id} value={h.id}>
                  {ddmmaaaa(fechaDeHistoria(h))} · {h.nombre.replace(/\.docx?$/i, '')}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Visita siguiente"
              disabled={indice <= 0}
              onClick={() => void ir({ tipo: 'ver', id: items[indice - 1].id })}
              className="grid h-9 w-9 place-items-center rounded-xl border border-line disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
            {abierta.versiones.length > 0 && (
              <select
                aria-label="Cambios de esta historia"
                value={vista?.tipo === 'version' ? vista.version.ruta : ''}
                onChange={(e) => {
                  const version = abierta.versiones.find((v) => v.ruta === e.target.value);
                  void ir(version ? { tipo: 'version', id: abierta.id, version } : { tipo: 'ver', id: abierta.id });
                }}
                className="h-9 min-w-0 max-w-full rounded-xl border border-line bg-white px-3 outline-none"
              >
                <option value="">
                  Actual · {abierta.editadoPor ?? 'sin nombre'}, {formatDateTime(abierta.editadoEn ?? abierta.createdAt)}
                </option>
                {abierta.versiones.map((v) => (
                  <option key={v.ruta} value={v.ruta}>
                    Antes · {v.por ?? 'sin nombre'}, {formatDateTime(v.en)}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        {escribiendo && estado === 'listo' && !aviso && (
          <p className="mt-3 rounded-xl bg-brand-50 px-4 py-2 text-sm text-brand-900">
            {vista?.tipo === 'nueva' && copiaDe
              ? `Empieza con lo de la visita del ${ddmmaaaa(copiaDe)}. Revisa cada dato y cambia lo que sea distinto hoy antes de guardar.`
              : vista?.tipo === 'nueva'
                ? 'Toca cualquier renglón de la hoja para llenarlo. Los datos del paciente ya están puestos.'
                : 'Toca cualquier renglón de la hoja para cambiarlo. Lo anterior no se borra.'}
          </p>
        )}
        {vista?.tipo === 'version' && (
          <p className="mt-3 rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900">Estás viendo cómo estaba antes. No es la historia actual.</p>
        )}
        {aviso && (
          <p role="status" className={`mt-3 rounded-xl px-4 py-2 text-sm ${aviso.malo ? 'bg-red-50 text-red-700' : 'bg-brand-50 text-brand-900'}`}>
            {aviso.texto}
          </p>
        )}
      </div>

      <div className="flex-1 overflow-auto p-3 sm:p-8">
        {estado === 'cargando' && (
          <p className="flex items-center justify-center gap-3 py-20 text-white">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Abriendo la historia…
          </p>
        )}
        {textoViejo !== null && abierta && (
          <div className="mx-auto max-w-3xl rounded-2xl bg-white p-6 text-sm text-black shadow-lift sm:p-10">
            <p className="mb-6 rounded-xl bg-amber-50 px-4 py-3 text-amber-900">
              Este archivo es un Word antiguo (.doc): aquí se ve solo el texto. Para verlo con su formato y editarlo, ábrelo en Word, guárdalo como .docx y súbelo de nuevo.
            </p>
            <div className="whitespace-pre-wrap leading-relaxed">{textoViejo}</div>
          </div>
        )}
        <div
          ref={hoja}
          className={`hoja-word mx-auto w-fit text-black [&>section]:mb-6 [&>section]:bg-white [&>section]:shadow-lift ${estado === 'listo' && textoViejo === null ? '' : 'hidden'}`}
        />
      </div>
    </div>
  );
}
