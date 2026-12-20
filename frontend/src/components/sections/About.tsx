import Image from 'next/image';
import Link from 'next/link';
import { Reveal } from '@/components/ui/Reveal';
import { ESPECIALISTA, PLACEHOLDERS } from '@/lib/config';

interface AboutProps {
  /** Foto de la especialista o del equipo. */
  imageUrl?: string;
}

/**
 * Los colores de las etiquetas de cargo, en el orden de la marca.
 *
 * Se van turnando, así que la lista de cargos puede crecer o encogerse sin
 * tocar esto. Son los mismos tres tonos que usaba el bloque numerado que
 * estaba aquí antes: el color se queda en la sección aunque las tarjetas ya no.
 */
const TONOS = [
  'bg-brand-100 text-brand-700',
  'bg-leaf-100 text-leaf-700',
  'bg-accent-100 text-accent-700',
] as const;

/**
 * "Nosotros".
 *
 * Va sobre el mismo verde profundo que los tratamientos —la tarjeta crema se
 * recorta encima— para que las dos secciones se lean como un solo bloque
 * oscuro, igual que en la maqueta.
 *
 * La sección es la presentación de la especialista. El nombre hace de titular:
 * en una clínica, quién atiende es el dato que decide la cita, y repetir encima
 * una promesa de la marca solo le quitaba sitio.
 */
export function About({ imageUrl = PLACEHOLDERS.team }: AboutProps) {
  const usaMarcador = imageUrl === PLACEHOLDERS.team;
  const [primero, ...resto] = ESPECIALISTA.presentacion;

  return (
    <section id="nosotros" className="rounded-b-[3rem] bg-brand-900 pb-20 sm:pb-24">
      <div className="shell">
        {/*
          En pantalla grande la foto se queda pegada mientras se lee.

          La columna de texto es más alta que el retrato, y centrada dejaba un
          hueco vacío arriba y abajo. Estirar la foto tampoco servía: es
          vertical y al alargarla el recorte se come a quien sale en ella. Así
          conserva su encuadre y acompaña la lectura en vez de quedarse atrás.
        */}
        <div className="grid items-center gap-12 rounded-[2.25rem] bg-cream p-8 sm:p-12 lg:grid-cols-[1fr_1.1fr] lg:items-start lg:p-14">
          <Reveal variant="left" className="relative lg:sticky lg:top-28">
            <div
              aria-hidden
              className="absolute -right-4 -top-4 z-10 h-24 w-24 rounded-full bg-accent-400/30"
            />
            <div className="relative aspect-[6/5] w-full overflow-hidden rounded-[1.75rem] shadow-lift lg:aspect-[5/6]">
              <Image
                src={imageUrl}
                /* Vacío mientras sea el marcador: decorativa, no informativa. */
                alt={usaMarcador ? '' : 'Equipo de Clinilaser'}
                fill
                sizes="(min-width: 1024px) 38vw, 100vw"
                className="object-cover"
              />
            </div>
          </Reveal>

          <Reveal variant="right">
            <p className="eyebrow-accent mb-4">Sobre nosotros</p>

            <h2 className="text-balance text-[2rem] leading-[1.06] text-white sm:text-[2.6rem] lg:text-[2.9rem]">
              {ESPECIALISTA.nombre}
            </h2>

            {/*
              Los cargos, cada uno en su etiqueta.

              En una sola línea separada por puntos se leían como una frase
              larga y se partían por cualquier lado en el celular. Sueltas, cada
              título se lee entero y la fila se reacomoda sola.
            */}
            <ul className="mt-5 flex flex-wrap gap-2">
              {ESPECIALISTA.cargos.map((cargo, indice) => (
                <li
                  key={cargo}
                  className={`rounded-full px-3.5 py-1.5 font-display text-[0.95rem] font-semibold uppercase tracking-wide ${
                    TONOS[indice % TONOS.length]
                  }`}
                >
                  {cargo}
                </li>
              ))}
            </ul>

            {/*
              El primer párrafo entra más grande y en el color del texto
              principal; el resto queda en el tono secundario. Es lo que hace
              que el bloque se empiece a leer en vez de verse como un muro.
            */}
            <p className="mt-7 text-[1.12rem] leading-relaxed text-ink sm:text-[1.18rem]">
              {primero}
            </p>

            <div className="mt-4 space-y-4">
              {resto.map((parrafo) => (
                <p key={parrafo.slice(0, 32)} className="leading-relaxed text-muted">
                  {parrafo}
                </p>
              ))}
            </div>

            <Link href="/reservar" className="btn-primary mt-9 px-7 py-4 text-base">
              Conócenos en tu primera cita
            </Link>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
