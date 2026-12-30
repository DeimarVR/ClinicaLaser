'use client';

import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent } from 'react';
import type { AppointmentListItem, AppointmentStatus } from '@/lib/types';
import { recienTraida } from '@/lib/citaDelCalendario';
import type { Festivo } from '@/lib/festivos';
import {
  aHora,
  diaCorto,
  diaDeLaSemana,
  enLaClinica,
  horaCorta,
  rangoVisible,
  tramosCerrados,
  ubicarPorMedico,
  type HorarioSemanal,
} from '@/lib/semanaDeCitas';
import type { MedicoDelPanel } from '@/lib/medicoElegido';

/** Alto de una hora, en píxeles. 40 deja ver una jornada entera sin bajar. */
const ALTO_HORA = 40;

/** Los colores de cada estado, los mismos de la lista. */
const COLOR: Record<Exclude<AppointmentStatus, 'CANCELADA'>, string> = {
  PENDIENTE: 'border-accent-400 bg-accent-100',
  CONFIRMADA: 'border-brand-700 bg-brand-100',
  COMPLETADA: 'border-leaf-400 bg-leaf-100',
  NO_ASISTIO: 'border-muted/40 bg-line/60 text-muted',
};

export const LEYENDA: Array<{ etiqueta: string; clase: string }> = [
  { etiqueta: 'Sin confirmar (claro)', clase: 'border-dashed border-brand-400 bg-brand-50' },
  { etiqueta: 'Confirmada (oscuro)', clase: 'border-brand-800 bg-brand-700' },
  { etiqueta: 'Atendida', clase: COLOR.COMPLETADA },
  { etiqueta: 'No asistió', clase: COLOR.NO_ASISTIO },
  { etiqueta: 'Por reprogramar', clase: 'border-dashed border-rose-400 bg-rose-50' },
];

/**
 * La cita POR REPROGRAMAR (3/11): al paciente se le pidió otro día porque ese
 * no se atiende. Rayada en rosado para que en recepción se vea que esa persona
 * no viene, aunque la cita siga ahí hasta que escoja.
 */
const POR_REPROGRAMAR = 'border-dashed border-rose-400 bg-rose-50';
const RAYADO_ROSADO: CSSProperties = {
  backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 6px, rgb(244 63 94 / 0.07) 6px 12px)',
};

/** El texto del «title» de una cita por reprogramar. */
export function motivoDeReprogramar(cita: AppointmentListItem): string {
  const p = cita.porReprogramar;
  if (!p) return '';
  const porque =
    p.motivo === 'festivo'
      ? 'cae en día festivo'
      : p.motivo === 'equipo'
        ? 'lo pidió el equipo'
        : p.motivo === 'paciente'
          ? 'el paciente avisó que no puede ir'
          : p.motivo === 'cierre'
            ? 'la clínica no atiende ese día'
            : 'la doctora cerró el día';
  const aviso = !p.avisado
    ? ' No se le pudo escribir: hay que llamarlo.'
    : p.segundoAviso
      ? ` Segundo aviso: ${new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short' }).format(new Date(p.segundoAviso))}.`
      : '';
  if (p.motivo === 'paciente') return `Quedó por reprogramar: ${porque}.${aviso}`;
  return `Se le pidió escoger otro día (${porque}).${aviso}`;
}

/** Rayado de lo que está cerrado: fuera de horario, pausa o un día bloqueado. */
/**
 * EL COLOR DE CADA MÉDICO (23/12), y lo pidieron así: la confirmada, llena y
 * oscura; la que falta por confirmar, clara y con el borde punteado. Se
 * distinguen por la luz y el borde, no solo por el tono. Atendida y No asistió
 * siguen con su color de estado: ahí lo que importa es que ya pasó.
 */
