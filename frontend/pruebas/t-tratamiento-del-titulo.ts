import { buscarTratamiento } from '../src/server/services/importarCalendario.ts';
import { leerTituloDeCita } from '../src/server/services/tituloDeCita.ts';

/**
 * 17/11, el dueño: «cita : kevin rodrigo - trasplante 1500 UF - 3009100018».
 * En el título del trasplante siempre va el número de unidades foliculares, y
 * «trasplante 1500 UF» quedaba como «Control Postrasplante» (contiene la palabra
 * «trasplante» y es el más corto de la lista).
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

const nombres: Array<[string, number]> = [
  ['Control Postrasplante', 20], ['Diagnóstico tricológico', 30], ['Mesoterapia capilar', 30],
  ['Plasma rico en plaquetas (PRP)', 30], ['Trasplante capilar', 60], ['Trasplante de barba', 60],
  ['Trasplante de cejas', 300], ['Valoración virtual', 30], ['Suero terapia caida de cabello', 30],
  ['Suero terapia Energia total', 30], ['Botox', 30],
];
const servicios = nombres
  .map(([n, d], i) => ({ id: String(i), name: n, slug: n.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-'), durationMin: d }))
  .sort((a, b) => a.durationMin - b.durationMin);
const cual = (t: string) => buscarTratamiento(t, servicios)?.name ?? null;

console.log('\n1) El título de Kevin se lee completo');
const kevin = leerTituloDeCita('cita : kevin rodrigo - trasplante 1500 UF - 3009100018');
ok(kevin?.nombre === 'kevin rodrigo' && kevin.telefono === '3009100018', '⚠ el 1500 no se confunde con el teléfono', JSON.stringify(kevin));
ok(kevin?.tratamiento === 'trasplante 1500 UF', 'y las unidades quedan con el tratamiento (van a la nota de la cita)');
const otroOrden = leerTituloDeCita('cita: kevin rodrigo - 3009100018 - trasplante 2000UF');
ok(otroOrden?.telefono === '3009100018' && otroOrden.tratamiento === 'trasplante 2000UF', 'con el teléfono antes también', JSON.stringify(otroOrden));

console.log('\n2) Qué tratamiento es');
for (const [t, esperado] of [
  ['trasplante 1500 UF', 'Trasplante capilar'],
  ['trasplante', 'Trasplante capilar'],
  ['trasplante 2000UF', 'Trasplante capilar'],
  ['trasplante de barba 800 UF', 'Trasplante de barba'],
  ['trasplante cejas 300uf', 'Trasplante de cejas'],
  ['control trasplante', 'Control Postrasplante'],
  ['control', 'Control Postrasplante'],
  ['plasma capilar', 'Plasma rico en plaquetas (PRP)'],
  ['prp', 'Plasma rico en plaquetas (PRP)'],
  ['meso', 'Mesoterapia capilar'],
  ['valoración primera vez', 'Diagnóstico tricológico'],
  ['valoración virtual', 'Valoración virtual'],
  ['botox', 'Botox'],
] as const) {
  ok(cual(t) === esperado, `«${t}» es ${esperado}`, String(cual(t)));
}
ok(cual('sueroterapia') === null, 'con varias sueroterapias, «sueroterapia» sola no se adivina', String(cual('sueroterapia')));
ok(cual('1500 UF') === null, 'solo el número de unidades no dice nada');

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
