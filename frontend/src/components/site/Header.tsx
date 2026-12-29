'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Logo } from './Logo';
import { ScrollProgress } from './ScrollProgress';
import { SocialLinks } from './SocialLinks';
import { NAV_LINKS } from '@/lib/config';
import { RUTA_DOCTOR } from '@/lib/doctor';
import { hayCuidadosPublicados } from '@/lib/cuidados';

interface HeaderProps {
  whatsappLink: string;
  /** El WhatsApp del doctor: en su página, los botones de la cabecera van ahí. */
  doctorLink: string;
}

/** Sin hojas de cuidados publicadas, el enlace llevaría a una página vacía. */
const ENLACES = NAV_LINKS.filter((enlace) => !enlace.soloConCuidados || hayCuidadosPublicados());

/**
 * Cabecera del sitio.
 *
 * En la portada va encima de la foto del inicio: transparente, con letra
 * blanca y el logo claro. Al bajar (o en cualquier otra página) pasa a fondo
 * claro con el logo normal, para que siempre se lea.
 */
export function Header({ whatsappLink, doctorLink }: HeaderProps) {
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Cierra el menú al navegar a otra página.
  useEffect(() => setMenuOpen(false), [pathname]);

  // Bloquea el scroll del fondo mientras el menú móvil está abierto.
  useEffect(() => {
    document.body.style.overflow = menuOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [menuOpen]);

  /* En lo del doctor se pide por su WhatsApp: la agenda en línea es de la doctora. */
  const enLoDelDoctor = pathname === RUTA_DOCTOR;
  const enlaceAgendar = enLoDelDoctor ? doctorLink : '/reservar';

  const sobreLaFoto = pathname === '/' && !scrolled && !menuOpen;

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-colors duration-300 ${
        sobreLaFoto ? 'text-white' : 'border-b border-line bg-cream/90 text-ink backdrop-blur-lg'
      }`}
    >
      <ScrollProgress />

      <div
        className={`shell flex h-20 items-center justify-between gap-4 ${
          sobreLaFoto ? 'border-b border-white/20' : ''
        }`}
      >
        <Link href="/" aria-label="Clinilaser, inicio" className="shrink-0">
          <Logo priority height={56} variant={sobreLaFoto ? 'light' : 'dark'} />
        </Link>

        <nav className="hidden items-center gap-4 whitespace-nowrap lg:flex xl:gap-8" aria-label="Navegación principal">
          {ENLACES.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={`border-b border-transparent py-1 text-[0.95rem] font-medium transition-colors ${
                sobreLaFoto ? 'hover:border-white/70' : 'hover:border-brand-700 hover:text-brand-700'
              }`}
            >
              {link.label}
            </Link>
          ))}
          <Link href={enlaceAgendar} className={sobreLaFoto ? 'btn-on-dark px-5 py-2.5' : 'btn-primary px-5 py-2.5'}>
            Agendar valoración
          </Link>
        </nav>

        <div className="flex items-center gap-2 lg:hidden">
          <Link
            href={enlaceAgendar}
            className={sobreLaFoto ? 'btn-on-dark px-4 py-2.5 text-sm' : 'btn-primary px-4 py-2.5 text-sm'}
          >
            Agendar
          </Link>
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-expanded={menuOpen}
            aria-controls="menu-movil"
            className={`rounded-full border px-4 py-2.5 text-sm font-semibold transition-colors ${
              sobreLaFoto ? 'border-white/40 bg-white/10 text-white' : 'border-line bg-surface text-ink'
            }`}
          >
            {menuOpen ? 'Cerrar' : 'Menú'}
          </button>
        </div>
      </div>

      <div id="menu-movil" hidden={!menuOpen} className="h-[calc(100dvh-5rem)] overflow-y-auto bg-cream lg:hidden">
        <nav className="shell flex flex-col py-6" aria-label="Navegación principal móvil">
          {ENLACES.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              onClick={() => setMenuOpen(false)}
              className="border-b border-line py-4 font-display text-2xl font-medium tracking-tight text-ink"
            >
              {link.label}
            </Link>
          ))}
          <div className="mt-8 flex flex-col gap-3">
            <Link href={enlaceAgendar} className="btn-primary w-full py-3.5">
              Agendar valoración
            </Link>
            <a
              href={enLoDelDoctor ? doctorLink : whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-outline w-full py-3.5"
            >
              Escribir por WhatsApp
            </a>
            <SocialLinks className="justify-center pt-3" />
          </div>
        </nav>
      </div>
    </header>
  );
}
