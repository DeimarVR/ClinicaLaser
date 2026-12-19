import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Section } from '@/components/ui/Section';
import { Reveal } from '@/components/ui/Reveal';
import { BeforeAfterSlider } from '@/components/ui/BeforeAfterSlider';
import type { CasoResultado } from '@/lib/config';

interface ResultsProps {
  cases: CasoResultado[];
  /** En la landing se muestran pocos; en /resultados van todos. */
  limit?: number;
  showHeader?: boolean;
}

export function Results({ cases, limit, showHeader = true }: ResultsProps) {
  const visible = limit ? cases.slice(0, limit) : cases;

  const body =
    visible.length === 0 ? (
      <div className="card px-8 py-16 text-center">
        <p className="font-display text-xl font-medium text-ink">Estamos preparando esta galería</p>
        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-muted">
          Solo publicamos casos de pacientes que firmaron su autorización. Mientras tanto, puedes
          ver avances reales en nuestro Instagram o pedirnos casos parecidos al tuyo por WhatsApp.
        </p>
      </div>
    ) : (
      <div className="grid gap-6 sm:grid-cols-2">
        {visible.map((item, index) => (
          <Reveal key={item.id} delay={index * 70} className="h-full">
            <figure className="group flex h-full flex-col">
              <BeforeAfterSlider
                beforeUrl={item.beforeUrl}
                afterUrl={item.afterUrl}
                beforeAlt={item.beforeAlt ?? 'Antes del tratamiento'}
                afterAlt={item.afterAlt ?? 'Después del tratamiento'}
              />
              <figcaption className="pt-4">
                <div className="flex items-start justify-between gap-4">
                  <h3 className="text-[1.35rem] leading-snug">{item.title}</h3>
                  {item.service && (
                    <span className="mt-0.5 shrink-0 rounded-full bg-brand-100 px-3 py-1 text-xs font-medium text-brand-700">
                      {item.service.name}
                    </span>
                  )}
                </div>
                {item.description && (
                  <p className="mt-2 text-sm leading-relaxed text-muted">{item.description}</p>
                )}
                <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                  {item.sessionsCount && <span>{item.sessionsCount} sesiones</span>}
                  {item.durationLabel && <span>· {item.durationLabel}</span>}
                </p>
              </figcaption>
            </figure>
          </Reveal>
        ))}
      </div>
    );

  if (!showHeader) return <>{body}</>;

  return (
    <Section
      id="resultados"
      title="Resultados"
      intro="Misma persona, mismo ángulo, misma luz. Arrastra el control para comparar. Publicados con autorización."
      aside={
        <Link href="/resultados" className="group inline-flex items-center gap-3 font-semibold text-brand-700">
          Ver todos
          <span className="circle-arrow group-hover:border-brand-700">
            <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden />
          </span>
        </Link>
      }
    >
      {body}
    </Section>
  );
}
