import Image from 'next/image';
import { ArrowUpRight, Play } from 'lucide-react';
import { Section } from '@/components/ui/Section';
import { Reveal } from '@/components/ui/Reveal';
import { CUENTAS_INSTAGRAM, PUBLICACIONES_INSTAGRAM } from '@/lib/instagram';

/** Publicaciones escogidas de las cuentas de los dos médicos (ver `lib/instagram.ts`). */
export function InstagramFeed() {
  return (
    <Section
      title="En Instagram"
      aside={
        <div className="flex flex-col gap-3 md:items-end">
          {CUENTAS_INSTAGRAM.map((cuenta) => (
            <a
              key={cuenta}
              href={`https://www.instagram.com/${cuenta}/`}
              target="_blank"
              rel="noopener noreferrer"
              className="group inline-flex items-center gap-3 font-semibold text-brand-700"
            >
              @{cuenta}
              <span className="circle-arrow group-hover:border-brand-700">
                <ArrowUpRight className="h-4 w-4" strokeWidth={2} aria-hidden />
              </span>
            </a>
          ))}
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-3 sm:gap-3.5 lg:grid-cols-4">
        {PUBLICACIONES_INSTAGRAM.map((post, index) => (
          <Reveal key={post.codigo} delay={index * 50}>
            <a
              href={`https://www.instagram.com/reel/${post.codigo}/`}
              target="_blank"
              rel="noopener noreferrer"
              className="group relative block aspect-[4/5] overflow-hidden rounded-[1.125rem] bg-brand-100"
            >
              <Image
                src={`/instagram/${post.codigo}.jpg`}
                alt={`${post.texto} (@${post.cuenta} en Instagram)`}
                fill
                sizes="(min-width: 1024px) 25vw, 50vw"
                className="object-cover transition-transform duration-500 group-hover:scale-105"
              />
              <span className="absolute bottom-3 right-3 grid h-7 w-7 place-items-center rounded-full bg-black/55 text-white">
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden />
              </span>
            </a>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}
