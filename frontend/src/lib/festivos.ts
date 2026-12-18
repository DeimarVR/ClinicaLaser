/**
 * LOS FESTIVOS DE COLOMBIA, calculados para cualquier año (31/10).
 *
 * El centro no atiende los festivos y nadie los había cargado: el bot y la web
 * ofrecían horas el 16 de noviembre y ya había siete citas ese día. Se calculan
 * aquí en vez de guardarlos a mano para que no haya que acordarse cada año.
 *
 * Las reglas (Ley 51 de 1983, «Ley Emiliani»):
 *  - fijos, caigan el día que caigan: 1 de enero, 1 de mayo, 20 de julio,
 *    7 de agosto, 8 y 25 de diciembre;
 *  - los que se pasan al LUNES siguiente si no caen en lunes: Reyes (6 ene),
 *    San José (19 mar), San Pedro y San Pablo (29 jun), Asunción (15 ago),
 *    Día de la Raza (12 oct), Todos los Santos (1 nov) e Independencia de
 *    Cartagena (11 nov);
 *  - los de Semana Santa, que dependen de la Pascua: Jueves y Viernes Santo,
 *    y la Ascensión, el Corpus Christi y el Sagrado Corazón, que también se
 *    pasan al lunes;
 *  - desde 2027, la Virgen de Chiquinquirá (9 jul), que se pasa al lunes
 *    (Ley 2578 de 2026).
 *
 * Comprobado contra el calendario oficial de 2026 y 2027 (ver la prueba
 * `t-festivos.ts`).
 *
 * Sin dependencias del servidor: lo usan también las pantallas del panel.
 */

export interface Festivo {
  /** «2026-11-16». */
  fecha: string;
  /** «Independencia de Cartagena». */
  nombre: string;
}

const clave = (d: Date) => d.toISOString().slice(0, 10);
const dia = (anio: number, mes: number, d: number) => new Date(Date.UTC(anio, mes - 1, d));
const sumar = (d: Date, dias: number) => new Date(d.getTime() + dias * 86_400_000);

/** El lunes de esa semana o el siguiente: si ya es lunes, se queda. */
function alLunes(d: Date): Date {
  const semana = d.getUTCDay(); // 0 domingo … 6 sábado
  return semana === 1 ? d : sumar(d, (8 - semana) % 7);
}

/** Domingo de Pascua (algoritmo de Meeus/Jones/Butcher, calendario gregoriano). */
function pascua(anio: number): Date {
  const a = anio % 19;
  const b = Math.floor(anio / 100);
  const c = anio % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const diaDelMes = ((h + l - 7 * m + 114) % 31) + 1;
  return dia(anio, mes, diaDelMes);
}

const cache = new Map<number, Festivo[]>();

/** Los festivos de un año, en orden. */
export function festivosDelAnio(anio: number): Festivo[] {
  const guardado = cache.get(anio);
  if (guardado) return guardado;

  const p = pascua(anio);
  const lista: Array<[Date, string]> = [
    [dia(anio, 1, 1), 'Año Nuevo'],
    [alLunes(dia(anio, 1, 6)), 'Reyes Magos'],
    [alLunes(dia(anio, 3, 19)), 'San José'],
    [sumar(p, -3), 'Jueves Santo'],
    [sumar(p, -2), 'Viernes Santo'],
    [dia(anio, 5, 1), 'Día del Trabajo'],
    [alLunes(sumar(p, 39)), 'Ascensión del Señor'],
    [alLunes(sumar(p, 60)), 'Corpus Christi'],
    [alLunes(sumar(p, 68)), 'Sagrado Corazón'],
    [alLunes(dia(anio, 6, 29)), 'San Pedro y San Pablo'],
    ...(anio >= 2027 ? [[alLunes(dia(anio, 7, 9)), 'Virgen de Chiquinquirá'] as [Date, string]] : []),
    [dia(anio, 7, 20), 'Día de la Independencia'],
    [dia(anio, 8, 7), 'Batalla de Boyacá'],
    [alLunes(dia(anio, 8, 15)), 'Asunción de la Virgen'],
    [alLunes(dia(anio, 10, 12)), 'Día de la Raza'],
    [alLunes(dia(anio, 11, 1)), 'Todos los Santos'],
    [alLunes(dia(anio, 11, 11)), 'Independencia de Cartagena'],
    [dia(anio, 12, 8), 'Inmaculada Concepción'],
    [dia(anio, 12, 25), 'Navidad'],
  ];
  const festivos = lista
    .map(([d, nombre]) => ({ fecha: clave(d), nombre }))
    .sort((a, b) => a.fecha.localeCompare(b.fecha));
  cache.set(anio, festivos);
  return festivos;
}

/** El festivo de esa fecha («2026-11-16»), o null si es un día normal. */
export function festivoDe(fecha: string): Festivo | null {
  const anio = Number(fecha.slice(0, 4));
  if (!Number.isFinite(anio) || anio < 1900) return null;
  return festivosDelAnio(anio).find((f) => f.fecha === fecha) ?? null;
}

/** Los festivos entre dos fechas, ambas incluidas. */
export function festivosEntre(desde: string, hasta: string): Festivo[] {
  const a = Number(desde.slice(0, 4));
  const b = Number(hasta.slice(0, 4));
  const todos: Festivo[] = [];
  for (let anio = a; anio <= b; anio += 1) todos.push(...festivosDelAnio(anio));
  return todos.filter((f) => f.fecha >= desde && f.fecha <= hasta);
}
