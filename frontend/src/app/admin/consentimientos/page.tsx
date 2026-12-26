'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Loader2 } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { SITE } from '@/lib/config';
import { formatDateShort } from '@/lib/format';
import { FirmarConsentimiento } from '@/components/admin/FirmarConsentimiento';

/**
 * Firmar un consentimiento. Nada más.
 *
 * Esta pantalla hacía dos cosas: administrar las plantillas —el texto que
 * redacta el centro, que se corrige y se versiona— y hacer firmar a un paciente.
 * Lo primero es configuración y se fue a Configuración; lo segundo es trabajo
 * del día y se quedó aquí, en el menú, porque es lo que se hace con el paciente
 * delante.
 *
 * Y se quedó EN EL MENÚ a propósito, aunque el encargo abría la puerta a
 * sacarlo. Firmar empieza casi siempre con la tablet en la mano y sin la ficha
 * abierta: alguien llega, se le explica el procedimiento y firma antes de
 * entrar. Desde la barra eso es un clic, buscar al paciente y firmar. Si el
 * único camino fuera la ficha, serían cuatro pasos —Pacientes, buscar, abrir la
 * ficha, bajar hasta la sección— para la misma firma. El encargo pedía
 * explícitamente que firmar no costara más clics que antes, y quitarlo del menú
 * habría hecho justo lo contrario. Los otros dos caminos —la ficha y la fila de
 * la cita— se añadieron además de este, no en su lugar.
 *
 * Lo que un paciente firmó vive en su ficha. Aquí solo quedan los últimos, que
 * es lo que se necesita cuando alguien pide una copia de lo que acaba de firmar.
 */

interface Firmado {
  id: string;
  templateName: string;
  templateVersion: number;
  patientName: string;
  signedAt: string;
  fileUrl: string;
  professionalName: string | null;
  patient: { id: string; fullName: string };
}

/** Cuántos de los últimos se enseñan. Los de un paciente están en su ficha. */
const ULTIMOS = 10;

export default function FirmarConsentimientoPage() {
  const [firmados, setFirmados] = useState<Firmado[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [listo, setListo] = useState(false);

  /**
   * Cuántas firmas se han hecho sin salir de la pantalla.
   *
   * Va como `key` del formulario, y es lo que lo deja limpio después de guardar:
   * cambiar la clave hace que React lo tire y monte uno nuevo, así que no queda
   * ni el paciente anterior, ni su firma dibujada, ni la casilla marcada. Si se
   * reutilizara el mismo formulario, la segunda firma del día saldría con la
   * casilla de «leyó y pudo preguntar» ya marcada por la firma de antes — que en
   * un documento con valor legal es exactamente lo que no puede pasar.
   */
  const [vuelta, setVuelta] = useState(0);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const datos = await api.get<{ items: Firmado[] }>(
        `/api/consentimientos/firmas?take=${ULTIMOS}`,
      );
      setFirmados(datos.items);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar lo que ya se firmó');
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-3xl">Firmar consentimiento</h1>
      <p className="mt-2 text-muted">
        El paciente lee el documento y firma aquí mismo. Se guarda un PDF cerrado con su firma, su
        cédula y la hora, y ya no se puede cambiar.
      </p>
      <p className="mt-2 text-sm text-muted">
        Para firmar en el celular de la clínica, abre en él{' '}
        <Link href="/firmar" className="font-medium text-brand-700 underline underline-offset-2">
          {SITE.url.replace('https://', '')}/firmar
        </Link>
        .
      </p>

      {listo && (
        <p className="mt-6 flex items-start gap-2 rounded-2xl bg-leaf-100 px-5 py-4 text-sm text-leaf-700">
          <Check className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2.5} aria-hidden />
          Consentimiento firmado y guardado. Está abajo, y también en la ficha del paciente.
        </p>
      )}

      <section className="mt-8 rounded-3xl border border-line bg-surface p-6 sm:p-8">
        <FirmarConsentimiento
          key={vuelta}
          onFirmado={() => {
            setListo(true);
            setVuelta((n) => n + 1);
            void cargar();
          }}
        />
      </section>

      {/* ---- Los últimos, para dar una copia -------------------------- */}
      <section className="mt-12">
        <h2 className="font-display text-xl">Últimos firmados</h2>
        <p className="mt-1.5 text-sm text-muted">
          Los {ULTIMOS} más recientes. Los de un paciente concreto están en su ficha.
        </p>

        {error && (
          <p className="mt-4 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
        )}

        {cargando ? (
          <div className="flex items-center gap-3 py-10 text-muted">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Cargando…
          </div>
        ) : firmados.length === 0 ? (
          <p className="mt-4 rounded-2xl border border-dashed border-line bg-surface px-6 py-12 text-center text-sm text-muted">
            Todavía no hay consentimientos firmados.
          </p>
        ) : (
          <ul className="mt-5 space-y-3">
            {firmados.map((firma) => (
              <li
                key={firma.id}
                className="flex flex-wrap items-center gap-4 rounded-2xl border border-line bg-surface p-4"
              >
                <div className="min-w-0 flex-1">
                  {/*
                    El nombre del paciente lleva a su ficha: quien acaba de
                    hacerle firmar casi siempre va a seguir ahí —a abrirle una
                    ficha de control o a mirar sus citas—.
                  */}
                  <Link
                    href={`/admin/pacientes/${firma.patient.id}`}
                    className="font-medium text-brand-800 underline underline-offset-2"
                  >
                    {firma.patientName}
                  </Link>
                  <p className="mt-0.5 text-sm text-muted">
                    {firma.templateName}
                    <span className="ml-1.5 text-xs">v{firma.templateVersion}</span> ·{' '}
                    {formatDateShort(firma.signedAt)}
                    {firma.professionalName ? ` · atendió ${firma.professionalName}` : ''}
                  </p>
                </div>
                <a
                  href={firma.fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-outline shrink-0 px-3 py-1.5 text-xs"
                >
                  Abrir el PDF
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="mt-10 text-sm text-muted">
        El texto de los consentimientos se escribe y se corrige en{' '}
        <Link
          href="/admin/configuracion/consentimientos"
          className="text-brand-700 underline underline-offset-2"
        >
          Configuración
        </Link>
        .
      </p>
    </div>
  );
}
