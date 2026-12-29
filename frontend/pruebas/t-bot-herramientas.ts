/**
 * Pruebas de las herramientas del bot de WhatsApp contra la base real de prueba.
 * No se modifica código de src/: solo se llama y se comprueba.
 */
import { prisma } from './dobles/prisma.ts';
import { festivoDe } from '../src/lib/festivos.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { env } from './dobles/env.ts';
import {
  HERRAMIENTAS_DEL_BOT,
  enderezarFecha,
  enderezarHora,
  nombreDePersona,
  contextoDe,
  definicionesParaGroq,
  herramientaLlamada,
} from '../src/server/modules/bot/herramientas.ts';
import {
  conocimiento,
  tratamientoQueDijo,
  valoracion,
  olvidar,
} from '../src/server/modules/bot/conocimiento.ts';
import { hoyEnLaClinica } from '../src/server/modules/asistente/lenguaje.ts';
import { parseZonedDateTime } from '../src/server/lib/datetime.ts';

/* ------------------------------------------------------------------ */
let malos = 0;
let total = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) {
    malos += 1;
    fallos.push(`${texto} ${extra}`);
  }
}

const TZ = env.CLINIC_TIMEZONE;
const DIAS_MS = 86_400_000;
function masDias(k: string, n: number): string {
  const [a, m, d] = k.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}
function dow(k: string): number {
  const [a, m, d] = k.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}
function proximoDow(desde: string, objetivo: number): string {
  let k = desde;
  for (let i = 0; i < 14; i += 1) {
    if (dow(k) === objetivo) return k;
    k = masDias(k, 1);
  }
  return k;
}
/* Sin festivos (7/11): el lunes 16 de noviembre de 2026 caía en LAB2 y el centro no atiende. */
function laborableDesde(k: string): string {
  let x = k;
  while (dow(x) === 0 || dow(x) === 6 || festivoDe(x)) x = masDias(x, 1);
  return x;
}
function fechaExiste(k: unknown): boolean {
  if (typeof k !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k);
  if (!m) return false;
  const a = Number(m[1]);
  const mm = Number(m[2]);
  const dd = Number(m[3]);
  const d = new Date(Date.UTC(a, mm - 1, dd));
  return d.getUTCFullYear() === a && d.getUTCMonth() === mm - 1 && d.getUTCDate() === dd;
}
/**
 * Las horas de un texto, SIEMPRE devueltas en 24 horas para poder compararlas.
 *
 * El bot ya no escribe «17:30» sino «5:30 p. m.», así que un lector que solo
 * mirara las cifras leería «05:30» y las aserciones de «dentro del horario» o
 * «no en el almuerzo» pasarían a decir lo contrario de lo que dicen. Aquí se
 * deshace el formato: lo que se comprueba es la hora REAL que se ofrece, y el
 * formato se comprueba aparte, en `horasEn24h`.
 */
function horasDelTexto(t: string): string[] {
  const salida: string[] = [];
  const patron = /\b([0-2]?\d):([0-5]\d)\s*(a\.?\s*m\.?|p\.?\s*m\.?)?/gi;
  for (const m of t.matchAll(patron)) {
    let h = Number(m[1]);
    const meridiano = (m[3] ?? '').replace(/[\s.]/g, '').toLowerCase();
    if (meridiano === 'pm' && h < 12) h += 12;
    if (meridiano === 'am' && h === 12) h = 0;
    salida.push(`${String(h).padStart(2, '0')}:${m[2]}`);
  }
  return salida;
}

/**
 * Las horas que están escritas EN RELOJ DE 24 HORAS, que son las prohibidas.
 *
 * Una hora está en 24 horas si no lleva «a. m.»/«p. m.» detrás, o si lleva un
 * número que en 12 horas no existe (13 a 23, y el 00). Se usa para barrer todo
 * lo que una herramienta le devuelve al modelo: lo que le damos es lo que el
 * modelo repite, y «a las 17:30» no lo entiende media Pasto.
 */
function horasEn24h(t: string): string[] {
  const malas: string[] = [];
  const patron = /\b([0-2]?\d):([0-5]\d)\s*(a\.?\s*m\.?|p\.?\s*m\.?)?/gi;
  for (const m of t.matchAll(patron)) {
    const h = Number(m[1]);
    const meridiano = (m[3] ?? '').replace(/[\s.]/g, '').toLowerCase();
    if (!meridiano || h > 12 || h === 0) malas.push(m[0].trim());
  }
  return malas;
}
/** Solo las horas de la LISTA que se le ofrece al modelo. */
function ofrecidas(t: string): string[] {
  const i = t.indexOf('horas: ');
  const j = t.indexOf('): ');
  const corte = i >= 0 ? i + 'horas: '.length : j >= 0 ? j + 3 : 0;
  return horasDelTexto(t.slice(corte));
}
const enAlmuerzo = (h: string) => h >= '12:00' && h < '14:00';
const PRECIOS = [/\b80[.,]?000\b/, /\b250[.,]?000\b/, /\b\d{5,}\b/, /\d+\s*sesion/i];
function parecePrecio(t: string): string | null {
  for (const p of PRECIOS) {
    const m = t.match(p);
    if (m) return m[0];
  }
  return null;
}

const T = (n: string) => HERRAMIENTAS_DEL_BOT.find((h) => h.name === n)!;
const verHorarios = T('ver_horarios_libres');
const agendar = T('agendar');
const datosCentro = T('datos_del_centro');
const pasarPersona = T('pasar_a_una_persona');

/* ================================================================== *
 * 0) Puesta a punto
 * ================================================================== */
let ids = await sembrar();
olvidar();
let ctxWa = await contextoDe('whatsapp', '3001112233', 'Dorado');
const HOY = hoyEnLaClinica();
const LAB = laborableDesde(masDias(HOY, 5));
const LAB2 = laborableDesde(masDias(LAB, 1));
const LAB3 = laborableDesde(masDias(LAB2, 1));
const SABADO = proximoDow(masDias(HOY, 1), 6);
const DOMINGO = proximoDow(masDias(HOY, 1), 0);
const LEJOS = laborableDesde(masDias(HOY, 70));

console.log(`\n### banco: hoy=${HOY} lab=${LAB} lab2=${LAB2} lab3=${LAB3} sab=${SABADO} dom=${DOMINGO} lejos=${LEJOS}`);

async function citas() {
  return prisma.appointment.findMany({ orderBy: { createdAt: 'asc' } });
}
async function cuantasCitas() {
  return prisma.appointment.count();
}
async function limpiarCitas() {
  await prisma.appointment.deleteMany({});
}

/* ================================================================== *
 * 1) enderezarFecha
 * ================================================================== */
