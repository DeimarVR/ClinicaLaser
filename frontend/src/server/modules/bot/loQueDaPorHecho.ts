import { getZonedParts } from '@/server/lib/datetime';

/**
 * «QUEDÓ CANCELADA» CUANDO DE VERDAD QUEDÓ CANCELADA (1/12, (nombre); 23-27/11,
 * (nombre), (nombre), (nombre) (nombre)).
 *
 * El portero de `cerrar` (ver `DA_POR_HECHO` en el cerebro) borraba toda
 * respuesta que dijera «quedó cancelada / agendada / registrada» si en ESE
 * mensaje ninguna herramienta había contestado «LISTO». Pensado para cazar la
 * mentira («queda programada» sin haber agendado nada), cazaba también la
 * verdad:
 *
 *   · (nombre): su cita se canceló en el mensaje anterior (que se cortó). En el
 *     siguiente el bot le dijo «su cita quedó cancelada» —cierto—, el portero
 *     lo borró dos veces y le salió «no alcancé a responderle».
 *   · (nombre), (nombre), (nombre) (nombre): dieron la cédula, el bot registró la ficha
 *     y dijo «quedó registrada». Eso no es la cita: es la ficha, y es verdad.
 *
 * Aquí se mira la agenda antes de dar algo por mentira. Solo se acepta lo que
 * la agenda confirma, con el día y la hora que diga la frase si los dice.
 */

export interface CitaParaComprobar {
  startsAt: Date;
  status: string;
  cancelledAt: Date | null;
  updatedAt: Date;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const UN_DIA_MS = 24 * 3_600_000;
const ACTIVAS = ['PENDIENTE', 'CONFIRMADA'];

function plano(texto: string): string {
  return texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Las frases del texto, sin partir «6:30 p. m.» por sus puntos. */
export function enFrasesConHora(texto: string): string[] {
  return (texto.match(/(?:\b[ap]\.\s?m\.|[^.!?\n])+[.!?]*/gi) ?? []).map((f) => f.trim()).filter(Boolean);
}

/** La hora que dice la frase, en minutos del día, o null. */
export function horaDeLaFrase(frase: string): number | null {
  const t = plano(frase);
  const conAmPm = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\b/.exec(t);
  const suelta = /\b(\d{1,2}):(\d{2})\b/.exec(t);
  const m = conAmPm ?? suelta;
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 23 || min > 59) return null;
  const tarde = conAmPm ? conAmPm[3] === 'p' : h >= 1 && h <= 7;
  if (tarde && h < 12) h += 12;
  if (conAmPm && conAmPm[3] === 'a' && h === 12) h = 0;
  return h * 60 + min;
}

/** «1 de diciembre» → { dia: 1, mes: 12 }. */
function diaDeLaFrase(frase: string): { dia: number; mes: number } | null {
  const m = new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${MESES.join('|')})\\b`).exec(plano(frase));
  return m ? { dia: Number(m[1]), mes: MESES.indexOf(m[2]) + 1 } : null;
}

/**
 * ¿Lo que dicen estas frases es cierto según la agenda? Todas tienen que
 * serlo. Las frases son las que ya cazó `DA_POR_HECHO`.
 */
export function esVerdadLoQueDice(
  frases: string[],
  citas: CitaParaComprobar[],
  zona: string,
  ahora = new Date(),
): boolean {
  if (!frases.length) return true;
  return frases.every((frase) => {
    const t = plano(frase);
    // Anunciar que se hace nunca es haberlo hecho.
    if (/\bprocedo\s+a\b/.test(t)) return false;
    const hora = horaDeLaFrase(frase);
    const dia = diaDeLaFrase(frase);
    const cuadra = (c: CitaParaComprobar) => {
      const p = getZonedParts(c.startsAt, zona);
      if (hora !== null && p.hour * 60 + p.minute !== hora) return false;
      if (dia && (p.day !== dia.dia || p.month !== dia.mes)) return false;
      return true;
    };
    const reciente = (d: Date | null) => !!d && ahora.getTime() - d.getTime() <= UN_DIA_MS;
    const activaQueViene = (c: CitaParaComprobar) => ACTIVAS.includes(c.status) && c.startsAt > ahora;

    if (/cancel/.test(t)) {
      return citas.some((c) => c.status === 'CANCELADA' && reciente(c.cancelledAt ?? c.updatedAt) && cuadra(c));
    }
    if (/confirm/.test(t)) {
      return citas.some((c) => c.status === 'CONFIRMADA' && c.startsAt > ahora && cuadra(c));
    }
    if (/(movid|reagend|reprogram|cambiad|cambie|pasad|trasladad|\bmovi\b)/.test(t)) {
      // Que la movió solo se cree con la hora nueva en la frase y un cambio de hoy.
      return hora !== null && citas.some((c) => activaQueViene(c) && cuadra(c) && reciente(c.updatedAt));
    }
    // Agendada, reservada, programada, guardada, apartada…
    return citas.some(
      (c) => activaQueViene(c) && cuadra(c) && (hora !== null || dia !== null || reciente(c.updatedAt)),
    );
  });
}
