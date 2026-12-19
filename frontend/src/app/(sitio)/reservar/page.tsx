import type { Metadata } from 'next';
import { compartir } from '@/lib/seo';
import { BookingWizard } from '@/components/booking/BookingWizard';
import { getClinic, getServices } from '@/lib/api';

const TITULO = 'Reservar cita';
const DESCRIPCION =
  'Agenda tu valoración capilar o tu sesión de tratamiento en Clinilaser Pasto. Elige día y hora en línea.';

export const metadata: Metadata = {
  title: TITULO,
  description: DESCRIPCION,
  alternates: { canonical: '/reservar' },
  openGraph: compartir('/reservar', { title: `${TITULO} · Clinilaser`, description: DESCRIPCION }),
};

/** La disponibilidad cambia a cada minuto: esta página nunca se cachea. */
export const dynamic = 'force-dynamic';

export default async function ReservarPage({
  searchParams,
}: {
  searchParams: { tratamiento?: string; fecha?: string; hora?: string };
}) {
  const [services, clinic] = await Promise.all([getServices(), getClinic()]);

  return (
    <div className="pb-24 pt-32 sm:pt-40">
      <div className="shell">
        <div className="mx-auto mb-14 max-w-2xl text-center">
          <p className="eyebrow mb-5 justify-center">Agenda en línea</p>
          <h1 className="text-4xl leading-tight sm:text-5xl">Reserva tu cita</h1>
          <p className="mt-5 text-lg leading-relaxed text-muted">
            Elige tratamiento, día y hora. Los horarios que ves son los que están realmente libres
            en la agenda del centro.
          </p>
        </div>

        {services.length === 0 ? (
          <div className="mx-auto max-w-lg rounded-3xl border border-line bg-surface p-10 text-center">
            <p className="font-display text-xl">La agenda en línea no está disponible</p>
            <p className="mt-3 text-sm leading-relaxed text-muted">
              Escríbenos por WhatsApp y coordinamos tu cita de una vez.
            </p>
            <a
              href={clinic.whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary mt-7"
            >
              Agendar por WhatsApp
            </a>
          </div>
        ) : (
          <BookingWizard
            services={services}
            whatsappLink={clinic.whatsappLink}
            initialServiceSlug={searchParams.tratamiento}
            initialDate={/^\d{4}-\d{2}-\d{2}$/.test(searchParams.fecha ?? '') ? searchParams.fecha : undefined}
            initialSlot={searchParams.hora}
          />
        )}
      </div>
    </div>
  );
}
