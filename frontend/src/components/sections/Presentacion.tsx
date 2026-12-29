import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Reveal } from '@/components/ui/Reveal';

/**
 * Quiénes son, en una frase grande. La primera parte va en el color del texto
 * y el resto en el secundario: se lee de un vistazo y luego se completa.
 */
export function Presentacion() {
  return (
    <section id="nosotros" className="shell pb-20 pt-24 sm:pb-28 sm:pt-32">
      <Reveal>
        <span aria-hidden className="mb-8 block h-0.5 w-16 rounded-full bg-accent-500" />
        <p className="max-w-[24em] font-display text-[1.7rem] font-normal leading-[1.28] tracking-[-0.02em] sm:text-[2.1rem] lg:text-[2.5rem]">
          Clinilaser es un centro de salud capilar y medicina estética en Pasto.{' '}
          <span className="text-muted">
            Todo empieza con una valoración: el especialista revisa tu caso y te explica qué te
            conviene.
          </span>
        </p>
        <Link
          href="/#como-funciona"
          className="group mt-8 inline-flex items-center gap-3 font-semibold text-brand-700"
        >
          Conoce cómo trabajamos
          <span className="circle-arrow group-hover:border-brand-700">
            <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden />
          </span>
        </Link>
      </Reveal>
    </section>
  );
}
