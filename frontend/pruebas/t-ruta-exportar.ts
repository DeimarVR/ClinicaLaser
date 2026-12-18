import { PaymentMethod, DocumentType } from './.cliente/client.ts';
import { prisma } from './dobles/prisma.ts';
import * as facturas from '../src/server/modules/invoices/invoices.service.ts';
import { GET as exportarFacturas } from '../src/app/api/invoices/exportar/route.ts';
import { GET as exportarPorCobrar } from '../src/app/api/por-cobrar/exportar/route.ts';
import { GET as listarFacturas } from '../src/app/api/invoices/route.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import fs from 'node:fs';

/**
 * La ruta DE VERDAD, no un simulacro.
 *
 * Esta prueba existe porque la anterior no la hacía: probé el servicio por un
 * lado y el navegador por otro, con la ruta simulada en el medio. Justo ahí
 * estaba el fallo — la ruta devolvía un `Response` normal y el envoltorio lo
 * convertía en `{}` — y ninguna de las dos pruebas lo podía ver.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');
/**
 * Un NextRequest de verdad, no un Request pelado: las rutas leen
 * `req.nextUrl.searchParams`, que solo existe en el de Next.
 */
const pedir = (url: string, conToken = true) =>
  new NextRequest(url, {
    headers: conToken ? { authorization: `Bearer ${TOKEN}` } : {},
  }) as never;

await prisma.payment.deleteMany({});
await prisma.stockMove.deleteMany({});
await prisma.invoiceItem.deleteMany({});
await prisma.invoice.deleteMany({});
await prisma.cashClose.deleteMany({});
await prisma.setting.deleteMany({ where: { key: 'invoice_counter' } });

const hoy = new Date();
const dia = (atras: number) =>
  new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() - atras));

/*
 * LA SEGUNDA FACTURA VA EN ESTE MISMO MES, y antes iba nueve días atrás.
 *
 * El bloque 5 compara el Excel del DÍA con el del MES y pide que el del día
 * pese menos. Con la factura vieja a nueve días, los nueve primeros de cada mes
 * caía en el mes ANTERIOR: el filtro mensual se quedaba con una sola factura,
 * los dos archivos pesaban igual y la prueba acusaba al filtro de no viajar.
 * Así corría nueve días al mes en rojo. Ahora la segunda cae en el día 1 del
 * mes —o en el 2 si hoy ES el 1— y las dos están siempre dentro del mes, en
 * días distintos, que es lo que el bloque 5 necesita.
 */
const esElPrimero = hoy.getUTCDate() === 1;
const OTRO_DIA_DEL_MES = new Date(
  Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), esElPrimero ? 2 : 1),
);

await facturas.crear({
  type: DocumentType.FACTURA, issueDate: dia(0), clientName: 'paredes gamez',
  clientDocument: '1085277361', clientPhone: '3009100024', discount: 0,
  deposit: 700_000, depositMethod: PaymentMethod.EFECTIVO,
  items: [{ quantity: 1, description: 'Trasplante capilar', unitPrice: 4_000_000 }],
});
await facturas.crear({
  type: DocumentType.FACTURA, issueDate: OTRO_DIA_DEL_MES, clientName: 'paredes gamez',
  clientDocument: '1085277361', discount: 0, deposit: 0,
  items: [{ quantity: 1, description: 'Limpieza facial', unitPrice: 64_000 }],
});

// ═══ 1. La ruta devuelve un ARCHIVO, no un JSON ═══════════════════════════
console.log('1) Lo que devuelve la ruta de facturación');
const r = await exportarFacturas(pedir('http://x/api/invoices/exportar?periodo=mes'), {} as never);

const tipo = r.headers.get('content-type') ?? '';
ok(tipo.includes('spreadsheetml'), 'el tipo es una hoja de cálculo, no JSON', tipo);
ok(!tipo.includes('json'), 'y no se coló el JSON del envoltorio');

const disposicion = r.headers.get('content-disposition') ?? '';
ok(disposicion.startsWith('attachment'), 'viene como descarga', disposicion);
ok(disposicion.includes('.xlsx'), 'con nombre de xlsx');
ok(!/[^\x20-\x7E]/.test(disposicion), 'y sin caracteres raros en la cabecera');

const bytes = Buffer.from(await r.arrayBuffer());
fs.writeFileSync('/tmp/desde-la-ruta.xlsx', bytes);
ok(bytes.length > 1000, 'el cuerpo pesa lo que pesa un Excel', `(${bytes.length} bytes)`);
ok(bytes[0] === 0x50 && bytes[1] === 0x4b,
   'y empieza con PK: es un zip, o sea un xlsx de verdad',
   JSON.stringify(bytes.subarray(0, 2).toString('latin1')));
ok(bytes.toString('latin1', 0, 20) !== '{}',
   'NO es el «{}» que devolvía antes');

// ═══ 2. La de por cobrar, igual ═══════════════════════════════════════════
console.log('\n2) La ruta de por cobrar');
const r2 = await exportarPorCobrar(pedir('http://x/api/por-cobrar/exportar'), {} as never);
const bytes2 = Buffer.from(await r2.arrayBuffer());
fs.writeFileSync('/tmp/desde-la-ruta-2.xlsx', bytes2);
ok((r2.headers.get('content-type') ?? '').includes('spreadsheetml'), 'también es un Excel');
ok(bytes2[0] === 0x50 && bytes2[1] === 0x4b, 'también es un zip válido');
ok((r2.headers.get('content-disposition') ?? '').includes('Por cobrar'),
   'y con su propio nombre', r2.headers.get('content-disposition') ?? '');

// ═══ 3. Sin token no se descarga nada ═════════════════════════════════════
console.log('\n3) Sin sesión');
const r3 = await exportarFacturas(pedir('http://x/api/invoices/exportar?periodo=mes', false), {} as never);
ok(r3.status === 401, 'responde 401', String(r3.status));
ok((r3.headers.get('content-type') ?? '').includes('json'),
   'y el error sí viene en JSON, que es lo que el navegador sabe leer');

// ═══ 4. El listado normal sigue siendo JSON ═══════════════════════════════
console.log('\n4) Que no se haya roto lo de antes');
const r4 = await listarFacturas(pedir('http://x/api/invoices?periodo=mes'), {} as never);
ok((r4.headers.get('content-type') ?? '').includes('json'),
   'el listado de siempre sigue devolviendo JSON');
const listado = await r4.json();
ok(Array.isArray(listado.items), 'con sus documentos dentro', `(${listado.items?.length})`);

// ═══ 5. Los filtros llegan al archivo ═════════════════════════════════════
console.log('\n5) Los filtros');
const rDia = await exportarFacturas(pedir('http://x/api/invoices/exportar?periodo=dia'), {} as never);
const bytesDia = Buffer.from(await rDia.arrayBuffer());
fs.writeFileSync('/tmp/desde-la-ruta-dia.xlsx', bytesDia);
ok(bytesDia.length > 1000 && bytesDia.length < bytes.length,
   'el archivo del DÍA es más pequeño que el del MES: el filtro viaja',
   `(día ${bytesDia.length} vs mes ${bytes.length})`);

const nombreDia = rDia.headers.get('content-disposition') ?? '';
ok(nombreDia.includes('dia-'), 'y el nombre dice qué periodo es', nombreDia);

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
await prisma.$disconnect();
