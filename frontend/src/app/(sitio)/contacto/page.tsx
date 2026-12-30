import type { Metadata } from 'next';
import { compartir } from '@/lib/seo';
import Link from 'next/link';
import { Clock, MapPin, MessageCircle } from 'lucide-react';
import { SocialList } from '@/components/site/SocialLinks';
import { ContactForm } from '@/components/site/ContactForm';
import { getClinic, getHorario } from '@/lib/api';
import { formatPhone } from '@/lib/format';
import { horarioDeLaWeb } from '@/lib/horario';
import { enlaceAlMapa } from '@/components/sections/Visitanos';

/* El aviso del cierre deja de salir solo. */
export const revalidate = 3600;

const TITULO = 'Contacto';
const DESCRIPCION =
  'Escríbenos o visítanos en Pasto. Horarios, ubicación y WhatsApp de Clinilaser, centro de rehabilitación e implante capilar.';

export const metadata: Metadata = {
  title: TITULO,
  description: DESCRIPCION,
  alternates: { canonical: '/contacto' },
  openGraph: compartir('/contacto', { title: `${TITULO} · Clinilaser`, description: DESCRIPCION }),
};

export default async function ContactoPage() {
  const [clinic, horario] = await Promise.all([getClinic(), getHorario()]);
  const lineas = horarioDeLaWeb(horario);

  return (
    <div className="pb-24 pt-32 sm:pt-40">
      <div className="shell">
        <div className="max-w-2xl">
          <p className="eyebrow mb-5">Hablemos</p>
          <h1 className="text-4xl leading-tight sm:text-5xl">Estamos a un mensaje</h1>
          <p className="mt-5 text-lg leading-relaxed text-muted">
            Resolvemos dudas antes de que agendes. Escríbenos por WhatsApp para una respuesta rápida
            o déjanos tu consulta por el formulario.
          </p>
        </div>

        <div className="mt-14 grid gap-10 lg:grid-cols-[1fr_1.2fr] lg:gap-16">
          <div className="space-y-8">
            <a
              href={clinic.whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-center gap-5 rounded-[1.375rem] bg-brand-700 p-7 text-white transition-colors hover:bg-brand-800"
            >
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#25D366] text-white">
                <MessageCircle className="h-6 w-6" strokeWidth={1.8} aria-hidden />
              </span>
              <span>
                <span className="block font-display text-lg">WhatsApp</span>
                <span className="mt-1 block text-sm text-[#C9D8E7]">
                  {formatPhone(clinic.whatsapp)}
                </span>
              </span>
            </a>

            <div className="card p-7">
              <h2 className="flex items-center gap-2.5 font-display text-lg">
                <MapPin className="h-4 w-4 text-brand-600" strokeWidth={1.8} aria-hidden />
                Dónde estamos
              </h2>
              <p className="mt-3 leading-relaxed text-muted">{clinic.address}</p>
              <a
                href={enlaceAlMapa(clinic)}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-block text-sm font-medium text-brand-700 underline underline-offset-4"
              >
                Abrir en Google Maps
              </a>
            </div>

            {lineas.length > 0 && (
              <div className="card p-7">
                <h2 className="flex items-center gap-2.5 font-display text-lg">
                  <Clock className="h-4 w-4 text-brand-600" strokeWidth={1.8} aria-hidden />
                  Horario de atención
                </h2>
                <dl className="mt-4 space-y-3 text-sm">
                  {lineas.map((linea) => (
                    <div key={linea.dias}>
                      <dt className="font-medium text-ink">{linea.dias}</dt>
                      <dd className="mt-0.5 text-muted">{linea.horas}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}

            <div className="card p-7">
              <h2 className="font-display text-lg">Síguenos</h2>
              <p className="mb-4 mt-1 text-sm text-muted">
                Casos, consejos de cuidado y el día a día del centro.
              </p>
              <SocialList whatsappLink={clinic.whatsappLink} />
            </div>
          </div>

          <div>
            <ContactForm whatsappLink={clinic.whatsappLink} />
            <p className="mt-6 text-center text-sm text-muted">
              ¿Prefieres agendar de una vez?{' '}
              <Link href="/reservar" className="font-medium text-brand-700 underline underline-offset-4">
                Reserva tu cita en línea
              </Link>
              .
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
