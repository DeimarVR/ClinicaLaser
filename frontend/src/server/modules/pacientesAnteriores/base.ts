/**
 * LA BASE DE PACIENTES QUE LLEVABA LA DOCTORA, LEÍDA DEL EXCEL.
 *
 * La doctora tenía a sus pacientes en una hoja de cálculo —una pestaña por año,
 * con INDICADOR, FECHA, NOMBRE, CELULAR, DIAGNÓSTICO, TRATAMIENTO, VALOR y
 * OBSERVACIONES— y les escribía a mano desde su celular. Esos pacientes
 * autorizaron recibir mensajes de la clínica, y la idea es que ahora les llegue
 * un saludo desde el WhatsApp del centro, unos pocos cada día.
 *
 * Este archivo solo LEE y ORDENA: no toca la base de datos. Así se puede probar
 * con el Excel real sin miedo, y la pantalla puede mostrar qué va a pasar antes
 * de que pase («284 se van a importar, 9 no tienen celular, 2 están repetidos»).
 *
 * Lo que se decidió leyendo el archivo real (21/12):
 *  · El encabezado no está en la primera fila: hay un título arriba. Se busca la
 *    fila que dice NOMBRE y CELULAR en las primeras diez.
 *  · La pestaña INDICADORES es la leyenda de colores, no pacientes: se salta
 *    porque no tiene esas dos columnas.
 *  · El celular viene como número o como texto, a veces con espacios o dos
 *    números en la misma celda. Se toma el primer celular colombiano válido.
 *  · Un mismo celular puede salir dos veces (vino dos veces, o en 2025 y 2026):
 *    se queda la fila más reciente, que es la que dice cómo terminó.
 */
import readExcelFile from 'read-excel-file/node';

/** Una fila de la base, ya limpia. */
export interface FilaDeLaBase {
  /** De qué pestaña salió (el año, en la base de la doctora). */
  hoja: string;
  /** Número de fila en el Excel, contando desde 1 como lo ve una persona. */
  fila: number;
  nombre: string;
  /** 57 + 10 dígitos, o null si no tenía un celular válido. */
  telefono: string | null;
  /** Lo que había en la celda del celular, para mostrar por qué no sirvió. */
  telefonoOriginal: string;
  fecha: Date | null;
  indicador: string;
  diagnostico: string;
  tratamiento: string;
  valor: string;
  observaciones: string;
}

export interface LecturaDeLaBase {
  filas: FilaDeLaBase[];
  /** Pestañas que se leyeron (las que tenían NOMBRE y CELULAR). */
  hojas: string[];
}

const sinTildes = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const clave = (s: unknown) => sinTildes(String(s ?? '')).toUpperCase().replace(/\s+/g, ' ').trim();

/** Qué columna es cada cosa, por lo que dice el encabezado. */
const COLUMNAS: Array<[keyof Omit<FilaDeLaBase, 'hoja' | 'fila' | 'telefono' | 'telefonoOriginal'> | 'celular', RegExp]> = [
  ['indicador', /^INDICADOR|^ESTADO/],
  ['fecha', /^FECHA/],
  ['nombre', /^NOMBRE|^PACIENTE/],
  ['celular', /^CELULAR|^TELEFONO|^WHATSAPP|^CEL\b/],
  ['diagnostico', /^DIAGNOSTICO/],
  ['tratamiento', /^TRATAMIENTO/],
  ['valor', /^VALOR|^PRECIO/],
  ['observaciones', /^OBSERVACION/],
];

/**
 * El primer celular colombiano de la celda, como 57 + 10 dígitos.
 *
 * Se parte por separadores antes de quitar lo que no es dígito: «318 765 4321 /
 * 300 111 2233» junto daría veinte dígitos seguidos y ningún número válido.
 */
export function celularDe(celda: unknown): string | null {
  if (celda === null || celda === undefined) return null;
  const texto = typeof celda === 'number' ? String(Math.round(celda)) : String(celda);
  for (const parte of texto.split(/[\/,;|]|\by\b|\s-\s/i)) {
    const digitos = parte.replace(/\D/g, '');
    if (/^3\d{9}$/.test(digitos)) return `57${digitos}`;
    if (/^573\d{9}$/.test(digitos)) return digitos;
  }
  return null;
}

/** «JORGE ENRIQUE DE LA CRUZ» → «Jorge Enrique de la Cruz». */
export function nombreBonito(nombre: string): string {
  const MENORES = new Set(['de', 'del', 'la', 'las', 'los', 'y']);
  return nombre
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .split(' ')
    .map((palabra, i) => (i > 0 && MENORES.has(palabra) ? palabra : palabra.charAt(0).toUpperCase() + palabra.slice(1)))
    .join(' ');
}

