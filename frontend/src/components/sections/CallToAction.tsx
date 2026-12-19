import Link from 'next/link';
import { Reveal } from '@/components/ui/Reveal';

interface CallToActionProps {
  whatsappLink: string;
  /** Se conserva por compatibilidad; la dirección ahora va en "Visítanos". */
  address?: string;
}

/**
 * Franja para agendar: el azul del logo con los anillos del emblema detrás.
 * El texto encima va en blanco (9,18:1) y en #C9D8E7 (6,5:1).
 */
export function CallToAction({ whatsappLink }: CallToActionProps) {
  return (
    <section className="shell py-6 sm:py-10">
      <Reveal
        variant="scale"
        className="relative grid items-center gap-8 overflow-hidden rounded-[2rem] bg-brand-700 px-7 py-14 text-white sm:px-12 sm:py-20 lg:grid-cols-[1.2fr_1fr] lg:px-20"
      >
        <svg
          aria-hidden
          viewBox="0 0 620 620"
          fill="none"
          stroke="currentColor"
          className="pointer-events-none absolute -right-56 top-1/2 h-[38rem] w-[38rem] -translate-y-1/2 text-white/[0.13]"
        >
          <circle cx="310" cy="310" r="300" strokeWidth="2" />
          <circle cx="310" cy="310" r="236" strokeWidth="2" />
          <circle cx="310" cy="310" r="172" strokeWidth="2" />
          <circle cx="310" cy="310" r="108" strokeWidth="2" />
        </svg>

        <div className="relative">
          <h2 className="text-[2.4rem] leading-[1.02] text-white sm:text-5xl lg:text-[3.4rem]">
            Agenda tu valoración
          </h2>
          <p className="mt-4 max-w-[28em] text-lg leading-relaxed text-[#C9D8E7]">
            Eliges el día y la hora en línea y te confirmamos por WhatsApp.
          </p>
        </div>

        <div className="relative flex flex-wrap gap-3 lg:justify-end">
          <Link href="/reservar" className="btn-on-dark px-7 py-3.5 text-base">
            Agendar en línea
          </Link>
          <a
            href={whatsappLink}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-line-light px-7 py-3.5 text-base"
          >
            Escribir por WhatsApp
          </a>
        </div>
      </Reveal>
    </section>
  );
}
