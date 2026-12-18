import {
  aplanar,
  parecido,
  ordenarPorParecido,
} from '../src/lib/parecido.ts';

/**
 * Buscar a una persona por el nombre mal escrito.
 *
 * Lo que de verdad se prueba aquí es el daño: `Asistente.tsx` enlaza la cita
 * SIN preguntar cuando sobrevive un solo candidato, y pregunta cuando
 * sobreviven dos o más. Entonces:
 *  - un falso positivo que queda SOLO agenda la cita en la ficha equivocada, y
 *    eso no se descubre hasta que uno llega y el otro no;
 *  - un falso negativo deja el nombre escrito a mano, que es lo que pasaba
 *    antes de todo esto;
 *  - una ambigüedad de verdad (dos Muñoz) es la respuesta CORRECTA: que
 *    sobrevivan los dos para que el chat pregunte.
 * Por eso casi todas las comprobaciones de abajo se hacen sobre la LISTA que
 * sobrevive al umbral, no sobre la nota suelta.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

// Las fichas de verdad de la clínica, con sus tildes y sus eñes.
const FICHAS = [
  { fullName: 'Juan David Moncayo Muñoz' },
  { fullName: 'María José Rosero' },
  { fullName: 'Ana Lucía Benavides' },
  { fullName: 'Luis Fernando Ortíz' },
  { fullName: 'Nelly Muñoz' },
  { fullName: 'Ana Muñoz' },
];

const JUAN = 'Juan David Moncayo Muñoz';
const MARIA = 'María José Rosero';
const ANAL = 'Ana Lucía Benavides';
const LUIS = 'Luis Fernando Ortíz';
const NELLY = 'Nelly Muñoz';
const ANAM = 'Ana Muñoz';

/** Los que sobreviven al umbral, en orden, por nombre. */
function sobreviven(escrito: string, minimo?: number): string[] {
  const lista =
    minimo === undefined
      ? ordenarPorParecido(escrito, FICHAS)
      : ordenarPorParecido(escrito, FICHAS, minimo);
  return lista.map((ficha) => ficha.fullName);
}

/** Sobrevive uno y es el que tenía que ser: el chat enlaza sin preguntar. */
function soloUno(escrito: string, esperado: string, porque = '') {
  const lista = sobreviven(escrito);
  ok(
    lista.length === 1 && lista[0] === esperado,
    `«${escrito}» → ${esperado}${porque ? ` (${porque})` : ''}`,
    `obtenido [${lista.join(' | ')}]`,
  );
}

/** No sobrevive nadie: el chat se queda con el nombre escrito a mano. */
function nadie(escrito: string, porque = '') {
  const lista = sobreviven(escrito);
  ok(
    lista.length === 0,
    `«${escrito}» → nadie${porque ? ` (${porque})` : ''}`,
    `obtenido [${lista.join(' | ')}]`,
  );
}

/** Sobreviven varios y el chat tiene que preguntar cuál. */
function pregunta(escrito: string, esperados: string[], porque = '') {
  const lista = sobreviven(escrito);
  const igual =
    lista.length === esperados.length && esperados.every((n) => lista.includes(n));
  ok(
    igual,
    `«${escrito}» → pregunta entre ${esperados.length}${porque ? ` (${porque})` : ''}`,
    `obtenido [${lista.join(' | ')}]`,
  );
}

/** Nunca puede aparecer esta ficha, ni sola ni acompañada. */
function jamas(escrito: string, prohibido: string, porque = '') {
  const lista = sobreviven(escrito);
  ok(
    !lista.includes(prohibido),
    `«${escrito}» NO devuelve a ${prohibido}${porque ? ` (${porque})` : ''}`,
    `obtenido [${lista.join(' | ')}]`,
  );
}

function nota(escrito: string, real: string): number {
  return Math.round(parecido(escrito, real) * 1000) / 1000;
}

console.log('1) aplanar: tildes, eñes, signos y espacios');
for (const [entrada, esperado] of [
  ['Juan David Moncayo Muñoz', 'juan david moncayo munoz'],
  ['MARÍA JOSÉ ROSERO', 'maria jose rosero'],
  ['Ana Lucía Benavides', 'ana lucia benavides'],
  ['Luis Fernando Ortíz', 'luis fernando ortiz'],
  ['  Nelly   Muñoz  ', 'nelly munoz'],
  ['Ñoño Peña', 'nono pena'],
  ['de-la-cruz', 'de la cruz'],
  ['¿Juan?', 'juan'],
  ['José\tMaría\nRosero', 'jose maria rosero'],
  ['Ana 123', 'ana 123'],
  ['', ''],
  ['     ', ''],
  ['...', ''],
  ['ÜÏ', 'ui'],
  ['Ana Muñoz'.normalize('NFD'), 'ana munoz'],
] as const) {
  const r = aplanar(entrada);
  ok(
    r === esperado,
    `aplanar(«${entrada.replace(/\n|\t/g, ' ')}»)`,
    `→ «${r}» (esperado «${esperado}»)`,
  );
}
for (const ficha of FICHAS) {
  const una = aplanar(ficha.fullName);
  ok(aplanar(una) === una, `aplanar es idempotente con «${ficha.fullName}»`);
}
ok(aplanar('Muñoz') === aplanar('Munoz'), 'con eñe y con ene aplanan igual');
ok(aplanar('Ortíz') === aplanar('ortiz'), 'con tilde y sin tilde aplanan igual');

