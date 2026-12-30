import type { HorarioDelCentro } from './api';
import { CIERRE_ANUNCIADO } from './config';
import { DOCTOR } from './doctor';

/**
 * EL HORARIO DE ATENCIÓN EN PALABRAS, para el sitio público.
 *
 * Sale de `HORARIO_PUBLICO` (ver `getHorario`): cuándo está abierta la puerta,
 * que no es lo mismo que las horas que ofrece la agenda.
 *
 * Los días seguidos con el mismo horario se juntan: «Lunes a viernes».
 */

const NOMBRES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
/** La semana como se lee en Colombia: de lunes a domingo. */
const ORDEN = [1, 2, 3, 4, 5, 6, 0];

type Franja = NonNullable<HorarioDelCentro[number]>;

/** «08:00» → «8:00 a. m.», «12:00» → «12:00 m.», «14:30» → «2:30 p. m.». */
export function horaLegible(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  if (Number.isNaN(h)) return hhmm;
  const minutos = String(m || 0).padStart(2, '0');
  if (h === 12 && !m) return '12:00 m.';
  if (h === 0) return `12:${minutos} a. m.`;
  if (h < 12) return `${h}:${minutos} a. m.`;
  return `${h === 12 ? 12 : h - 12}:${minutos} p. m.`;
}

function textoDeFranja(f: Franja): string {
  if (f.breakStart && f.breakEnd) {
    return `${horaLegible(f.open)} a ${horaLegible(f.breakStart)} y ${horaLegible(f.breakEnd)} a ${horaLegible(f.close)}`;
  }
  return `${horaLegible(f.open)} a ${horaLegible(f.close)}`;
}

function nombreDelTramo(dias: number[]): string {
  const primero = NOMBRES[dias[0]];
  if (dias.length === 1) {
    // En plural cuando es un día suelto de fin de semana: «Sábados».
    return dias[0] === 6 || dias[0] === 0 ? `${primero}s` : primero;
  }
  const ultimo = NOMBRES[dias[dias.length - 1]].toLowerCase();
  if (dias.length === 2) return `${primero} y ${ultimo}`;
  return `${primero} a ${ultimo}`;
}

export interface LineaDeHorario {
  dias: string;
  horas: string;
}

/** El horario agrupado, listo para pintar. Vacío si no se pudo leer. */
export function lineasDelHorario(horario: HorarioDelCentro | null): LineaDeHorario[] {
  if (!horario) return [];

  const lineas: LineaDeHorario[] = [];
  let tramo: number[] = [];
  let textoDelTramo = '';

  const cerrar = () => {
    if (tramo.length) lineas.push({ dias: nombreDelTramo(tramo), horas: textoDelTramo });
    tramo = [];
    textoDelTramo = '';
  };

  for (const dia of ORDEN) {
    const franja = horario[dia];
    if (!franja) {
      cerrar();
      continue;
    }
    const texto = textoDeFranja(franja);
    if (tramo.length && texto === textoDelTramo) {
      tramo.push(dia);
    } else {
      cerrar();
      tramo = [dia];
      textoDelTramo = texto;
    }
  }
  cerrar();
  return lineas;
}

/**
 * Lo que muestra la web: el horario, los días que no se atiende y las horas del
 * doctor, que no son las de la clínica (juan, 30/12). El cierre anunciado va
 * primero, y solo hasta que pasa.
 */
export function horarioDeLaWeb(horario: HorarioDelCentro | null, ahora = new Date()): LineaDeHorario[] {
  const lineas = lineasDelHorario(horario);
  if (!lineas.length) return [];
  const hoy = ahora.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
  return [
    ...(hoy <= CIERRE_ANUNCIADO.hasta ? [{ dias: CIERRE_ANUNCIADO.dias, horas: 'cerrado' }] : []),
    ...lineas,
    { dias: 'Domingos y festivos', horas: 'cerrado' },
    { dias: 'Con el doctor', horas: DOCTOR.horario.charAt(0).toLowerCase() + DOCTOR.horario.slice(1).replace(/\.$/, '') },
  ];
}
