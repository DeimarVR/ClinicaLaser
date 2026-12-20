import type { Metadata, Viewport } from 'next';
/**
 * Tipografías de la guía de estilo de Clinilaser: Montserrat para los
 * títulos, Raleway para subtítulos y botones, y Noto Sans para el texto.
 *
 * Se sirven desde el propio dominio (paquetes @fontsource) en vez de pedirlas
 * a Google. Es la misma regla que rige el resto del proyecto: el navegador no
 * habla con terceros. De paso, el build no depende de que la red alcance
 * fonts.gstatic.com.
 *
 * Los nombres de familia se declaran en `globals.css` (--font-sans y
 * --font-display) y Tailwind los consume desde `fontFamily`.
 */
import '@fontsource/noto-sans/400.css';
import '@fontsource/noto-sans/500.css';
import '@fontsource/noto-sans/600.css';
import '@fontsource/noto-sans/700.css';
import '@fontsource/montserrat/500.css';
import '@fontsource/montserrat/600.css';
import '@fontsource/montserrat/700.css';
import '@fontsource/raleway/500.css';
import '@fontsource/raleway/600.css';
import '@fontsource/raleway/700.css';
import './globals.css';
import { SITE } from '@/lib/config';
import { IMAGEN_PARA_COMPARTIR } from '@/lib/seo';

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: {
    default: `${SITE.name} · ${SITE.tagline} en ${SITE.city}`,
    template: `%s · ${SITE.name}`,
  },
  description: SITE.description,
  keywords: [
    'tratamientos capilares Pasto',
    'implante capilar Pasto',
    'trasplante capilar Pasto',
    'rehabilitación capilar',
    'caída del cabello Pasto',
    'láser capilar',
    'alopecia Pasto',
    'clinilaser',
  ],
  openGraph: {
    type: 'website',
    locale: 'es_CO',
    siteName: SITE.name,
    title: `${SITE.name} · ${SITE.tagline}`,
    description: SITE.description,
    images: [IMAGEN_PARA_COMPARTIR],
  },
  twitter: {
    card: 'summary_large_image',
    images: [IMAGEN_PARA_COMPARTIR.url],
    title: `${SITE.name} · ${SITE.tagline}`,
    description: SITE.description,
  },
  robots: { index: true, follow: true },
  /*
   * Los códigos con que Google Search Console y Bing Webmaster Tools
   * comprueban que la web es del centro. Se ponen en Vercel, no aquí: sin la
   * variable no sale ninguna etiqueta. Con la web registrada ahí se les manda
   * el mapa del sitio y se ve qué páginas tienen indexadas (el 15/10 Google
   * solo tenía la portada).
   */
  verification: {
    google: process.env.GOOGLE_SITE_VERIFICATION || undefined,
    other: process.env.BING_SITE_VERIFICATION
      ? { 'msvalidate.01': process.env.BING_SITE_VERIFICATION }
      : undefined,
  },
};

export const viewport: Viewport = {
  themeColor: '#00325A',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-CO">
      <body>
        {/*
          Marca el documento como "con JavaScript" antes del primer pintado.
          Las animaciones de entrada dependen de esta clase, de modo que si el
          script no corre el contenido se ve igual, sin animación.
        */}
        <script
          dangerouslySetInnerHTML={{
            __html: "document.documentElement.classList.add('js')",
          }}
        />
        <a
          href="#contenido"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-brand-800 focus:px-5 focus:py-2.5 focus:text-sm focus:font-medium focus:text-white"
        >
          Saltar al contenido
        </a>
        {children}
      </body>
    </html>
  );
}