function estiloDelMedico(
  status: AppointmentStatus,
  color: string | undefined,
): { clase: string; estilo: CSSProperties; oscura: boolean } | null {
  if (!color || (status !== 'PENDIENTE' && status !== 'CONFIRMADA')) return null;
  if (status === 'CONFIRMADA') {
    return { clase: 'text-white', estilo: { background: color, borderColor: color }, oscura: true };
  }
  return {
    clase: 'border border-dashed',
    estilo: { background: `${color}1F`, borderColor: color, borderLeftWidth: 3, borderLeftStyle: 'solid' },
    oscura: false,
  };
}

const RAYADO: CSSProperties = {
  backgroundImage:
    'repeating-linear-gradient(45deg, rgb(var(--line) / 0.45) 0 6px, rgb(var(--line) / 0.95) 6px 12px)',
};

export interface Bloqueo {
  id: string;
  startsAt: string;
  endsAt: string;
  reason: string | null;
}

interface Props {
  /** Las claves de los días que se muestran: uno (vista día) o siete (semana). */
  dias: string[];
  citas: AppointmentListItem[];
  /** Los médicos de la agenda, en su orden. Con dos o más, cada día lleva un carril por médico. */
  medicos?: MedicoDelPanel[];
  horario: HorarioSemanal;
  bloqueos: Bloqueo[];
  cerradosDoctora: string[];
  /**
   * Los festivos de los días que se ven (31/10). Se avisan pero NO se rayan:
   * el bot y la web no los ofrecen, y el equipo sí puede agendar si lo necesita.
   */
  festivos?: Festivo[];
  /** Hoy en la clínica, «2026-10-27». */
  hoy: string;
  onCita: (cita: AppointmentListItem) => void;
  /** Un espacio libre: el día y la hora («15:30») donde se tocó. */
  onEspacio: (dia: string, hora: string) => void;
}

/**
 * El calendario de Citas (27/10): la semana o el día en columnas, con cada
 * cita en su hora y del largo que dura.
 *
 * Las CANCELADAS no salen: dejaron libre su espacio, y pintarlas encima de la
 * que se agendó en su lugar taparía la que sí viene. Siguen en la vista Lista.
 */
