'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2, Pencil, X } from 'lucide-react';
import { ApiError, api } from '@/lib/apiClient';
import { hoyEnClinica } from '@/lib/format';
import { festivoDe } from '@/lib/festivos';
import { SelectorTratamiento } from '@/components/admin/SelectorTratamiento';
import { SelectorHueco } from '@/components/admin/SelectorHueco';
import { BuscadorPaciente } from '@/components/admin/BuscadorPaciente';
import { PacienteDialog } from '@/components/admin/PacienteDialog';
import type { Service } from '@/lib/types';

interface PacienteVinculado {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
  email?: string | null;
}

/**
 * Alta de cita desde el panel.
 *
 * Existe para no tener que salir al formulario público —y hacerse pasar por
 * paciente— cada vez que alguien agenda por teléfono o en el mostrador.
 *
 * La hora sale de la agenda, no de un reloj en blanco. Antes se escribía libre
 * y el choque con otra cita solo aparecía al guardar, ya con el paciente al
 * teléfono. Ahora se elige de la grilla —la misma de reagendar y la de la
 * web—, los ocupados se ven tachados y el horario de atención se respeta
 * igual que en la reserva pública.
 *
 * Lo que el panel sí se salta son los márgenes pensados para desconocidos: se
 * puede agendar para dentro de un rato y para dentro de medio año, cosas
 * normales en el mostrador y que por internet no tendrían sentido.
 *
 * La fecha se manda partida (`fecha` + `hora`) y no como instante: convertirla
 * aquí usaría la zona del navegador, y basta un portátil con la zona mal
 * puesta para agendar a una hora distinta de la que se escribió.
 */

/**
 * Lo que ya se sabe de la cita antes de abrir el formulario.
 *
 * Lo llena el asistente: «agéndame a pedro mañana a las 3» no es una cita
 * guardada —el tratamiento, el teléfono y el hueco libre los pone quien
 * atiende—, pero sí es casi todo lo que hay que teclear. Abierto desde el botón
 * de siempre no llega nada y el formulario sale en blanco, igual que antes.
 */
export interface DatosCitaNueva {
  /** Nombre tal como se va a ver en el campo de contacto. */
  paciente?: string;
  /**
   * La ficha, cuando el asistente la resolvió.
   *
   * Si quien pidió la cita eligió a un paciente concreto en el chat, la cita
   * queda ENLAZADA a su ficha, no suelta con un nombre escrito. Es la
   * diferencia entre que el historial se le sume al paciente de siempre o que
   * aparezca un duplicado cada vez que alguien escribe el nombre distinto.
   */
  pacienteId?: string;
  /** Su teléfono, para no volver a preguntárselo a quien ya está en la base. */
  telefono?: string;
  /** Su cédula y su correo, para que el formulario quede como si lo hubiera
   * rellenado quien busca al paciente a mano: mismos campos, mismo chip. */
  cedula?: string;
  correo?: string;
  /** "2026-10-08". */
  fecha?: string;
  /** "15:00". */
  hora?: string;
  /**
   * Lo que dijeron del tratamiento («mesoterapia»). Solo se usa para ELEGIR
   * del catálogo cuando encaja con uno solo; nunca se escribe como texto.
   */
  tratamiento?: string;
}

