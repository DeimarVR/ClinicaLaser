import Image from 'next/image';
import Link from 'next/link';
import { Reveal } from '@/components/ui/Reveal';
import { DOCTOR, DOCTORA, RUTA_DOCTOR } from '@/lib/doctor';

interface MedicosProps {
  /** WhatsApp de la doctora: el de la clínica. */
  whatsappDoctora: string;
  whatsappDoctor: string;
}

/**
 * Los dos médicos en la portada, cada uno con su área y su forma de pedir cita:
 * lo de la doctora se agenda en línea; lo del doctor se pide por su WhatsApp.
 */
export function Medicos({ whatsappDoctora, whatsappDoctor }: MedicosProps) {
  const medicos = [
    {
      ...DOCTORA,
      texto: 'Rehabilitación, prevención y fortalecimiento del cabello, e implante capilar.',
      nota: 'Agenda tu valoración en línea o escríbenos.',
      whatsapp: whatsappDoctora,
      enlace: { href: '/reservar', texto: 'Agendar en línea' },
    },
    {
      ...DOCTOR,
      texto: `Cirugía estética, medicina estética, láser y tratamientos corporales. La valoración cuesta ${DOCTOR.valoracion} y se descuenta de tu tratamiento.`,
      nota: DOCTOR.horario,
      whatsapp: whatsappDoctor,
      enlace: { href: RUTA_DOCTOR, texto: 'Ver sus tratamientos' },
    },
  ];

  return (
    <section id="medicos" className="scroll-mt-20 bg-brand-900 py-20 text-on-deep sm:py-28">
      <div className="shell">
        <Reveal>
          <h2 className="text-[2.4rem] leading-[1.04] text-white sm:text-5xl lg:text-[3.6rem]">Nuestros médicos</h2>
        </Reveal>

        <div className="mt-12 grid gap-14 md:grid-cols-2 md:gap-10 lg:gap-16">
          {medicos.map((medico, index) => (
            <Reveal key={medico.nombre} delay={index * 80}>
              <article className="flex h-full flex-col">
                <div className="relative aspect-square w-full max-w-[24rem] overflow-hidden rounded-[1.375rem]">
                  {medico.foto ? (
                    <Image
                      src={medico.foto}
                      alt={medico.nombre}
                      fill
                      sizes="(min-width: 768px) 24rem, 100vw"
                      className="object-cover"
                    />
                  ) : (
                    // Sin foto todavía: el recuadro de la marca con el logo.
                    <div className="marca-tile absolute inset-0 grid place-items-center">
                      <Image src="/logo-claro.png" alt="" width={220} height={80} className="h-auto w-1/2" />
                    </div>
                  )}
                </div>
                <p className="eyebrow-deep mt-7">{medico.area}</p>
                <h3 className="mt-3 text-[1.75rem] leading-tight text-white sm:text-[2rem]">{medico.nombre}</h3>
                <p className="mt-4 max-w-[32em] text-lg leading-relaxed">{medico.texto}</p>
                <p className="mb-7 mt-2 text-on-deep-muted">{medico.nota}</p>
                <div className="mt-auto flex flex-wrap gap-3">
                  <a
                    href={medico.whatsapp}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Escribir por WhatsApp: ${medico.nombre}`}
                    className="btn-on-dark px-6 py-3"
                  >
                    Escribir por WhatsApp
                  </a>
                  <Link href={medico.enlace.href} className="btn-line-light px-6 py-3">
                    {medico.enlace.texto}
                  </Link>
                </div>
              </article>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
