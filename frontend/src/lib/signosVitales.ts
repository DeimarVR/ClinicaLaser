/**
 * LOS SIGNOS VITALES DE CADA SESIÓN (5/11).
 *
 * Los pidió la doctora: talla, peso, frecuencia cardíaca y presión arterial
 * como parte de la historia clínica, en la ficha capilar y en la facial.
 *
 * Cómo se llenan, como lo pidió el dueño: la sesión nueva los trae llenos con
 * los de la última vez —de la misma ficha o, si no hay, de cualquier ficha del
 * paciente— y quien atiende solo corrige lo que cambió. Si el peso de hoy es el
 * mismo de la vez pasada, no se escribe nada.
 *
 * Se guardan como texto tal como se anotan («80», «80.5», «120/80»): es lo que
 * se escribió ese día, no una cuenta. Aquí solo se valida que tenga forma de
 * eso y que el número sea creíble, para que un dedo de más no deje guardado un
 * peso de 800 kg.
 *
 * Sin dependencias del servidor: lo usan el formulario y la ruta.
 */

export interface SignosVitales {
  weightKg: string | null;
  heightCm: string | null;
  heartRate: string | null;
  bloodPressure: string | null;
}

export type CampoVital = keyof SignosVitales;

export const CAMPOS_VITALES: Array<{
  clave: CampoVital;
  etiqueta: string;
  corta: string;
  unidad: string;
  ejemplo: string;
}> = [
  { clave: 'weightKg', etiqueta: 'Peso', corta: 'Peso', unidad: 'kg', ejemplo: '80' },
  { clave: 'heightCm', etiqueta: 'Talla', corta: 'Talla', unidad: 'cm', ejemplo: '172' },
  { clave: 'heartRate', etiqueta: 'Frecuencia cardíaca', corta: 'FC', unidad: 'lpm', ejemplo: '72' },
  { clave: 'bloodPressure', etiqueta: 'Presión arterial', corta: 'PA', unidad: 'mmHg', ejemplo: '120/80' },
];

export const SIN_SIGNOS: SignosVitales = { weightKg: null, heightCm: null, heartRate: null, bloodPressure: null };

/** Los cuatro de una fila cualquiera (las que no los traen, vacíos). */
export function signosDe(fila: Partial<Record<CampoVital, string | null | undefined>> | null | undefined): SignosVitales {
  return {
    weightKg: fila?.weightKg?.trim() || null,
    heightCm: fila?.heightCm?.trim() || null,
    heartRate: fila?.heartRate?.trim() || null,
    bloodPressure: fila?.bloodPressure?.trim() || null,
  };
}

export function tieneSignos(fila: Partial<Record<CampoVital, string | null | undefined>> | null | undefined): boolean {
  const s = signosDe(fila);
  return Boolean(s.weightKg || s.heightCm || s.heartRate || s.bloodPressure);
}

/** Lo que se le enseña a quien llena la ficha cuando un valor no sirve. */
export const ERROR_DEL_CAMPO: Record<CampoVital, string> = {
  weightKg: 'El peso va en kilos, entre 1 y 400 (por ejemplo 80 o 80.5)',
  heightCm: 'La talla va en centímetros, entre 30 y 250 (por ejemplo 172)',
  heartRate: 'La frecuencia cardíaca va en latidos por minuto, entre 20 y 250 (por ejemplo 72)',
  bloodPressure: 'La presión arterial va como sistólica/diastólica (por ejemplo 120/80)',
};

/**
 * El valor como se guarda, o `null` si está vacío, o `undefined` si no sirve.
 * La coma decimal se acepta y se guarda como punto: en Colombia se escribe de
 * las dos formas.
 */
export function normalizarSigno(clave: CampoVital, valor: string | null | undefined): string | null | undefined {
  const t = String(valor ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!t) return null;
  if (clave === 'bloodPressure') {
    const m = /^(\d{2,3})\/(\d{2,3})$/.exec(t);
    if (!m) return undefined;
    const [sis, dia] = [Number(m[1]), Number(m[2])];
    return sis >= 50 && sis <= 300 && dia >= 20 && dia <= 200 && dia < sis ? `${sis}/${dia}` : undefined;
  }
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return undefined;
  const n = Number(t);
  const [min, max] = clave === 'weightKg' ? [1, 400] : clave === 'heightCm' ? [30, 250] : [20, 250];
  if (n < min || n > max) return undefined;
  if (clave === 'heartRate' && !Number.isInteger(n)) return undefined;
  return String(n);
}

/** ¿Algún valor cambió respecto a los que se copiaron? Para la pastilla de la sesión. */
export function cambiosRespectoA(actuales: SignosVitales, antes: SignosVitales): CampoVital[] {
  return CAMPOS_VITALES.map((c) => c.clave).filter((c) => (actuales[c] ?? '') !== (antes[c] ?? ''));
}
