'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Inbox, Loader2, Mail, MessageCircle, Trash2, Undo2 } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { buildWhatsAppLink, formatPhone } from '@/lib/format';
import { primerNombre } from '@/lib/mensajesCita';
import type { AdminUser } from '@/lib/types';
import { confirmar } from '@/components/admin/Dialogo';

/**
 * Los mensajes del formulario de contacto de la web.
 *
 * Esto era la pantalla `/admin/mensajes` entera, y ahora es un componente porque
 * vive dentro de la pestaña «Web» de `/admin/whatsapp`. El motivo del traslado es
 * el menú lateral: el panel tenía «Mensajes» y «WhatsApp» como dos ítems
 * distintos, y desde el mostrador no hay ninguna diferencia entre los dos —en los
 * dos casos alguien escribió al centro y hay que contestarle—. Lo que había era
 * dos sitios donde mirar si queda algo por hacer, que es la forma más segura de
 * que uno de los dos se deje de mirar.
 *
 * Nada de lo que hacía se ha quitado: la misma lista, el mismo filtro de «Sin
 * atender», los mismos botones y el mismo candado de borrado para quien
 * administra. Lo único nuevo es que avisa hacia fuera de cuántos quedan
 * pendientes, para que la pestaña pueda llevar su número.
 *
 * Por qué arranca en «Sin atender»: una bandeja se abre para vaciarla, no para
 * contemplarla.
 */

interface Mensaje {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  subject: string | null;
  message: string;
  handled: boolean;
  createdAt: string;
}

/** «hace 2 h», «hace 3 días»: lo que importa de un mensaje es si es reciente. */
function desdeCuando(iso: string): string {
  const minutos = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutos < 1) return 'hace un momento';
  if (minutos < 60) return `hace ${minutos} min`;

  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `hace ${horas} h`;

  const dias = Math.floor(horas / 24);
  if (dias < 31) return `hace ${dias} ${dias === 1 ? 'día' : 'días'}`;

  return new Date(iso).toLocaleDateString('es-CO', { dateStyle: 'long' });
}

