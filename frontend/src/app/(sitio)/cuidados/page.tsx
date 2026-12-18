import type { Metadata } from 'next';
import { Check, Info, MessageCircle, X } from 'lucide-react';
import { compartir } from '@/lib/seo';
import { getClinic } from '@/lib/api';
import {
  PROTOCOLOS_DE_CUIDADO,
  hayCuidadosPublicados,
  partesConNegrita,
  type BloqueDeCuidado,
  type ItemDeCuidado,
  type ProtocoloDeCuidado,
} from '@/lib/cuidados';

const TITULO = 'Cuidados después de tu tratamiento';
const DESCRIPCION =
  'Qué es normal, qué hacer en casa y qué evitar después de tu tratamiento capilar en Clinilaser Pasto.';

export const metadata: Metadata = {
  title: TITULO,
  description: DESCRIPCION,
  alternates: { canonical: '/cuidados' },
  // Sin hojas de cuidados publicadas la página está vacía: que Google no la indexe todavía.
  ...(hayCuidadosPublicados() ? {} : { robots: { index: false, follow: true } }),
  openGraph: compartir('/cuidados', { title: `${TITULO} · Clinilaser`, description: DESCRIPCION }),
};

export const revalidate = 3600;

const ZONAS = [
  { zona: 'capilar', titulo: 'Capilares' },
  { zona: 'facial', titulo: 'Faciales' },
] as const;

/**
 * LOS CUIDADOS EN CASA (10/11): las hojas de recomendaciones que el centro
 * entrega después de cada tratamiento, ordenadas para leerlas en el celular.
 * Arriba, los tratamientos para saltar al suyo; en cada uno, qué es normal,
 * qué hacer y qué evitar. El contenido está en `lib/cuidados.ts`.
 */
