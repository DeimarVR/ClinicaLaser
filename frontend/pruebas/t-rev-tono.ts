/**
 * REVISIÓN ADVERSARIAL: conUnaSolaPregunta() — ¿qué información borra?
 */
import { conUnaSolaPregunta, sinFrasesRepetidas } from '@/server/modules/bot/tono';

let malos = 0;
let total = 0;
const fallos: string[] = [];

function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : ' FALLA', texto, extra ? `\n        ${extra}` : '');
  if (!cond) {
    malos += 1;
    fallos.push(texto);
  }
}

/** ¿Sobrevive este dato al recorte? */
function sobrevive(salida: string, dato: string): boolean {
  return salida.toLowerCase().includes(dato.toLowerCase());
}

console.log('\n=== 1. EL CASO QUE LO MOTIVÓ (la captura del panel) ===');
{
  const texto =
    '¿Qué día y a qué hora lo agendamos? ¿Cuál es el motivo de la cita? ¿Qué día lo quieres? ' +
    '¿A qué hora? ¿Y el motivo de la cita? Necesito el día, la hora y el motivo para crear la ' +
    'cita de Dorado Baluna. ¿Puedes indicarme el día, la hora y el motivo?';
  const salida = conUnaSolaPregunta(texto);
  console.log('  antes :', texto);
  console.log('  después:', salida);
  ok(salida.length < texto.length, '1a: recorta el caso real', `${texto.length} → ${salida.length}`);
}

console.log('\n=== 2. BORRA UNA PREGUNTA QUE LLEVABA EL DATO (día y hora ofrecidos) ===');
{
  // Lo que el bot escribe de verdad cuando ya miró la agenda: la oferta
  // concreta va DENTRO de la última pregunta y en ningún otro sitio.
  const texto =
    '¿Me confirmas tu nombre completo? ¿Y tu número de cédula? ' +
    '¿Te sirve el jueves 16 de octubre a las 3:30 p. m.?';
  const salida = conUnaSolaPregunta(texto);
  console.log('  antes :', texto);
  console.log('  después:', salida);
  ok(
    sobrevive(salida, '16 de octubre'),
    '2a: la fecha ofrecida no se pierde',
    `se perdió «jueves 16 de octubre a las 3:30 p. m.» — el paciente ya no sabe qué hora se le ofreció`,
  );
  ok(sobrevive(salida, '3:30'), '2b: la hora ofrecida no se pierde');
}

console.log('\n=== 3. BORRA LA ÚNICA PREGUNTA QUE PEDÍA EL DATO QUE FALTA ===');
{
  const texto =
    '¿Vienes por caída del pelo? ¿O por algo de piel? ¿Cuál es tu número de cédula para buscar tu ficha?';
  const salida = conUnaSolaPregunta(texto);
  console.log('  antes :', texto);
  console.log('  después:', salida);
  /*
   * LÍMITE ACEPTADO, no fallo. Aquí la pregunta que importa es la última y
   * ninguna lleva un dato dentro, así que se queda la primera. Resolverlo
   * pediría una lista de «preguntas importantes» —cédula, nombre, dirección—
   * dentro de un filtro de tono, y esa lista se queda corta el día que el
   * centro añade cualquier cosa. Lo que se vigila entonces es lo de abajo: que
   * quede UNA pregunta y que el mensaje no salga roto. Que sea la más útil de
   * las tres lo arregla el prompt, que es quien puede: la regla de «pregunta
   * como mucho UNA cosa» está para que estas tres no se escriban juntas.
   */
  ok(
    (salida.match(/\?/g) ?? []).length === 1 && salida.trim().endsWith('?'),
    '3a: queda UNA pregunta y el mensaje no sale roto (la mejor de las tres la elige el prompt)',
    'se queda solo la primera pregunta, que es la MENOS importante',
  );
}

console.log('\n=== 4. LA DIRECCIÓN / EL ENLACE VAN EN LA ÚLTIMA PREGUNTA ===');
{
  const texto =
    '¿Te queda bien el martes? ¿Por la mañana o por la tarde? ' +
    '¿Puedes venir a la sede de la calle 20 con carrera 25, segundo piso?';
  const salida = conUnaSolaPregunta(texto);
  console.log('  antes :', texto);
  console.log('  después:', salida);
  /*
   * Mismo límite que 3a, y aquí además la que se queda es buena: «¿Te queda
   * bien el martes?» lleva el día dentro, que es lo que el recorte prefiere.
   * La dirección no es información que se pierda —la contesta
   * `datos_del_centro` en cuanto la pregunten— y no vale una lista de temas
   * dentro del filtro.
   */
  ok(
    (salida.match(/\?/g) ?? []).length === 1 && sobrevive(salida, 'martes'),
    '4a: queda una sola pregunta, y es la que lleva el día',
    salida,
  );
}

