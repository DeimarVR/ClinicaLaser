import Image from 'next/image';
import Link from 'next/link';
import { ArrowDownRight, Microscope, Sprout, Zap } from 'lucide-react';
import { Reveal } from '@/components/ui/Reveal';
import { CATEGORIAS_PORTADA } from '@/lib/config';
import { formatDuration } from '@/lib/format';
import type { Service } from '@/lib/types';

interface TreatmentsProps {
  services: Service[];
  whatsappLink: string;
}

const ICONOS = { sprout: Sprout, microscope: Microscope, zap: Zap } as const;

/**
 * Tratamientos.
 *
 * Arriba, las tres áreas de la clínica en tarjetas grandes (ver
 * `CATEGORIAS_PORTADA`). Debajo, todos los tratamientos que se cargan en el
 * panel, cada uno con su duración, su página y su botón para agendar.
 */
export function Treatments({ services, whatsappLink }: TreatmentsProps) {
  return (
    <section id="tratamientos" className="shell pb-24 sm:pb-32">
      <Reveal className="mb-10 flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
        <h2 className="text-[2.4rem] leading-[1.02] sm:text-5xl lg:text-[3.6rem]">Tratamientos</h2>
        <p className="max-w-[30em] leading-relaxed text-muted">
          Cada plan se arma después de la valoración, según el estado de tu cabello y de tu cuero
          cabelludo.
        </p>
      </Reveal>

      <div className="grid gap-6 md:grid-cols-3 lg:gap-7">
        {CATEGORIAS_PORTADA.map((categoria, index) => {
          const Icono = ICONOS[categoria.icono];
          return (
            <Reveal key={categoria.titulo} delay={index * 80}>
              <a href="#todos-los-tratamientos" className="group block">
                <div className="relative mb-5 aspect-[16/10] overflow-hidden rounded-[1.375rem] md:aspect-[4/5]">
                  {categoria.imagen ? (
                    <Image
                      src={categoria.imagen}
                      alt=""
                      fill
                      sizes="(min-width: 768px) 33vw, 100vw"
                      className="object-cover transition-transform duration-700 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="marca-tile-claro absolute inset-0">
                      <Icono
                        className="absolute left-7 top-7 h-9 w-9 text-brand-700"
                        strokeWidth={1.4}
                        aria-hidden
                      />
                    </div>
                  )}
                </div>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-[1.6rem] leading-tight">{categoria.titulo}</h3>
                    <p className="mt-2 leading-relaxed text-muted">{categoria.descripcion}</p>
                  </div>
                  <span className="circle-arrow group-hover:border-brand-700">
                    <ArrowDownRight className="h-4 w-4" strokeWidth={2} aria-hidden />
                  </span>
                </div>
              </a>
            </Reveal>
          );
        })}
      </div>

      <h3 id="todos-los-tratamientos" className="mb-5 mt-20 scroll-mt-28 text-[1.75rem] sm:mt-28">
        Todos los tratamientos
      </h3>

      {services.length === 0 ? (
        <div className="card flex flex-col gap-5 p-7 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-[40em] leading-relaxed text-muted">
            Pronto vas a ver aquí cada tratamiento con su duración. Mientras tanto, agenda tu
            valoración o escríbenos y te contamos.
          </p>
          <div className="flex shrink-0 flex-wrap gap-2.5">
            <Link href="/reservar" className="btn-primary">
              Agendar valoración
            </Link>
            <a href={whatsappLink} target="_blank" rel="noopener noreferrer" className="btn-outline">
              Escribir por WhatsApp
            </a>
          </div>
        </div>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {services.map((service) => (
            <li
              key={service.id}
              className="card-lift grid grid-cols-[1fr_auto] items-center gap-4 px-6 py-5 sm:grid-cols-[1fr_auto_auto]"
            >
              <div className="min-w-0">
                <Link
                  href={`/servicios/${service.slug}`}
                  className="font-display text-[1.2rem] font-medium leading-snug tracking-tight hover:text-brand-700"
                >
                  {service.name}
                </Link>
                {service.shortDesc && (
                  <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-muted">{service.shortDesc}</p>
                )}
              </div>
              <span className="hidden whitespace-nowrap rounded-full bg-brand-100 px-3 py-1.5 text-[0.8rem] font-medium text-muted sm:inline">
                {formatDuration(service.durationMin)}
              </span>
              <Link
                href={`/reservar?tratamiento=${service.slug}`}
                className="btn-outline px-4 py-2.5 text-sm"
                aria-label={`Agendar ${service.name}`}
              >
                Agendar
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