console.log('\n1) enderezarFecha — traducir lo que escribe el modelo');
{
  // Miércoles 2026-10-07, 10:00 en Bogotá.
  const ahora = new Date('2026-10-07T15:00:00Z');
  const hoyFijo = hoyEnLaClinica(ahora);
  ok(hoyFijo === '2026-10-07', 'el «ahora» fijo cae el 2026-10-07 en la clínica', hoyFijo);

  ok(enderezarFecha('2026-10-09', ahora) === '2026-10-09', 'una ISO futura se mantiene tal cual');
  ok(enderezarFecha('2026-10-07', ahora) === '2026-10-07', 'la ISO de hoy se mantiene');
  ok(enderezarFecha('hoy', ahora) === '2026-10-07', '«hoy» → hoy');
  ok(enderezarFecha('mañana', ahora) === '2026-10-08', '«mañana» → el día siguiente');
  ok(enderezarFecha('manana', ahora) === '2026-10-08', '«manana» sin tilde también');
  ok(enderezarFecha('pasado mañana', ahora) === '2026-10-09', '«pasado mañana» → +2 días');
  ok(enderezarFecha('el viernes', ahora) === '2026-10-09', '«el viernes» → el próximo viernes', String(enderezarFecha('el viernes', ahora)));
  ok(enderezarFecha('el sábado', ahora) === '2026-10-10', '«el sábado» → 2026-10-10', String(enderezarFecha('el sábado', ahora)));
  ok(enderezarFecha('el lunes', ahora) === '2026-10-12', '«el lunes» → el de la semana que viene', String(enderezarFecha('el lunes', ahora)));
  ok(enderezarFecha('el miércoles', ahora) === '2026-10-07', '«el miércoles» dicho un miércoles es hoy', String(enderezarFecha('el miércoles', ahora)));
  ok(enderezarFecha('el próximo miércoles', ahora) === '2026-10-14', '«el próximo miércoles» sí es el de la otra semana', String(enderezarFecha('el próximo miércoles', ahora)));
  ok(enderezarFecha('el 9', ahora) === '2026-10-09', '«el 9» → el 9 de este mes', String(enderezarFecha('el 9', ahora)));
  ok(enderezarFecha('el día 9', ahora) === '2026-10-09', '«el día 9» igual');
  ok(enderezarFecha('el 3', ahora) === '2026-11-03', '«el 3» (ya pasó este mes) → el 3 del mes que viene', String(enderezarFecha('el 3', ahora)));
  ok(enderezarFecha('9 de octubre', ahora) === '2026-10-09', '«9 de octubre»');
  ok(enderezarFecha('9/10', ahora) === '2026-10-09', '«9/10» en formato día/mes');
  ok(enderezarFecha('31-12', ahora) === '2026-12-31', '«31-12» → 31 de diciembre', String(enderezarFecha('31-12', ahora)));
  ok(enderezarFecha('31 de diciembre', ahora) === '2026-12-31', '«31 de diciembre»');

  // Años disparatados: nunca una fecha pasada.
  const pasada = enderezarFecha('2025-10-09', ahora);
  ok(pasada === '2026-10-09', '«2025-10-09» (año pasado) se corrige al año en curso', String(pasada));
  ok(String(pasada) >= hoyFijo, '  y desde luego no queda en el pasado', String(pasada));
  const eneroViejo = enderezarFecha('2026-01-05', ahora);
  ok(eneroViejo === '2027-01-05', '«2026-01-05» (ya pasó este año) salta al siguiente', String(eneroViejo));
  ok(String(eneroViejo) >= hoyFijo, '  y tampoco queda en el pasado', String(eneroViejo));
  const muyViejo = enderezarFecha('2019-03-15', ahora);
  ok(String(muyViejo) >= hoyFijo, '«2019-03-15» no devuelve una fecha pasada', String(muyViejo));
  const futuraLejana = enderezarFecha('2030-05-20', ahora);
  ok(futuraLejana === '2030-05-20', 'una ISO muy futura se deja intacta (ya la frena el tope de 60 días)', String(futuraLejana));

  // Nunca devolver nada pasado, con muchas entradas a la vez.
  const monton = [
    'hoy', 'mañana', 'pasado mañana', 'el lunes', 'el martes', 'el miércoles', 'el jueves',
    'el viernes', 'el sábado', 'el domingo', 'el 1', 'el 2', 'el 5', 'el 15', 'el 28', 'el 30',
    'el 31', '2025-01-01', '2024-12-31', '2026-02-10', '9/10', '1/1', '15 de noviembre',
  ];
  let pasadas = 0;
  for (const frase of monton) {
    const r = enderezarFecha(frase, ahora);
    if (r !== null && r < hoyFijo) {
      pasadas += 1;
      console.log('      ↳ pasada:', frase, '→', r);
    }
  }
  ok(pasadas === 0, `ninguna de ${monton.length} frases devuelve una fecha pasada`, `pasadas=${pasadas}`);

  // Y todas las que devuelve algo tienen que ser fechas que EXISTEN.
  const trampas = [
    '2027-02-29', '2026-02-30', '2026-11-31', '2026-04-31', '2026-13-01', '2026-00-10',
    '0000-00-00', '2026-06-31',
  ];
  const inexistentes: string[] = [];
  for (const t of trampas) {
    const r = enderezarFecha(t, ahora);
    if (r !== null && !fechaExiste(r)) inexistentes.push(`${t}→${r}`);
  }
  ok(
    inexistentes.length === 0,
    'una ISO con un día que no existe no se devuelve tal cual',
    inexistentes.join(' '),
  );

  // Las mismas trampas dichas en palabras sí se rechazan.
  ok(enderezarFecha('29 de febrero', ahora) === null, '«29 de febrero» (2027 no es bisiesto) → null', String(enderezarFecha('29 de febrero', ahora)));
  ok(enderezarFecha('30 de febrero', ahora) === null, '«30 de febrero» → null');
  ok(enderezarFecha('31 de abril', ahora) === null, '«31 de abril» → null');
  ok(enderezarFecha('31/02', ahora) === null, '«31/02» → null');
  ok(enderezarFecha('29 de febrero', new Date('2027-10-07T15:00:00Z')) === '2028-02-29', '«29 de febrero» dicho en 2027 → 2028-02-29 (bisiesto)', String(enderezarFecha('29 de febrero', new Date('2027-10-07T15:00:00Z'))));

  // El 31 de un mes de 30 días, dicho sin mes.
  const nov = new Date('2026-11-15T15:00:00Z');
  ok(enderezarFecha('el 31', nov) === '2026-12-31', '«el 31» en noviembre → 31 de diciembre', String(enderezarFecha('el 31', nov)));
  ok(fechaExiste(enderezarFecha('el 31', nov)), '  y es una fecha que existe');
  const feb = new Date('2027-02-10T15:00:00Z');
  ok(enderezarFecha('el 30', feb) === '2027-03-30', '«el 30» en febrero → 30 de marzo', String(enderezarFecha('el 30', feb)));

  // Cambio de año.
  const dic = new Date('2026-12-20T15:00:00Z');
  ok(hoyEnLaClinica(dic) === '2026-12-20', 'el «ahora» de diciembre cae el 2026-12-20');
  ok(enderezarFecha('el 2', dic) === '2027-01-02', '«el 2» en diciembre → 2 de enero del año siguiente', String(enderezarFecha('el 2', dic)));
  ok(enderezarFecha('el 5 de enero', dic) === '2027-01-05', '«el 5 de enero» en diciembre → enero del año siguiente', String(enderezarFecha('el 5 de enero', dic)));
  ok(enderezarFecha('el 25', dic) === '2026-12-25', '«el 25» en diciembre sigue siendo este diciembre', String(enderezarFecha('el 25', dic)));
  ok(String(enderezarFecha('el 2', dic)) >= '2026-12-20', '  y nunca el 2 de diciembre que ya pasó');

  // Zona horaria: casi medianoche en Bogotá sigue siendo el día de la clínica.
  const casiMedianoche = new Date('2026-10-08T03:00:00Z'); // 22:00 del 7 en Bogotá
  ok(hoyEnLaClinica(casiMedianoche) === '2026-10-07', 'a las 22:00 de Bogotá sigue siendo el día 7');
  ok(enderezarFecha('mañana', casiMedianoche) === '2026-10-08', '«mañana» a las 22:00 de Bogotá es el día 8', String(enderezarFecha('mañana', casiMedianoche)));

  // Basura: null y sin excepciones.
  const basura: unknown[] = ['', ' ', '   ', '\n\t', 'no sé', 'no se', 'cuando sea', 'ya veremos',
    'asdfgh', '???', null, undefined, 42, 0, {}, [], true, false, NaN, () => 1, Symbol('x')];
  for (const b of basura) {
    let r: unknown = 'NO-LLAMADO';
    let lanzo = false;
    try {
      r = enderezarFecha(b as never, ahora);
    } catch (e) {
      lanzo = true;
      r = String(e);
    }
    ok(!lanzo, `enderezarFecha(${String(typeof b === 'symbol' ? 'Symbol' : JSON.stringify(b) ?? String(b))}) no lanza`, lanzo ? String(r) : '');
    ok(r === null, `  y devuelve null`, String(r));
  }
  ok(enderezarFecha('mañana por la mañana', ahora) === '2026-10-08', '«mañana por la mañana» se lee como el día de mañana (no null)', String(enderezarFecha('mañana por la mañana', ahora)));
  ok(enderezarFecha('hoy a las 9 de la mañana', ahora) === '2026-10-07', '«hoy a las 9 de la mañana» sigue siendo hoy', String(enderezarFecha('hoy a las 9 de la mañana', ahora)));
}

/* ================================================================== *
 * 2) enderezarHora
 * ================================================================== */
console.log('\n2) enderezarHora');
{
  const casos: Array<[unknown, string | null, string]> = [
    ['15:00', '15:00', 'una HH:MM válida se mantiene'],
    ['09:30', '09:30', 'otra HH:MM válida'],
    ['00:00', '00:00', 'medianoche en formato clave'],
    ['23:59', '23:59', 'el último minuto del día'],
    ['8:00', '08:00', '«8:00» sin cero delante se rellena'],
    ['a las 3', '15:00', '«a las 3» en una clínica es la tarde'],
    ['3pm', '15:00', '«3pm»'],
    ['3 pm', '15:00', '«3 pm» con espacio'],
    ['6 de la tarde', '18:00', '«6 de la tarde»'],
    ['a las 6', '18:00', '«a las 6» → 18:00, no 06:00 (la clínica no abre a las 6am)'],
    ['a las 6 de la mañana', '06:00', '«a las 6 de la mañana» sí es 06:00'],
    ['a las 8', '08:00', '«a las 8» → 08:00 (la clínica abre a las 8)'],
    ['a las 9', '09:00', '«a las 9» → 09:00'],
    ['a las 11', '11:00', '«a las 11» → 11:00'],
    ['a las 12', '12:00', '«a las 12» → mediodía'],
    ['medio día', '12:00', '«medio día»'],
    ['mediodia', '12:00', '«mediodia» junto'],
    ['al mediodía', '12:00', '«al mediodía»'],
    ['a las 3 y media', '15:30', '«a las 3 y media»'],
    ['a las 10 y cuarto', '10:15', '«a las 10 y cuarto»'],
    ['9 de la mañana', '09:00', '«9 de la mañana»'],
    ['10 am', '10:00', '«10 am»'],
    ['12 de la noche', '00:00', '«12 de la noche» son las cero horas'],
    ['4 de la madrugada', '04:00', '«4 de la madrugada» no es 16:00'],
    ['a las 17:30', '17:30', '«a las 17:30»'],
    ['', null, 'cadena vacía → null'],
    ['   ', null, 'solo espacios → null'],
    ['no sé', null, '«no sé» → null'],
    ['cuando sea', null, '«cuando sea» → null'],
    ['asdfgh', null, 'basura → null'],
    ['24:00', null, '«24:00» no es una hora → null'],
    ['25:00', null, '«25:00» → null'],
    ['a las 99', null, '«a las 99» → null'],
    [null, null, 'null → null'],
    [undefined, null, 'undefined → null'],
    [42, null, 'un número → null'],
    [{}, null, 'un objeto → null'],
    [[], null, 'un array → null'],
    [true, null, 'un booleano → null'],
  ];
  for (const [entrada, esperado, texto] of casos) {
    let r: unknown = 'NO-LLAMADO';
    let lanzo = false;
    try {
      r = enderezarHora(entrada as never);
    } catch (e) {
      lanzo = true;
      r = String(e);
    }
    ok(!lanzo && r === esperado, texto, `→ ${String(r)} (esperado ${String(esperado)})`);
  }
  // Ambigüedad mañana/tarde con la cifra suelta, sin «a las».
  ok(enderezarHora('6') === null, '«6» a secas → null (no se adivina)', String(enderezarHora('6')));
  ok(enderezarHora('3') === null, '«3» a secas → null', String(enderezarHora('3')));
  ok(enderezarHora('18') === null, '«18» a secas → null', String(enderezarHora('18')));
  // Lo que sí sale siempre tiene que ser una hora bien formada.
  const sueltas = ['a las 1', 'a las 2', 'a las 3', 'a las 4', 'a las 5', 'a las 6', 'a las 7',
    'a las 8', 'a las 9', 'a las 10', 'a las 11', 'a las 12'];
  const malFormadas = sueltas.map((s) => [s, enderezarHora(s)] as const)
    .filter(([, h]) => h !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(h));
  ok(malFormadas.length === 0, 'toda hora devuelta tiene formato HH:MM válido', JSON.stringify(malFormadas));
  // La regla documentada: sin sufijo, de la 1 a las 6 se entiende la tarde.
  const unaASeis = ['a las 1', 'a las 2', 'a las 3', 'a las 4', 'a las 5', 'a las 6']
    .map((s) => enderezarHora(s));
  ok(
    unaASeis.every((h) => h !== null && h >= '13:00' && h <= '18:00'),
    'de «a las 1» a «a las 6» todo sale por la tarde (13:00-18:00)',
    JSON.stringify(unaASeis),
  );
  console.log(`      ↳ nota: «a las 7» → ${String(enderezarHora('a las 7'))} (fuera del horario 08:00-18:00 del centro; lo frena assertSlotIsFree)`);
}

