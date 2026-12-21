'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Save, X } from 'lucide-react';
import { FichaHoja } from './FichaHoja';
import { FirmaPad } from './FirmaPad';
import { api, ApiError } from '@/lib/apiClient';
import { hoyEnClinica, claveFecha, telefonoLocal } from '@/lib/facturacion';
import {
  edadCumplida,
  etiquetaControl,
  etiquetaZona,
  type AvisoAgenda,
  type DatosHoja,
  type Ficha,
  type LineaControl,
  type TipoAtencion,
} from '@/lib/controlEvolutivo';
import type { Service } from '@/lib/types';
import { signosDe, tieneSignos, type SignosVitales } from '@/lib/signosVitales';
import { confirmar } from '@/components/admin/Dialogo';
import { cierreAlTocarElFondo } from '@/lib/cierreAlTocarElFondo';

/**
 * Fila nueva, con lo que el sistema ya sabe.
 *
 * `numero` es la posición que va a ocupar: de ahí sale la etiqueta de control.
 * `zonas` son las que estén marcadas en los diagramas, que es la mejor
 * suposición de qué se trató. Ambos quedan editables.
 */
function lineaVacia(numero: number, zonas: string[] = [], firma: string | null = null): LineaControl {
  return {
    sessionDate: hoyEnClinica(),
    controlLabel: etiquetaControl(numero),
    alopeciaType: null,
    treatment: null,
    treatedZone: zonas.length > 0 ? zonas.map(etiquetaZona).join(' · ') : null,
    oralMedication: null,
    topicalMedication: null,
    shampoo: null,
    findings: null,
    nextControl: null,
    nextControlTime: null,
    nextControlServiceId: null,
    // La del profesional viene de su firma guardada; la del PACIENTE no se
    // precarga nunca: es su consentimiento de ese día y la dibuja él.
    professionalSignature: firma,
    patientSignature: null,
  };
}

/**
 * La sesión siguiente, copiando el tratamiento de la anterior.
 *
 * Entre una sesión y la siguiente casi nada cambia: el mismo diagnóstico, el
 * mismo tratamiento, la misma zona, la misma medicación. Volver a escribirlo
 * todo cada mes es lo que hace lenta la ficha.
 *
 * Lo que SÍ se copia es el plan: qué se le está haciendo al paciente.
 *
 * Lo que NO se copia, y es lo importante: los HALLAZGOS y el PRÓXIMO CONTROL.
 * Un hallazgo es lo que se vio ese día concreto; arrastrarlo dejaría escrito en
 * la historia clínica que se observó una foliculitis en una fecha en la que
 * nadie la miró. Eso no es ahorrar tiempo, es inventar un dato médico. La firma
 * del paciente tampoco viaja: es su consentimiento de ese día y la dibuja él.
 */
function lineaRepetida(
  anterior: LineaControl,
  numero: number,
  firma: string | null,
): LineaControl {
  return {
    ...lineaVacia(numero, [], firma),
    alopeciaType: anterior.alopeciaType,
    treatment: anterior.treatment,
    treatedZone: anterior.treatedZone,
    oralMedication: anterior.oralMedication,
    topicalMedication: anterior.topicalMedication,
    shampoo: anterior.shampoo,
  };
}


/** Los últimos signos vitales del paciente, como los devuelve el servidor. */
type UltimosSignos = (SignosVitales & { fecha: string | null }) | null;

/**
 * LA SESIÓN NUEVA TRAE LOS SIGNOS VITALES DE LA ÚLTIMA VEZ (5/11): de la última
 * sesión de esta ficha que los tenga y, si ninguna, de la última de cualquier
 * ficha del paciente. Quien atiende solo corrige lo que cambió. Una fila que ya
 * trae los suyos no se toca.
 */
function conSignosDeAntes(linea: LineaControl, previas: LineaControl[], ultimos: UltimosSignos): LineaControl {
  if (tieneSignos(linea)) return linea;
  const deEstaFicha = [...previas].reverse().find((l) => tieneSignos(l));
  const origen = deEstaFicha
    ? { signos: signosDe(deEstaFicha), fecha: deEstaFicha.sessionDate }
    : ultimos && tieneSignos(ultimos)
      ? { signos: signosDe(ultimos), fecha: ultimos.fecha }
      : null;
  if (!origen) return linea;
  return { ...linea, ...origen.signos, vitalesDe: origen.fecha, vitalesAntes: origen.signos };
}

