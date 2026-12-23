/**
 * LOS CONSENTIMIENTOS TAL CUAL LOS TIENE LA CLÍNICA (23/12).
 *
 * La clínica pidió dejar sus documentos «tal cual». En papel tienen espacios en
 * blanco (`________`) que se llenan a mano antes de firmar, y firmas de más de
 * una persona. Aquí no se reescribe nada de su texto:
 *
 *  - CADA RAYA DE TRES O MÁS «_» ES UN CAMPO. En la pantalla de firmar sale
 *    como una casilla, con lo que dice el texto justo antes como etiqueta. Lo
 *    que se escriba reemplaza la raya en el PDF; lo que se deje vacío queda como
 *    raya, igual que en el papel.
 *  - `[[FIRMAS: Paciente | Acompañante o testigo (opcional) | Médico]]`, en una
 *    línea sola, es DÓNDE firman y QUIÉNES. Puede ir más de una vez (la
 *    mesoterapia tiene la lista de chequeo con sus propias firmas): se dibujan
 *    las mismas firmas en cada sitio. Sin esa línea, firma solo el paciente al
 *    final, como siempre.
 *  - `**una línea así**` sale en negrita, como en el documento de ellos.
 *
 * Este archivo lo usan el navegador (las casillas) y el servidor (el PDF): los
 * dos tienen que contar los campos exactamente igual.
 */

export const RAYA = /_{3,}/g;
const MARCA_FIRMAS = /^\[\[\s*FIRMAS\s*:([^\]]*)\]\]$/i;

export interface Firmante {
  /** Como lo dice el documento: «Acompañante o testigo». */
  rol: string;
  /** El paciente firma siempre; los demás pueden ser opcionales. */
  opcional: boolean;
  esPaciente: boolean;
}

/** ¿Esta línea es la marca de las firmas? Devuelve quiénes firman. */
export function marcaDeFirmas(linea: string): Firmante[] | null {
  const m = MARCA_FIRMAS.exec(linea.trim());
  if (!m) return null;
  return m[1]
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const opcional = /\(opcional\)/i.test(p);
      const rol = p.replace(/\(opcional\)/i, '').trim();
      return { rol, opcional, esPaciente: /^paciente$/i.test(rol) };
    });
}

/**
 * Quiénes firman este documento: todos los que nombran sus marcas, sin
 * repetir y en orden (el del doctor tiene una marca para paciente y testigo y
 * otra para los profesionales). Sin marcas, solo el paciente.
 */
export function firmantesDe(cuerpo: string): Firmante[] {
  const todos: Firmante[] = [];
  for (const linea of cuerpo.split('\n')) {
    for (const f of marcaDeFirmas(linea) ?? []) {
      if (!todos.some((x) => x.rol.toLowerCase() === f.rol.toLowerCase())) todos.push(f);
    }
  }
  if (!todos.some((x) => x.esPaciente)) todos.unshift({ rol: 'Paciente', opcional: false, esPaciente: true });
  return todos;
}

/** ¿El documento dice dónde se firma? Si no, el PDF firma al final como siempre. */
export function tieneMarcaDeFirmas(cuerpo: string): boolean {
  return cuerpo.split('\n').some((l) => marcaDeFirmas(l) !== null);
}

/** Una línea sin las marcas de negrita, para mostrarla. */
export function sinMarcas(linea: string): string {
  return linea.replace(/\*{2,3}/g, '');
}

/** ¿La línea entera va en negrita? (`**así**`) */
export function esNegrita(linea: string): boolean {
  const t = linea.trim();
  return /^\*\*[^*].*\*\*$/.test(t);
}

export interface Campo {
  /** Su número, en el orden en que aparece en el texto. */
  indice: number;
  /** Lo que dice el documento justo antes de la raya. */
  etiqueta: string;
  /** Qué parte del documento es (el título de la sección donde está). */
  seccion: string;
  /** ¿Está en la parte de revocación? Esos no se llenan al firmar. */
  deRevocacion: boolean;
}

/** Los campos del documento, en orden. */
export function camposDe(cuerpo: string): Campo[] {
  const campos: Campo[] = [];
  let seccion = '';
  let anterior = '';
  let indice = 0;
  for (const cruda of cuerpo.replace(/\r\n?/g, '\n').split('\n')) {
    const linea = sinMarcas(cruda.trim());
    if (!linea) continue;
    if (marcaDeFirmas(linea)) continue;
    const letras = linea.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, '');
    const sinRayas = linea.replace(RAYA, '').trim();
    const esTitulo = letras.length >= 6 && letras === letras.toUpperCase() && !RAYA.test(linea);
    RAYA.lastIndex = 0;
    if (esTitulo && sinRayas.length <= 120) seccion = sinRayas;

    let desde = 0;
    for (const m of linea.matchAll(RAYA)) {
      const antes = linea.slice(desde, m.index).replace(RAYA, ' ').trim();
      const etiqueta = limpiarEtiqueta(antes || anterior);
      campos.push({
        indice,
        etiqueta,
        seccion,
        deRevocacion: /revocaci/i.test(seccion),
      });
      indice += 1;
      desde = (m.index ?? 0) + m[0].length;
    }
    anterior = sinRayas;
  }
  return campos;
}

