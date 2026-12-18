import { PaymentMethod, DocumentType } from './.cliente/client.ts';
import { prisma } from './dobles/prisma.ts';
import * as facturas from '../src/server/modules/invoices/invoices.service.ts';
import * as caja from '../src/server/modules/caja/caja.service.ts';
import {
  hojasDeFacturacion,
  hojaPorCobrar,
} from '../src/server/modules/invoices/exportar.service.ts';
import { armarExcel } from '../src/server/modules/invoices/excel.ts';
import fs from 'node:fs';

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

await prisma.payment.deleteMany({});
await prisma.stockMove.deleteMany({});
await prisma.invoiceItem.deleteMany({});
await prisma.invoice.deleteMany({});
await prisma.cashClose.deleteMany({});
await prisma.patient.deleteMany({});
await prisma.setting.deleteMany({ where: { key: 'invoice_counter' } });

const hoy = new Date();
const dia = (atras: number) =>
  new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() - atras));
const linea = (desc: string, precio: number) => [
  { quantity: 1, description: desc, unitPrice: precio },
];
const base = { type: DocumentType.FACTURA, discount: 0 };

// Una con abono parcial en efectivo.
const conAbono = await facturas.crear({
  ...base, issueDate: dia(0), clientName: 'paredes gamez', clientDocument: '1085277361',
  clientPhone: '3009100024', deposit: 700_000, depositMethod: PaymentMethod.EFECTIVO,
  items: linea('Trasplante capilar', 4_000_000),
});
// Un segundo abono, por transferencia.
await caja.registrarPago(conAbono.id, {
  amount: 300_000, method: PaymentMethod.TRANSFERENCIA, paidAt: new Date(),
  reference: 'NEQUI 8891', receivedBy: 'Dra. Admin',
});
// Otra de la misma persona, vieja y sin abonos.
await facturas.crear({
  ...base, issueDate: dia(9), clientName: 'paredes gamez', clientDocument: '1085277361',
  clientPhone: '3009100024', deposit: 0, items: linea('Limpieza facial', 64_000),
});
// Una anulada CON abono: la factura sale, el abono no.
const anulada = await facturas.crear({
  ...base, issueDate: dia(0), clientName: 'prueba anulada', deposit: 50_000,
  depositMethod: PaymentMethod.EFECTIVO, items: linea('Prueba', 50_000),
});
await facturas.anular(anulada.id);
// Una cotización, para ver que se distingue.
await facturas.crear({
  type: DocumentType.COTIZACION, issueDate: dia(0), clientName: 'solo cotizando',
  discount: 0, deposit: 0, items: linea('Trasplante', 9_000_000),
});

// ═══ 1. Las filas de facturación ══════════════════════════════════════════
console.log('1) Las dos hojas');
const mes = caja.rangoDelPeriodo(
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date()),
  'mes',
);
const emision = caja.rangoDeEmision(mes.desde, mes.hasta);
const hojas = await hojasDeFacturacion({
  desde: emision.desde,
  hasta: new Date(emision.hasta.getTime() - 86_400_000),
});

ok(hojas.length === 2, 'dos hojas', `(${hojas.length})`);
ok(hojas[0].nombre === 'Facturas' && hojas[1].nombre === 'Abonos',
   'llamadas Facturas y Abonos', hojas.map((h) => h.nombre).join(', '));
ok(hojas[0].anchos.length === hojas[0].filas[0].length,
   'hay un ancho por cada columna de Facturas',
   `(${hojas[0].anchos.length} vs ${hojas[0].filas[0].length})`);
ok(hojas[1].anchos.length === hojas[1].filas[0].length,
   'y otro por cada columna de Abonos');

// ═══ 2. La anulada ════════════════════════════════════════════════════════
console.log('\n2) La factura anulada');
const textoFacturas = JSON.stringify(hojas[0].filas);
const textoAbonos = JSON.stringify(hojas[1].filas);
ok(textoFacturas.includes('prueba anulada'), 'la anulada SÍ aparece en Facturas');
ok(textoFacturas.includes('Anulada'), 'con su estado');
ok(!textoAbonos.includes('prueba anulada'),
   'pero su abono NO cuenta como plata en Abonos');