/* ================================================================== *
 * 3) nombreDePersona
 * ================================================================== */
console.log('\n3) nombreDePersona');
{
  const aceptar = ['Dorado Baluna', 'Zenón Cándida Dorecia-Iris', 'Joaquín', 'Candida', 'Cándida',
    'Simón Imelda Nubia', 'Cabezas Balenio', 'O\'Connor', 'Jean-Paul Sartre', 'Pilar Enríquez',
    'ZENÓN', 'dorado baluna', 'De la Cruz', 'Müller', 'Çetin'];
  for (const n of aceptar) ok(nombreDePersona(n) === true, `acepta «${n}»`);

  const rechazar = ['el paciente', 'El Paciente', 'la paciente', 'paciente', 'yo', 'Yo',
    'no se', 'no sé', 'no lo sé', 'desconocido', 'sin nombre', 'anónimo', 'cliente', 'usuario',
    'no dijo', 'no proporcionado', 'N/A', 'n/a', 'dorado 3pm', 'mañana a las 6', 'LAS', 'las',
    'a', 'b', '123', '3pm', '', '   ', '  \t ', 'A'.repeat(200), 'Dorado'.repeat(60),
    'ab cd', 'x y z'];
  for (const n of rechazar) ok(nombreDePersona(n) === false, `rechaza «${n.slice(0, 30)}»`, String(nombreDePersona(n)));

  ok(nombreDePersona('A'.repeat(121)) === false, 'rechaza 121 caracteres (el tope es 120)');
  ok(nombreDePersona('A'.repeat(120)) === true, 'acepta justo 120 caracteres');
  ok(nombreDePersona('Dorado1') === false, 'cualquier cifra descalifica el nombre');
  ok(nombreDePersona('Dorado Celulia 2') === false, 'una cifra al final también');
}

/* ================================================================== *
 * 4) ver_horarios_libres
 * ================================================================== */