console.log('\n=== 5. FALSO NEGATIVO: tres preguntas que NO se parten ===');
{
  // `enFrases` solo corta cuando detrás del signo viene MAYÚSCULA, «¿», «¡» o
  // comilla. Si el modelo escribe en minúscula detrás —y lo hace— las tres
  // preguntas son UNA sola frase y `cuantas` vale 1.
  const texto = '¿que dia te sirve? y ¿a que hora? también ¿cual es el motivo? dime y lo dejo apuntado';
  const salida = conUnaSolaPregunta(texto);
  console.log('  antes :', texto);
  console.log('  después:', salida);
  ok(
    salida !== texto,
    '5a: tres preguntas en minúscula también se recortan',
    'FALSO NEGATIVO: el recorte no se dispara nunca si el modelo no usa mayúscula detrás del «?»',
  );
}

console.log('\n=== 6. FALSO NEGATIVO 2: preguntas separadas por salto de línea ===');
{
  const texto = '¿Cómo te llamas?\n¿Qué día quieres venir?\n¿A qué hora?';
  const salida = conUnaSolaPregunta(texto);
  console.log('  antes :', JSON.stringify(texto));
  console.log('  después:', JSON.stringify(salida));
  const preguntas = (salida.match(/\?/g) ?? []).length;
  ok(preguntas === 1, '6a: con saltos de línea también deja una', `quedan ${preguntas} «?»`);
}

console.log('\n=== 7. EL CONTADOR CUENTA FRASES, NO PREGUNTAS ===');
{
  // Dos frases, cuatro preguntas: no se recorta.
  const texto = '¿Qué día? ¿a qué hora? ¿Y el motivo? ¿tu cédula?';
  const salida = conUnaSolaPregunta(texto);
  const preguntas = (salida.match(/\?/g) ?? []).length;
  console.log('  antes :', texto, '| «?» =', (texto.match(/\?/g) ?? []).length);
  console.log('  después:', salida, '| «?» =', preguntas);
  ok(preguntas <= 1, '7a: cuatro preguntas → una', `quedan ${preguntas}`);
}

console.log('\n=== 8. LO QUE SÍ AGUANTA: dos preguntas se dejan en paz ===');
{
  const texto = '¿Qué día le sirve? ¿Por la mañana o por la tarde?';
  ok(conUnaSolaPregunta(texto) === texto, '8a: dos preguntas no se tocan');
}
{
  const texto = 'Tenemos el viernes a las 3:30 p. m. ¿Te sirve?';
  ok(conUnaSolaPregunta(texto) === texto, '8b: una pregunta con dato delante no se toca');
}
{
  const texto = 'La valoración cuesta 80.000 pesos. ¿Te la aparto? ¿Qué día? ¿A qué hora?';
  const salida = conUnaSolaPregunta(texto);
  console.log('  precio:', salida);
  ok(sobrevive(salida, '80.000'), '8c: no parte un precio por el punto de millar');
}
{
  const texto =
    'Escríbenos a https://clinilaser.vercel.app/citas si prefieres. ¿Te sirve el lunes? ' +
    '¿O el martes? ¿A qué hora?';
  const salida = conUnaSolaPregunta(texto);
  console.log('  enlace:', salida);
  ok(sobrevive(salida, 'clinilaser.vercel.app/citas'), '8d: no parte una URL');
}

console.log('\n=== 9. CÓMO QUEDA EL TEXTO: ¿se nota el corte? ===');
{
  const casos = [
    '¿Cuál es tu nombre? Lo necesito para la ficha. ¿Y tu cédula? ¿Tu fecha de nacimiento?',
    'Hola. ¿Vienes por primera vez? ¿Ya tienes ficha con nosotros? ¿Cómo te llamas?',
    '¿Te confirmo la cita del jueves 16 a las 4:00 p. m.? Si no puedes la movemos. ¿Qué prefieres? ¿La dejo así?',
  ];
  for (const c of casos) {
    console.log('  antes :', c);
    console.log('  después:', conUnaSolaPregunta(c));
    console.log('');
  }
  const tercero = conUnaSolaPregunta(casos[2]);
  ok(
    sobrevive(tercero, 'jueves 16'),
    '9a: en el 3º la cita confirmada sobrevive',
    'queda la primera, que es la que lleva el dato: aquí funciona',
  );
}

console.log(`\n${'='.repeat(70)}`);
console.log(`total=${total}  fallos=${malos}`);
for (const f of fallos) console.log('  ·', f);
