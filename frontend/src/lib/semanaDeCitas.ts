/**
 * Las cuentas del calendario de Citas (27/10): qué días mostrar, qué horas,
 * dónde cae cada cita y cómo se reparten las que se pisan.
 *
 * Todo se calcula en la zona de la CLÍNICA, no en la del navegador: alguien
 * mirando la agenda desde otro país no puede ver la cita de las 4 p. m. a otra
 * hora ni en otro día. Por eso las fechas viajan como claves «2026-10-27» y los
 * instantes se leen con `Intl` en esa zona.
 */

const ZONA = process.env.NEXT_PUBLIC_CLINIC_TIMEZONE || 'America/Bogota';

/** El horario de un día de la semana, como lo da `/api/agenda/horario`. */
export interface HorarioDelDia {
  open: string;
  close: string;
  breakStart?: string;
  breakEnd?: string;
}

/** 0 = domingo … 6 = sábado, igual que `BusinessHour.dayOfWeek`. */
export type HorarioSemanal = Record<number, HorarioDelDia>;

const PARTES = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** El día («2026-10-27») y los minutos desde medianoche de un instante, en la clínica. */
export function enLaClinica(instante: string | Date): { dia: string; minutos: number } {
  const p = Object.fromEntries(PARTES.formatToParts(new Date(instante)).map((x) => [x.type, x.value]));
  return { dia: `${p.year}-${p.month}-${p.day}`, minutos: Number(p.hour) * 60 + Number(p.minute) };
}

/** «15:30» → 930. */
export function aMinutos(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
}

