import type { Config } from 'tailwindcss';

/**
 * Los valores de color NO viven aquí: viven en `src/app/globals.css`, dentro
 * del bloque `:root`. Este archivo solo les pone nombre.
 *
 * ➜ Para cambiar la paleta, edita globals.css. Un solo archivo.
 */
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: 'rgb(var(--brand-50) / <alpha-value>)',
          100: 'rgb(var(--brand-100) / <alpha-value>)',
          200: 'rgb(var(--brand-200) / <alpha-value>)',
          300: 'rgb(var(--brand-300) / <alpha-value>)',
          400: 'rgb(var(--brand-400) / <alpha-value>)',
          500: 'rgb(var(--brand-500) / <alpha-value>)',
          600: 'rgb(var(--brand-600) / <alpha-value>)',
          700: 'rgb(var(--brand-700) / <alpha-value>)',
          800: 'rgb(var(--brand-800) / <alpha-value>)',
          900: 'rgb(var(--brand-900) / <alpha-value>)',
        },
        /* Azul de la guía (#2C6FD6 en el paso 500). */
        accent: {
          100: 'rgb(var(--accent-100) / <alpha-value>)',
          300: 'rgb(var(--accent-300) / <alpha-value>)',
          400: 'rgb(var(--accent-400) / <alpha-value>)',
          500: 'rgb(var(--accent-500) / <alpha-value>)',
          700: 'rgb(var(--accent-700) / <alpha-value>)',
        },
        /* Azul intermedio (antes era el verde del sistema de origen). */
        leaf: {
          100: 'rgb(var(--leaf-100) / <alpha-value>)',
          300: 'rgb(var(--leaf-300) / <alpha-value>)',
          400: 'rgb(var(--leaf-400) / <alpha-value>)',
          600: 'rgb(var(--leaf-600) / <alpha-value>)',
          700: 'rgb(var(--leaf-700) / <alpha-value>)',
        },
        ink: 'rgb(var(--ink) / <alpha-value>)',
        muted: 'rgb(var(--muted) / <alpha-value>)',
        cream: 'rgb(var(--cream) / <alpha-value>)',
        surface: 'rgb(var(--surface) / <alpha-value>)',
        line: 'rgb(var(--line) / <alpha-value>)',
        /* Texto legible sobre el azul profundo (brand-900). */
        'on-deep': 'rgb(var(--on-deep) / <alpha-value>)',
        'on-deep-muted': 'rgb(var(--on-deep-muted) / <alpha-value>)',
      },
      fontFamily: {
        display: ['var(--font-display)', 'system-ui', 'sans-serif'],
        sub: ['var(--font-sub)', 'system-ui', 'sans-serif'],
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        '4xl': '2rem',
        '5xl': '2.75rem',
      },
      boxShadow: {
        soft: '0 2px 8px -2px rgb(var(--brand-900) / 0.06), 0 12px 32px -12px rgb(var(--brand-900) / 0.14)',
        lift: '0 4px 12px -4px rgb(var(--brand-900) / 0.10), 0 24px 56px -20px rgb(var(--brand-900) / 0.22)',
      },
      keyframes: {
        'fade-up': {
          from: { opacity: '0', transform: 'translateY(16px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        marquee: {
          from: { transform: 'translateX(0)' },
          to: { transform: 'translateX(-50%)' },
        },
      },
      animation: {
        'fade-up': 'fade-up 0.7s cubic-bezier(0.16, 1, 0.3, 1) both',
        marquee: 'marquee 40s linear infinite',
        /* Manchas del hero: los keyframes viven en globals.css. */
        'float-a': 'float-a 9s ease-in-out infinite',
        'float-b': 'float-b 11s ease-in-out infinite',
        'float-c': 'float-c 10s ease-in-out infinite',
        /* Botón flotante de WhatsApp. */
        'wa-flotar': 'wa-flotar 2.4s ease-in-out infinite',
        'wa-aro': 'wa-aro 2.2s cubic-bezier(0.16, 1, 0.3, 1) infinite',
        /*
         * El del asistente flota MÁS DESPACIO y MENOS que el de WhatsApp: ese
         * está en la web y tiene que llamar la atención de quien pasa; este
         * vive en el panel, delante de alguien que está trabajando toda la
         * jornada, y un botón dando saltos al lado de una tabla cansa.
         */
        'asistente-flotar': 'asistente-flotar 5s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};

export default config;