// ═══ 3. Los dos abonos de la factura buena ════════════════════════════════
console.log('\n3) Los abonos');
const filasAbonos = hojas[1].filas.slice(1);
const deIvonne = filasAbonos.filter((f) => JSON.stringify(f).includes('paredes'));
ok(deIvonne.length === 2, 'los dos abonos de paredes', `(${deIvonne.length})`);
const medios = deIvonne.map((f) => (f[3] as { value: string } | null)?.value);
ok(medios.includes('Efectivo') && medios.includes('Transferencia'),
   'cada uno con su medio en castellano', JSON.stringify(medios));
ok(JSON.stringify(deIvonne).includes('NEQUI 8891'), 'y la referencia cuando la hay');

// ═══ 4. Tipos: número es número, fecha es fecha ═══════════════════════════
console.log('\n4) Los tipos de celda');
const filaIvonne = hojas[0].filas.slice(1).find((f) =>
  JSON.stringify(f).includes('Trasplante capilar') || (f[3] as { value: string })?.value === 'paredes gamez');
const total = filaIvonne![8] as { type: unknown; value: number };
ok(typeof total.value === 'number' && total.value === 4_000_000,
   'el total es un número de verdad', `(${typeof total.value}: ${total.value})`);
const fecha = filaIvonne![2] as { value: Date };
ok(fecha.value instanceof Date, 'la fecha es una fecha');
ok(fecha.value.getDate() === new Date().getDate(),
   'y es HOY, no el día anterior: la fecha sin hora no se corre',
   `(${fecha.value.toDateString()})`);

// ═══ 5. El archivo abre de verdad ═════════════════════════════════════════
console.log('\n5) El archivo');
const archivo = await armarExcel(hojas);
fs.writeFileSync('/tmp/facturacion.xlsx', archivo);
ok(archivo.length > 1000, 'pesa algo', `(${archivo.length} bytes)`);
ok(archivo[0] === 0x50 && archivo[1] === 0x4b, 'y empieza como un zip, que es lo que es un xlsx');

// ═══ 6. Por cobrar: el total no se cuenta dos veces ═══════════════════════
console.log('\n6) Por cobrar');
const [hojaDeuda] = await hojaPorCobrar();
const filas = hojaDeuda.filas.slice(1);
const deIvonneDeuda = filas.filter((f) => JSON.stringify(f).includes('CL-'));
ok(hojaDeuda.nombre === 'Por cobrar', 'la hoja se llama Por cobrar');
ok(deIvonneDeuda.length === 2, 'una fila por factura pendiente, no por cliente',
   `(${deIvonneDeuda.length})`);
const conNombre = filas.filter((f) => f[0] !== null);
ok(conNombre.length === 1, 'el nombre solo en la primera fila del cliente',
   `(${conNombre.length})`);
const totales = filas.map((f) => (f[3] as { value: number } | null)?.value).filter(Boolean);
const saldos = filas.map((f) => (f[8] as { value: number }).value);
const sumaDeSaldos = saldos.reduce((a, b) => a + b, 0);
ok(totales.length === 1 && totales[0] === sumaDeSaldos,
   'y su deuda total aparece UNA vez, y cuadra con la suma de sus saldos',
   `(total ${totales[0]} vs saldos ${sumaDeSaldos})`);

// ═══ 7. El orden de los abonos ════════════════════════════════════════════
console.log('\n7) El orden de los abonos');
const fechas = hojas[1].filas.slice(1).map((f) => (f[0] as { value: Date }).value.getTime());
const ordenados = [...fechas].sort((a, b) => b - a);
ok(JSON.stringify(fechas) === JSON.stringify(ordenados),
   'van de lo último cobrado a lo primero, no agrupados por factura');

const archivoDeuda = await armarExcel([hojaDeuda]);
fs.writeFileSync('/tmp/porcobrar.xlsx', archivoDeuda);
ok(archivoDeuda.length > 500, 'el segundo archivo también se arma');

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
await prisma.$disconnect();
