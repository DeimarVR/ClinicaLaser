'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CalendarCheck, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { buildWhatsAppLink } from '@/lib/format';
import type { AppointmentStatus, ManagedAppointment } from '@/lib/types';

interface ManageAppointmentProps {
  appointment: ManagedAppointment;
  token: string;
}

const STATUS_LABEL: Record<AppointmentStatus, string> = {
  PENDIENTE: 'Pendiente de confirmar',
  CONFIRMADA: 'Confirmada',
  CANCELADA: 'Cancelada',
  COMPLETADA: 'Completada',
  NO_ASISTIO: 'No asistió',
};

const STATUS_STYLE: Record<AppointmentStatus, string> = {
  PENDIENTE: 'bg-accent-100 text-accent-700',
  CONFIRMADA: 'bg-brand-100 text-brand-800',
  CANCELADA: 'bg-red-50 text-red-700',
  COMPLETADA: 'bg-brand-100 text-brand-800',
  NO_ASISTIO: 'bg-line text-muted',
};

export function ManageAppointment({ appointment, token }: ManageAppointmentProps) {
  const [status, setStatus] = useState<AppointmentStatus>(appointment.status);
  const [busy, setBusy] = useState<'confirm' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCancel, setShowCancel] = useState(false);
  const [reason, setReason] = useState('');

  const closed = status === 'CANCELADA' || status === 'COMPLETADA';

  async function confirm() {
    setBusy('confirm');
    setError(null);
    try {
      await api.post(`/api/public/bookings/${token}/confirm`, undefined, { auth: false });
      setStatus('CONFIRMADA');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos confirmar tu cita');
    } finally {
      setBusy(null);
    }
  }

  async function cancel() {
    setBusy('cancel');
    setError(null);
    try {
      await api.post(
        `/api/public/bookings/${token}/cancel`,
        { reason: reason || undefined },
        { auth: false },
      );
      setStatus('CANCELADA');
      setShowCancel(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cancelar tu cita');
    } finally {
      setBusy(null);
    }
  }

  const rescheduleLink = buildWhatsAppLink(
    appointment.clinic.whatsapp,
    `Hola, soy ${appointment.contactName}. Quiero reprogramar mi cita de ${appointment.service.name} del ${appointment.formattedDate}.`,
  );

  return (
    <div className="mx-auto max-w-xl">
      <div className="rounded-3xl border border-line bg-surface p-8 sm:p-10">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-wider text-muted">Tu cita en</p>
            <p className="mt-1 font-display text-2xl">{appointment.clinic.name}</p>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${STATUS_STYLE[status]}`}
          >
            {STATUS_LABEL[status]}
          </span>
        </div>

        <dl className="mt-8 space-y-4 border-t border-line pt-7 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Paciente</dt>
            <dd className="text-right font-medium">{appointment.contactName}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Tratamiento</dt>
            <dd className="text-right font-medium">{appointment.service.name}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Fecha y hora</dt>
            <dd className="text-right font-medium">{appointment.formattedDate}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Dirección</dt>
            <dd className="max-w-[60%] text-right font-medium">{appointment.clinic.address}</dd>
          </div>
        </dl>

        {error && (
          <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
        )}

        {status === 'CANCELADA' ? (
          <div className="mt-8 rounded-2xl bg-red-50 p-6 text-center">
            <XCircle className="mx-auto h-7 w-7 text-red-500" strokeWidth={1.6} aria-hidden />
            <p className="mt-3 text-sm leading-relaxed text-red-800">
              Esta cita quedó cancelada. Si cambiaste de opinión, puedes agendar una nueva cuando
              quieras.
            </p>
            <Link href="/reservar" className="btn-primary mt-6">
              Agendar otra cita
            </Link>
          </div>
        ) : (
          !closed && (
            <div className="mt-8 space-y-3">
              {status !== 'CONFIRMADA' && (
                <button
                  type="button"
                  onClick={confirm}
                  disabled={busy !== null}
                  className="btn-primary w-full"
                >
                  {busy === 'confirm' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                      Confirmando…
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" strokeWidth={2} aria-hidden />
                      Confirmar asistencia
                    </>
                  )}
                </button>
              )}

              {status === 'CONFIRMADA' && (
                <p className="flex items-center justify-center gap-2 rounded-2xl bg-brand-50 px-5 py-4 text-sm text-brand-800">
                  <CheckCircle2 className="h-4 w-4" strokeWidth={2} aria-hidden />
                  Asistencia confirmada. ¡Te esperamos!
                </p>
              )}

              <a
                href={rescheduleLink}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-outline w-full"
              >
                <CalendarCheck className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Reprogramar por WhatsApp
              </a>

              {!showCancel ? (
                <button
                  type="button"
                  onClick={() => setShowCancel(true)}
                  className="w-full py-2 text-sm text-muted underline underline-offset-4 transition-colors hover:text-red-600"
                >
                  Cancelar mi cita
                </button>
              ) : (
                <div className="rounded-2xl border border-line p-5">
                  <label htmlFor="cancel-reason" className="field-label">
                    ¿Nos cuentas por qué? <span className="font-normal text-muted">(opcional)</span>
                  </label>
                  <textarea
                    id="cancel-reason"
                    rows={2}
                    maxLength={300}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    className="field resize-none"
                    placeholder="Se me cruzó con otro compromiso…"
                  />
                  <div className="mt-4 flex gap-3">
                    <button
                      type="button"
                      onClick={() => setShowCancel(false)}
                      className="btn-outline flex-1"
                    >
                      Volver
                    </button>
                    <button
                      type="button"
                      onClick={cancel}
                      disabled={busy !== null}
                      className="btn flex-1 bg-red-600 text-white hover:bg-red-700"
                    >
                      {busy === 'cancel' ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                      ) : (
                        'Sí, cancelar'
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        )}
      </div>

      <p className="mt-6 text-center text-sm leading-relaxed text-muted">
        Si necesitas ayuda, escríbenos por WhatsApp. Guardamos tu espacio hasta 15 minutos después
        de la hora agendada.
      </p>
    </div>
  );
}
