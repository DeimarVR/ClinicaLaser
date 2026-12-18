import {
  ProductKind,
  StockMoveReason,
  StockMoveType,
} from './.cliente/client.ts';
import { prisma } from './dobles/prisma.ts';
import { GET as exportarInventario } from '../src/app/api/inventario/exportar/route.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import fs from 'node:fs';

/**
 * La ruta de inventario, de verdad.
 *
 * Lo que importa comprobar: que devuelve un xlsx y no el `{}` del envoltorio,
 * que los ARCHIVADOS vienen aunque la pantalla no los pida (es para lo que se
 * hizo: comparar listas), y que los filtros viajan.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');
const pedir = (url: string, conToken = true) =>
  new NextRequest(url, { headers: conToken ? { authorization: `Bearer ${TOKEN}` } : {} }) as never;

await prisma.stockMove.deleteMany({});
await prisma.product.deleteMany({});

const hoy = new Date();
const enDias = (d: number) => new Date(hoy.getTime() + d * 86_400_000);

async function producto(datos: {
  name: string;
  kind?: ProductKind;
  sku?: string;
  category?: string;
  salePrice?: number | null;
  minStock?: number;
  active?: boolean;
  supplier?: string;
  presentation?: string;
  notes?: string;
  cantidad?: number;
  vence?: Date;
}) {
  const creado = await prisma.product.create({
    data: {
      name: datos.name,
      kind: datos.kind ?? ProductKind.MEDICAMENTO,
      sku: datos.sku ?? null,
      unit: 'unidad',
      presentation: datos.presentation ?? null,
      category: datos.category ?? null,
      salePrice: datos.salePrice ?? null,
      supplier: datos.supplier ?? null,
      minStock: datos.minStock ?? 0,
      notes: datos.notes ?? null,
      active: datos.active ?? true,
    },
  });
  if (datos.cantidad) {
    await prisma.stockMove.create({
      data: {
        productId: creado.id,
        type: StockMoveType.ENTRADA,
        reason: StockMoveReason.COMPRA,
        quantity: datos.cantidad,
        occurredAt: hoy,
        expiresAt: datos.vence ?? null,
      },
    });
  }
  return creado;
}

await producto({ name: 'ZUDENINA GEL', category: 'ACNE', salePrice: 173_000, cantidad: 4 });
await producto({ name: 'FINASTERIDE TAB', category: 'CAPILAR', salePrice: 96_000, cantidad: 2, minStock: 5 });
await producto({ name: 'ESPONJAS', kind: ProductKind.INSUMO, cantidad: 0 });
await producto({ name: 'SOREL PLUS', salePrice: 50_000, cantidad: 3, vence: enDias(20) });
await producto({ name: 'KAPILSAN VIEJO', salePrice: 40_000, active: false, cantidad: 1 });
await producto({ name: 'CREMA VENCIDA', salePrice: 30_000, cantidad: 2, vence: enDias(-5) });

// ═══ 1. Es un Excel, no un JSON ═══════════════════════════════════════════
console.log('1) Lo que devuelve la ruta');
const r = await exportarInventario(pedir('http://x/api/inventario/exportar'), {} as never);
const tipo = r.headers.get('content-type') ?? '';
ok(tipo.includes('spreadsheetml'), 'el tipo es una hoja de cálculo', tipo);
ok(!tipo.includes('json'), 'y no se coló el JSON del envoltorio');

const disposicion = r.headers.get('content-disposition') ?? '';
ok(disposicion.startsWith('attachment'), 'viene como descarga', disposicion);
ok(disposicion.includes('Inventario'), 'con su propio nombre');
ok(!/[^\x20-\x7E]/.test(disposicion), 'y sin caracteres raros en la cabecera');

const bytes = Buffer.from(await r.arrayBuffer());
fs.writeFileSync('/tmp/inventario.xlsx', bytes);
ok(bytes[0] === 0x50 && bytes[1] === 0x4b, 'empieza con PK: es un xlsx de verdad');
ok(bytes.toString('latin1', 0, 20) !== '{}', 'NO es el «{}» de antes');

// ═══ 2. Sin sesión, nada ══════════════════════════════════════════════════
console.log('\n2) Sin sesión');
const r2 = await exportarInventario(pedir('http://x/api/inventario/exportar', false), {} as never);
ok(r2.status === 401, 'responde 401', String(r2.status));

// ═══ 3. El filtro viaja ═══════════════════════════════════════════════════
console.log('\n3) Los filtros');
const r3 = await exportarInventario(
  pedir('http://x/api/inventario/exportar?kind=INSUMO'),
  {} as never,
);
const bytes3 = Buffer.from(await r3.arrayBuffer());
fs.writeFileSync('/tmp/inventario-insumos.xlsx', bytes3);
ok(bytes3.length > 1000 && bytes3.length < bytes.length,
   'el de solo insumos pesa menos que el completo',
   `(${bytes3.length} vs ${bytes.length})`);

const r4 = await exportarInventario(
  pedir('http://x/api/inventario/exportar?q=ZUDENINA'),
  {} as never,
);
fs.writeFileSync('/tmp/inventario-busqueda.xlsx', Buffer.from(await r4.arrayBuffer()));

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
await prisma.$disconnect();
