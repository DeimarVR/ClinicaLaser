/** Formateo consistente en toda la web, en español de Colombia. */

// `||`: una variable vacía daría '' e `Intl` lanza RangeError con eso.
const CLINIC_TIMEZONE = process.env.NEXT_PUBLIC_CLINIC_TIMEZONE || 'America/Bogota';

export function formatCop(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'Consultar';
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(value);
}

export function formatDateLong(input: string | Date): string {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: CLINIC_TIMEZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(input));
}

export function formatDateShort(input: string | Date): string {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: CLINIC_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(input));
}

export function formatDateTime(input: string | Date): string {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: CLINIC_TIMEZONE,
    day: '2-digit',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(input));
}

export function formatTime(input: string | Date): string {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: CLINIC_TIMEZONE,
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(input));
}

/** "hace 3 días", "en 2 semanas". */
export function formatRelative(input: string | Date): string {
  const diffMs = new Date(input).getTime() - Date.now();
  const rtf = new Intl.RelativeTimeFormat('es-CO', { numeric: 'auto' });

  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 31_536_000_000],
    ['month', 2_592_000_000],
    ['week', 604_800_000],
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
  ];

  for (const [unit, ms] of units) {
    if (Math.abs(diffMs) >= ms) return rtf.format(Math.round(diffMs / ms), unit);
  }
  return 'ahora mismo';
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/**
 * Un teléfono legible. Aguanta que no llegue nada.
 *
 * El parámetro es `string` en los tipos, pero en tiempo de ejecución puede
 * llegar `undefined`: basta con que una respuesta de la API cambie de forma
 * —un campo que se renombra, una promesa que alguien olvidó esperar— para que
 * el valor no exista. Sin esta guarda, eso no daba un dato vacío: reventaba la
 * página entera con una pantalla roja, y el fallo aparecía en un sitio que no
 * tenía nada que ver con la causa.
 */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '—';

  const digits = String(phone).replace(/\D/g, '');
  if (!digits) return '—';
  if (digits.startsWith('57') && digits.length === 12) {
    const local = digits.slice(2);
    return `+57 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
  }
  return `+${digits}`;
}

/** Los días de la semana empiezan en domingo, igual que `Date.getDay()`. */
export const WEEKDAYS_SHORT = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'] as const;

/** "2026-03-14" → "vie 14 mar" (sin depender de la zona del navegador). */
export function formatDateKey(dateKey: string): { weekday: string; day: string; month: string } {
  const [year, month, day] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return {
    weekday: WEEKDAYS_SHORT[date.getUTCDay()],
    day: String(day).padStart(2, '0'),
    month: new Intl.DateTimeFormat('es-CO', { month: 'short', timeZone: 'UTC' }).format(date),
  };
}

export function buildWhatsAppLink(phone: string, message?: string): string {
  const base = `https://wa.me/${telefonoComoSeGuarda(phone)}`;
  return message ? `${base}?text=${encodeURIComponent(message)}` : base;
}

/**
 * Le pone el 57 al número si le falta: el teléfono TAL COMO va a quedar
 * guardado.
 *
 * Nació para los enlaces de wa.me, que NO aceptan un número sin indicativo de
 * país: `wa.me/3009100029` abre WhatsApp y dice que el número no existe. Los
 * pacientes se guardan ya normalizados, pero el teléfono de una FACTURA se
 * escribe a mano en el mostrador y ahí casi nadie escribe el 57 — así que todos
 * los recordatorios de cobro salían con un enlace roto. Se arregla al construir
 * el enlace y no al guardar porque también hay que arreglar los documentos que
 * YA están guardados sin indicativo.
 *
 * AHORA ADEMÁS SE EXPORTA, Y ESO VIENE DE UN FALLO VISTO EN PRODUCCIÓN. La
 * pregunta de «¿agendamos esta cita?» del panel de WhatsApp enseñaba el
 * teléfono pasándolo por `formatPhone` a secas, y `formatPhone` solo sabe
 * agrupar un número que YA trae el 57: con los diez dígitos que se escriben en
 * el mostrador devolvía «+3009100026», sin el indicativo y con los grupos sin
 * separar. En la agenda la cita quedaba bien —el servidor normaliza con
 * `normalizePhone`— así que lo único roto era ese texto; pero ese texto es el
 * instante en el que una persona dice «sí» a crear una cita, y un número con
 * pinta de roto ahí quita la confianza en todo lo demás.
 *
 * Es el GEMELO DE CLIENTE de `normalizePhone` (`src/server/lib/phone.ts`), y
 * las dos coinciden en todo lo que se escribe en el mostrador: diez dígitos
 * colombianos, doce con el 57 delante, y un internacional de 11 a 15 dígitos.
 * La única diferencia es qué hacen con lo que no es ninguna de esas cosas: el
 * servidor LANZA y rechaza la cita, y aquí se devuelven los dígitos tal cual,
 * porque esto solo pinta texto y no hay nada que enseñar que sea más honesto
 * que lo que la persona escribió. No se importa el original porque vive en
 * `src/server` y ningún archivo del cliente cruza ahí.
 */
