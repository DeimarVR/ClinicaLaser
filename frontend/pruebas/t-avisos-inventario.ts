import { prisma } from './dobles/prisma.ts';
import { GET as listar } from '../src/app/api/inventario/route.ts';
import { GET as exportar } from '../src/app/api/inventario/exportar/route.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import fs from 'node:fs';

/**
 * Los dos avisos del inventario, sobre los datos REALES de la clínica
 * (los 81 productos tal como quedaron después del ajuste del conteo).
 *
 *  - «Bajo mínimo» tiene que apagarse para el que está justo en su número.
 *  - «Sin precio» tiene que encenderse para el que no se puede facturar.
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
  stock: number;
  minStock: number;
  bajo: boolean;
  active: boolean;
  salePrice: number | null;
}

/*
 * LOS TRES CASOS SE SIEMBRAN AQUÍ.
 *
 * La prueba estaba escrita sobre el catálogo REAL de la clínica y daba por hecho
 * que dentro había un producto justo EN su mínimo. Cuando la base de prueba dejó
 * de tener esa copia, la primera aserción se puso roja —«hay productos justo EN
 * su mínimo (0)»— y lo que estaba midiendo (que ESE no se marque como bajo) ya
 * no se medía en absoluto. Con tres filas propias se mide igual y no depende de
 * qué haya en la base: una justo en su mínimo, una por debajo y una sin precio.
 */
const MIOS = [
  { id: 'av_justo', name: 'AVISOS JUSTO EN SU MINIMO', minStock: 5, entra: 5, salePrice: 30000 },
  { id: 'av_debajo', name: 'AVISOS POR DEBAJO', minStock: 5, entra: 2, salePrice: 30000 },
  { id: 'av_sinprecio', name: 'AVISOS SIN PRECIO', minStock: 0, entra: 3, salePrice: null },
];
for (const mio of MIOS) {
  await prisma.product.upsert({
    where: { id: mio.id },
    update: { name: mio.name, minStock: mio.minStock, salePrice: mio.salePrice, active: true },
    create: {
      id: mio.id,
      name: mio.name,
      minStock: mio.minStock,
      salePrice: mio.salePrice,
      active: true,
      unit: 'unidad',
    },
  });
  await prisma.stockMove.deleteMany({ where: { productId: mio.id } });
  await prisma.stockMove.create({
    data: {
      productId: mio.id,
      type: 'ENTRADA',
      reason: 'COMPRA',
      quantity: mio.entra,
      occurredAt: new Date(),
    },
  });
}

const r = await listar(pedir('http://x/api/inventario?incluirArchivados=true'), {} as never);
const datos = (await r.json()) as {
  items: Item[];
  porVencer: unknown[];
  sinPrecio: Array<{ id: string; name: string }>;
};
const items = datos.items;

// ═══ 1. El aviso de bajo mínimo ═══════════════════════════════════════════
console.log('1) «Bajo mínimo»');
const activos = items.filter((p) => p.active);
const bajos = activos.filter((p) => p.bajo);
const justos = activos.filter((p) => p.minStock > 0 && p.stock === p.minStock);
const debajo = activos.filter((p) => p.minStock > 0 && p.stock < p.minStock);

ok(justos.length > 0, 'hay productos justo EN su mínimo', `(${justos.length})`);
ok(
  justos.every((p) => !p.bajo),
  'ninguno de los que está justo en su mínimo sale marcado',
  justos
    .filter((p) => p.bajo)
    .map((p) => p.name)
    .join(', '),
);
ok(
  debajo.every((p) => p.bajo),
  'todos los que están POR DEBAJO sí salen marcados',
  `(${debajo.length})`,
);
ok(bajos.length === debajo.length, 'la cuenta cuadra', `(${bajos.length})`);
console.log(
  `        · el panel pasa de ${bajos.length + justos.length} avisos a ${bajos.length}` +
    ` sobre ${activos.length} productos activos`,
);

// ═══ 2. El filtro «solo bajos» usa la misma regla ═════════════════════════
console.log('\n2) El filtro «solo bajos»');
const r2 = await listar(pedir('http://x/api/inventario?soloBajos=true'), {} as never);
const soloBajos = ((await r2.json()) as { items: Item[] }).items;
ok(soloBajos.length === bajos.length, 'devuelve los mismos', `(${soloBajos.length})`);
ok(
  soloBajos.every((p) => p.stock < p.minStock),
  'y ninguno está justo en su número',
);

// ═══ 3. El aviso de sin precio ════════════════════════════════════════════
console.log('\n3) «Sin precio de venta»');
const esperados = activos.filter((p) => p.salePrice === null).map((p) => p.name).sort();
const devueltos = datos.sinPrecio.map((p) => p.name).sort();
ok(devueltos.length > 0, 'el aviso viene con el listado', `(${devueltos.join(', ')})`);
ok(
  JSON.stringify(devueltos) === JSON.stringify(esperados),
  'son exactamente los activos sin precio',
  `(esperados ${esperados.join(', ')})`,
);
ok(
  datos.sinPrecio.every((p) => p.id && p.name),
  'cada uno trae id y nombre: el aviso puede abrirlos para editarlos',
);

// ═══ 4. No viaja con los filtros ══════════════════════════════════════════
console.log('\n4) El aviso habla del catálogo, no de lo que esté en pantalla');
const r3 = await listar(pedir('http://x/api/inventario?q=ZUDENINA'), {} as never);
const filtrado = (await r3.json()) as { items: Item[]; sinPrecio: Array<{ name: string }> };
ok(filtrado.items.length < activos.length, 'la búsqueda recorta el listado', `(${filtrado.items.length})`);
ok(
  filtrado.sinPrecio.length === datos.sinPrecio.length,
  'pero el aviso sigue mostrando todos: buscar no lo esconde',
  `(${filtrado.sinPrecio.length})`,
);

// ═══ 5. Un producto archivado sin precio no molesta ═══════════════════════
console.log('\n5) Los archivados');
const archivado = items.find((p) => !p.active);
if (archivado) {
  await prisma.product.updateMany({ where: { name: archivado.name }, data: { salePrice: null } });
  const r4 = await listar(pedir('http://x/api/inventario'), {} as never);
  const d4 = (await r4.json()) as { sinPrecio: Array<{ name: string }> };
  ok(
    !d4.sinPrecio.some((p) => p.name === archivado.name),
    'un archivado sin precio NO aparece en el aviso: no se va a facturar',
    `(${archivado.name})`,
  );
}

// ═══ 6. El Excel cuenta lo mismo ══════════════════════════════════════════
console.log('\n6) El Excel');
const r5 = await exportar(pedir('http://x/api/inventario/exportar'), {} as never);
const bytes = Buffer.from(await r5.arrayBuffer());
fs.writeFileSync('/tmp/inventario-estados.xlsx', bytes);
ok(bytes[0] === 0x50 && bytes[1] === 0x4b, 'sigue bajando bien');

/* Las filas sembradas se van: otras suites cuentan productos y avisos. */
await prisma.stockMove.deleteMany({ where: { productId: { in: MIOS.map((m) => m.id) } } });
await prisma.product.deleteMany({ where: { id: { in: MIOS.map((m) => m.id) } } });

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
await prisma.$disconnect();
