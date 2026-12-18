import { Reveal } from '@/components/ui/Reveal';
import { Section } from '@/components/ui/Section';
import type { Testimonial } from '@/lib/types';

interface TestimonialsProps {
  testimonials: Testimonial[];
}

/** El borde inferior de cada tarjeta rota entre los tres colores de la marca. */
const EDGES = ['border-b-brand-400', 'border-b-leaf-400', 'border-b-accent-400'] as const;
const MARKS = ['text-brand-400', 'text-leaf-400', 'text-accent-400'] as const;

export function Testimonials({ testimonials }: TestimonialsProps) {
  if (testimonials.length === 0) return null;

  return (
    <Section
      id="testimonios"
      tone="tint"
      align="center"
      eyebrow="Testimonios"
      title="Lo que dicen nuestros pacientes"
    >
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {testimonials.map((item, index) => (
          <Reveal key={item.id} delay={index * 80}>
            <figure
              className={`flex h-full flex-col gap-4 rounded-3xl border-b-[5px] bg-surface p-7 shadow-soft transition-all duration-300 hover:-translate-y-2 hover:shadow-lift ${
                EDGES[index % EDGES.length]
              }`}
            >
              <span
                aria-hidden
                className={`font-display text-5xl font-bold leading-[0.4] ${MARKS[index % MARKS.length]}`}
              >
                “
              </span>
              <blockquote className="flex-1 leading-relaxed text-ink/85">{item.quote}</blockquote>
              <figcaption>
                <span className="block font-semibold">{item.authorName}</span>
                {item.city && <span className="block text-sm text-muted">{item.city}</span>}
              </figcaption>
            </figure>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}
