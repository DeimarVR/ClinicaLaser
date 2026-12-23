'use client';

import { Fragment, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Check, FileSignature, Loader2, UserRound, X } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { BuscadorPaciente } from '@/components/admin/BuscadorPaciente';
import { FirmaPad } from '@/components/admin/FirmaPad';
import { TextoConsentimiento } from '@/components/admin/TextoConsentimiento';
import { autollenar, camposDe, firmantesDe, rellenar } from '@/lib/consentimientoCampos';
import type { MedicoDelPanel } from '@/lib/medicoElegido';

/**
 * Hacer firmar un consentimiento a un paciente.
 *
 * Esto vivía dentro de la pantalla de Consentimientos, pegado a la gestión de
 * las plantillas: para que alguien firmara había que entrar a la lista de
 * textos, encontrar el que aplicaba y pulsar «Firmar» en su tarjeta. Firmar es
 * trabajo del día —el paciente está delante, con la tablet en la mano— y
 * redactar plantillas es configuración que se toca tres veces al año. Tenerlo
 * junto obligaba a pasar por lo segundo para llegar a lo primero.
 *
 * Ahora el formulario es un componente suelto y se monta en los tres sitios
 * donde de verdad hace falta: la pantalla «Firmar consentimiento» de la barra,
 * la ficha del paciente y la fila de la cita. Está aquí fuera justamente para
 * que sea el MISMO formulario en los tres: si estuviera copiado, el día que
 * cambie el texto de la casilla de «leyó y pudo preguntar» cambiaría en uno y
 * en los otros dos no, y eso es un documento con valor legal.
 */

/** Lo mínimo del paciente para poder firmar y para que se vea a quién. */
export interface PacienteQueFirma {
  id: string;
  fullName: string;
  documentId?: string | null;
}

/**
 * Una plantilla activa, en lo que hace falta para firmarla.
 *
 * No se tipa lo que devuelve la API entero a propósito: aquí no se administran
 * plantillas —no hay versiones que subir ni firmas que contar—, y pedir esos
 * campos obligaría a mantenerlos sincronizados con la pantalla de configuración
 * sin que esta los use para nada.
 */
interface PlantillaFirmable {
  id: string;
  name: string;
  description: string | null;
  body: string;
  version: number;
  professionalId?: string | null;
}

/** Lo que firma cada uno de los demás (testigo, médico, auxiliar…). */
interface OtraFirma {
  nombre: string;
  documento: string;
  firma: string | null;
}

/**
 * El formulario de firma, sin ventana alrededor.
 *
 * `paciente` llega puesto cuando se abre desde la ficha o desde la cita: ahí ya
 * se sabe quién firma, y volver a buscarlo en un buscador sería pedir un dato
 * que la pantalla tiene delante —y abrir la puerta a elegir al paciente
 * equivocado en un documento que después no se puede corregir—. Sin `paciente`
 * sale el buscador, que es el caso de la pantalla de la barra: ahí se llega con
 * la tablet antes de saber a nombre de quién va.
 */
