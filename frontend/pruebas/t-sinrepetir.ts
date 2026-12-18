import { sinRepetir } from '../src/server/modules/asistente/lenguaje.ts';

let malos = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) { malos += 1; fallos.push(`${texto} — ${extra}`); }
}

console.log('\n─── El caso real del panel ───');
{
  const real = '¿Para qué día y a qué hora lo quieres?¿Qué día y a qué hora te viene bien?¿Qué día y a qué hora te viene bien?¿Podrías indicarme el día y la hora que prefieres?Dime el día y la hora y lo dejo listo.';
  const r = sinRepetir(real);
  console.log('      →', r);
  ok(!r.includes('?¿'), 'ya no quedan preguntas pegadas sin espacio');
  const preguntas = (r.match(/\?/g) ?? []).length;
  ok(preguntas <= 1, 'queda como mucho UNA pregunta', `${preguntas} preguntas`);
  ok(r.length < real.length * 0.75, 'y es claramente más corto', `${real.length} → ${r.length}`);
  ok(r.length > 10, 'pero no se queda vacío');
}

console.log('\n─── Lo que NO se debe tocar ───');
const intactos = [
  'Listo, te abro la cita.',
  '¿A nombre de quién la dejo?',
  'Te llevo a caja. ¿Quieres que filtre por hoy?',
  'Hay dos pacientes que se llaman Dorado. ¿Cuál de los dos es?',
  'La cita quedó para el viernes. Te dejo el formulario abierto para que revises el tratamiento.',
  'No puedo darte precios. ¿Te agendo la valoración?',
  '',
  '   ',
  'Hola.',
];
for (const t of intactos) {
  const r = sinRepetir(t);
  ok(r === t.trim(), `intacto: «${t.slice(0, 45)}»`, `→ «${r}»`);
}

console.log('\n─── Repeticiones variadas ───');
{
  const r = sinRepetir('Claro. Claro. Claro.');
  ok(r === 'Claro. Claro. Claro.', 'frases de una palabra no se tocan (son demasiado cortas)', r);
}
{
  const r = sinRepetir('Te abro la factura de Paredes. Te abro la factura de Paredes.');
  ok(r === 'Te abro la factura de Paredes.', 'una frase idéntica repetida se queda en una', r);
}
{
  const r = sinRepetir('Te llevo a inventario. Te llevo a caja.');
  ok(r.includes('inventario') && r.includes('caja'), 'dos destinos distintos se conservan', r);
}
{
  /*
   * A PROPÓSITO no se fusionan. Una frase corta contenida en otra larga es
   * ruido menor; el intento de cazarla fusionaba «Te llevo a inventario» con
   * «Te llevo a caja», que es perder media respuesta. Se prefiere repetir.
   */
  const r = sinRepetir('Dime el día. Dime el día y la hora que prefieres.');
  ok(r.includes('la hora que prefieres'), 'la frase larga NO se pierde por parecerse a la corta', r);
}
{
  const largo = Array.from({ length: 50 }, () => '¿Qué día te viene bien?').join('');
  const r = sinRepetir(largo);
  ok(r === '¿Qué día te viene bien?', '50 repeticiones quedan en una', r);
}
{
  const r = sinRepetir('Primero: te busco al paciente. Segundo: te abro la cita. Tercero: tú confirmas la hora.');
  ok((r.match(/:/g) ?? []).length === 3, 'una lista de pasos distintos no se recorta', r);
}

console.log('\n════════════════════════════════');
if (malos) { console.log(`${malos} FALLOS`); for (const f of fallos) console.log(' ·', f); }
else console.log('TODO BIEN');
process.exit(malos ? 1 : 0);
