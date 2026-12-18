'use client';

import { useCallback, useEffect, useState } from 'react';
import { FileSignature, Loader2 } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { formatDateShort } from '@/lib/format';
import {
  DialogoFirmarConsentimiento,
  type PacienteQueFirma,
} from '@/components/admin/FirmarConsentimiento';

/**
 * Los consentimientos de un paciente, dentro de su historia.
 *
 * Esta sección no existía, y su falta se notaba en las dos direcciones. Para
 * saber si alguien ya había firmado había que salir a la pantalla de
 * Consentimientos y recorrer la tabla de todo el centro buscando su nombre; y
 * para hacerle firmar había que ir a esa misma pantalla, encontrar la plantilla
 * y elegir al paciente otra vez en un buscador, teniendo su ficha abierta.
 *
 * Lo firmado es parte de la historia del paciente, igual que sus fichas de
 * control y sus citas. Aquí es donde se pregunta —«¿este ya firmó?»— y por eso
 * aquí es donde tiene que estar la respuesta y el botón.
 */

interface FirmaDelPaciente {
  id: string;
  templateName: string;
  templateVersion: number;
  signedAt: string;
  fileUrl: string;
  professionalName: string | null;
}

export function ConsentimientosDelPaciente({ paciente }: { paciente: PacienteQueFirma }) {
  const [items, setItems] = useState<FirmaDelPaciente[]>([]);
  const [cargando, setCargando] = useState(true);
  const [firmando, setFirmando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      const datos = await api.get<{ items: FirmaDelPaciente[] }>(
        `/api/consentimientos/firmas?patientId=${encodeURIComponent(paciente.id)}`,
      );
      setItems(datos.items);
      setError(null);
    } catch (caught) {
      // El botón de firmar sigue ahí, pero no se dice «sin consentimientos»:
      // haría creer que falta firmar uno que ya está firmado.
      setError(caught instanceof Error ? caught.message : 'error de conexión');
    } finally {
      setCargando(false);
    }
  }, [paciente.id]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  return (
    <section className="mt-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-display text-xl">Consentimientos</h2>
        <button type="button" onClick={() => setFirmando(true)} className="btn-primary text-sm">
          <FileSignature className="h-4 w-4" strokeWidth={2} aria-hidden />
          Firmar consentimiento
        </button>
      </div>

      {cargando ? (
        <div className="flex items-center gap-3 py-10 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando consentimientos…
        </div>
      ) : error ? (
        <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">
          No pudimos cargar los consentimientos firmados ({error}). Recarga la página antes de hacer
          firmar otro.
        </p>
      ) : items.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-line bg-surface px-6 py-14 text-center">
          <p className="font-display text-lg">Sin consentimientos firmados</p>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
            Antes del procedimiento, el paciente lee el documento y firma en la tablet. Queda un
            PDF cerrado que ya no se puede cambiar.
          </p>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {items.map((firma) => (
            <li
              key={firma.id}
              className="flex flex-wrap items-center gap-4 rounded-2xl border border-line bg-surface p-4"
            >
              <FileSignature
                className="h-5 w-5 shrink-0 text-brand-700"
                strokeWidth={1.8}
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {firma.templateName}
                  <span className="ml-2 text-xs font-normal text-muted">
                    v{firma.templateVersion}
                  </span>
                </p>
                <p className="mt-0.5 text-sm text-muted">
                  Firmado el {formatDateShort(firma.signedAt)}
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

      {firmando && (
        <DialogoFirmarConsentimiento
          paciente={paciente}
          onCerrar={() => setFirmando(false)}
          onFirmado={() => {
            setFirmando(false);
            /*
             * Se vuelve a pedir la lista en vez de añadir la firma a mano: el
             * PDF lo arma el servidor y su dirección sale de allí, así que una
             * fila inventada aquí tendría un enlace que no abre nada.
             */
            void cargar();
          }}
        />
      )}
    </section>
  );
}
