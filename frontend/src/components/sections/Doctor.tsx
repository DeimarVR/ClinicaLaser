import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Reveal } from '@/components/ui/Reveal';
import { AREAS_DOCTOR, DOCTOR, RUTA_DOCTOR } from '@/lib/doctor';

/** Los tres primeros, seguidos en una frase: solo el primero con mayúscula. */
function primeros(nombres: readonly string[]): string {
  return nombres
    .slice(0, 3)
    .map((nombre, i) => (i === 0 ? nombre : nombre.charAt(0).toLowerCase() + nombre.slice(1)))
    .join(', ');
}

/**
 * El doctor en la portada: quién es, qué hace y cómo se le pide la valoración.
 * Va aparte de «Tratamientos» porque es otra consulta, con su propio WhatsApp.
 */
export function Doctor({ whatsappLink }: { whatsappLink: string }) {
  return (
    <section id="doctor" className="scroll-mt-20 bg-brand-900 py-20 text-on-deep sm:py-28">
      <div className="shell grid gap-14 lg:grid-cols-[1.05fr_1fr] lg:gap-20">
        <Reveal>
          <p className="eyebrow-deep mb-5">Medicina y cirugía estética</p>
          <h2 className="text-[2.4rem] leading-[1.04] text-white sm:text-5xl lg:text-[3.4rem]">{DOCTOR.nombre}</h2>
          <p className="mt-6 max-w-[32em] text-lg leading-relaxed">
            Todo empieza con una valoración: el doctor te revisa y te dice qué tratamiento te conviene. Cuesta{' '}
            {DOCTOR.valoracion} y se descuenta del valor de tu tratamiento.
          </p>
          <p className="mt-4 text-on-deep-muted">{DOCTOR.horario}</p>
          <div className="mt-9 flex flex-wrap gap-3">
            <a
              href={whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-on-dark px-7 py-3.5 text-base"
            >
              Pedir valoración por WhatsApp
            </a>
            <Link href={RUTA_DOCTOR} className="btn-line-light px-7 py-3.5 text-base">
              Ver sus tratamientos
            </Link>
          </div>
        </Reveal>

        <Reveal variant="right">
          <ul className="border-b border-white/15">
            {AREAS_DOCTOR.map((area) => (
              <li key={area.id} className="border-t border-white/15">
                <Link
                  href={`${RUTA_DOCTOR}#${area.id}`}
                  className="group flex items-center justify-between gap-6 py-6"
                >
                  <span>
                    <h3 className="text-xl text-white sm:text-2xl">{area.titulo}</h3>
                    <span className="mt-1.5 block leading-relaxed text-on-deep-muted">
                      {primeros(area.tratamientos)} y más
                    </span>
                  </span>
                  <ArrowRight
                    className="h-5 w-5 shrink-0 text-accent-300 transition-transform group-hover:translate-x-1"
                    strokeWidth={2}
                    aria-hidden
                  />
                </Link>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}
