'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Loader2,
  MessageCircle,
} from 'lucide-react';
import { api, ApiError } from '@/lib/apiClient';
import { formatCop, formatDateKey, formatDuration, formatDateLong } from '@/lib/format';
import { ServiceIcon } from '@/components/ui/ServiceIcon';
import type { AvailabilityResponse, BookingResponse, Service } from '@/lib/types';

interface BookingWizardProps {
  services: Service[];
  whatsappLink: string;
  /** Slug preseleccionado cuando se llega desde la ficha de un tratamiento. */
  initialServiceSlug?: string;
  /** Día (AAAA-MM-DD) y hora (`startsAt`) elegidos en la tarjeta del inicio. */
  initialDate?: string;
  initialSlot?: string;
}

type Step = 'servicio' | 'fecha' | 'datos' | 'listo';

const STEPS: Array<{ id: Step; label: string }> = [
  { id: 'servicio', label: 'Tratamiento' },
  { id: 'fecha', label: 'Fecha y hora' },
  { id: 'datos', label: 'Tus datos' },
];

/** Cuántos días se muestran a la vez en el selector. */
const DAYS_PER_PAGE = 7;
const DAYS_TO_FETCH = 28;

/**
 * Los campos que se pueden marcar en rojo, EN EL ORDEN en que aparecen en
 * pantalla. El orden importa: cuando hay varios errores se lleva el foco al
 * primero de la lista, que es el primero que la persona ve al mirar hacia
 * arriba. Saltar al último la obligaría a buscar los demás por su cuenta.
 */
const CAMPOS_EN_ORDEN = [
  'contactName',
  'contactPhone',
  'contactEmail',
  'acceptsPolicy',
] as const;

type CampoFormulario = (typeof CAMPOS_EN_ORDEN)[number];

/**
 * Valida lo mismo que valida el servidor, pero sin ir hasta él.
 *
 * No sustituye al servidor —quien quiera saltárselo puede—, sirve para que la
 * persona vea qué le falta al instante y señalado en el campo, en vez de
 * recibir «los datos enviados no son válidos» al pie del formulario sin saber
 * cuál dato es.
 */
function validarDatos(form: {
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  acceptsPolicy: boolean;
}): Partial<Record<CampoFormulario, string>> {
  const errores: Partial<Record<CampoFormulario, string>> = {};

  if (form.contactName.trim().length < 3) {
    errores.contactName = 'Escribe tu nombre completo.';
  }

  // Se cuentan los dígitos, no los caracteres: «300 111 2233» y
  // «+57 300 111 2233» son el mismo número bien escrito.
  const digitos = form.contactPhone.replace(/\D/g, '');
  if (digitos.length === 0) {
    errores.contactPhone = 'Necesitamos un número para confirmarte la cita.';
  } else if (digitos.length < 7) {
    errores.contactPhone = 'Ese número está incompleto. Un celular en Colombia tiene 10 dígitos.';
  } else if (digitos.length > 15) {
    errores.contactPhone = 'Ese número tiene demasiados dígitos. Revísalo, por favor.';
  }

  const correo = form.contactEmail.trim();
  if (correo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) {
    errores.contactEmail = 'Ese correo no parece estar bien escrito.';
  }

  if (!form.acceptsPolicy) {
    errores.acceptsPolicy = 'Necesitamos tu autorización para poder agendar la cita.';
  }

  return errores;
}

/** Lleva la vista y el foco al primer campo con problema. */
function enfocarPrimerError(errores: Partial<Record<CampoFormulario, string>>): void {
  const campo = CAMPOS_EN_ORDEN.find((nombre) => errores[nombre]);
  if (!campo) return;

  const elemento = document.getElementById(campo);
  if (!elemento) return;

  elemento.scrollIntoView({ behavior: 'smooth', block: 'center' });
  // El scroll suave y el foco pelean: `preventScroll` deja que gane el scroll.
  elemento.focus({ preventScroll: true });
}

