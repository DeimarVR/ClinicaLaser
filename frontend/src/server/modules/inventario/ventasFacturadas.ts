import {
  DocumentStatus,
  DocumentType,
  Prisma,
  StockMoveReason,
  StockMoveType,
} from '@prisma/client';

/**
 * Vender un producto lo saca del estante, y esto lo saca del inventario.
 *
 * La regla es una sola: **una factura descuenta cuando entró plata por ella.**
 * Una cotización no descuenta —no se ha vendido nada—, y una factura emitida
 * sin cobrar tampoco: mientras nadie pague, el producto sigue en la vitrina.
 * Basta un abono; el producto se lo lleva el paciente completo, no en la
 * proporción que haya abonado.
 *
 * ── Por qué esto reconcilia en vez de «descontar al cobrar» ──────────────
 *
 * Lo obvio sería restar el stock dentro del cobro y sumarlo dentro de la
 * anulación. Eso se rompe en cuanto la vida pasa: cobrar dos veces descuenta
 * dos veces, borrar un pago y volver a registrarlo deja una salida colgada,
 * editar las líneas de una factura ya cobrada no ajusta nada, y basta un fallo
 * a medias para que el inventario quede mintiendo sin que nadie lo note.
 *
 * Así que esto no descuenta: **deja el inventario como debería estar**. Mira lo
 * que la factura dice hoy, mira lo que hay descontado hoy, y corrige la
 * diferencia. Llamarla dos veces seguidas no cambia nada la segunda vez, que es
 * justo lo que hace falta cuando se la llama desde seis sitios distintos.
 *
 * ── Sin existencia se vende igual ────────────────────────────────────────
 *
 * Si el conteo dice que quedan cero, la venta pasa y el producto queda en
 * negativo. Es a propósito, y es decisión del centro: frenar a un paciente en
 * la caja porque el conteo está desactualizado —que es lo normal— es peor que
 * un número en rojo que alguien cuadra después. El negativo se ve marcado en
 * Inventario, que es donde se arregla.
 */

/** Lo mínimo que hace falta saber de la factura para decidir. */
const DATOS_NECESARIOS = {
  id: true,
  number: true,
  series: true,
  type: true,
  status: true,
  deposit: true,
  issueDate: true,
  patientId: true,
  items: {
    select: { productId: true, quantity: true },
  },
} as const;

/**
 * Deja las salidas de inventario de una factura como deberían estar.
 *
 * Se llama DENTRO de la transacción que cambió la factura, siempre después de
 * haberla guardado: lee el estado ya escrito, así que no hay que pasarle nada
 * más que el id. Si la factura no existe —se borró en la misma transacción— no
 * hace nada.
 */
export async function sincronizarSalidasDeFactura(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  usuarioId?: string,
): Promise<void> {
  const factura = await tx.invoice.findUnique({
    where: { id: invoiceId },
    select: DATOS_NECESARIOS,
  });
  if (!factura) return;

  /**
   * Una anulada no descuenta aunque tenga pagos encima: el documento quedó sin
   * efecto y lo vendido volvió (o nunca salió). Si además hay que devolver
   * plata, eso es un pago que se borra aparte.
   */
  const debeDescontar =
    factura.type === DocumentType.FACTURA &&
    factura.status !== DocumentStatus.ANULADA &&
    factura.deposit > 0;

  /** Lo que el inventario DEBERÍA tener descontado por esta factura. */
  const objetivo = new Map<string, number>();
  if (debeDescontar) {
    for (const linea of factura.items) {
      if (!linea.productId) continue;
      // Una cantidad de cero o negativa no saca nada del estante.
      if (linea.quantity <= 0) continue;
      objetivo.set(linea.productId, (objetivo.get(linea.productId) ?? 0) + linea.quantity);
    }
  }

  /** Lo que tiene descontado de verdad, ahora mismo. */
  const salidas = await tx.stockMove.findMany({
    where: { invoiceId, reason: StockMoveReason.VENTA },
    select: { productId: true, quantity: true },
  });

  const actual = new Map<string, number>();
  for (const salida of salidas) {
    actual.set(salida.productId, (actual.get(salida.productId) ?? 0) + salida.quantity);
  }

  /**
   * Si ya coincide, no se toca nada. Esta línea es la que hace que cobrar el
   * saldo de una factura que ya tenía abono no vuelva a descontar.
   */
  const yaCuadra =
    objetivo.size === actual.size &&
    [...objetivo].every(([producto, cantidad]) => actual.get(producto) === cantidad);
  if (yaCuadra) return;

  /**
   * No cuadra: se rehacen. Borrar y volver a crear en vez de calcular deltas
   * porque el resultado es el mismo y aquí la simplicidad vale más — un delta
   * mal calculado deja el inventario torcido en silencio, y estas filas son un
   * puñado por factura.
   *
   * Solo se tocan las salidas DE ESTA FACTURA y por VENTA: lo que alguien
   * registró a mano en Inventario no se toca nunca.
   */
  await tx.stockMove.deleteMany({
    where: { invoiceId, reason: StockMoveReason.VENTA },
  });

  if (objetivo.size === 0) return;

  const documento = `${factura.series}-${String(factura.number).padStart(4, '0')}`;

  await tx.stockMove.createMany({
    data: [...objetivo].map(([productId, quantity]) => ({
      productId,
      invoiceId: factura.id,
      type: StockMoveType.SALIDA,
      reason: StockMoveReason.VENTA,
      quantity,
      // La fecha de la venta es la del documento, no la de hoy: una factura de
      // ayer registrada esta mañana sacó el producto ayer.
      occurredAt: factura.issueDate,
      // Sirve para responder «qué se llevó este paciente».
      patientId: factura.patientId,
      notes: `Venta facturada ${documento}`,
      createdById: usuarioId ?? null,
    })),
  });
}