console.log('\n2) Letras comidas (el caso que reportó el dueño)');
soloUno('juan moncay', JUAN, 'el reporte original, sin la o');
soloUno('moncay', JUAN, 'solo el apellido a medias');
soloUno('maria jose roser', MARIA);
soloUno('benavide', ANAL);
soloUno('juan david moncay', JUAN);
soloUno('moncayo muno', JUAN, 'las dos palabras a medias');
soloUno('nelly muno', NELLY);
soloUno('fernand', LUIS);
soloUno('ortí', LUIS, 'cuatro letras del apellido');
ok(
  nota('juan moncay', JUAN) >= 0.6,
  'la nota de «juan moncay» pasa el umbral',
  String(nota('juan moncay', JUAN)),
);
ok(
  nota('juan moncayo', JUAN) > nota('juan moncay', JUAN),
  'escribirlo entero vale más que a medias',
  `${nota('juan moncayo', JUAN)} > ${nota('juan moncay', JUAN)}`,
);

console.log('\n3) Tildes y eñes en los dos sentidos');
soloUno('maria jose rosero', MARIA, 'sin tildes contra ficha con tildes');
soloUno('ana lucia benavides', ANAL);
soloUno('luis fernando ortiz', LUIS);
soloUno('ana munoz', ANAM, 'muñoz escrito con ene');
soloUno('nelly munoz', NELLY);
soloUno('juan david moncayo munoz', JUAN);
ok(
  nota('ana munoz', ANAM) === 1,
  'sin eñe la nota sigue siendo perfecta',
  String(nota('ana munoz', ANAM)),
);
ok(
  nota('maria jose rosero', MARIA) === 1,
  'sin tildes la nota sigue siendo perfecta',
  String(nota('maria jose rosero', MARIA)),
);
// Y al revés: la ficha sin tildes y lo escrito con tildes.
const PLANAS = [
  { fullName: 'Juan David Moncayo Munoz' },
  { fullName: 'Maria Jose Rosero' },
  { fullName: 'Ana Lucia Benavides' },
];
for (const [escrito, esperado] of [
  ['María José Rosero', 'Maria Jose Rosero'],
  ['Ana Lucía Benavides', 'Ana Lucia Benavides'],
  ['Juan David Moncayo Muñoz', 'Juan David Moncayo Munoz'],
] as const) {
  const lista = ordenarPorParecido(escrito, PLANAS).map((f) => f.fullName);
  ok(
    lista.length === 1 && lista[0] === esperado,
    `«${escrito}» contra ficha SIN tildes`,
    `[${lista.join(' | ')}]`,
  );
  ok(parecido(escrito, esperado) === 1, `y con nota perfecta`, String(parecido(escrito, esperado)));
}
ok(parecido('MUÑOZ', 'munoz') === 1, 'mayúsculas con eñe contra minúsculas con ene');

console.log('\n4) Orden cambiado (media clínica apunta el apellido primero)');
soloUno('moncayo juan', JUAN);
soloUno('rosero maria', MARIA);
soloUno('muñoz nelly', NELLY);
soloUno('benavides ana lucia', ANAL);
soloUno('ortiz luis fernando', LUIS);
soloUno('munoz ana', ANAM);
for (const [a, b, ficha] of [
  ['juan moncayo', 'moncayo juan', JUAN],
  ['maria rosero', 'rosero maria', MARIA],
  ['nelly muñoz', 'muñoz nelly', NELLY],
] as const) {
  ok(
    parecido(a, ficha) === parecido(b, ficha),
    `«${a}» y «${b}» valen lo mismo`,
    `${nota(a, ficha)} vs ${nota(b, ficha)}`,
  );
}

console.log('\n5) Dedazos de teclado');
soloUno('jaun moncayo', JUAN, 'dos letras cambiadas de sitio');
soloUno('mocnayo', JUAN);
soloUno('marai jose', MARIA);
soloUno('benavidez', ANAL, 'con zeta; es otro apellido pero se confunde siempre');
pregunta('muños', [JUAN, NELLY, ANAM], 'Muñoz con ese: el dedazo no decide por nadie');
soloUno('jaun david moncayo', JUAN);
soloUno('rosreo maria', MARIA);
soloUno('nellly muñoz', NELLY, 'una letra repetida');
soloUno('benavidse', ANAL);
soloUno('fernnado ortiz', LUIS);
ok(
  parecido('juan moncayo', JUAN) > parecido('jaun moncayo', JUAN),
  'bien escrito vale más que con dedazo',
  `${nota('juan moncayo', JUAN)} > ${nota('jaun moncayo', JUAN)}`,
);

console.log('\n6) Nombre incompleto');
soloUno('juan', JUAN, 'un solo Juan en la clínica');
soloUno('moncayo', JUAN);
soloUno('juan david', JUAN);
soloUno('rosero', MARIA);
soloUno('benavides', ANAL);
soloUno('nelly', NELLY);
soloUno('maria jose', MARIA);
soloUno('lucia', ANAL);
soloUno('david', JUAN);
soloUno('jose', MARIA);
ok(nota('juan', JUAN) >= 0.6, 'solo «juan» pasa el umbral', String(nota('juan', JUAN)));
ok(nota('moncayo', JUAN) >= 0.6, 'solo «moncayo» pasa el umbral', String(nota('moncayo', JUAN)));

