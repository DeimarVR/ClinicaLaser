/**
 * Las promociones del centro: un porcentaje de descuento en un tratamiento (o
 * en todos) entre dos fechas.
 *
 * Las crea la doctora desde el asistente del panel («20 % en PRP hasta fin de
 * mes») y sirven para dos cosas:
 *
 *   · la FACTURA: el formulario propone solo el descuento cuando uno de los
 *     conceptos está en promoción ese día (ver `descuentoPorPromociones`);
 *   · el BOT: las cuenta a los pacientes. Solo el porcentaje y hasta cuándo,
 *     nunca un precio, que sigue siendo la regla del bot.
 *
 * Este archivo no toca la base: es lo que comparten el navegador y el servidor.
 */

export interface Promocion {
  id: string;
  /** El tratamiento, o null si es para TODOS los tratamientos. */
  servicioId: string | null;
  /** Su nombre, para decirlo y para reconocerlo en la factura. */
  servicio: string | null;
  porcentaje: number;
  /** YYYY-MM-DD, los dos incluidos. */
  desde: string;
  hasta: string;
  creado: number;
  creadoPor: string | null;
}

export const PORCENTAJE_MAXIMO = 90;

const MESES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** «31 de octubre». */
export function diaEnPalabras(dia: string): string {
  const [, mes, d] = dia.split('-').map(Number);
  return `${d} de ${MESES[mes - 1] ?? ''}`.trim();
}

/** «20 % de descuento en PRP hasta el 31 de octubre». */
export function comoSeDiceLaPromocion(p: Promocion, hoy?: string): string {
  const que = p.servicio ? `en ${p.servicio}` : 'en todos los tratamientos';
  const desde = hoy && p.desde > hoy ? ` desde el ${diaEnPalabras(p.desde)}` : '';
  return `${p.porcentaje} % de descuento ${que}${desde} hasta el ${diaEnPalabras(p.hasta)}`;
}

export function estaVigente(p: Promocion, dia: string): boolean {
  return p.desde <= dia && dia <= p.hasta;
}

function llave(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Palabras que no distinguen un tratamiento de otro. */
const DE_RELLENO = new Set([
  'de', 'del', 'la', 'el', 'los', 'las', 'en', 'y', 'con', 'para', 'por', 'a', 'al', 'un', 'una',
  'sesion', 'sesiones', 'tratamiento', 'tratamientos', 'capilar', 'terapia',
]);

/** Las siglas entre paréntesis: «Plasma rico en plaquetas (PRP)» → ['prp']. */
function siglas(servicio: string): string[] {
  return [...servicio.matchAll(/\(([^)]+)\)/g)].map((m) => llave(m[1])).filter((s) => s.length >= 2);
}

/** «barbas» es «barba», «sesiones» es «sesion»: el plural no cambia el tratamiento. */
function singular(palabra: string): string {
  if (palabra.length > 4 && palabra.endsWith('es') && !palabra.endsWith('ses')) return palabra.slice(0, -2);
  if (palabra.length > 3 && palabra.endsWith('s')) return palabra.slice(0, -1);
  return palabra;
}

function propias(servicio: string): string[] {
  return llave(servicio.replace(/\([^)]*\)/g, ' '))
    .split(' ')
    .filter((p) => p && !DE_RELLENO.has(p))
    .map(singular);
}

function palabrasDe(texto: string): Set<string> {
  return new Set(llave(texto).split(' ').filter(Boolean).flatMap((p) => [p, singular(p)]));
}

/**
 * ¿Lo que se escribió nombra ese tratamiento? Por palabras, no por pedazos de
 * texto: el nombre entero, sus siglas («PRP»), o TODAS sus palabras propias
 * («mesoterapia» para «Mesoterapia capilar»). Una palabra genérica sola
 * («capilar») no nombra nada, y «Trasplante» no es «Control de trasplante».
 */
