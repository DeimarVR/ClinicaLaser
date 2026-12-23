import { DocumentStatus, DocumentType, PaymentMethod, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { dondeFacturaDe } from '../caja/caja.service';
import { clientesQueDeben, type ConsultaPorCobrar } from './porCobrar.service';

/**
 * Las descargas de facturación, en Excel.
 *
 * Lo que se descarga NO es un pantallazo de la tabla: es lo que hace falta para
 * cuadrar un mes fuera del sistema. Por eso son dos hojas y no una.
 *
 * FACTURAS dice lo que se vendió. ABONOS dice cuándo entró el dinero y por qué
 * medio. Son cosas distintas —una factura de 500.000 emitida hoy con 100.000 de
 * abono son 500.000 de venta y 100.000 de caja— y meterlas en la misma hoja
 * obliga a quien la reciba a deshacerlas otra vez. Es la misma separación que
 * ya hace la pantalla de Caja.
 *
 * Los números van como NÚMEROS y las fechas como FECHAS, no como texto. Un
 * Excel donde «180.000» es una cadena no suma, y quien lo abra va a tener que
 * reescribir la columna entera antes de poder usarla.
 */

/**
 * Una celda tal como la espera `write-excel-file`.
 *
 * Una celda vacía es `null` a secas y NO `{ type: String, value: null }`: la
 * librería acepta el nulo suelto y rechaza el objeto con valor nulo, que es
 * además lo correcto — una celda sin dato no tiene tipo.
 */
export type Celda =
  | null
  | { value: string; fontWeight: 'bold' }
  | { type: StringConstructor; value: string }
  | { type: NumberConstructor; value: number; format: string }
  | { type: DateConstructor; value: Date; format: string };

export interface Hoja {
  nombre: string;
  /** Anchos de columna, en el orden de los encabezados. */
  anchos: number[];
  filas: Celda[][];
}

/** Pesos colombianos: sin decimales y con puntos de miles. */
const PESOS = '#,##0';
const FECHA = 'dd/mm/yyyy';
/**
 * Un pago es un INSTANTE, no un día: con dos cobros el mismo día, la hora es lo
 * único que dice cuál fue primero. Mostrar solo la fecha guardaría el dato y lo
 * escondería, que es lo peor de los dos mundos.
 */
const FECHA_Y_HORA = 'dd/mm/yyyy hh:mm';

const texto = (value: string | null | undefined): Celda => {
  const limpio = value?.trim();
  return limpio ? { type: String, value: limpio } : null;
};
const plata = (value: number): Celda => ({ type: Number, value, format: PESOS });
const dia = (value: Date): Celda => ({ type: Date, value, format: FECHA });
const instante = (value: Date): Celda => ({ type: Date, value, format: FECHA_Y_HORA });
const titulo = (value: string): Celda => ({ value, fontWeight: 'bold' });

const ESTADOS: Record<DocumentStatus, string> = {
  BORRADOR: 'Borrador',
  EMITIDA: 'Emitida',
  PAGADA: 'Pagada',
  ANULADA: 'Anulada',
};

/**
 * Los medios de pago en castellano.
 *
 * Se repiten aquí y no se importan de `lib/facturacion` a propósito: ese
 * archivo es del navegador y arrastra media biblioteca de formato. Son cuatro
 * palabras, y el tipo `Record<PaymentMethod, string>` obliga a actualizar esta
 * lista el día que se agregue un medio nuevo — el compilador no deja menos.
 */
const MEDIOS: Record<PaymentMethod, string> = {
  EFECTIVO: 'Efectivo',
  TRANSFERENCIA: 'Transferencia',
  TARJETA: 'Tarjeta',
  OTRO: 'Otro',
};

function numeroFormateado(series: string, number: number): string {
  return `${series}-${String(number).padStart(4, '0')}`;
}

/**
 * Una fecha SIN HORA, leída en UTC.
 *
 * `issueDate` se guarda a medianoche UTC. Si se pasara tal cual a la celda, el
 * Excel la interpretaría en la zona de quien lo abra y una factura del 30
 * aparecería como del 29 — el mismo error de un día que ya persiguió a este
 * proyecto por todas partes. Se reconstruye la fecha local con esos números.
 */
function diaSinHora(fecha: Date): Date {
  return new Date(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate());
}

export interface RangoExportacion {
  desde?: Date;
  /** Inclusivo, como en el listado. */
  hasta?: Date;
  q?: string;
  type?: DocumentType;
  status?: DocumentStatus;
  /** Las de un médico (23/12). Sin él, las de los dos. */
  medicoId?: string | null;
}

/**
 * Las dos hojas de facturación del periodo que se esté mirando.
 *
 * Se usan los MISMOS filtros que la pantalla. Si alguien descarga con «Mes» y
 * el filtro de estado en «Emitidas», el archivo trae exactamente eso: un Excel
 * que no coincide con lo que la persona tenía delante es peor que no tenerlo,
 * porque nadie sabe cuál de los dos números es el bueno.
 */
export async function hojasDeFacturacion(rango: RangoExportacion): Promise<Hoja[]> {
  const deEseMedico = await dondeFacturaDe(rango.medicoId ?? null);
  const where: Prisma.InvoiceWhereInput = {
    AND: [deEseMedico],
    ...(rango.type ? { type: rango.type } : {}),
    ...(rango.status ? { status: rango.status } : {}),
    ...(rango.desde || rango.hasta
      ? {
          issueDate: {
            ...(rango.desde ? { gte: rango.desde } : {}),
            ...(rango.hasta ? { lte: rango.hasta } : {}),
          },
        }
      : {}),
  };

  const documentos = await prisma.invoice.findMany({
    where,
    select: {
      id: true,
      number: true,
      series: true,
      type: true,
      status: true,
      issueDate: true,
      clientName: true,
      clientDocument: true,
      clientPhone: true,
      subtotal: true,
      discount: true,
      total: true,
      deposit: true,
      balance: true,
      notes: true,
      payments: {
        select: { amount: true, method: true, paidAt: true, reference: true, receivedBy: true },
        orderBy: { paidAt: 'asc' },
      },
    },
    orderBy: [{ issueDate: 'desc' }, { number: 'desc' }],
  });

  const facturas: Celda[][] = [
    [
      titulo('Número'),
      titulo('Tipo'),
      titulo('Fecha'),
      titulo('Cliente'),
      titulo('C.C. / NIT'),
      titulo('Teléfono'),
      titulo('Subtotal'),
      titulo('Descuento'),
      titulo('Total'),
      titulo('Abonado'),
      titulo('Saldo'),
      titulo('Estado'),
      titulo('Notas'),
    ],
  ];

  /**
   * Los abonos se juntan aparte para poder ordenarlos por FECHA al final.
   *
   * Si se fueran agregando según su factura, la hoja quedaría agrupada por
   * documento y no por día — y esta hoja se lee para cuadrar la caja, que es
   * una pregunta sobre días, no sobre facturas. Cada fila lleva su número de
   * documento, así que no se pierde de cuál venía.
   */
  const movimientos: Array<{ cuando: number; fila: Celda[] }> = [];

  for (const documento of documentos) {
    const numero = numeroFormateado(documento.series, documento.number);

    facturas.push([
      texto(numero),
      texto(documento.type === DocumentType.FACTURA ? 'Factura' : 'Cotización'),
      dia(diaSinHora(documento.issueDate)),
      texto(documento.clientName),
      texto(documento.clientDocument),
      texto(documento.clientPhone),
      plata(documento.subtotal),
      plata(documento.discount),
      plata(documento.total),
      plata(documento.deposit),
      plata(documento.balance),
      texto(ESTADOS[documento.status]),
      texto(documento.notes),
    ]);

    /**
     * Los abonos de una factura ANULADA no van: no son dinero en caja, igual
     * que no lo son en el resumen de Caja. La factura sí aparece arriba, con su
     * estado, para que no parezca que el número se perdió.
     */
    if (documento.status === DocumentStatus.ANULADA) continue;

    for (const pago of documento.payments) {
      movimientos.push({
        cuando: pago.paidAt.getTime(),
        fila: [
          instante(pago.paidAt),
          texto(numero),
          texto(documento.clientName),
          texto(MEDIOS[pago.method]),
          plata(pago.amount),
          texto(pago.reference),
          texto(pago.receivedBy),
        ],
      });
    }
  }

  // Lo último cobrado arriba, igual que en Caja y en el listado.
  movimientos.sort((a, b) => b.cuando - a.cuando);

  const abonos: Celda[][] = [
    [
      titulo('Fecha del pago'),
      titulo('Documento'),
      titulo('Cliente'),
      titulo('Medio'),
      titulo('Monto'),
      titulo('Referencia'),
      titulo('Recibido por'),
    ],
    ...movimientos.map((movimiento) => movimiento.fila),
  ];

  return [
    {
      nombre: 'Facturas',
      anchos: [12, 11, 12, 30, 14, 14, 13, 12, 13, 13, 13, 11, 40],
      filas: facturas,
    },
    {
      nombre: 'Abonos',
      anchos: [19, 12, 30, 15, 13, 18, 22],
      filas: abonos,
    },
  ];
}

/** La hoja de lo que falta por cobrar, con una fila por factura pendiente. */
export async function hojaPorCobrar(consulta: ConsultaPorCobrar = {}): Promise<Hoja[]> {
  const { items } = await clientesQueDeben(consulta);

  const filas: Celda[][] = [
    [
      titulo('Cliente'),
      titulo('C.C.'),
      titulo('Teléfono'),
      titulo('Debe en total'),
      titulo('Factura'),
      titulo('Fecha'),
      titulo('Total'),
      titulo('Abonado'),
      titulo('Saldo'),
      titulo('Días'),
    ],
  ];

  for (const cliente of items) {
    for (const [indice, factura] of cliente.facturas.entries()) {
      /**
       * El nombre y el total del cliente solo en su PRIMERA fila.
       *
       * Repetirlos en cada factura haría que sumar la columna «Debe en total»
       * diera de más: el saldo de quien tiene tres facturas se contaría tres
       * veces. Así la columna suma bien tal cual, sin explicar nada.
       */
      const primera = indice === 0;
      filas.push([
        primera ? texto(cliente.nombre) : null,
        primera ? texto(cliente.documento) : null,
        primera ? texto(cliente.telefono) : null,
        primera ? plata(cliente.debe) : null,
        texto(factura.numero),
        dia(diaSinHora(factura.issueDate)),
        plata(factura.total),
        plata(factura.deposit),
        plata(factura.balance),
        { type: Number, value: factura.dias, format: '0' },
      ]);
    }
  }

  return [
    {
      nombre: 'Por cobrar',
      anchos: [30, 14, 14, 15, 12, 12, 13, 13, 13, 8],
      filas,
    },
  ];
}
