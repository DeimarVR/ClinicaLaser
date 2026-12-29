import Image from 'next/image';
import Link from 'next/link';
import { ArrowDownRight, ArrowRight, Microscope, Sprout, Zap } from 'lucide-react';
import { Reveal } from '@/components/ui/Reveal';
import { CATEGORIAS_PORTADA } from '@/lib/config';
import { AREAS_DOCTOR, DOCTOR, DOCTORA, RUTA_DOCTOR } from '@/lib/doctor';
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
 * Primero lo de la doctora: las tres áreas capilares en tarjetas grandes (ver
 * `CATEGORIAS_PORTADA`) y los tratamientos publicados en el panel, cada uno con
 * su duración, su página y su botón para agendar. Después lo del doctor, que
 * no se agenda en línea: cada área lleva a su página.
 */
export function Treatments({ services, whatsappLink }: TreatmentsProps) {
  return (
    <section id="tratamientos" className="shell pb-24 sm:pb-32">
      <Reveal className="mb-10 flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
        <h2 className="text-[2.4rem] leading-[1.02] sm:text-5xl lg:text-[3.6rem]">Tratamientos</h2>
        <p className="max-w-[30em] leading-relaxed text-muted">
          Salud capilar y medicina estética en un mismo lugar. Cada plan se arma después de la
          valoración.
        </p>
      </Reveal>

      <Area titulo={DOCTORA.area} medico={DOCTORA.nombre} />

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
                    <h4 className="text-[1.6rem] leading-tight">{categoria.titulo}</h4>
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

      <h4 id="todos-los-tratamientos" className="mb-5 mt-14 scroll-mt-28 text-[1.4rem]">
        Agenda en línea
      </h4>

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

      <div className="mt-20 sm:mt-28">
        <Area titulo={DOCTOR.area} medico={DOCTOR.nombre} />
        <ul className="grid gap-3 md:grid-cols-2">
          {AREAS_DOCTOR.map((area) => (
            <li key={area.id}>
              <Link
                href={`${RUTA_DOCTOR}#${area.id}`}
                className="card-lift group flex h-full items-center justify-between gap-6 px-6 py-6"
              >
                <span>
                  <h4 className="text-[1.35rem] leading-tight">{area.titulo}</h4>
                  <span className="mt-2 block leading-relaxed text-muted">
                    {primeros(area.tratamientos)} y más
                  </span>
                </span>
                <span className="circle-arrow shrink-0 group-hover:border-brand-700">
                  <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** El título de cada mitad: el área y quién la atiende. */
function Area({ titulo, medico }: { titulo: string; medico: string }) {
  return (
    <div className="mb-7 flex flex-col gap-1 border-t border-line pt-6 sm:flex-row sm:items-baseline sm:justify-between">
      <h3 className="text-[1.75rem] leading-tight sm:text-[2rem]">{titulo}</h3>
      <p className="font-semibold text-brand-700">{medico}</p>
    </div>
  );
}

/** Los tres primeros, seguidos en una frase: solo el primero con mayúscula. */
function primeros(nombres: readonly string[]): string {
  return nombres
    .slice(0, 3)
    .map((nombre, i) => (i === 0 ? nombre : nombre.charAt(0).toLowerCase() + nombre.slice(1)))
    .join(', ');
}
