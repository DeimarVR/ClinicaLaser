import { DocumentStatus, DocumentType, PaymentMethod, type Prisma } from '@prisma/client';
import { medicoPorDefecto } from '@/server/modules/medicos/medicos.service';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { HttpError } from '../../lib/httpError';
import { sincronizarSalidasDeFactura } from '../inventario/ventasFacturadas';
import {
  addDays,
  formatLongEs,
  getZonedDayOfWeek,
  parseZonedDateTime,
  toZonedDateKey,
} from '../../lib/datetime';

/**
 * Caja: pagos recibidos y cierre del día.
 *
 * La diferencia entre esto y el resumen de facturación es la que hay entre
 * VENDER y COBRAR. Una factura emitida hoy por 500.000 con un abono de 100.000
 * son 500.000 de venta y 100.000 de caja; el resto entra otro día, y ese día
 * no hay venta nueva pero sí dinero. Confundir las dos cosas es lo que hace
 * que un cierre nunca cuadre.
 *
 * Todo el dinero va en PESOS ENTEROS, como en el resto de la facturación.
 */

/** Los días de la semana empiezan el lunes, como se cuenta aquí. */
const LUNES = 1;

export type Periodo = 'dia' | 'semana' | 'mes';

/**
 * El rango [desde, hasta) de un periodo, en hora de la clínica.
 *
 * Se calcula sobre la zona del centro y no sobre la del servidor: Vercel corre
 * en UTC, y con un rango calculado allí el «día» del cierre empezaría a las
 * 7 de la tarde del día anterior en Pasto.
 */
export function rangoDelPeriodo(clave: string, periodo: Periodo): { desde: Date; hasta: Date } {
  const zona = env.CLINIC_TIMEZONE;
  const inicioDelDia = parseZonedDateTime(clave, '00:00', zona);

  if (periodo === 'dia') {
    return { desde: inicioDelDia, hasta: addDays(inicioDelDia, 1) };
  }

  if (periodo === 'semana') {
    // getZonedDayOfWeek: 0 = domingo. Se retrocede hasta el lunes.
    const diaSemana = getZonedDayOfWeek(inicioDelDia, zona);
    const atras = (diaSemana - LUNES + 7) % 7;
    const lunes = parseZonedDateTime(
      toZonedDateKey(addDays(inicioDelDia, -atras), zona),
      '00:00',
      zona,
    );
    return { desde: lunes, hasta: addDays(lunes, 7) };
  }

  // Mes: del día 1 al 1 del siguiente. Se arma por clave para no depender de
  // la aritmética de meses de Date, que en zonas con horario de verano falla.
  const [anio, mes] = clave.split('-').map(Number);
  const primero = parseZonedDateTime(`${anio}-${String(mes).padStart(2, '0')}-01`, '00:00', zona);
  const siguienteMes = mes === 12 ? 1 : mes + 1;
  const anioSiguiente = mes === 12 ? anio + 1 : anio;
  const primeroSiguiente = parseZonedDateTime(
    `${anioSiguiente}-${String(siguienteMes).padStart(2, '0')}-01`,
    '00:00',
    zona,
  );
  return { desde: primero, hasta: primeroSiguiente };
}

/**
 * El mismo rango, traducido a las fechas SIN HORA de las facturas.
 *
 * Aquí conviven dos formas de guardar el tiempo y hay que respetar las dos. Un
 * PAGO es un instante (`paidAt`), así que su rango va en hora de la clínica: el
 * día empieza a las 00:00 de Pasto, o sea a las 05:00 UTC. Una FACTURA, en
 * cambio, tiene día y no hora: `issueDate` se guarda a medianoche UTC.
 *
 * Medir las facturas con el rango de los pagos las corría un día entero: la
 * factura del 13 (13-00:00Z) quedaba por debajo del inicio del 13 (13-05:00Z) y
 * se contaba como venta del 12. El cierre del lunes mostraba las ventas del
 * domingo y nadie podía explicar por qué el «facturado» no cuadraba con el
 * listado.
 *
 * Devuelve [desde, hasta) igual que `rangoDelPeriodo`.
 */
export function rangoDeEmision(desde: Date, hasta: Date): { desde: Date; hasta: Date } {
  const zona = env.CLINIC_TIMEZONE;
  return {
    desde: new Date(`${toZonedDateKey(desde, zona)}T00:00:00.000Z`),
    hasta: new Date(`${toZonedDateKey(hasta, zona)}T00:00:00.000Z`),
  };
}

