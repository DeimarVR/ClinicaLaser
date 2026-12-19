'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/apiClient';
import { formatDateKey, formatDuration } from '@/lib/format';
import { horaLegible } from '@/lib/horario';
import type { AvailabilityResponse, Service } from '@/lib/types';

type ServicioCorto = Pick<Service, 'id' | 'slug' | 'name' | 'durationMin' | 'featured'>;

interface ReservaRapidaProps {
  services: ServicioCorto[];
  whatsappLink: string;
}

/** Días que se muestran en la tarjeta y horas por día. */
const DIAS_VISIBLES = 5;
const HORAS_VISIBLES = 6;

/**
 * Con qué tratamiento se consulta la agenda: la valoración, que es por donde
 * empieza todo paciente nuevo. Si no hay, el destacado o el primero.
 */
function servicioDeEntrada(services: ServicioCorto[]): ServicioCorto | null {
  return (
    services.find((s) => /valoraci/i.test(s.name)) ??
    services.find((s) => s.featured) ??
    services[0] ??
    null
  );
}

/**
 * LA AGENDA A LA VISTA EN EL INICIO.
 *
 * Muestra los próximos días con cupo y sus primeras horas libres, leídos de la
 * misma disponibilidad que usa /reservar. Al continuar se pasa a /reservar con
 * el tratamiento, el día y la hora ya elegidos: ahí se completan los datos.
 *
 * Si la agenda no responde o todavía no hay tratamientos cargados, la tarjeta
 * no se queda vacía: ofrece agendar por WhatsApp.
 */
export function ReservaRapida({ services, whatsappLink }: ReservaRapidaProps) {
  const servicio = useMemo(() => servicioDeEntrada(services), [services]);
  const [agenda, setAgenda] = useState<AvailabilityResponse | null>(null);
  const [estado, setEstado] = useState<'cargando' | 'listo' | 'error'>(servicio ? 'cargando' : 'listo');
  const [fecha, setFecha] = useState<string | null>(null);
  const [hora, setHora] = useState<string | null>(null);

  useEffect(() => {
    if (!servicio) return;
    let vigente = true;
    api
      .get<AvailabilityResponse>(`/api/public/availability?serviceId=${servicio.id}&days=21`, {
        auth: false,
      })
      .then((datos) => {
        if (!vigente) return;
        setAgenda(datos);
        setFecha(datos.days.find((d) => d.open && d.availableCount > 0)?.date ?? null);
        setEstado('listo');
      })
      .catch(() => vigente && setEstado('error'));
    return () => {
      vigente = false;
    };
  }, [servicio]);

  const dias = useMemo(
    () => agenda?.days.filter((d) => d.open && d.availableCount > 0).slice(0, DIAS_VISIBLES) ?? [],
    [agenda],
  );
  const horas = useMemo(
    () =>
      agenda?.days
        .find((d) => d.date === fecha)
        ?.slots.filter((s) => s.available)
        .slice(0, HORAS_VISIBLES) ?? [],
    [agenda, fecha],
  );

  const sinAgenda = !servicio || estado === 'error' || (estado === 'listo' && dias.length === 0);

  const destino = servicio
    ? `/reservar?tratamiento=${encodeURIComponent(servicio.slug)}${
        fecha ? `&fecha=${fecha}` : ''
      }${hora ? `&hora=${encodeURIComponent(hora)}` : ''}`
    : '/reservar';

  return (
    <aside
      aria-label="Agenda en línea"
      className="w-full rounded-[1.375rem] border border-line bg-surface p-6 text-ink shadow-lift lg:w-[23rem] lg:border-0"
    >
      <h2 className="text-xl font-semibold tracking-tight">Agenda en línea</h2>

      {sinAgenda ? (
        <>
          <p className="mt-1.5 text-[0.95rem] leading-relaxed text-muted">
            Escríbenos y te damos el primer espacio libre para tu valoración.
          </p>
          <div className="mt-5 grid gap-2.5">
            <a href={whatsappLink} target="_blank" rel="noopener noreferrer" className="btn-primary w-full">
              Agendar por WhatsApp
            </a>
            {servicio && (
              <Link href="/reservar" className="btn-outline w-full">
                Ver la agenda completa
              </Link>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="mt-1.5 text-[0.95rem] text-muted">
            {servicio!.name} · {formatDuration(servicio!.durationMin)}
          </p>

          <p className="mt-5 text-sm font-semibold text-ink" id="rr-dias">
            Elige el día
          </p>
          <div className="mt-2 grid grid-cols-5 gap-2" role="group" aria-labelledby="rr-dias">
            {estado === 'cargando'
              ? Array.from({ length: DIAS_VISIBLES }, (_, i) => (
                  <span key={i} className="h-[3.75rem] animate-pulse rounded-2xl bg-brand-100" />
                ))
              : dias.map((dia) => {
                  const partes = formatDateKey(dia.date);
                  const elegido = dia.date === fecha;
                  return (
                    <button
                      key={dia.date}
                      type="button"
                      aria-pressed={elegido}
                      aria-label={`${partes.weekday} ${partes.day} de ${partes.month}`}
                      onClick={() => {
                        setFecha(dia.date);
                        setHora(null);
                      }}
                      className={`rounded-2xl border py-2 text-center transition-colors ${
                        elegido
                          ? 'border-brand-700 bg-brand-700 text-white'
                          : 'border-line text-muted hover:border-brand-300'
                      }`}
                    >
                      <span className="block text-xs capitalize">{partes.weekday}</span>
                      <span
                        className={`block font-display text-xl font-semibold leading-tight ${
                          elegido ? 'text-white' : 'text-ink'
                        }`}
                      >
                        {Number(partes.day)}
                      </span>
                    </button>
                  );
                })}
          </div>

          <p className="mt-4 text-sm font-semibold text-ink" id="rr-horas">
            Hora
          </p>
          <div className="mt-2 grid grid-cols-3 gap-2" role="group" aria-labelledby="rr-horas" aria-live="polite">
            {estado === 'cargando'
              ? Array.from({ length: 3 }, (_, i) => (
                  <span key={i} className="h-9 animate-pulse rounded-full bg-brand-100" />
                ))
              : horas.map((slot) => {
                  const elegida = slot.startsAt === hora;
                  return (
                    <button
                      key={slot.startsAt}
                      type="button"
                      aria-pressed={elegida}
                      onClick={() => setHora(elegida ? null : slot.startsAt)}
                      className={`rounded-full border px-1 py-2 text-[0.82rem] font-medium transition-colors ${
                        elegida
                          ? 'border-accent-500 bg-accent-100 text-accent-700'
                          : 'border-line text-ink hover:border-brand-300'
                      }`}
                    >
                      {horaLegible(slot.time)}
                    </button>
                  );
                })}
          </div>

          <Link href={destino} className="btn-primary mt-5 w-full">
            {hora ? 'Continuar' : 'Ver más horarios'}
          </Link>
        </>
      )}
    </aside>
  );
}
