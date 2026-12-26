'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Link2,
  Loader2,
  MessageCircle,
  Pencil,
  Trash2,
} from 'lucide-react';
import { api, ApiError } from '@/lib/apiClient';
import { FUNCIONES } from '@/lib/config';
import { buildWhatsAppLink, formatDateShort, formatPhone } from '@/lib/format';
import { BorrarPacienteDialog } from '@/components/admin/BorrarPacienteDialog';
import { ConsentimientosDelPaciente } from '@/components/admin/ConsentimientosDelPaciente';
import { HistoriaEnWord } from '@/components/admin/HistoriaEnWord';
import { HistorialPaciente } from '@/components/admin/HistorialPaciente';
import { FichasDelPaciente } from '@/components/admin/FichasDelPaciente';
import { FormatosDelPaciente } from '@/components/admin/FormatosDelPaciente';
import { PacienteDialog } from '@/components/admin/PacienteDialog';
import { UnirFichas } from '@/components/admin/UnirFichas';

/** La ficha completa que devuelve GET /api/patients/:id */
interface PatientDetail {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  documentId: string | null;
  city: string | null;
  birthDate?: string | null;
  gender?: string | null;
  medicalNotes: string | null;
  photoConsent: boolean;
  active: boolean;
  publicToken: string;
  createdAt: string;
  trackingUrl: string;
  whatsappLink: string;
  appointments: Array<{
    id: string;
    startsAt: string;
    status: string;
    service: { name: string };
  }>;
}

