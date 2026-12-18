'use client';

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

/**
 * La vuelta a Configuración, arriba de cada apartado que cuelga de ella.
 *
 * Tratamientos, Sitio web, Integraciones y las plantillas de consentimiento
 * salieron de la barra lateral: ya no hay un enlace permanente a la izquierda
 * que diga dónde está uno. Sin esta línea, la única salida de esas pantallas
 * sería el botón «atrás» del navegador —que no existe en la cabeza de quien no
 * es buena con la tecnología— o volver al tablero y empezar otra vez.
 *
 * Es el mismo gesto que ya usaba la ficha del paciente para volver a la lista,
 * escrito igual a propósito: una sola forma de volver en todo el panel se
 * aprende una sola vez.
 */
export function MigaConfiguracion() {
  return (
    <Link
      href="/admin/configuracion"
      className="inline-flex items-center gap-2 text-sm text-muted transition-colors hover:text-brand-700"
    >
      <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
      Configuración
    </Link>
  );
}
