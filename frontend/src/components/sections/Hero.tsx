import Image from 'next/image';
import Link from 'next/link';
import { ReservaRapida } from '@/components/booking/ReservaRapida';
import { PLACEHOLDERS } from '@/lib/config';
import { DOCTOR, DOCTORA } from '@/lib/doctor';
import type { Service } from '@/lib/types';

interface HeroProps {
  whatsappLink: string;
  /** Foto principal subida desde el panel. Sin ella va el fondo azul de la marca. */
  imageUrl?: string;
  services: Service[];
}

/**
 * Portada.
 *
 * La frase a la izquierda, sobre la foto (o el azul de la marca mientras no
 * haya foto), y a la derecha la agenda en línea con los próximos días libres:
 * lo que más le sirve a quien llega es ver que puede agendar ya.
 *
 * En el celular la tarjeta baja debajo del texto y se monta sobre el borde
 * del fondo.
 */
export function Hero({ whatsappLink, imageUrl, services }: HeroProps) {
  const conFoto = Boolean(imageUrl && imageUrl !== PLACEHOLDERS.hero);

  return (
    <section className="relative">
      <div aria-hidden className="absolute inset-x-0 top-0 bottom-28 overflow-hidden lg:bottom-0">
        {conFoto ? (
          <>
            <Image src={imageUrl!} alt="" fill priority sizes="100vw" className="object-cover" />
            <div className="absolute inset-0 bg-gradient-to-r from-brand-900/85 via-brand-900/45 to-brand-900/15" />
          </>
        ) : (
          <div className="marca-tile absolute inset-0" />
        )}
      </div>

      <div className="shell relative grid gap-10 pb-0 pt-40 lg:min-h-[min(94vh,54rem)] lg:grid-cols-[1fr_auto] lg:items-end lg:gap-12 lg:pb-20 lg:pt-44">
        <div className="text-white">
          <h1 className="max-w-[12ch] text-[2.9rem] text-white leading-[0.98] tracking-[-0.035em] sm:text-7xl lg:text-[5.4rem]">
            Salud capilar y medicina estética en Pasto
          </h1>
          <p className="mt-6 max-w-[34em] text-lg leading-relaxed text-on-deep sm:text-[1.2rem]">
            Rehabilitación e implante capilar con la {DOCTORA.nombre}. Cirugía, medicina estética y láser
            con el {DOCTOR.nombre}.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/reservar" className="btn-on-dark px-7 py-3.5 text-base">
              Agendar valoración
            </Link>
            <a
              href={whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-line-light px-7 py-3.5 text-base"
            >
              Escribir por WhatsApp
            </a>
          </div>
        </div>

        <ReservaRapida
          services={services.map(({ id, slug, name, durationMin, featured }) => ({
            id,
            slug,
            name,
            durationMin,
            featured,
          }))}
          whatsappLink={whatsappLink}
        />
      </div>
    </section>
  );
}