console.log('\n7) LO QUE NO DEBE ENCONTRAR — un falso positivo agenda al paciente equivocado');
nadie('pedro', 'no hay ningún Pedro');
jamas('pedro', JUAN, 'lo que pidió el dueño explícitamente');
for (const ficha of FICHAS) {
  ok(
    parecido('pedro', ficha.fullName) < 0.6,
    `«pedro» no llega al umbral con ${ficha.fullName}`,
    String(nota('pedro', ficha.fullName)),
  );
}
nadie('pedro gomez');
nadie('carlos', 'otro nombre que no está');
nadie('sandra milena', 'dos palabras que no están');
nadie('camilo rosas', 'apellido parecido a Rosero pero no es');
nadie('rosario', 'no es Rosero');
nadie('josefina', 'no es José');
nadie('juana', 'no es Juan: una letra de más al final y otro nombre');
nadie('moncada', 'no es Moncayo');
nadie('benitez', 'no es Benavides');
nadie('muñeton', 'no es Muñoz');

console.log('   7.a) «ana muñoz» no puede empatar con «Ana Lucía Benavides»');
soloUno('ana muñoz', ANAM, 'el apellido desempata');
jamas('ana muñoz', ANAL, 'solo comparte el nombre de pila');
ok(
  parecido('ana muñoz', ANAM) > parecido('ana muñoz', ANAL),
  'y la nota de Ana Muñoz es estrictamente mayor',
  `${nota('ana muñoz', ANAM)} > ${nota('ana muñoz', ANAL)}`,
);
ok(
  parecido('ana munoz', ANAL) < 0.6,
  'Ana Lucía ni se asoma a la lista',
  String(nota('ana munoz', ANAL)),
);
soloUno('ana lucia', ANAL);
jamas('ana lucia', ANAM);
soloUno('ana benavides', ANAL);
jamas('ana benavides', ANAM);

console.log('   7.b) Nelly Muñoz y Ana Muñoz no se pueden confundir');
soloUno('nelly muñoz', NELLY);
jamas('nelly muñoz', ANAM, 'comparten apellido y nada más');
jamas('ana muñoz', NELLY);
ok(
  parecido('nelly muñoz', ANAM) < 0.6,
  'Ana Muñoz no llega con «nelly muñoz»',
  String(nota('nelly muñoz', ANAM)),
);
ok(
  parecido('ana muñoz', NELLY) < 0.6,
  'Nelly no llega con «ana muñoz»',
  String(nota('ana muñoz', NELLY)),
);
jamas('nelly', ANAM);
jamas('ana lucia benavides', ANAM);
jamas('ana lucia benavides', NELLY);
jamas('juan david moncayo muñoz', NELLY, 'comparten solo el Muñoz');
jamas('juan david moncayo muñoz', ANAM);

console.log('   7.c) Una ficha escrita entera nunca arrastra a otra');
for (const ficha of FICHAS) {
  const lista = sobreviven(ficha.fullName);
  ok(
    lista.length === 1 && lista[0] === ficha.fullName,
    `«${ficha.fullName}» solo se encuentra a sí misma`,
    `[${lista.join(' | ')}]`,
  );
  ok(
    parecido(ficha.fullName, ficha.fullName) === 1,
    `y vale exactamente 1`,
    String(parecido(ficha.fullName, ficha.fullName)),
  );
}
for (const a of FICHAS) {
  for (const b of FICHAS) {
    if (a === b) continue;
    ok(
      parecido(a.fullName, b.fullName) < parecido(a.fullName, a.fullName),
      `«${a.fullName}» se parece más a sí misma que a ${b.fullName}`,
      String(nota(a.fullName, b.fullName)),
    );
  }
}

console.log('   7.d) Un trozo de una o dos letras no puede enlazar a nadie');
const TROZOS = new Set<string>();
for (const ficha of FICHAS) {
  for (const palabra of aplanar(ficha.fullName).split(' ')) {
    TROZOS.add(palabra.slice(0, 1));
    TROZOS.add(palabra.slice(0, 2));
  }
}
for (const trozo of [...TROZOS].sort()) {
  const lista = sobreviven(trozo);
  ok(
    lista.length === 0,
    `«${trozo}» (trozo de ${trozo.length}) no enlaza a nadie`,
    `obtenido [${lista.join(' | ')}]`,
  );
}

console.log('   7.e) «luis» no es «Lucía» (dos cambios en cuatro letras son otra persona)');
soloUno('luis', LUIS);
jamas('luis', ANAL, 'luis→lucia son dos ediciones: demasiado para una palabra de cuatro');
ok(parecido('luis', ANAL) < 0.6, 'y no llega al umbral', String(nota('luis', ANAL)));
soloUno('lucia', ANAL);
jamas('lucia', LUIS);

console.log('\n8) Ambigüedad de verdad: el chat tiene que preguntar');
pregunta('muñoz', [JUAN, NELLY, ANAM], 'tres fichas llevan ese apellido');
pregunta('munoz', [JUAN, NELLY, ANAM], 'igual sin eñe');
pregunta('ana', [ANAL, ANAM], 'dos Anas y nada más para elegir');
ok(
  sobreviven('ana').length === 2,
  '«ana» no se atreve a enlazar una sola ficha',
  String(sobreviven('ana').length),
);
{
  // Con el apellido suelto, la ficha donde ese apellido pesa más va primero,
  // pero las tres siguen en la lista: desempatar no es decidir.
  const lista = sobreviven('muñoz');
  ok(
    lista.indexOf(JUAN) === lista.length - 1,
    'con «muñoz» el nombre de cuatro palabras va último',
    `[${lista.join(' | ')}]`,
  );
}

