'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  BellRing,
  CalendarCheck,
  Check,
  Hourglass,
  Loader2,
  MessageCircle,
  Send,
} from 'lucide-react';
import { ApiError, api } from '@/lib/apiClient';
import { formatPhone } from '@/lib/format';

/**
 * Los recordatorios de mañana, uno por uno.
 *
 * Los manda SOLO el sistema, desde el WhatsApp del centro con la plantilla
 * aprobada: la tarea diaria entre las 9 y las 10 a. m., y la pasada de cada
 * hora (hasta las 8 p. m.) para las citas que se agenden o se traigan del
 * calendario después (ver `api/cron/calendario`). Esta pantalla es para ver
 * quién falta, mandarlo sin esperar y apuntar quién confirmó.
 *
 * Hasta el 6/11 el botón abría el WhatsApp propio (`wa.me`) y marcaba la cita
 * como avisada al tocarlo, se enviara o no: esa cita ya no la tomaba el envío
 * automático. Ahora el botón le pide al servidor que lo mande el bot, y la
 * marca solo queda si Meta lo aceptó. Ya no hay `wa.me` ni «Ya le escribí»:
 * todo lo manda el bot (6/11, el dueño).
 *
 * El botón verde es el único que manda algo. «Confirmó que viene» no manda
 * nada: guarda la cita como CONFIRMADA.
 */

interface CitaRecordatorio {
  id: string;
  contactName: string;
  contactPhone: string;
  startsAt: string;
  status: string;
  whatsappReminderSentAt: string | null;
  /** Hoy le llegó la confirmación y ya dijo que viene: el recordatorio no sale (18/11). */
  yaConfirmoHoy?: boolean;
  service: { id: string; name: string };
  patient: { id: string; fullName: string } | null;
}

/** La hora sola, que es lo que se busca al mirar la lista de mañana. */
function soloHora(iso: string): string {
  return new Intl.DateTimeFormat('es-CO', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'America/Bogota',
  }).format(new Date(iso));
}