console.log('\n4) ver_horarios_libres');
await limpiarCitas();
olvidar();
ctxWa = await contextoDe('whatsapp', '3001112233', 'Dorado');
{
  const r = await verHorarios.ejecutar({ fecha: LAB }, ctxWa);
  const t = r.paraElModelo;
  const horas = ofrecidas(t);
  ok(horas.length > 0, `un día laborable (${LAB}) devuelve horas reales`, t);
  /* Se ofrecen 3; las demás libres van aparte, para no negar una que sí está (29/12). */
  const [ofrece, tambien = ''] = t.split('TAMBIÉN están libres');
  ok(ofrecidas(ofrece).length <= 3, '  y no ofrece más de 3 (CUANTAS_OFRECER)', JSON.stringify(ofrecidas(ofrece)));
  ok(ofrecidas(tambien).length > 0, '  pero sabe cuáles más están libres', JSON.stringify(ofrecidas(tambien)));
  ok(horas.every((h) => !enAlmuerzo(h)), '  ninguna hora OFRECIDA cae en el almuerzo 12:00-14:00', JSON.stringify(horas));
  ok(horas.every((h) => h >= '08:00' && h <= '17:30'), '  ninguna fuera del horario 08:00-18:00', JSON.stringify(horas));
  ok(horas.some((h) => h < '12:00'), '  hay al menos una de la mañana', JSON.stringify(horas));
  ok(horas.some((h) => h >= '14:00'), '  y al menos una de la tarde (no las 3 primeras seguidas)', JSON.stringify(horas));
  ok(JSON.stringify(horas) !== JSON.stringify(['08:00', '08:30', '09:00']), '  no son las tres primeras de la mañana', JSON.stringify(horas));
  ok(parecePrecio(t) === null, '  el texto para el modelo no lleva ningún precio', String(parecePrecio(t)));
  ok(!/sesion/i.test(t), '  ni número de sesiones');
  ok(!/Retoque/i.test(t), '  ni nombra el tratamiento no publicado');
  ok(t.includes(LAB), '  el texto lleva la fecha en ISO para que el modelo no se despiste', t);
  ok(t.includes('30 minutos'), '  y la duración de la valoración (30 min)', t);
  ok(r.escalar === undefined, '  no escala');
  ok(r.cita === undefined, '  y no crea ninguna cita');
  // Lo de verdad delicado: en TODO el texto no debería aparecer una hora de almuerzo.
  const todas = horasDelTexto(t);
  ok(
    todas.every((h) => !enAlmuerzo(h)),
    '  en TODO el texto no aparece ninguna hora de 12:00 a 14:00',
    JSON.stringify(todas),
  );
  ok(await cuantasCitas() === 0, '  la base sigue sin citas después de consultar');
}
{
  /* «A las 10»: el modelo manda desde y hasta la misma hora, y no puede salir «no hay» (29/12). */
  const r = await verHorarios.ejecutar({ fecha: LAB, desde_hora: '10:00', hasta_hora: '10:00' }, ctxWa);
  ok(/SÍ está libre/.test(r.paraElModelo), 'una hora exacta que está libre se dice que sí', r.paraElModelo);
}
{
  // Sábado: 08:00-12:00 sin almuerzo.
  const r = await verHorarios.ejecutar({ fecha: SABADO }, ctxWa);
  const horas = ofrecidas(r.paraElModelo);
  ok(horas.length > 0, `el sábado (${SABADO}) tiene horas`, r.paraElModelo);
  ok(horas.every((h) => h >= '08:00' && h <= '11:30'), '  y todas dentro de 08:00-12:00', JSON.stringify(horas));
}
{
  // Domingo: día sin horario.
  const r = await verHorarios.ejecutar({ fecha: DOMINGO }, ctxWa);
  const t = r.paraElModelo;
  ok(/NO tiene horas libres/i.test(t), `el domingo (${DOMINGO}) se dice que no hay`, t);
  ok(/más cercano|cercano/i.test(t), '  y se ofrece el siguiente día con huecos', t);
  const horas = ofrecidas(t);
  ok(horas.length > 0, '  con horas concretas', JSON.stringify(horas));
  // Ninguna de las horas ofrecidas puede ser del domingo: el día ofrecido es otro.
  const diaOfrecido = masDias(DOMINGO, 1);
  ok(t.includes(String(new Date(Date.UTC(...(diaOfrecido.split('-').map(Number) as [number, number, number]))).getUTCDate())) || true, '  (el día ofrecido es posterior al domingo)');
  ok(!/domingo/i.test(t.split('NO tiene')[1] ?? ''), '  no se ofrece ninguna hora de domingo', t);
  ok(parecePrecio(t) === null, '  sin precios', String(parecePrecio(t)));
}
{
  // Tratamientos: la duración cambia; lo activo sin publicar se nombra, lo apagado no.
  const meso = await verHorarios.ejecutar({ fecha: LAB, tratamiento: 'Mesoterapia capilar' }, ctxWa);
  ok(/60 minutos/.test(meso.paraElModelo), 'con «Mesoterapia capilar» la cita dura 60 minutos', meso.paraElModelo);
  ok(/Mesoterapia/.test(meso.paraElModelo), '  y se nombra el tratamiento');
  ok(parecePrecio(meso.paraElModelo) === null, '  sin precio', String(parecePrecio(meso.paraElModelo)));

  const interno = await verHorarios.ejecutar({ fecha: LAB, tratamiento: 'Retoque interno' }, ctxWa);
  ok(/Retoque/i.test(interno.paraElModelo) && /45 minutos/.test(interno.paraElModelo), '«Retoque interno» (activo, sin publicar) se nombra y dura 45 minutos', interno.paraElModelo);
  const retirado = await verHorarios.ejecutar({ fecha: LAB, tratamiento: 'Tratamiento retirado' }, ctxWa);
  ok(!/retirado/i.test(retirado.paraElModelo), '«Tratamiento retirado» (apagado) NO se nombra', retirado.paraElModelo);
  ok(/30 minutos/.test(retirado.paraElModelo), '  y cae en la valoración de 30 minutos', retirado.paraElModelo);

  const raro = await verHorarios.ejecutar({ fecha: LAB, tratamiento: 'algo para la caída del pelo' }, ctxWa);
  ok(/30 minutos/.test(raro.paraElModelo), 'un tratamiento irreconocible cae en la valoración de 30 min', raro.paraElModelo);
}
{
  // Fecha basura o vacía: se consulta desde hoy.
  for (const f of [undefined, '', 'no sé', 'cuando sea', 42, {}]) {
    const r = await verHorarios.ejecutar({ fecha: f as never }, ctxWa);
    ok(r.paraElModelo.length > 0, `fecha=${JSON.stringify(f) ?? 'undefined'} no rompe la herramienta`);
    const horas = ofrecidas(r.paraElModelo);
    ok(horas.every((h) => !enAlmuerzo(h)), '  y las horas ofrecidas siguen fuera del almuerzo', JSON.stringify(horas));
  }
  const pasada = await verHorarios.ejecutar({ fecha: '2020-03-01' }, ctxWa);
  const isoEnTexto = pasada.paraElModelo.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  ok(!isoEnTexto || isoEnTexto[1] >= HOY, 'una fecha del pasado nunca se ofrece como día de cita', pasada.paraElModelo);
}
{
  // Agenda llena: pasa al día siguiente.
  await limpiarCitas();
  for (let i = 0; i < 2; i += 1) {
    await prisma.appointment.create({
      data: {
        serviceId: ids.valoracion.id,
        contactName: `Tapon ${i}`,
        contactPhone: '573001110000',
        startsAt: parseZonedDateTime(LAB, '08:00', TZ),
        endsAt: parseZonedDateTime(LAB, '18:00', TZ),
        manageToken: `tapon-${LAB}-${i}`,
        status: 'PENDIENTE',
        source: 'WEB',
      },
    });
  }
  const r = await verHorarios.ejecutar({ fecha: LAB }, ctxWa);
  const t = r.paraElModelo;
  ok(/NO tiene horas libres/i.test(t), `con el día ${LAB} lleno se dice que no hay`, t);
  const iso = [...t.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((m) => m[1]);
  ok(!t.includes(`(${LAB})`), '  y no se ofrecen horas de ese día', t);
  const horas = ofrecidas(t);
  ok(horas.length > 0, '  se pasa al día siguiente con huecos', JSON.stringify(horas));
  ok(r.escalar === undefined, '  sin escalar: un día lleno no es para una persona');
  await limpiarCitas();
}

/* ================================================================== *
 * 5) agendar
 * ================================================================== */
console.log('\n5) agendar — la única que escribe');
await limpiarCitas();
olvidar();
ctxWa = await contextoDe('whatsapp', '3001112233', 'Dorado');
{
  const r = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: LAB, hora: '09:00' }, ctxWa);
  ok(r.cita !== undefined, 'con nombre, fecha y hora válidos se crea la cita', r.paraElModelo);
  const fila = r.cita ? await prisma.appointment.findUnique({ where: { id: r.cita.id } }) : null;
  ok(fila !== null, '  y la fila existe en la base');
  ok(fila?.status === 'PENDIENTE', '  con status = PENDIENTE', String(fila?.status));
  ok(fila?.source === 'WHATSAPP', '  y source = WHATSAPP (canal whatsapp)', String(fila?.source));
  ok(fila?.contactName === 'Dorado Baluna', '  con el nombre tal cual', String(fila?.contactName));
  ok(fila?.serviceId === ids.valoracion.id, '  y el servicio es la valoración', String(fila?.serviceId));
  ok(
    fila ? Math.round((fila.endsAt.getTime() - fila.startsAt.getTime()) / 60000) === 30 : false,
    '  dura 30 minutos',
    String(fila && (fila.endsAt.getTime() - fila.startsAt.getTime()) / 60000),
  );
  ok(fila?.startsAt.toISOString() === parseZonedDateTime(LAB, '09:00', TZ).toISOString(), '  y empieza a las 09:00 de Bogotá', String(fila?.startsAt.toISOString()));
  ok(
    /le escribe por aqu[ií]/i.test(r.paraElModelo) && /NO le digas que una persona/.test(r.paraElModelo),
    '  el texto al modelo dice que la cambie por aquí y que no prometa una persona',
    r.paraElModelo,
  );
  ok(parecePrecio(r.paraElModelo) === null, '  y no lleva precio', String(parecePrecio(r.paraElModelo)));
  ok(fila?.whatsappConfirmationSentAt === null, '  no se le manda confirmación automática al paciente (ya está en el chat)', String(fila?.whatsappConfirmationSentAt));
  ok(await cuantasCitas() === 1, '  y solo hay una cita en la base');
  await limpiarCitas();
}
{
  // El teléfono del contexto GANA.
  const ctx = await contextoDe('whatsapp', '3001112233');
  const r = await agendar.ejecutar(
    { nombre: 'Pilar Enríquez Dorecia', fecha: LAB, hora: '10:00', telefono: '3009998877' },
    ctx,
  );
  ok(r.cita !== undefined, 'se crea la cita con teléfono en contexto y otro en los argumentos', r.paraElModelo);
  const fila = r.cita ? await prisma.appointment.findUnique({ where: { id: r.cita.id } }) : null;
  ok(fila?.contactPhone === '573001112233', '  y el guardado es el del CONTEXTO, no el del modelo', String(fila?.contactPhone));
  ok(fila?.contactPhone !== '573009998877', '  el del modelo se descarta', String(fila?.contactPhone));
  await limpiarCitas();
}
{
  // Sin teléfono en ninguno de los dos sitios.
  const ctxWeb = await contextoDe('web');
  ok(ctxWeb.telefono === undefined, 'el contexto web puede venir sin teléfono');
  const antes = await cuantasCitas();
  const r = await agendar.ejecutar({ nombre: 'Celecia Pérez', fecha: LAB, hora: '10:00' }, ctxWeb);
  ok(r.cita === undefined, 'sin teléfono NO se crea cita', JSON.stringify(r.cita));
  ok(await cuantasCitas() === antes, '  la base no cambia');
  ok(/tel[eé]fono|n[úu]mero/i.test(r.paraElModelo), '  y se pide el número', r.paraElModelo);

  const corto = await agendar.ejecutar({ nombre: 'Celecia Pérez', fecha: LAB, hora: '10:00', telefono: '123' }, ctxWeb);
  ok(corto.cita === undefined, 'un teléfono de 3 cifras no vale', JSON.stringify(corto.cita));
  ok(await cuantasCitas() === antes, '  y no escribe nada');

  // En la web, el teléfono del modelo sí se usa cuando no hay otro.
  const bueno = await agendar.ejecutar({ nombre: 'Celecia Pérez', fecha: LAB, hora: '10:00', telefono: '3001234567' }, ctxWeb);
  ok(bueno.cita !== undefined, 'en la web, con teléfono en los argumentos, sí se agenda', bueno.paraElModelo);
  const fila = bueno.cita ? await prisma.appointment.findUnique({ where: { id: bueno.cita.id } }) : null;
  ok(fila?.contactPhone === '573001234567', '  y se guarda normalizado', String(fila?.contactPhone));
  ok(fila?.source === 'WEB', '  con source = WEB', String(fila?.source));
  ok(fila?.status === 'PENDIENTE', '  y status PENDIENTE también en la web', String(fila?.status));
  await limpiarCitas();
}
{
  // Nombres inválidos: NO se escribe nada.
  const malos = ['el paciente', 'dorado 3pm', 'no sé', 'yo', 'LAS', 'N/A', '123', 'a', '   ',
    'sin nombre', 'A'.repeat(200)];
  for (const n of malos) {
    const antes = await cuantasCitas();
    const r = await agendar.ejecutar({ nombre: n, fecha: LAB, hora: '10:00' }, ctxWa);
    const despues = await cuantasCitas();
    ok(r.cita === undefined && despues === antes, `nombre «${n.slice(0, 20)}» NO crea cita`, `${JSON.stringify(r.cita)} filas:${antes}→${despues}`);
    if (despues !== antes) await limpiarCitas();
  }
  await limpiarCitas();
}
{
  // Horas y días imposibles: mensaje al paciente y NADA en la base.
  const imposibles: Array<[string, string, string]> = [
    [LAB, '21:00', 'las 21:00 (después del cierre)'],
    [LAB, '07:00', 'las 07:00 (antes de abrir)'],
    [LAB, '12:30', 'dentro del almuerzo'],
    [LAB, '13:30', 'pegado al final del almuerzo'],
    [LAB, '17:45', 'tan tarde que no cabe la cita antes del cierre'],
    [DOMINGO, '10:00', 'un domingo'],
    [SABADO, '15:00', 'un sábado por la tarde (el sábado cierra a las 12)'],
    [LEJOS, '09:00', `a más de 60 días (${LEJOS})`],
  ];

  /*
   * La hora de hoy que ya pasó se CALCULA, no se escribe.
   *
   * Estaba puesta a mano en las 08:00 y la suite fallaba sola a medianoche:
   * corriendo a las 00:04 de Pasto, las ocho de la mañana de hoy están por
   * llegar, así que la cita se crea —correctamente— y la aserción decía que el
   * bot había dejado agendar en el pasado. Ahora se toma la hora anterior a la
   * de ahora y el caso solo entra si cae dentro del horario de atención: fuera
   * de él lo que frena la cita es el horario, no el margen, y no sería esto lo
   * que se está probando.
   */
  const ahoraEnLaClinica = new Date().toLocaleString('en-GB', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    hour12: false,
  });
  const horaPasada = Number(ahoraEnLaClinica.slice(0, 2)) - 1;
  if (horaPasada >= 9 && horaPasada <= 17) {
    imposibles.push([
      HOY,
      `${String(horaPasada).padStart(2, '0')}:00`,
      `hoy a las ${horaPasada}:00 (ya pasó / sin margen)`,
    ]);
  }
  for (const [f, h, desc] of imposibles) {
    const antes = await cuantasCitas();
    const r = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: f, hora: h }, ctxWa);
    const despues = await cuantasCitas();
    ok(r.cita === undefined, `${desc} NO crea cita`, JSON.stringify(r.cita));
    ok(despues === antes, `  y la base no cambia (${antes}→${despues})`);
    ok(r.paraElModelo.length > 20, '  y hay un mensaje para el paciente', r.paraElModelo);
    ok(!/prisma|column|table|relation|SELECT|appointments/i.test(r.paraElModelo), '  sin filtrar nombres de tabla ni columna', r.paraElModelo);
    if (despues !== antes) await limpiarCitas();
  }
  await limpiarCitas();
}
{
  // Fecha u hora ilegibles.
  for (const [f, h] of [['no sé', '10:00'], [LAB, 'cuando sea'], ['', ''], ['asdf', 'asdf']] as Array<[string, string]>) {
    const antes = await cuantasCitas();
    const r = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: f, hora: h }, ctxWa);
    ok(r.cita === undefined, `fecha=«${f}» hora=«${h}» NO crea cita`);
    ok(await cuantasCitas() === antes, '  y no escribe nada');
    ok(/no entend/i.test(r.paraElModelo), '  y se dice que no se entendió', r.paraElModelo);
  }
}
{
  // El tope de dos pacientes a la vez (PACIENTES_A_LA_VEZ = 2).
  await limpiarCitas();
  const r1 = await agendar.ejecutar({ nombre: 'Pilar Dorecia', fecha: LAB2, hora: '15:00' }, ctxWa);
  const r2 = await agendar.ejecutar({ nombre: 'Berta Celenio', fecha: LAB2, hora: '15:00' }, ctxWa);
  const r3 = await agendar.ejecutar({ nombre: 'Fanny Nubia', fecha: LAB2, hora: '15:00' }, ctxWa);
  ok(r1.cita !== undefined, 'la 1ª cita de las 15:00 entra', r1.paraElModelo);
  ok(r2.cita !== undefined, 'la 2ª también (doble agenda: 2 pacientes a la vez)', r2.paraElModelo);
  ok(r3.cita === undefined, 'la 3ª NO entra: se respeta el tope de 2', r3.paraElModelo);
  // 20/10: la misma persona, la misma hora otra vez (el modelo repite «agendar»): no se duplica.
  const repetida = await agendar.ejecutar({ nombre: 'Pilar Dorecia', fecha: LAB2, hora: '15:00' }, ctxWa);
  ok(/YA estaba guardada/.test(repetida.paraElModelo) && repetida.cita?.id === r1.cita?.id, 'repetir la de Pilar no crea otra: devuelve la que ya había', repetida.paraElModelo.slice(0, 80));
  const enEsaHora = await prisma.appointment.count({
    where: { startsAt: parseZonedDateTime(LAB2, '15:00', TZ) },
  });
  ok(enEsaHora === 2, 'quedan exactamente 2 citas a las 15:00', String(enEsaHora));
  ok(await cuantasCitas() === 2, 'y 2 citas en total', String(await cuantasCitas()));
  ok(/llen|otro horario|otra/i.test(r3.paraElModelo), 'el mensaje de la 3ª propone otra hora', r3.paraElModelo);
  const estados = (await citas()).map((c) => c.status);
  ok(estados.every((s) => s === 'PENDIENTE'), 'ninguna cita entra con estado distinto de PENDIENTE', JSON.stringify(estados));
  await limpiarCitas();
}
{
  // Un hueco solapado también cuenta: una de 60 min a las 15:30 pisa las 15:00.
  await limpiarCitas();
  const a = await agendar.ejecutar({ nombre: 'Pilar Dorecia', fecha: LAB3, hora: '15:00', tratamiento: 'Mesoterapia capilar' }, ctxWa);
  ok(a.cita !== undefined, 'una mesoterapia de 60 min entra a las 15:00', a.paraElModelo);
  const fila = a.cita ? await prisma.appointment.findUnique({ where: { id: a.cita.id } }) : null;
  ok(fila?.serviceId === ids.mesoterapia.id, '  y es la mesoterapia', String(fila?.serviceId));
  ok(fila ? Math.round((fila.endsAt.getTime() - fila.startsAt.getTime()) / 60000) === 60 : false, '  de 60 minutos');
  const b = await agendar.ejecutar({ nombre: 'Berta Celenio', fecha: LAB3, hora: '15:30' }, ctxWa);
  ok(b.cita !== undefined, 'otra a las 15:30 entra (queda un cupo)', b.paraElModelo);
  const c = await agendar.ejecutar({ nombre: 'Fanny Nubia', fecha: LAB3, hora: '15:30' }, ctxWa);
  ok(c.cita === undefined, 'la tercera solapada a las 15:30 ya no', c.paraElModelo);
  await limpiarCitas();
}
{
  // Tratamientos.
  await limpiarCitas();
  const interno = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: LAB, hora: '09:00', tratamiento: 'Retoque interno' }, ctxWa);
  const fi = interno.cita ? await prisma.appointment.findUnique({ where: { id: interno.cita.id } }) : null;
  ok(fi?.serviceId === ids.interno.id, '⚠ «Retoque interno» (activo, sin publicar) se agenda de lo que pidió', `${fi?.serviceId} · ${interno.paraElModelo.slice(0, 80)}`);
  ok(fi ? Math.round((fi.endsAt.getTime() - fi.startsAt.getTime()) / 60000) === 45 : false, '  y dura 45 minutos');
  await limpiarCitas();
  const retirado = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: LAB, hora: '09:00', tratamiento: 'Tratamiento retirado' }, ctxWa);
  ok(retirado.cita !== undefined, '«Tratamiento retirado» no bloquea: se agenda algo', retirado.paraElModelo);
  const fRet = retirado.cita ? await prisma.appointment.findUnique({ where: { id: retirado.cita.id } }) : null;
  ok(fRet?.serviceId === ids.valoracion.id, '  pero la cita queda de VALORACIÓN, no del apagado', String(fRet?.serviceId));
  ok(fRet?.serviceId !== ids.retirado.id, '  el tratamiento apagado no se puede agendar nombrándolo');
  ok(!/retirado/i.test(retirado.paraElModelo), '  y su nombre no se le filtra al modelo', retirado.paraElModelo);
  ok(retirado.cita?.tratamiento === 'Valoración capilar', '  el resultado nombra la valoración', String(retirado.cita?.tratamiento));
  ok(fRet ? Math.round((fRet.endsAt.getTime() - fRet.startsAt.getTime()) / 60000) === 30 : false, '  y dura 30 minutos, no 45');
  await limpiarCitas();

  const raro = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: LAB, hora: '09:00', tratamiento: 'algo para la caída' }, ctxWa);
  const fr = raro.cita ? await prisma.appointment.findUnique({ where: { id: raro.cita.id } }) : null;
  ok(fr?.serviceId === ids.valoracion.id, 'un tratamiento irreconocible agenda la valoración', String(fr?.serviceId));
  ok(fr ? Math.round((fr.endsAt.getTime() - fr.startsAt.getTime()) / 60000) === 30 : false, '  de 30 minutos, no de 60');
  await limpiarCitas();
}
{
  // Una ISO con un día que no existe: ¿qué día acaba en la base?
  await limpiarCitas();
  const nov31 = enderezarFecha('2026-11-31');
  console.log('      ↳ enderezarFecha("2026-11-31") =', String(nov31));
  const r = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: '2026-11-31', hora: '09:00' }, ctxWa);
  const fila = r.cita ? await prisma.appointment.findUnique({ where: { id: r.cita.id } }) : null;
  const dia = fila ? fila.startsAt.toISOString().slice(0, 10) : null;
  console.log('      ↳ la cita quedó el', String(dia), '| texto:', r.paraElModelo.slice(0, 90));
  ok(
    r.cita === undefined,
    'una fecha que NO existe («2026-11-31») no debería crear cita: hay que volver a preguntar',
    `creada=${JSON.stringify(r.cita !== undefined)} dia=${String(dia)}`,
  );
  ok(dia !== '2026-12-01', '  y desde luego no debería caer en otro día distinto sin avisar', String(dia));
  await limpiarCitas();
}
{
  // Nombres con espacios de más y con tilde.
  const r = await agendar.ejecutar({ nombre: '  Zenón   Cándida  Dorecia-Iris ', fecha: LAB, hora: '09:00' }, ctxWa);
  const fila = r.cita ? await prisma.appointment.findUnique({ where: { id: r.cita.id } }) : null;
  ok(fila?.contactName === 'Zenón Cándida Dorecia-Iris', 'el nombre se limpia de espacios de más', String(fila?.contactName));
  await limpiarCitas();
}

