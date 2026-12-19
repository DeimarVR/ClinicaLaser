import type { HorarioDelCentro } from './api';

/**
 * EL HORARIO DE ATENCIÓN EN PALABRAS, para el sitio público.
 *
 * Sale de la misma tabla con que se agenda (ver `getHorario`), así que el pie,
 * la página de contacto y la portada dicen lo mismo que la agenda. Antes el
 * pie y el contacto traían un horario escrito a mano que no era el de esta
 * clínica.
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