console.log('\n9) Entradas raras');
const RAROS: Array<[string, string]> = [
  ['', 'cadena vacía'],
  ['   ', 'solo espacios'],
  ['\t\n', 'solo blancos raros'],
  ['a', 'una sola letra'],
  ['j', 'una sola letra'],
  ['ñ', 'una eñe sola'],
  ['.', 'un punto'],
  ['...', 'solo signos'],
  ['¿?¡!', 'solo signos'],
  ['9', 'un número'],
  ['1234567890', 'un número largo'],
  ['3 pm', 'un trozo de hora'],
  ['-', 'un guion'],
  ['--', 'dos guiones'],
];
for (const [entrada, porque] of RAROS) {
  let rompio = false;
  let lista: string[] = [];
  try {
    lista = sobreviven(entrada);
  } catch (fallo) {
    rompio = true;
  }
  ok(!rompio, `«${entrada.replace(/\n|\t/g, '·')}» (${porque}) no explota`);
  ok(
    lista.length === 0,
    `«${entrada.replace(/\n|\t/g, '·')}» (${porque}) no enlaza a nadie`,
    `[${lista.join(' | ')}]`,
  );
}
ok(parecido('', JUAN) === 0, 'la cadena vacía vale 0');
ok(parecido(JUAN, '') === 0, 'una ficha sin nombre vale 0');
ok(parecido('', '') === 0, 'las dos vacías valen 0');
ok(parecido('   ', JUAN) === 0, 'solo espacios valen 0');
ok(parecido('...', JUAN) === 0, 'solo signos valen 0');
// El nombre llega de una acción que armó un modelo: puede venir sin nada.
for (const basura of [null, undefined, 123, {}, []]) {
  let rompio = false;
  let valor: unknown = null;
  try {
    valor = parecido(basura as unknown as string, JUAN);
  } catch (fallo) {
    rompio = true;
  }
  ok(
    !rompio && valor === 0,
    `parecido(${JSON.stringify(basura) ?? 'undefined'}) devuelve 0 sin explotar`,
    String(valor),
  );
}
for (const basura of [null, undefined, 123]) {
  let rompio = false;
  try {
    aplanar(basura as unknown as string);
  } catch (fallo) {
    rompio = true;
  }
  ok(!rompio, `aplanar(${JSON.stringify(basura) ?? 'undefined'}) no explota`);
}
ok(sobreviven('JUAN DAVID MONCAYO MUÑOZ').length === 1, 'TODO EN MAYÚSCULAS encuentra igual');
soloUno('JuAn MoNcAy', JUAN, 'mayúsculas mezcladas');
soloUno('  juan   moncayo  ', JUAN, 'espacios de sobra');
soloUno('juan moncayo 9', JUAN, 'un número pegado no estorba');
soloUno('juan moncayo 1234567', JUAN, 'ni una cédula pegada');
nadie('9 1234567', 'solo números no es nadie');
// Guiones y nombres de dos letras, en su propia lista.
const OTRAS = [
  { fullName: 'Ana de la Cruz' },
  { fullName: 'Li Wang' },
  { fullName: 'Nelly Muñoz' },
];
{
  const lista = ordenarPorParecido('de-la-cruz', OTRAS).map((f) => f.fullName);
  ok(
    lista.length === 1 && lista[0] === 'Ana de la Cruz',
    '«de-la-cruz» con guiones encuentra a Ana de la Cruz',
    `[${lista.join(' | ')}]`,
  );
}
{
  const lista = ordenarPorParecido('li wang', OTRAS).map((f) => f.fullName);
  ok(
    lista.length === 1 && lista[0] === 'Li Wang',
    '«li wang», nombre de dos letras, se encuentra entero',
    `[${lista.join(' | ')}]`,
  );
}
{
  const lista = ordenarPorParecido('li', OTRAS).map((f) => f.fullName);
  ok(
    lista.length === 1 && lista[0] === 'Li Wang',
    '«li» exacto encuentra a Li Wang',
    `[${lista.join(' | ')}]`,
  );
}
{
  const lista = ordenarPorParecido('lilian', OTRAS).map((f) => f.fullName);
  ok(
    lista.length === 0,
    '«lilian» NO es «Li»: empezar igual no basta cuando la ficha es más corta',
    `[${lista.join(' | ')}]`,
  );
}
{
  const lista = ordenarPorParecido('wang', OTRAS).map((f) => f.fullName);
  ok(
    lista.length === 1 && lista[0] === 'Li Wang',
    '«wang» encuentra a Li Wang',
    `[${lista.join(' | ')}]`,
  );
}
{
  const largo = 'moncayo '.repeat(200).trim();
  let rompio = false;
  let lista: string[] = [];
  try {
    lista = sobreviven(largo);
  } catch (fallo) {
    rompio = true;
  }
  ok(!rompio, 'doscientas palabras repetidas no explotan');
  ok(
    lista.length === 0,
    'y no enlazan a nadie: una sola pareja de doscientas no es un nombre',
    `[${lista.join(' | ')}]`,
  );
}
{
  const largo = 'a'.repeat(50_000);
  let rompio = false;
  let lista: string[] = [];
  try {
    lista = sobreviven(largo);
  } catch (fallo) {
    rompio = true;
  }
  ok(!rompio, 'cincuenta mil letras seguidas no explotan');
  ok(lista.length === 0, 'y no enlazan a nadie', `[${lista.join(' | ')}]`);
}

