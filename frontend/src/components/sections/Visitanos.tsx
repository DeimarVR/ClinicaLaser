import type { ReactNode } from 'react';
import { MapPin } from 'lucide-react';
import { Reveal } from '@/components/ui/Reveal';
import { SITE } from '@/lib/config';
import { formatPhone } from '@/lib/format';
import { lineasDelHorario } from '@/lib/horario';
import type { HorarioDelCentro } from '@/lib/api';
import type { Clinic } from '@/lib/types';

interface VisitanosProps {
  clinic: Clinic;
  horario: HorarioDelCentro | null;
}

/** Enlace a Google Maps. Es un enlace, no un mapa incrustado: la página no carga nada de terceros. */
export function enlaceAlMapa(clinic: Clinic): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    `${clinic.name} ${clinic.address}`,
  )}`;
}

/** Dirección, horario y contacto al final de la portada. */
export function Visitanos({ clinic, horario }: VisitanosProps) {
  const lineas = lineasDelHorario(horario);
  const mapa = enlaceAlMapa(clinic);

  const filas: Array<{ titulo: string; contenido: ReactNode }> = [
    { titulo: 'Dirección', contenido: clinic.address },
    ...(lineas.length
      ? [
          {
            titulo: 'Horario',
            contenido: (
              <span className="block space-y-1">
                {lineas.map((linea) => (
                  <span key={linea.dias} className="block">
                    {linea.dias}, {linea.horas}
                  </span>
                ))}
              </span>
            ),
          },
        ]
      : []),
    {
      titulo: 'WhatsApp',
      contenido: (
        <a href={clinic.whatsappLink} target="_blank" rel="noopener noreferrer" className="hover:text-brand-700">
          {formatPhone(clinic.whatsapp)}
        </a>
      ),
    },
    {
      titulo: 'Instagram',
      contenido: (
        <a href={SITE.instagramUrl} target="_blank" rel="noopener noreferrer" className="hover:text-brand-700">
          @{clinic.instagramUser || SITE.instagram}
        </a>
      ),
    },
  ];

  return (
    <section id="visitanos" className="shell grid items-start gap-10 py-24 sm:py-32 lg:grid-cols-[5fr_7fr] lg:gap-16">
      <Reveal>
        <h2 className="mb-9 text-[2.4rem] leading-[1.02] sm:text-5xl lg:text-[3.6rem]">Visítanos</h2>
        <dl>
          {filas.map((fila) => (
            <div
              key={fila.titulo}
              className="grid grid-cols-[6.5rem_1fr] gap-5 border-t border-line py-4 last:border-b sm:grid-cols-[7.5rem_1fr]"
            >
              <dt className="text-sm font-semibold leading-6 text-muted">{fila.titulo}</dt>
              <dd className="leading-6 text-ink">{fila.contenido}</dd>
            </div>
          ))}
        </dl>
      </Reveal>

      <Reveal variant="right">
        <a
          href={mapa}
          target="_blank"
          rel="noopener noreferrer"
          className="marca-tile-claro group flex aspect-[16/11] flex-col items-start justify-end rounded-[1.375rem] p-7 sm:p-9"
        >
          <span className="mb-auto grid h-14 w-14 place-items-center rounded-full bg-brand-700 text-white shadow-lift">
            <MapPin className="h-6 w-6" strokeWidth={1.8} aria-hidden />
          </span>
          <span className="font-display text-2xl font-medium tracking-tight text-ink">{clinic.address}</span>
          <span className="mt-4 rounded-full bg-surface px-5 py-2.5 text-sm font-semibold text-brand-700 transition-colors group-hover:bg-brand-700 group-hover:text-white">
            Cómo llegar en Google Maps
          </span>
        </a>
      </Reveal>
    </section>
  );
}