export function FirmarConsentimiento({
  paciente,
  onFirmado,
  onCancelar,
}: {
  paciente?: PacienteQueFirma | null;
  onFirmado: () => void;
  onCancelar?: () => void;
}) {
  const [plantillas, setPlantillas] = useState<PlantillaFirmable[]>([]);
  const [cargando, setCargando] = useState(true);
  const [elegida, setElegida] = useState<PlantillaFirmable | null>(null);

  /**
   * El paciente que se buscó aquí dentro. Solo se usa cuando no llegó por props.
   *
   * Son dos estados y no uno porque el de arriba manda: si la ficha dice que
   * firma Fulano, nada de lo que pase dentro de este formulario puede cambiarlo.
   */
  const [buscado, setBuscado] = useState<PacienteQueFirma | null>(null);
  const quienFirma = paciente ?? buscado;

  const [firma, setFirma] = useState<string | null>(null);
  const [notas, setNotas] = useState('');
  const [leido, setLeido] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);

  /*
   * EL DOCUMENTO TAL CUAL (23/12): sus espacios en blanco se llenan aquí antes
   * de firmar (lo que se pueda, solo) y firman todos los que el documento
   * nombra.
   */
  const campos = useMemo(() => (elegida ? camposDe(elegida.body) : []), [elegida]);
  const firmantes = useMemo(() => (elegida ? firmantesDe(elegida.body) : []), [elegida]);
  const otros = firmantes.filter((f) => !f.esPaciente);
  const [valores, setValores] = useState<string[]>([]);
  const [otrasFirmas, setOtrasFirmas] = useState<Record<string, OtraFirma>>({});
  const [medicos, setMedicos] = useState<MedicoDelPanel[]>([]);
  const [ficha, setFicha] = useState<{ phone?: string | null; birthDate?: string | null; city?: string | null } | null>(null);

  useEffect(() => {
    api
      .get<{ items: MedicoDelPanel[] }>('/api/medicos')
      .then((d) => setMedicos(d.items))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!quienFirma) return;
    api
      .get<{ phone?: string | null; birthDate?: string | null; city?: string | null }>(`/api/patients/${quienFirma.id}`)
      .then(setFicha)
      .catch(() => setFicha(null));
  }, [quienFirma]);

  /* Al cambiar de documento o de paciente, se vuelve a llenar lo que se pueda. */
  useEffect(() => {
    if (!elegida || !quienFirma) return;
    setValores(
      autollenar(campos, {
        nombre: quienFirma.fullName,
        documento: quienFirma.documentId,
        telefono: ficha?.phone ?? null,
        nacimiento: ficha?.birthDate ?? null,
        ciudad: ficha?.city ?? null,
        hoy: new Date(),
      }),
    );
    const delMedico = medicos.find((m) => m.id === elegida.professionalId);
    setOtrasFirmas(
      Object.fromEntries(
        firmantesDe(elegida.body)
          .filter((f) => !f.esPaciente)
          .map((f) => [
            f.rol,
            {
              nombre: /m[eé]dic|profesional/i.test(f.rol) && !/segundo/i.test(f.rol) && delMedico && delMedico.name !== delMedico.label ? delMedico.name : '',
              documento: '',
              firma: null,
            },
          ]),
      ),
    );
  }, [elegida, quienFirma, ficha, campos, medicos]);

  const textoLleno = elegida ? rellenar(elegida.body, valores) : '';
  const camposParaLlenar = campos.filter((c) => !c.deRevocacion);

  useEffect(() => {
    const control = new AbortController();

    void api
      .get<{ items: PlantillaFirmable[] }>('/api/consentimientos', { signal: control.signal })
      .then((datos) => {
        setPlantillas(datos.items);
        /*
         * Con una sola plantilla no se pregunta: se elige.
         *
         * El centro tiene hoy un puñado de consentimientos y lo más probable es
         * que para firmar haya uno solo. Enseñar un selector de un único
         * elemento es un clic que no decide nada, y en una tablet con el
         * paciente esperando ese clic se paga en segundos y en dudas.
         */
        if (datos.items.length === 1) setElegida(datos.items[0]);
      })
      .catch((caught) => {
        // Antes un fallo de red salía como «no hay ningún consentimiento
        // redactado», y mandaba a redactar uno que ya existía.
        if (control.signal.aborted) return;
        setErrorCarga(caught instanceof Error ? caught.message : 'error de conexión');
      })
      .finally(() => {
        if (!control.signal.aborted) setCargando(false);
      });

    return () => control.abort();
  }, []);

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();

    if (!elegida) {
      setError('Elige qué consentimiento se va a firmar.');
      return;
    }
    if (!quienFirma) {
      setError('Elige el paciente que va a firmar.');
      return;
    }
    if (!leido) {
      setError('Confirma que el paciente leyó el documento y pudo preguntar.');
      return;
    }
    if (!firma) {
      setError('Falta la firma del paciente.');
      return;
    }
    const firmasDeLosDemas = [];
    for (const f of otros) {
      const dato = otrasFirmas[f.rol];
      const algo = dato && (dato.firma || dato.nombre.trim());
      if (!algo) {
        if (f.opcional) continue;
        setError(`Falta la firma de: ${f.rol.toLowerCase()}.`);
        return;
      }
      if (!dato.firma || dato.nombre.trim().length < 2) {
        setError(`${f.rol}: falta ${dato.firma ? 'el nombre' : 'la firma'}.`);
        return;
      }
      firmasDeLosDemas.push({ rol: f.rol, nombre: dato.nombre.trim(), documento: dato.documento.trim() || null, signature: dato.firma });
    }

    setGuardando(true);
    setError(null);
    try {
      await api.post('/api/consentimientos/firmas', {
        templateId: elegida.id,
        templateVersion: elegida.version,
        patientId: quienFirma.id,
        signature: firma,
        notes: notas || null,
        campos: valores,
        otrasFirmas: firmasDeLosDemas,
      });
      onFirmado();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos guardar la firma');
      setGuardando(false);
    }
  }

  if (cargando) {
    return (
      <div className="flex items-center gap-3 py-16 text-muted">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        Cargando los consentimientos…
      </div>
    );
  }

  if (errorCarga) {
    return (
      <p className="rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">
        No pudimos cargar los consentimientos ({errorCarga}). Recarga la página para intentarlo de
        nuevo.
      </p>
    );
  }

  if (plantillas.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-line bg-surface px-6 py-14 text-center">
        <FileSignature className="mx-auto h-7 w-7 text-brand-300" strokeWidth={1.5} aria-hidden />
        <p className="mt-3 text-sm text-muted">
          Todavía no hay ningún consentimiento redactado, así que no hay nada que firmar.
        </p>
        {/*
          El enlace va a Configuración y no directo al editor: el texto de un
          consentimiento no se escribe con el paciente delante, y quien está
          firmando casi nunca es quien lo redacta.
        */}
        <Link href="/admin/configuracion/consentimientos" className="btn-outline mt-6 text-sm">
          Redactar el primero
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={enviar} noValidate>
      {/* ---- Quién firma --------------------------------------------- */}
      <div>
        <span className="field-label">Paciente *</span>
        {paciente ? (
          /*
            Venido de la ficha o de la cita: se enseña, no se elige. Con la
            cédula al lado cuando la hay, que es lo único que distingue a dos
            homónimos en un documento firmado.
          */
          <p className="flex items-center gap-2 rounded-xl border border-line bg-cream/50 px-4 py-3 text-sm">
            <UserRound className="h-4 w-4 shrink-0 text-brand-700" strokeWidth={1.8} aria-hidden />
            <span className="font-medium">{paciente.fullName}</span>
            {paciente.documentId && <span className="text-muted">· CC {paciente.documentId}</span>}
          </p>
        ) : (
          <BuscadorPaciente
            seleccionado={buscado}
            onSeleccionar={(encontrado) =>
              setBuscado({
                id: encontrado.id,
                fullName: encontrado.fullName,
                documentId: encontrado.documentId,
              })
            }
            onQuitar={() => setBuscado(null)}
          />
        )}
      </div>

      {/* ---- Qué se firma ------------------------------------------- */}
      {plantillas.length > 1 && (
        <div className="mt-5">
          <span className="field-label">Qué va a firmar *</span>
          <div className="space-y-2">
            {plantillas.map((plantilla) => (
              <button
                key={plantilla.id}
                type="button"
                onClick={() => setElegida(plantilla)}
                aria-pressed={elegida?.id === plantilla.id}
                className={`flex w-full items-start gap-3 rounded-xl border px-4 py-3 text-left transition-colors ${
                  elegida?.id === plantilla.id
                    ? 'border-brand-400 bg-brand-50'
                    : 'border-line hover:bg-cream/60'
                }`}
              >
                <FileSignature
                  className="mt-0.5 h-4 w-4 shrink-0 text-brand-700"
                  strokeWidth={1.8}
                  aria-hidden
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{plantilla.name}</span>
                  {plantilla.description && (
                    <span className="mt-0.5 block text-xs text-muted">{plantilla.description}</span>
                  )}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {elegida && (
        <>
          {plantillas.length === 1 && (
            <p className="mt-5 text-sm text-muted">
              {elegida.name} · versión {elegida.version}
            </p>
          )}

          {/*
            El documento se lee aquí mismo. Antes de que esto fuera una pantalla
            propia era un enlace que abría el PDF en otra pestaña, y en el
            momento de firmar eso dejaba al paciente mirando un visor de
            archivos mientras alguien buscaba la pestaña.
          */}
          <div className="mt-5 max-h-72 overflow-y-auto rounded-2xl border border-line bg-cream/40 p-6">
            <TextoConsentimiento texto={textoLleno} />
          </div>

          {/* ---- Los espacios en blanco del documento (23/12) ---------- */}
          {camposParaLlenar.length > 0 && (
            <div className="mt-5 rounded-2xl border border-line p-4">
              <p className="text-sm font-medium">Espacios para llenar</p>
              <p className="mt-0.5 text-xs text-muted">
                Los que se pudieron se llenaron solos. Lo que quede vacío sale en el PDF como raya, igual
                que en el papel.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {camposParaLlenar.map((c, n) => (
                  <Fragment key={c.indice}>
                  {/* Un apartado nuevo del documento (la lista de chequeo…): su título, a lo ancho. */}
                  {n > 0 && camposParaLlenar[n - 1].seccion !== c.seccion && c.seccion && (
                    <p className="pt-2 text-[0.7rem] font-semibold uppercase tracking-wide text-muted sm:col-span-2">
                      {c.seccion}
                    </p>
                  )}
                  <label className="block text-sm">
                    <span className="mb-1 block text-xs text-ink/80">{c.etiqueta}</span>
                    <input
                      value={valores[c.indice] ?? ''}
                      onChange={(e) =>
                        setValores((antes) => {
                          const nuevos = [...antes];
                          nuevos[c.indice] = e.target.value;
                          return nuevos;
                        })
                      }
                      className="field"
                    />
                  </label>
                  </Fragment>
                ))}
              </div>
            </div>
          )}

          <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-2xl bg-brand-50 p-4 text-sm leading-relaxed text-brand-900">
            <input
              type="checkbox"
              checked={leido}
              onChange={(evento) => setLeido(evento.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-brand-300 text-brand-700 focus:ring-brand-500"
            />
            <span>
              El paciente leyó el documento, se le explicó el procedimiento con sus riesgos y
              alternativas, y pudo preguntar lo que necesitaba.
            </span>
          </label>

          <div className="mt-5">
            <span className="field-label">Firma del paciente *</span>
            <FirmaPad valor={firma} onCambio={setFirma} ayuda="Firma con el dedo o con el lápiz. Sale en el PDF donde el documento dice que firma el paciente." />
          </div>

          {/* ---- Los demás que firman, como dice el documento (23/12) ---- */}
          {otros.map((f) => {
            const dato = otrasFirmas[f.rol] ?? { nombre: '', documento: '', firma: null };
            const cambiar = (parcial: Partial<OtraFirma>) =>
              setOtrasFirmas((antes) => ({ ...antes, [f.rol]: { ...dato, ...parcial } }));
            return (
              <div key={f.rol} className="mt-5 rounded-2xl border border-line p-4">
                <p className="text-sm font-medium">
                  {f.rol} {f.opcional ? <span className="font-normal text-muted">(opcional)</span> : '*'}
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <input
                    value={dato.nombre}
                    onChange={(e) => cambiar({ nombre: e.target.value })}
                    placeholder="Nombre completo"
                    className="field"
                    aria-label={`Nombre de ${f.rol.toLowerCase()}`}
                  />
                  <input
                    value={dato.documento}
                    onChange={(e) => cambiar({ documento: e.target.value })}
                    placeholder="Cédula (opcional)"
                    className="field"
                    aria-label={`Cédula de ${f.rol.toLowerCase()}`}
                  />
                </div>
                <div className="mt-3">
                  <FirmaPad valor={dato.firma} onCambio={(v) => cambiar({ firma: v })} ayuda={`Firma de ${f.rol.toLowerCase()}.`} />
                </div>
              </div>
            );
          })}

          <div className="mt-5">
            <label htmlFor="firma-notas" className="field-label">
              Observaciones <span className="font-normal text-muted">(opcional)</span>
            </label>
            <input
              id="firma-notas"
              value={notas}
              onChange={(evento) => setNotas(evento.target.value)}
              className="field"
              placeholder="Firmó acompañado de su madre…"
            />
          </div>
        </>
      )}

      {error && <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>}

      <div className="mt-7 flex flex-wrap gap-3">
        <button type="submit" disabled={guardando} className="btn-primary flex-1">
          {guardando ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Guardando…
            </>
          ) : (
            <>
              <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden />
              Guardar consentimiento firmado
            </>
          )}
        </button>
        {onCancelar && (
          <button type="button" onClick={onCancelar} className="btn-outline px-6">
            Cancelar
          </button>
        )}
      </div>

      <p className="mt-4 text-xs text-muted">
        La fecha y la hora las pone el servidor, no el equipo desde el que se firma.
      </p>
    </form>
  );
}

/**
 * El mismo formulario, en una ventana encima de lo que había.
 *
 * Lo usan la ficha del paciente y la fila de la cita: en los dos sitios firmar
 * es una interrupción de lo que se estaba haciendo, y al terminar hay que
 * quedarse donde se estaba. Llevar a otra pantalla obligaría a volver a buscar
 * al paciente o el día de la agenda que se tenía abierto.
 */
export function DialogoFirmarConsentimiento({
  paciente,
  onCerrar,
  onFirmado,
}: {
  paciente: PacienteQueFirma;
  onCerrar: () => void;
  onFirmado: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm">
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-surface p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl">Firmar consentimiento</h2>
            <p className="mt-1 text-sm text-muted">
              El paciente lee el documento y firma. Se guarda un PDF cerrado con su firma.
            </p>
          </div>
          <button
            type="button"
            onClick={onCerrar}
            aria-label="Cerrar"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-brand-50"
          >
            <X className="h-4 w-4" strokeWidth={1.8} aria-hidden />
          </button>
        </div>

        <div className="mt-6">
          <FirmarConsentimiento paciente={paciente} onFirmado={onFirmado} onCancelar={onCerrar} />
        </div>
      </div>
    </div>
  );
}
