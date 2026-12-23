'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Archive, FileText, Loader2, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { MigaConfiguracion } from '@/components/admin/MigaConfiguracion';
import { TextoConsentimiento } from '@/components/admin/TextoConsentimiento';
import { CONSENTIMIENTO_BASE } from '@/lib/consentimientoBase';
import type { AdminUser, Service } from '@/lib/types';
import { confirmar } from '@/components/admin/Dialogo';

/**
 * Las PLANTILLAS de consentimiento. Solo las plantillas.
 *
 * Esta pantalla y la de «Firmar consentimiento» eran una sola, con dos pestañas,
 * y eso mezclaba dos trabajos que no se parecen en nada:
 *
 *   PLANTILLA  el texto que redacta el centro. Se escribe una vez, se corrige
 *              en frío, se versiona. Es configuración.
 *   FIRMAR     el paciente delante con la tablet. Es el trabajo del día.
 *
 * Mezclados, para hacer firmar a alguien había que entrar a la lista de textos
 * —con sus botones de archivar y de borrar— y pulsar «Firmar» en la tarjeta de
 * la plantilla correcta. Un paso de configuración metido dentro de una tarea de
 * mostrador, con el botón de borrar a dos centímetros del de firmar.
 *
 * Lo que un paciente firmó tampoco está aquí: está en su ficha, que es donde se
 * pregunta si ya firmó, y en la pantalla de firmar, que lleva los últimos por si
 * alguien pide una copia.
 */

interface Plantilla {
  id: string;
  name: string;
  description: string | null;
  /** El consentimiento en sí, en texto plano. */
  body: string;
  version: number;
  active: boolean;
  services: Array<{ id: string; name: string }>;
  _count: { signatures: number };
}