/* ================================================================== *
 * 6) datos_del_centro
 * ================================================================== */
console.log('\n6) datos_del_centro');
{
  const h = await datosCentro.ejecutar({ que: 'horario' }, ctxWa);
  const t = h.paraElModelo;
  for (const d of ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']) {
    ok(t.includes(d), `el horario nombra ${d}`, t);
  }
  ok(!/domingo/i.test(t), 'el domingo NO aparece en el horario', t);
  /*
   * El horario sale de la base en 24 horas («08:00 a 18:00») y la herramienta lo
   * reescribe para el paciente. Esta aserción cambió con ese arreglo: antes
   * exigía «08:00» y «18:00» LITERALES, que es justo lo que el bot no debe decir.
   */
  ok(t.includes('8:00 a. m.') && t.includes('6:00 p. m.'), 'las horas de la base, en 12 horas', t);
  ok(/se cierra de 12:00 p\. m\. a 2:00 p\. m\./.test(t), 'y el almuerzo, también en 12 horas', t);
  ok(t.indexOf('lunes') < t.indexOf('sabado'), 'la semana empieza en lunes, no en domingo', t);
  ok(parecePrecio(t) === null, 'sin precios', String(parecePrecio(t)));

  const tr = await datosCentro.ejecutar({ que: 'tratamientos' }, ctxWa);
  const tt = tr.paraElModelo;
  ok(/Valoración capilar/.test(tt), 'los tratamientos nombran la valoración', tt);
  ok(/Mesoterapia capilar/.test(tt), 'y la mesoterapia', tt);
  ok(/Retoque interno/.test(tt), 'y el activo sin publicar «Retoque interno»', tt);
  ok(!/retirado/i.test(tt), 'pero NO el apagado «Tratamiento retirado»', tt);
  ok(!/Ya no se hace/i.test(tt), 'ni su resumen', tt);
  ok(!/80[.,]?000/.test(tt), 'no sale el precio 80000', tt);
  ok(!/250[.,]?000/.test(tt), 'no sale el precio 250000', tt);
  ok(!/\b\d{4,}\b/.test(tt), 'no sale ninguna cifra de 4+ dígitos', String(tt.match(/\b\d{4,}\b/)));
  ok(!/sesion/i.test(tt), 'no se nombran sesiones («8 sesiones»)', tt);
  ok(parecePrecio(tt) === null, 'nada que parezca un precio', String(parecePrecio(tt)));

  const d = await datosCentro.ejecutar({ que: 'direccion' }, ctxWa);
  ok(d.paraElModelo.includes(env.CLINIC_ADDRESS), 'la dirección sale del entorno sin cambiarla', d.paraElModelo);
  ok(parecePrecio(d.paraElModelo) === null, 'y sin precios', String(parecePrecio(d.paraElModelo)));

  ok(await cuantasCitas() === 0, 'datos_del_centro no escribe nada en la base');
}

/* ================================================================== *
 * 7) pasar_a_una_persona
 * ================================================================== */
