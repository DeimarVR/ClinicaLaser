/**
 * LO QUE PIDIÓ DEIMAR AL PROBAR «NUEVO TRATAMIENTO» (21/12).
 *
 *   A) El slug se escribía a mano. Ahora sale solo del nombre, sin tildes, y
 *      si ya existe otro igual se le añade «-2». Al editar, el propio slug del
 *      tratamiento no cuenta como ocupado.
 *   B) Los precios se escribían sin puntos y «1000000» obligaba a contar ceros.
 *      El campo muestra «1.000.000» y guarda solo los dígitos.
 */
import { prisma } from './dobles/prisma.ts';
import { aSlug, slugLibre } from '@/server/lib/tratamientos';
import { conPuntosDeMiles, soloDigitos } from '@/lib/format';

let malos = 0;
let total = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `| ${extra}` : '');
  if (!cond) malos += 1;
}

console.log('\nA) El slug sale del nombre');
ok(aSlug('Transplante Capilar') === 'transplante-capilar', 'nombre normal', aSlug('Transplante Capilar'));
ok(aSlug('Armonización  facial (PRP)') === 'armonizacion-facial-prp', 'sin tildes, sin paréntesis ni dobles guiones', aSlug('Armonización  facial (PRP)'));
ok(aSlug('  ¡Láser!  ') === 'laser', 'sin signos al principio ni al final');
ok(aSlug('') === '', 'vacío queda vacío');

await prisma.service.deleteMany({ where: { slug: { startsWith: 'prueba-slug' } } });
const primero = await prisma.service.create({
  data: {
    name: 'Prueba slug',
    slug: await slugLibre(aSlug('Prueba slug')),
    shortDesc: 'Descripción corta de prueba',
    description: 'Descripción larga de prueba para el tratamiento',
  },
});
ok(primero.slug === 'prueba-slug', 'el primero se queda con el slug limpio', primero.slug);
const segundo = await slugLibre(aSlug('Prueba slug'));
ok(segundo === 'prueba-slug-2', 'si ya existe, se añade -2', segundo);
const alEditar = await slugLibre(aSlug('Prueba slug'), primero.id);
ok(alEditar === 'prueba-slug', 'al editar el mismo, su slug no cuenta como ocupado', alEditar);
await prisma.service.deleteMany({ where: { slug: { startsWith: 'prueba-slug' } } });

console.log('\nB) Precios con puntos de miles');
ok(conPuntosDeMiles('100000') === '100.000', '100000 → 100.000', conPuntosDeMiles('100000'));
ok(conPuntosDeMiles('1000000') === '1.000.000', '1000000 → 1.000.000');
ok(conPuntosDeMiles('999') === '999', 'menos de mil, sin punto');
ok(conPuntosDeMiles('') === '', 'vacío sigue vacío (el precio queda en «Consultar»)');
ok(conPuntosDeMiles(250000) === '250.000', 'acepta números');
ok(conPuntosDeMiles('0050000') === '50.000', 'quita los ceros de la izquierda');
ok(conPuntosDeMiles('0') === '0', 'el cero se puede escribir');
ok(soloDigitos('1.250.000') === '1250000', 'lo que se guarda son solo los dígitos');
ok(soloDigitos(conPuntosDeMiles('1250000') + '5') === '12500005', 'escribir al final del número con puntos sigue sumando dígitos');

console.log(`\n${'='.repeat(70)}`);
console.log(malos === 0 ? `══ ${total} aserciones, 0 FALLOS ══` : `══ ${total} aserciones, ${malos} FALLOS ══`);
await prisma.$disconnect();
process.exitCode = malos ? 1 : 0;
