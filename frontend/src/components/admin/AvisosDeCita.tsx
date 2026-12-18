'use client';

import { useState } from 'react';
import { Bell, CalendarClock, Mail } from 'lucide-react';
import { EN_LA_LISTA, type TipoDeAviso } from '@/lib/avisosDeCita';
import { formatDateTime } from '@/lib/format';

/**
 * Los avisos de cita (confirmación, recordatorio, cambio de hora…) en la
 * sección WhatsApp: una línea en la lista de conversaciones y una tarjeta en
 * el hilo, con el texto que de verdad le llegó al paciente plegado debajo.
 */

type EstadoDeEntrega = 'sent' | 'delivered' | 'read' | 'failed';

export interface ResumenDeAviso {
  tipo: TipoDeAviso;
  cuando: string | null;
  servicio: string | null;
  entrega: EstadoDeEntrega | null;
}

export interface AvisoDelHilo {
  tipo: TipoDeAviso;
  titulo: string;
  servicio: string | null;
  cuando: string | null;
  texto: string;
  quien: 'panel' | 'automatico';
}

interface Entrega {
  estado: EstadoDeEntrega;
  en: string;
  motivo: string | null;
}

/** Fecha corta de la cita para los avisos: «lun 26 oct, 4:30 p. m.». */
function cuandoCorto(iso: string): string {
  const dia = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', weekday: 'short' })
    .format(new Date(iso))
    .replace('.', '');
  return `${dia} ${formatDateTime(iso)}`;
}

const ENTREGA_CORTA: Record<'sent' | 'delivered' | 'read' | 'failed', string> = {
  sent: 'enviado ✓',
  delivered: 'entregado ✓✓',
  read: 'leído ✓✓',
  failed: 'NO LLEGÓ',
};

/** En la lista: «Se le envió la confirmación de cita · lun 26 oct, 4:30 p. m. · leído ✓✓». */
export function ResumenDelAviso({ aviso }: { aviso: ResumenDeAviso }) {
  return (
    <p className="mt-2 inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-xl border border-brand-100 bg-brand-50 px-3 py-1.5 text-xs text-brand-900">
      <Mail className="h-3.5 w-3.5 shrink-0 text-brand-700" strokeWidth={1.8} aria-hidden />
      <span>
        Se le envió <span className="font-semibold">{EN_LA_LISTA[aviso.tipo]}</span>
      </span>
      {aviso.cuando && <span>· {cuandoCorto(aviso.cuando)}</span>}
      {aviso.entrega && (
        <span className={`font-semibold ${aviso.entrega === 'failed' ? 'text-red-700' : 'text-brand-700'}`}>
          · {ENTREGA_CORTA[aviso.entrega]}
        </span>
      )}
    </p>
  );
}

/**
 * En el hilo: el aviso como tarjeta corta —qué fue, de qué cita, si llegó— y
 * el texto que de verdad recibió el paciente, plegado. Antes era una burbuja
 * con una carta que ni siquiera era la que le llegó.
 */
export function TarjetaDeAviso({
  aviso,
  enviadoEn,
  atendidoPor,
  entrega,
}: {
  aviso: AvisoDelHilo;
  enviadoEn: string;
  atendidoPor: string | null;
  entrega: Entrega | null | undefined;
}) {
  const [abierto, setAbierto] = useState(false);
  const Icono = aviso.tipo === 'recordatorio' || aviso.tipo === 'confirmar-asistencia' ? Bell : aviso.tipo === 'confirmacion' || aviso.tipo === 'valoracion-virtual' ? Mail : CalendarClock;
  const fallo = entrega?.estado === 'failed';
  return (
    <div
      className={`w-full max-w-[88%] rounded-2xl border border-l-4 bg-surface px-4 py-3 shadow-sm ${
        fallo ? 'border-red-200 border-l-red-600' : 'border-brand-100 border-l-brand-700'
      }`}
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-brand-900">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-700">
          <Icono className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
        </span>
        {aviso.titulo}
      </p>
      {(aviso.servicio || aviso.cuando) && (
        <p className="mt-1 text-sm text-ink">
          {[aviso.servicio, aviso.cuando ? formatDateTime(aviso.cuando) : null].filter(Boolean).join(' · ')}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>
          {aviso.quien === 'panel' ? `Lo envió ${atendidoPor ?? 'alguien del centro'}` : 'Automático'} ·{' '}
          {formatDateTime(enviadoEn)} ·{' '}
          <button
            type="button"
            onClick={() => setAbierto((v) => !v)}
            className="font-semibold text-brand-700 underline"
          >
            {abierto ? 'ocultar mensaje' : 'ver mensaje'}
          </button>
        </span>
        <span
          className={`rounded-full px-2.5 py-0.5 font-semibold ${
            fallo
              ? 'bg-red-50 text-red-700'
              : entrega
                ? 'bg-brand-100 text-brand-700'
                : 'bg-line/70 text-muted'
          }`}
        >
          {entrega ? ENTREGA_CORTA[entrega.estado] : 'sin confirmar entrega'}
        </span>
      </div>
      {fallo && (
        <p className="mt-2 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700">
          No le llegó: {entrega?.motivo}
        </p>
      )}
      {abierto && (
        <p className="mt-2 whitespace-pre-line rounded-xl bg-cream px-3 py-2.5 text-xs leading-relaxed text-muted">
          {aviso.texto}
        </p>
      )}
    </div>
  );
}