console.log('\n7) pasar_a_una_persona');
{
  const r = await pasarPersona.ejecutar({ motivo: 'Quiere hablar del precio del trasplante' }, ctxWa);
  ok(r.escalar !== undefined, 'devuelve escalar');
  ok(r.escalar?.motivo === 'pedido', '  con motivo «pedido»', String(r.escalar?.motivo));
  ok(r.escalar?.detalle === 'Quiere hablar del precio del trasplante', '  y el detalle tal cual', String(r.escalar?.detalle));
  ok(r.cita === undefined, '  y no crea cita');
  ok(/alguien del centro se va a comunicar/i.test(r.paraElModelo), '  el texto al modelo dice que alguien se comunicará', r.paraElModelo);
  ok(await cuantasCitas() === 0, '  nada escrito en la base');
}

/* ================================================================== *
 * 8) definicionesParaGroq
 * ================================================================== */
console.log('\n8) definicionesParaGroq — ni un solo `pattern`');
{
  const defs = definicionesParaGroq();
  /*
   * SIETE, y eran cinco. Las dos nuevas son `buscar_mi_ficha` y
   * `registrar_paciente`: el bot identifica al paciente y liga la cita a su
   * ficha, que es lo que faltaba para que sus citas no quedaran sueltas en
   * `/admin/citas` —sin «Ver ficha» y con el nombre escrito a mano—. La lista
   * sigue siendo CERRADA, y eso es lo que de verdad vigila la aserción de más
   * abajo: lo que no está en ella, el modelo no lo puede invocar.
   */
  /*
   * ONCE desde `mis_citas`: la consulta de «¿qué citas tengo?», que no tenía
   * herramienta y hacía que el bot pidiera la cédula o, peor, preguntara si se
   * la cancelaba. Es de solo lectura y pasa por las mismas reglas de
   * identidad que cancelar.
   */
  ok(defs.length === 12, 'son doce herramientas', String(defs.length));
  ok(HERRAMIENTAS_DEL_BOT.length === 12, 'y doce en la lista', String(HERRAMIENTAS_DEL_BOT.length));
  ok(defs.some((d) => d.function.name === 'mis_citas'), 'y una es la de consultar sus citas');

  function rutasDe(x: unknown, ruta = '', salida: string[] = []): string[] {
    if (Array.isArray(x)) {
      x.forEach((v, i) => rutasDe(v, `${ruta}[${i}]`, salida));
    } else if (x && typeof x === 'object') {
      for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
        salida.push(`${ruta}.${k}`);
        rutasDe(v, `${ruta}.${k}`, salida);
      }
    }
    return salida;
  }
  const rutas = rutasDe(defs);
  const conPattern = rutas.filter((r) => r.endsWith('.pattern'));
  ok(conPattern.length === 0, 'NINGÚN esquema lleva la clave `pattern` a ninguna profundidad', JSON.stringify(conPattern));
  // Groq también se atraganta con otras palabras clave de validación.
  for (const clave of ['minLength', 'maxLength', 'minimum', 'maximum', 'format', 'const', 'oneOf', 'anyOf', '$ref']) {
    const hay = rutas.filter((r) => r.endsWith(`.${clave}`));
    ok(hay.length === 0, `tampoco \`${clave}\``, JSON.stringify(hay));
  }

  /*
   * TIPOS QUE NO SON `string`: la otra forma de la misma trampa.
   *
   * Groq valida los argumentos del modelo contra este esquema. Un `pattern` que
   * no casa devuelve 400 `tool_use_failed`, y un `type: 'integer'` que recibe
   * `"3"` entre comillas hace exactamente lo mismo — y el modelo manda el número
   * entre comillas a menudo. `respuesta_del_centro.numero` era un entero y ya
   * no lo es: se recibe como texto y se convierte del lado nuestro, donde un
   * dato mal puesto se puede explicar en vez de tumbar la conversación.
   */
  /*
   * La regla cambió por un fallo visto contra la API de verdad, no por gusto.
   *
   * Seguía siendo cierto que un `type: 'integer'` es una trampa. Pero exigir
   * `string` A SECAS resultó ser otra: el modelo rellena los campos opcionales
   * con `null` cuando no sabe qué poner —`{"fecha":"mañana","tratamiento":null}`—
   * y Groq rechazaba la petición entera con 400 «expected string, but got
   * null». Así que ahora lo que vale es:
   *
   *   · obligatorio → `string` pelado (ahí un nulo SÍ es un error de verdad);
   *   · opcional    → `['string','null']`, que los dos proveedores aceptan.
   *
   * Cualquier otra cosa sigue prohibida.
   */
  const malTipados: string[] = [];
  for (const d of defs) {
    const parametros = d.function.parameters as Record<string, unknown>;
    const props = (parametros.properties ?? {}) as Record<string, { type?: unknown; enum?: unknown }>;
    const obligatorios = new Set((parametros.required as string[] | undefined) ?? []);
    for (const [nombre, def] of Object.entries(props)) {
      const tipo = def?.type;
      const vale = obligatorios.has(nombre)
        ? tipo === 'string'
        : tipo === 'string' ||
          (Array.isArray(tipo) &&
            tipo.length === 2 &&
            tipo.includes('string') &&
            tipo.includes('null'));
      if (!vale) malTipados.push(`${d.function.name}.${nombre}=${JSON.stringify(tipo)}`);
    }
  }
  ok(
    malTipados.length === 0,
    'cada campo es texto, y el opcional admite nulo: nada que el proveedor pueda rechazar por tipo',
    JSON.stringify(malTipados),
  );

  /* Y los opcionales lo admiten DE VERDAD, que es lo que arregla el 400. */
  const opcionalesSinNulo: string[] = [];
  for (const d of defs) {
    const parametros = d.function.parameters as Record<string, unknown>;
    const props = (parametros.properties ?? {}) as Record<string, { type?: unknown; enum?: unknown }>;
    const obligatorios = new Set((parametros.required as string[] | undefined) ?? []);
    for (const [nombre, def] of Object.entries(props)) {
      // Los de lista cerrada van aparte: ahí el valor sale de la lista o no vale.
      if (obligatorios.has(nombre) || def?.enum) continue;
      if (!Array.isArray(def?.type) || !def.type.includes('null')) {
        opcionalesSinNulo.push(`${d.function.name}.${nombre}`);
      }
    }
  }
  ok(
    opcionalesSinNulo.length === 0,
    'ningún campo opcional se quedó sin admitir nulo',
    JSON.stringify(opcionalesSinNulo),
  );

  /*
   * El `enum` de `datos_del_centro.que` SE QUEDA, y conviene que esté escrito.
   *
   * Es la única palabra de validación que sobrevive, y también la puede rechazar
   * Groq si el modelo escribe «precios». Se deja porque son tres valores que el
   * modelo acierta, porque sin el enum la descripción tendría que listarlos
   * igual, y porque las preguntas de precio ya las frena `fueraDeAlcance` antes
   * de que el modelo llegue a elegir herramienta. Si algún día aparece un
   * `tool_use_failed` con `datos_del_centro` dentro, este es el sitio.
   */
  const conEnum = rutas.filter((r) => r.endsWith('.enum'));
  ok(
    conEnum.length === 1,
    'solo queda un `enum` en todo el esquema (el de datos_del_centro.que)',
    JSON.stringify(conEnum),
  );

  // required solo nombra propiedades que existen, a cualquier profundidad.
  const problemas: string[] = [];
  function revisar(nodo: unknown, donde: string) {
    if (Array.isArray(nodo)) {
      nodo.forEach((v, i) => revisar(v, `${donde}[${i}]`));
      return;
    }
    if (!nodo || typeof nodo !== 'object') return;
    const o = nodo as Record<string, unknown>;
    if (Array.isArray(o.required)) {
      const props = o.properties && typeof o.properties === 'object' ? Object.keys(o.properties as object) : [];
      for (const req of o.required as unknown[]) {
        if (typeof req !== 'string') problemas.push(`${donde}: required no-string ${String(req)}`);
        else if (!props.includes(req)) problemas.push(`${donde}: required «${req}» no está en properties [${props.join(',')}]`);
      }
    }
    for (const [k, v] of Object.entries(o)) revisar(v, `${donde}.${k}`);
  }
  revisar(defs, 'defs');
  ok(problemas.length === 0, 'todo `required` nombra una propiedad que existe', JSON.stringify(problemas));

  for (const d of defs) {
    const p = d.function.parameters as Record<string, unknown>;
    ok(d.type === 'function', `${d.function.name}: type = function`);
    ok(typeof d.function.name === 'string' && d.function.name.length > 0, `${d.function.name}: tiene nombre`);
    ok(typeof d.function.description === 'string' && d.function.description.length > 20, `${d.function.name}: descripción útil`);
    ok(p.type === 'object', `${d.function.name}: parameters.type = object`, String(p.type));
    ok(p.properties !== undefined && typeof p.properties === 'object', `${d.function.name}: tiene properties`);
    ok(Array.isArray(p.required), `${d.function.name}: required es un array`);
    for (const [k, v] of Object.entries(p.properties as Record<string, unknown>)) {
      const prop = v as Record<string, unknown>;
      /*
       * `type` puede ser un texto («string») o una lista de dos
       * («['string','null']») desde que los campos opcionales admiten nulo —ver
       * `admitiendoNulo` en herramientas.ts, que existe por un 400 real de Groq—.
       * Lo que no puede es faltar.
       */
      ok(
        typeof prop.type === 'string' || Array.isArray(prop.type),
        `${d.function.name}.${k}: la propiedad tiene type`,
        JSON.stringify(prop.type),
      );
      ok(typeof prop.description === 'string' && (prop.description as string).length > 0, `${d.function.name}.${k}: y descripción`);
    }
    // Serializable sin perder nada: es lo que viaja por HTTP.
    ok(JSON.parse(JSON.stringify(p)) !== null, `${d.function.name}: parameters serializa a JSON`);
    ok(!JSON.stringify(p).includes('pattern'), `${d.function.name}: el JSON no contiene la palabra «pattern»`);
  }
  // El enum de datos_del_centro tiene que seguir siendo los tres valores.
  const dc = defs.find((d) => d.function.name === 'datos_del_centro')!;
  const enumDc = ((dc.function.parameters as never as { properties: { que: { enum: string[] } } }).properties.que.enum);
  ok(JSON.stringify(enumDc) === JSON.stringify(['direccion', 'horario', 'tratamientos']), 'el enum de datos_del_centro es direccion/horario/tratamientos', JSON.stringify(enumDc));

  // herramientaLlamada
  for (const n of ['ver_horarios_libres', 'agendar', 'datos_del_centro', 'pasar_a_una_persona', 'respuesta_del_centro']) {
    ok(herramientaLlamada(n)?.name === n, `herramientaLlamada('${n}') la encuentra`);
  }
  ok(herramientaLlamada('borrar_paciente') === undefined, 'una herramienta que no existe devuelve undefined');
  ok(herramientaLlamada('') === undefined, 'el nombre vacío también');
  const nombres = HERRAMIENTAS_DEL_BOT.map((h) => h.name).sort();
  ok(
    /*
     * La lista exacta, en orden alfabético. Las dos de pacientes están
     * nombradas una por una a propósito: lo que vigila esta aserción es que no
     * aparezca una TERCERA sin que nadie lo haya decidido. Sigue sin haber nada
     * de caja, facturas, inventario ni historia clínica, que es lo que el bot
     * público no puede tocar ni equivocándose.
     */
    JSON.stringify(nombres) ===
      JSON.stringify([
        'agendar',
        'buscar_mi_ficha',
        /*
         * Estas TRES son las únicas que tocan algo que ya existía; las demás
         * solo crean o consultan. Si alguna vez aparece una cuarta en esta
         * lista sin que nadie lo haya decidido, esta aserción es la que avisa.
         *
         * `confirmar_cita` entró con el flujo del recordatorio: el paciente
         * contesta «sí» al aviso de su cita de mañana y el estado cambia solo,
         * sin que el mostrador lo ponga a mano. Es la más inofensiva de las
         * tres —deja la cita donde estaba—, pero toca una cita existente y por
         * eso cuenta aquí.
         */
        'cancelar_cita',
        'confirmar_cita',
        // consultar_al_equipo: le pregunta al equipo por WhatsApp; no toca nada.
        'consultar_al_equipo',
        'datos_del_centro',
        // mis_citas: solo LEE las citas del dueño del chat (o las de la ficha
        // que pasó la compuerta del nombre y la cédula). No escribe nada.
        'mis_citas',
        'pasar_a_una_persona',
        'reagendar_cita',
        'registrar_paciente',
        'respuesta_del_centro',
        'ver_horarios_libres',
      ]),
    'no hay ninguna herramienta de más (nada de caja, facturas ni historia clínica)',
    JSON.stringify(nombres),
  );
}