export function CalendarioCitas({ dias, citas, medicos = [], horario, bloqueos, cerradosDoctora, festivos = [], hoy, onCita, onEspacio }: Props) {
  const vigentes = useMemo(() => citas.filter((c) => c.status !== 'CANCELADA'), [citas]);
  const rango = useMemo(() => rangoVisible(dias, horario, vigentes), [dias, horario, vigentes]);
  const horas = useMemo(() => {
    const lista: number[] = [];
    for (let m = rango.desde; m < rango.hasta; m += 60) lista.push(m);
    return lista;
  }, [rango]);
  const alto = ((rango.hasta - rango.desde) / 60) * ALTO_HORA;
  const aPx = (minutos: number) => ((minutos - rango.desde) / 60) * ALTO_HORA;

  /* La raya de «ahora», que avanza sola mientras la pantalla está abierta. */
  const [ahora, setAhora] = useState(() => enLaClinica(new Date()));
  useEffect(() => {
    const t = setInterval(() => setAhora(enLaClinica(new Date())), 60_000);
    return () => clearInterval(t);
  }, []);

  const cerrados = new Set(cerradosDoctora);
  const festivoDelDia = new Map(festivos.map((f) => [f.fecha, f.nombre]));
  const unDia = dias.length === 1;

  /** Lo bloqueado de un día (festivos, vacaciones), recortado a ese día. */
  function bloqueosDelDia(dia: string) {
    return bloqueos
      .map((b) => {
        const ini = enLaClinica(b.startsAt);
        const fin = enLaClinica(b.endsAt);
        if (ini.dia > dia || fin.dia < dia) return null;
        const desde = ini.dia < dia ? rango.desde : ini.minutos;
        const hasta = fin.dia > dia ? rango.hasta : fin.minutos;
        return { id: b.id, motivo: b.reason, desde: Math.max(desde, rango.desde), hasta: Math.min(hasta, rango.hasta) };
      })
      .filter((b): b is NonNullable<typeof b> => Boolean(b) && b!.hasta > b!.desde);
  }

  function tocarColumna(dia: string, evento: MouseEvent<HTMLDivElement>) {
    // Solo el fondo: las citas tienen su propio clic.
    if (evento.target !== evento.currentTarget) return;
    const y = evento.clientY - evento.currentTarget.getBoundingClientRect().top;
    const minutos = rango.desde + Math.floor(((y / ALTO_HORA) * 60) / 30) * 30;
    const cerradoAhi =
      tramosCerrados(dia, horario, rango).some((t) => minutos >= t.desde && minutos < t.hasta) ||
      bloqueosDelDia(dia).some((b) => minutos >= b.desde && minutos < b.hasta);
    // Lo que ya pasó o está cerrado no se ofrece: el sistema no lo agendaría.
    const yaPaso = dia < ahora.dia || (dia === ahora.dia && minutos <= ahora.minutos);
    if (cerradoAhi || yaPaso) return;
    onEspacio(dia, aHora(minutos));
  }

  return (
    <div className="overflow-x-auto rounded-2xl border border-line bg-surface">
      <div
        className="grid"
        style={{
          gridTemplateColumns: `3.5rem repeat(${dias.length}, minmax(${unDia ? '0' : '7.5rem'}, 1fr))`,
          minWidth: unDia ? undefined : '56rem',
        }}
      >
        {/* Cabecera: el día y, si la doctora lo cerró, dicho. */}
        <div className="sticky left-0 z-10 border-b border-line bg-surface" />
        {dias.map((dia) => {
          const esHoy = dia === hoy;
          return (
            <div
              key={dia}
              className={`border-b border-l border-line px-1 py-2 text-center ${esHoy ? 'bg-brand-50' : ''}`}
            >
              <p className="text-[11px] uppercase tracking-wider text-muted">{diaCorto(dia)}</p>
              <p
                className={`mx-auto mt-0.5 grid h-8 w-8 place-items-center rounded-full font-display text-xl leading-none ${
                  esHoy ? 'bg-brand-700 text-white' : 'text-ink'
                }`}
              >
                {Number(dia.slice(8))}
              </p>
              {!horario[diaDeLaSemana(dia)] && (
                <p className="mt-0.5 text-[10.5px] text-muted">Cerrado</p>
              )}
              {cerrados.has(dia) && (
                <p className="mt-0.5 text-[10.5px] font-medium text-accent-700">Doctora: cerrado</p>
              )}
              {festivoDelDia.has(dia) && (
                <p
                  className="mx-auto mt-1 w-fit max-w-full truncate rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-medium text-amber-900"
                  title={`Festivo: ${festivoDelDia.get(dia)}. El bot y la web no agendan este día.`}
                >
                  Festivo{unDia ? ` · ${festivoDelDia.get(dia)}` : ''}
                </p>
              )}
            </div>
          );
        })}

        {/* Las horas, a la izquierda. */}
        <div className="sticky left-0 z-10 bg-surface" style={{ height: alto }}>
          {horas.map((m, i) => (
            <div key={m} className="relative" style={{ height: ALTO_HORA }}>
              {i > 0 && (
                <span className="absolute -top-2 right-2 whitespace-nowrap text-[11px] text-muted">
                  {horaCorta(m)}
                </span>
              )}
            </div>
          ))}
        </div>

        {dias.map((dia) => {
          const ubicadas = ubicarPorMedico(dia, vigentes, medicos.length > 1 ? medicos.length : 1, (c) =>
            Math.max(0, medicos.findIndex((m) => m.id === c.service.professional?.id)),
          );
          return (
            <div
              key={dia}
              onClick={(e) => tocarColumna(dia, e)}
              className="relative cursor-pointer border-l border-line"
              style={{
                height: alto,
                backgroundImage: `repeating-linear-gradient(to bottom, transparent 0 ${ALTO_HORA - 1}px, rgb(var(--line)) ${ALTO_HORA - 1}px ${ALTO_HORA}px)`,
              }}
            >
              {/* Festivo: un tinte, no un rayado. Se puede tocar y agendar igual. */}
              {festivoDelDia.has(dia) && (
                <div aria-hidden className="pointer-events-none absolute inset-0 bg-amber-50/70" />
              )}
              {tramosCerrados(dia, horario, rango).map((t) => (
                <div
                  key={`c${t.desde}`}
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0"
                  style={{ ...RAYADO, top: aPx(t.desde), height: aPx(t.hasta) - aPx(t.desde) }}
                />
              ))}
              {bloqueosDelDia(dia).map((b) => (
                <div
                  key={b.id}
                  className="pointer-events-none absolute inset-x-0"
                  style={{ ...RAYADO, top: aPx(b.desde), height: aPx(b.hasta) - aPx(b.desde) }}
                >
                  <span className="m-1 inline-block rounded bg-surface/90 px-1.5 py-0.5 text-[10.5px] text-muted">
                    Bloqueado{b.motivo ? ` · ${b.motivo}` : ''}
                  </span>
                </div>
              ))}

              {ubicadas.map(({ cita, desde, hasta, izquierda, ancho }) => {
                // Menos de una hora no da para dos renglones: va todo en uno.
                const corta = aPx(hasta) - aPx(desde) < 36;
                const nueva = recienTraida(cita);
                const reprogramar = Boolean(cita.porReprogramar);
                const delMedico = reprogramar ? null : estiloDelMedico(cita.status, cita.service.professional?.color);
                return (
                  <button
                    key={cita.id}
                    type="button"
                    onClick={() => onCita(cita)}
                    title={`${cita.contactName} · ${horaCorta(desde)} · ${cita.service.name}${
                      cita.service.professional ? ` · ${cita.service.professional.label}` : ''
                    }${cita.status === 'CONFIRMADA' ? ' · Confirmada' : cita.status === 'PENDIENTE' ? ' · Sin confirmar' : ''}${
                      reprogramar ? ` · ${motivoDeReprogramar(cita)}` : ''
                    }`}
                    className={`absolute overflow-hidden rounded-lg border-l-[3px] px-1.5 py-1 text-left text-[11.5px] leading-tight shadow-sm transition-shadow hover:shadow-lift ${
                      reprogramar
                        ? POR_REPROGRAMAR
                        : delMedico
                          ? delMedico.clase
                          : COLOR[cita.status as Exclude<AppointmentStatus, 'CANCELADA'>]
                    } ${nueva ? 'ring-1 ring-leaf-400' : ''}`}
                    style={{
                      ...(reprogramar ? RAYADO_ROSADO : {}),
                      ...(delMedico ? delMedico.estilo : {}),
                      top: aPx(desde) + 1,
                      height: Math.max(aPx(hasta) - aPx(desde) - 2, 18),
                      left: `calc(${izquierda * 100}% + 2px)`,
                      width: `calc(${ancho * 100}% - 4px)`,
                    }}
                  >
                    <span className={`block truncate font-semibold ${delMedico?.oscura ? 'text-white' : 'text-ink'}`}>
                      {cita.contactName}
                      {(corta || unDia) && (
                        <span className={`font-normal ${delMedico?.oscura ? 'text-white/85' : 'text-muted'}`}> · {horaCorta(desde)}</span>
                      )}
                    </span>
                    {reprogramar && !corta && (
                      <span className="block truncate font-medium text-rose-800">↻ Por reprogramar</span>
                    )}
                    {!corta && (
                      <span className={`block truncate ${delMedico?.oscura ? 'text-white/85' : 'text-muted'}`}>
                        {unDia ? cita.service.name : `${horaCorta(desde)} · ${cita.service.name}`}
                      </span>
                    )}
                  </button>
                );
              })}

              {dia === ahora.dia && ahora.minutos >= rango.desde && ahora.minutos <= rango.hasta && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 z-[1] h-0.5 bg-red-500"
                  style={{ top: aPx(ahora.minutos) }}
                >
                  <span className="absolute -left-1 -top-1 h-2.5 w-2.5 rounded-full bg-red-500" />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