/** «2026-09-09» -> «miércoles 9 de septiembre». */
function diaEnPalabras(clave: string): string {
  const [anio, mes, dia] = clave.split('-').map(Number);
  // Mediodía UTC: da igual el desfase, nunca cae en el día de al lado.
  const fecha = new Date(Date.UTC(anio, mes - 1, dia, 12));
  return new Intl.DateTimeFormat('es-CO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(fecha);
}

/**
 * POR QUÉ NO SALIÓ, en palabras de recepción (6/11). Lo de Meta («(#131026)
 * Message undeliverable») lo lee el dueño y parece que el sistema falla, cuando
 * casi siempre es el número del paciente. Las razones que ya están escritas
 * para el panel (409: está por reprogramar, se acaba de mandar) se dejan tal
 * cual; lo técnico se queda en los registros del servidor.
 */
function porQueNoSalio(caught: unknown): string {
  if (caught instanceof ApiError && caught.status === 409) return caught.message;
  const texto = caught instanceof Error ? caught.message : '';
  if (/131026|undeliverable|not a valid whatsapp|no tiene whatsapp|incapable/i.test(texto)) {
    return 'Este número no recibe mensajes de WhatsApp. Puedes llamarlo o revisar el número en su ficha.';
  }
  return 'Esta vez no salió. El sistema lo vuelve a intentar solo en la próxima hora.';
}

export function RecordatoriosDeManana({ onCambio }: { onCambio?: () => void }) {
  const [items, setItems] = useState<CitaRecordatorio[]>([]);
  const [fecha, setFecha] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState<string | null>(null);
  /** La cita cuyo envío falló, con el porqué. */
  const [fallo, setFallo] = useState<{ id: string; porque: string } | null>(null);
  const [enLote, setEnLote] = useState<{ hechos: number; de: number } | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const datos = await api.get<{ items: CitaRecordatorio[]; fecha: string }>(
        '/api/appointments/recordatorios',
      );
      // `?? []` no es paranoia: si la ruta falla al compilar o cambia de
      // forma, la respuesta llega sin `items` y un `.filter` sobre undefined
      // tumba la pantalla entera con un error rojo que no explica nada.
      setItems(datos?.items ?? []);
      setFecha(datos?.fecha ?? null);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar las citas de mañana');
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  /**
   * LO MANDA EL BOT, desde el número del centro (6/11). Antes el botón abría el
   * WhatsApp de quien estuviera en el computador (`wa.me`) y marcaba la cita
   * como avisada aunque no se le diera enviar: la tarjeta pasaba a «esperando»
   * y el envío automático ya no la tomaba. Ahora la marca la pone el servidor
   * solo si Meta aceptó el mensaje, y la respuesta del paciente le llega al bot.
   */
  async function enviarUna(cita: CitaRecordatorio): Promise<boolean> {
    try {
      await api.post(`/api/appointments/${cita.id}/recordatorio`, {});
      return true;
    } catch (caught) {
      setFallo({ id: cita.id, porque: porQueNoSalio(caught) });
      return false;
    }
  }

  async function enviar(cita: CitaRecordatorio) {
    setTrabajando(cita.id);
    setFallo(null);
    await enviarUna(cita);
    await cargar();
    onCambio?.();
    setTrabajando(null);
  }

  /** Los que falten, uno detrás de otro. Se para en el primero que falle. */
  async function enviarTodos(lista: CitaRecordatorio[]) {
    setFallo(null);
    setEnLote({ hechos: 0, de: lista.length });
    for (const [i, cita] of lista.entries()) {
      setTrabajando(cita.id);
      if (!(await enviarUna(cita))) break;
      setEnLote({ hechos: i + 1, de: lista.length });
    }
    setTrabajando(null);
    setEnLote(null);
    await cargar();
    onCambio?.();
  }

  /**
   * El paciente contestó que sí. Esto no manda nada: solo apunta la respuesta.
   * El mensaje ya se le mandó, y mandarle otro para decirle lo que él acaba de
   * decirnos es hacerle perder el tiempo a los dos.
   */
  async function confirmar(cita: CitaRecordatorio) {
    setTrabajando(cita.id);
    try {
      await api.patch(`/api/appointments/${cita.id}/status`, { status: 'CONFIRMADA' });
      await cargar();
      onCambio?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos confirmar la cita');
    } finally {
      setTrabajando(null);
    }
  }

  /**
   * Tres grupos, en el orden en que se trabaja: a quién hay que avisar, de
   * quién se espera respuesta, y quién ya confirmó. Sin este orden hay que
   * leer la lista entera para saber qué falta.
   */
  const yaAvisado = (c: CitaRecordatorio) => Boolean(c.whatsappReminderSentAt) || Boolean(c.yaConfirmoHoy);
  const pendientes = items.filter((c) => !yaAvisado(c));
  const esperando = items.filter((c) => yaAvisado(c) && c.status !== 'CONFIRMADA');
  const confirmadas = items.filter((c) => yaAvisado(c) && c.status === 'CONFIRMADA');

  return (
    <div>
      <div className="rounded-2xl bg-brand-50 px-5 py-4">
        <p className="text-sm leading-relaxed text-brand-900">
          Citas de <strong>mañana{fecha ? `, ${diaEnPalabras(fecha)}` : ''}</strong>. El
          recordatorio sale solo desde el WhatsApp del centro: entre las 9 y las 10 a. m., y cada
          hora hasta las 8 p. m. para las citas que se agenden después. Si no quieres esperar,
          mándalo ya; cuando el paciente conteste, el bot confirma la cita.
        </p>
        {!cargando && pendientes.length > 1 && (
          <button
            type="button"
            onClick={() => void enviarTodos(pendientes)}
            disabled={Boolean(trabajando)}
            className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-2xl bg-brand-700 px-5 text-sm font-semibold text-white transition-colors hover:bg-brand-800 disabled:pointer-events-none disabled:opacity-60"
          >
            {enLote ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Send className="h-4 w-4" strokeWidth={2} aria-hidden />
            )}
            {enLote ? `Enviando ${enLote.hechos + 1} de ${enLote.de}…` : `Enviar ya a los ${pendientes.length} que faltan`}
          </button>
        )}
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
          <CalendarCheck className="mx-auto h-8 w-8 text-brand-300" strokeWidth={1.5} aria-hidden />
          <p className="mt-4 font-display text-lg">Mañana no hay citas</p>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
            Cuando alguien agende para mañana, aparecerá aquí para avisarle.
          </p>
        </div>
      )}

      {!cargando && items.length > 0 && pendientes.length === 0 && esperando.length === 0 && (
        <p className="mt-6 flex items-center gap-2 rounded-2xl bg-brand-700/10 px-5 py-4 text-sm font-medium text-brand-900">
          <Check className="h-4 w-4" strokeWidth={2.4} aria-hidden />
          {items.length === 1
            ? 'El paciente de mañana ya confirmó.'
            : `Los ${items.length} pacientes de mañana ya confirmaron.`}
        </p>
      )}

      {!cargando && esperando.length > 0 && (
        <p className="mt-6 flex items-center gap-2 rounded-2xl bg-accent-100/70 px-5 py-4 text-sm text-brand-900">
          <Hourglass className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
          {esperando.length === 1
            ? 'Falta que 1 paciente conteste al recordatorio.'
            : `Faltan ${esperando.length} pacientes por contestar al recordatorio.`}
        </p>
      )}

      <ul className="mt-6 space-y-4">
        {[...pendientes, ...esperando, ...confirmadas].map((cita) => {
          const avisado = yaAvisado(cita);
          const confirmada = cita.status === 'CONFIRMADA';
          /**
           * Tres estados y una sola acción visible en cada uno. La del día es
           * siempre el botón verde grande: pedir que confirme, o —cuando ya
           * contestó— mandarle la confirmación con la dirección. Lo demás va en
           * secundario para que no compita con ella.
           */
          const ocupado = trabajando === cita.id;

          return (
            <li
              key={cita.id}
              className={`rounded-3xl border p-6 ${
                confirmada
                  ? 'border-line bg-surface/60'
                  : avisado
                    ? 'border-accent-300 bg-surface'
                    : 'border-brand-200 bg-surface'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-display text-lg">
                    {cita.contactName}
                    {confirmada ? (
                      <span className="ml-2 rounded-full bg-brand-700/10 px-2.5 py-0.5 text-[0.65rem] font-normal text-brand-900">
                        Confirmada
                      </span>
                    ) : (
                      avisado && (
                        <span className="ml-2 rounded-full bg-accent-100 px-2.5 py-0.5 text-[0.65rem] font-normal text-accent-700">
                          Esperando respuesta
                        </span>
                      )
                    )}
                  </h3>
                  <p className="mt-0.5 text-sm text-muted">
                    {cita.service.name} · {formatPhone(cita.contactPhone)}
                  </p>
                </div>
                <span className="shrink-0 rounded-xl bg-cream px-3 py-1.5 text-sm font-semibold tabular-nums text-brand-900">
                  {soloHora(cita.startsAt)}
                </span>
              </div>

              <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
                {!avisado && (
                  <>
                    <button
                      type="button"
                      onClick={() => void enviar(cita)}
                      disabled={ocupado || Boolean(enLote)}
                      className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-[#25D366] px-6 text-base font-semibold text-white transition-colors hover:bg-[#1faa53] disabled:pointer-events-none disabled:opacity-60"
                    >
                      {ocupado ? (
                        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
                      ) : (
                        <MessageCircle className="h-5 w-5" strokeWidth={2} aria-hidden />
                      )}
                      Enviar recordatorio
                    </button>
                  </>
                )}

                {avisado && !confirmada && (
                  <>
                    {/*
                      Este botón NO manda nada: apunta que el paciente contestó
                      que sí. El mensaje con la dirección ya se le mandó, y ese
                      era el segundo envío que había que hacer por cada
                      paciente. Por eso tampoco es verde: el verde de WhatsApp
                      está reservado para lo que de verdad abre WhatsApp.
                    */}
                    <button
                      type="button"
                      onClick={() => void confirmar(cita)}
                      disabled={ocupado}
                      className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-brand-700 px-6 text-base font-semibold text-white transition-colors hover:bg-brand-800 disabled:pointer-events-none disabled:opacity-60"
                    >
                      {ocupado ? (
                        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
                      ) : (
                        <Check className="h-5 w-5" strokeWidth={2.4} aria-hidden />
                      )}
                      Confirmó que viene
                    </button>
                    <button
                      type="button"
                      onClick={() => void enviar(cita)}
                      disabled={ocupado || Boolean(enLote)}
                      title="Se lo vuelve a mandar el bot, si no ha contestado"
                      className="btn-outline min-h-12 px-4 text-sm"
                    >
                      <BellRing className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                      Insistir
                    </button>
                  </>
                )}

              </div>

              {/*
                Si el bot no pudo, el porqué en palabras de recepción. No hay
                «escribirle desde mi WhatsApp» (6/11, el dueño): todo lo manda
                el bot, y lo que no salió lo reintenta la pasada de cada hora.
              */}
              {fallo?.id === cita.id && (
                <p className="mt-4 rounded-2xl bg-accent-100/70 px-4 py-3 text-sm text-brand-900">{fallo.porque}</p>
              )}
            </li>
          );
        })}
      </ul>

      {!cargando && items.length > 0 && (
        <p className="mt-8 flex items-start gap-2 text-xs leading-relaxed text-muted">
          <BellRing className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
          Todos los recordatorios los manda el bot desde el WhatsApp del centro. Si alguno no sale,
          se vuelve a intentar solo en la próxima hora.
        </p>
      )}
    </div>
  );
}
