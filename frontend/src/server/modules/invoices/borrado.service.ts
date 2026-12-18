import { DocumentStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { HttpError } from '../../lib/httpError';

/**
 * Borrar un documento de verdad, y devolverle el número al talonario.
 *
 * ── Por qué existe, si para eso está anular ──────────────────────────────
 *
 * Anular es lo correcto para una factura REAL que salió mal: el documento se
 * emitió, el paciente pudo verlo, y el consecutivo tiene que seguir siendo
 * continuo. Eso no se toca.
 *
 * Esto es para lo otro: la factura de PRUEBA. La que se emitió para ver cómo
 * se veía la pantalla, que no corresponde a ninguna venta y que no le importa
 * a nadie más que a quien la hizo. Esa no es un documento anulado, es basura,
 * y quedarse con ella en el listado para siempre no protege nada.
 *
 * ── El número ────────────────────────────────────────────────────────────
 *
 * El consecutivo sale de un contador en `settings`, no del máximo de la tabla.
 * Así que si se borra la ÚLTIMA emitida se puede devolver el contador y la
 * siguiente factura vuelve a llevar ese mismo número: no queda hueco. Si no es
 * la última, el número sí quedaría saltado, y eso se avisa ANTES de borrar en
 * vez de descubrirlo cuando el contador pregunte.
 *
 * ── Qué no se borra nunca ────────────────────────────────────────────────
 *
 * Una factura con un abono registrado, pase lo que pase. Ese abono es dinero
 * que entró en la caja de un día: borrarlo descuadra un cierre hacia atrás sin
 * dejar rastro de por qué. Y solo se borran ANULADAS, para que borrar sea
 * siempre un segundo paso deliberado y nunca el primer clic.
 */

export interface EstadoDeBorradoFactura {
  id: string;
  /** "CL-0037", ya formateado. */
  numero: string;
  clientName: string;
  status: DocumentStatus;
  total: number;
  /** Abonos registrados. Con uno solo, no se borra. */
  pagos: number;
  /** Salidas de inventario colgadas de la factura. */
  movimientos: number;
  sePuedeBorrar: boolean;
  /** Por qué no se puede, ya redactado. Nulo si sí se puede. */
  motivo: string | null;
  /**
   * Si al borrarla el número vuelve a quedar libre para la siguiente factura.
   * Falso cuando ya se emitieron otras después: ahí quedaría un hueco.
   */
  liberaElNumero: boolean;
}

const CLAVE_CONTADOR = 'invoice_counter';

function formatear(series: string, number: number): string {
  return `${series}-${String(number).padStart(4, '0')}`;
}

export async function queTieneLaFactura(id: string): Promise<EstadoDeBorradoFactura> {
  const documento = await prisma.invoice.findUnique({
    where: { id },
    select: {
      id: true,
      number: true,
      series: true,
      status: true,
      total: true,
      clientName: true,
      _count: { select: { payments: true, stockMoves: true } },
    },
  });

  if (!documento) throw HttpError.notFound('Documento no encontrado');

  const contador = await prisma.setting.findUnique({ where: { key: CLAVE_CONTADOR } });
  const esLaUltima = Number.parseInt(contador?.value ?? '', 10) === documento.number;

  const pagos = documento._count.payments;
  const movimientos = documento._count.stockMoves;
  const numero = formatear(documento.series, documento.number);

  let motivo: string | null = null;
  if (documento.status !== DocumentStatus.ANULADA) {
    motivo =
      `${numero} todavía está vigente. Para poder borrarla hay que anularla primero: ` +
      'así borrar nunca es el primer clic sobre un documento en uso.';
  } else if (pagos > 0) {
    motivo =
      `${numero} tiene ${pagos} ${pagos === 1 ? 'abono registrado' : 'abonos registrados'}. ` +
      'Ese dinero entró en la caja de un día y borrarlo descuadraría ese cierre hacia atrás. ' +
      'Quita primero los abonos desde la factura si de verdad nunca entraron.';
  } else if (movimientos > 0) {
    motivo =
      `${numero} tiene ${movimientos} ${movimientos === 1 ? 'movimiento' : 'movimientos'} de ` +
      'inventario colgando. Revísalos en Inventario antes de borrarla.';
  }

  return {
    id: documento.id,
    numero,
    clientName: documento.clientName,
    status: documento.status,
    total: documento.total,
    pagos,
    movimientos,
    sePuedeBorrar: motivo === null,
    motivo,
    liberaElNumero: esLaUltima,
  };
}

export async function borrarFactura(id: string): Promise<{
  numero: string;
  /** Si el número quedó libre para la siguiente factura. */
  numeroReutilizable: boolean;
}> {
  return prisma.$transaction(async (tx) => {
    /**
     * Se bloquea la fila y se vuelve a mirar todo aquí dentro, igual que con
     * los pacientes: entre que se abre el diálogo y se confirma, otra persona
     * puede haberle registrado un abono desde otro computador.
     */
    const filas = await tx.$queryRaw<
      Array<{ id: string; number: number; series: string; status: DocumentStatus }>
    >`SELECT id, number, series, status FROM invoices WHERE id = ${id} FOR UPDATE`;

    const documento = filas[0];
    if (!documento) throw HttpError.notFound('Documento no encontrado');

    const numero = formatear(documento.series, documento.number);

    if (documento.status !== DocumentStatus.ANULADA) {
      throw HttpError.unprocessable(`${numero} está vigente: anúlala antes de borrarla.`);
    }

    const [pagos, movimientos] = await Promise.all([
      tx.payment.count({ where: { invoiceId: id } }),
      tx.stockMove.count({ where: { invoiceId: id } }),
    ]);

    if (pagos > 0) {
      throw HttpError.unprocessable(
        `${numero} tiene abonos registrados: ese dinero ya entró en la caja de un día.`,
      );
    }
    if (movimientos > 0) {
      throw HttpError.unprocessable(`${numero} tiene movimientos de inventario colgando.`);
    }

    /**
     * Devolver el número, si era el último que se repartió.
     *
     * La condición va DENTRO del UPDATE y no en un `if` de JavaScript: la
     * comparación y la escritura tienen que ser el mismo paso. Si entre leer y
     * escribir alguien emite una factura, el contador ya no vale lo que vale
     * este número, la condición no encaja y no se toca nada — que es lo
     * correcto: bajarlo ahí repartiría dos veces el mismo número, y un hueco
     * se explica mientras que dos facturas con el mismo número no.
     */
    const devuelto = await tx.$executeRaw`
      UPDATE settings
         SET value = ${String(documento.number - 1)}, "updatedAt" = now()
       WHERE key = ${CLAVE_CONTADOR}
         AND value = ${String(documento.number)}
    `;

    // Las líneas se van en cascada con el documento.
    await tx.invoice.delete({ where: { id } });

    return { numero, numeroReutilizable: devuelto > 0 };
  });
}