function fechaDe(celda: unknown): Date | null {
  if (celda instanceof Date && !Number.isNaN(celda.getTime())) return celda;
  if (typeof celda === 'string') {
    const m = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/.exec(celda.trim());
    if (m) {
      const anio = Number(m[3].length === 2 ? `20${m[3]}` : m[3]);
      const d = new Date(Date.UTC(anio, Number(m[2]) - 1, Number(m[1]), 12));
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }
  return null;
}

const texto = (celda: unknown) =>
  celda === null || celda === undefined ? '' : String(celda).replace(/\s+/g, ' ').trim();

/** Lee todas las pestañas con pacientes de un Excel. */
export async function leerBase(archivo: Buffer): Promise<LecturaDeLaBase> {
  const hojas = await readExcelFile(archivo);
  const filas: FilaDeLaBase[] = [];
  const leidas: string[] = [];

  for (const { sheet, data } of hojas) {
    const inicio = data.slice(0, 10).findIndex((fila) => {
      const claves = fila.map(clave);
      return claves.some((c) => /^NOMBRE|^PACIENTE/.test(c)) && claves.some((c) => /^CELULAR|^TELEFONO|^WHATSAPP/.test(c));
    });
    if (inicio < 0) continue;
    leidas.push(sheet);

    const encabezado = data[inicio].map(clave);
    const indice = new Map<string, number>();
    for (const [campo, patron] of COLUMNAS) {
      const i = encabezado.findIndex((c) => patron.test(c));
      if (i >= 0) indice.set(campo, i);
    }
    const de = (fila: unknown[], campo: string) => {
      const i = indice.get(campo);
      return i === undefined ? null : fila[i];
    };

    data.slice(inicio + 1).forEach((fila, n) => {
      const nombre = texto(de(fila, 'nombre'));
      const celda = de(fila, 'celular');
      if (!nombre && (celda === null || celda === '')) return;
      filas.push({
        hoja: sheet,
        fila: inicio + n + 2,
        nombre: nombreBonito(nombre),
        telefono: celularDe(celda),
        telefonoOriginal: texto(celda),
        fecha: fechaDe(de(fila, 'fecha')),
        indicador: clave(de(fila, 'indicador')),
        diagnostico: texto(de(fila, 'diagnostico')),
        tratamiento: texto(de(fila, 'tratamiento')),
        valor: texto(de(fila, 'valor')),
        observaciones: texto(de(fila, 'observaciones')),
      });
    });
  }

  return { filas, hojas: leidas };
}

/**
 * EN QUÉ ORDEN SE LES ESCRIBE.
 *
 * Primero los que la base deja como pendientes o en tratamiento, del más
 * reciente al más viejo: son los que más probablemente quieran volver. Al
 * final los que ya dejaron el mensaje en visto («NO RESP») y los que dijeron
 * que no querían el tratamiento («NO TRAT.»): no se les quita la posibilidad,
 * pero si alguien va a reportar el número, que sea cuando ya se escribió a los
 * demás. Un número reportado pierde calidad en Meta y eso afecta a todos.
 */
export function prioridad(indicador: string): number {
  const c = indicador.replace(/[.\s]/g, '');
  if (c.startsWith('NOTRAT')) return 3;
  if (c.startsWith('NORESP')) return 2;
  return 1;
}

export interface Importacion {
  /** Los que se van a encolar, ya en orden de envío. */
  validos: FilaDeLaBase[];
  sinCelular: FilaDeLaBase[];
  /** Filas cuyo celular ya estaba en otra fila del archivo (se queda la más reciente). */
  repetidos: FilaDeLaBase[];
}

/** Limpia la lectura: sin celular aparte, repetidos fuera, y en orden de envío. */
export function prepararImportacion(filas: FilaDeLaBase[]): Importacion {
  const sinCelular = filas.filter((f) => !f.telefono);
  const porTelefono = new Map<string, FilaDeLaBase>();
  const repetidos: FilaDeLaBase[] = [];

  for (const f of filas) {
    if (!f.telefono) continue;
    const otra = porTelefono.get(f.telefono);
    if (!otra) {
      porTelefono.set(f.telefono, f);
      continue;
    }
    const masNueva = (f.fecha?.getTime() ?? 0) > (otra.fecha?.getTime() ?? 0) ? f : otra;
    repetidos.push(masNueva === f ? otra : f);
    porTelefono.set(f.telefono, masNueva);
  }

  const validos = [...porTelefono.values()].sort(
    (a, b) =>
      prioridad(a.indicador) - prioridad(b.indicador) ||
      (b.fecha?.getTime() ?? 0) - (a.fecha?.getTime() ?? 0) ||
      a.fila - b.fila,
  );
  return { validos, sinCelular, repetidos };
}

/**
 * La nota que queda en la ficha del paciente.
 *
 * Es lo que la doctora sabía de él y que de otra forma se perdería al dejar el
 * Excel: diagnóstico, tratamiento propuesto, valor y cómo terminó. Va en
 * «antecedentes» porque es donde el equipo mira antes de atender.
 */
export function notaDeLaBase(f: FilaDeLaBase): string {
  const fecha = f.fecha ? f.fecha.toISOString().slice(0, 10) : f.hoja;
  const partes = [
    f.diagnostico && `Diagnóstico: ${f.diagnostico}`,
    f.tratamiento && `Tratamiento: ${f.tratamiento}`,
    f.valor && `Valor: ${f.valor}`,
    f.observaciones && `Observaciones: ${f.observaciones}`,
    f.indicador && `Estado en la base: ${f.indicador}`,
  ].filter(Boolean);
  return `Base de pacientes anterior (${fecha}). ${partes.join('. ')}`.trim();
}
