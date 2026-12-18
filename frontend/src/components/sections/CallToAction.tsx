import Link from 'next/link';
import { MapPin } from 'lucide-react';
import { Reveal } from '@/components/ui/Reveal';

interface CallToActionProps {
  whatsappLink: string;
  address: string;
}

/**
 * Cierre de la portada.
 *
 * El degradado de la maqueta va del turquesa vivo al lima; con letra blanca
 * encima ese par se queda en 2,5:1, así que aquí se usa el mismo recorrido de
 * color dos pasos más abajo, donde el blanco llega a 5,2:1.
 */
export function CallToAction({ whatsappLink, address }: CallToActionProps) {
  return (
    <section className="pb-20 sm:pb-28">
      <div className="shell">
        <Reveal variant="scale" className="relative block overflow-hidden rounded-[2.25rem] bg-gradient-to-br from-brand-800 via-brand-700 to-leaf-700 px-6 py-16 text-center sm:px-12 sm:py-20">
          <div
            aria-hidden
            className="pointer-events-none absolute -right-12 -top-12 h-56 w-56 rounded-full bg-white/10"
          />
          <div
            aria-hidden
            className="pointer-events-none absolute -bottom-16 -left-10 h-64 w-64 rounded-full bg-accent-400/25"
          />

          <h2 className="relative text-balance text-3xl text-white sm:text-4xl lg:text-[3rem]">
            Da el primer paso hacia tu mejor versión
          </h2>
          <p className="relative mx-auto mt-4 max-w-[52ch] text-lg leading-relaxed text-white/90">
            Agenda tu valoración inicial y recibe un diagnóstico profesional con un plan diseñado
            para ti, con número de sesiones y tiempos claros.
          </p>

          <div className="relative mt-9 flex flex-wrap justify-center gap-3.5">
            <Link href="/reservar" className="btn-on-dark px-8 py-4 text-base">
              Reservar mi cita
            </Link>
            <a
              href={whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="btn border-2 border-white/70 px-7 py-4 text-base text-white hover:bg-white/10"
            >
              Escribir por WhatsApp
            </a>
          </div>

          <p className="relative mt-8 inline-flex items-center gap-2 text-sm text-white/80">
            <MapPin className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            {address}
          </p>
        </Reveal>
      </div>
    </section>
  );
}