console.log('\n10) Iniciales: solo ayudan, nunca estorban, y solas no valen');
soloUno('juan d', JUAN, 'inicial del segundo nombre');
soloUno('juan d moncayo', JUAN);
nadie('a m', 'dos iniciales solas no son un nombre');
nadie('j d', 'ni dos iniciales del paciente más buscado');
nadie('m', 'una inicial sola devolvía a los cuatro Muñoz');
{
  /*
   * Con «ana l» y «ana m» siguen pasando las dos Anas y el chat pregunta: una
   * inicial no es prueba suficiente para agendar sin preguntar. Lo que sí hace
   * es poner arriba a la que corresponde.
   */
  const conL = sobreviven('ana l');
  ok(
    conL.length === 2 && conL[0] === ANAL,
    '«ana l» pregunta, con Ana Lucía arriba',
    `[${conL.join(' | ')}]`,
  );
  const conM = sobreviven('ana m');
  ok(
    conM.length === 2 && conM[0] === ANAM,
    '«ana m» pregunta, con Ana Muñoz arriba',
    `[${conM.join(' | ')}]`,
  );
  /*
   * La nota de las dos es la misma —lo escrito está entero en las dos— y quien
   * las separa es la cobertura al ordenar. Se comprueba ahí, que es donde vive.
   */
  ok(
    parecido('ana l', ANAL) === parecido('ana l', ANAM),
    'la nota sola no separa a las dos Anas',
    `${nota('ana l', ANAL)} = ${nota('ana l', ANAM)}`,
  );
  ok(
    ordenarPorParecido('ana l', [{ fullName: ANAM }, { fullName: ANAL }])[0].fullName === ANAL,
    'la inicial de Lucía sube a Ana Lucía aunque se le pase de segunda',
  );
  ok(
    ordenarPorParecido('ana m', [{ fullName: ANAL }, { fullName: ANAM }])[0].fullName === ANAM,
    'la inicial de Muñoz sube a Ana Muñoz aunque se le pase de segunda',
  );
  // Y lo importante: una letra de más NO puede bajar la nota de la buena.
  ok(
    parecido('ana l', ANAL) >= parecido('ana', ANAL),
    'escribir la inicial de Lucía no baja la nota de Ana Lucía',
    `${nota('ana l', ANAL)} >= ${nota('ana', ANAL)}`,
  );
}
for (const [escrito, ficha] of [
  ['juan d', JUAN],
  ['juan david', JUAN],
  ['maria j rosero', MARIA],
] as const) {
  ok(
    parecido(escrito, ficha) >= parecido(escrito.split(' ')[0], ficha),
    `«${escrito}» no vale menos que «${escrito.split(' ')[0]}» a secas`,
    `${nota(escrito, ficha)} >= ${nota(escrito.split(' ')[0], ficha)}`,
  );
}

console.log('\n11) ordenarPorParecido: umbral, orden y bordes');
ok(ordenarPorParecido('juan', []).length === 0, 'sin candidatos devuelve lista vacía');
ok(ordenarPorParecido('', FICHAS).length === 0, 'sin nombre escrito no devuelve a nadie');
{
  // Con minimo 0 el trabajo es solo ordenar: no se cae ninguno.
  const lista = ordenarPorParecido('juan moncay', FICHAS, 0);
  ok(lista.length === FICHAS.length, 'con minimo 0 no se descarta a nadie', String(lista.length));
  ok(lista[0].fullName === JUAN, 'y el mejor queda primero', lista[0].fullName);
}
{
  const lista = ordenarPorParecido('maria jose rosero', FICHAS, 0);
  ok(lista[0].fullName === MARIA, 'con minimo 0 María queda primera', lista[0].fullName);
}
{
  const lista = ordenarPorParecido('juan moncay', FICHAS, 1);
  ok(lista.length === 0, 'con minimo 1 solo pasa lo escrito perfecto', String(lista.length));
}
{
  const lista = ordenarPorParecido('juan david moncayo muñoz', FICHAS, 1);
  ok(
    lista.length === 1 && lista[0].fullName === JUAN,
    'y el nombre perfecto sí pasa con minimo 1',
    String(lista.length),
  );
}
{
  // No muta ni reordena la lista que le pasan.
  const copia = [...FICHAS];
  ordenarPorParecido('muñoz', copia, 0);
  ok(copia.every((f, i) => f === FICHAS[i]), 'no revuelve la lista original');
}
{
  // Dos fichas idénticas (el repetido que se quiere evitar) sobreviven las dos.
  const repes = [
    { fullName: 'Juan David Moncayo Muñoz' },
    { fullName: 'Juan David Moncayo Muñoz' },
  ];
  const lista = ordenarPorParecido('juan moncay', repes);
  ok(
    lista.length === 2,
    'dos fichas iguales se devuelven las dos para que alguien decida',
    String(lista.length),
  );
}
for (const ficha of FICHAS) {
  const n = parecido(ficha.fullName, ficha.fullName);
  ok(n <= 1 && n >= 0, `la nota de ${ficha.fullName} se queda entre 0 y 1`, String(n));
}
for (const escrito of ['juan moncay', 'muñoz', 'pedro', 'a', '', 'benavidez', 'jaun moncayo']) {
  for (const ficha of FICHAS) {
    const n = parecido(escrito, ficha.fullName);
    ok(n >= 0 && n <= 1, `«${escrito}» vs ${ficha.fullName} da una nota válida`, String(n));
  }
}

