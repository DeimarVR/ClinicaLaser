import Link from 'next/link';
import { MapPin, MessageCircle, Clock } from 'lucide-react';
import { Logo } from './Logo';
import { SocialLinks } from './SocialLinks';
import { LEGAL, SITE, legalCompleto } from '@/lib/config';
import { formatPhone } from '@/lib/format';
import type { Clinic, Service } from '@/lib/types';
import { hayCuidadosPublicados } from '@/lib/cuidados';

interface FooterProps {
  clinic: Clinic;
  services: Service[];
}

const SCHEDULE = [
  { days: 'Lunes a viernes', hours: '3:30 – 8:30 p. m.' },
  { days: 'Sábados', hours: '8:00 a. m. – 8:00 p. m.' },
  { days: 'Domingos', hours: '7:00 a. m. – 12:00 m.' },
];

export function Footer({ clinic, services }: FooterProps) {
  const year = new Date().getFullYear();

  return (
    <footer className="grain relative overflow-hidden bg-brand-900 text-brand-100">
      <div className="shell relative z-10 py-20">
        <div className="grid gap-12 lg:grid-cols-[1.4fr_1fr_1fr_1.2fr]">
          <div>
            <Logo variant="light" height={56} />
            <p className="mt-6 max-w-xs text-sm leading-relaxed text-brand-200">
              Rehabilitación e implante capilar en Pasto. Tecnología láser, terapias avanzadas y
              resultados reales.
            </p>
            <SocialLinks className="mt-7" tone="dark" whatsappLink={clinic.whatsappLink} />
          </div>

          <nav aria-labelledby="footer-tratamientos">
            <h2
              id="footer-tratamientos"
              className="font-display text-sm uppercase tracking-[0.16em] text-accent-300"
            >
              Tratamientos
            </h2>
            <ul className="mt-5 space-y-3 text-sm">
              {services.slice(0, 6).map((service) => (
                <li key={service.id}>
                  <Link
                    href={`/servicios/${service.slug}`}
                    className="text-brand-200 transition-colors hover:text-white"
                  >
                    {service.name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <nav aria-labelledby="footer-navegacion">
            <h2
              id="footer-navegacion"
              className="font-display text-sm uppercase tracking-[0.16em] text-accent-300"
            >
              El centro
            </h2>
            <ul className="mt-5 space-y-3 text-sm">
              <li>
                <Link href="/resultados" className="text-brand-200 transition-colors hover:text-white">
                  Antes y después
                </Link>
              </li>
              {hayCuidadosPublicados() && (
                <li>
                  <Link href="/cuidados" className="text-brand-200 transition-colors hover:text-white">
                    Cuidados en casa
                  </Link>
                </li>
              )}
              <li>
                <Link href="/reservar" className="text-brand-200 transition-colors hover:text-white">
                  Reservar cita
                </Link>
              </li>
              <li>
                <Link href="/contacto" className="text-brand-200 transition-colors hover:text-white">
                  Contacto
                </Link>
              </li>
              <li>
                <Link
                  href="/politica-de-datos"
                  className="text-brand-200 transition-colors hover:text-white"
                >
                  Tratamiento de datos
                </Link>
              </li>
              <li>
                <Link href="/terminos" className="text-brand-200 transition-colors hover:text-white">
                  Términos y condiciones
                </Link>
              </li>
              <li>
                <Link href="/cookies" className="text-brand-200 transition-colors hover:text-white">
                  Política de cookies
                </Link>
              </li>
            </ul>
          </nav>

          <div>
            <h2 className="font-display text-sm uppercase tracking-[0.16em] text-accent-300">
              Visítanos
            </h2>
            <ul className="mt-5 space-y-4 text-sm text-brand-200">
              <li className="flex gap-3">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent-500" strokeWidth={1.8} />
                <span>{clinic.address}</span>
              </li>
              <li className="flex gap-3">
                <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-accent-500" strokeWidth={1.8} />
                <a href={clinic.whatsappLink} className="transition-colors hover:text-white">
                  {formatPhone(clinic.whatsapp)}
                </a>
              </li>
              <li className="flex gap-3">
                <Clock className="mt-0.5 h-4 w-4 shrink-0 text-accent-500" strokeWidth={1.8} />
                <div className="space-y-1.5">
                  {SCHEDULE.map((entry) => (
                    <p key={entry.days}>
                      <span className="block text-brand-100">{entry.days}</span>
                      <span className="text-brand-300/90">{entry.hours}</span>
                    </p>
                  ))}
                </div>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-16 flex flex-col gap-4 border-t border-brand-800 pt-8 text-xs text-brand-300 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <p>
              © {year} {SITE.name}. Todos los derechos reservados.
            </p>
            {/*
              La identificación jurídica: el nombre comercial no dice a quién le
              reclama un paciente. Si todavía no está cargada en `LEGAL`, aquí
              no se dibuja nada — el recordatorio va en config.ts, que es donde
              lo lee quien puede arreglarlo, no en la cara del visitante.
            */}
            {legalCompleto && (
              <p>
                {LEGAL.razonSocial} · NIT {LEGAL.nit} · {clinic.address}
              </p>
            )}
          </div>
          <p className="max-w-xl sm:text-right">
            Los resultados varían según cada paciente. La información de este sitio es orientativa y
            no reemplaza una valoración médica presencial.
          </p>
        </div>
      </div>
    </footer>
  );
}
