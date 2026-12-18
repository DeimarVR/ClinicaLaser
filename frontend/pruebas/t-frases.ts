import {
  fechaDeLaFrase,
  horaDeLaFrase,
  hoyEnLaClinica,
  normalizar,
} from '../src/server/modules/asistente/lenguaje.ts';
import { interpretar } from '../src/server/modules/asistente/reglas.ts';

/**
 * El intérprete de frases, mirado con mala intención.
 *
 * Todos los fallos que ha dado este módulo son de la misma familia: una
 * expresión regular en español que casa contra un texto que no es el que
 * pensaba quien la escribió. Así que aquí se ataca por ahí: la misma frase
 * dicha de siete maneras, en mayúsculas, sin tildes, con el nombre al final y
 * con días que no existen en el calendario.
 *
 * El criterio para decidir si algo es un fallo:
 *
 *  - devolver null es ACEPTABLE. Significa «esto no lo cubro», y la frase pasa
 *    a la IA, que es quien entiende los matices.
 *  - entender MAL no lo es NUNCA: una fecha u hora equivocada se guarda en la
 *    agenda de un paciente, un nombre con basura dentro no encuentra a nadie, y
 *    una acción que no era hace lo que nadie pidió.
 *
 * Las fechas esperadas se calculan a partir de `hoyEnLaClinica()`, nunca
 * escritas a mano, para que la suite no caduque mañana.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const HOY = hoyEnLaClinica();

/* ------------------------------------------------------------------ *
 * Calendario de referencia, calculado aparte del módulo que se prueba
 * ------------------------------------------------------------------ */

