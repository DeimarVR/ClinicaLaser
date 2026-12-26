'use client';

import { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { AuthGuard } from '@/components/admin/AuthGuard';
import { FirmarConsentimiento } from '@/components/admin/FirmarConsentimiento';
import { Logo } from '@/components/site/Logo';

/**
 * EL CELULAR DE LAS FIRMAS (26/12): `/firmar`, una dirección que se escribe de
 * memoria y se deja en la pantalla de inicio del celular de la clínica.
 *
 * Es el MISMO formulario del panel, sin el menú ni la lista de lo que firmaron
 * los demás: el celular queda en la mano del paciente. Pide la sesión de
 * siempre, porque para firmar hay que buscar la ficha del paciente.
 */
export default function FirmarEnElCelularPage() {
  const [firmado, setFirmado] = useState(false);

  return (
    <AuthGuard volver="/firmar">
      {() => (
        <main className="mx-auto min-h-screen max-w-2xl px-4 py-6 sm:py-10">
          <div className="flex justify-center">
            <Logo height={44} />
          </div>

          {firmado ? (
            <div className="mt-16 text-center" role="status">
              <CheckCircle2 className="mx-auto h-14 w-14 text-leaf-700" strokeWidth={1.5} aria-hidden />
              <h1 className="mt-5 text-3xl">¡Listo, gracias!</h1>
              <p className="mt-2 text-muted">El consentimiento quedó firmado. Ya puede devolver el celular.</p>
              <button type="button" onClick={() => setFirmado(false)} className="btn-outline mt-10">
                Firmar otro
              </button>
            </div>
          ) : (
            <>
              <h1 className="mt-6 text-center text-2xl">Firmar consentimiento</h1>
              <section className="mt-6 rounded-3xl border border-line bg-surface p-5 sm:p-8">
                <FirmarConsentimiento
                  onFirmado={() => {
                    setFirmado(true);
                    window.scrollTo(0, 0);
                  }}
                />
              </section>
            </>
          )}
        </main>
      )}
    </AuthGuard>
  );
}