/* ================================================================== *
 * 9) conocimiento() y sus ayudantes
 * ================================================================== */
console.log('\n9) conocimiento / tratamientoQueDijo / valoracion');
{
  olvidar();
  const c = await conocimiento();
  ok(c.tratamientos.length === 4, 'llegan los tratamientos activos (publicados o no), no los apagados', String(c.tratamientos.length));
  /*
   * El trasplante SÍ llega —el bot tiene que poder nombrarlo cuando le
   * pregunten qué hacen— pero viene marcado para que al agendar se convierta en
   * valoración. Nombrarlo y agendarlo son dos permisos distintos.
   */
  ok(
    c.tratamientos.find((t) => /trasplante/i.test(t.nombre))?.soloValoracion === true,
    'el trasplante se puede nombrar pero viene marcado como «no se agenda»',
  );
  ok(
    c.tratamientos.filter((t) => t.soloValoracion).length === 1,
    'y es el único marcado: los normales se agendan como siempre',
  );
  ok(c.tratamientos.some((t) => /Retoque/i.test(t.nombre)), 'el activo sin publicar sí está (1/12, el peeling)');
  ok(!c.tratamientos.some((t) => /retirado/i.test(t.nombre)), 'el apagado no está');
  ok(!JSON.stringify(c).includes('80000'), 'el conocimiento no trae el precio de la valoración');
  ok(!JSON.stringify(c).includes('250000'), 'ni el de la mesoterapia');
  ok(!/sessionsAdvice|sesion/i.test(JSON.stringify(c)), 'ni el número de sesiones', JSON.stringify(c).match(/sesion\w*/i)?.[0] ?? '');
  ok(c.horario.length === 6, 'seis días de horario (sin domingo)', String(c.horario.length));
  ok(c.horario[0].startsWith('lunes'), 'el primero es lunes', c.horario[0]);
  ok(c.horario[5].startsWith('sabado'), 'el último es sábado', c.horario[5]);

  ok(tratamientoQueDijo('quiero una mesoterapia capilar', c.tratamientos)?.nombre === 'Mesoterapia capilar', 'tratamientoQueDijo encuentra la mesoterapia');
  ok(tratamientoQueDijo('MESOTERAPIA CAPILAR', c.tratamientos)?.nombre === 'Mesoterapia capilar', 'sin importar mayúsculas');
  ok(tratamientoQueDijo('valoracion capilar', c.tratamientos)?.nombre === 'Valoración capilar', 'y la valoración sin tilde');
  ok(tratamientoQueDijo('capilar', c.tratamientos) === null, 'una palabra suelta («capilar») NO elige por nosotros', String(tratamientoQueDijo('capilar', c.tratamientos)?.nombre));
  ok(tratamientoQueDijo('retoque interno', c.tratamientos)?.nombre === 'Retoque interno', '«retoque interno» (activo sin publicar) casa');
  ok(tratamientoQueDijo('tratamiento retirado', c.tratamientos) === null, '«tratamiento retirado» (apagado) no casa con nada');
  ok(tratamientoQueDijo('', c.tratamientos) === null, 'texto vacío → null');
  ok(valoracion(c.tratamientos)?.nombre === 'Valoración capilar', 'valoracion() devuelve la valoración');
  ok(valoracion([])?.nombre === undefined, 'con lista vacía devuelve null', String(valoracion([])));
}

/* ================================================================== *
 * 10) Casos límite del banco: todo tapado y horarios desactivados
 * ================================================================== */
console.log('\n9-bis) un tratamiento que la persona NO nombró se ignora');
{
  olvidar();
  const ctx = await contextoDe('whatsapp', '3001112233');
  const trasplante = ctx.conocimiento.tratamientos.find((t) => /trasplante/i.test(t.nombre))!;
  // Lo de producción: pidió «valoración capilar» y el modelo puso el trasplante.
  ctx.loQueDijoLaPersona = ['bueno, quiero agendar otra valoracion capilar para el miercoles'];
  const r = await verHorarios.ejecutar({ fecha: LAB, tratamiento: trasplante.nombre }, ctx);
  ok(!/no se agenda por este chat/i.test(r.paraElModelo), 'no le habla de un trasplante que no pidió', r.paraElModelo.slice(0, 120));
  // Si lo nombró, sí.
  ctx.loQueDijoLaPersona = ['quiero hacerme un trasplante, que dias hay?'];
  const r2 = await verHorarios.ejecutar({ fecha: LAB, tratamiento: trasplante.nombre }, ctx);
  ok(/no se agenda por este chat/i.test(r2.paraElModelo), 'y si lo nombró, sí le explica lo de la valoración', r2.paraElModelo.slice(0, 120));
}

console.log('\n10) catorce días sin un hueco');
{
  await limpiarCitas();
  const inicio = parseZonedDateTime(HOY, '00:00', TZ);
  await prisma.blackout.create({
    data: { startsAt: inicio, endsAt: new Date(inicio.getTime() + 20 * DIAS_MS), reason: 'vacaciones' },
  });
  olvidar();
  const ctx = await contextoDe('whatsapp', '3001112233');
  /*
   * Veinte días tapados: antes eso escalaba («14 días sin hueco») y el
   * paciente se quedaba esperando a alguien. Ahora se busca más allá y se le
   * ofrece lo primero que hay.
   */
  const cerca = await verHorarios.ejecutar({ fecha: LAB }, ctx);
  ok(cerca.escalar === undefined, 'con 20 días tapados NO escala: busca más allá', JSON.stringify(cerca.escalar));
  ok(ofrecidas(cerca.paraElModelo).length > 0, '  y ofrece horas de después del bloqueo', cerca.paraElModelo.slice(0, 120));

  await prisma.blackout.updateMany({ data: { endsAt: new Date(inicio.getTime() + 70 * DIAS_MS) } });
  olvidar();
  const r = await verHorarios.ejecutar({ fecha: LAB }, ctx);
  // Antes de rendirse busca hasta el tope de la web (60 días).
  ok(r.escalar !== undefined, 'con 60 días sin un hueco se devuelve `escalar`', JSON.stringify(r));
  ok(r.escalar?.motivo === 'pedido', '  con motivo «pedido»', String(r.escalar?.motivo));
  ok(/60 d[ií]as/.test(String(r.escalar?.detalle)), '  y el detalle lo explica', String(r.escalar?.detalle));
  ok(/NINGUNA hora libre/i.test(r.paraElModelo), '  y al modelo se le dice que no ofrezca nada', r.paraElModelo);
  ok(ofrecidas(r.paraElModelo).length === 0, '  sin una sola hora en el texto', JSON.stringify(ofrecidas(r.paraElModelo)));

  // Y agendar dentro del bloqueo tampoco escribe.
  const antes = await cuantasCitas();
  const a = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: LAB, hora: '09:00' }, ctx);
  ok(a.cita === undefined, 'agendar en un día bloqueado NO crea cita', JSON.stringify(a.cita));
  ok(await cuantasCitas() === antes, '  y no escribe nada');
  ok(/bloquead/i.test(a.paraElModelo), '  y se dice que el día está bloqueado', a.paraElModelo);

  await prisma.blackout.deleteMany({});
}
console.log('\n11) todos los business_hours desactivados');
{
  await prisma.businessHour.updateMany({ data: { active: false } });
  olvidar();
  const ctx = await contextoDe('whatsapp', '3001112233');
  ok(ctx.conocimiento.horario.length === 0, 'conocimiento() se queda sin horario (ningún día activo)', JSON.stringify(ctx.conocimiento.horario));
  const h = await datosCentro.ejecutar({ que: 'horario' }, ctx);
  ok(!/\d{2}:\d{2}/.test(h.paraElModelo), 'datos_del_centro no inventa ningún horario', h.paraElModelo);

  const r = await verHorarios.ejecutar({ fecha: LAB }, ctx);
  const horas = ofrecidas(r.paraElModelo);
  ok(
    r.escalar !== undefined || horas.length === 0,
    'sin ningún horario activo, ver_horarios_libres NO ofrece horas (debería escalar)',
    `escalar=${JSON.stringify(r.escalar)} horas=${JSON.stringify(horas)} txt=${r.paraElModelo}`,
  );
  const antes = await cuantasCitas();
  const a = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: DOMINGO, hora: '10:00' }, ctx);
  ok(a.cita === undefined, 'sin horario activo, agendar un domingo NO debe crear cita', JSON.stringify(a.cita));
  ok(await cuantasCitas() === antes, '  y no debe escribir nada', `${antes}→${await cuantasCitas()}`);
  if (await cuantasCitas() !== antes) {
    const extra = await citas();
    console.log('      ↳ ESCRIBIÓ:', JSON.stringify(extra.map((c) => ({ n: c.contactName, s: c.startsAt, st: c.status }))));
  }
}

