'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarX2, Clock, Loader2, RotateCw } from 'lucide-react';
import { api } from '@/lib/apiClient';

/**
 * La hora de la cita, elegida de la agenda real.
 *
 * Antes era un `<input type="time">`: el relojito del navegador, con su rueda
 * de minutos uno por uno, que además no sabe nada de la agenda. Se podía
 * escribir una hora ya ocupada y el sistema solo protestaba al guardar —«ese
 * horario acaba de ser reservado»— con el paciente al teléfono esperando.
 *
 * Ahora se ofrecen los huecos que existen de verdad. Los ocupados aparecen
 * tachados y no se dejan tocar: se ven, para poder decir «a las 6:30 está
 * tomada, ¿a las 7?», que es justo la conversación que se tiene en el
 * mostrador. Es la misma grilla de la reserva pública y la de reagendar, con
 * los mismos datos, para que agendar sea lo mismo se haga desde donde se haga.
 */

export interface Hueco {
  /** "18:30" en hora local de la clínica. */
  time: string;
  startsAt: string;
  available: boolean;
  motivo?: 'ocupado' | 'pausa' | 'muy-pronto' | 'muy-lejos';
  /** Cuántos pacientes caben a la vez. Hoy son 2. */
  cupos?: number;
  /** Cuántos de esos siguen libres a esa hora. */
  cuposLibres?: number;
}

const MOTIVO: Record<string, string> = {
  ocupado: 'Ya está llena esa hora',
  pausa: 'Cae en la pausa del mediodía',
  'muy-pronto': 'Ya pasó',
  'muy-lejos': 'Demasiado lejos',
};

/** "18:30" -> "6:30 p. m.", que es como se lee la hora en el resto del panel. */
export function horaEnPalabras(time: string): string {
  const [h, m] = time.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return time;
  return new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit' }).format(
    new Date(2000, 0, 1, h, m),
  );
}

interface Props {
  /** "2026-09-11" */
  fecha: string;
  /** Sin tratamiento no hay duración, y sin duración no hay huecos. */
  serviceId: string;
  /** Hora elegida, "18:30". */
  valor: string;
  /**
   * `hora` para los formularios que mandan fecha y hora por separado;
   * `startsAt` para los que mandan el instante ya resuelto, como reagendar.
   * Va el instante que calculó el servidor, no uno armado en el navegador:
   * hacerlo aquí usaría la zona horaria del portátil.
   *
   * Se llama con los dos vacíos para SOLTAR la hora: es lo que hace esta grilla
   * cuando la que traía el formulario no está entre las libres.
   */
  onElegir: (hora: string, startsAt: string) => void;
  /** Para marcar en rojo desde el formulario. */
  invalido?: boolean;
  /** Se anuncia junto al primer botón, que es donde llega el foco al validar. */
  id?: string;
}