export default function PacienteDetailPage({ params }: { params: { id: string } }) {
  const [patient, setPatient] = useState<PatientDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [editando, setEditando] = useState(false);
  const [borrando, setBorrando] = useState(false);
  const [reactivando, setReactivando] = useState(false);
  const [errorReactivar, setErrorReactivar] = useState<string | null>(null);
  const [unidas, setUnidas] = useState(0);

  /**
   * Archivar existía y deshacerlo no: un paciente archivado por error (o que
   * volvió años después) no se podía recuperar, y su cédula impedía crearlo de
   * nuevo.
   */
  async function reactivar() {
    setReactivando(true);
    setErrorReactivar(null);
    try {
      await api.put(`/api/patients/${params.id}`, { active: true });
      await load();
    } catch (caught) {
      setErrorReactivar(caught instanceof ApiError ? caught.message : 'No pudimos reactivarlo. Intenta de nuevo.');
    } finally {
      setReactivando(false);
    }
  }
  const router = useRouter();

  const load = useCallback(async () => {
    try {
      setPatient(await api.get<PatientDetail>(`/api/patients/${params.id}`));
      setError(null);
    } catch (caught) {
      setError(
        caught instanceof ApiError ? caught.message : 'No pudimos cargar la ficha del paciente',
      );
    }
  }, [params.id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function copyTrackingUrl() {
    if (!patient) return;
    await navigator.clipboard.writeText(patient.trackingUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl">
        <p className="rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
        <Link href="/admin/pacientes" className="btn-outline mt-6">
          Volver a pacientes
        </Link>
      </div>
    );
  }

  if (!patient) {
    return (
      <div className="flex items-center gap-3 py-20 text-muted">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        Cargando ficha…
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl">
      <Link
        href="/admin/pacientes"
        className="inline-flex items-center gap-2 text-sm text-muted transition-colors hover:text-brand-700"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
        Pacientes
      </Link>

      {/* Cabecera */}
      <header className="mt-6 flex flex-wrap items-start justify-between gap-6">
        <div>
          <h1 className="text-3xl">{patient.fullName}</h1>
          <p className="mt-2 text-muted">
            {formatPhone(patient.phone)}
            {patient.documentId && ` · CC ${patient.documentId}`}
            {patient.city && ` · ${patient.city}`}
          </p>
          <p className="mt-1 text-sm text-muted">
            Paciente desde {formatDateShort(patient.createdAt)}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setEditando(true)} className="btn-outline text-sm">
            <Pencil className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            Editar datos
          </button>
          {FUNCIONES.seguimientoPaciente && (
            <a
              href={patient.whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-outline text-sm"
            >
              <MessageCircle className="h-4 w-4" strokeWidth={1.8} aria-hidden />
              Enviar seguimiento
            </a>
          )}
          <button
            type="button"
            onClick={() => setBorrando(true)}
            className="btn-outline text-sm text-red-600 hover:border-red-300 hover:bg-red-50 hover:text-red-700"
          >
            <Trash2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            Borrar
          </button>
        </div>
      </header>

      {!patient.active && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-line/60 px-5 py-4 text-sm">
          <p>
            Este paciente está <strong>inactivo</strong>: no sale en las búsquedas de la agenda ni
            de las fichas.
            {errorReactivar && <span className="mt-1 block text-red-700">{errorReactivar}</span>}
          </p>
          <button
            type="button"
            onClick={() => void reactivar()}
            disabled={reactivando}
            className="btn-outline text-sm disabled:pointer-events-none disabled:opacity-60"
          >
            {reactivando ? 'Reactivando…' : 'Reactivar'}
          </button>
        </div>
      )}

      {/* La misma persona con otra ficha (13/11): aviso y botón para unirlas. */}
      <UnirFichas
        key={`${patient.id}-${unidas}`}
        paciente={patient}
        onUnidas={(id) => {
          setUnidas((n) => n + 1);
          if (id === patient.id) void load();
          else router.push(`/admin/pacientes/${id}`);
        }}
      />

      {/* Enlace de seguimiento. Ver FUNCIONES.seguimientoPaciente en lib/config. */}
      {FUNCIONES.seguimientoPaciente && (
        <div className="mt-8 flex flex-wrap items-center gap-4 rounded-2xl border border-line bg-surface p-5">
          <Link2 className="h-5 w-5 shrink-0 text-brand-600" strokeWidth={1.8} aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">Enlace de seguimiento del paciente</p>
            <p className="mt-0.5 truncate text-xs text-muted">{patient.trackingUrl}</p>
          </div>
          <button type="button" onClick={copyTrackingUrl} className="btn-outline shrink-0 text-sm">
            {copied ? (
              <>
                <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden />
                Copiado
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Copiar
              </>
            )}
          </button>
        </div>
      )}

      {patient.medicalNotes && (
        <div className="mt-6 rounded-2xl bg-accent-100/50 p-5">
          <h2 className="text-sm font-medium text-accent-700">Antecedentes</h2>
          <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-brand-900/80">
            {patient.medicalNotes}
          </p>
        </div>
      )}

      {!patient.photoConsent && (
        <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">
          Este paciente <strong>no</strong> ha firmado la autorización de uso de imagen. Sus fotos no
          pueden publicarse en la galería pública.
        </p>
      )}

      {/*
        Los consentimientos van ANTES de las fichas de control, y en ese orden a
        propósito: se firma antes del procedimiento, así que «¿este ya firmó?» es
        la primera pregunta que se hace sobre un paciente que entra, y el botón
        de hacerle firmar tiene que estar donde se hace la pregunta.
      */}
      <ConsentimientosDelPaciente
        paciente={{
          id: patient.id,
          fullName: patient.fullName,
          documentId: patient.documentId,
        }}
      />

      <HistoriaEnWord patientId={patient.id} />

      <FichasDelPaciente patientId={patient.id} />

      {/* Los formatos del doctor, tal cual los usa en papel (23/12/2026). */}
      <FormatosDelPaciente
        paciente={{
          id: patient.id,
          fullName: patient.fullName,
          documentId: patient.documentId,
          phone: patient.phone,
          birthDate: patient.birthDate,
          gender: patient.gender,
          city: patient.city,
        }}
      />

      <HistorialPaciente patientId={patient.id} />

      {editando && (
        <PacienteDialog
          pacienteId={patient.id}
          onCerrar={() => setEditando(false)}
          onGuardado={() => {
            setEditando(false);
            void load();
          }}
        />
      )}

      {borrando && (
        <BorrarPacienteDialog
          pacienteId={patient.id}
          nombre={patient.fullName}
          onCerrar={() => setBorrando(false)}
          onListo={(que) => {
            setBorrando(false);
            /**
             * Borrado: esta pantalla ya no existe, así que se vuelve a la
             * lista. Quedarse aquí mostraría la ficha de alguien que acaba de
             * dejar de estar en la base, y al recargar daría un 404.
             */
            if (que === 'borrado') router.push('/admin/pacientes');
            else void load();
          }}
        />
      )}
    </div>
  );
}