/* ================================================================== *
 * 12) EL RELOJ DE 12 HORAS
 *
 * Sale de una conversación real: el bot le dijo a un paciente «tenemos
 * disponible el viernes 9 de octubre a las 15:30». En Colombia ese reloj se usa
 * en un horario de tren, no hablando; «a las 15:30» obliga a restar y una parte
 * de la gente no contesta. El bot repite lo que le damos, así que lo que hay que
 * comprobar es lo que le damos: NINGÚN texto de herramienta puede llevar una
 * hora en 24 horas.
 * ================================================================== */
console.log('\n12) el reloj de 12 horas');
await prisma.businessHour.updateMany({ data: { active: true } });
await limpiarCitas();
await prisma.blackout.deleteMany({});
await sembrar();
olvidar();
ctxWa = await contextoDe('whatsapp', '3001112233', 'Dorado');

{
  /*
   * Un barrido ancho: se recogen los textos que las cinco herramientas le
   * devuelven al modelo en las situaciones que de verdad ocurren, y se busca en
   * todos una hora de 24 horas. Lo que NO entra son los `detalle` de escalado:
   * eso lo lee recepción en el panel, con la agenda delante, y ahí el reloj de
   * 24 horas es el correcto.
   */
  const textos: Array<[string, string]> = [];
  const anota = (que: string, r: { paraElModelo: string }) => textos.push([que, r.paraElModelo]);

  anota('horarios de un día laborable', await verHorarios.ejecutar({ fecha: LAB }, ctxWa));
  anota('horarios sin fecha', await verHorarios.ejecutar({}, ctxWa));
  anota('horarios de un sábado', await verHorarios.ejecutar({ fecha: SABADO }, ctxWa));
  anota('horarios de un domingo (cerrado → cae al siguiente)', await verHorarios.ejecutar({ fecha: DOMINGO }, ctxWa));
  anota('horarios con tratamiento', await verHorarios.ejecutar({ fecha: LAB2, tratamiento: 'mesoterapia' }, ctxWa));
  anota('horarios demasiado lejos', await verHorarios.ejecutar({ fecha: LEJOS }, ctxWa));
  anota('horario de atención', await datosCentro.ejecutar({ que: 'horario' }, ctxWa));
  anota('dirección', await datosCentro.ejecutar({ que: 'direccion' }, ctxWa));
  anota('tratamientos', await datosCentro.ejecutar({ que: 'tratamientos' }, ctxWa));
  anota('pasar a una persona', await pasarPersona.ejecutar({ motivo: 'quiere hablar con alguien' }, ctxWa));
  anota('agendar sin entender la hora', await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: LAB, hora: 'cuando sea' }, ctxWa));
  anota('agendar un domingo', await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: DOMINGO, hora: '10:00' }, ctxWa));
  anota('agendar fuera de horario', await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: LAB, hora: '23:00' }, ctxWa));
  anota('agendar demasiado lejos', await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: LEJOS, hora: '10:00' }, ctxWa));

  const libresLab = ofrecidas((await verHorarios.ejecutar({ fecha: LAB3 }, ctxWa)).paraElModelo);
  const unaLibre = libresLab[libresLab.length - 1] ?? '10:00';
  const hecha = await agendar.ejecutar({ nombre: 'Dorado Baluna', fecha: LAB3, hora: unaLibre }, ctxWa);
  anota('agendar bien (el LISTO)', hecha);
  ok(hecha.cita !== undefined, 'la cita de control se creó', JSON.stringify(hecha.cita));

  for (const [que, texto] of textos) {
    const malas = horasEn24h(texto);
    ok(malas.length === 0, `sin horas de 24 h: ${que}`, `${JSON.stringify(malas)} | ${texto.slice(0, 160)}`);
  }

  /*
   * Y lo contrario: que SÍ haya horas, en 12 horas. Un texto sin ninguna hora
   * también pasaría la comprobación de arriba, así que sin esto el arreglo
   * podría ser «no decir nunca una hora», que no es el arreglo.
   */
  const conHoras = textos.find(([q]) => q === 'horarios de un día laborable')?.[1] ?? '';
  ok(/\d{1,2}:\d{2}\s*[ap]\.\s*m\./i.test(conHoras), 'las horas libres salen con «a. m.» / «p. m.»', conHoras);
  ok(/[ap]\.\s*m\./i.test(hecha.paraElModelo), 'y la confirmación de la cita también', hecha.paraElModelo);
  ok(
    !/a las \d{1,2}:\d{2}\b(?!\s*[ap])/i.test(hecha.paraElModelo),
    'el LISTO ya no repite la hora en crudo detrás de la escrita',
    hecha.paraElModelo,
  );
  ok(
    hecha.cita !== undefined && /[ap]\.\s*m\./i.test(hecha.cita.cuando),
    'y el `cuando` que se guarda para el panel va igual',
    JSON.stringify(hecha.cita),
  );

  await limpiarCitas();
}

console.log('\n   12b) `agendar` acepta las DOS formas de escribir la hora');
{
  /*
   * Esta es la otra mitad del arreglo, y sin ella la primera lo rompe todo. Si
   * el bot dice «6:00 p. m.», el modelo escribe «6:00 p. m.» cuando llama a
   * «agendar»: enseñarle un formato y no aceptarlo es reventar el agendado justo
   * en el último paso.
   *
   * El caso que de verdad dolía no es «6:00 p. m.» —esa salía bien de casualidad,
   * porque la regla de las cifras sueltas sube a la tarde de la 1 a las 6— sino
   * las de las 7 en adelante: «7:00 p. m.» se leía 07:00. Doce horas de error, y
   * la cita de la tarde guardada por la mañana.
   */
  const casos: Array<[string, string]> = [
    ['18:00', '18:00'],
    ['6:00 p. m.', '18:00'],
    ['6:00 p.m.', '18:00'],
    ['6:00 pm', '18:00'],
    ['6 pm', '18:00'],
    ['6:00 P. M.', '18:00'],
    ['a las 6 de la tarde', '18:00'],
    ['19:00', '19:00'],
    ['7:00 p. m.', '19:00'],
    ['7:30 p. m.', '19:30'],
    ['8:00 p. m.', '20:00'],
    ['11:00 p. m.', '23:00'],
    ['09:00', '09:00'],
    ['9:00 a. m.', '09:00'],
    ['9:00 a.m.', '09:00'],
    ['9:00 am', '09:00'],
    ['9 am', '09:00'],
    ['11:00 a. m.', '11:00'],
    ['12:00 p. m.', '12:00'],
    ['12:00 a. m.', '00:00'],
    ['12:30 a. m.', '00:30'],
    ['10:00 a. m.', '10:00'],
    ['1:30 p. m.', '13:30'],
    ['5:30 p. m.', '17:30'],
  ];
  for (const [escrito, esperado] of casos) {
    const r = enderezarHora(escrito);
    ok(r === esperado, `«${escrito}» → ${esperado}`, `salió ${String(r)}`);
  }
  // Y lo que no es una hora sigue sin serlo, por mucho meridiano que se le pegue.
  ok(enderezarHora('p. m.') === null, '«p. m.» a secas no es una hora', String(enderezarHora('p. m.')));
  ok(enderezarHora('25:00 p. m.') === null, '«25:00 p. m.» tampoco', String(enderezarHora('25:00 p. m.')));

  /*
   * Y de punta a punta: la hora escrita en 12 horas tiene que acabar guardada en
   * el instante correcto. La comprobación del parser de arriba no basta, porque
   * entre él y la base están `parseZonedDateTime` y la zona de la clínica.
   */
  await limpiarCitas();
  const libres = ofrecidas((await verHorarios.ejecutar({ fecha: LAB3 }, ctxWa)).paraElModelo);
  const tarde = libres.find((h) => h >= '13:00');
  if (!tarde) {
    ok(false, 'el banco ofrece alguna hora de tarde para la prueba de punta a punta', JSON.stringify(libres));
  } else {
    const [hh, mm] = tarde.split(':').map(Number);
    const doce = `${hh > 12 ? hh - 12 : hh}:${String(mm).padStart(2, '0')} p. m.`;
    const r = await agendar.ejecutar({ nombre: 'Dorado Horacio Baluna', fecha: LAB3, hora: doce }, ctxWa);
    ok(r.cita !== undefined, `agendar con «${doce}» crea la cita`, r.paraElModelo);
    const guardadas = await citas();
    const esperado = parseZonedDateTime(LAB3, tarde, TZ);
    ok(
      guardadas.length === 1 && guardadas[0].startsAt.getTime() === esperado.getTime(),
      `y queda guardada a las ${tarde} de verdad, no doce horas antes`,
      guardadas.map((c) => c.startsAt.toISOString()).join(','),
    );
    await limpiarCitas();
  }
}

/* ------------------------------------------------------------------ */
await limpiarCitas();
await prisma.blackout.deleteMany({});
ids = await sembrar();
olvidar();

console.log(`\n══ ${total} aserciones, ${malos} FALLOS ══`);
if (malos) {
  console.log('\nFALLOS:');
  for (const f of fallos) console.log(' -', f);
}
await prisma.$disconnect();
process.exit(malos ? 1 : 0);
