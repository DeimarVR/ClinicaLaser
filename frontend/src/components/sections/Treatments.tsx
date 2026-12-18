import Link from 'next/link';
import { Reveal } from '@/components/ui/Reveal';
import { SPECIALTIES } from '@/lib/config';
import type { Service } from '@/lib/types';

interface TreatmentsProps {
  services: Service[];
}

/**
 * Clases por color de especialidad. Tailwind necesita el nombre completo en el
 * código, así que no se pueden construir con plantillas.
 */
const TONE = {
  brand: {
    edge: 'border-t-brand-400',
    pill: 'bg-brand-100 text-brand-700',
    arrow: 'text-brand-700',
    button: 'btn-primary',
  },
  accent: {
    edge: 'border-t-accent-500',
    pill: 'bg-accent-100 text-accent-700',
    arrow: 'text-accent-700',
    button: 'btn-accent',
  },
  leaf: {
    edge: 'border-t-leaf-400',
    pill: 'bg-leaf-100 text-leaf-700',
    arrow: 'text-leaf-700',
    button: 'btn-leaf',
  },
} as const;

const PRESENTACION_POR_DEFECTO = {
  kicker: 'Especialidad',
  description: 'Protocolos personalizados con diagnóstico previo.',
  tone: 'brand',
} as const;

/**
 * Catálogo agrupado por especialidad.
 *
 * Los tratamientos siguen viniendo de la API: aquí solo se agrupan por su
 * campo `category` y cada grupo se presenta con el color y la cabecera que le
 * corresponde. Añadir una categoría nueva en el panel crea una tarjeta más sin
 * tocar el código; si esa categoría no está descrita en `SPECIALTIES`, se pinta
 * con los valores por defecto en lugar de romper.
 */
export function Treatments({ services }: TreatmentsProps) {
  const porCategoria = new Map<string, Service[]>();
  for (const service of services) {
    const lista = porCategoria.get(service.category) ?? [];
    lista.push(service);
    porCategoria.set(service.category, lista);
  }

  // Si la API no responde, se muestran las especialidades descritas, sin lista.
  const categorias =
    porCategoria.size > 0
      ? [...porCategoria.entries()]
      : Object.keys(SPECIALTIES).map((nombre) => [nombre, [] as Service[]] as const);

  return (
    <section id="tratamientos" className="rounded-t-[3rem] bg-brand-900 py-20 sm:py-24">
      <div className="shell">
        <Reveal className="mb-12 block text-center sm:mb-14">
          <div>
          <p className="eyebrow-deep mb-4">Tratamientos</p>
          <h2 className="text-3xl text-white sm:text-4xl lg:text-[2.9rem]">
            {categorias.length > 1
              ? 'Dos especialidades, un mismo rigor médico'
              : 'Tratamientos con rigor médico'}
          </h2>
          </div>
        </Reveal>

        <div
          className={`grid gap-7 ${categorias.length > 1 ? 'lg:grid-cols-2' : 'mx-auto max-w-2xl'}`}
        >
          {categorias.map(([categoria, lista], index) => {
            const presentacion = SPECIALTIES[categoria] ?? {
              ...PRESENTACION_POR_DEFECTO,
              title: categoria,
            };
            const tono = TONE[presentacion.tone];

            return (
              <Reveal key={categoria} delay={index * 90}>
                <article
                  className={`flex h-full flex-col gap-4 rounded-[1.75rem] border-t-[6px] bg-surface p-8 transition-transform duration-300 hover:-translate-y-2 sm:p-9 ${tono.edge}`}
                >
                  <p
                    className={`self-start rounded-full px-4 py-1.5 text-[0.72rem] font-bold uppercase tracking-[0.08em] ${tono.pill}`}
                  >
                    {presentacion.kicker}
                  </p>
                  <h3 className="text-2xl sm:text-[2rem]">{presentacion.title}</h3>
                  <p className="leading-relaxed text-muted">{presentacion.description}</p>

                  {lista.length > 0 && (
                    <ul className="mt-1 flex-1 space-y-3">
                      {lista.map((service) => (
                        <li key={service.id} className="flex items-baseline gap-3">
                          <span aria-hidden className={`font-bold ${tono.arrow}`}>
                            →
                          </span>
                          <Link
                            href={`/servicios/${service.slug}`}
                            className="text-[0.98rem] underline-offset-4 hover:underline"
                          >
                            {service.name}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}

                  <Link href="/reservar" className={`${tono.button} mt-3 self-start`}>
                    Agendar valoración
                  </Link>
                </article>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}