/**
 * `tipoInicial` viene del botón con el que se abrió la ficha.
 *
 * La hoja es la misma para los dos tipos; lo único que cambia es con cuál
 * empieza marcada. Se sigue pudiendo cambiar dentro del formulario: esto ahorra
 * el paso, no lo bloquea.
 */
function fichaVacia(tipoInicial: TipoAtencion = 'TERAPIAS_CAPILARES'): DatosHoja {
  return {
    procedureDate: hoyEnClinica(),
    patientName: '',
    patientDocument: null,
    patientAge: null,
    patientPhone: null,
    careType: tipoInicial,
    totalSessions: null,
    transplantBeard: false,
    transplantEyebrows: false,
    transplantScalp: false,
    transplantZones: [],
    follicles: null,
    folliclesLost: null,
    warranty: null,
    markedZones: [],
    notes: null,
    entries: [lineaVacia(1)],
  };
}

/** La ficha guardada, como la pinta la hoja. */
function desdeFicha(ficha: Ficha): DatosHoja {
  return {
    ...ficha,
    procedureDate: claveFecha(ficha.procedureDate),
    patientPhone: telefonoLocal(ficha.patientPhone) || null,
    entries:
      ficha.entries.length > 0
        ? ficha.entries.map((entrada) => ({
            ...entrada,
            sessionDate: claveFecha(entrada.sessionDate),
            nextControl: entrada.nextControl ? claveFecha(entrada.nextControl) : null,
          }))
        : [lineaVacia(1)],
  };
}

/** Las firmas tal como están en la base, por fila: para no reenviarlas si no cambiaron. */
function firmasDe(ficha: Ficha | undefined): Map<string, { profesional: string | null; paciente: string | null }> {
  return new Map(
    (ficha?.entries ?? []).map((e) => [
      e.id,
      { profesional: e.professionalSignature ?? null, paciente: e.patientSignature ?? null },
    ]),
  );
}

