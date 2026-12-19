import Image from 'next/image';
import Link from 'next/link';
import { Reveal } from '@/components/ui/Reveal';
import { PLACEHOLDERS, PROCESS_STEPS } from '@/lib/config';

interface ProcessProps {
  /** Foto del consultorio o del especialista, subida desde el panel. */
  imageUrl?: string;
}

/**
 * "Cómo funciona": de la reserva al seguimiento. Los pasos van unidos por una
 * línea y numerados porque sí son una secuencia.
 */
export function Process({ imageUrl }: ProcessProps) {
  const conFoto = Boolean(imageUrl && imageUrl !== PLACEHOLDERS.team);

  return (
    <section id="como-funciona" className="scroll-mt-20 bg-brand-100 py-6 sm:py-10">
      <div className="shell grid items-center gap-10 lg:grid-cols-2 lg:gap-20">
        <Reveal variant="left">
          <div className="relative min-h-[20rem] overflow-hidden rounded-[1.375rem] sm:min-h-[26rem] lg:min-h-[38rem]">
            {conFoto ? (
              <Image
                src={imageUrl!}
                alt="Consultorio de Clinilaser en Pasto"
                fill
                sizes="(min-width: 1024px) 45vw, 100vw"
                className="object-cover"
              />
            ) : (
              <div className="marca-tile absolute inset-0" />
            )}
          </div>
        </Reveal>

        <Reveal variant="right" className="py-8 lg:py-12">
          <h2 className="text-[2.4rem] leading-[1.02] sm:text-5xl lg:text-[3.6rem]">Cómo funciona</h2>

          <ol className="relative mt-10 space-y-7 before:absolute before:bottom-6 before:left-[1.375rem] before:top-6 before:w-px before:bg-brand-300/70">
            {PROCESS_STEPS.map((step, index) => (
              <li key={step.title} className="relative grid grid-cols-[2.75rem_1fr] gap-5">
                <span
                  aria-hidden
                  className="grid h-11 w-11 place-items-center rounded-full border border-accent-500 bg-brand-100 font-display font-semibold text-accent-700"
                >
                  {index + 1}
                </span>
                <div className="pt-1">
                  <h3 className="text-[1.15rem] font-semibold tracking-tight">{step.title}</h3>
                  <p className="mt-1 leading-relaxed text-muted">{step.description}</p>
                </div>
              </li>
            ))}
          </ol>

          <Link href="/reservar" className="btn-primary mt-10 px-7 py-3.5 text-base">
            Agendar valoración
          </Link>
        </Reveal>
      </div>
    </section>
  );
}