export default async function CuidadosPage() {
  const clinic = await getClinic();

  return (
    <>
      <section className="pt-32 sm:pt-40">
        <div className="shell">
          <div className="max-w-3xl">
            <p className="eyebrow mb-5">Después de tu tratamiento</p>
            <h1 className="text-4xl leading-tight sm:text-5xl lg:text-6xl">Cuidados en casa</h1>
            <p className="mt-6 text-lg leading-relaxed text-muted">
              {hayCuidadosPublicados()
                ? 'Lo que hagas los primeros días cuenta tanto como el tratamiento. Busca el tuyo y revisa qué es normal, qué hacer en casa y qué evitar.'
                : 'Pronto vas a encontrar aquí los cuidados de cada tratamiento. Mientras tanto, escríbenos por WhatsApp y te contamos los del tuyo.'}
            </p>
          </div>

          <nav aria-label="Escoge tu tratamiento" className="mt-10 grid gap-6 sm:grid-cols-2">
            {ZONAS.map(({ zona, titulo }) => (
              <div key={zona}>
                <p className="mb-3 font-display text-sm uppercase tracking-[0.16em] text-muted">{titulo}</p>
                <ul className="flex flex-wrap gap-2.5">
                  {PROTOCOLOS_DE_CUIDADO.filter((p) => p.zona === zona).map((p) => (
                    <li key={p.id}>
                      <a
                        href={`#${p.id}`}
                        className="inline-flex min-h-11 items-center rounded-full border border-brand-200 bg-surface px-4 text-sm font-medium text-brand-900 transition-colors hover:border-brand-400 hover:bg-brand-50"
                      >
                        {p.nombre}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
      </section>

      <section className="py-14 sm:py-20">
        <div className="shell space-y-8 sm:space-y-10">
          {PROTOCOLOS_DE_CUIDADO.map((p) => (
            <Protocolo key={p.id} protocolo={p} />
          ))}
        </div>
      </section>

      <div className="shell pb-20 sm:pb-28">
        <div className="rounded-3xl bg-brand-50 px-6 py-10 text-center sm:px-8">
          <p className="font-display text-xl text-brand-900">¿Tienes una duda sobre tus cuidados?</p>
          <p className="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-brand-800/80">
            Cada caso es distinto. Si algo no se ve como lo describimos aquí, escríbenos y te
            orientamos.
          </p>
          <a
            href={clinic.whatsappLink}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-primary mt-7 inline-flex"
          >
            <MessageCircle className="h-4 w-4" strokeWidth={2} aria-hidden />
            Escribir por WhatsApp
          </a>
        </div>
      </div>
    </>
  );
}

function Protocolo({ protocolo: p }: { protocolo: ProtocoloDeCuidado }) {
  return (
    <article
      id={p.id}
      aria-labelledby={`${p.id}-titulo`}
      className="scroll-mt-28 rounded-[2rem] bg-surface p-5 shadow-soft sm:p-10"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-display text-xs uppercase tracking-[0.16em] text-brand-700">
            {p.zona === 'capilar' ? 'Capilar' : 'Facial'}
          </p>
          <h2 id={`${p.id}-titulo`} className="mt-1 text-2xl leading-tight sm:text-3xl">
            {p.nombre}
          </h2>
        </div>
        {p.plazo && (
          <span className="shrink-0 rounded-full bg-accent-100 px-3 py-1 text-xs font-semibold text-accent-700">
            {p.plazo}
          </span>
        )}
      </header>

      {p.aviso && <p className="mt-4 text-sm font-medium leading-relaxed text-brand-800">{p.aviso}</p>}

      <div className="mt-6 flex gap-3 rounded-2xl bg-brand-50 px-5 py-4">
        <Info className="mt-0.5 h-5 w-5 shrink-0 text-brand-700" strokeWidth={1.8} aria-hidden />
        <div>
          <p className="text-sm font-semibold text-brand-900">¿Qué es normal?</p>
          <p className="mt-1 text-sm leading-relaxed text-brand-900/85">
            <ConNegrita texto={p.normal} />
          </p>
        </div>
      </div>

      <div className={`mt-6 grid gap-6 ${p.bloques.length > 1 ? 'lg:grid-cols-2' : ''}`}>
        {p.bloques.map((b, i) => (
          <Bloque key={i} bloque={b} ancho={p.bloques.length > 1 && p.bloques.length % 2 === 1 && i === p.bloques.length - 1} />
        ))}
      </div>
    </article>
  );
}

/** `ancho`: el último de un número impar de bloques ocupa las dos columnas, sin hueco al lado. */
function Bloque({ bloque: b, ancho = false }: { bloque: BloqueDeCuidado; ancho?: boolean }) {
  const evitar = b.tipo === 'evitar';
  return (
    <section
      className={`rounded-2xl border p-4 sm:p-6 ${
        evitar ? 'border-accent-300/70 bg-accent-100/50' : 'border-leaf-300/70 bg-leaf-100/50'
      } ${b.tipo === 'pasos' || ancho ? 'lg:col-span-2' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-lg">{b.titulo}</h3>
        {b.plazo && <span className="text-xs font-semibold text-muted">{b.plazo}</span>}
      </div>
      {b.intro && <p className="mt-2 text-sm text-muted">{b.intro}</p>}

      {b.tipo === 'pasos' ? (
        <ol className="mt-4 grid gap-3 sm:grid-cols-3">
          {b.items.map((item, i) => (
            <li key={i} className="flex items-center gap-3 rounded-xl bg-surface px-4 py-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-leaf-600 font-display text-lg text-white">
                5
              </span>
              <span className="text-sm font-medium">{typeof item === 'string' ? item : item.texto}</span>
            </li>
          ))}
        </ol>
      ) : (
        <ul className="mt-4 space-y-3">
          {b.items.map((item, i) => (
            <Punto key={i} item={item} evitar={evitar} />
          ))}
        </ul>
      )}

      {b.nota && <p className="mt-4 text-sm leading-relaxed text-muted">{b.nota}</p>}
    </section>
  );
}

function Punto({ item, evitar }: { item: string | ItemDeCuidado; evitar: boolean }) {
  const { texto, sub } = typeof item === 'string' ? { texto: item, sub: undefined } : item;
  const Icono = evitar ? X : Check;
  return (
    <li className="flex gap-3">
      <span
        className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full ${
          evitar ? 'bg-accent-500 text-white' : 'bg-leaf-600 text-white'
        }`}
        aria-hidden
      >
        <Icono className="h-3 w-3" strokeWidth={3} />
      </span>
      <div className="text-sm leading-relaxed">
        <span className="sr-only">{evitar ? 'Evita: ' : ''}</span>
        <ConNegrita texto={texto} />
        {sub && (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-ink/80">
            {sub.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function ConNegrita({ texto }: { texto: string }) {
  return (
    <>
      {partesConNegrita(texto).map((parte, i) =>
        parte.negrita ? (
          <strong key={i} className="font-semibold">
            {parte.texto}
          </strong>
        ) : (
          <span key={i}>{parte.texto}</span>
        ),
      )}
    </>
  );
}