/** Una clave por intento de crear; con ella el servidor no crea la misma ficha dos veces. */
function claveNueva(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

/** Nombres comparables: sin tildes, mayúsculas ni espacios de más. */
function nombreComparable(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * ¿La fila tiene algo de esa sesión? La etiqueta («Control 2») y la firma del
 * profesional las pone el sistema solas, así que no cuentan; el próximo
 * control y la firma del paciente sí, aunque sea lo único escrito.
 */
function tieneContenido(linea: LineaControl): boolean {
  return (
    [
      linea.alopeciaType,
      linea.treatment,
      linea.treatedZone,
      linea.oralMedication,
      linea.topicalMedication,
      linea.shampoo,
      linea.findings,
      linea.nextControl,
    ].some((campo) => campo && campo.trim().length > 0) || Boolean(linea.patientSignature)
  );
}

/** Qué firma se está capturando en el panel emergente. */
type FirmaAbierta = { fila: number; quien: 'professional' | 'patient' } | null;

/**
 * Llenar la ficha ES la hoja.
 *
 * Este componente no dibuja nada del documento: solo guarda el estado, pone
 * arriba el buscador de paciente y abajo el botón de guardar. Todo lo visual
 * lo pinta `FichaHoja`, la misma que se imprime.
 */
export function FichaForm({
  ficha,
  tipoInicial = 'TERAPIAS_CAPILARES',
}: {
  ficha?: Ficha;
  tipoInicial?: TipoAtencion;
}) {
  const router = useRouter();

  /*
   * El id y la versión viven en el estado, no en la prop: una ficha NUEVA que
   * se guarda con avisos de agenda se queda en pantalla, y el siguiente
   * guardado tiene que ser una edición de ESA ficha. Antes volvía a crear otra.
   */
  const [idFicha, setIdFicha] = useState<string | null>(ficha?.id ?? null);
  const [version, setVersion] = useState<string | null>(ficha?.updatedAt ?? null);
  const editando = Boolean(idFicha);
  const claveDeEnvio = useRef<string>(claveNueva());
  const firmasGuardadas = useRef(firmasDe(ficha));

  const [paciente, setPaciente] = useState<{ id: string; fullName: string } | null>(
    ficha?.patient ?? null,
  );

  const [datos, setDatos] = useState<DatosHoja>(() => (ficha ? desdeFicha(ficha) : fichaVacia(tipoInicial)));
  /** Hay cambios sin guardar: se avisa antes de cerrar la pestaña. */
  const [sucio, setSucio] = useState(false);

  const [servicios, setServicios] = useState<Service[]>([]);
  /** Nombres del inventario, para sugerir la medicación sin escribirla. */
  const [productos, setProductos] = useState<string[]>([]);
  const [firmaProfesional, setFirmaProfesional] = useState<string | null>(null);
  const [avisos, setAvisos] = useState<AvisoAgenda[]>([]);
  const [firmaAbierta, setFirmaAbierta] = useState<FirmaAbierta>(null);
  /** Los últimos signos vitales del paciente (ver `conSignosDeAntes`). */
  const [ultimosSignos, setUltimosSignos] = useState<UltimosSignos>(null);

  useEffect(() => {
    const id = paciente?.id;
    if (!id) {
      setUltimosSignos(null);
      return;
    }
    let vigente = true;
    api
      .get<{ signos: UltimosSignos }>(`/api/patients/${id}/signos-vitales`)
      .then(({ signos }) => {
        if (!vigente) return;
        setUltimosSignos(signos);
        if (!signos) return;
        /*
         * En las filas NUEVAS que todavía no tienen signos (la primera de una
         * ficha recién abierta), se ponen los de la última vez. Las guardadas
         * conservan los suyos.
         */
        setDatos((actual) => ({
          ...actual,
          entries: actual.entries.map((linea, i) =>
            linea.id ? linea : conSignosDeAntes(linea, actual.entries.slice(0, i), signos),
          ),
        }));
      })
      .catch(() => {
        // Sin los de antes, los signos se escriben a mano: no se rompe nada.
      });
    return () => {
      vigente = false;
    };
  }, [paciente?.id]);

  /**
   * Firma guardada del profesional.
   *
   * Al llegar, se pone en las filas que aún no tienen firma, y solo en fichas
   * NUEVAS: en una ya guardada, cada sesión conserva la firma con la que se
   * cerró.
   */
  useEffect(() => {
    api
      .get<{ user: { signature: string | null } }>('/api/auth/me')
      .then((datos) => {
        const guardada = datos.user.signature;
        if (!guardada) return;
        setFirmaProfesional(guardada);
        if (editando) return;

        setDatos((actual) => ({
          ...actual,
          entries: actual.entries.map((linea) =>
            linea.professionalSignature ? linea : { ...linea, professionalSignature: guardada },
          ),
        }));
      })
      .catch(() => {
        // Sin firma guardada se dibuja a mano en cada sesión.
      });
  }, [editando]);

  // El catálogo se necesita para elegir el tratamiento del próximo control.
  useEffect(() => {
    api
      .get<{ items: Service[] }>('/api/treatments')
      .then((datos) => setServicios(datos.items.filter((s) => s.active)))
      .catch(() => {
        // Sin catálogo el resto de la ficha se llena igual; solo no se puede
        // agendar desde aquí.
      });
  }, []);

  /**
   * Lo que hay en inventario, para sugerirlo en medicación y shampoo.
   *
   * Son sugerencias, no una lista cerrada: el médico sigue pudiendo escribir
   * algo que el centro no vende. Que falle esta llamada no rompe nada.
   */
  useEffect(() => {
    api
      .get<{ items: Array<{ name: string }> }>('/api/inventario')
      .then((datos) => setProductos(datos.items.map((item) => item.name)))
      .catch(() => {});
  }, []);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * El paciente vinculado no tiene fecha de nacimiento guardada.
   *
   * La edad se calcula desde ella, así que sin fecha el campo se queda vacío.
   * Antes eso no se distinguía de un fallo: se elegía el paciente, la edad no
   * aparecía, y no había forma de saber si era que el dato faltaba o que algo
   * se había roto. Ahora se dice, y se dice dónde arreglarlo.
   */
  const [sinNacimiento, setSinNacimiento] = useState(false);

  useEffect(() => {
    if (!sucio) return;
    const avisar = (evento: BeforeUnloadEvent) => {
      evento.preventDefault();
      evento.returnValue = '';
    };
    window.addEventListener('beforeunload', avisar);
    return () => window.removeEventListener('beforeunload', avisar);
  }, [sucio]);

  const cambiarDatos = (cambio: (actual: DatosHoja) => DatosHoja) => {
    setSucio(true);
    setDatos(cambio);
  };

  const parchear = (parche: Partial<DatosHoja>) => {
    /*
     * En una ficha nueva, si el nombre escrito ya no es el del paciente
     * elegido, se suelta el vínculo: antes se podía elegir a uno, cambiar el
     * nombre por el de otro, y la ficha quedaba en la historia del primero.
     */
    if (
      !editando &&
      paciente &&
      parche.patientName !== undefined &&
      nombreComparable(parche.patientName) !== nombreComparable(paciente.fullName)
    ) {
      setPaciente(null);
    }
    cambiarDatos((actual) => ({ ...actual, ...parche }));
  };

  const parchearLinea = (indice: number, parche: Partial<LineaControl>) =>
    cambiarDatos((actual) => ({
      ...actual,
      entries: actual.entries.map((linea, i) => (i === indice ? { ...linea, ...parche } : linea)),
    }));

  /** Lo que devolvió el servidor pasa a ser lo que está en pantalla. */
  function adoptar(guardada: Ficha) {
    setIdFicha(guardada.id);
    setVersion(guardada.updatedAt ?? null);
    firmasGuardadas.current = firmasDe(guardada);
    setDatos(desdeFicha(guardada));
    if (guardada.patient) setPaciente(guardada.patient);
    setSucio(false);
  }

  /**
   * Las firmas que no cambiaron no se reenvían: cada una pesa decenas de KB y
   * mandarlas todas en cada guardado era lo que hacía lenta y frágil una
   * ficha larga. Sin el campo, el servidor deja la que había.
   */
  function sinFirmasRepetidas(linea: LineaControl): LineaControl {
    const antes = linea.id ? firmasGuardadas.current.get(linea.id) : undefined;
    if (!antes) return linea;
    const copia: LineaControl = { ...linea };
    if ((linea.professionalSignature ?? null) === antes.profesional) delete copia.professionalSignature;
    if ((linea.patientSignature ?? null) === antes.paciente) delete copia.patientSignature;
    return copia;
  }

  /**
   * La conexión se cortó: no se sabe si el servidor alcanzó a guardar. En una
   * edición se mira la ficha; si su versión cambió, lo nuestro entró.
   */
  async function comprobarTrasCorte(): Promise<string> {
    if (!idFicha) {
      return (
        'Se perdió la conexión mientras se creaba la ficha, y puede que sí haya quedado creada. ' +
        'Vuelve a darle a «Crear ficha»: si ya existe, se abre esa y no se crea otra.'
      );
    }
    try {
      const actual = await api.get<Ficha>(`/api/clinical-records/${idFicha}`);
      if (actual.updatedAt && actual.updatedAt !== version) {
        adoptar(actual);
        return (
          'La conexión se cortó, pero los cambios SÍ quedaron guardados. Revisa la ficha: ' +
          'es lo que quedó en el sistema.'
        );
      }
      return 'Se perdió la conexión y los cambios no alcanzaron a guardarse. Vuelve a darle a guardar.';
    } catch {
      return (
        'Se perdió la conexión mientras se guardaba; puede que sí se haya guardado. ' +
        'Recarga la página para ver cómo quedó antes de volver a guardar.'
      );
    }
  }

  async function guardar() {
    setError(null);
    setAvisos([]);

    if (!paciente) {
      setError('Selecciona el paciente al que pertenece la ficha.');
      return;
    }
    if (datos.patientName.trim().length < 2) {
      setError('Falta el nombre del paciente.');
      return;
    }

    if (!datos.procedureDate) {
      setError('Falta la fecha de la ficha.');
      return;
    }

    // Una fila NUEVA sin nada escrito es una fila que quedó abierta sin llenar:
    // se descarta en vez de rechazar el guardado entero. Las que ya estaban
    // guardadas se mandan siempre: no mandarlas sería borrarlas.
    const utiles = datos.entries.filter((linea) => linea.id || tieneContenido(linea));
    const sinFecha = utiles.findIndex((linea) => !linea.sessionDate);
    if (sinFecha !== -1) {
      setError(`A la sesión ${sinFecha + 1} le falta la fecha.`);
      return;
    }

    const cuerpo = {
      ...datos,
      patientId: paciente.id,
      patientName: datos.patientName.trim(),
      entries: utiles.map(sinFirmasRepetidas),
      version,
      claveDeEnvio: claveDeEnvio.current,
    };

    setGuardando(true);
    try {
      const guardada = idFicha
        ? await api.put<Ficha>(`/api/clinical-records/${idFicha}`, cuerpo)
        : await api.post<Ficha>('/api/clinical-records', cuerpo);

      // Si la agenda se quejó, la ficha SÍ quedó guardada: se muestra el aviso
      // aquí en vez de navegar, para que puedan corregir la hora al momento.
      // Desde aquí la pantalla es la de ESA ficha: lo siguiente es editarla.
      if (guardada.avisos && guardada.avisos.length > 0) {
        adoptar(guardada);
        setAvisos(guardada.avisos);
        setGuardando(false);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      setSucio(false);
      router.push(`/admin/control-pacientes/${guardada.id}`);
      router.refresh();
    } catch (caught) {
      if (caught instanceof ApiError) {
        setError(caught.message);
      } else if (caught instanceof DOMException && caught.name === 'AbortError') {
        setError('El guardado se interrumpió. Vuelve a intentarlo.');
      } else {
        setError(await comprobarTrasCorte());
      }
      setGuardando(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  return (
    <div>
      {error && (
        <p className="mb-5 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
      )}

      {/*
        Solo se avisa; no se manda a ningún lado.
        La edad se escribe aquí, en su casilla, que es donde está la mano. El
        aviso existe únicamente para que un campo vacío no se confunda con algo
        roto: sin fecha de nacimiento guardada no hay nada que calcular.
      */}
      {sinNacimiento && (
        <p className="mb-5 rounded-2xl bg-brand-50 px-5 py-4 text-sm leading-relaxed text-brand-900">
          Ese paciente no tiene fecha de nacimiento guardada, así que la edad no se calcula sola:
          escríbela en su casilla.
        </p>
      )}

      {avisos.length > 0 && (
        <div className="mb-5 rounded-2xl bg-accent-100/70 px-5 py-4 text-sm text-accent-700">
          <p className="font-semibold">La ficha quedó guardada, pero la agenda no:</p>
          <ul className="mt-2 space-y-1">
            {avisos.map((aviso) => (
              <li key={`${aviso.sesion}-${aviso.mensaje}`}>
                {aviso.etiqueta && aviso.etiqueta !== `fila ${aviso.sesion}`
                  ? `Sesión ${aviso.sesion} (${aviso.etiqueta})`
                  : `Sesión ${aviso.sesion}`}
                : {aviso.mensaje}
              </li>
            ))}
          </ul>
          <p className="mt-2">
            Corrige la hora del próximo control y vuelve a guardar; no se duplica nada.
          </p>
        </div>
      )}

      {/* La hoja, escribible. */}
      <div className="overflow-x-auto rounded-2xl border border-line bg-white p-2 shadow-soft">
        <FichaHoja
          datos={datos}
          servicios={servicios}
          productos={productos}
          pacienteVinculado={Boolean(paciente)}
          /* Al editar, el paciente no se cambia: la ficha ya está en su historia. */
          onElegirPaciente={editando ? undefined : (encontrado) => {
            setPaciente({ id: encontrado.id, fullName: encontrado.fullName });
            const calculada = edadCumplida(encontrado.birthDate);
            setSinNacimiento(calculada === null);
            cambiarDatos((actual) => ({
              ...actual,
              patientName: encontrado.fullName,
              patientDocument: encontrado.documentId ?? null,
              patientPhone: telefonoLocal(encontrado.phone) || null,
              ...(calculada !== null ? { patientAge: calculada } : {}),
            }));
          }}
          onNuevoTratamiento={(servicio) => setServicios((actual) => [...actual, servicio])}
          editable
          onCambio={parchear}
          onCambioLinea={parchearLinea}
          onAgregarLinea={() =>
            cambiarDatos((actual) => ({
              ...actual,
              entries: [
                ...actual.entries,
                conSignosDeAntes(
                  lineaVacia(actual.entries.length + 1, actual.markedZones, firmaProfesional),
                  actual.entries,
                  ultimosSignos,
                ),
              ],
            }))
          }
          onRepetirLinea={() =>
            cambiarDatos((actual) => {
              const anterior = actual.entries[actual.entries.length - 1];
              if (!anterior) return actual;
              return {
                ...actual,
                entries: [
                  ...actual.entries,
                  conSignosDeAntes(
                    lineaRepetida(anterior, actual.entries.length + 1, firmaProfesional),
                    actual.entries,
                    ultimosSignos,
                  ),
                ],
              };
            })
          }
          onQuitarLinea={(indice) =>
            cambiarDatos((actual) => ({
              ...actual,
              entries: actual.entries.filter((_, i) => i !== indice),
            }))
          }
          onFirmar={(fila, quien) => setFirmaAbierta({ fila, quien })}
        />
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
        <button
          type="button"
          onClick={async () => {
            if (
              sucio &&
              !(await confirmar({
                titulo: 'Salir sin guardar',
                mensaje: 'Hay cambios en la ficha que todavía no se han guardado. Si sales ahora, se pierden.',
                aceptar: 'Salir sin guardar',
                cancelar: 'Seguir editando',
                peligro: true,
              }))
            )
              return;
            router.back();
          }}
          disabled={guardando}
          className="rounded-xl border border-line px-5 py-2.5 text-sm font-medium transition-colors hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={guardar}
          disabled={guardando}
          className="btn-primary disabled:pointer-events-none disabled:opacity-60"
        >
          {guardando ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <Save className="h-4 w-4" strokeWidth={2} aria-hidden />
          )}
          {editando ? 'Guardar cambios' : 'Crear ficha'}
        </button>
      </div>

      {/* ---- Panel de firma ---------------------------------------------- */}
      {firmaAbierta && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Capturar firma"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4"
          // Solo cierra si el clic empieza y termina en el fondo (no al soltar una selección o un trazo fuera).
          {...cierreAlTocarElFondo(() => setFirmaAbierta(null))}
        >
          <div className="w-full max-w-lg rounded-2xl bg-surface p-6 shadow-lift">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-display text-lg">
                {firmaAbierta.quien === 'professional'
                  ? 'Firma del profesional'
                  : 'Firma del paciente'}
                <span className="ml-2 text-sm font-normal text-muted">
                  · Sesión {firmaAbierta.fila + 1}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setFirmaAbierta(null)}
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-cream"
                aria-label="Cerrar"
              >
                <X className="h-4 w-4" strokeWidth={2} aria-hidden />
              </button>
            </div>

            <FirmaPad
              valor={
                firmaAbierta.quien === 'professional'
                  ? (datos.entries[firmaAbierta.fila].professionalSignature ?? null)
                  : (datos.entries[firmaAbierta.fila].patientSignature ?? null)
              }
              onCambio={(firma) =>
                parchearLinea(firmaAbierta.fila, {
                  [firmaAbierta.quien === 'professional'
                    ? 'professionalSignature'
                    : 'patientSignature']: firma,
                } as Partial<LineaControl>)
              }
            />

            <button
              type="button"
              onClick={() => setFirmaAbierta(null)}
              className="btn-primary mt-5 w-full justify-center"
            >
              Listo
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
