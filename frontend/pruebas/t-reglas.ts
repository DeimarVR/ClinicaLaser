import { hoyEnLaClinica } from '../src/server/modules/asistente/lenguaje.ts';
import { interpretar } from '../src/server/modules/asistente/reglas.ts';
import {
  fechaDeLaFrase,
  horaDeLaFrase,
  plataDeLaFrase,
} from '../src/server/modules/asistente/lenguaje.ts';

/**
 * El intérprete por reglas, que es lo que contesta cuando no hay IA.
 *
 * Importa que acierte en lo que se dice todos los días en un mostrador, y que
 * NO invente una acción cuando no entendió: devolver null es la respuesta
 * correcta ahí, porque es lo que deja pasar la frase al modelo.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

// Un martes, para que los días de la semana den resultados estables.
const MARTES = new Date('2026-10-06T15:00:00Z');

console.log('1) Fechas escritas como las dice la gente');
for (const [frase, esperado] of [
  ['mañana a las 3', '2026-10-07'],
  ['pasado mañana', '2026-10-08'],
  ['hoy', '2026-10-06'],
  ['ayer', '2026-10-05'],
  ['el viernes', '2026-10-09'],
  ['el proximo martes', '2026-10-13'],
  ['el 15 de noviembre', '2026-11-15'],
  ['15/11', '2026-11-15'],
  ['2026-12-24', '2026-12-24'],
] as const) {
  const r = fechaDeLaFrase(frase, MARTES);
  ok(r === esperado, `«${frase}»`, `→ ${r} (esperado ${esperado})`);
}
ok(fechaDeLaFrase('llevame a caja', MARTES) === null, 'una frase sin fecha no inventa una');

console.log('\n2) Horas');
for (const [frase, esperado] of [
  ['a las 3', '15:00'],
  ['a las 3pm', '15:00'],
  ['a las 9 am', '09:00'],
  ['a las 15:30', '15:30'],
  ['a las 10 y media', '10:30'],
  ['a las 8 de la manana', '08:00'],
] as const) {
  const r = horaDeLaFrase(frase);
  ok(r === esperado, `«${frase}»`, `→ ${r} (esperado ${esperado})`);
}
ok(horaDeLaFrase('entraron 5 kapilsan') === null, 'un «5» suelto no es una hora');

console.log('\n3) Plata');
for (const [frase, esperado] of [
  ['50 mil', 50_000],
  ['$50.000', 50_000],
  ['50000', 50_000],
  ['1 millon', 1_000_000],
  ['4 millones', 4_000_000],
  ['64 mil', 64_000],
] as const) {
  const r = plataDeLaFrase(frase);
  ok(r === esperado, `«${frase}»`, `→ ${r} (esperado ${esperado})`);
}

console.log('\n4) Navegar');
for (const [frase, pantalla] of [
  ['llevame a caja', 'caja'],
  ['abreme el inventario', 'inventario'],
  ['quiero ver las citas', 'citas'],
  ['ve a facturacion', 'facturacion'],
] as const) {
  const r = interpretar(frase);
  ok(
    r?.action?.type === 'navegar' && r.action.pantalla === pantalla,
    `«${frase}»`,
    `→ ${r?.action?.type}/${r?.action?.pantalla}`,
  );
}

console.log('\n5) Buscar');
{
  const r = interpretar('busca el paciente dorado baluna');
  ok(r?.action?.type === 'buscar_paciente', 'busca un paciente', String(r?.action?.type));
  ok(r?.action?.q === 'dorado baluna', 'y se queda solo con el nombre', String(r?.action?.q));
}
{
  const r = interpretar('abreme la factura de paredes gamez');
  ok(r?.action?.type === 'buscar_factura', 'busca una factura', String(r?.action?.type));
  ok(String(r?.action?.q).includes('paredes'), 'con el nombre del cliente', String(r?.action?.q));
}

console.log('\n6) Consultas');
{
  const r = interpretar('cuanto entro hoy');
  ok(r?.action?.type === 'consultar_caja', 'caja del día', String(r?.action?.type));
  ok(r?.action?.periodo === 'dia', 'con el periodo correcto', String(r?.action?.periodo));
}
{
  const r = interpretar('como vamos este mes');
  ok(r?.action?.periodo === 'mes', 'caja del mes', String(r?.action?.periodo));
}
{
  const r = interpretar('quien me debe');
  ok(r?.action?.type === 'consultar_por_cobrar', 'por cobrar', String(r?.action?.type));
}
{
  // Gana la consulta, no el simple «llévame»: las dos terminan en la misma
  // pantalla, pero la consulta es lo que de verdad pidieron.
  const r = interpretar('muestrame lo que falta por cobrar');
  ok(r?.action?.type === 'consultar_por_cobrar', 'y también con «muéstrame»', String(r?.action?.type));
}
{
  const r = interpretar('que hay que comprar');
  ok(
    r?.action?.type === 'consultar_inventario' && r.action.soloBajos === true,
    'inventario, solo lo bajo',
    String(r?.action?.type),
  );
}

console.log('\n7) Formularios prellenados');
{
  const r = interpretar('hazle una factura a zenon por 64 mil');
  ok(r?.action?.type === 'nueva_factura', 'abre la factura', String(r?.action?.type));
  ok(r?.action?.valor === 64_000, 'con el valor', String(r?.action?.valor));
  ok(String(r?.action?.cliente).includes('zenon'), 'y el cliente', String(r?.action?.cliente));
  ok(!r?.necesitaConfirmar, 'NO pide confirmación: solo abre un formulario');
}
{
  const r = interpretar('agendame a celecia el viernes a las 3');
  ok(r?.action?.type === 'nueva_cita', 'abre la cita', String(r?.action?.type));
  ok(r?.action?.hora === '15:00', 'con la hora', String(r?.action?.hora));
  ok(typeof r?.action?.fecha === 'string', 'y la fecha', String(r?.action?.fecha));
}

console.log('\n8) Lo que SÍ pide confirmación');
{
  const r = interpretar('entraron 5 kapilsan');
  ok(r?.action?.type === 'movimiento_inventario', 'registra el movimiento', String(r?.action?.type));
  ok(r?.necesitaConfirmar === true, 'y PIDE confirmación antes de escribir');
  ok(r?.action?.tipo === 'ENTRADA', 'es una entrada', String(r?.action?.tipo));
  ok(r?.action?.cantidad === 5, 'de 5', String(r?.action?.cantidad));
  ok(String(r?.action?.producto).includes('kapilsan'), 'del producto', String(r?.action?.producto));
}
{
  const r = interpretar('saque 2 minoxidil para un paciente');
  ok(r?.action?.tipo === 'SALIDA', 'una salida se reconoce como salida', String(r?.action?.tipo));
  ok(r?.necesitaConfirmar === true, 'y también pide confirmación');
}

console.log('\n9) Lo que NO entiende, lo dice');
for (const frase of [
  'resumeme la historia clinica de dorado',
  'cual es el pronostico de este paciente',
  'asdfgh',
  'mandale un whatsapp a todos los pacientes',
]) {
  ok(interpretar(frase) === null, `«${frase}» pasa de largo, no inventa acción`);
}


console.log('\n10) La agenda: ir, mirar y crear son tres cosas distintas');
{
  // Antes, CUALQUIER frase con la palabra «agenda» abría una cita nueva en
  // blanco — y «llevame a agenda» la abria con un paciente llamado «agenda».
  for (const frase of ['llevame a agenda', 'abre la agenda', 'muestrame la agenda', 'quiero ver la agenda', 'agenda']) {
    const r = interpretar(frase);
    ok(r?.action?.type === 'navegar', `«${frase}» lleva a la pantalla`, String(r?.action?.type));
    ok(r?.action?.pantalla === 'citas', '  y es la de citas', String(r?.action?.pantalla));
  }
}
{
  // Esta se la comia la regla de existencias por culpa del «hay» suelto.
  const r = interpretar('que hay en la agenda hoy');
  ok(r?.action?.type === 'consultar_agenda', '«que hay en la agenda hoy» consulta la agenda', String(r?.action?.type));
}
{
  // La regla exigia la palabra «agenda» o «cita», asi que esta forma de
  // preguntar —la normal— no la entendia nadie.
  const r = interpretar('quien viene manana');
  ok(r?.action?.type === 'consultar_agenda', '«quien viene manana» tambien', String(r?.action?.type));
  const r2 = interpretar('quien tengo hoy');
  ok(r2?.action?.type === 'consultar_agenda', 'y «quien tengo hoy»', String(r2?.action?.type));
}
{
  const r = interpretar('agendame a celecia manana a las 3');
  ok(r?.action?.type === 'nueva_cita', 'agendar SI abre la cita', String(r?.action?.type));
  ok(r?.action?.paciente === 'celecia', 'y el paciente se corta antes de «manana»', String(r?.action?.paciente));
  ok(r?.action?.hora === '15:00', 'con la hora', String(r?.action?.hora));
}
{
  const r = interpretar('hazle una cita a zenon el viernes');
  ok(r?.action?.type === 'nueva_cita', '«hazle una cita a zenon» tambien', String(r?.action?.type));
  ok(r?.action?.paciente === 'zenon', 'con el nombre limpio', String(r?.action?.paciente));
}

console.log('\n11) Buscar a una persona por su nombre');
{
  // Es el ejemplo que el propio asistente pone cuando le preguntan que sabe
  // hacer, y las reglas no lo entendian: exigian la palabra «paciente».
  const r = interpretar('busca a dorado baluna');
  ok(r?.action?.type === 'buscar_paciente', '«busca a dorado baluna» busca al paciente', String(r?.action?.type));
  ok(String(r?.action?.q).includes('dorado'), 'con el nombre', String(r?.action?.q));
}
{
  const r = interpretar('busca la factura 120');
  ok(r?.action?.type === 'buscar_factura', 'y «busca la factura 120» sigue siendo una factura', String(r?.action?.type));
}


console.log('\n12) «Manana» es dos palabras distintas en espanol');
{
  // La franja del dia NO es el dia que viene. Esto desplazaba media agenda.
  const r = interpretar('agendame a celecia hoy a las 9 de la manana');
  ok(r?.action?.fecha === hoyEnLaClinica(), '«hoy a las 9 de la manana» es HOY', String(r?.action?.fecha));
  ok(r?.action?.hora === '09:00', '  y son las nueve', String(r?.action?.hora));
}
{
  const r = interpretar('quien viene manana');
  ok(r?.action?.fecha !== hoyEnLaClinica(), '«manana» a secas sigue siendo el dia que viene', String(r?.action?.fecha));
}
{
  const r = interpretar('agendame a zenon el lunes a las 10 de la manana');
  ok(r?.action?.hora === '10:00', '«el lunes a las 10 de la manana» son las diez', String(r?.action?.hora));
}

console.log('\n13) Fechas y horas que se leian al reves');
{
  // «a las» capturaba «abril» por la «a», y la hora salia del primer numero.
  const r = interpretar('agendame a celecia el 20 a las 5 de la tarde');
  ok(String(r?.action?.fecha).endsWith('-20'), 'el dia 20 es el dia 20', String(r?.action?.fecha));
  ok(!String(r?.action?.fecha).includes('-04-'), '  y NO es abril', String(r?.action?.fecha));
  ok(r?.action?.hora === '17:00', '  y las 5 de la tarde son las 17:00', String(r?.action?.hora));
}
{
  const r = interpretar('agendame a pilar el 5 de enero a las 10 de la manana');
  ok(r?.action?.hora === '10:00', 'la hora sale del «a las», no del dia del mes', String(r?.action?.hora));
}

console.log('\n14) Palabras que se perdian enteras');
{
  const r = interpretar('busca al paciente zenon de-la-cruz');
  ok(String(r?.action?.q).includes('de-la-cruz'), 'un apellido con guion no se parte', String(r?.action?.q));
}
{
  const r = interpretar('cuantos minoxidil-de-5 quedan');
  ok(String(r?.action?.q) === 'minoxidil-de-5', 'ni una referencia de producto con guion', String(r?.action?.q));
}
{
  const r = interpretar('quien me debe plata?');
  ok(String(r?.action?.q) === 'plata', 'el signo de interrogacion no viaja a la consulta', String(r?.action?.q));
}
{
  const r = interpretar('agendame a celecia viernes a las 3');
  ok(r?.action?.paciente === 'celecia', 'el dia de la semana no se pega al nombre', String(r?.action?.paciente));
}
{
  const r = interpretar('agendame a celecia para el lunes a las 3');
  ok(r?.action?.paciente === 'celecia', 'ni el «para»', String(r?.action?.paciente));
}

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