/** 930 → «15:30». */
export function aHora(minutos: number): string {
  return `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;
}

/** 0 = domingo … 6 = sábado. A mediodía UTC, para que ninguna zona corra el día. */
export function diaDeLaSemana(clave: string): number {
  const [a, m, d] = clave.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d, 12)).getUTCDay();
}

export function sumarDias(clave: string, dias: number): string {
  const [a, m, d] = clave.split('-').map(Number);
  const f = new Date(Date.UTC(a, m - 1, d, 12));
  f.setUTCDate(f.getUTCDate() + dias);
  return f.toISOString().slice(0, 10);
}

/** El lunes de la semana de ese día. La semana va de lunes a domingo, como en Caja. */
export function lunesDe(clave: string): string {
  return sumarDias(clave, -((diaDeLaSemana(clave) + 6) % 7));
}

/** Los siete días, de lunes a domingo, de la semana que contiene `clave`. */
export function semanaDe(clave: string): string[] {
  const lunes = lunesDe(clave);
  return Array.from({ length: 7 }, (_, i) => sumarDias(lunes, i));
}

/** Lo que sale de la base para cada cita, reducido a lo que el calendario necesita. */
export interface CitaEnCalendario {
  id: string;
  startsAt: string;
  endsAt: string;
}

/**
 * Las horas que se ven: de la hora en punto más temprana a la que abre alguno
 * de esos días hasta la hora en punto más tarde en que cierra alguno.
 *
 * Así el calendario no enseña horas que el centro nunca usa (27/10: «en la clínica
 * no usamos todas las horas… que no se vea tan grande»). Si una cita cae fuera
 * —una de urgencia, o anotada en el calendario a otra hora—, el rango se
 * estira justo lo necesario: una cita escondida es un paciente que nadie
 * espera. Sin horario ni citas, de 8 a. m. a 6 p. m.
 */
export function rangoVisible(
  dias: string[],
  horario: HorarioSemanal,
  citas: CitaEnCalendario[],
): { desde: number; hasta: number } {
  let desde = Infinity;
  let hasta = -Infinity;
  for (const dia of dias) {
    const h = horario[diaDeLaSemana(dia)];
    if (!h) continue;
    desde = Math.min(desde, aMinutos(h.open));
    hasta = Math.max(hasta, aMinutos(h.close));
  }
  const visibles = new Set(dias);
  for (const cita of citas) {
    const ini = enLaClinica(cita.startsAt);
    if (!visibles.has(ini.dia)) continue;
    const fin = enLaClinica(cita.endsAt);
    desde = Math.min(desde, ini.minutos);
    // Una cita que termina pasada la medianoche se corta al final del día.
    hasta = Math.max(hasta, fin.dia === ini.dia ? fin.minutos : 24 * 60);
  }
  if (!Number.isFinite(desde) || !Number.isFinite(hasta) || hasta <= desde) {
    return { desde: 8 * 60, hasta: 18 * 60 };
  }
  return { desde: Math.floor(desde / 60) * 60, hasta: Math.min(24 * 60, Math.ceil(hasta / 60) * 60) };
}

/**
 * Los tramos CERRADOS de un día dentro del rango visible, para rayarlos:
 * antes de abrir, la pausa y después de cerrar. Un día sin horario está
 * cerrado entero.
 */
export function tramosCerrados(
  dia: string,
  horario: HorarioSemanal,
  rango: { desde: number; hasta: number },
): Array<{ desde: number; hasta: number }> {
  const h = horario[diaDeLaSemana(dia)];
  if (!h) return [{ ...rango }];
  const tramos: Array<{ desde: number; hasta: number }> = [];
  const abre = aMinutos(h.open);
  const cierra = aMinutos(h.close);
  if (abre > rango.desde) tramos.push({ desde: rango.desde, hasta: Math.min(abre, rango.hasta) });
  if (h.breakStart && h.breakEnd) {
    tramos.push({
      desde: Math.max(aMinutos(h.breakStart), rango.desde),
      hasta: Math.min(aMinutos(h.breakEnd), rango.hasta),
    });
  }
  if (cierra < rango.hasta) tramos.push({ desde: Math.max(cierra, rango.desde), hasta: rango.hasta });
  return tramos.filter((t) => t.hasta > t.desde);
}

/** Dónde va una cita dentro de su columna: fila de inicio y fin, y su carril. */
export interface Ubicacion<C> {
  cita: C;
  desde: number;
  hasta: number;
  /** Carril dentro del grupo de citas que se pisan (0, 1, 2…). */
  carril: number;
  /** Cuántos carriles tiene ese grupo: la cita ocupa 1/carriles del ancho. */
  carriles: number;
}

/**
 * Las citas de UN día, con su sitio. Las que se pisan (la doctora con un
 * paciente y la auxiliar con otro a la misma hora) van lado a lado en vez de
 * una encima de otra, donde la de abajo no se vería.
 */
export function ubicarDelDia<C extends CitaEnCalendario>(dia: string, citas: C[]): Array<Ubicacion<C>> {
  const delDia = citas
    .map((cita) => {
      const ini = enLaClinica(cita.startsAt);
      const fin = enLaClinica(cita.endsAt);
      const hasta = fin.dia === ini.dia ? fin.minutos : 24 * 60;
      return { cita, dia: ini.dia, desde: ini.minutos, hasta: Math.max(hasta, ini.minutos + 15) };
    })
    .filter((x) => x.dia === dia)
    .sort((a, b) => a.desde - b.desde || b.hasta - a.hasta);

  const salida: Array<Ubicacion<C>> = [];
  let grupo: Array<Ubicacion<C>> = [];
  let finDelGrupo = -1;
  const cerrarGrupo = () => {
    const n = Math.max(1, ...grupo.map((g) => g.carril + 1));
    for (const g of grupo) g.carriles = n;
    salida.push(...grupo);
    grupo = [];
  };
  for (const x of delDia) {
    if (grupo.length && x.desde >= finDelGrupo) cerrarGrupo();
    // El primer carril que ya quedó libre a esta hora.
    const ocupados = new Set(grupo.filter((g) => g.hasta > x.desde).map((g) => g.carril));
    let carril = 0;
    while (ocupados.has(carril)) carril += 1;
    grupo.push({ cita: x.cita, desde: x.desde, hasta: x.hasta, carril, carriles: 1 });
    finDelGrupo = Math.max(finDelGrupo, x.hasta);
  }
  if (grupo.length) cerrarGrupo();
  return salida;
}

/** «3 p. m.», «3:30 p. m.»: como se dice la hora en la agenda. */
export function horaCorta(minutos: number): string {
  const h = Math.floor(minutos / 60) % 24;
  const m = minutos % 60;
  const h12 = ((h + 11) % 12) + 1;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

const DIAS_CORTOS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** «lun», «mar»… */
export function diaCorto(clave: string): string {
  return DIAS_CORTOS[diaDeLaSemana(clave)];
}

/** «26 oct – 1 nov 2026», o «27 oct 2026» para un solo día. */
export function rangoEnPalabras(primero: string, ultimo: string): string {
  const [a1, m1, d1] = primero.split('-').map(Number);
  const [a2, m2, d2] = ultimo.split('-').map(Number);
  if (primero === ultimo) return `${d1} ${MESES_CORTOS[m1 - 1]} ${a1}`;
  const izquierda = a1 === a2 ? `${d1} ${MESES_CORTOS[m1 - 1]}` : `${d1} ${MESES_CORTOS[m1 - 1]} ${a1}`;
  return `${izquierda} – ${d2} ${MESES_CORTOS[m2 - 1]} ${a2}`;
}

/**
 * DOS MÉDICOS EN LA MISMA COLUMNA (23/12). En «Todos», cada día se parte en un
 * carril por médico —la doctora a la izquierda, el doctor a la derecha—, y
 * dentro de cada carril las citas que se pisan van lado a lado como siempre.
 * Así la recepción ve de un golpe que los dos pueden tener paciente a la misma
 * hora sin que una cita tape a la otra.
 *
 * `medicoDe` dice el carril de cada cita (su índice en `medicos`); las que no
 * dicen de quién son van al primero, el de por defecto.
 */
export function ubicarPorMedico<C extends CitaEnCalendario>(
  dia: string,
  citas: C[],
  medicos: number,
  medicoDe: (cita: C) => number,
): Array<Ubicacion<C> & { izquierda: number; ancho: number }> {
  if (medicos <= 1) {
    return ubicarDelDia(dia, citas).map((u) => ({ ...u, izquierda: u.carril / u.carriles, ancho: 1 / u.carriles }));
  }
  const salida: Array<Ubicacion<C> & { izquierda: number; ancho: number }> = [];
  for (let m = 0; m < medicos; m += 1) {
    const suyas = citas.filter((c) => Math.min(Math.max(medicoDe(c), 0), medicos - 1) === m);
    for (const u of ubicarDelDia(dia, suyas)) {
      salida.push({
        ...u,
        izquierda: (m + u.carril / u.carriles) / medicos,
        ancho: 1 / medicos / u.carriles,
      });
    }
  }
  return salida;
}