export function BandejaWeb({
  /**
   * Cuántos quedan sin atender, para el número de la pestaña.
   *
   * Lo manda el servidor en `sinAtender` y no se cuenta aquí sobre `items`: con
   * el filtro en «Todos» la lista trae también los atendidos, pero con un tope de
   * cien, así que contar a mano daría un número que se queda corto en cuanto haya
   * más de cien mensajes guardados. El servidor cuenta la tabla entera.
   */
  onPendientes,
}: {
  onPendientes?: (cuantos: number) => void;
}) {
  const [items, setItems] = useState<Mensaje[]>([]);
  const [verTodos, setVerTodos] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState<string | null>(null);
  const [usuario, setUsuario] = useState<AdminUser | null>(null);

  /*
   * El aviso hacia fuera va por una referencia y NO en las dependencias de
   * `cargar`.
   *
   * Si estuviera en las dependencias, una pantalla que pase la función escrita a
   * mano en el JSX —que es lo normal— daría una función nueva en cada render:
   * `cargar` cambiaría de identidad, el efecto de abajo volvería a dispararse, la
   * lista se recargaría, el padre se repintaría al recibir el número, y vuelta a
   * empezar. Un bucle de peticiones que no se nota en desarrollo y que en Vercel
   * se come la cuota de funciones en una tarde.
   */
  const avisarPendientes = useRef(onPendientes);
  avisarPendientes.current = onPendientes;

  // Quién es, para saber si puede borrar. El candado de verdad está en la API.
  useEffect(() => {
    void api
      .get<{ user: AdminUser }>('/api/auth/me')
      .then((r) => setUsuario(r.user))
      .catch(() => setUsuario(null));
  }, []);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const datos = await api.get<{ items: Mensaje[]; sinAtender: number }>(
        `/api/contact-messages${verTodos ? '' : '?handled=false'}`,
      );
      setItems(datos?.items ?? []);
      avisarPendientes.current?.(datos?.sinAtender ?? 0);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar los mensajes');
    } finally {
      setCargando(false);
    }
  }, [verTodos]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  /**
   * Tirar la publicidad.
   *
   * Un formulario público recibe ofertas de servicios y correos automáticos, y
   * eso no se atiende: se bota. Se pregunta antes porque no hay papelera: entre
   * la publicidad y una paciente que escribe raro no siempre hay tanta
   * distancia, y esto no se puede deshacer.
   */
  async function borrar(mensaje: Mensaje) {
    const seguro = await confirmar({
      titulo: 'Borrar el mensaje',
      mensaje: `Se borra el mensaje de ${mensaje.name}. No se puede recuperar.`,
      aceptar: 'Borrar',
      peligro: true,
    });
    if (!seguro) return;

    setTrabajando(mensaje.id);
    try {
      await api.delete(`/api/contact-messages/${mensaje.id}`);
      await cargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos borrar el mensaje');
    } finally {
      setTrabajando(null);
    }
  }

  async function marcar(mensaje: Mensaje, handled: boolean) {
    setTrabajando(mensaje.id);
    try {
      await api.patch(`/api/contact-messages/${mensaje.id}`, { handled });
      await cargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos actualizar el mensaje');
    } finally {
      setTrabajando(null);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-end gap-4">
        <div className="flex rounded-xl border border-line p-1">
          {(
            [
              [false, 'Sin atender'],
              [true, 'Todos'],
            ] as const
          ).map(([valor, etiqueta]) => (
            <button
              key={etiqueta}
              type="button"
              onClick={() => setVerTodos(valor)}
              aria-pressed={verTodos === valor}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                verTodos === valor ? 'bg-brand-700 text-white' : 'text-ink/70 hover:bg-brand-50'
              }`}
            >
              {etiqueta}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
      )}

      {cargando && (
        <p className="mt-8 flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Cargando…
        </p>
      )}

      {!cargando && items.length === 0 && (
        <div className="mt-8 rounded-3xl border border-dashed border-line bg-surface px-8 py-16 text-center">
          <Inbox className="mx-auto h-8 w-8 text-brand-300" strokeWidth={1.5} aria-hidden />
          <p className="mt-4 font-display text-lg">
            {verTodos ? 'Todavía no ha escrito nadie' : 'No queda nada por atender'}
          </p>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
            {verTodos
              ? 'Cuando alguien use el formulario de contacto de la web, aparecerá aquí.'
              : 'Los mensajes ya atendidos siguen guardados: míralos en «Todos».'}
          </p>
        </div>
      )}

      <ul className="mt-8 space-y-4">
        {items.map((mensaje) => (
          <li
            key={mensaje.id}
            className={`rounded-3xl border p-6 ${
              mensaje.handled ? 'border-line bg-surface/60' : 'border-brand-200 bg-surface'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-display text-lg">
                  {mensaje.name}
                  {mensaje.handled && (
                    <span className="ml-2 rounded-full bg-line/60 px-2.5 py-0.5 text-[0.65rem] font-normal text-ink/60">
                      Atendido
                    </span>
                  )}
                </h2>
                <p className="mt-0.5 text-sm text-muted">
                  {formatPhone(mensaje.phone)}
                  {mensaje.email && ` · ${mensaje.email}`}
                </p>
              </div>
              <span className="shrink-0 text-xs text-muted">{desdeCuando(mensaje.createdAt)}</span>
            </div>

            {mensaje.subject && (
              <p className="mt-4 text-sm font-medium text-brand-800">{mensaje.subject}</p>
            )}

            <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-ink/85">
              {mensaje.message}
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-2">
              {/*
                La respuesta sale escrita: cita su consulta para que la persona
                sepa de qué le hablan tres días después de haber preguntado.
              */}
              <a
                href={buildWhatsAppLink(
                  mensaje.phone,
                  `Hola ${primerNombre(mensaje.name)}, te escribimos de Clinilaser sobre tu consulta: «${mensaje.message.slice(0, 120)}${mensaje.message.length > 120 ? '…' : ''}»`,
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-primary px-4 py-2 text-sm"
              >
                <MessageCircle className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Responder por WhatsApp
              </a>

              {mensaje.email && (
                <a
                  href={`mailto:${mensaje.email}?subject=${encodeURIComponent(
                    mensaje.subject || 'Tu consulta en Clinilaser',
                  )}`}
                  className="btn-outline px-4 py-2 text-sm"
                >
                  <Mail className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                  Responder por correo
                </a>
              )}

              {/* Borrar solo lo ve quien administra, igual que en el resto del
                  panel: se puede trabajar sin permiso, deshacer no. */}
              {usuario?.role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => void borrar(mensaje)}
                  disabled={trabajando === mensaje.id}
                  title="Borrar el mensaje"
                  className="btn-outline px-4 py-2 text-sm text-red-600 hover:bg-red-50 sm:ml-auto"
                >
                  <Trash2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                  Borrar
                </button>
              )}

              <button
                type="button"
                onClick={() => void marcar(mensaje, !mensaje.handled)}
                disabled={trabajando === mensaje.id}
                /* `ml-auto` solo de tablet para arriba: en el celular los
                   botones van uno debajo de otro y ese margen dejaba el
                   último descolgado a la derecha, sin alinear con nada. */
                className={`btn-outline px-4 py-2 text-sm ${
                  usuario?.role === 'ADMIN' ? '' : 'sm:ml-auto'
                }`}
              >
                {trabajando === mensaje.id ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : mensaje.handled ? (
                  <Undo2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                ) : (
                  <Check className="h-4 w-4" strokeWidth={2} aria-hidden />
                )}
                {mensaje.handled ? 'Devolver a pendientes' : 'Marcar como atendido'}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