export function BookingWizard({
  services,
  whatsappLink,
  initialServiceSlug,
  initialDate,
  initialSlot,
}: BookingWizardProps) {
  const [step, setStep] = useState<Step>('servicio');
  const [service, setService] = useState<Service | null>(
    services.find((item) => item.slug === initialServiceSlug) ?? null,
  );

  const [availability, setAvailability] = useState<AvailabilityResponse | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  /**
   * Motivo por el que se devolvió a la persona al calendario.
   *
   * Va aparte de `slotsError` porque `loadAvailability` lo primero que hace es
   * limpiar ese estado, y justo después de un choque de horarios se recarga la
   * agenda: el aviso se borraría en el mismo instante en que se pone.
   */
  const [avisoCalendario, setAvisoCalendario] = useState<string | null>(null);
  const [dayOffset, setDayOffset] = useState(0);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  /**
   * El día y la hora que vienen de la tarjeta del inicio se usan una sola vez,
   * en la primera carga de la agenda. Si ya no están libres, se ignoran y
   * queda el primer día con cupo, como siempre.
   */
  const preseleccion = useRef<{ fecha?: string; hora?: string } | null>(
    initialDate || initialSlot ? { fecha: initialDate, hora: initialSlot } : null,
  );

  const [form, setForm] = useState({
    contactName: '',
    contactPhone: '',
    contactEmail: '',
    message: '',
    acceptsPolicy: false,
    website: '', // trampa para bots
  });

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<ApiError | Error | null>(null);
  const [errores, setErrores] = useState<Partial<Record<CampoFormulario, string>>>({});
  const [result, setResult] = useState<BookingResponse | null>(null);

  /** Limpia el error de un campo en cuanto la persona lo corrige. */
  function cambiar<K extends keyof typeof form>(campo: K, valor: (typeof form)[K]) {
    setForm((actual) => ({ ...actual, [campo]: valor }));
    setErrores((actuales) => {
      if (!(campo in actuales)) return actuales;
      const resto = { ...actuales };
      delete resto[campo as CampoFormulario];
      return resto;
    });
  }

  // Si se llega con un tratamiento ya elegido, se salta el primer paso.
  useEffect(() => {
    if (initialServiceSlug && service && step === 'servicio') setStep('fecha');
    // Solo debe correr en el montaje inicial.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadAvailability = useCallback(async (serviceId: string) => {
    setLoadingSlots(true);
    setSlotsError(null);
    try {
      const data = await api.get<AvailabilityResponse>(
        `/api/public/availability?serviceId=${serviceId}&days=${DAYS_TO_FETCH}`,
        { auth: false },
      );
      setAvailability(data);

      // Preselecciona el día que se eligió en el inicio, si sigue con cupo; si
      // no, el primer día con cupo, para ahorrarle clics al paciente.
      const pedido = preseleccion.current;
      preseleccion.current = null;
      const diaPedido = pedido?.fecha
        ? data.days.find((day) => day.date === pedido.fecha && day.availableCount > 0)
        : undefined;
      const firstOpen = diaPedido ?? data.days.find((day) => day.availableCount > 0);
      if (firstOpen) {
        setSelectedDate(firstOpen.date);
        const index = data.days.findIndex((day) => day.date === firstOpen.date);
        setDayOffset(Math.floor(index / DAYS_PER_PAGE) * DAYS_PER_PAGE);
        if (diaPedido && pedido?.hora) {
          const libre = diaPedido.slots.find((slot) => slot.available && slot.startsAt === pedido.hora);
          if (libre) setSelectedSlot(libre.startsAt);
        }
      }
    } catch (error) {
      setSlotsError(
        error instanceof ApiError
          ? error.message
          : 'No pudimos consultar la agenda. Intenta de nuevo o escríbenos por WhatsApp.',
      );
    } finally {
      setLoadingSlots(false);
    }
  }, []);

  useEffect(() => {
    if (step === 'fecha' && service) void loadAvailability(service.id);
  }, [step, service, loadAvailability]);

  const visibleDays = useMemo(
    () => availability?.days.slice(dayOffset, dayOffset + DAYS_PER_PAGE) ?? [],
    [availability, dayOffset],
  );

  const daySlots = useMemo(
    () => availability?.days.find((day) => day.date === selectedDate)?.slots ?? [],
    [availability, selectedDate],
  );

  const availableSlots = daySlots.filter((slot) => slot.available);

  /**
   * Lo que se dibuja en la grilla: los libres y los que ya están tomados.
   *
   * Los tomados se muestran deshabilitados a propósito. Antes desaparecían, y
   * un hueco entre las 8:30 y las 10:30 no se lee como «ocupado» sino como que
   * el sitio se equivocó. Ver la hora tachada explica sola por qué no está.
   *
   * Los demás motivos —pausa del mediodía, margen de anticipación, tope de
   * días— siguen sin dibujarse: son horarios que nunca existieron para nadie.
   */
  const visibleSlots = daySlots.filter((slot) => slot.available || slot.motivo === 'ocupado');
  const hayOcupados = visibleSlots.some((slot) => !slot.available);

  function chooseService(next: Service) {
    setService(next);
    setSelectedSlot(null);
    setSelectedDate(null);
    setAvailability(null);
    setStep('fecha');
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!service || !selectedSlot) return;

    const problemas = validarDatos(form);
    if (Object.keys(problemas).length > 0) {
      setErrores(problemas);
      setFormError(null);
      enfocarPrimerError(problemas);
      return;
    }

    setSubmitting(true);
    setFormError(null);
    setErrores({});

    try {
      const response = await api.post<BookingResponse>(
        '/api/public/bookings',
        {
          serviceId: service.id,
          contactName: form.contactName,
          contactPhone: form.contactPhone,
          contactEmail: form.contactEmail || undefined,
          message: form.message || undefined,
          startsAt: selectedSlot,
          acceptsPolicy: form.acceptsPolicy,
          website: form.website,
        },
        { auth: false },
      );
      setResult(response);
      setStep('listo');
    } catch (error) {
      setFormError(error instanceof Error ? error : new Error('Error inesperado'));

      /**
       * El servidor manda `details` con el campo exacto que falló. Se traducen
       * a la misma marca en rojo que usa la validación del navegador, para que
       * un rechazo del servidor no se vea distinto de uno local.
       */
      if (error instanceof ApiError && error.details) {
        const delServidor: Partial<Record<CampoFormulario, string>> = {};
        for (const detalle of error.details) {
          if ((CAMPOS_EN_ORDEN as readonly string[]).includes(detalle.field)) {
            delServidor[detalle.field as CampoFormulario] = detalle.message;
          }
        }
        if (Object.keys(delServidor).length > 0) {
          setErrores(delServidor);
          enfocarPrimerError(delServidor);
        }
      }

      /**
       * Si el horario se ocupó mientras llenaba el formulario, se vuelve al
       * calendario con datos frescos en vez de dejarlo atascado. El motivo se
       * copia al aviso del calendario: el del formulario queda en una pantalla
       * que ya no se está viendo, así que sin esto la persona aterriza en la
       * grilla sin saber por qué la devolvieron.
       */
      if (error instanceof ApiError && error.status === 409) {
        setSelectedSlot(null);
        setAvisoCalendario(error.message);
        setStep('fecha');
        if (service) void loadAvailability(service.id);
      }
    } finally {
      setSubmitting(false);
    }
  }

  // --- Confirmación ---------------------------------------------------------

  if (step === 'listo' && result) {
    /**
     * El mismo WhatsApp del centro, pero con la confirmación ya redactada.
     *
     * El número sale del enlace que ya recibe la página, así que no hace falta
     * ninguna variable nueva ni que el navegador sepa nada del centro.
     */
    const numeroDelCentro = whatsappLink.replace(/^https?:\/\/wa\.me\//, '').split('?')[0];
    const mensaje = [
      `¡Hola! Soy ${form.contactName.trim()}.`,
      `Confirmo mi cita de ${service?.name ?? 'mi tratamiento'} para el ${formatDateLong(
        result.appointment.startsAt,
      )}.`,
    ].join(' ');
    const enlaceConfirmacion = `https://wa.me/${numeroDelCentro}?text=${encodeURIComponent(mensaje)}`;

    return (
      <div className="mx-auto max-w-2xl text-center">
        <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-brand-600 text-white">
          <Check className="h-8 w-8" strokeWidth={2.5} aria-hidden />
        </span>

        <h2 className="mt-8 text-3xl sm:text-4xl">¡Listo, {form.contactName.split(' ')[0]}!</h2>
        <p className="mt-4 text-lg leading-relaxed text-muted">
          Tu cita quedó registrada. Te esperamos el{' '}
          <strong className="font-medium text-ink">
            {formatDateLong(result.appointment.startsAt)}
          </strong>
          .
        </p>

        <dl className="mt-9 space-y-3 rounded-3xl border border-line bg-surface p-7 text-left text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Tratamiento</dt>
            <dd className="text-right font-medium">{service?.name}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Duración</dt>
            <dd className="text-right font-medium">
              {service ? formatDuration(service.durationMin) : '—'}
            </dd>
          </div>
          {/*
            Antes esto decía «La enviamos en breve» pasara lo que pasara. Si el
            envío automático no está activo, eso es prometerle al paciente un
            mensaje que no va a llegar nunca: se queda esperando y el día de la
            cita nadie le recordó nada. Ahora solo se afirma cuando de verdad
            salió; si no, se le ofrece escribir él, que además abre el chat con
            el centro.
          */}
          <div className="flex justify-between gap-4 border-t border-line pt-3">
            <dt className="text-muted">Confirmación por WhatsApp</dt>
            <dd className="text-right font-medium">
              {result.notifications.whatsappSent ? 'Enviada' : 'Confírmala tú abajo'}
            </dd>
          </div>
        </dl>

        <p className="mt-6 text-sm leading-relaxed text-muted">
          Guarda este enlace para confirmar, reprogramar o cancelar tu cita:
        </p>
        <Link
          href={`/cita/${result.manageToken}`}
          className="mt-2 inline-block break-all text-sm font-medium text-brand-700 underline underline-offset-4"
        >
          {result.manageUrl}
        </Link>

        <div className="mt-10 flex flex-col justify-center gap-3 sm:flex-row">
          <Link href="/" className="btn-outline">
            Volver al inicio
          </Link>
          {/*
            El mensaje va escrito de antemano y sale DEL PACIENTE hacia el
            centro. Así el centro recibe la cita en su WhatsApp de siempre, sin
            depender de ninguna integración, y queda un chat abierto por el que
            responder. Un botón que solo abría el chat en blanco no conseguía
            ninguna de las dos cosas: casi nadie escribe si tiene que redactar.
          */}
          <a
            href={enlaceConfirmacion}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-primary"
          >
            <MessageCircle className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            Confirmar por WhatsApp
          </a>
        </div>
      </div>
    );
  }

  const currentStepIndex = STEPS.findIndex((entry) => entry.id === step);

  return (
    <div className="mx-auto max-w-3xl">
      {/* Progreso */}
      <ol className="mb-12 flex items-center gap-2 sm:gap-4">
        {STEPS.map((entry, index) => {
          const done = index < currentStepIndex;
          const active = index === currentStepIndex;

          return (
            <li key={entry.id} className="flex flex-1 items-center gap-2 sm:gap-3">
              <span
                className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-semibold transition-colors ${
                  done
                    ? 'bg-brand-600 text-white'
                    : active
                      ? 'bg-brand-900 text-white'
                      : 'bg-brand-50 text-muted'
                }`}
                aria-current={active ? 'step' : undefined}
              >
                {done ? <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden /> : index + 1}
              </span>
              <span
                className={`hidden text-sm sm:block ${
                  active ? 'font-medium text-ink' : 'text-muted'
                }`}
              >
                {entry.label}
              </span>
              {index < STEPS.length - 1 && (
                <span className={`h-px flex-1 ${done ? 'bg-brand-400' : 'bg-line'}`} />
              )}
            </li>
          );
        })}
      </ol>

      {/* Paso 1: tratamiento */}
      {step === 'servicio' && (
        <div>
          <h2 className="text-2xl sm:text-3xl">¿Qué necesitas?</h2>
          <p className="mt-3 text-muted">
            Si no estás seguro, elige la valoración capilar: ahí definimos juntos el resto.
          </p>

          <div className="mt-8 grid gap-3">
            {services.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => chooseService(item)}
                className="group flex items-center gap-5 rounded-2xl border border-line bg-surface p-5 text-left transition-all hover:border-brand-400 hover:shadow-soft"
              >
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 transition-colors group-hover:bg-brand-600 group-hover:text-white">
                  <ServiceIcon name={item.icon} className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-ink">{item.name}</span>
                  <span className="mt-1 block text-sm leading-snug text-muted">
                    {item.shortDesc}
                  </span>
                </span>
                <span className="hidden shrink-0 text-right sm:block">
                  <span className="block text-sm font-medium text-brand-800">
                    {formatCop(item.priceCop)}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted">
                    {formatDuration(item.durationMin)}
                  </span>
                </span>
                <ArrowRight
                  className="h-5 w-5 shrink-0 text-brand-500 transition-transform group-hover:translate-x-1"
                  strokeWidth={1.8}
                  aria-hidden
                />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Paso 2: fecha y hora */}
      {step === 'fecha' && service && (
        <div>
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-2xl sm:text-3xl">Elige día y hora</h2>
              <p className="mt-3 text-muted">
                {service.name} · {formatDuration(service.durationMin)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStep('servicio')}
              className="btn-ghost shrink-0 text-sm"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
              Cambiar
            </button>
          </div>

          {loadingSlots && (
            <div className="mt-10 flex items-center justify-center gap-3 py-16 text-muted">
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
              Consultando la agenda…
            </div>
          )}

          {avisoCalendario && (
            <p className="mt-8 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
              {avisoCalendario}
            </p>
          )}

          {slotsError && (
            <div className="mt-8 rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
              <p className="text-sm text-red-700">{slotsError}</p>
              <a
                href={whatsappLink}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-primary mt-5"
              >
                Agendar por WhatsApp
              </a>
            </div>
          )}

          {availability && !loadingSlots && (
            <>
              {/* Selector de días */}
              <div className="mt-8 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDayOffset((value) => Math.max(0, value - DAYS_PER_PAGE))}
                  disabled={dayOffset === 0}
                  aria-label="Días anteriores"
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line transition-colors hover:bg-brand-50 disabled:opacity-30"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </button>

                <div className="grid flex-1 grid-cols-4 gap-2 sm:grid-cols-7">
                  {visibleDays.map((day) => {
                    const parts = formatDateKey(day.date);
                    const selected = selectedDate === day.date;
                    const disabled = day.availableCount === 0;

                    return (
                      <button
                        key={day.date}
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          setSelectedDate(day.date);
                          setSelectedSlot(null);
                        }}
                        className={`rounded-2xl border px-1 py-3 text-center transition-all ${
                          selected
                            ? 'border-brand-700 bg-brand-700 text-white shadow-soft'
                            : disabled
                              ? 'cursor-not-allowed border-line bg-cream text-muted/40'
                              : 'border-line bg-surface hover:border-brand-400'
                        }`}
                      >
                        <span className="block text-[0.65rem] uppercase tracking-wider opacity-75">
                          {parts.weekday}
                        </span>
                        <span className="mt-1 block font-display text-xl">{parts.day}</span>
                        <span className="mt-0.5 block text-[0.65rem] opacity-75">
                          {parts.month}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setDayOffset((value) =>
                      Math.min(
                        Math.max(0, (availability.days.length ?? 0) - DAYS_PER_PAGE),
                        value + DAYS_PER_PAGE,
                      ),
                    )
                  }
                  disabled={dayOffset + DAYS_PER_PAGE >= availability.days.length}
                  aria-label="Días siguientes"
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line transition-colors hover:bg-brand-50 disabled:opacity-30"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              </div>

              {/* Horas */}
              <div className="mt-8">
                {!selectedDate ? (
                  <p className="py-10 text-center text-sm text-muted">
                    Selecciona un día para ver los horarios disponibles.
                  </p>
                ) : visibleSlots.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-line py-12 text-center">
                    <CalendarDays
                      className="mx-auto h-7 w-7 text-brand-300"
                      strokeWidth={1.5}
                      aria-hidden
                    />
                    <p className="mt-3 text-sm text-muted">
                      No quedan horarios ese día. Prueba con otra fecha.
                    </p>
                  </div>
                ) : (
                  <>
                    <p className="mb-4 flex items-center gap-2 text-sm text-muted">
                      <Clock className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                      {availableSlots.length === 0
                        ? 'No quedan horarios libres ese día'
                        : `${availableSlots.length} ${
                            availableSlots.length === 1
                              ? 'horario disponible'
                              : 'horarios disponibles'
                          }`}
                    </p>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                      {visibleSlots.map((slot) =>
                        slot.available ? (
                          <button
                            key={slot.startsAt}
                            type="button"
                            onClick={() => {
                              setSelectedSlot(slot.startsAt);
                              setAvisoCalendario(null);
                            }}
                            className={`rounded-xl border py-3 text-sm font-medium transition-all ${
                              selectedSlot === slot.startsAt
                                ? 'border-brand-700 bg-brand-700 text-white shadow-soft'
                                : 'border-line bg-surface hover:border-brand-400'
                            }`}
                          >
                            {slot.time}
                          </button>
                        ) : (
                          <button
                            key={slot.startsAt}
                            type="button"
                            disabled
                            aria-label={`${slot.time}, no disponible: se cruza con una cita ya reservada`}
                            title="Se cruza con una cita ya reservada"
                            className="cursor-not-allowed rounded-xl border border-line bg-brand-50/60 py-3 text-sm font-medium text-ink/45 line-through"
                          >
                            {slot.time}
                          </button>
                        ),
                      )}
                    </div>
                    {hayOcupados && (
                      <p className="mt-3 text-xs text-muted">
                        Los horarios tachados se cruzan con una cita ya reservada.
                      </p>
                    )}
                  </>
                )}
              </div>

              <button
                type="button"
                disabled={!selectedSlot}
                onClick={() => setStep('datos')}
                className="btn-primary mt-10 w-full"
              >
                Continuar
                <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden />
              </button>
            </>
          )}
        </div>
      )}

      {/* Paso 3: datos */}
      {step === 'datos' && service && selectedSlot && (
        <form onSubmit={submit} noValidate>
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-2xl sm:text-3xl">Últimos datos</h2>
              <p className="mt-3 text-muted">
                {service.name} · {formatDateLong(selectedSlot)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStep('fecha')}
              className="btn-ghost shrink-0 text-sm"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
              Cambiar
            </button>
          </div>

          <div className="mt-8 grid gap-5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="contactName" className="field-label">
                Nombre completo *
              </label>
              <input
                id="contactName"
                name="contactName"
                required
                autoComplete="name"
                value={form.contactName}
                onChange={(event) => cambiar('contactName', event.target.value)}
                aria-invalid={Boolean(errores.contactName)}
                aria-describedby={errores.contactName ? 'error-contactName' : undefined}
                className={`field ${errores.contactName ? 'field-invalid' : ''}`}
                placeholder="Nombre y apellido"
              />
              {errores.contactName && (
                <p id="error-contactName" className="field-error">
                  {errores.contactName}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="contactPhone" className="field-label">
                Celular / WhatsApp *
              </label>
              <input
                id="contactPhone"
                name="contactPhone"
                required
                inputMode="tel"
                autoComplete="tel"
                value={form.contactPhone}
                onChange={(event) => cambiar('contactPhone', event.target.value)}
                aria-invalid={Boolean(errores.contactPhone)}
                aria-describedby={errores.contactPhone ? 'error-contactPhone' : undefined}
                className={`field ${errores.contactPhone ? 'field-invalid' : ''}`}
                placeholder="300 111 2233"
              />
              {errores.contactPhone && (
                <p id="error-contactPhone" className="field-error">
                  {errores.contactPhone}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="contactEmail" className="field-label">
                Correo <span className="font-normal text-muted">(opcional)</span>
              </label>
              <input
                id="contactEmail"
                name="contactEmail"
                type="email"
                autoComplete="email"
                value={form.contactEmail}
                onChange={(event) => cambiar('contactEmail', event.target.value)}
                aria-invalid={Boolean(errores.contactEmail)}
                aria-describedby={errores.contactEmail ? 'error-contactEmail' : undefined}
                className={`field ${errores.contactEmail ? 'field-invalid' : ''}`}
                placeholder="tu@correo.com"
              />
              {errores.contactEmail ? (
                <p id="error-contactEmail" className="field-error">
                  {errores.contactEmail}
                </p>
              ) : (
                <p className="mt-1.5 text-xs text-muted">
                  Si lo dejas, te llega también la invitación al calendario.
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="message" className="field-label">
                ¿Algo que debamos saber?{' '}
                <span className="font-normal text-muted">(opcional)</span>
              </label>
              <textarea
                id="message"
                name="message"
                rows={3}
                maxLength={600}
                value={form.message}
                onChange={(event) => cambiar('message', event.target.value)}
                className="field resize-none"
                placeholder="Hace cuánto notas la caída, tratamientos previos, alergias…"
              />
            </div>

            {/* Campo trampa: invisible para personas, tentador para bots. */}
            <div className="hidden" aria-hidden>
              <label htmlFor="website">No completar</label>
              <input
                id="website"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={form.website}
                onChange={(event) => cambiar('website', event.target.value)}
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="acceptsPolicy"
                className={`flex cursor-pointer items-start gap-3 rounded-2xl p-4 text-sm leading-relaxed transition-colors ${
                  errores.acceptsPolicy
                    ? 'border border-red-400 bg-red-50 text-red-900'
                    : 'bg-brand-50 text-brand-900'
                }`}
              >
                <input
                  id="acceptsPolicy"
                  type="checkbox"
                  required
                  checked={form.acceptsPolicy}
                  onChange={(event) => cambiar('acceptsPolicy', event.target.checked)}
                  aria-invalid={Boolean(errores.acceptsPolicy)}
                  aria-describedby={errores.acceptsPolicy ? 'error-acceptsPolicy' : undefined}
                  className={`mt-0.5 h-4 w-4 shrink-0 rounded text-brand-700 ${
                    errores.acceptsPolicy
                      ? 'border-red-400 focus:ring-red-500'
                      : 'border-brand-300 focus:ring-brand-500'
                  }`}
                />
                <span>
                  Autorizo el tratamiento de mis datos personales para gestionar mi cita y recibir
                  información sobre mi tratamiento, conforme a la Ley 1581 de 2012.{' '}
                  <Link href="/politica-de-datos" className="underline underline-offset-2">
                    Ver política
                  </Link>
                  .
                </span>
              </label>
              {errores.acceptsPolicy && (
                <p id="error-acceptsPolicy" className="field-error">
                  {errores.acceptsPolicy}
                </p>
              )}
            </div>
          </div>

          {/*
            El aviso general se guarda para lo que NO pertenece a ningún campo:
            un horario que se ocupó, la red caída, un fallo del servidor. Si el
            problema ya está señalado arriba en rojo, repetir «los datos
            enviados no son válidos» al pie solo confunde: no dice cuál dato es
            y compite con el mensaje que sí lo dice.
          */}
          {formError && Object.keys(errores).length === 0 && (
            <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">
              {formError.message}
            </p>
          )}

          <button type="submit" disabled={submitting} className="btn-primary mt-8 w-full">
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                Reservando…
              </>
            ) : (
              <>
                Confirmar cita
                <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden />
              </>
            )}
          </button>

          <p className="mt-4 text-center text-xs text-muted">
            {/*
              No se promete un envío automático.
              Mientras la confirmación dependa de que alguien la mande —o de que
              el paciente toque el botón de la pantalla final—, decir «la
              recibirás» es comprometer algo que el sistema no controla. Un
              paciente que da por hecho el mensaje y no lo recibe no vuelve a
              revisar: da la cita por confirmada y aparece el día que no es.
            */}
            Al terminar te mostramos el enlace de tu cita y podrás confirmarla por WhatsApp.
          </p>
        </form>
      )}
    </div>
  );
}
