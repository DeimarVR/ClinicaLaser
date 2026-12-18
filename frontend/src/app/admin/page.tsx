'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, Clock, Loader2, TrendingUp, Users } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { formatDateTime } from '@/lib/format';

interface Summary {
  today: number;
  week: number;
  pending: number;
  upcoming: Array<{
    id: string;
    contactName: string;
    contactPhone: string;
    startsAt: string;
    status: string;
    service: { name: string };
  }>;
  /** Próximas citas sin teléfono: no les llega ni la confirmación ni el recordatorio. */
  sinTelefono?: Array<{
    id: string;
    contactName: string;
    startsAt: string;
    patientId: string | null;
    service: { name: string };
  }>;
}

export default function AdminDashboard() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [patientCount, setPatientCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verSinTelefono, setVerSinTelefono] = useState(false);

  useEffect(() => {
    async function load() {
      try {
        const [appointments, patients] = await Promise.all([
          api.get<Summary>('/api/appointments/summary'),
          api.get<{ total: number }>('/api/patients?take=1'),
        ]);
        setSummary(appointments);
        setPatientCount(patients.total);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'No pudimos cargar el tablero');
      }
    }
    void load();
  }, []);

  if (error) {
    return <p className="rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>;
  }

  if (!summary) {
    return (
      <div className="flex items-center gap-3 py-20 text-muted">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        Cargando…
      </div>
    );
  }

  const sinTelefono = summary.sinTelefono ?? [];
  const cards = [
    { label: 'Citas hoy', value: summary.today, icon: CalendarClock },
    { label: 'Citas esta semana', value: summary.week, icon: TrendingUp },
    { label: 'Por confirmar', value: summary.pending, icon: Clock },
    { label: 'Pacientes registrados', value: patientCount ?? 0, icon: Users },
  ];

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-3xl">Tablero</h1>
      <p className="mt-2 text-muted">Resumen de la operación del centro.</p>

      <dl className="mt-9 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => (
          <div key={card.label} className="rounded-2xl border border-line bg-surface p-6">
            <card.icon className="h-5 w-5 text-brand-600" strokeWidth={1.8} aria-hidden />
            <dt className="mt-4 text-sm text-muted">{card.label}</dt>
            <dd className="mt-1 font-display text-3xl text-brand-800">{card.value}</dd>
          </div>
        ))}
      </dl>

      {/*
        LAS CITAS SIN TELÉFONO (11/11), como la alerta de mínimos del
        inventario: a esas no les llega la confirmación ni el recordatorio.
        Poner el número en la ficha lo pasa a sus citas (ver la ruta del
        paciente).
      */}
      {sinTelefono.length > 0 && (
        <div className="mt-6 rounded-2xl border border-accent-200 bg-accent-100/60 p-4">
          <button
            type="button"
            onClick={() => setVerSinTelefono((v) => !v)}
            aria-expanded={verSinTelefono}
            className="flex w-full items-start gap-3 text-left"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-accent-700" strokeWidth={1.8} aria-hidden />
            <span className="text-sm text-accent-700">
              <strong>
                {sinTelefono.length === 1
                  ? '1 paciente con cita no tiene teléfono'
                  : `${sinTelefono.length} pacientes con cita no tienen teléfono`}
                : no le{sinTelefono.length === 1 ? '' : 's'} llega la confirmación ni el recordatorio.
              </strong>
              <span className="mt-0.5 block text-accent-700/80">
                {verSinTelefono ? 'Toca para ocultarlos.' : 'Toca para verlos y agregar el número en su ficha.'}
              </span>
            </span>
          </button>
          {verSinTelefono && (
            <ul className="mt-3 divide-y divide-accent-200/70 rounded-xl bg-white/70">
              {sinTelefono.map((cita) => (
                <li key={cita.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium text-ink">{cita.contactName}</p>
                    <p className="text-xs text-muted">
                      {cita.service.name} · {formatDateTime(cita.startsAt)}
                    </p>
                  </div>
                  {cita.patientId ? (
                    <Link
                      href={`/admin/pacientes/${cita.patientId}`}
                      className="shrink-0 rounded-lg border border-accent-300 bg-white px-3 py-1.5 text-xs font-medium text-accent-700 transition-colors hover:bg-accent-100"
                    >
                      Agregar teléfono
                    </Link>
                  ) : (
                    <Link
                      href={`/admin/citas?fecha=${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date(cita.startsAt))}`}
                      className="shrink-0 rounded-lg border border-accent-300 bg-white px-3 py-1.5 text-xs font-medium text-accent-700 transition-colors hover:bg-accent-100"
                    >
                      Ver la cita
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <section className="mt-12">
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-display text-xl">Próximas citas</h2>
          <Link href="/admin/citas" className="text-sm font-medium text-brand-700 underline underline-offset-4">
            Ver todas
          </Link>
        </div>

        {summary.upcoming.length === 0 ? (
          <p className="mt-6 rounded-2xl border border-dashed border-line bg-surface px-6 py-12 text-center text-sm text-muted">
            No hay citas próximas en la agenda.
          </p>
        ) : (
          <ul className="mt-5 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
            {summary.upcoming.map((appointment) => (
              <li
                key={appointment.id}
                className="flex flex-wrap items-center justify-between gap-4 p-5"
              >
                <div className="min-w-0">
                  <p className="font-medium">{appointment.contactName}</p>
                  <p className="mt-0.5 text-sm text-muted">{appointment.service.name}</p>
                </div>
                <div className="text-right text-sm">
                  <p className="font-medium">{formatDateTime(appointment.startsAt)}</p>
                  <p className="mt-0.5 text-xs capitalize text-muted">
                    {appointment.status.toLowerCase()}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
