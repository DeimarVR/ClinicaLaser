'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Menu, MessageCircle, X } from 'lucide-react';
import { Logo } from './Logo';
import { ScrollProgress } from './ScrollProgress';
import { SocialLinks } from './SocialLinks';
import { NAV_LINKS } from '@/lib/config';

interface HeaderProps {
  whatsappLink: string;
}

/** Fondo del enlace de navegación al pasar el cursor, por color de marca. */
const NAV_TONE = {
  brand: 'hover:bg-brand-100 hover:text-brand-700',
  leaf: 'hover:bg-leaf-100 hover:text-leaf-700',
  accent: 'hover:bg-accent-100 hover:text-accent-700',
} as const;

export function Header({ whatsappLink }: HeaderProps) {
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

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-all duration-300 ${
        scrolled || menuOpen
          ? 'border-b border-line bg-cream/85 backdrop-blur-lg'
          : 'border-b border-transparent'
      }`}
    >
      <ScrollProgress />

      <div className="shell flex h-20 items-center justify-between gap-6">
        <Link href="/" aria-label="Clinilaser, inicio">
          <Logo priority height={54} />
        </Link>

        <nav className="hidden items-center gap-1 lg:flex" aria-label="Navegación principal">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={`rounded-full px-4 py-2 text-[0.95rem] font-semibold text-ink transition-colors ${NAV_TONE[link.tone]}`}
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <div className="hidden items-center gap-2 lg:flex">
          <a
            href={whatsappLink}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Escribir por WhatsApp"
            title="Escribir por WhatsApp"
            className="grid h-11 w-11 place-items-center rounded-full text-brand-700 transition-colors hover:bg-brand-100"
          >
            <MessageCircle className="h-5 w-5" strokeWidth={1.8} aria-hidden />
          </a>
          <Link href="/reservar" className="btn-primary px-6">
            Agendar cita
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setMenuOpen((open) => !open)}
          aria-expanded={menuOpen}
          aria-controls="menu-movil"
          aria-label={menuOpen ? 'Cerrar menú' : 'Abrir menú'}
          className="grid h-11 w-11 place-items-center rounded-full border border-line bg-surface lg:hidden"
        >
          {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      <div
        id="menu-movil"
        hidden={!menuOpen}
        className="border-t border-line bg-cream lg:hidden"
      >
        <nav className="shell flex flex-col py-6" aria-label="Navegación principal móvil">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              onClick={() => setMenuOpen(false)}
              className="border-b border-line/70 py-4 font-display text-xl text-ink"
            >
              {link.label}
            </Link>
          ))}
          <div className="mt-6 flex flex-col gap-3">
            <Link href="/reservar" className="btn-primary w-full">
              Agendar cita
            </Link>
            <a
              href={whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-outline w-full"
            >
              Escribir por WhatsApp
            </a>
            <SocialLinks className="justify-center pt-2" />
          </div>
        </nav>
      </div>
    </header>
  );
}
