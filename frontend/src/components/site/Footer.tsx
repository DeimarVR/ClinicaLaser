import Link from 'next/link';
import { Clock, MapPin, MessageCircle } from 'lucide-react';
import { Logo } from './Logo';
import { SocialLinks } from './SocialLinks';
import { LEGAL, SITE, legalCompleto } from '@/lib/config';
import { RUTA_DOCTOR } from '@/lib/doctor';
import { formatPhone } from '@/lib/format';
import { lineasDelHorario } from '@/lib/horario';
import type { HorarioDelCentro } from '@/lib/api';
import type { Clinic, Service } from '@/lib/types';
import { hayCuidadosPublicados } from '@/lib/cuidados';

interface FooterProps {
  clinic: Clinic;
  services: Service[];
  /** El horario de la agenda. Sin él, el bloque de horario no se pinta. */
  horario: HorarioDelCentro | null;
}

const enlace = 'text-on-deep-muted transition-colors hover:text-white';

export function Footer({ clinic, services, horario }: FooterProps) {
  const year = new Date().getFullYear();
  const lineas = lineasDelHorario(horario);

  return (
    <footer className="bg-brand-900 text-on-deep">
      <div className="shell py-16 sm:py-20">
        <div className="grid gap-12 lg:grid-cols-[1.4fr_1fr_1fr_1.3fr]">
          <div>
            <Logo variant="light" height={58} />
            <p className="mt-6 max-w-xs text-sm leading-relaxed text-on-deep-muted">
              Rehabilitación, prevención y fortalecimiento del cabello, e implante capilar en Pasto.
            </p>
            <SocialLinks className="mt-7" tone="dark" whatsappLink={clinic.whatsappLink} />
          </div>

          {services.length > 0 && (
            <nav aria-labelledby="footer-tratamientos">
              <h2 id="footer-tratamientos" className="text-sm font-semibold text-accent-300">
                Tratamientos
              </h2>
              <ul className="mt-5 space-y-3 text-sm">
                {services.slice(0, 6).map((service) => (
                  <li key={service.id}>
                    <Link href={`/servicios/${service.slug}`} className={enlace}>
                      {service.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          )}

          <nav aria-labelledby="footer-navegacion">
            <h2 id="footer-navegacion" className="text-sm font-semibold text-accent-300">
              El centro
            </h2>
            <ul className="mt-5 space-y-3 text-sm">
              <li>
                <Link href={RUTA_DOCTOR} className={enlace}>
                  Medicina estética
                </Link>
              </li>
              <li>
                <Link href="/resultados" className={enlace}>
                  Antes y después
                </Link>
              </li>
              {hayCuidadosPublicados() && (
                <li>
                  <Link href="/cuidados" className={enlace}>
                    Cuidados en casa
                  </Link>
                </li>
              )}
              <li>
                <Link href="/reservar" className={enlace}>
                  Agendar valoración
                </Link>
              </li>
              <li>
                <Link href="/contacto" className={enlace}>
                  Contacto
                </Link>
              </li>
              <li>
                <Link href="/politica-de-datos" className={enlace}>
                  Tratamiento de datos
                </Link>
              </li>
              <li>
                <Link href="/terminos" className={enlace}>
                  Términos y condiciones
                </Link>
              </li>
              <li>
                <Link href="/cookies" className={enlace}>
                  Política de cookies
                </Link>
              </li>
            </ul>
          </nav>

          <div>
            <h2 className="text-sm font-semibold text-accent-300">Visítanos</h2>
            <ul className="mt-5 space-y-4 text-sm text-on-deep-muted">
              <li className="flex gap-3">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent-300" strokeWidth={1.8} aria-hidden />
                <span>{clinic.address}</span>
              </li>
              <li className="flex gap-3">
                <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-accent-300" strokeWidth={1.8} aria-hidden />
                <a href={clinic.whatsappLink} className="transition-colors hover:text-white">
                  {formatPhone(clinic.whatsapp)}
                </a>
              </li>
              {lineas.length > 0 && (
                <li className="flex gap-3">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0 text-accent-300" strokeWidth={1.8} aria-hidden />
                  <div className="space-y-1.5">
                    {lineas.map((linea) => (
                      <p key={linea.dias}>
                        <span className="block text-on-deep">{linea.dias}</span>
                        <span>{linea.horas}</span>
                      </p>
                    ))}
                  </div>
                </li>
              )}
            </ul>
          </div>
        </div>

        <div className="mt-14 flex flex-col gap-4 border-t border-white/10 pt-8 text-xs text-on-deep-muted sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <p>
              © {year} {SITE.name}. Todos los derechos reservados.
            </p>
            {/*
              La identificación jurídica: el nombre comercial no dice a quién le
              reclama un paciente. Si todavía no está cargada en `LEGAL`, aquí
              no se dibuja nada.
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