function limpiarEtiqueta(texto: string): string {
  const t = texto.replace(/\s+/g, ' ').replace(/^[,;.:\s]+/, '').replace(/[,;]$/, '').trim();
  // Lo último que se dijo antes de la raya: unas pocas palabras bastan para saber qué va.
  const palabras = t.split(' ');
  const corta = palabras.length > 9 ? `…${palabras.slice(-9).join(' ')}` : t;
  return corta || 'Espacio en blanco';
}

/** El texto con cada raya cambiada por lo que se escribió (las vacías se quedan como raya). */
export function rellenar(cuerpo: string, valores: string[]): string {
  let i = 0;
  let salida = '';
  let desde = 0;
  for (const m of cuerpo.matchAll(RAYA)) {
    const v = (valores[i] ?? '').replace(/\s+/g, ' ').trim();
    i += 1;
    const inicio = m.index ?? 0;
    let antes = cuerpo.slice(desde, inicio);
    let puesto = v || m[0];
    if (v) {
      /* «del año 20 ____» con «26» → «del año 2026», no «20 26». */
      if (/\b20 $/.test(antes) && /^\d{2}$/.test(v)) antes = antes.slice(0, -1);
      /* «____del año»: en el papel la raya pegada no se nota; escrito, sí. */
      if (/^[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(cuerpo.charAt(inicio + m[0].length))) puesto += ' ';
    }
    salida += antes + puesto;
    desde = inicio + m[0].length;
  }
  return salida + cuerpo.slice(desde);
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export interface DatosParaLlenar {
  nombre: string;
  documento?: string | null;
  telefono?: string | null;
  nacimiento?: string | Date | null;
  ciudad?: string | null;
  /** Hoy en la clínica. */
  hoy: Date;
  zona?: string;
}

/**
 * LO QUE SE PUEDE LLENAR SOLO: nombre, cédula, edad, teléfono, la fecha y la
 * ciudad. Se adivina por lo que dice el texto antes de la raya; lo que no se
 * reconoce queda vacío para que lo escriba la persona. Nunca se llena la
 * revocación: eso se llena el día que alguien revoca.
 */
export function autollenar(campos: Campo[], d: DatosParaLlenar): string[] {
  const zona = d.zona ?? 'America/Bogota';
  const partes = new Intl.DateTimeFormat('es-CO', { timeZone: zona, day: 'numeric', month: 'numeric', year: 'numeric' })
    .formatToParts(d.hoy)
    .reduce<Record<string, string>>((a, p) => ({ ...a, [p.type]: p.value }), {});
  const dia = partes.day ?? '';
  const mes = MESES[Number(partes.month) - 1] ?? '';
  const anio = partes.year ?? '';
  const ciudad = d.ciudad?.trim() || 'Pasto';
  const fechaLarga = `${dia} de ${mes} de ${anio}`;
  const edad = edadDe(d.nacimiento, d.hoy);

  return campos.map((c, i) => {
    if (c.deRevocacion) return '';
    const e = normal(c.etiqueta);
    const siguiente = normal(campos[i + 1]?.etiqueta ?? '');
    if (/(^|\s)yo$/.test(e) || /nombre( completo)?( del paciente)?:?$/.test(e) || /^nombre:?$/.test(e)) return d.nombre;
    if (/(identificacion|identidad|cedula|documento)[^a-z]*(no\.?|numero|:)?$/.test(e) || /^identificacion:?$/.test(e)) return d.documento ?? '';
    if (/no\.?$/.test(e) && /identidad|documento/.test(e)) return d.documento ?? '';
    if (/edad:?$/.test(e)) return edad;
    if (/telefono:?$/.test(e)) return d.telefono ?? '';
    if (/firmo a los$/.test(e)) return dia;
    if (/dias del mes de$/.test(e)) return mes;
    if (/del ano 20$/.test(e)) return anio.slice(2);
    if (/en la ciudad de$/.test(e)) return ciudad;
    if (/ciudad y fecha:?$/.test(e) || /fecha y ciudad/.test(e)) return `${ciudad}, ${fechaLarga}`;
    if (/historia:?$/.test(e)) return d.documento ?? '';
    void siguiente;
    return '';
  });
}

function normal(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/…/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function edadDe(nacimiento: string | Date | null | undefined, hoy: Date): string {
  if (!nacimiento) return '';
  const n = new Date(nacimiento);
  if (Number.isNaN(n.getTime())) return '';
  let anos = hoy.getUTCFullYear() - n.getUTCFullYear();
  const m = hoy.getUTCMonth() - n.getUTCMonth();
  if (m < 0 || (m === 0 && hoy.getUTCDate() < n.getUTCDate())) anos -= 1;
  return anos > 0 && anos < 120 ? `${anos} años` : '';
}