console.log('\n12) Frases enteras del chat (lo que el intérprete recorta mal de vez en cuando)');
soloUno('juan moncayo el dia 9', JUAN, 'un resto de frase no debería estorbar');
soloUno('moncayo muñoz', JUAN);
nadie('el dia 9 a las 6', 'una frase sin nombre no enlaza a nadie');
nadie('agendame a', 'ni el verbo suelto');

console.log('\n13) Rendimiento: no se puede quedar pensando con el paciente delante');
{
  const muchos = Array.from({ length: 300 }, (_, i) => ({
    fullName: `Paciente Numero ${i} Moncayo Benavides Rosero`,
  }));
  const antes = Date.now();
  for (let i = 0; i < 20; i += 1) ordenarPorParecido('juan david moncayo muñoz', muchos);
  const tardo = Date.now() - antes;
  ok(tardo < 2000, '6.000 comparaciones de nombres largos en menos de 2 s', `${tardo} ms`);
}
{
  const largo = 'moncayo '.repeat(2000).trim();
  const antes = Date.now();
  ordenarPorParecido(largo, FICHAS);
  const tardo = Date.now() - antes;
  ok(tardo < 1000, 'dos mil palabras pegadas en menos de 1 s', `${tardo} ms`);
}
{
  const largo = 'x'.repeat(200_000);
  const antes = Date.now();
  ordenarPorParecido(largo, FICHAS);
  const tardo = Date.now() - antes;
  ok(tardo < 1000, 'doscientas mil letras seguidas en menos de 1 s', `${tardo} ms`);
}

console.log('\n14) Casos que a propósito NO se resuelven (se prefiere no adivinar)');
nadie('ben', 'un prefijo de tres letras al que le faltan seis: devolvería a cualquier Ben*');
nadie('mon', 'lo mismo con Moncayo');
nadie('ros', 'lo mismo con Rosero');
nadie('jua', 'y «jua» tampoco, aunque solo le falte la n');
soloUno(
  'jose maria',
  MARIA,
  'a propósito: el orden no se mira, «José María» cae en María José',
);
console.log(
  '  nota: «jose maria» vale',
  nota('jose maria', MARIA),
  'contra María José Rosero — no se distingue de «maria jose» y se acepta así',
);

console.log('\n15) Padrón grande: los choques de apellido que de verdad tiene una clínica');
/*
 * Aquí está lo que más duele: pares de pacientes que se llaman casi igual.
 * Juana Moncayo al lado de Juan David Moncayo, Nelson Muñoz al lado de Nelly
 * Muñoz, Benavidez con zeta al lado de Benavides con ese, Marta Pena al lado de
 * Martha Peña. Con uno solo de estos en la base cada dedazo tiene una víctima.
 */
const PADRON = [
  'Juan David Moncayo Muñoz',
  'María José Rosero',
  'Ana Lucía Benavides',
  'Luis Fernando Ortíz',
  'Nelly Muñoz',
  'Ana Muñoz',
  'Juana Moncayo',
  'Juan Carlos Rosero',
  'Maria Benavidez Lopez',
  'Luisa Fernanda Ortega',
  'Pedro Pablo Muñoz',
  'Nelson Muñoz Rosero',
  'Ana María Benavides',
  'Lucía Ortíz',
  'Jose Moncayo',
  'Casilda Moncayo Muñoz',
  'Carlos Ortiz',
  'Sandra Milena Rosero',
  'Li Wang',
  'Ana de la Cruz',
  'Martha Peña',
  'Marta Pena',
  'Diego Benavides',
  'Diana Benavides',
].map((fullName) => ({ fullName }));

/** El que se enlazaría sin preguntar, o null si el chat pregunta o no hay nadie. */
function unico(escrito: string): string | null {
  const lista = ordenarPorParecido(escrito, PADRON);
  return lista.length === 1 ? lista[0].fullName : null;
}
function enPadron(escrito: string): string[] {
  return ordenarPorParecido(escrito, PADRON).map((f) => f.fullName);
}

console.log('   15.a) Pares que se llaman casi igual: el chat tiene que preguntar');
for (const [escrito, esperados] of [
  ['juan moncayo', ['Juan David Moncayo Muñoz', 'Juana Moncayo']],
  ['marta pena', ['Marta Pena', 'Martha Peña']],
  ['martha peña', ['Martha Peña', 'Marta Pena']],
  ['luis', ['Luis Fernando Ortíz', 'Luisa Fernanda Ortega']],
] as const) {
  const lista = enPadron(escrito);
  const todos = esperados.every((n) => lista.includes(n));
  ok(
    todos && lista.length === esperados.length,
    `«${escrito}» pregunta entre ${esperados.length}`,
    `[${lista.join(' | ')}]`,
  );
  ok(lista[0] === esperados[0], `y «${esperados[0]}» queda arriba`, `primero: ${lista[0]}`);
}
{
  /*
   * «benavides» a secas: los cuatro Benavides y el Benavidez con zeta. No se
   * comprueba quién va primero porque no hay un primero correcto — el apellido
   * suelto no distingue a Diego de Diana, y por eso el chat pregunta.
   */
  const lista = enPadron('benavides');
  const esperados = [
    'Ana Lucía Benavides',
    'Ana María Benavides',
    'Diego Benavides',
    'Diana Benavides',
    'Maria Benavidez Lopez',
  ];
  ok(
    lista.length === esperados.length && esperados.every((n) => lista.includes(n)),
    '«benavides» pregunta entre los cinco Benavides/Benavidez',
    `[${lista.join(' | ')}]`,
  );
}
console.log('   15.b) Y cuando se escribe entero, se enlaza al que es');
/*
 * Con dos excepciones a propósito: «Martha Peña» y «Marta Pena» se diferencian
 * en una hache y una eñe, o sea en nada después de aplanar las tildes. Escrito
 * cualquiera de los dos salen los dos, y eso es lo correcto: o son dos personas
 * que hay que distinguir a mano, o es la misma ficha metida dos veces y
 * conviene que alguien la vea. Adivinar ahí es agendar a cara o sello.
 */