export function SelectorHueco({ fecha, serviceId, valor, onElegir, invalido, id }: Props) {
  const [huecos, setHuecos] = useState<Hueco[] | null>(null);
  const [cerrado, setCerrado] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [fallo, setFallo] = useState(false);
  /**
   * La hora que traía el formulario y que la agenda no ofrece libre.
   *
   * Se guarda solo para poder decirlo. Soltarla en silencio es casi igual de
   * malo que dejarla puesta: quien atiende ya le dijo al paciente «a las 3» y
   * no tiene por qué descubrir que el campo se vació al pulsar Agendar.
   */
  const [soltada, setSoltada] = useState<string | null>(null);

  const cargar = useCallback(
    (signal?: AbortSignal) => {
      // El aviso era de la grilla anterior: otra fecha u otro tratamiento se
      // juzgan con la respuesta que está por llegar, no con la vieja.
      setSoltada(null);

      if (!fecha || !serviceId) {
        setHuecos(null);
        return;
      }

      setCargando(true);
      setFallo(false);

      void api
        .get<{ days: Array<{ date: string; open: boolean; slots: Hueco[] }> }>(
          `/api/availability?serviceId=${encodeURIComponent(serviceId)}&from=${fecha}&days=1`,
          { signal },
        )
        .then((datos) => {
          const dia = datos?.days?.[0];
          setCerrado(!dia?.open);
          setHuecos(dia?.slots ?? []);
        })
        .catch((caught) => {
          // Abortar al cambiar de fecha no es un fallo: es la petición vieja.
          if (signal?.aborted || (caught as Error)?.name === 'AbortError') return;
          setHuecos(null);
          setFallo(true);
        })
        .finally(() => {
          if (!signal?.aborted) setCargando(false);
        });
    },
    [fecha, serviceId],
  );

  useEffect(() => {
    const control = new AbortController();
    cargar(control.signal);
    return () => control.abort();
  }, [cargar]);

  /**
   * Una hora que la agenda no da por libre no se queda puesta.
   *
   * El formulario puede llegar con la hora ya escrita —«agéndame a (nombre) el
   * jueves a las 3» la trae del asistente— y esa hora no salió de ninguna
   * casilla: puede estar ocupada, caer en la pausa o ser de un día en el que el
   * centro no atiende. Si se deja, la validación pasa porque hay hora, y el
   * choque lo canta el servidor al guardar, con el paciente al teléfono.
   *
   * Solo se juzga con una respuesta de la agenda en la mano, y eso son dos
   * condiciones: `huecos` en null es «todavía no se sabe» —falta el
   * tratamiento, o la consulta falló—, y `cargando` con huecos ya puestos
   * significa que lo que hay en pantalla es la grilla de la combinación
   * anterior. Soltar la hora en cualquiera de esos dos momentos sería tirar lo
   * que entendió el asistente por no haber esperado.
   */
  useEffect(() => {
    if (huecos === null || cargando || !valor) return;

    if (huecos.some((hueco) => hueco.available && hueco.time === valor)) {
      setSoltada(null);
      return;
    }

    setSoltada(valor);
    onElegir('', '');
    /*
     * `onElegir` queda fuera de las dependencias a propósito: los formularios la
     * pasan como una función nueva en cada render y meterla aquí repetiría el
     * efecto sin que haya cambiado nada.
     */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [huecos, cargando, valor]);

  if (!serviceId) {
    return (
      <p className="rounded-2xl border border-dashed border-line px-4 py-5 text-sm text-muted">
        Elige primero el tratamiento: de ahí sale cuánto dura la cita, y sin eso no se sabe qué
        horarios quedan libres.
      </p>
    );
  }

  if (cargando && !huecos) {
    return (
      <p className="flex items-center gap-2 px-1 py-5 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Buscando horarios…
      </p>
    );
  }

  if (fallo) {
    return (
      <div className="rounded-2xl bg-red-50 px-4 py-4 text-sm text-red-700">
        <p>No pudimos consultar la agenda.</p>
        <button
          type="button"
          onClick={() => cargar()}
          className="mt-2 inline-flex items-center gap-1.5 font-medium underline underline-offset-2"
        >
          <RotateCw className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
          Reintentar
        </button>
      </div>
    );
  }

  /**
   * Lo que se le dice a la persona cuando la hora se suelta.
   *
   * Va en rojo y dentro del flujo del campo, no como texto de ayuda: es un
   * cambio que hizo la pantalla sola y pide hacer algo —elegir otra hora—.
   * `role="alert"` porque aparece después, cuando llega la respuesta de la
   * agenda, y puede que en ese momento se esté mirando otro campo.
   */
  const aviso = soltada && (
    <p
      role="alert"
      className="mb-2.5 rounded-xl bg-red-50 px-3 py-2 text-xs leading-relaxed text-red-700"
    >
      Quitamos las <strong>{horaEnPalabras(soltada)}</strong>:{' '}
      {cerrado ? 'ese día el centro no atiende.' : 'ese horario no está libre.'} Elige otra hora.
    </p>
  );

  /**
   * Se muestran los libres y los ocupados. Los demás motivos —la pausa, lo que
   * ya pasó— se esconden: una casilla muerta que nunca se va a poder tocar solo
   * alarga la lista y hace dudar de si el sistema está fallando.
   */
  const visibles = (huecos ?? []).filter((h) => h.available || h.motivo === 'ocupado');
  const libres = visibles.filter((h) => h.available);

  /**
   * Un horario donde ya hay alguien, pero todavía cabe otro.
   *
   * Se atiende a dos pacientes a la vez, así que un horario con una cita sigue
   * estando libre. Pero «libre» y «libre a medias» no son lo mismo para quien
   * está agendando: poner ahí al segundo paciente es una decisión —¿alcanzan
   * las manos?, ¿es un procedimiento largo?— y hay que poder tomarla viendo el
   * dato, no descubrirla después mirando la agenda del día.
   */
  const media = (hueco: Hueco) =>
    hueco.available &&
    hueco.cupos !== undefined &&
    hueco.cuposLibres !== undefined &&
    hueco.cuposLibres < hueco.cupos;

  const doblados = visibles.filter(media).length;

  /**
   * ¿Esta casilla se pinta como la elegida?
   *
   * Mira `available` además de la hora, y por eso existe: un hueco ocupado con
   * la misma hora que `valor` se pintaba morado —elegido— y tachado a la vez,
   * así que la casilla de las 3:00 p. m. decía «esta es la cita» encima de un
   * horario lleno. Ahora el resaltado solo lo puede llevar un hueco libre.
   */
  const estaElegido = (hueco: Hueco) => hueco.available && valor === hueco.time;

  if (cerrado || visibles.length === 0) {
    return (
      <div>
        {aviso}
        <div
          className={`rounded-2xl border border-dashed px-4 py-6 text-center ${
            invalido ? 'border-red-300 bg-red-50/40' : 'border-line'
          }`}
        >
          <CalendarX2 className="mx-auto h-6 w-6 text-brand-300" strokeWidth={1.5} aria-hidden />
          <p className="mt-2 text-sm text-muted">
            {cerrado
              ? 'Ese día el centro no atiende. Prueba con otra fecha.'
              : 'Ese día ya no queda ningún horario libre. Prueba con otra fecha.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div>
      {aviso}
      <p className="mb-2.5 flex items-center gap-2 text-xs text-muted">
        <Clock className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
        {libres.length === 0
          ? 'No queda ningún horario libre ese día'
          : `${libres.length} ${libres.length === 1 ? 'horario libre' : 'horarios libres'}`}
      </p>

      <div
        className={`grid grid-cols-3 gap-2 sm:grid-cols-4 ${
          invalido ? 'rounded-2xl p-2 ring-1 ring-red-300' : ''
        }`}
      >
        {visibles.map((hueco, indice) => (
          <button
            key={hueco.startsAt}
            id={indice === 0 ? id : undefined}
            type="button"
            disabled={!hueco.available}
            onClick={() => onElegir(hueco.time, hueco.startsAt)}
            aria-pressed={estaElegido(hueco)}
            title={
              hueco.available
                ? media(hueco)
                  ? `Ya hay 1 paciente a esa hora. Este sería el segundo, que es el máximo.`
                  : undefined
                : MOTIVO[hueco.motivo ?? ''] ?? 'No disponible'
            }
            aria-label={
              hueco.available
                ? media(hueco)
                  ? `${horaEnPalabras(hueco.time)}, queda 1 cupo de ${hueco.cupos}`
                  : horaEnPalabras(hueco.time)
                : `${horaEnPalabras(hueco.time)}, sin cupo`
            }
            className={`min-h-11 rounded-xl border px-1 py-1 text-sm font-medium tabular-nums leading-tight transition-colors ${
              estaElegido(hueco)
                ? 'border-brand-700 bg-brand-700 text-white'
                : hueco.available
                  ? media(hueco)
                    ? 'border-accent-300 bg-accent-100/40 hover:border-accent-500'
                    : 'border-line bg-surface hover:border-brand-400'
                  : 'cursor-not-allowed border-line bg-brand-50/60 text-ink/40 line-through'
            }`}
          >
            {horaEnPalabras(hueco.time)}
            {media(hueco) && (
              <span
                className={`block text-[0.65rem] font-normal ${
                  estaElegido(hueco) ? 'text-white/80' : 'text-accent-700'
                }`}
              >
                queda 1
              </span>
            )}
          </button>
        ))}
      </div>

      {(visibles.length > libres.length || doblados > 0) && (
        <p className="mt-2.5 text-xs leading-relaxed text-muted">
          {doblados > 0 && (
            <>
              Los de <span className="text-accent-700">«queda 1»</span> ya tienen un paciente: el
              centro atiende hasta 2 a la vez, así que ahí entraría el segundo.{' '}
            </>
          )}
          {visibles.length > libres.length && 'Los tachados ya están llenos. '}
          El horario es el del centro: no se puede agendar fuera de él.
        </p>
      )}
    </div>
  );
}
