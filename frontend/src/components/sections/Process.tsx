import { Section } from '@/components/ui/Section';
import { Reveal } from '@/components/ui/Reveal';
import { PROCESS_STEPS } from '@/lib/config';

/** Los cuatro pasos del método, en una línea de tiempo vertical. */
export function Process() {
  return (
    <Section
      id="proceso"
      className="relative overflow-hidden"
      eyebrow="Cómo trabajamos"
      title="Un método, cuatro etapas"
      intro={
        <span className="text-muted">
          El orden importa. Saltarse el diagnóstico es la razón número uno por la que un tratamiento
          capilar no funciona.
        </span>
      }
    >
      <ol className="relative space-y-px">
        {PROCESS_STEPS.map((step, index) => (
          <Reveal key={step.number} delay={index * 90}>
            <li className="group grid gap-6 border-t border-line py-9 transition-colors hover:bg-brand-50/60 md:grid-cols-[6rem_1fr_10rem] md:items-start md:gap-10 md:px-6">
              <span className="font-display text-4xl font-bold text-brand-600 transition-colors group-hover:text-accent-700">
                {step.number}
              </span>
              <div>
                <h3 className="font-display text-2xl">{step.title}</h3>
                <p className="mt-3 max-w-xl leading-relaxed text-muted">{step.description}</p>
              </div>
              <span className="inline-flex h-fit items-center rounded-full border border-line px-4 py-1.5 text-xs uppercase tracking-wider text-muted md:justify-self-end">
                {step.duration}
              </span>
            </li>
          </Reveal>
        ))}
      </ol>
    </Section>
  );
}
