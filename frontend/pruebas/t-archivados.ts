import { prisma } from './dobles/prisma.ts';
import { GET as listar } from '../src/app/api/inventario/route.ts';
import { GET as exportar } from '../src/app/api/inventario/exportar/route.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import fs from 'node:fs';

/**
 * «Ver archivados» tiene que enseñar LOS ARCHIVADOS.
 *
 * Antes la casilla los añadía al catálogo entero, así que al marcarla salían
 * los ochenta de siempre y parecía que hubiera un montón de productos muertos
 * estorbando. Esta prueba fija las tres vistas sobre los datos reales de la
 * clínica, donde hay exactamente UN producto archivado.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');
const pedir = (url: string) =>
  new NextRequest(url, { headers: { authorization: `Bearer ${TOKEN}` } }) as never;

interface Item {
  name: string;
  active: boolean;
}

/*
 * LOS PRODUCTOS DE ESTA PRUEBA SE SIEMBRAN AQUÍ.
 *
 * La prueba estaba escrita sobre el catálogo REAL de la clínica —los 81
 * productos tal como quedaron tras el conteo— y buscaba por el nombre de uno de
 * ellos, «MINOXIDIL 2MG DUTASTERIDE». En cuanto la base de prueba dejó de tener
 * esa copia, la búsqueda devolvía cero contra cero y el bloque 4 se ponía rojo
 * sin que nada del código hubiera cambiado. Peor: el bloque 5 devolvía a activo
 * ese producto por su nombre, y al no existir dejaba ARCHIVADO el que hubiera
 * archivado otra suite.
 *
 * Con dos filas propias —una en uso y otra archivada, las dos con MINOXIDIL en
 * el nombre— la prueba mide lo mismo y no depende de qué haya en la base.
 */
const MIOS = [
  { id: 'arch_activo', name: 'MINOXIDIL 5% PRUEBA', active: true },
  // Unos cuantos más en uso: la lista de archivados tiene que salir corta al lado.
  { id: 'arch_activo_2', name: 'GUANTES PRUEBA', active: true },
  { id: 'arch_activo_3', name: 'GASAS PRUEBA', active: true },
  { id: 'arch_activo_4', name: 'ALCOHOL PRUEBA', active: true },
  { id: 'arch_guardado', name: 'MINOXIDIL 2MG PRUEBA ARCHIVADO', active: false },
];
for (const mio of MIOS) {
  await prisma.product.upsert({
    where: { id: mio.id },
    update: { name: mio.name, active: mio.active },
    create: { id: mio.id, name: mio.name, active: mio.active, unit: 'unidad', minStock: 0 },
  });
}
const lista = async (qs: string) => {
  const r = await listar(pedir(`http://x/api/inventario${qs}`), {} as never);
  return ((await r.json()) as { items: Item[] }).items;
};

const total = await prisma.product.count();
const archivadosEnBase = await prisma.product.count({ where: { active: false } });
console.log(`Base: ${total} productos, ${archivadosEnBase} archivado(s)\n`);

// ═══ 1. En uso (lo de siempre) ════════════════════════════════════════════
console.log('1) «En uso»');
const enUso = await lista('');
ok(enUso.every((p) => p.active), 'no se cuela ningún archivado');
ok(enUso.length === total - archivadosEnBase, 'están todos los demás', `(${enUso.length})`);

// ═══ 2. Solo archivados ═══════════════════════════════════════════════════
console.log('\n2) «Solo archivados»');
const solo = await lista('?soloArchivados=true');
ok(solo.length === archivadosEnBase, 'devuelve solo los archivados', `(${solo.length})`);
ok(solo.every((p) => !p.active), 'y ninguno está en uso', solo.map((p) => p.name).join(', '));
ok(solo.length < enUso.length, 'la lista es corta: se puede revisar de un vistazo');

// ═══ 3. Los dos ═══════════════════════════════════════════════════════════
console.log('\n3) «En uso y archivados»');
const todos = await lista('?incluirArchivados=true');
ok(todos.length === total, 'salen todos', `(${todos.length})`);

// ═══ 4. Los filtros siguen funcionando dentro de cada vista ═══════════════
console.log('\n4) Los filtros se combinan');
const soloConBusqueda = await lista('?soloArchivados=true&q=MINOXIDIL');
ok(
  soloConBusqueda.every((p) => !p.active),
  'buscar dentro de los archivados no trae activos',
  `(${soloConBusqueda.length})`,
);
const activosConBusqueda = await lista('?q=MINOXIDIL');
/*
 * Lo que se mide es que la MISMA búsqueda dé cosas DISTINTAS en cada vista, y
 * eso se comprueba comparando los nombres, no las longitudes. Comparar
 * longitudes solo funcionaba con el catálogo de la clínica detrás, donde había
 * muchos más minoxidil en uso que archivados: con una fila de cada lado —que es
 * lo que siembra esta prueba— las dos listas miden uno y la aserción decía que
 * el filtro no viajaba teniendo las dos listas cada una lo suyo.
 */
const nombres = (lista: Item[]) => lista.map((p) => p.name).sort().join('|');
ok(
  activosConBusqueda.length > 0 &&
    soloConBusqueda.length > 0 &&
    nombres(activosConBusqueda) !== nombres(soloConBusqueda),
  'y la misma búsqueda en «en uso» trae otra cosa',
  `en uso: ${nombres(activosConBusqueda)} · archivados: ${nombres(soloConBusqueda)}`,
);
ok(
  activosConBusqueda.every((p) => p.active),
  'y en «en uso» no se cuela ningún archivado',
);

// ═══ 5. Si no hay archivados, la lista viene vacía (no vuelve al catálogo) ═
console.log('\n5) Cuando no hay ninguno archivado');
await prisma.product.updateMany({ where: { active: false }, data: { active: true } });
const vacia = await lista('?soloArchivados=true');
ok(vacia.length === 0, 'devuelve vacío, no el catálogo entero', `(${vacia.length})`);
const siguenLosDemas = await lista('');
ok(siguenLosDemas.length === total, 'y «en uso» sigue completo', `(${siguenLosDemas.length})`);
/*
 * Se devuelve al estado de antes del bloque 5, que archivó todo lo archivado:
 * se restaura EL MÍO por id —no por nombre, que es lo que fallaba— y los demás
 * quedan como los dejó quien los sembró.
 */
await prisma.product.update({ where: { id: 'arch_guardado' }, data: { active: false } });

// ═══ 6. El Excel sigue la pantalla ════════════════════════════════════════
console.log('\n6) El Excel');
const r1 = await exportar(pedir('http://x/api/inventario/exportar'), {} as never);
const completo = Buffer.from(await r1.arrayBuffer());
const r2 = await exportar(
  pedir('http://x/api/inventario/exportar?soloArchivados=true'),
  {} as never,
);
const soloArch = Buffer.from(await r2.arrayBuffer());
fs.writeFileSync('/tmp/inv-solo-archivados.xlsx', soloArch);
ok(soloArch[0] === 0x50 && soloArch[1] === 0x4b, 'baja bien');
ok(
  soloArch.length < completo.length,
  'el de solo archivados pesa menos que el completo: no se trae el catálogo entero',
  `(${soloArch.length} vs ${completo.length})`,
);

/* Las filas sembradas se van: otras suites cuentan productos. */
await prisma.product.deleteMany({ where: { id: { in: MIOS.map((m) => m.id) } } });

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
await prisma.$disconnect();
