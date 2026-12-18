import { env } from '@/server/config/env';
import { addDays, parseZonedDateTime, toZonedDateKey } from '@/server/lib/datetime';
import { createLogger } from '@/server/lib/logger';
import { prisma } from '@/server/lib/prisma';
import { getHoursByDay } from '@/server/services/availability';

const log = createLogger('agenda-cierres-centro');

/**
 * Los días en que el CENTRO ENTERO no atiende, por un bloqueo (`Blackout`).
 *
 * El bloqueo ya tapaba esos días en la agenda —ni el bot, ni la web, ni el
 * panel agendan ahí—, pero el bot no sabía POR QUÉ no había horas. Al que
 * pedía el 2 de enero le decía «ese día no hay» y le ofrecía el 8, como si la
 * agenda estuviera llena (18/12, cierre de fin de año del 31/12 al 7/1). Con
 * esto el bot puede decir que el centro está cerrado esos días.
 *
 * Solo cuentan los días que el bloqueo tapa ENTEROS (todo el horario de ese
 * día). Un bloqueo de 7 a 5 por un procedimiento deja abierta la última hora,
 * y decirle a alguien «ese día estamos cerrados» sería mentirle.
 */
export interface CierreDelCentro {
  /** Primer día cerrado, AAAA-MM-DD en hora de la clínica. */
  desde: string;
  /** Último día cerrado (incluido). */
  hasta: string;
}

/** Cuántos días se recorren como mucho por bloqueo: unas vacaciones largas, no un año. */
const MAX_DIAS = 90;

/**
 * Los cierres que tocan algún día entre `desde` y `hasta` (los dos incluidos),
 * cada uno ENTERO aunque empiece antes o termine después: si alguien pide el 2
 * de enero se le dice «del 31 de diciembre al 7 de enero», no «el 2».
 *
 * Nunca lanza: si la base falla se devuelve vacío y el bot sigue como antes.
 */
export async function cierresDelCentro(desde: string, hasta: string): Promise<CierreDelCentro[]> {
  const zona = env.CLINIC_TIMEZONE;
  try {
    const inicio = parseZonedDateTime(desde, '00:00', zona);
    const fin = parseZonedDateTime(toZonedDateKey(addDays(parseZonedDateTime(hasta, '12:00', zona), 1), zona), '00:00', zona);
    const bloqueos = await prisma.blackout.findMany({
      where: { startsAt: { lt: fin }, endsAt: { gt: inicio } },
      orderBy: { startsAt: 'asc' },
      select: { startsAt: true, endsAt: true },
    });
    if (!bloqueos.length) return [];
    const horario = await getHoursByDay();

    const cierres: CierreDelCentro[] = [];
    for (const b of bloqueos) {
      let dia = toZonedDateKey(b.startsAt, zona);
      let tramo: CierreDelCentro | null = null;
      for (let i = 0; i < MAX_DIAS; i += 1) {
        const ceroHoras = parseZonedDateTime(dia, '00:00', zona);
        if (ceroHoras.getTime() >= b.endsAt.getTime()) break;
        const siguiente = toZonedDateKey(addDays(parseZonedDateTime(dia, '12:00', zona), 1), zona);
        const horas = horario[new Date(`${dia}T12:00:00Z`).getUTCDay()];
        /* Un día sin horario (el domingo) no corta el cierre si el bloqueo lo cubre entero. */
        const abre = horas ? parseZonedDateTime(dia, horas.open, zona) : ceroHoras;
        const cierra = horas ? parseZonedDateTime(dia, horas.close, zona) : parseZonedDateTime(siguiente, '00:00', zona);
        const tapado = b.startsAt.getTime() <= abre.getTime() && b.endsAt.getTime() >= cierra.getTime();
        if (tapado) {
          if (tramo) tramo.hasta = dia;
          else tramo = { desde: dia, hasta: dia };
        } else if (tramo) {
          cierres.push(tramo);
          tramo = null;
        }
        dia = siguiente;
      }
      if (tramo) cierres.push(tramo);
    }

    /* Dos bloqueos seguidos o encimados se dicen como uno solo. */
    const juntos: CierreDelCentro[] = [];
    for (const c of cierres.sort((a, b) => a.desde.localeCompare(b.desde))) {
      const ultimo = juntos[juntos.length - 1];
      const diaDespues = ultimo
        ? toZonedDateKey(addDays(parseZonedDateTime(ultimo.hasta, '12:00', zona), 1), zona)
        : null;
      if (ultimo && diaDespues && c.desde <= diaDespues) {
        if (c.hasta > ultimo.hasta) ultimo.hasta = c.hasta;
      } else {
        juntos.push({ ...c });
      }
    }
    return juntos.filter((c) => c.hasta >= desde && c.desde <= hasta);
  } catch (fallo) {
    log.warn('no se pudieron leer los cierres del centro', { detalle: String(fallo).slice(0, 150) });
    return [];
  }
}

/** El cierre que contiene ese día, si hay uno. */
export function cierreQueContiene(cierres: CierreDelCentro[], dia: string): CierreDelCentro | null {
  return cierres.find((c) => c.desde <= dia && dia <= c.hasta) ?? null;
}