export function esElTratamiento(concepto: string, servicio: string): boolean {
  const c = llave(concepto);
  const s = llave(servicio);
  if (!c || !s) return false;
  if (c === s || ` ${c} `.includes(` ${s} `)) return true;
  const palabras = palabrasDe(concepto);
  if (siglas(servicio).some((sigla) => palabras.has(sigla))) return true;
  const suyas = propias(servicio);
  return suyas.length > 0 && suyas.every((p) => palabras.has(p));
}

/**
 * El tratamiento que nombra una frase, de una lista, o null si no nombra
 * ninguno o nombra varios por igual (entonces se pregunta).
 */
export function tratamientoNombrado<T extends { nombre: string }>(dicho: string, lista: T[]): T | null {
  const c = llave(dicho);
  const palabras = palabrasDe(dicho);
  let mejor: { item: T; puntos: number } | null = null;
  let empate = false;
  for (const item of lista) {
    const s = llave(item.nombre);
    const suyas = propias(item.nombre);
    let puntos = 0;
    if (` ${c} `.includes(` ${s} `)) puntos = 1000 + s.length;
    else if (siglas(item.nombre).some((sigla) => palabras.has(sigla))) puntos = 900;
    else if (suyas.length && suyas.every((p) => palabras.has(p))) puntos = 500 + suyas.length;
    else {
      const comunes = suyas.filter((p) => p.length >= 4 && palabras.has(p)).length;
      if (comunes) puntos = 10 * comunes - (suyas.length - comunes);
    }
    if (puntos <= 0) continue;
    if (!mejor || puntos > mejor.puntos) {
      mejor = { item, puntos };
      empate = false;
    } else if (puntos === mejor.puntos) {
      empate = true;
    }
  }
  return mejor && !empate ? mejor.item : null;
}

export interface LineaConPrecio {
  description: string;
  quantity: number;
  unitPrice: number;
  /** Las líneas de inventario (productos) no entran en las promociones de tratamientos. */
  productId?: string | null;
}

export interface DescuentoSugerido {
  total: number;
  /** Una línea por concepto con promoción, para explicarlo en pantalla. */
  detalle: Array<{ concepto: string; porcentaje: number; descuento: number; promocion: Promocion }>;
}

/**
 * Cuánto descontar en una factura por las promociones vigentes ese día.
 *
 * Por línea, y si dos promociones le tocan a la misma línea gana la mayor: no
 * se suman. Los productos del inventario no entran, solo los tratamientos.
 */
export function descuentoPorPromociones(
  lineas: LineaConPrecio[],
  promociones: Promocion[],
  dia: string,
  /**
   * Los tratamientos del catálogo. Una promoción para TODOS solo toca las
   * líneas que son un tratamiento: no un «Abono», ni un saldo, ni un champú
   * escrito a mano.
   */
  tratamientos: string[] = [],
): DescuentoSugerido {
  const vigentes = promociones.filter((p) => estaVigente(p, dia));
  const detalle: DescuentoSugerido['detalle'] = [];
  for (const linea of lineas) {
    if (linea.productId || !linea.description.trim()) continue;
    const importe = Math.max(0, Math.round(linea.quantity * linea.unitPrice));
    if (!importe) continue;
    const esTratamiento = tratamientos.some((t) => esElTratamiento(linea.description, t));
    const suyas = vigentes.filter((p) =>
      p.servicio ? esElTratamiento(linea.description, p.servicio) : esTratamiento,
    );
    if (!suyas.length) continue;
    const mejor = suyas.reduce((a, b) => (b.porcentaje > a.porcentaje ? b : a));
    detalle.push({
      concepto: linea.description.trim(),
      porcentaje: mejor.porcentaje,
      descuento: Math.round((importe * mejor.porcentaje) / 100),
      promocion: mejor,
    });
  }
  return { total: detalle.reduce((suma, d) => suma + d.descuento, 0), detalle };
}
