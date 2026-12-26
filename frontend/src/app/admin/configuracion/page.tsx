'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { FileSignature, MessageCircle, MessageCircleQuestion, Palette, Plug, Stethoscope, Users } from 'lucide-react';
import { api } from '@/lib/apiClient';
import type { AdminUser, Role } from '@/lib/types';

/**
 * Configuración: lo que se ajusta de vez en cuando.
 *
 * Esta pantalla existe para vaciar la barra lateral. Tenía quince entradas
 * planas, y cuatro de ellas eran cosas que se tocan tres veces al año —el
 * catálogo de tratamientos, las fotos del sitio público, las conexiones con
 * Google e Instagram y el texto de los consentimientos—. Puestas al mismo nivel
 * que Citas o Caja, competían por la atención con el trabajo del día: quien
 * busca «Citas» tiene que descartar antes «Integraciones», todos los días, y
 * cada entrada que no se usa hace más lento encontrar la que sí.
 *
 * Son tarjetas grandes y no una lista de enlaces a propósito. Esta pantalla se
 * visita pocas veces, así que nadie se va a aprender de memoria qué hay en cada
 * sitio: lo que hace falta es que cada apartado diga en una línea para qué
 * sirve, y que el blanco de la tarjeta sea tan tocable como el título.
 */

/**
 * Cada apartado, con lo que se hace dentro.
 *
 * `roles` es el mismo criterio que usaba la barra lateral: no es la seguridad
 * —la API exige el rol por su cuenta—, es no poner delante de quien atiende el
 * mostrador un botón que solo le va a devolver un error.
 */
const APARTADOS: Array<{
  href: string;
  titulo: string;
  resumen: string;
  icon: typeof Stethoscope;
  roles?: Role[];
}> = [
  {
    href: '/admin/tratamientos',
    titulo: 'Tratamientos',
    resumen:
      'El catálogo del centro: precio, cuánto dura cada cita y qué se publica en la web.',
    icon: Stethoscope,
  },
  /*
   * Va en segundo lugar, justo detrás de Tratamientos, y no al final.
   *
   * Las otras cuatro tarjetas son cosas que se dejan puestas y se olvidan. Esta
   * no: cada vez que alguien pregunte algo por WhatsApp que el bot no sepa
   * contestar, la respuesta se escribe aquí. Es el único apartado de
   * Configuración que se va a tocar más de tres veces al año, y ponerlo al
   * final de la rejilla —debajo de Integraciones, que se toca una vez— sería
   * esconder justo el que se busca.
   */
  {
    href: '/admin/configuracion/preguntas',
    titulo: 'Preguntas que contesta el bot',
    resumen:
      'Parqueadero, cómo se paga, qué llevar a la primera consulta. Lo que escribas aquí lo repite el bot.',
    icon: MessageCircleQuestion,
  },
  {
    href: '/admin/configuracion/medicos',
    titulo: 'Médicos y su WhatsApp',
    resumen: 'El número de cada médico: lo que le escriben lo contesta su propio bot, con su agenda.',
    icon: MessageCircle,
    roles: ['ADMIN'],
  },
  {
    href: '/admin/configuracion/usuarios',
    titulo: 'Usuarios',
    resumen: 'Quién entra al panel y qué ve: todo, o solo lo de su médico.',
    icon: Users,
    roles: ['ADMIN'],
  },
  {
    href: '/admin/configuracion/consentimientos',
    titulo: 'Plantillas de consentimiento',
    resumen:
      'El texto que lee y firma el paciente. Se redacta aquí y se versiona al corregirlo.',
    icon: FileSignature,
  },
  {
    href: '/admin/sitio',
    titulo: 'Sitio web',
    resumen: 'Las fotos de la portada y de «Nosotros» de la página pública.',
    icon: Palette,
    roles: ['ADMIN'],
  },
  {
    href: '/admin/integraciones',
    titulo: 'Integraciones',
    resumen:
      'Google Calendar, Instagram y WhatsApp: conectarlos, revisarlos y renovar los permisos.',
    icon: Plug,
    roles: ['ADMIN'],
  },
];

export default function ConfiguracionPage() {
  /**
   * El rol, para no enseñar apartados que la API va a rechazar.
   *
   * Arranca en null y las tarjetas de solo ADMIN no se dibujan hasta que se
   * sabe. Es a propósito en ese orden y no al contrario: quien atiende el
   * mostrador no ve ni un parpadeo de «Integraciones», y un administrador ve
   * aparecer dos tarjetas más en cuanto responde la petición. Poner la pantalla
   * entera a cargar sería peor: esto es un índice, y un índice que tarda en
   * dibujarse es un índice en el que no se confía.
   */
  const [rol, setRol] = useState<Role | null>(null);

  useEffect(() => {
    const control = new AbortController();

    void api
      .get<{ user: AdminUser }>('/api/auth/me', { signal: control.signal })
      .then((datos) => setRol(datos.user.role))
      .catch(() => {
        // Sin rol se enseña solo lo que ve cualquiera. Un error aquí no puede
        // dejar la pantalla en blanco: es la única puerta a estos apartados.
      });

    return () => control.abort();
  }, []);

  const visibles = APARTADOS.filter((apartado) => !apartado.roles || (rol && apartado.roles.includes(rol)));

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="text-3xl">Configuración</h1>
      <p className="mt-2 max-w-2xl text-muted">
        Lo que se deja puesto una vez y casi no se vuelve a tocar. Nada de aquí hace falta para
        atender el día.
      </p>

      <div className="mt-9 grid gap-4 sm:grid-cols-2">
        {visibles.map((apartado) => (
          <Link
            key={apartado.href}
            href={apartado.href}
            className="group flex flex-col rounded-3xl border border-line bg-surface p-6 transition-colors hover:border-brand-300 hover:bg-brand-50"
          >
            <apartado.icon
              className="h-6 w-6 text-brand-700"
              strokeWidth={1.6}
              aria-hidden
            />
            <h2 className="mt-4 font-display text-lg leading-tight">{apartado.titulo}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">{apartado.resumen}</p>
          </Link>
        ))}
      </div>

      {/*
        La cuenta se nombra pero no se repite como tarjeta: vive en el mismo
        menú del perfil desde el que se llega aquí, y una tarjeta que lleva a
        donde se acaba de estar hace dudar de si son dos sitios distintos.
      */}
      <p className="mt-8 text-sm text-muted">
        Tu nombre, tu firma y tu contraseña están en{' '}
        <Link href="/admin/cuenta" className="text-brand-700 underline underline-offset-2">
          Mi cuenta
        </Link>
        .
      </p>
    </div>
  );
}