/** Hoy más `n` días, con aritmética de Date para no repetir la del módulo. */
function masDias(n: number): string {
  const [a, m, d] = HOY.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * El próximo día de la semana, hoy incluido. 0 = domingo.
 * Con `deLaOtraSemana` se salta siete días cuando cae hoy, que es lo que
 * significa «el próximo viernes» dicho un viernes.
 */
function proximoDiaSemana(indice: number, deLaOtraSemana = false): string {
  const [a, m, d] = HOY.split('-').map(Number);
  const hoyIndice = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  let faltan = (indice - hoyIndice + 7) % 7;
  if (faltan === 0 && deLaOtraSemana) faltan = 7;
  return masDias(faltan);
}

/**
 * El próximo día `n` del mes, hoy incluido. Se busca saltando días reales, así
 * que nunca devuelve un 31 de noviembre: si el mes de hoy no tiene ese día, cae
 * en el primer mes que sí lo tenga. Es justo lo que se le pide al módulo.
 */
function proximoDiaDelMes(n: number): string {
  const [a, m, d] = HOY.split('-').map(Number);
  for (let salto = 0; salto < 1500; salto += 1) {
    const f = new Date(Date.UTC(a, m - 1, d + salto));
    if (f.getUTCDate() === n) return f.toISOString().slice(0, 10);
  }
  throw new Error(`ningún mes tiene día ${n}`);
}

/** ¿Es una fecha que existe de verdad en el calendario? */
function fechaReal(clave: unknown): boolean {
  if (typeof clave !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(clave)) return false;
  const [a, m, d] = clave.split('-').map(Number);
  const f = new Date(Date.UTC(a, m - 1, d));
  return f.getUTCFullYear() === a && f.getUTCMonth() + 1 === m && f.getUTCDate() === d;
}

const DOMINGO = 0;
const LUNES = 1;
const MARTES = 2;
const MIERCOLES = 3;
const JUEVES = 4;
const VIERNES = 5;
const SABADO = 6;

/* Para las funciones de lenguaje, que aceptan el «ahora» por parámetro, se usan
 * instantes fijos: ahí no hay nada que caduque y se pueden probar meses de 30
 * días y años no bisiestos. Mediodía en Bogotá para que el día sea el mismo en
 * UTC y en la clínica. */
const UN_MIERCOLES = new Date('2026-10-07T17:00:00Z'); // 2026-10-07
const UN_NOVIEMBRE = new Date('2026-11-10T17:00:00Z'); // mes de 30 días
const UN_ENERO = new Date('2027-01-20T17:00:00Z');

console.log(`hoy en la clínica: ${HOY}`);

/* ================================================================== *
 * 1) Agendar, en todas las formas en que se dice en un mostrador
 * ================================================================== */
console.log('\n1) Agendar: las siete maneras de pedir lo mismo');

interface Cita {
  paciente?: string;
  fecha?: string;
  hora?: string;
}

/** Comprueba una frase que SÍ debe abrir la cita, con todo lo que entendió. */
function cita(frase: string, esperado: Cita) {
  const r = interpretar(frase);
  const a = r?.action;
  ok(a?.type === 'nueva_cita', `«${frase}»`, `→ ${a?.type ?? 'null'}`);
  for (const campo of ['paciente', 'fecha', 'hora'] as const) {
    const quiero = esperado[campo];
    if (quiero === undefined) continue;
    ok(a?.[campo] === quiero, `   ${campo} = ${quiero}`, `→ ${String(a?.[campo])}`);
  }
}

/**
 * Para las formas de hablar que el intérprete por reglas NO cubre: puede
 * devolver null —lo recoge la IA— pero si devuelve algo tiene que ser la cita
 * correcta. Lo intolerable es la tercera vía: entender otra cosa.
 */
function niBienNiMal(frase: string, esperado: Cita) {
  const r = interpretar(frase);
  if (r === null) {
    console.log('  OK  ', `«${frase}» no lo cubren las reglas (pasa a la IA)`);
    return;
  }
  const a = r.action;
  let bien = a?.type === 'nueva_cita';
  const fallos: string[] = [];
  if (!bien) fallos.push(`acción ${a?.type}`);
  for (const campo of ['paciente', 'fecha', 'hora'] as const) {
    // Dejar un campo vacío vale; ponerlo mal no.
    if (a?.[campo] !== undefined && a[campo] !== esperado[campo]) {
      bien = false;
      fallos.push(`${campo}=${String(a[campo])} (debía ser ${String(esperado[campo])})`);
    }
  }
  ok(bien, `«${frase}» si entiende algo, lo entiende bien`, fallos.join('; '));
}

cita('agéndame a dorado el 9 a las 6pm', {
  paciente: 'dorado',
  fecha: proximoDiaDelMes(9),
  hora: '18:00',
});
cita('agendale cita a dorado mañana 3pm', {
  paciente: 'dorado',
  fecha: masDias(1),
  hora: '15:00',
});
cita('ponle una cita a dorado el viernes', {
  paciente: 'dorado',
  fecha: proximoDiaSemana(VIERNES),
});
cita('agéndame a dorado hoy a las 8 de la mañana', {
  paciente: 'dorado',
  fecha: HOY,
  hora: '08:00',
});
cita('programale una cita a pilar el 20 a las 5', {
  paciente: 'pilar',
  fecha: proximoDiaDelMes(20),
  hora: '17:00',
});
cita('agendame a dorado el dia 9 a las 6pm', {
  paciente: 'dorado',
  fecha: proximoDiaDelMes(9),
  hora: '18:00',
});
cita('quiero agendar a dorado el 9 a las 6pm', {
  paciente: 'dorado',
  fecha: proximoDiaDelMes(9),
  hora: '18:00',
});
cita('agéndale cita a doña rosa el viernes', {
  paciente: 'doña rosa',
  fecha: proximoDiaSemana(VIERNES),
});

// Estas tres son formas reales de pedirlo que las reglas no reconocen: no hay
// verbo de agendar («quiere cita»), o no hay verbo ninguno («cita para dorado»),
// o se pide «un espacio» en vez de «una cita». Se dejan a propósito para la IA
// —abrir un formulario de más molesta menos que abrirlo con datos inventados—
// pero se vigila que nunca entiendan OTRA cosa.
niBienNiMal('dorado quiere cita el lunes en la mañana', {
  paciente: 'dorado',
  fecha: proximoDiaSemana(LUNES),
});
niBienNiMal('cita para dorado pasado mañana a las 10:30', {
  paciente: 'dorado',
  fecha: masDias(2),
  hora: '10:30',
});
niBienNiMal('sepárale un espacio a dorado el jueves', {
  paciente: 'dorado',
  fecha: proximoDiaSemana(JUEVES),
});
// «¿me agendas…?» tampoco: el verbo en segunda persona no está en la lista.
niBienNiMal('¿me agendas a dorado el 9 a las 6pm?', {
  paciente: 'dorado',
  fecha: proximoDiaDelMes(9),
  hora: '18:00',
});

/* ================================================================== *
 * 2) Horas
 * ================================================================== */
console.log('\n2) Horas: lo que de verdad significa cada forma de decirlas');

for (const [frase, esperado] of [
  ['a las 6pm', '18:00'],
  ['a las 18:00', '18:00'],
  ['a las 6 de la tarde', '18:00'],
  ['a las 6 y media', '18:30'],
  ['a las 6 y cuarto', '18:15'],
  ['a las 8 am', '08:00'],
  ['a las 8 de la mañana', '08:00'],
  ['a las 6 y media de la tarde', '18:30'],
  ['a las 6:30pm', '18:30'],
  ['a las 10:30', '10:30'],
  ['a las 7 de la noche', '19:00'],
  ['a la 1', '13:00'],
  ['a la 1 de la tarde', '13:00'],
  // Sin sufijo, de 1 a 6 es por la tarde: el centro abre de mañana y atiende
  // hasta la tarde, nadie agenda a las 3 de la madrugada.
  ['a las 3', '15:00'],
  ['a las 11', '11:00'],
  // «Mediodía» no lleva número, así que el patrón de cifras no lo veía. Es la
  // hora más dicha del mostrador y no tiene ninguna ambigüedad: son las 12:00.
  ['mediodía', '12:00'],
  ['a mediodía', '12:00'],
  ['medio día', '12:00'],
  ['al mediodia', '12:00'],
  ['a las 12 del día', '12:00'],
  ['a las 12 pm', '12:00'],
  // Las doce de la noche son las cero horas, no las doce del día.
  ['a las 12 de la noche', '00:00'],
  ['a las 12 am', '00:00'],
  // «De la madrugada» es de mañana. Daba las 16:00 para las cuatro de la
  // madrugada: doce horas de error, el mismo fallo que «mañana».
  ['a las 4 de la madrugada', '04:00'],
  ['a las 12 de la madrugada', '00:00'],
] as const) {
  const r = horaDeLaFrase(frase);
  ok(r === esperado, `«${frase}»`, `→ ${r} (esperado ${esperado})`);
}

// Lo que NO debe salir como hora. Aquí null es la respuesta buena: una hora
// inventada se guarda en la agenda, un null lo pregunta la recepcionista.
for (const frase of [
  'entraron 5 kapilsan',
  'a las 25',
  'a las 10:75',
  'el 9 de noviembre',
  'mañana',
  'llevame a caja',
]) {
  const r = horaDeLaFrase(frase);
  ok(r === null, `«${frase}» no lleva hora`, `→ ${r}`);
}

// Formas que no se entienden y se dejan así a propósito: la hora en letra y los
// minutos sin dos puntos. Devolver null las pasa a la IA; lo que no se tolera es
// inventar una hora distinta de la dicha.
for (const [frase, nuncaDistintoDe] of [
  ['a la una', '13:00'],
  ['a las ocho de la mañana', '08:00'],
] as const) {
  const r = horaDeLaFrase(frase);
  ok(r === null || r === nuncaDistintoDe, `«${frase}» o se entiende bien o no se entiende`, `→ ${r}`);
}

/* ================================================================== *
 * 3) Días
 * ================================================================== */
console.log('\n3) Días');

for (const [frase, esperado] of [
  ['el 9', proximoDiaDelMes(9)],
  ['el día 9', proximoDiaDelMes(9)],
  ['el 9 a las 6pm', proximoDiaDelMes(9)],
  ['mañana', masDias(1)],
  ['pasado mañana', masDias(2)],
  ['hoy', HOY],
  ['el viernes', proximoDiaSemana(VIERNES)],
  ['el lunes en la mañana', proximoDiaSemana(LUNES)],
  ['el próximo viernes', proximoDiaSemana(VIERNES, true)],
  // «Mañana en la mañana» lleva las dos palabras: la franja no debe comerse al
  // adverbio ni al contrario.
  ['mañana en la mañana', masDias(1)],
  ['hoy a las 9 de la mañana', HOY],
  // Un día del mes que todavía no ha pasado, y uno que sí: el segundo es del
  // mes que viene, que es lo que quiere decir quien agenda.
  ['el 31', proximoDiaDelMes(31)],
  ['el 1', proximoDiaDelMes(1)],
  ['el 28', proximoDiaDelMes(28)],
] as const) {
  const r = fechaDeLaFrase(frase);
  ok(r === esperado, `«${frase}»`, `→ ${r} (esperado ${esperado})`);
}

// Con un «ahora» fijo: así se prueban meses de 30 días y febreros no bisiestos
// sin esperar a que llegue noviembre.
for (const [frase, ahora, esperado] of [
  ['9 de noviembre', UN_MIERCOLES, '2026-11-09'],
  ['9/11', UN_MIERCOLES, '2026-11-09'],
  ['9 de nov', UN_MIERCOLES, '2026-11-09'],
  ['el 15 de noviembre', UN_MIERCOLES, '2026-11-15'],
  // Noviembre tiene 30 días: «el 31» dicho en noviembre daba 2026-11-31, una
  // fecha que no existe y que viajaba al formulario de la cita.
  ['el 31', UN_NOVIEMBRE, '2026-12-31'],
  ['el dia 31', UN_NOVIEMBRE, '2026-12-31'],
  ['el 30', UN_NOVIEMBRE, '2026-11-30'],
  ['el 31', UN_ENERO, '2027-01-31'],
  // 2027 no es bisiesto, así que el 29 de febrero cae en marzo.
  ['el 29', new Date('2027-02-27T17:00:00Z'), '2027-03-29'],
] as const) {
  const r = fechaDeLaFrase(frase, ahora);
  ok(r === esperado, `«${frase}» dicho el ${hoyEnLaClinica(ahora)}`, `→ ${r} (esperado ${esperado})`);
}

// Días que no existen. Aquí null es lo correcto: nadie quiere decir nada con
// «el 30 de febrero», y una fecha imposible en el formulario es peor que un
// formulario sin fecha.
for (const frase of ['el 30 de febrero', 'el 31 de noviembre', '31/02', '30/02/2027', 'el 32', 'el 0']) {
  const r = fechaDeLaFrase(frase, UN_MIERCOLES);
  ok(r === null, `«${frase}» no es una fecha`, `→ ${r}`);
}

// Y la red de seguridad: NINGUNA frase puede devolver una fecha que no exista.
console.log('\n3 bis) Ninguna frase produce una fecha imposible');
for (const frase of [
  'agéndame a dorado el 31',
  'agéndame a dorado el 30 de febrero',
  'agéndame a dorado el 31 de noviembre',
  'agéndame a dorado el 29 de febrero',
  'agéndame a dorado el 31/02',
  'agéndame a dorado el 31 de abril a las 3',
  'agéndame a dorado el día 31',
]) {
  const r = interpretar(frase);
  const f = r?.action?.fecha;
  ok(
    f === undefined || fechaReal(f),
    `«${frase}» → fecha existente o ninguna`,
    `→ ${String(f)}`,
  );
}

/* ================================================================== *
 * 4) Lo que NO es una cita nueva
 * ================================================================== */
console.log('\n4) Lo que NO debe entenderse como agendar');

for (const frase of [
  'muéstrame la agenda',
  'quién viene mañana',
  'cuántas citas hay',
  'cancela la cita de dorado',
  'cancélame la cita de dorado el viernes',
  'elimina la cita de las 3',
  'mueve la cita de dorado al viernes',
  'cambia la cita de dorado para el lunes',
  'confirma la cita de las 3',
  '¿a qué hora es la cita de dorado?',
]) {
  const r = interpretar(frase);
  ok(r?.action?.type !== 'nueva_cita', `«${frase}» no abre una cita nueva`, `→ ${r?.action?.type ?? 'null'}`);
}

// Cancelar, mover y confirmar NO existen como herramienta. Lo correcto es no
// contestar nada: si las reglas devolvieran cualquier acción, estarían
// inventándose una capacidad que el panel no tiene.
for (const frase of [
  'cancela la cita de dorado',
  'cancélame la cita de dorado el viernes',
  'elimina la cita de las 3',
  'mueve la cita de dorado al viernes',
  'borra la cita de zenón',
]) {
  const r = interpretar(frase);
  ok(r === null, `«${frase}» no inventa ninguna acción`, `→ ${JSON.stringify(r?.action ?? null)}`);
}

{
  // Mirar la agenda es ir a una pantalla o consultarla, nunca crear.
  const r = interpretar('muéstrame la agenda');
  ok(r?.action?.type === 'navegar', '«muéstrame la agenda» lleva a la pantalla', String(r?.action?.type));
  const r2 = interpretar('quién viene mañana');
  ok(r2?.action?.type === 'consultar_agenda', '«quién viene mañana» consulta', String(r2?.action?.type));
  ok(r2?.action?.fecha === masDias(1), '   y consulta el día de MAÑANA', String(r2?.action?.fecha));
}

/* ================================================================== *
 * 5) Frases sucias: la misma orden escrita como se escribe de verdad
 * ================================================================== */
console.log('\n5) Frases sucias: tildes, mayúsculas, espacios, signos y emojis');

{
  const esperado = {
    paciente: (p: unknown) => normalizar(String(p)) === 'dorado',
    fecha: proximoDiaDelMes(9),
    hora: '18:00',
  };
  for (const frase of [
    'agéndame a dorado el 9 a las 6pm',
    'agendame a dorado el 9 a las 6pm', // sin tildes
    'AGÉNDAME A DORADO EL 9 A LAS 6PM', // a gritos
    'AGENDAME A DORADO EL 9 A LAS 6PM',
    'agendame  a  dorado   el  9  a  las  6pm', // dobles espacios
    'agéndame a dorado el 9 a las 6pm 😊', // con emoji
    'agéndame a dorado el 9 a las 6pm.', // con punto final
  ]) {
    const a = interpretar(frase)?.action;
    ok(a?.type === 'nueva_cita', `«${frase}»`, `→ ${a?.type ?? 'null'}`);
    ok(esperado.paciente(a?.paciente), '   el paciente es dorado', String(a?.paciente));
    ok(a?.fecha === esperado.fecha, `   la fecha es ${esperado.fecha}`, String(a?.fecha));
    ok(a?.hora === esperado.hora, '   la hora es 18:00', String(a?.hora));
  }
}

{
  // Con el nombre al final no hay «a» delante del nombre que lo marque, así que
  // el paciente se queda vacío. Eso es aceptable; lo que no es aceptable es que
  // la fecha o la hora se muevan, ni que el paciente salga siendo «las».
  const a = interpretar('el 9 a las 6pm agéndame a dorado')?.action;
  ok(a?.type === 'nueva_cita', '«el 9 a las 6pm agéndame a dorado» abre la cita', String(a?.type));
  ok(a?.fecha === proximoDiaDelMes(9), '   con la fecha bien', String(a?.fecha));
  ok(a?.hora === '18:00', '   y la hora bien', String(a?.hora));
  ok(
    a?.paciente === undefined || normalizar(String(a?.paciente)) === 'dorado',
    '   y el paciente vacío o el bueno, nunca basura',
    String(a?.paciente),
  );
}

{
  // Una frase a gritos sin nombre de paciente: el filtro de palabras que no son
  // nombres se aplicaba sobre el texto ORIGINAL y con la expresión en
  // minúsculas, así que «A LAS 3» dejaba una cita para un paciente «LAS».
  for (const frase of [
    'AGENDAME UNA CITA A LAS 3 EL VIERNES',
    'PONLE UNA CITA A LAS 5 MAÑANA',
    'AGENDAME A LAS 3 EL VIERNES',
  ]) {
    const a = interpretar(frase)?.action;
    ok(a?.paciente === undefined, `«${frase}» no inventa un paciente`, String(a?.paciente));
  }
  const a = interpretar('HAZLE UNA FACTURA A LAS 3 POR 50 MIL')?.action;
  ok(a?.cliente === undefined, 'ni un cliente llamado «LAS» en la factura', String(a?.cliente));
  ok(a?.valor === 50_000, '   y el valor sí se entiende', String(a?.valor));
}

/* ================================================================== *
 * 6) El nombre del paciente, limpio
 * ================================================================== */
console.log('\n6) El nombre del paciente sale limpio o no sale');

const BASURA_EN_EL_NOMBRE =
  /(^|\s)(a|al|el|la|los|las|de|del|para|por|con|en|que|como|sin|hoy|manana|pasado|tarde|noche|cita|paciente|lunes|martes|miercoles|jueves|viernes|sabado|domingo)(\s|$)/;

/** Un nombre de paciente no lleva preposiciones, días de la semana ni cifras. */
function nombreLimpio(valor: unknown): boolean {
  if (valor === undefined) return true; // vacío es limpio
  const n = normalizar(String(valor));
  return !BASURA_EN_EL_NOMBRE.test(n) && !/\d/.test(n);
}

for (const frase of [
  'agéndame a dorado el 9 a las 6pm',
  'agéndame a dorado en la tarde',
  'agéndame a dorado en la mañana',
  'agéndame a dorado a la 1',
  'agéndame a dorado como a las 3',
  'agéndame a dorado sin falta el viernes',
  'agendame a celecia viernes a las 3',
  'agendame a celecia para el lunes a las 3',
  'agendame a dorado manana en la manana',
  'agendame a dorado el jueves en la tarde',
  'agéndame a dorado pérez para control el viernes',
  'agéndame a Zenón Cándida Núñez el viernes a las 4',
  'agéndame a Dorado Fanny Peña el viernes a las 4',
  'agendame a pilar zenon el 9 a las 10 am',
  'agéndale cita a doña rosa el viernes',
  'agendame cita a dorado el 9',
  'agéndame una cita a dorado el 9 a las 6pm',
  'ponle cita a dorado el jueves a las 11',
  'agendame a dorado hoy',
  'agendame a dorado pasado manana a las 10:30',
]) {
  const a = interpretar(frase)?.action;
  ok(nombreLimpio(a?.paciente), `«${frase}» → nombre sin basura`, `→ ${String(a?.paciente)}`);
}

{
  // Nombres compuestos y con tilde o eñe: tienen que llegar enteros y con sus
  // tildes, que el buscador de la base distingue «Núñez» de «Nunez».
  const a = interpretar('agéndame a Zenón Cándida Núñez el viernes a las 4')?.action;
  ok(a?.paciente === 'Zenón Cándida Núñez', 'el nombre compuesto llega entero y con tildes', String(a?.paciente));
  const b = interpretar('agéndame a Dorado Fanny Peña el viernes')?.action;
  ok(b?.paciente === 'Dorado Fanny Peña', 'y el apellido con eñe también', String(b?.paciente));
  const c = interpretar('AGENDAME A ZENON CANDIDA NUÑEZ EL VIERNES A LAS 4')?.action;
  ok(
    normalizar(String(c?.paciente)) === 'zenon candida nunez',
    'a gritos sigue siendo la misma persona',
    String(c?.paciente),
  );
}

{
  /*
   * Nombres que EMPIEZAN por una palabra de función. La lista de corte se
   * aplicaba sin frontera de palabra, así que «Baltasar» casaba con «en»,
   * «Silvia» y «Ramiro» con «al» y «Noguera» con «la»: el nombre se cortaba
   * por la mitad y la cita se abría para «Dorado» a secas. Perder medio nombre es
   * tan malo como pegarle basura.
   */
  for (const [frase, esperado] of [
    ['agéndame a Dorado Baltasar el viernes a las 3', 'Dorado Baltasar'],
    ['agéndame a Acosta Silvia el viernes a las 3', 'Acosta Silvia'],
    ['agéndame a Zenón Ramiro el viernes a las 3', 'Zenón Ramiro'],
    ['agéndame a Pilar Noguera el viernes a las 3', 'Pilar Noguera'],
    ['agéndame a Dorado Iris el viernes a las 3', 'Dorado Iris'],
    ['agéndame a Pilar Faluna el viernes a las 3', 'Pilar Faluna'],
    ['agéndame a Celecia Norma el viernes a las 3', 'Celecia Norma'],
    ['agéndame a Falenio Dorina el viernes a las 3', 'Falenio Dorina'],
    ['agéndame a Telma Dorando el viernes a las 3', 'Telma Dorando'],
    ['agéndame a Cabezas Jurado el viernes a las 3', 'Cabezas Jurado'],
  ] as const) {
    const a = interpretar(frase)?.action;
    ok(a?.paciente === esperado, `«${frase}» → ${esperado}`, `→ ${String(a?.paciente)}`);
    ok(a?.hora === '15:00', `   y la hora sigue saliendo`, String(a?.hora));
  }
}

{
  // Dos pacientes en una cita no se puede: la conjunción se deja tal cual para
  // que la persona lo vea en el formulario, en vez de quedarse callado con uno
  // de los dos. Lo que se vigila es que no salga ni fecha ni hora movida.
  const a = interpretar('agéndame a dorado y zenón el viernes')?.action;
  ok(a?.fecha === proximoDiaSemana(VIERNES), '«dorado y zenón» mantiene el viernes', String(a?.fecha));
}

/* ================================================================== *
 * 7) Que una regla no le robe la frase a otra
 * ================================================================== */
console.log('\n7) Fronteras entre reglas');

for (const [frase, tipo] of [
  ['llevame a citas', 'navegar'],
  ['abre la agenda', 'navegar'],
  ['que hay en la agenda el viernes', 'consultar_agenda'],
  ['quien tengo hoy', 'consultar_agenda'],
  ['cuanto entro hoy', 'consultar_caja'],
  ['busca a dorado baluna', 'buscar_paciente'],
  ['entraron 5 kapilsan', 'movimiento_inventario'],
  ['hazle una factura a zenon por 64 mil', 'nueva_factura'],
  ['agendame a zenon el viernes', 'nueva_cita'],
] as const) {
  const r = interpretar(frase);
  ok(r?.action?.type === tipo, `«${frase}» → ${tipo}`, `→ ${r?.action?.type ?? 'null'}`);
}

{
  // La agenda consultada por un día concreto: la fecha es la del día pedido, no
  // la de hoy.
  const r = interpretar('que hay en la agenda el viernes');
  ok(r?.action?.fecha === proximoDiaSemana(VIERNES), '   y con la fecha del viernes', String(r?.action?.fecha));
}
{
  // Ninguna de estas dos abre una cita, aunque lleven «agenda» y un día.
  const r = interpretar('llevame a agenda el viernes');
  ok(r?.action?.type === 'navegar', '«llevame a agenda el viernes» sigue siendo navegar', String(r?.action?.type));
}
{
  // Y un movimiento de inventario con una cifra no se convierte en hora ni en
  // fecha de nada.
  const r = interpretar('entraron 5 kapilsan');
  ok(r?.necesitaConfirmar === true, 'el movimiento de inventario pide confirmación');
  ok(r?.action?.cantidad === 5, '   y la cantidad es 5', String(r?.action?.cantidad));
}

/* ================================================================== *
 * 8) Los días de la semana, uno por uno
 * ================================================================== */
console.log('\n8) Los siete días');

for (const [nombre, indice] of [
  ['domingo', DOMINGO],
  ['lunes', LUNES],
  ['martes', MARTES],
  ['miércoles', MIERCOLES],
  ['jueves', JUEVES],
  ['viernes', VIERNES],
  ['sábado', SABADO],
] as const) {
  const r = fechaDeLaFrase(`el ${nombre}`);
  ok(r === proximoDiaSemana(indice), `«el ${nombre}»`, `→ ${r} (esperado ${proximoDiaSemana(indice)})`);
  const a = interpretar(`agéndame a dorado el ${nombre} a las 3`)?.action;
  ok(a?.fecha === proximoDiaSemana(indice), `   y agendando el ${nombre}`, String(a?.fecha));
  ok(a?.paciente === 'dorado', `   con el paciente limpio`, String(a?.paciente));
}

/* ================================================================== *
 * 9) Cifras que no son fechas ni horas
 * ================================================================== */
console.log('\n9) Una cifra suelta no es una fecha ni una hora');

for (const frase of [
  'entraron 5 kapilsan',
  'saque 2 minoxidil para un paciente',
  'hazle una factura a zenon por 64 mil',
  'busca la factura 120',
  'llevame a caja',
  'cuantos kapilsan quedan',
]) {
  ok(fechaDeLaFrase(frase) === null, `«${frase}» no lleva fecha`, `→ ${fechaDeLaFrase(frase)}`);
}
{
  // La factura entiende la plata, no una hora escondida en el valor.
  const a = interpretar('hazle una factura a zenon por 64 mil')?.action;
  ok(a?.valor === 64_000, 'la factura cobra 64 mil', String(a?.valor));
  ok(a?.hora === undefined && a?.fecha === undefined, '   y no se inventa día ni hora');
}
{
  // El movimiento de inventario tampoco: «5» es cantidad, no las 5 de la tarde.
  const a = interpretar('entraron 5 kapilsan')?.action;
  ok(a?.hora === undefined && a?.fecha === undefined, 'el movimiento no lleva día ni hora');
}

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