export interface ResumenCaja {
  desde: string;
  hasta: string;
  /** Dinero que ENTRÓ en el rango, venga de la factura que venga. */
  cobrado: number;
  cobradoPorMedio: Record<PaymentMethod, number>;
  pagos: number;
  /** Lo VENDIDO: facturas emitidas en el rango, anuladas aparte. */
  facturado: number;
  documentos: number;
  /** Saldo vivo de las facturas emitidas en el rango. */
  porCobrar: number;
}

const MEDIOS_EN_CERO: Record<PaymentMethod, number> = {
  EFECTIVO: 0,
  TRANSFERENCIA: 0,
  TARJETA: 0,
  OTRO: 0,
};

/**
 * DOS MÉDICOS (23/12): cada uno tiene su caja. Las facturas son de un médico
 * (`professionalId`); las viejas sin médico cuentan como del de por defecto.
 * Sin médico (`null`) se suma todo: la vista «Todos» de la recepción.
 */
export async function dondeFacturaDe(medicoId: string | null | undefined): Promise<Prisma.InvoiceWhereInput> {
  if (!medicoId) return {};
  const porDefecto = await medicoPorDefecto();
  return porDefecto?.id === medicoId
    ? { OR: [{ professionalId: medicoId }, { professionalId: null }] }
    : { professionalId: medicoId };
}

