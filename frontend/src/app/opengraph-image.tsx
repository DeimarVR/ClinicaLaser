import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import { SITE } from '@/lib/config';

/**
 * LA IMAGEN QUE SALE AL COMPARTIR EL ENLACE (WhatsApp, Facebook, Google).
 *
 * No había ninguna: el enlace de la web llegaba como un rectángulo gris con
 * el dominio. Esta se genera una vez en el build, con el logo claro sobre el
 * azul de la marca, y vale para todas las páginas del sitio (las que no
 * traigan una propia).
 */

export const runtime = 'nodejs';
export const alt = 'Clinilaser · Rehabilitación e implante capilar en Pasto, Nariño';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const raiz = process.cwd();
const fuente = (paquete: string, archivo: string) =>
  readFile(path.join(raiz, 'node_modules', '@fontsource', paquete, 'files', archivo));

export default async function Image() {
  const [logo, texto, textoSemi, titulo] = await Promise.all([
    readFile(path.join(raiz, 'public', 'logo-claro.png')),
    fuente('red-hat-text', 'red-hat-text-latin-400-normal.woff'),
    fuente('red-hat-text', 'red-hat-text-latin-600-normal.woff'),
    fuente('red-hat-display', 'red-hat-display-latin-500-normal.woff'),
  ]);
  const logoSrc = `data:image/png;base64,${logo.toString('base64')}`;

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '72px 80px',
        background: 'linear-gradient(135deg, #1E4A74 0%, #0E2238 100%)',
        color: '#FFFFFF',
        fontFamily: 'Red Hat Text',
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={logoSrc} width={444} height={120} alt="" />

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div
          style={{
            fontFamily: 'Red Hat Display',
            fontSize: 72,
            lineHeight: 1.05,
            letterSpacing: '-0.03em',
          }}
        >
          Rehabilitación e implante capilar
        </div>
        <div
          style={{
            marginTop: 20,
            fontSize: 32,
            color: '#8ACFF0',
            fontWeight: 600,
          }}
        >
          Pasto, Nariño
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 26,
          color: 'rgba(255,255,255,0.78)',
        }}
      >
        <span>Valoración · Rehabilitación · Láser · Implante capilar</span>
        <span style={{ fontWeight: 600, color: '#FFFFFF' }}>{new URL(SITE.url).host}</span>
      </div>
    </div>,
    {
      ...size,
      fonts: [
        { name: 'Red Hat Text', data: texto, weight: 400, style: 'normal' },
        { name: 'Red Hat Text', data: textoSemi, weight: 600, style: 'normal' },
        { name: 'Red Hat Display', data: titulo, weight: 500, style: 'normal' },
      ],
    },
  );
}