export function telefonoComoSeGuarda(telefono: string): string {
  const digitos = String(telefono ?? '').replace(/\D/g, '');
  // 10 dígitos son un número colombiano sin indicativo: celular (empieza por 3)
  // o fijo con indicativo de área.
  if (digitos.length === 10) return `57${digitos}`;
  return digitos;
}

/** Recorta un texto sin partir palabras. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

/* ---------------------------------------------------------------------
 * Fechas sin hora (documentos: facturas, fichas clínicas)
 * ------------------------------------------------------------------ */

/**
 * La fecha de emisión se guarda a medianoche UTC y se lee en UTC.
 *
 * Formatearla con la zona del navegador la correría un día hacia atrás para
 * cualquiera en Colombia (UTC-5), que es exactamente el error que hace que una
 * factura del 30 aparezca como del 29.
 */
export function claveFecha(valor: string | Date): string {
  /*
   * Una fecha vacía o rota devuelve '' en vez de lanzar: borrar la fecha de la
   * ficha con el teclado dejaba el campo en '' y `toISOString` tumbaba la
   * pantalla entera con «Invalid time value».
   */
  if (typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor)) return valor;
  const fecha = new Date(valor);
  return Number.isNaN(fecha.getTime()) ? '' : fecha.toISOString().slice(0, 10);
}

/**
 * El día de un INSTANTE (un `createdAt`, no una fecha de documento) en la zona
 * de la clínica. `claveFecha` lo leería en UTC: una ficha creada a las 7:15 pm
 * en Bogotá ya es el día siguiente en UTC.
 */
export function diaEnClinica(instante: string | Date): string {
  const fecha = new Date(instante);
  if (Number.isNaN(fecha.getTime())) return '';
  const zona = process.env.NEXT_PUBLIC_CLINIC_TIMEZONE || 'America/Bogota';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zona,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(fecha);
}

/** Hoy, en la zona de la clínica, como "yyyy-mm-dd". */
export function hoyEnClinica(): string {
  const zona = process.env.NEXT_PUBLIC_CLINIC_TIMEZONE || 'America/Bogota';
  // `en-CA` da directamente el formato ISO corto, sin tener que recomponerlo.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zona,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/** "29 de agosto de 2026", partido en día / mes / año para las casillas. */
export function partesFecha(clave: string): { dia: string; mes: string; anio: string } {
  const [anio = '', mes = '', dia = ''] = (clave || '').split('-');
  return { dia, mes, anio };
}

export const NOMBRES_MES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
] as const;

export function fechaLarga(clave: string): string {
  if (!clave) return '';
  const { dia, mes, anio } = partesFecha(clave);
  return `${Number(dia)} de ${NOMBRES_MES[Number(mes) - 1]} de ${anio}`;
}

/**
 * Devuelve los 10 dígitos locales del teléfono.
 *
 * En la base los teléfonos se guardan en formato internacional
 * ("573009100015") porque así los necesita WhatsApp. En una factura colombiana
 * eso sobra: nadie escribe el indicativo del país en el talonario. Se recorta
 * el 57 solo cuando el número tiene la longitud esperada, para no mutilar un
 * número extranjero o mal digitado.
 */
export function telefonoLocal(telefono: string | null | undefined): string {
  if (!telefono) return '';
  const digitos = telefono.replace(/\D/g, '');
  if (digitos.startsWith('57') && digitos.length === 12) return digitos.slice(2);
  return digitos;
}

/**
 * «100000» → «100.000», para los campos donde se escribe un precio.
 *
 * Los pesos sin separador se leen mal: «1000000» obliga a contar ceros. El
 * campo guarda solo los dígitos y lo que se ve lleva los puntos de miles, como
 * en el resto del panel. Vacío si no hay ningún dígito.
 */
export function conPuntosDeMiles(valor: string | number | null | undefined): string {
  const digitos = String(valor ?? '')
    .replace(/\D/g, '')
    .replace(/^0+(?=\d)/, '');
  return digitos ? digitos.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : '';
}

/** Solo los dígitos de lo que se escribió: «100.000» → «100000». */
export function soloDigitos(valor: string): string {
  return valor.replace(/\D/g, '');
}
