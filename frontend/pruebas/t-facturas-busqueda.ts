import { prisma } from './dobles/prisma.ts';
import { listar } from '../src/server/modules/invoices/invoices.service.ts';

let malos = 0;
function ok(c: boolean, t: string, extra = '') {
  console.log(c ? '  OK  ' : '  MAL ', t, extra);
  if (!c) malos += 1;
}

await prisma.payment.deleteMany({});
await prisma.invoiceItem.deleteMany({});
await prisma.invoice.deleteMany({});

const base = {
  type: 'FACTURA' as const,
  status: 'EMITIDA' as const,
  issueDate: new Date('2026-09-17T12:00:00Z'),
  subtotal: 1460000, total: 1460000, discount: 0, balance: 1460000,
};
let n = 0;
async function factura(clientName: string, doc?: string, tel?: string) {
  n += 1;
  return prisma.invoice.create({
    data: { ...base, number: n, clientName,
      clientDocument: doc ?? null, clientPhone: tel ?? null },
  });
}

await factura('dorado horacio baluna ramón', '1089992187', '3009100026');
await factura('Falenio Galenio Ramón Félix', '1085344638', '3009100017');
await factura('Dorado Cuaran Faleria Galuna', '79824109', '3009100033');
await factura('Baluna Dorecia Dorado Fanny', '111', '300');

const buscar = (q: string) => listar({ q, take: 50, skip: 0 });

{
  const r = await buscar('Dorado Baluna');
  const nombres = r.items.map((i: { clientName: string }) => i.clientName);
  ok(r.items.length === 2, '«Dorado Baluna» encuentra a los dos Dorado …Baluna', JSON.stringify(nombres));
  ok(nombres.includes('dorado horacio baluna ramón'), '  entre ellos dorado horacio baluna ramón');
  ok(nombres.includes('Baluna Dorecia Dorado Fanny'), '  y el que lleva los apellidos delante');
}
{
  const r = await buscar('dorado baluna');
  ok(r.items.length === 2, 'en minúscula da lo mismo', String(r.items.length));
}
{
  const r = await buscar('Dorado');
  ok(r.items.length === 3, '«Dorado» a secas devuelve los tres Dorado', String(r.items.length));
}
{
  const r = await buscar('Baluna Dorado');
  ok(r.items.length === 2, 'el orden de las palabras no importa', String(r.items.length));
}
{
  const r = await buscar('Dorado Pérez');
  ok(r.items.length === 0, 'un apellido que no está no devuelve nada', String(r.items.length));
}
{
  const r = await buscar('%');
  ok(r.items.length === 0, '«%» no devuelve el talonario entero', String(r.items.length));
}
{
  const r = await buscar('M_ncayo');
  ok(r.items.length === 0, '«M_ncayo» tampoco es un comodín', String(r.items.length));
}
{
  const r = await buscar('1089992187');
  ok(r.items.length === 1, 'la cédula sigue funcionando', String(r.items.length));
}
{
  const r = await buscar('3009100026');
  ok(r.items.length === 1, 'el teléfono sigue funcionando', String(r.items.length));
}
{
  const r = await buscar('1');
  ok(r.items.length >= 1, 'el número de factura sigue funcionando', String(r.items.length));
}
{
  const r = await buscar('  Dorado   Baluna  ');
  ok(r.items.length === 2, 'los espacios de más no estorban', String(r.items.length));
}

{
  const r = await buscar('ramon');
  ok(r.items.length === 2, 'sin tilde encuentra a los Ramón', JSON.stringify(r.items.map((i: { clientName: string }) => i.clientName)));
}
{
  const r = await buscar('dorado ramon');
  ok(r.items.length === 1, '«dorado ramon» sin tilde encuentra al dorado …ramón', String(r.items.length));
}
{
  const r = await buscar('BALUNA RAMON');
  ok(r.items.length === 1, 'en mayúsculas y sin tilde también', String(r.items.length));
}

console.log(malos ? `\n══ ${malos} FALLOS ══` : '\n══ TODO BIEN ══');
process.exit(malos ? 1 : 0);
