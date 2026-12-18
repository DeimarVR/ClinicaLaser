/**
 * EL CUADRE DE FACTURACIÓN: los abonos de facturas de otros días.
 *
 * El fallo tal como lo reportó la clínica, reproducido con sus números: el 8 de
 * octubre la pantalla decía COBRADO 1.061.000 y debajo seis facturas por
 * 561.000. Los 500.000 de diferencia eran un abono de ese día sobre una factura
 * de septiembre —un tratamiento de cuatro millones que se paga de a poco— y no
 * salía en ninguna fila. Quien cuenta la caja tiene medio millón en la mano, la
 * pantalla se lo suma en el total, y no hay forma de saber de dónde vino sin
 * abrir factura por factura.
 *
 * Se prueba por la RUTA de verdad, la misma que carga la pantalla, porque la
 * mitad de lo que importa es que las dos piezas —el resumen y el listado— salgan
 * de la misma petición y cuadren entre ellas.
 */
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { GET as listarFacturas } from '../src/app/api/invoices/route.ts';
import * as facturas from '../src/server/modules/invoices/invoices.service.ts';
import * as caja from '../src/server/modules/caja/caja.service.ts';
import { DocumentType, PaymentMethod } from './.cliente/client.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';

let malos = 0;
let total = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `| ${extra}` : '');
  if (!cond) {
    malos += 1;
    fallos.push(`${texto}${extra ? ` — ${extra}` : ''}`);
  }
}

env.JWT_SECRET = 'prueba';
const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');

interface Respuesta {
  items: Array<{ id: string; total: number }>;
  resumen: { cobrado: number; facturado: number; documentos: number; pagos: number };
  abonosDeOtroDia: Array<{
    id: string;
    amount: number;
    method: string;
    recibio: string | null;
    factura: { id: string; number: number; series: string; clientName: string; issueDate: string; balance: number };
  }>;
}

async function pantalla(fecha: string, periodo = 'dia'): Promise<Respuesta> {
  const r = await listarFacturas(
    new NextRequest(`http://x/api/invoices?periodo=${periodo}&fecha=${fecha}&take=50`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    }) as never,
    {} as never,
  );
  return (await r.json()) as Respuesta;
}

/* ── El escenario, con los números del reporte ───────────────────────── */

await prisma.payment.deleteMany({});
await prisma.invoiceItem.deleteMany({});
await prisma.invoice.deleteMany({});
await prisma.cashClose.deleteMany({});
await prisma.setting.deleteMany({ where: { key: 'invoice_counter' } });

const EL_DIA = '2026-10-08';
const fechaDe = (clave: string) => new Date(`${clave}T00:00:00.000Z`);

// La factura grande, de septiembre: el trasplante de cuatro millones.
const grande = await facturas.crear({
  type: DocumentType.FACTURA,
  issueDate: fechaDe('2026-09-19'),
  clientName: 'paredes gamez',
  clientDocument: '1085277361',
  discount: 0,
  deposit: 700_000,
  depositMethod: PaymentMethod.EFECTIVO,
  items: [{ quantity: 1, description: 'Trasplante capilar', unitPrice: 4_000_000 }],
});

// Los otros dos abonos: uno de septiembre y el del día que no cuadra.
await caja.registrarPago(grande.id, {
  amount: 700_000,
  method: PaymentMethod.EFECTIVO,
  paidAt: new Date('2026-09-29T15:00:00.000Z'),
});
await caja.registrarPago(grande.id, {
  amount: 500_000,
  method: PaymentMethod.EFECTIVO,
  paidAt: new Date(`${EL_DIA}T15:00:00.000Z`),
});