export async function resumenCaja(desde: Date, hasta: Date, medicoId: string | null = null): Promise<ResumenCaja> {
  // Las facturas se miden con su propio rango: ver `rangoDeEmision`.
  const emitidas = rangoDeEmision(desde, hasta);
  const deEseMedico = await dondeFacturaDe(medicoId);

  const [porMedio, facturado, conteo, pendiente] = await Promise.all([
    prisma.payment.groupBy({
      by: ['method'],
      where: {
        paidAt: { gte: desde, lt: hasta },
        // Un pago contra una factura anulada no es plata en caja.
        invoice: { status: { not: DocumentStatus.ANULADA }, ...deEseMedico },
      },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    prisma.invoice.aggregate({
      where: {
        type: DocumentType.FACTURA,
        status: { not: DocumentStatus.ANULADA },
        issueDate: { gte: emitidas.desde, lt: emitidas.hasta },
        ...deEseMedico,
      },
      _sum: { total: true },
    }),
    prisma.invoice.count({
      where: {
        type: DocumentType.FACTURA,
        status: { not: DocumentStatus.ANULADA },
        issueDate: { gte: emitidas.desde, lt: emitidas.hasta },
        ...deEseMedico,
      },
    }),
    prisma.invoice.aggregate({
      where: {
        type: DocumentType.FACTURA,
        status: DocumentStatus.EMITIDA,
        issueDate: { gte: emitidas.desde, lt: emitidas.hasta },
        ...deEseMedico,
      },
      _sum: { balance: true },
    }),
  ]);

  const cobradoPorMedio = { ...MEDIOS_EN_CERO };
  let cobrado = 0;
  let pagos = 0;

  for (const fila of porMedio) {
    const suma = fila._sum.amount ?? 0;
    cobradoPorMedio[fila.method] = suma;
    cobrado += suma;
    pagos += fila._count._all;
  }

  return {
    desde: desde.toISOString(),
    hasta: hasta.toISOString(),
    cobrado,
    cobradoPorMedio,
    pagos,
    facturado: facturado._sum.total ?? 0,
    documentos: conteo,
    porCobrar: pendiente._sum.balance ?? 0,
  };
}

/**
 * Los pagos del rango, para poder revisar uno por uno cuando algo no cuadra.
 *
 * De lo último a lo primero. Iba al revés —el pago más viejo arriba— pensando
 * en leer el día como un diario, pero lo que se hace de verdad con esta tabla
 * es comprobar el cobro que se acaba de anotar, y con el orden antiguo salía al
 * final de la lista.
 *
 * El desempate por número de factura NO es un detalle: el abono que se cobra al
 * emitir una factura fechada hacia atrás se guarda al mediodía de ese día, así
 * que dos facturas del mismo día empatan en `paidAt` al segundo. Sin el
 * desempate, el orden entre ellas lo decide la base de datos, o sea nadie.
 */
export async function listarPagos(desde: Date, hasta: Date, medicoId: string | null = null) {
  const deEseMedico = await dondeFacturaDe(medicoId);
  return prisma.payment.findMany({
    where: {
      paidAt: { gte: desde, lt: hasta },
      invoice: { status: { not: DocumentStatus.ANULADA }, ...deEseMedico },
    },
    include: {
      invoice: { select: { id: true, number: true, series: true, clientName: true } },
      createdBy: { select: { fullName: true } },
    },
    orderBy: [{ paidAt: 'desc' }, { invoice: { number: 'desc' } }],
  });
}

/** Un abono del periodo que pertenece a una factura emitida otro día. */
export interface AbonoDeOtroDia {
  id: string;
  /** Cuándo entró la plata. */
  paidAt: string;
  amount: number;
  method: PaymentMethod;
  reference: string | null;
  /** Quién lo recibió, para el cuadre de caja. */
  recibio: string | null;
  factura: {
    id: string;
    series: string;
    number: number;
    clientName: string;
    /** El día en que se emitió, que es el que NO está en este periodo. */
    issueDate: string;
    total: number;
    balance: number;
  };
}

/**
 * LOS ABONOS DEL PERIODO QUE NO SALEN EN EL LISTADO DE FACTURACIÓN.
 *
 * Esto es un fallo que reportó la clínica y que llevaba ahí desde siempre, con
 * una explicación exacta y ninguna pista en pantalla.
 *
 * Facturación mide dos cosas con dos reglas distintas, y las dos están bien
 * por separado: COBRADO es la plata que entró en el periodo —venga de la
 * factura que venga— y el LISTADO son las facturas EMITIDAS en el periodo. Un
 * trasplante de cuatro millones facturado en septiembre y abonado de a poco
 * durante octubre mete su abono en el «cobrado» de cada día de octubre, y su
 * factura no aparece en el listado de ninguno de esos días.
 *
 * El día que lo vieron: cobrado 1.061.000, seis facturas por 561.000. Los
 * 500.000 que faltaban eran un abono de la CL-0059, de septiembre. Quien hace
 * el conteo en caja tiene medio millón en la mano, la pantalla se lo cuenta en
 * el total y no hay ni una línea que diga de dónde salió. No se puede cuadrar
 * una caja así, y la única salida era buscar factura por factura.
 *
 * Esto devuelve justo esa diferencia: los abonos del periodo cuya factura es
 * de otra fecha. Sumados a las facturas del periodo dan el COBRADO, y por eso
 * la pantalla puede enseñarlos debajo y el cuadre cierra en un sitio.
 *
 * Con el periodo «todo» no hay nada fuera del rango, así que devuelve vacío
 * sin preguntar nada raro a la base: la propia consulta lo resuelve.
 */
export async function abonosDeOtrosDias(desde: Date, hasta: Date, medicoId: string | null = null): Promise<AbonoDeOtroDia[]> {
  // Las facturas se comparan con SU frontera, la de emisión, no con la de los
  // pagos: ver `rangoDeEmision`. Con la de los pagos, las facturas del primer
  // día del periodo saldrían aquí como «de otro día».
  const emitidas = rangoDeEmision(desde, hasta);

  const filas = await prisma.payment.findMany({
    where: {
      paidAt: { gte: desde, lt: hasta },
      invoice: {
        // Un pago contra una factura anulada no es plata en caja, igual que en
        // el resumen: si se contara aquí y no allí, la suma dejaría de cerrar.
        status: { not: DocumentStatus.ANULADA },
        AND: [
          { OR: [{ issueDate: { lt: emitidas.desde } }, { issueDate: { gte: emitidas.hasta } }] },
          await dondeFacturaDe(medicoId),
        ],
      },
    },
    include: {
      invoice: {
        select: {
          id: true,
          series: true,
          number: true,
          clientName: true,
          issueDate: true,
          total: true,
          balance: true,
        },
      },
      createdBy: { select: { fullName: true } },
    },
    orderBy: [{ paidAt: 'desc' }, { invoice: { number: 'desc' } }],
  });

  return filas.map((fila) => ({
    id: fila.id,
    paidAt: fila.paidAt.toISOString(),
    amount: fila.amount,
    method: fila.method,
    reference: fila.reference ?? null,
    recibio: fila.createdBy?.fullName ?? null,
    factura: {
      id: fila.invoice.id,
      series: fila.invoice.series,
      number: fila.invoice.number,
      clientName: fila.invoice.clientName,
      issueDate: fila.invoice.issueDate.toISOString(),
      total: fila.invoice.total,
      balance: fila.invoice.balance,
    },
  }));
}

/**
 * Lo mínimo que se necesita de Prisma aquí: se acepta tanto el cliente normal
 * como el de una transacción, para poder comprobar dentro del mismo `$transaction`
 * que registra el pago.
 */
type LectorDeCierres = { cashClose: { findFirst: typeof prisma.cashClose.findFirst } };

/**
 * El médico de un cierre: el de la factura. Las viejas sin médico son del de
 * por defecto, igual que sus cierres.
 */
async function medicoDelCierre(medicoId: string | null | undefined): Promise<string | null> {
  if (medicoId) return medicoId;
  return (await medicoPorDefecto())?.id ?? null;
}

/**
 * Impide tocar el dinero de un día que ya se cerró.
 *
 * Un cierre congela lo que el sistema decía en ese momento; la pantalla de Caja,
 * en cambio, se recalcula en vivo. Sin esta comprobación, anotar un cobro con
 * fecha de un día ya cerrado dejaba dos números distintos para el mismo día en
 * la misma pantalla —la tarjeta de efectivo por un lado y el «efectivo
 * esperado» del cierre por otro— sin nada que explicara la diferencia. Quien lo
 * mirara un mes después no podría saber si fue un error de conteo o un cobro
 * anotado tarde.
 *
 * No se bloquea para castigar a nadie: reabrir el día existe, es del
 * administrador, y deja el rastro de que alguien decidió rehacer ese cierre.
 * Eso es justo lo que un cuadre necesita y un cambio silencioso destruye.
 */
export async function exigirDiaAbierto(fecha: Date, cliente: LectorDeCierres = prisma, medicoId: string | null = null) {
  const clave = toZonedDateKey(fecha, env.CLINIC_TIMEZONE);
  const { desde } = rangoDelPeriodo(clave, 'dia');

  /* La caja cerrada es la del médico de esa factura: la del otro no la toca. */
  const deQuien = await medicoDelCierre(medicoId);
  const cierre = await cliente.cashClose.findFirst({
    where: { closeDate: desde, ...(deQuien ? { professionalId: deQuien } : {}) },
  });
  if (!cierre) return;

  // `formatLongEs` trae también la hora («domingo, 6 de septiembre de 2026,
  // 10:20 a. m.»). Se recorta desde la ÚLTIMA coma: cortando por la primera
  // quedaba «El domingo ya tiene la caja cerrada», que no dice qué domingo.
  const dia = formatLongEs(desde, env.CLINIC_TIMEZONE).replace(/,[^,]*$/, '');

  throw HttpError.unprocessable(
    `El ${dia} ya tiene la caja cerrada. ` +
      'Para anotar o quitar dinero de ese día hay que reabrirlo primero, desde Caja y con una ' +
      'cuenta de administrador.',
  );
}

export interface PagoEntrada {
  amount: number;
  method: PaymentMethod;
  paidAt: Date;
  reference?: string | null;
  notes?: string | null;
  /**
   * Las dos firmas del cobro: la del paciente que entrega y la de quien
   * recibe. Opcionales a propósito —ver el comentario del esquema— y el abono
   * que llegue sin ellas queda señalado en pantalla, no rechazado.
   */
  patientSignature?: string | null;
  receivedSignature?: string | null;
  receivedBy?: string | null;
}

/**
 * Registra un pago y deja la factura al día.
 *
 * Todo va en una transacción: si el pago se guardara y el saldo no se
 * actualizara, la factura quedaría diciendo que se debe un dinero que ya
 * entró, y eso es peor que no haber registrado nada.
 */
export async function registrarPago(invoiceId: string, datos: PagoEntrada, usuarioId?: string) {
  return prisma.$transaction(async (tx) => {
    const factura = await tx.invoice.findUnique({
      where: { id: invoiceId },
      select: { id: true, type: true, status: true, total: true, deposit: true, professionalId: true },
    });

    if (!factura) throw HttpError.notFound('Factura no encontrada');

    if (factura.type !== DocumentType.FACTURA) {
      throw HttpError.unprocessable('Una cotización no recibe pagos. Conviértela en factura antes.');
    }
    if (factura.status === DocumentStatus.ANULADA) {
      throw HttpError.unprocessable('Esa factura está anulada.');
    }

    const yaPagado = factura.deposit;
    const pendiente = factura.total - yaPagado;

    if (pendiente <= 0) {
      throw HttpError.unprocessable('Esa factura ya está pagada por completo.');
    }
    if (datos.amount > pendiente) {
      throw HttpError.unprocessable(
        `El pago supera el saldo pendiente, que es de ${pendiente.toLocaleString('es-CO')} pesos.`,
      );
    }

    // Dentro de la transacción: así no se cuela un pago entre la comprobación
    // y el guardado si alguien cierra el día en ese mismo instante.
    await exigirDiaAbierto(datos.paidAt, tx, factura.professionalId);

    const pago = await tx.payment.create({
      data: {
        invoiceId: factura.id,
        amount: datos.amount,
        method: datos.method,
        paidAt: datos.paidAt,
        reference: datos.reference || null,
        notes: datos.notes || null,
        /**
         * Las firmas se COPIAN aquí, no se referencian. Si quien cobró cambia
         * su firma guardada el año que viene, un recibo ya firmado no puede
         * cambiar solo: lo que se firmó ese día es lo que vale.
         */
        patientSignature: datos.patientSignature || null,
        receivedSignature: datos.receivedSignature || null,
        receivedBy: datos.receivedBy?.trim() || null,
        createdById: usuarioId ?? null,
      },
    });

    const pagadoAhora = yaPagado + datos.amount;
    const saldo = factura.total - pagadoAhora;

    await tx.invoice.update({
      where: { id: factura.id },
      data: {
        deposit: pagadoAhora,
        balance: saldo,
        // El estado sale del saldo, no se elige a mano: así no puede quedar
        // una factura marcada como pagada con saldo vivo, ni al revés.
        status: saldo === 0 ? DocumentStatus.PAGADA : DocumentStatus.EMITIDA,
      },
    });

    /**
     * Entró plata: si la factura lleva productos, salieron del estante.
     *
     * Va después de guardar el abono porque la decisión se toma leyendo la
     * factura ya actualizada. Y cobrar el saldo de una que ya tenía abono no
     * vuelve a descontar: eso lo resuelve la propia función comparando lo que
     * debería haber con lo que hay.
     */
    await sincronizarSalidasDeFactura(tx, factura.id, usuarioId);

    return pago;
  });
}

/**
 * Borra un pago mal registrado y devuelve el saldo a su sitio.
 *
 * No se «corrige» editando el importe: un pago es un hecho, y si se anotó mal
 * lo que corresponde es quitarlo y volver a anotarlo. Así el histórico dice lo
 * que pasó y no lo que se quiso que pasara.
 */
export async function borrarPago(pagoId: string) {
  return prisma.$transaction(async (tx) => {
    const pago = await tx.payment.findUnique({
      where: { id: pagoId },
      select: { id: true, amount: true, invoiceId: true, paidAt: true, invoice: { select: { professionalId: true } } },
    });
    if (!pago) throw HttpError.notFound('Pago no encontrado');

    // Quitar un pago de un día cerrado descuadra ese cierre igual que añadirlo.
    await exigirDiaAbierto(pago.paidAt, tx, pago.invoice.professionalId);

    const factura = await tx.invoice.findUniqueOrThrow({
      where: { id: pago.invoiceId },
      select: { total: true, deposit: true, status: true },
    });

    await tx.payment.delete({ where: { id: pago.id } });

    const pagadoAhora = Math.max(0, factura.deposit - pago.amount);
    const saldo = factura.total - pagadoAhora;

    /**
     * Una factura anulada sigue anulada.
     *
     * Antes el estado se recalculaba siempre desde el saldo, así que quitar un
     * pago de una factura ANULADA la devolvía a EMITIDA: un documento sin
     * efecto revivía por corregir un abono, y volvía a contar como venta y como
     * saldo por cobrar. Anular es una decisión aparte y solo se deshace
     * anulando menos, no tocando el dinero.
     */
    await tx.invoice.update({
      where: { id: pago.invoiceId },
      data: {
        deposit: pagadoAhora,
        balance: saldo,
        ...(factura.status === DocumentStatus.ANULADA
          ? {}
          : { status: saldo === 0 ? DocumentStatus.PAGADA : DocumentStatus.EMITIDA }),
      },
    });

    /**
     * Si se quitó el único pago, la factura vuelve a estar sin cobrar y lo que
     * se había descontado del inventario se devuelve. Un pago mal anotado no
     * puede dejar un producto restado para siempre.
     */
    await sincronizarSalidasDeFactura(tx, pago.invoiceId);

    return { ok: true };
  });
}

/* ------------------------------------------------------------------ *
 * Cierre del día
 * ------------------------------------------------------------------ */

export async function cierreDelDia(clave: string, medicoId: string | null = null) {
  const { desde } = rangoDelPeriodo(clave, 'dia');
  const deQuien = await medicoDelCierre(medicoId);
  return prisma.cashClose.findFirst({
    where: { closeDate: desde, ...(deQuien ? { professionalId: deQuien } : {}) },
    include: { closedBy: { select: { fullName: true } } },
  });
}

export function listarCierres(take = 30, medicoId: string | null = null) {
  return prisma.cashClose.findMany({
    where: medicoId ? { professionalId: medicoId } : {},
    include: {
      closedBy: { select: { fullName: true } },
      professional: { select: { slug: true, label: true, color: true } },
    },
    orderBy: { closeDate: 'desc' },
    take,
  });
}

/**
 * Cierra un día.
 *
 * Congela lo que dice el sistema en ese momento junto a lo que se contó. Si
 * mañana alguien corrige un pago viejo, el cierre sigue diciendo lo que se
 * contó ese día: es justamente lo que permite encontrar dónde se torció.
 */
export async function cerrarDia(
  clave: string,
  countedCash: number,
  notes: string | null,
  usuarioId?: string,
  medicoId: string | null = null,
) {
  const { desde, hasta } = rangoDelPeriodo(clave, 'dia');
  /* Cada médico cierra su caja: sin médico, la del de por defecto. */
  const deQuien = await medicoDelCierre(medicoId);

  const yaCerrado = await prisma.cashClose.findFirst({
    where: { closeDate: desde, ...(deQuien ? { professionalId: deQuien } : {}) },
  });
  if (yaCerrado) {
    throw HttpError.conflict('Ese día ya fue cerrado. Para rehacerlo hay que reabrirlo primero.');
  }

  const hoy = parseZonedDateTime(
    toZonedDateKey(new Date(), env.CLINIC_TIMEZONE),
    '00:00',
    env.CLINIC_TIMEZONE,
  );
  if (desde > hoy) {
    throw HttpError.badRequest('No se puede cerrar un día que todavía no ha pasado.');
  }

  const resumen = await resumenCaja(desde, hasta, deQuien);
  const esperadoEfectivo = resumen.cobradoPorMedio.EFECTIVO;

  return prisma.cashClose.create({
    data: {
      closeDate: desde,
      expectedCash: esperadoEfectivo,
      expectedOther: resumen.cobrado - esperadoEfectivo,
      expectedTotal: resumen.cobrado,
      countedCash,
      difference: countedCash - esperadoEfectivo,
      invoiceCount: resumen.documentos,
      invoicedTotal: resumen.facturado,
      notes: notes || null,
      closedById: usuarioId ?? null,
      professionalId: deQuien,
    },
    include: { closedBy: { select: { fullName: true } } },
  });
}

/**
 * Reabre un día cerrado. Solo el administrador.
 *
 * Existe porque cerrar con un dato mal metido pasa, y dejar el error grabado
 * para siempre no ayuda a nadie. Borrar el cierre y rehacerlo deja constancia
 * de quién lo rehizo y cuándo.
 */
export async function reabrirDia(clave: string, medicoId: string | null = null) {
  const { desde } = rangoDelPeriodo(clave, 'dia');
  const deQuien = await medicoDelCierre(medicoId);
  const cierre = await prisma.cashClose.findFirst({
    where: { closeDate: desde, ...(deQuien ? { professionalId: deQuien } : {}) },
  });
  if (!cierre) throw HttpError.notFound('Ese día no está cerrado.');

  await prisma.cashClose.delete({ where: { id: cierre.id } });
  return { ok: true };
}
