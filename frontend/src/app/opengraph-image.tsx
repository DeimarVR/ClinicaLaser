import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';

/**
 * LA IMAGEN QUE SALE AL COMPARTIR EL ENLACE (WhatsApp, Facebook, Google).
 *
 * No había ninguna: el enlace de la web llegaba como un rectángulo gris con
 * el dominio. Esta se genera una vez en el build, con el logo claro sobre el
 * verde de la marca, y vale para todas las páginas del sitio (las que no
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
  const [logo, barlow, barlowSemi, condensada] = await Promise.all([
    readFile(path.join(raiz, 'public', 'logo-claro.png')),
    fuente('barlow', 'barlow-latin-400-normal.woff'),
    fuente('barlow', 'barlow-latin-600-normal.woff'),
    fuente('barlow-condensed', 'barlow-condensed-latin-700-normal.woff'),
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
        background: 'linear-gradient(135deg, #123C39 0%, #0B524D 100%)',
        color: '#FFFFFF',
        fontFamily: 'Barlow',
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={logoSrc} width={454} height={161} alt="" />

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div
          style={{
            fontFamily: 'Barlow Condensed',
            fontSize: 76,
            lineHeight: 1.05,
            letterSpacing: '-0.01em',
          }}
        >
          Rehabilitación e implante capilar
        </div>
        <div
          style={{
            marginTop: 20,
            fontSize: 32,
            color: '#C9E380',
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
        <span>Valoración · Láser · Plasma · Implante capilar</span>
        <span style={{ fontWeight: 600, color: '#FFFFFF' }}>clinilaser.vercel.app</span>
      </div>
    </div>,
    {
      ...size,
      fonts: [
        { name: 'Barlow', data: barlow, weight: 400, style: 'normal' },
        { name: 'Barlow', data: barlowSemi, weight: 600, style: 'normal' },
        {
          name: 'Barlow Condensed',
          data: condensada,
          weight: 700,
          style: 'normal',
        },
      ],
    },
  );
}