export default function PlantillasConsentimientoPage() {
  const [plantillas, setPlantillas] = useState<Plantilla[]>([]);
  const [servicios, setServicios] = useState<Service[]>([]);
  const [verArchivadas, setVerArchivadas] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [usuario, setUsuario] = useState<AdminUser | null>(null);

  const [editando, setEditando] = useState<Plantilla | null>(null);
  const [creando, setCreando] = useState(false);
  const [leyendo, setLeyendo] = useState<Plantilla | null>(null);

  /* LOS DE LA CLÍNICA, TAL CUAL (23/12): se agregan con un botón cada uno. */
  const [deLaClinica, setDeLaClinica] = useState<
    Array<{ clave: string; nombre: string; descripcion: string; medico: string; agregado: boolean }>
  >([]);
  const [agregando, setAgregando] = useState<string | null>(null);
  const cargarDeLaClinica = useCallback(() => {
    void api
      .get<{ items: typeof deLaClinica }>('/api/consentimientos/de-la-clinica')
      .then((d) => setDeLaClinica(d.items))
      .catch(() => setDeLaClinica([]));
  }, []);
  useEffect(() => cargarDeLaClinica(), [cargarDeLaClinica]);

  async function agregarDeLaClinica(clave: string) {
    setAgregando(clave);
    setError(null);
    try {
      await api.post('/api/consentimientos/de-la-clinica', { clave });
      setAviso('Listo: el consentimiento quedó agregado tal cual lo mandó la clínica.');
      cargarDeLaClinica();
      await cargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo agregar');
    } finally {
      setAgregando(null);
    }
  }

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const [p, s] = await Promise.all([
        api.get<{ items: Plantilla[] }>(
          `/api/consentimientos${verArchivadas ? '?incluirInactivas=true' : ''}`,
        ),
        api.get<{ items: Service[] }>('/api/treatments'),
      ]);
      setPlantillas(p.items);
      setServicios(s.items);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar los consentimientos');
    } finally {
      setCargando(false);
    }
  }, [verArchivadas]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    void api
      .get<{ user: AdminUser }>('/api/auth/me')
      .then((r) => setUsuario(r.user))
      .catch(() => setUsuario(null));
  }, []);

  /**
   * Archivar es la única salida desde la lista de activos.
   *
   * Antes este botón borraba cuando nadie había firmado y archivaba cuando sí:
   * la misma acción con dos finales, decididos por un dato que no estaba a la
   * vista. Y la pantalla ofrecía «Ver archivadas» sin nada que pareciera
   * archivar. Ahora se archiva siempre, y el borrado definitivo vive en la
   * vista de archivados, que es donde uno ya está mirando lo que quiere
   * limpiar.
   */
  async function archivar(plantilla: Plantilla) {
    if (
      !(await confirmar({
        titulo: 'Archivar el consentimiento',
        mensaje: `«${plantilla.name}» deja de aparecer al firmar, pero no se pierde: se puede reactivar cuando quieras. Lo que ya firmaron los pacientes no se toca.`,
        aceptar: 'Archivar',
      }))
    ) {
      return;
    }

    try {
      await api.delete(`/api/consentimientos/${plantilla.id}`);
      setAviso(`«${plantilla.name}» se archivó.`);
      void cargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos archivar el consentimiento');
    }
  }

  async function eliminar(plantilla: Plantilla) {
    const firmas = plantilla._count.signatures;
    const advertencia =
      firmas > 0
        ? `\n\nLos ${firmas} documento(s) que ya firmaron los pacientes NO se borran y siguen siendo válidos, pero dejarán de estar agrupados bajo este consentimiento.`
        : '';

    if (
      !(await confirmar({
        titulo: 'Borrar definitivamente',
        mensaje: `Se pierde el texto de «${plantilla.name}» y no hay forma de recuperarlo.${advertencia}`,
        aceptar: 'Borrar',
        peligro: true,
      }))
    ) {
      return;
    }

    try {
      await api.delete(`/api/consentimientos/${plantilla.id}?definitivo=true`);
      setAviso(`«${plantilla.name}» se borró definitivamente.`);
      void cargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos borrar el consentimiento');
    }
  }

  async function reactivar(plantilla: Plantilla) {
    try {
      await api.delete(`/api/consentimientos/${plantilla.id}?activa=true`);
      setAviso(`«${plantilla.name}» volvió a la lista.`);
      void cargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos reactivar el consentimiento');
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <MigaConfiguracion />

      <div className="mt-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl">Plantillas de consentimiento</h1>
          <p className="mt-2 max-w-2xl text-muted">
            Los textos que redactó el centro. Lo que ya firmaron los pacientes no cambia aunque
            corrijas el texto: cada firma guarda su propia versión.
          </p>
        </div>
        <button type="button" onClick={() => setCreando(true)} className="btn-primary shrink-0">
          <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />
          Nueva plantilla
        </button>
      </div>

      {/*
        El recordatorio de dónde se firma. Esta pantalla ERA el sitio donde se
        firmaba, así que quien lleva meses usando el panel va a venir aquí por
        costumbre; dejarle el camino escrito cuesta una línea y ahorra el
        «¿dónde se fue el botón de firmar?».
      */}
      <p className="mt-6 rounded-2xl bg-brand-50 px-5 py-4 text-sm text-brand-800">
        ¿Vas a hacer firmar a un paciente? Eso no se hace aquí:{' '}
        <Link href="/admin/consentimientos" className="underline underline-offset-2">
          Firmar consentimiento
        </Link>{' '}
        está en el menú, y también hay un botón en la ficha de cada paciente.
      </p>

      {deLaClinica.some((d) => !d.agregado) && (
        <div className="mt-6 rounded-2xl border border-line bg-surface p-5">
          <h2 className="font-display text-lg">Los consentimientos de la clínica</h2>
          <p className="mt-1 text-sm text-muted">
            Los documentos que mandó la clínica, con su texto tal cual. Al agregarlos quedan listos para
            firmar: los espacios en blanco se llenan en la tablet y firman todos los que el documento nombra.
          </p>
          <ul className="mt-4 divide-y divide-line">
            {deLaClinica.map((d) => (
              <li key={d.clave} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{d.nombre}</p>
                  <p className="text-xs text-muted">
                    {d.medico === 'doctor' ? 'Doctor' : 'Doctora'} · {d.descripcion}
                  </p>
                </div>
                {d.agregado ? (
                  <span className="text-sm text-muted">Ya está</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void agregarDeLaClinica(d.clave)}
                    disabled={agregando !== null}
                    className="btn-outline px-4 py-2 text-sm"
                  >
                    {agregando === d.clave ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />}
                    Agregar
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-6">
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={verArchivadas}
            onChange={(evento) => setVerArchivadas(evento.target.checked)}
            className="h-4 w-4 rounded border-brand-300 text-brand-700 focus:ring-brand-500"
          />
          Ver archivadas
        </label>
      </div>

      {error && <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>}
      {aviso && (
        <p className="mt-6 rounded-2xl bg-brand-50 px-5 py-4 text-sm text-brand-800">{aviso}</p>
      )}

      {cargando ? (
        <div className="flex items-center gap-3 py-20 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando…
        </div>
      ) : plantillas.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-line bg-surface px-6 py-16 text-center">
          <FileText className="mx-auto h-7 w-7 text-brand-300" strokeWidth={1.5} aria-hidden />
          <p className="mt-3 text-sm text-muted">
            Todavía no hay ninguna plantilla. Escribe el consentimiento que el centro tiene
            redactado en papel y queda listo para firmarse en la tablet.
          </p>
        </div>
      ) : (
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          {plantillas.map((plantilla) => (
            <article key={plantilla.id} className="rounded-2xl border border-line bg-surface p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className={`font-display text-lg ${plantilla.active ? '' : 'text-muted'}`}>
                    {plantilla.name}
                  </h2>
                  {!plantilla.active && (
                    <span className="mt-1 inline-block rounded-full bg-line/60 px-2 py-0.5 text-[0.65rem] text-ink/60">
                      Archivado
                    </span>
                  )}
                  {plantilla.description && (
                    <p className="mt-1 text-sm text-muted">{plantilla.description}</p>
                  )}
                </div>
                <span className="shrink-0 rounded-full bg-brand-50 px-3 py-1 text-xs text-brand-700">
                  v{plantilla.version}
                </span>
              </div>

              {plantilla.services.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {plantilla.services.map((s) => (
                    <span
                      key={s.id}
                      className="rounded-full border border-line px-3 py-1 text-xs text-ink/70"
                    >
                      {s.name}
                    </span>
                  ))}
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                {plantilla.active ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setEditando(plantilla)}
                      className="btn-outline px-3 py-2 text-sm"
                    >
                      <Pencil className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                      Editar el texto
                    </button>
                    <button
                      type="button"
                      onClick={() => setLeyendo(plantilla)}
                      className="btn-outline px-3 py-2 text-sm"
                    >
                      Leer
                    </button>
                    {/*
                      Archivar, sin más. Tenga firmas o no: un solo concepto,
                      reversible, y el borrado de verdad vive en la vista de
                      archivados.
                    */}
                    {usuario?.role === 'ADMIN' && (
                      <button
                        type="button"
                        onClick={() => void archivar(plantilla)}
                        title="Deja de aparecer al firmar. Se puede reactivar."
                        className="btn-outline px-3 py-2 text-sm"
                      >
                        <Archive className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                        Archivar
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void reactivar(plantilla)}
                      className="btn-outline px-4 py-2 text-sm"
                    >
                      <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                      Reactivar
                    </button>
                    <button
                      type="button"
                      onClick={() => setLeyendo(plantilla)}
                      className="btn-outline px-3 py-2 text-sm"
                    >
                      Leer
                    </button>
                    {usuario?.role === 'ADMIN' && (
                      <button
                        type="button"
                        onClick={() => void eliminar(plantilla)}
                        title="Se pierde el texto. No tiene vuelta."
                        className="btn-outline px-3 py-2 text-sm text-red-600 hover:border-red-300 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                        Borrar
                      </button>
                    )}
                  </>
                )}

                <span className="ml-auto text-xs text-muted">
                  {plantilla._count.signatures}{' '}
                  {plantilla._count.signatures === 1 ? 'firma' : 'firmas'}
                </span>
              </div>
            </article>
          ))}
        </div>
      )}

      {(creando || editando) && (
        <PlantillaDialog
          plantilla={editando}
          servicios={servicios}
          onCerrar={() => {
            setCreando(false);
            setEditando(null);
          }}
          onGuardado={() => {
            setCreando(false);
            setEditando(null);
            void cargar();
          }}
        />
      )}

      {leyendo && <LectorDialog plantilla={leyendo} onCerrar={() => setLeyendo(null)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Lectura
 * ------------------------------------------------------------------ */

/** El consentimiento tal como se va a imprimir, para leerlo sin firmar nada. */
function LectorDialog({ plantilla, onCerrar }: { plantilla: Plantilla; onCerrar: () => void }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-surface p-8">
        <h2 className="font-display text-2xl">{plantilla.name}</h2>
        <p className="mt-1 text-sm text-muted">
          Versión {plantilla.version}
          {plantilla.description ? ` · ${plantilla.description}` : ''}
        </p>

        <div className="mt-6 rounded-2xl border border-line bg-cream/40 p-6">
          <TextoConsentimiento texto={plantilla.body} />
        </div>

        <button type="button" onClick={onCerrar} className="btn-outline mt-6 w-full">
          Cerrar
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Alta y edición de plantilla
 * ------------------------------------------------------------------ */

function PlantillaDialog({
  plantilla,
  servicios,
  onCerrar,
  onGuardado,
}: {
  plantilla: Plantilla | null;
  servicios: Service[];
  onCerrar: () => void;
  onGuardado: () => void;
}) {
  const [form, setForm] = useState({
    name: plantilla?.name ?? '',
    description: plantilla?.description ?? '',
    /**
     * Al crear se arranca con el modelo en vez de con la hoja en blanco.
     * Redactar un consentimiento desde cero delante de una caja vacía es la
     * clase de tarea que se pospone para siempre; corregir un borrador, no.
     */
    body: plantilla?.body ?? CONSENTIMIENTO_BASE,
    serviceIds: plantilla?.services.map((s) => s.id) ?? [],
  });
  const [guardando, setGuardando] = useState(false);
  const [vistaPrevia, setVistaPrevia] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function alternarServicio(id: string) {
    setForm((actual) => ({
      ...actual,
      serviceIds: actual.serviceIds.includes(id)
        ? actual.serviceIds.filter((s) => s !== id)
        : [...actual.serviceIds, id],
    }));
  }

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();

    if (form.name.trim().length < 3) {
      setError('Ponle un nombre al consentimiento.');
      return;
    }
    if (form.body.trim().length < 120) {
      setError('El texto del consentimiento está demasiado corto.');
      return;
    }

    setGuardando(true);
    setError(null);
    try {
      if (plantilla) {
        await api.put(`/api/consentimientos/${plantilla.id}`, form);
      } else {
        await api.post('/api/consentimientos', form);
      }
      onGuardado();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos guardar el consentimiento');
      setGuardando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm">
      <form
        onSubmit={enviar}
        noValidate
        className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-3xl bg-surface p-8"
      >
        <h2 className="font-display text-2xl">
          {plantilla ? 'Editar consentimiento' : 'Nuevo consentimiento'}
        </h2>
        <p className="mt-1 text-sm text-muted">
          El texto que leerá y firmará el paciente. Lo que ya firmaron los pacientes no cambia.
        </p>

        <div className="mt-7 space-y-5">
          <div>
            <label htmlFor="c-nombre" className="field-label">Nombre *</label>
            <input
              id="c-nombre"
              value={form.name}
              onChange={(evento) => setForm({ ...form, name: evento.target.value })}
              className="field"
              placeholder="Consentimiento para trasplante capilar"
            />
          </div>

          <div>
            <label htmlFor="c-desc" className="field-label">
              Descripción <span className="font-normal text-muted">(opcional)</span>
            </label>
            <textarea
              id="c-desc"
              rows={2}
              value={form.description}
              onChange={(evento) => setForm({ ...form, description: evento.target.value })}
              className="field resize-none"
            />
          </div>

          <div>
            <label htmlFor="c-texto" className="field-label">
              Texto del consentimiento *
            </label>
            <textarea
              id="c-texto"
              rows={18}
              value={form.body}
              onChange={(evento) => setForm({ ...form, body: evento.target.value })}
              /*
                En el celular, 16px y tipografía normal. Por debajo de 16px iOS
                hace zoom al enfocar el campo y no lo deshace, que es el fallo
                que ya habíamos corregido en el resto del panel; y la
                monoespaciada, que en pantalla ancha ayuda a ver las MAYÚSCULAS
                de los títulos, en 390px deja treinta caracteres por línea.
                La altura también se recorta: dieciocho filas en un móvil son
                una pantalla y media de caja antes de llegar a los botones.
              */
              className="field h-56 text-base leading-relaxed sm:h-[28rem] sm:font-mono sm:text-[13px]"
              spellCheck
            />
            <p className="mt-1.5 text-xs text-muted">
              Escríbelo como lo dirías en papel. Una línea EN MAYÚSCULAS sale como título de
              sección y una que empieza por «-» sale como viñeta. El PDF se arma solo al firmar.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setVistaPrevia((estaba) => !estaba)}
            className="btn-outline w-full text-sm"
          >
            {vistaPrevia ? 'Ocultar la vista previa' : 'Ver cómo queda'}
          </button>

          {vistaPrevia && (
            <div className="rounded-2xl border border-line bg-cream/40 p-6">
              <TextoConsentimiento texto={form.body} />
            </div>
          )}

          {plantilla && (
            <p className="rounded-xl bg-accent-100/60 px-4 py-3 text-xs text-accent-700">
              Si cambias el texto, la versión sube a v{plantilla.version + 1}. Las firmas
              anteriores conservan la versión con la que se firmaron.
            </p>
          )}

          <div>
            <span className="field-label">Procedimientos a los que aplica</span>
            <div className="flex flex-wrap gap-1.5">
              {servicios.map((servicio) => (
                <button
                  key={servicio.id}
                  type="button"
                  onClick={() => alternarServicio(servicio.id)}
                  aria-pressed={form.serviceIds.includes(servicio.id)}
                  className={`rounded-full px-3 py-1.5 text-xs transition-colors ${
                    form.serviceIds.includes(servicio.id)
                      ? 'bg-brand-700 text-white'
                      : 'border border-line text-ink/75 hover:bg-brand-50'
                  }`}
                >
                  {servicio.name}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted">
              Un mismo consentimiento puede cubrir varios: el de trasplante vale para barba, cejas y
              cuero cabelludo.
            </p>
          </div>
        </div>

        {error && (
          <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
        )}

        <div className="mt-8 flex flex-wrap gap-3">
          <button type="submit" disabled={guardando} className="btn-primary flex-1">
            {guardando ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                Guardando…
              </>
            ) : plantilla ? (
              'Guardar cambios'
            ) : (
              'Nueva plantilla'
            )}
          </button>
          <button type="button" onClick={onCerrar} className="btn-outline px-6">
            Cancelar
          </button>
        </div>
      </form>
    </div>
  );
}