// Y las seis facturitas del día, pagadas en el acto. Suman 561.000.
const DEL_DIA = [
  ['marcos candida basante cordoba', 110_000, PaymentMethod.TARJETA],
  ['jeison lopez', 90_000, PaymentMethod.TRANSFERENCIA],
  ['Horacio Ulises Falando Nidia', 85_000, PaymentMethod.TRANSFERENCIA],
  ['acosta fanny zalasar benites', 106_000, PaymentMethod.EFECTIVO],
  ['macario rebeca dorulia ruano', 85_000, PaymentMethod.EFECTIVO],
  ['Álvaro Modesto Gómez Saúl', 85_000, PaymentMethod.TRANSFERENCIA],
] as const;

for (const [nombre, valor, medio] of DEL_DIA) {
  await facturas.crear({
    type: DocumentType.FACTURA,
    issueDate: fechaDe(EL_DIA),
    clientName: nombre,
    discount: 0,
    deposit: valor,
    depositMethod: medio,
    items: [{ quantity: 1, description: 'Consulta', unitPrice: valor }],
  });
}

/* ══ 1. El día que no cuadraba ════════════════════════════════════════ */
console.log('\n═══ 1) El 8 de octubre, tal como lo vio la clínica ═══');
{
  const d = await pantalla(EL_DIA);
  const sumaDelListado = d.items.reduce((t, f) => t + f.total, 0);

  ok(d.resumen.cobrado === 1_061_000, 'el cobrado del día es 1.061.000', String(d.resumen.cobrado));
  ok(d.items.length === 6 && sumaDelListado === 561_000, 'y el listado trae seis facturas por 561.000', `${d.items.length} por ${sumaDelListado}`);
  ok(d.abonosDeOtroDia.length === 1, 'sale UN abono de otro día', JSON.stringify(d.abonosDeOtroDia.map((a) => a.amount)));
  ok(d.abonosDeOtroDia[0]?.amount === 500_000, 'y es el de 500.000', String(d.abonosDeOtroDia[0]?.amount));

  /*
   * LA ASERCIÓN QUE DA SENTIDO A TODO ESTO: lo de arriba más lo de abajo es
   * exactamente el cobrado. Si algún día deja de cerrar, el conteo de caja
   * vuelve a quedarse sin explicación y esta prueba lo dice antes que nadie.
   */
  const alaVista = sumaDelListado + d.abonosDeOtroDia.reduce((t, a) => t + a.amount, 0);
  ok(
    alaVista === d.resumen.cobrado,
    '⚠ GRAVE: lo que se ve en pantalla SUMA el cobrado: la caja cuadra sin salir de aquí',
    `${sumaDelListado} + ${alaVista - sumaDelListado} = ${alaVista} vs cobrado ${d.resumen.cobrado}`,
  );
}

/* ══ 2. Lo que trae cada fila, que es lo que se necesita para contar ══ */
console.log('\n═══ 2) La fila del abono dice de dónde salió la plata ═══');
{
  const d = await pantalla(EL_DIA);
  const a = d.abonosDeOtroDia[0];
  ok(a?.factura.id === grande.id, 'apunta a la factura de verdad, para poder abrirla', String(a?.factura.id === grande.id));
  ok(a?.factura.clientName === 'paredes gamez', 'con el nombre del cliente', String(a?.factura.clientName));
  ok(a?.factura.issueDate.startsWith('2026-09-19'), 'y la fecha en que se emitió, que es la que NO es hoy', String(a?.factura.issueDate));
  ok(a?.method === 'EFECTIVO', 'el medio, que es lo que decide en qué montón va el conteo', String(a?.method));
  ok(a?.factura.balance === 2_100_000, 'y el saldo que le queda a esa factura', String(a?.factura.balance));
}

/* ══ 3. Un día normal no enseña la tabla ═════════════════════════════ */
console.log('\n═══ 3) El día de la factura grande: su abono NO es «de otro día» ═══');
{
  const d = await pantalla('2026-09-19');
  ok(
    d.abonosDeOtroDia.length === 0,
    'el abono que se cobró al emitirla no sale aquí: su factura es de ese mismo día',
    JSON.stringify(d.abonosDeOtroDia.map((a) => a.amount)),
  );
  ok(d.resumen.cobrado === 700_000, 'y el cobrado de ese día es solo ese abono', String(d.resumen.cobrado));
}

