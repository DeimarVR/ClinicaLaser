import Image from 'next/image';

interface LogoProps {
  className?: string;
  /** `light` usa la versión con el texto en blanco, para fondos oscuros. */
  variant?: 'dark' | 'light';
  /** Alto en píxeles. El ancho se calcula con la proporción real del archivo. */
  height?: number;
  /** Marca la instancia del encabezado para que Next la cargue con prioridad. */
  priority?: boolean;
}

/**
 * Logo de Clinilaser.
 *
 * El archivo ya incluye el isotipo, el nombre y el eslogan, así que aquí no se
 * dibuja ningún texto: hacerlo duplicaría la marca en pantalla. El nombre del
 * centro se expone solo a lectores de pantalla, a través del `alt`.
 *
 * Sobre fondos oscuros hay que usar `variant="light"`: el texto del logo
 * original es negro y desaparecería.
 */

/** Proporción real de `public/logo.png` (818 × 221). */
const ASPECT_RATIO = 818 / 221;

export function Logo({
  className = '',
  variant = 'dark',
  height = 44,
  priority = false,
}: LogoProps) {
  const src = variant === 'light' ? '/logo-claro.png' : '/logo.png';

  return (
    <Image
      src={src}
      alt="Clinilaser · Rehabilitación e implante capilar"
      width={Math.round(height * ASPECT_RATIO)}
      height={height}
      priority={priority}
      className={className}
      style={{ height, width: 'auto' }}
    />
  );
}

/**
 * Solo el isotipo, sin el nombre.
 * Útil donde el logo completo no cabe: barras estrechas o cabeceras compactas.
 */
export function LogoMark({ size = 36, className = '' }: { size?: number; className?: string }) {
  return (
    <Image
      src="/isotipo.png"
      alt="Clinilaser"
      width={size}
      height={size}
      className={className}
    />
  );
}