/** Sin tildes y en minúsculas. */
function plano(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/**
 * El tratamiento del catálogo que corresponde a lo que se dijo, si es UNO.
 *
 * Se vio en producción: «agéndale una mesoterapia el martes a las 7:30» abría
 * el formulario con todo puesto menos el tratamiento, y sin tratamiento no
 * sale la grilla de horas, así que la hora pedida tampoco se veía. Con
 * «mesoterapia» y un solo «Mesoterapia capilar» en el catálogo no hay nada
 * que adivinar. Si encaja con dos o más («trasplante»), se deja sin elegir.
 */
function servicioQueDijeron(dicho: string | undefined, catalogo: Service[]): Service | null {
  const t = plano(dicho ?? '');
  if (t.length < 4) return null;
  const enteros = catalogo.filter((s) => {
    const n = plano(s.name);
    return n.includes(t) || t.includes(n);
  });
  if (enteros.length === 1) return enteros[0];
  if (enteros.length > 1) return null;
  /*
   * Y por palabra propia: «una mesoterapia el martes» no contiene el nombre
   * entero, pero «mesoterapia» solo sale en uno. Las palabras que comparten
   * medio catálogo («capilar», «facial», «limpieza») no cuentan.
   */
  const palabras = new Set(t.split(/[^a-z0-9]+/));
  const porPalabra = catalogo.filter((s) =>
    plano(s.name)
      .split(/[^a-z0-9]+/)
      .some((p) => p.length >= 5 && !GENERICAS.has(p) && palabras.has(p)),
  );
  return porPalabra.length === 1 ? porPalabra[0] : null;
}

const GENERICAS = new Set(['capilar', 'facial', 'profunda', 'limpieza', 'cabelludo', 'control', 'terapia', 'total']);

interface Props {
  onCerrar: () => void;
  onCreada: () => void;
  inicial?: DatosCitaNueva;
}

/** Campos que se pueden marcar en rojo, en el orden en que se ven. */
const CAMPOS_EN_ORDEN = ['serviceId', 'contactName', 'contactPhone', 'contactEmail', 'fecha', 'hora'] as const;
type Campo = (typeof CAMPOS_EN_ORDEN)[number];

function validar(form: {
  serviceId: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  fecha: string;
  hora: string;
}): Partial<Record<Campo, string>> {
  const errores: Partial<Record<Campo, string>> = {};

  if (!form.serviceId) errores.serviceId = 'Elige el tratamiento: de él sale la duración de la cita.';
  if (form.contactName.trim().length < 2) errores.contactName = 'Escribe el nombre del paciente.';

  // Se cuentan los dígitos, no los caracteres: «300 111 2233» está bien.
  const digitos = form.contactPhone.replace(/\D/g, '');
  if (digitos.length === 0) {
    errores.contactPhone = 'Necesitamos un número para confirmar la cita.';
  } else if (digitos.length < 7) {
    errores.contactPhone = 'Ese número está incompleto. Un celular en Colombia tiene 10 dígitos.';
  } else if (digitos.length > 15) {
    errores.contactPhone = 'Ese número tiene demasiados dígitos.';
  }

  const correo = form.contactEmail.trim();
  if (correo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) {
    errores.contactEmail = 'Ese correo no parece estar bien escrito.';
  }

  if (!form.fecha) errores.fecha = 'Elige la fecha.';
  if (!form.hora) errores.hora = 'Elige la hora.';

  return errores;
}

function enfocarPrimerError(errores: Partial<Record<Campo, string>>): void {
  const campo = CAMPOS_EN_ORDEN.find((nombre) => errores[nombre]);
  if (!campo) return;
  const elemento = document.getElementById(`cita-${campo}`);
  if (!elemento) return;
  elemento.scrollIntoView({ behavior: 'smooth', block: 'center' });
  elemento.focus({ preventScroll: true });
}

export function NuevaCitaDialog({ onCerrar, onCreada, inicial }: Props) {
  const [servicios, setServicios] = useState<Service[]>([]);
  const [cargando, setCargando] = useState(true);
  /** Lo que dijo el asistente del tratamiento, leído una vez al abrir. */
  const tratamientoInicial = useRef(inicial?.tratamiento);

  const [form, setForm] = useState({
    patientId: inicial?.pacienteId ?? '',
    serviceId: '',
    contactName: inicial?.paciente ?? '',
    contactPhone: inicial?.telefono ?? '',
    contactEmail: inicial?.correo ?? '',
    fecha: inicial?.fecha ?? hoyEnClinica(),
    hora: inicial?.hora ?? '',
    message: '',
  });

  const [errores, setErrores] = useState<Partial<Record<Campo, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [editandoPaciente, setEditandoPaciente] = useState(false);
  /** Ficha vinculada, si se eligió una. */
  /*
   * El paciente vinculado arranca puesto cuando viene del asistente.
   *
   * Sin esto, la cita llegaba con el `patientId` dentro pero el buscador se
   * veía VACÍO: quien abría el formulario creía que no estaba ligado a ninguna
   * ficha y lo buscaba otra vez a mano. Tiene que quedar igual que si lo
   * hubiera elegido una persona: con su chip, su cédula y su correo.
   */
  const [paciente, setPaciente] = useState<PacienteVinculado | null>(() =>
    inicial?.pacienteId
      ? {
          id: inicial.pacienteId,
          fullName: inicial.paciente ?? '',
          phone: inicial.telefono ?? '',
          documentId: inicial.cedula ?? null,
          email: inicial.correo ?? null,
        }
      : null,
  );

  useEffect(() => {
    void (async () => {
      try {
        // Los pacientes ya no se traen todos de golpe: el buscador consulta al
        // servidor según se escribe, así que la lista completa era peso muerto.
        const catalogo = await api.get<{ items: Service[] }>('/api/treatments');
        setServicios(catalogo.items);
        const elegido = servicioQueDijeron(tratamientoInicial.current, catalogo.items);
        if (elegido) setForm((antes) => (antes.serviceId ? antes : { ...antes, serviceId: elegido.id }));
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'No pudimos cargar los datos');
      } finally {
        setCargando(false);
      }
    })();
  }, []);

  /**
   * La hora se suelta al cambiar de día o de tratamiento.
   *
   * Los huecos se calculan con esos dos datos: la duración sale del
   * tratamiento y los cruces del día. Conservar la hora anterior dejaría
   * elegida una casilla que ya no está en la lista —o que ahora está ocupada—
   * sin que nadie lo vea, y la cita se guardaría con ella.
   */
  const combinacionAnterior = useRef({ fecha: form.fecha, serviceId: form.serviceId });
  useEffect(() => {
    const anterior = combinacionAnterior.current;
    combinacionAnterior.current = { fecha: form.fecha, serviceId: form.serviceId };

    // Primer render: lo que haya en `hora` es el valor inicial, no una casilla
    // que se eligió en una grilla que ya no corresponde.
    if (anterior.fecha === form.fecha && anterior.serviceId === form.serviceId) return;

    /*
     * Sin tratamiento no hay grilla —`SelectorHueco` pide elegirlo primero—, así
     * que una hora puesta ahí no salió de ninguna casilla: la trajo el asistente.
     * Se conserva hasta que la grilla aparezca y la juzgue: si ese horario está
     * libre queda elegido, y si no, la grilla misma la suelta y lo avisa. A
     * partir de ahí ya manda ella y cualquier cambio la suelta, como siempre.
     */
    if (!anterior.serviceId) return;

    setForm((actual) => (actual.hora ? { ...actual, hora: '' } : actual));
  }, [form.fecha, form.serviceId]);

  function cambiar<K extends keyof typeof form>(campo: K, valor: (typeof form)[K]) {
    setForm((actual) => ({ ...actual, [campo]: valor }));
    setErrores((actuales) => {
      if (!(campo in actuales)) return actuales;
      const resto = { ...actuales };
      delete resto[campo as Campo];
      return resto;
    });
  }

  /**
   * Al elegir un paciente ya registrado se copian sus datos de contacto.
   * Quedan editables: el teléfono de la ficha puede estar viejo y quien
   * atiende tiene al paciente delante para corregirlo.
   */
  function vincular(elegido: PacienteVinculado) {
    setPaciente(elegido);
    setForm((actual) => ({
      ...actual,
      patientId: elegido.id,
      contactName: elegido.fullName,
      contactPhone: elegido.phone,
      contactEmail: elegido.email ?? '',
    }));
    setErrores({});
  }

  /**
   * Se suelta la ficha pero se dejan los datos ya escritos: casi siempre se
   * desvincula para corregir un nombre, no para empezar de cero.
   */
  function desvincular() {
    setPaciente(null);
    setForm((actual) => ({ ...actual, patientId: '' }));
  }

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();

    const problemas = validar(form);
    if (Object.keys(problemas).length > 0) {
      setErrores(problemas);
      setError(null);
      enfocarPrimerError(problemas);
      return;
    }

    setGuardando(true);
    setError(null);
    setErrores({});

    try {
      await api.post('/api/appointments', {
        serviceId: form.serviceId,
        contactName: form.contactName,
        contactPhone: form.contactPhone,
        contactEmail: form.contactEmail || undefined,
        message: form.message || undefined,
        fecha: form.fecha,
        hora: form.hora,
        patientId: form.patientId || undefined,
      });
      onCreada();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos crear la cita');

      // El servidor dice qué campo falló; se marca igual que la validación
      // local, para que un rechazo suyo no se vea distinto.
      if (caught instanceof ApiError && caught.details) {
        const delServidor: Partial<Record<Campo, string>> = {};
        for (const detalle of caught.details) {
          if ((CAMPOS_EN_ORDEN as readonly string[]).includes(detalle.field)) {
            delServidor[detalle.field as Campo] = detalle.message;
          }
        }
        if (Object.keys(delServidor).length > 0) {
          setErrores(delServidor);
          enfocarPrimerError(delServidor);
        }
      }

      setGuardando(false);
    }
  }

  const servicio = servicios.find((item) => item.id === form.serviceId);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm">
      <form
        onSubmit={enviar}
        noValidate
        className="max-h-[90vh] w-full min-w-0 max-w-lg overflow-y-auto rounded-3xl bg-surface p-8"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl">Nueva cita</h2>
            <p className="mt-1 text-sm text-muted">
              Para agendar por teléfono o en el mostrador.
            </p>
          </div>
          <button
            type="button"
            onClick={onCerrar}
            aria-label="Cerrar"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-brand-50"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {cargando ? (
          <div className="flex items-center gap-3 py-16 text-muted">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Cargando tratamientos…
          </div>
        ) : (
          <>
            <div className="mt-7 space-y-5">
              <div>
                <span className="field-label">
                  Paciente registrado <span className="font-normal text-muted">(opcional)</span>
                </span>
                <BuscadorPaciente
                  seleccionado={paciente}
                  onSeleccionar={(encontrado) => vincular(encontrado)}
                  onQuitar={desvincular}
                />
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <p className="text-xs text-muted">
                    Búscalo por nombre, cédula o teléfono. Si lo eliges, la cita queda ligada a su
                    ficha y a su historial.
                  </p>
                  {form.patientId && (
                    <button
                      type="button"
                      onClick={() => setEditandoPaciente(true)}
                      className="inline-flex shrink-0 items-center gap-1.5 text-xs text-brand-700 underline underline-offset-2"
                    >
                      <Pencil className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                      Corregir sus datos
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="cita-serviceId" className="field-label">
                  Tratamiento *
                </label>
                <SelectorTratamiento
                  id="cita-serviceId"
                  value={form.serviceId}
                  onChange={(serviceId) => cambiar('serviceId', serviceId)}
                  servicios={servicios}
                  onCreado={(servicio) => {
                    setServicios((actual) => [...actual, servicio]);
                    cambiar('serviceId', servicio.id);
                  }}
                  placeholder="Elige el tratamiento"
                  className={`field flex-1 ${errores.serviceId ? 'field-invalid' : ''}`}
                />
                {errores.serviceId ? (
                  <p className="field-error">{errores.serviceId}</p>
                ) : (
                  servicio && (
                    <p className="mt-1.5 text-xs text-muted">
                      Dura {servicio.durationMin} minutos.
                    </p>
                  )
                )}
              </div>

              <div>
                <label htmlFor="cita-contactName" className="field-label">
                  Nombre *
                </label>
                <input
                  id="cita-contactName"
                  value={form.contactName}
                  onChange={(evento) => cambiar('contactName', evento.target.value)}
                  aria-invalid={Boolean(errores.contactName)}
                  className={`field ${errores.contactName ? 'field-invalid' : ''}`}
                  placeholder="Nombre y apellido"
                />
                {errores.contactName && <p className="field-error">{errores.contactName}</p>}
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                <div>
                  <label htmlFor="cita-contactPhone" className="field-label">
                    Celular / WhatsApp *
                  </label>
                  <input
                    id="cita-contactPhone"
                    inputMode="tel"
                    value={form.contactPhone}
                    onChange={(evento) => cambiar('contactPhone', evento.target.value)}
                    aria-invalid={Boolean(errores.contactPhone)}
                    className={`field ${errores.contactPhone ? 'field-invalid' : ''}`}
                    placeholder="300 111 2233"
                  />
                  {errores.contactPhone && <p className="field-error">{errores.contactPhone}</p>}
                </div>

                <div>
                  <label htmlFor="cita-contactEmail" className="field-label">
                    Correo <span className="font-normal text-muted">(opcional)</span>
                  </label>
                  <input
                    id="cita-contactEmail"
                    type="email"
                    value={form.contactEmail}
                    onChange={(evento) => cambiar('contactEmail', evento.target.value)}
                    aria-invalid={Boolean(errores.contactEmail)}
                    className={`field ${errores.contactEmail ? 'field-invalid' : ''}`}
                    placeholder="paciente@correo.com"
                  />
                  {errores.contactEmail && <p className="field-error">{errores.contactEmail}</p>}
                </div>
              </div>

              <div>
                <label htmlFor="cita-fecha" className="field-label">
                  Fecha *
                </label>
                <input
                  id="cita-fecha"
                  type="date"
                  value={form.fecha}
                  min={hoyEnClinica()}
                  onChange={(evento) => cambiar('fecha', evento.target.value)}
                  aria-invalid={Boolean(errores.fecha)}
                  className={`field sm:max-w-[16rem] ${errores.fecha ? 'field-invalid' : ''}`}
                />
                {errores.fecha && <p className="field-error">{errores.fecha}</p>}
                {/* Festivo (31/10): se avisa, no se impide. El bot y la web no agendan ese día. */}
                {festivoDe(form.fecha) && (
                  <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    Es festivo ({festivoDe(form.fecha)!.nombre}) y el centro no atiende. Agéndela solo si de
                    verdad se va a atender ese día.
                  </p>
                )}
              </div>

              <div>
                <span className="field-label">Hora *</span>
                {/*
                  Los huecos dependen de la fecha Y del tratamiento: al cambiar
                  cualquiera de los dos, la hora elegida puede haber dejado de
                  existir. Se suelta para que no se agende una hora que ya no
                  está en la lista y nadie lo note.
                */}
                <SelectorHueco
                  id="cita-hora"
                  fecha={form.fecha}
                  serviceId={form.serviceId}
                  valor={form.hora}
                  onElegir={(hora) => cambiar('hora', hora)}
                  invalido={Boolean(errores.hora)}
                />
                {errores.hora && <p className="field-error">{errores.hora}</p>}
              </div>

              <div>
                <label htmlFor="cita-message" className="field-label">
                  Nota <span className="font-normal text-muted">(opcional)</span>
                </label>
                <textarea
                  id="cita-message"
                  rows={2}
                  maxLength={1000}
                  value={form.message}
                  onChange={(evento) => cambiar('message', evento.target.value)}
                  className="field resize-none"
                  placeholder="Viene remitida, alergias, algo a tener en cuenta…"
                />
              </div>
            </div>

            {/* El aviso general se guarda para lo que no es de un campo:
                el cruce con otra cita, la red caída, un fallo del servidor. */}
            {error && Object.keys(errores).length === 0 && (
              <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
            )}

            <div className="mt-8 flex flex-wrap gap-3">
              <button type="submit" disabled={guardando} className="btn-primary flex-1">
                {guardando ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    Agendando…
                  </>
                ) : (
                  'Agendar cita'
                )}
              </button>
              <button type="button" onClick={onCerrar} className="btn-outline px-6">
                Cancelar
              </button>
            </div>

            {/*
              Decía que la confirmación «se envía», y no se envía sola: hace
              falta tocar el botón de WhatsApp en el listado. Quien agenda tiene
              que saberlo, porque es quien va a tener que mandarla.
            */}
            <p className="mt-4 text-xs leading-relaxed text-muted">
              La confirmación por WhatsApp se manda desde el listado de citas, con un toque en el
              icono de WhatsApp: el mensaje sale ya escrito. Si dejaste correo y el calendario está
              conectado, la invitación sí le llega sola.
            </p>
          </>
        )}
      </form>

      {/*
        Editar sin salir del alta: si al agendar por teléfono el paciente dicta
        un celular nuevo, corregirlo aquí evita tener que cerrar, ir a la ficha,
        volver y empezar la cita otra vez. Al guardar se refrescan la lista y
        los campos de contacto de esta cita.
      */}
      {editandoPaciente && form.patientId && (
        <PacienteDialog
          pacienteId={form.patientId}
          onCerrar={() => setEditandoPaciente(false)}
          onGuardado={(guardado) => {
            setEditandoPaciente(false);
            vincular(guardado);
          }}
        />
      )}
    </div>
  );
}