/* ══ 4. En el mes, los dos abonos de septiembre desaparecen de la lista */
console.log('\n═══ 4) El periodo cambia qué es «de otro día» ═══');
{
  const mes = await pantalla(EL_DIA, 'mes');
  ok(
    mes.abonosDeOtroDia.length === 1 && mes.abonosDeOtroDia[0].amount === 500_000,
    'mirando OCTUBRE entero, el de septiembre sigue siendo de otro día y el de octubre también',
    JSON.stringify(mes.abonosDeOtroDia.map((a) => a.amount)),
  );

  const sep = await pantalla('2026-09-29', 'mes');
  ok(
    sep.abonosDeOtroDia.length === 0,
    'y mirando SEPTIEMBRE entero no hay ninguno: la factura es de ese mes',
    JSON.stringify(sep.abonosDeOtroDia.map((a) => a.amount)),
  );
  const sumaSep = sep.items.reduce((t, f) => t + f.total, 0);
  ok(
    sep.resumen.cobrado === 1_400_000 && sumaSep === 4_000_000,
    'en septiembre el cobrado (1.400.000) es menor que lo facturado (4.000.000): eso es normal y ya se explicaba solo',
    `cobrado ${sep.resumen.cobrado} vs listado ${sumaSep}`,
  );
}

/* ══ 5. Una factura anulada no mete plata que no existe ══════════════ */
console.log('\n═══ 5) Lo anulado no cuenta, ni arriba ni abajo ═══');
{
  const anulable = await facturas.crear({
    type: DocumentType.FACTURA,
    issueDate: fechaDe('2026-09-20'),
    clientName: 'paciente que se arrepintió',
    discount: 0,
    deposit: 0,
    items: [{ quantity: 1, description: 'Consulta', unitPrice: 200_000 }],
  });
  await caja.registrarPago(anulable.id, {
    amount: 200_000,
    method: PaymentMethod.EFECTIVO,
    paidAt: new Date(`${EL_DIA}T16:00:00.000Z`),
  });

  const conEllaViva = await pantalla(EL_DIA);
  ok(conEllaViva.abonosDeOtroDia.length === 2, 'con la factura viva, su abono sale', String(conEllaViva.abonosDeOtroDia.length));

  await facturas.anular(anulable.id);
  const d = await pantalla(EL_DIA);
  ok(
    d.abonosDeOtroDia.length === 1,
    'anulada, su abono desaparece de la tabla',
    JSON.stringify(d.abonosDeOtroDia.map((a) => a.amount)),
  );
  const alaVista =
    d.items.reduce((t, f) => t + f.total, 0) + d.abonosDeOtroDia.reduce((t, a) => t + a.amount, 0);
  ok(
    alaVista === d.resumen.cobrado,
    '⚠ GRAVE: y la suma sigue cerrando, que es lo que se rompería si uno de los dos lo contara',
    `${alaVista} vs ${d.resumen.cobrado}`,
  );
}

/* ══ 6. Sin abonos viejos, la tabla no existe ════════════════════════ */
console.log('\n═══ 6) Un día normal no enseña nada nuevo ═══');
{
  const d = await pantalla('2026-10-07');
  ok(d.abonosDeOtroDia.length === 0, 'sin abonos de otros días, la lista viene vacía y la pantalla no pinta la tabla');
}

console.log(`\n${'='.repeat(70)}`);
console.log(malos === 0 ? `══ ${total} aserciones, 0 FALLOS ══` : `══ ${total} aserciones, ${malos} FALLOS ══`);
for (const f of fallos) console.log('  ·', f);
await prisma.$disconnect();
process.exitCode = malos ? 1 : 0;
