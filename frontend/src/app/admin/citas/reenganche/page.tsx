'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  CalendarX2,
  Check,
  Loader2,
  MessageCircle,
  PhoneOff,
  Send,
} from 'lucide-react';
import { api } from '@/lib/apiClient';
import { buildWhatsAppLink, telefonoLocal } from '@/lib/format';
import { fechaCorta } from '@/lib/facturacion';

/**
 * CANCELARON Y NO HAN VUELTO.
 *
 * ------------------------------------------------------------------------
 * Para qué sirve esta pantalla
 * ------------------------------------------------------------------------
 *
 * Una cita cancelada desaparecía de la agenda y con ella el dato que importa:
 * que esa persona quería hacerse algo concreto y dejó de venir. Nadie volvía a
 * mirar esa fila nunca. Aquí salen, a la semana de cancelar, con el
 * tratamiento que tenían apuntado, que es de lo que hay que hablarles.
 *
 * ------------------------------------------------------------------------
 * Por qué existe además del mensaje automático
 * ------------------------------------------------------------------------
 *
 * El WhatsApp automático necesita una plantilla aprobada por Meta: este aviso
 * sale siempre fuera de la ventana de 24 horas —a los siete días de que
 * alguien cancelara— y ahí Meta no acepta texto libre. Mientras esa plantilla
 * no exista, el sistema no manda nada y esta lista es la función entera: a
 * quién llamar, qué decirle y un botón que abre el WhatsApp con el mensaje ya
 * escrito.
 *
 * Con la plantilla puesta, esta pantalla se queda casi siempre vacía porque el
 * mensaje salió solo. No sobra: es donde se ve a quién no se le pudo mandar.
 *
 * Y «ya la llamé» escribe LA MISMA marca que escribiría el envío automático.
 * Sin eso, a quien recepción acaba de llamar le llegaría además el mensaje del
 * sistema dos días después.
 */

interface Candidato {
  citaId: string;
  nombre: string;
  telefono: string;
  esNumeroDeVerdad: boolean;
  pacienteId: string | null;
  tratamiento: string;
  cuandoEra: string;
  canceladaEn: string;
  mensaje: string;
}

interface Respuesta {
  automatico: boolean;
  dias: number;
  items: Candidato[];
}

/** «hace 9 días». Es lo que decide si todavía vale la pena llamar. */
function haceCuanto(iso: string): string {
  const dias = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (dias <= 0) return 'hoy';
  if (dias === 1) return 'hace un día';
  return `hace ${dias} días`;
}

export default function ReenganchePage() {
  const [datos, setDatos] = useState<Respuesta | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [marcando, setMarcando] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      setDatos(await api.get<Respuesta>('/api/appointments/reenganche'));
    } catch {
      setError('No se pudo cargar la lista. Vuelve a intentarlo en un momento.');
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function yaLaLlame(telefono: string) {
    setMarcando(telefono);
    try {
      await api.post('/api/appointments/reenganche', { telefono });
      /*
       * Se quita de la lista en el momento, sin recargar: quien está llamando
       * va de arriba abajo y un refresco entero le mueve la fila siguiente
       * debajo del dedo.
       */
      setDatos((previo) =>
        previo ? { ...previo, items: previo.items.filter((i) => i.telefono !== telefono) } : previo,
      );
    } catch {
      setError('No se pudo marcar. Vuelve a intentarlo.');
    } finally {
      setMarcando(null);
    }
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <Link
        href="/admin/citas"
        className="inline-flex items-center gap-2 text-sm text-muted transition-colors hover:text-ink"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
        Volver a la agenda
      </Link>

      <h1 className="mt-4 font-display text-2xl">Cancelaron y no han vuelto</h1>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        Pacientes que cancelaron su cita hace {datos?.dias ?? 7} días o más y no han vuelto a
        agendar. Sale cada persona una sola vez
        {datos?.automatico
          ? ': a los que se les pudo mandar el WhatsApp ya no aparecen aquí.'
          : '. El WhatsApp automático está apagado porque falta la plantilla aprobada en Meta, así que por ahora se les escribe o se les llama desde aquí.'}
      </p>

      {error && (
        <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
      )}

      {cargando && !datos ? (
        <div className="flex items-center gap-3 py-20 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando…
        </div>
      ) : datos && datos.items.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-line bg-surface px-6 py-16 text-center">
          <CalendarX2 className="mx-auto h-8 w-8 text-muted" strokeWidth={1.5} aria-hidden />
          <p className="mt-3 text-sm text-muted">
            Nadie por llamar. Quien canceló o ya volvió a agendar, o ya se le avisó.
          </p>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {datos?.items.map((quien) => (
            <li
              key={quien.citaId}
              className="rounded-2xl border border-line bg-surface px-5 py-4 sm:flex sm:items-center sm:gap-4"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {quien.pacienteId ? (
                    <Link
                      href={`/admin/pacientes/${quien.pacienteId}`}
                      className="text-brand-800 hover:underline"
                    >
                      {quien.nombre}
                    </Link>
                  ) : (
                    quien.nombre
                  )}
                </p>
                <p className="mt-0.5 text-sm text-muted">
                  {quien.tratamiento} · era el {fechaCorta(quien.cuandoEra.slice(0, 10))} · canceló{' '}
                  {haceCuanto(quien.canceladaEn)}
                </p>
                {/*
                  El número, o la verdad de que no hay número. Lo segundo pasa
                  en la mitad de las conversaciones del bot: Meta manda un
                  identificador suyo en vez del teléfono, y con eso no se puede
                  llamar ni abrir un wa.me. Se dice, y se manda a la bandeja,
                  que es desde donde sí se le puede escribir.
                */}
                <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
                  {quien.esNumeroDeVerdad ? (
                    telefonoLocal(quien.telefono)
                  ) : (
                    <>
                      <PhoneOff className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                      Sin número: contéstale desde la bandeja de WhatsApp
                    </>
                  )}
                </p>
              </div>

              <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2 sm:mt-0">
                {quien.esNumeroDeVerdad ? (
                  <a
                    href={buildWhatsAppLink(quien.telefono, quien.mensaje)}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
                  >
                    <Send className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                    Escribirle
                  </a>
                ) : (
                  <Link
                    href="/admin/whatsapp"
                    className="btn-outline inline-flex items-center gap-2 px-4 py-2 text-sm"
                  >
                    <MessageCircle className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                    Abrir la bandeja
                  </Link>
                )}

                <button
                  type="button"
                  onClick={() => void yaLaLlame(quien.telefono)}
                  disabled={marcando === quien.telefono}
                  className="btn-outline inline-flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-60"
                >
                  {marcando === quien.telefono ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Check className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                  )}
                  Ya le escribí
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