const CASI_IGUALES = ['Martha Peña', 'Marta Pena'];
for (const nombre of PADRON.map((f) => f.fullName)) {
  if (CASI_IGUALES.includes(nombre)) continue;
  ok(
    unico(nombre) === nombre,
    `«${nombre}» se enlaza a sí misma y a nadie más`,
    String(unico(nombre)),
  );
}
for (const nombre of CASI_IGUALES) {
  const lista = enPadron(nombre);
  ok(
    lista.length === 2 && lista[0] === nombre,
    `«${nombre}» pregunta entre los dos Peña/Pena, con el exacto arriba`,
    `[${lista.join(' | ')}]`,
  );
}
console.log('   15.c) Regresiones de nombres que se parecen pero son otra persona');
for (const [escrito, esperado, porque] of [
  ['nel', null, 'prefijo de tres: con Nelly y Nelson en la base se iba derecho a Nelly'],
  ['juana', 'Juana Moncayo', 'Juana es Juana, no Juan'],
  ['juana moncayo', 'Juana Moncayo', ''],
  ['luisa', 'Luisa Fernanda Ortega', 'Luisa no es Luis: una letra de más en cinco es otro nombre'],
  [
    'luis fernando ortiz',
    'Luis Fernando Ortíz',
    'con el apellido ya no hay duda con Luisa Fernanda',
  ],
  ['nelson', 'Nelson Muñoz Rosero', ''],
  ['nelly', 'Nelly Muñoz', ''],
  ['diego benavides', 'Diego Benavides', 'Diego y Diana se diferencian en dos letras'],
  ['diana benavides', 'Diana Benavides', ''],
  ['jose moncayo', 'Jose Moncayo', 'no se lo come el Juan David Moncayo'],
  ['pedro pablo', 'Pedro Pablo Muñoz', ''],
  ['wang', 'Li Wang', '«wang» llegaba a «Ana» por dos ediciones en cuatro letras'],
  ['ana de la cruz', 'Ana de la Cruz', ''],
  ['carlos ortiz', 'Carlos Ortiz', 'y no el Luis Fernando Ortíz ni la Lucía Ortíz'],
  ['sandra milena', 'Sandra Milena Rosero', ''],
  ['lucia ortiz', 'Lucía Ortíz', ''],
] as const) {
  const r = unico(escrito);
  ok(
    r === esperado,
    `«${escrito}» → ${esperado ?? 'nadie solo'}${porque ? ` (${porque})` : ''}`,
    `obtenido ${r}`,
  );
}
{
  /*
   * «luis fernando» en el padrón grande NO se enlaza solo: se queda a 0,21 de
   * «Luisa Fernanda», que es menos que el margen de 0,25, y el chat pregunta.
   * Se deja así a propósito: apretar el margen a 0,20 para resolver esto lo
   * dejaría a tres milésimas de descartar al «Benavidez» cuando se escribe
   * «benavides», y un número tan justo se rompe con el siguiente paciente que
   * entre a la base. Una pregunta de más es más barata que una cita ajena.
   */
  const lista = enPadron('luis fernando');
  ok(
    lista.length === 2 && lista[0] === 'Luis Fernando Ortíz',
    '«luis fernando» pregunta entre Luis Fernando y Luisa Fernanda (y se deja así)',
    `[${lista.join(' | ')}]`,
  );
}

console.log('   15.d) Palabras que son de todo el mundo: «de», «la» no señalan a nadie');
for (const particula of ['de', 'la', 'del', 'las', 'los', 'y', 'lá', 'de la', 'de-la', 'y la']) {
  const lista = enPadron(particula);
  ok(lista.length === 0, `«${particula}» no enlaza a nadie`, `[${lista.join(' | ')}]`);
  ok(
    parecido(particula, 'Ana de la Cruz') === 0,
    `y vale 0 contra Ana de la Cruz`,
    String(nota(particula, 'Ana de la Cruz')),
  );
}
// Pero la partícula sí acompaña, y sí cuenta para la cobertura.
ok(
  unico('de la cruz') === 'Ana de la Cruz',
  '«de la cruz» sí encuentra a Ana de la Cruz',
  String(unico('de la cruz')),
);
ok(
  unico('ana cruz') === 'Ana de la Cruz',
  '«ana cruz» sin partículas también',
  String(unico('ana cruz')),
);
ok(
  ordenarPorParecido('ana de la cruz', PADRON, 0)[0].fullName === 'Ana de la Cruz',
  'y escrito completo queda primero',
);

