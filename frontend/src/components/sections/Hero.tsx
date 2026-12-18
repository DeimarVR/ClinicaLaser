import Image from 'next/image';
import Link from 'next/link';
import { HERO_STATS, PLACEHOLDERS } from '@/lib/config';

interface HeroProps {
  whatsappLink: string;
  /** Foto principal. Mientras no haya una real se usa el marcador de posición. */
  imageUrl?: string;
}

/** Color de cada cifra. Tailwind necesita la clase completa, no construida. */
const STAT_TONE = {
  brand: 'text-brand-600',
  leaf: 'text-leaf-700',
  accent: 'text-accent-700',
} as const;

/**
 * Portada.
 *
 * El botón principal lleva al asistente de reserva, no a WhatsApp: la
 * disponibilidad real vive ahí. WhatsApp queda como segunda vía, en el botón
 * flotante y en el cierre de la página.
 *
 * Las manchas del fondo son decorativas y quedan fuera del árbol de
 * accesibilidad; con "movimiento reducido" activado dejan de animarse.
 */
export function Hero({ whatsappLink, imageUrl = PLACEHOLDERS.hero }: HeroProps) {
  const usaMarcador = imageUrl === PLACEHOLDERS.hero;

  return (
    <section className="relative overflow-hidden pt-28 sm:pt-32">
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -left-24 -top-24 h-[22rem] w-[22rem] rounded-full bg-brand-400/[0.13] blur-[2px] animate-float-a" />
        <div className="absolute left-[42%] top-[38%] h-56 w-56 rounded-full bg-leaf-400/[0.16] blur-[2px] animate-float-b" />
        <div className="absolute -bottom-24 -right-16 h-[19rem] w-[19rem] rounded-full bg-accent-400/[0.14] blur-[2px] animate-float-c" />
      </div>

      <div className="shell relative grid items-center gap-14 pb-20 lg:grid-cols-[1.05fr_1fr] lg:pb-28">
        <div>
          <p className="mb-7 inline-flex items-center gap-2 rounded-full border-[1.5px] border-brand-200 bg-surface px-5 py-2 text-[0.8rem] font-bold uppercase tracking-[0.06em] text-brand-700 shadow-soft">
            <span aria-hidden className="h-2 w-2 rounded-full bg-accent-400" />
            Clínica clinilaser · Pasto
          </p>

          <h1 className="text-balance text-[2.9rem] font-bold leading-[1.02] sm:text-[3.6rem] lg:text-[4.25rem]">
            Recupera tu cabello.
            <br />
            Recupera tu confianza.
          </h1>

          <p className="mt-5 max-w-[46ch] text-lg leading-relaxed text-muted">
            Rehabilitación, prevención y fortalecimiento del cabello en Pasto. Tecnología láser,
            terapias avanzadas e implante capilar.
          </p>

          <div className="mt-9 flex flex-wrap gap-3.5">
            <Link href="/reservar" className="btn-primary px-8 py-4 text-base">
              Agenda tu valoración
            </Link>
            <a href="#tratamientos" className="btn-outline px-7 py-4 text-base">
              Ver tratamientos
            </a>
          </div>

          <p className="mt-4 text-sm text-muted">
            ¿Prefieres escribir primero?{' '}
            <a
              href={whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-brand-700 underline underline-offset-4 hover:text-brand-800"
            >
              Escríbenos por WhatsApp
            </a>
          </p>

          <dl className="mt-12 flex flex-wrap gap-x-10 gap-y-6">
            {HERO_STATS.map((stat) => (
              <div key={stat.label}>
                <dt className="sr-only">{stat.label}</dt>
                <dd>
                  <span
                    className={`block font-display text-[2.1rem] font-bold leading-none ${STAT_TONE[stat.tone]}`}
                  >
                    {stat.value}
                  </span>
                  <span className="mt-1 block max-w-[18ch] text-sm text-muted">{stat.label}</span>
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="relative">
          <div
            aria-hidden
            className="absolute -right-3 -top-3 h-28 w-28 rounded-full bg-leaf-400/25"
          />
          <div className="relative z-10 aspect-[7/8] w-full overflow-hidden rounded-[2rem] shadow-lift sm:aspect-[6/7] lg:aspect-auto lg:h-[32rem]">
            <Image
              src={imageUrl}
              /*
                Con el marcador puesto, el texto alternativo va VACÍO: la imagen
                es decorativa mientras no sea real, y el titular de al lado ya
                dice de qué va la sección. Antes describía el pendiente interno,
                que lo leen los lectores de pantalla, sale si la imagen falla y
                lo indexa Google.
              */
              alt={usaMarcador ? '' : 'Consultorio de Clinilaser en Pasto'}
              fill
              priority
              sizes="(min-width: 1024px) 40vw, 100vw"
              className="object-cover"
            />
          </div>
          <div className="absolute -bottom-5 -left-4 z-20 flex items-center gap-3 rounded-3xl bg-surface px-5 py-4 shadow-lift">
            <span
              aria-hidden
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-brand-100 text-lg font-bold text-brand-700"
            >
              ✓
            </span>
            <span>
              <span className="block text-[0.95rem] font-bold leading-tight">
                Atención médica certificada
              </span>
              <span className="block text-sm text-muted">Protocolos seguros y personalizados</span>
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