console.log('   15.e) Dos dedazos a la vez: se pregunta, no se adivina');
{
  /*
   * «juanudavid mncayo munoz» son dos dedazos y un espacio comido sobre «Juan
   * David Moncayo Muñoz». Dos de las tres palabras escritas aciertan tanto en
   * esa ficha como en «Casilda Moncayo Muñoz», así que las dos empatan y el
   * chat pregunta. Aquí es donde se veía el fallo peor de todos: cuando la
   * cobertura entraba en la nota, Casilda sacaba 0,607, Juan David 0,590, y la
   * cita se iba a la ficha de Casilda SIN preguntar.
   */
  const lista = enPadron('juanudavid mncayo munoz');
  ok(
    lista.length === 2,
    'los dos Moncayo Muñoz sobreviven y nadie decide por nadie',
    `[${lista.join(' | ')}]`,
  );
  ok(
    parecido('juanudavid mncayo munoz', 'Juan David Moncayo Muñoz') ===
      parecido('juanudavid mncayo munoz', 'Casilda Moncayo Muñoz'),
    'y empatan exactamente: un nombre largo no puede valer menos por ser largo',
    String(nota('juanudavid mncayo munoz', 'Juan David Moncayo Muñoz')),
  );
}
{
  /*
   * Lo que NO se resuelve, y se deja escrito: con dos dedazos en la misma
   * palabra, lo escrito puede quedar más cerca de otro paciente que del que se
   * quería. «luij ortiz» está a un cambio de «luis» y a dos de «lucia», así que
   * gana Luis Fernando. No hay nada que hacer: la información de quién se quería
   * ya no está en lo que se escribió. Queda pinchado para que se note si cambia.
   */
  ok(
    unico('luij ortiz') === 'Luis Fernando Ortíz',
    '«luij ortiz» cae en Luis y no en Lucía (dos dedazos, se acepta)',
    String(unico('luij ortiz')),
  );
  ok(
    unico('lucia ortiz') === 'Lucía Ortíz',
    'pero bien escrito cae en Lucía',
    String(unico('lucia ortiz')),
  );
  ok(
    unico('luis ortiz') === 'Luis Fernando Ortíz',
    'y «luis ortiz» en Luis',
    String(unico('luis ortiz')),
  );
}

console.log('   15.f) Barrido: ninguna mutación de una letra cae en OTRA ficha');
const ABC = 'abcdefghijklmnopqrstuvwxyz';
for (const ficha of PADRON) {
  const base = aplanar(ficha.fullName);
  const variantes: string[] = [];
  for (let i = 0; i < base.length; i += 1) {
    if (base[i] === ' ') continue;
    variantes.push(base.slice(0, i) + base.slice(i + 1)); // letra comida
    variantes.push(base.slice(0, i) + base[i] + base[i] + base.slice(i + 1)); // repetida
    // cambiada de sitio
    variantes.push(base.slice(0, i) + base[i + 1] + base[i] + base.slice(i + 2));
    for (const letra of ABC) variantes.push(base.slice(0, i) + letra + base.slice(i + 1));
  }
  const malas = variantes.filter((v) => {
    const r = unico(v);
    return r !== null && r !== ficha.fullName;
  });
  ok(
    malas.length === 0,
    `${variantes.length} dedazos sobre «${ficha.fullName}» no enlazan a otra`,
    malas.slice(0, 3).join(' | '),
  );
}
console.log('   15.g) Barrido: ningún recorte por el final cae en OTRA ficha');
for (const ficha of PADRON) {
  const base = aplanar(ficha.fullName);
  const malos: string[] = [];
  for (let n = 1; n <= base.length; n += 1) {
    const trozo = base.slice(0, n).trim();
    if (!trozo) continue;
    const r = unico(trozo);
    if (r !== null && r !== ficha.fullName) malos.push(`${trozo}→${r}`);
  }
  ok(
    malos.length === 0,
    `los recortes de «${ficha.fullName}» no enlazan a otra`,
    malos.slice(0, 3).join(' | '),
  );
}
console.log('   15.h) Barrido: una palabra que enlaza sola es una palabra de esa ficha');
for (const ficha of PADRON) {
  const malos: string[] = [];
  for (const palabra of aplanar(ficha.fullName).split(' ')) {
    const r = unico(palabra);
    if (r && !aplanar(r).split(' ').includes(palabra)) malos.push(`${palabra}→${r}`);
  }
  ok(
    malos.length === 0,
    `las palabras de «${ficha.fullName}» no enlazan a quien no las tiene`,
    malos.join(' | '),
  );
}
console.log('   15.i) La nota es estable y no depende del orden de la lista');
for (const escrito of ['juan moncay', 'marta pena', 'benavidez', 'nel', 'muñoz']) {
  const a = enPadron(escrito);
  const b = ordenarPorParecido(escrito, [...PADRON].reverse()).map((f) => f.fullName);
  ok(
    a.length === b.length && a.every((n) => b.includes(n)),
    `«${escrito}» devuelve lo mismo con la lista al revés`,
    `${a.length} vs ${b.length}`,
  );
  ok(
    parecido(escrito, PADRON[0].fullName) === parecido(escrito, PADRON[0].fullName),
    `«${escrito}» da la misma nota dos veces seguidas`,
  );
}

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
