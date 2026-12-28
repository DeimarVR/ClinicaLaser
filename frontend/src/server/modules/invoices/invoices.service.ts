import { DocumentStatus, DocumentType, PaymentMethod, Prisma } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { HttpError } from '../../lib/httpError';
import { medicoPorId, type Medico } from '@/server/modules/medicos/medicos.service';
import { parseZonedDateTime, toZonedDateKey } from '../../lib/datetime';
import { condicionPorNumero } from '../../lib/numeroDeDocumento';
import { variantesDeAcento } from '../../lib/acentos';
import * as caja from '../caja/caja.service';
import { sincronizarSalidasDeFactura } from '../inventario/ventasFacturadas';

/**
 * Facturación: facturas y cotizaciones.
 *
 * Reproduce el talonario de papel del centro. El dinero va en PESOS ENTEROS,
 * nunca decimales: aquí no se factura con centavos y un flotante acumula
 * errores de redondeo que terminan descuadrando el total contra el papel.
 */

export interface LineaEntrada {
  quantity: number;
  description: string;
  unitPrice: number;
  /**
   * Qué producto del inventario es, cuando se eligió del catálogo.
   *
   * Es lo que hace que cobrar la factura descuente del estante. Nulo en un
   * tratamiento o en un concepto escrito a mano, que no salen de ningún sitio.
   */
  productId?: string | null;
}

export interface DocumentoEntrada {
  type: DocumentType;
  issueDate: Date;
  patientId?: string | null;
  clientName: string;
  clientDocument?: string | null;
  clientPhone?: string | null;
  items: LineaEntrada[];
  discount?: number;
  deposit?: number;
  /** Cómo se pagó el abono inicial. Solo cuenta al crear. */
  depositMethod?: PaymentMethod;
  notes?: string | null;
  signature?: string | null;
  signedBy?: string | null;
  /**
   * De qué médico es (23/12): cada uno lleva su numeración, su caja y su
   * cartera. Sin él, el de por defecto.
   */
  professionalId?: string | null;
}

/**
 * Calcula los totales en el servidor, siempre.
 *
 * El navegador también los muestra mientras se escribe, pero ese número es
 * solo para que la persona vea lo que va sumando. El que se guarda es este:
 * si el cálculo viviera únicamente en el cliente, bastaría con manipular la
 * petición para emitir una factura con un total que no corresponde a sus
 * líneas.
 */
export function calcularTotales(items: LineaEntrada[], discount = 0, deposit = 0) {
  const lineas = items.map((item, indice) => ({
    quantity: item.quantity,
    description: item.description.trim(),
    unitPrice: item.unitPrice,
    total: item.quantity * item.unitPrice,
    sortOrder: indice,
    productId: item.productId ?? null,
  }));

  const subtotal = lineas.reduce((suma, linea) => suma + linea.total, 0);
  const total = Math.max(0, subtotal - discount);
  const balance = Math.max(0, total - deposit);

  return { lineas, subtotal, total, balance };
}

/**
 * Toma el siguiente consecutivo, de forma atómica.
 *
 * Es un contador en la tabla `settings` que se incrementa con una sola
 * sentencia: dos peticiones simultáneas —cosa perfectamente posible con dos
 * personas facturando a la vez en el mostrador— no pueden llevarse el mismo
 * número.
 *
 * Se prefiere esto a "buscar el máximo y sumarle uno", que bajo concurrencia
 * sí puede repetir. Y entre los dos males, este deja HUECOS si una emisión
 * falla a medias, mientras que el otro deja DUPLICADOS. En numeración de
 * facturas un hueco se explica; dos facturas con el mismo número, no.
 */
/**
 * El contador de cada médico. El de por defecto sigue con el de siempre
 * (`invoice_counter`), para que su numeración no salte al separar.
 */
function claveDelContador(medico: Medico | null): string {
  return !medico || medico.isDefault ? 'invoice_counter' : `invoice_counter:${medico.slug}`;
}

async function siguienteNumero(tx: Prisma.TransactionClient, medico: Medico | null): Promise<number> {
  const clave = claveDelContador(medico);
  const filas = await tx.$queryRaw<Array<{ value: string }>>`
    INSERT INTO settings (key, value, "updatedAt")
    VALUES (${clave}, '1', now())
    ON CONFLICT (key) DO UPDATE
      SET value = (settings.value::int + 1)::text, "updatedAt" = now()
    RETURNING value
  `;

  const numero = Number.parseInt(filas[0]?.value ?? '', 10);
  if (!Number.isInteger(numero) || numero < 1) {
    throw HttpError.serviceUnavailable('No se pudo asignar el número del documento');
  }
  return numero;
}

/**
 * Cuándo entró el dinero del abono que se cobra al emitir.
 *
 * La fecha de la factura es un DÍA, y se guarda a medianoche UTC. Usarla tal
 * cual como hora del pago metía ese dinero en la caja del día ANTERIOR: las
 * 00:00 UTC del 13 son las 7 de la tarde del 12 en Pasto. El efecto en la
 * clínica era que el cierre del día nunca veía los abonos de las facturas
 * emitidas ese mismo día, y el cajón siempre salía con plata de más.
 *
 * Si la factura es de hoy, la hora del pago es AHORA, que es la verdad. Si va
 * fechada hacia atrás, se usa el mediodía de ese día: no se sabe la hora real,
 * pero el mediodía cae dentro del día correcto en cualquier zona.
 */
function momentoDelAbono(issueDate: Date): Date {
  const zona = env.CLINIC_TIMEZONE;
  const dia = issueDate.toISOString().slice(0, 10);
  const ahora = new Date();
  return toZonedDateKey(ahora, zona) === dia ? ahora : parseZonedDateTime(dia, '12:00', zona);
}

export async function crear(datos: DocumentoEntrada, createdById?: string) {
  if (datos.items.length === 0) {
    throw HttpError.unprocessable('El documento necesita al menos una línea');
  }

  const { lineas, subtotal, total, balance } = calcularTotales(
    datos.items,
    datos.discount ?? 0,
    datos.deposit ?? 0,
  );

  const abono = datos.deposit ?? 0;
  const cobraAlEmitir = abono > 0 && datos.type === DocumentType.FACTURA;
  const cobradoEn = momentoDelAbono(datos.issueDate);
  const medico = await medicoPorId(datos.professionalId ?? null);

  return prisma.$transaction(async (tx) => {
    /**
     * Emitir una factura con abono también mete plata en la caja de ese día,
     * así que respeta el cierre igual que un abono suelto. Sin esto quedaba la
     * puerta de atrás: bastaba con fechar la factura en un día ya cerrado.
     *
     * Emitir SIN abono no toca dinero y se permite: la fecha de la factura es
     * un dato de venta, no de caja.
     */
    if (cobraAlEmitir) await caja.exigirDiaAbierto(cobradoEn, tx, medico?.id ?? null);

    const number = await siguienteNumero(tx, medico);

    const documento = await tx.invoice.create({
      data: {
        number,
        series: medico?.invoiceSeries ?? 'CL',
        professionalId: medico?.id ?? null,
        type: datos.type,
        issueDate: datos.issueDate,
        patientId: datos.patientId ?? null,
        // Los datos del cliente se congelan aquí: si el paciente cambia de
        // teléfono mañana, un documento ya emitido no puede cambiar solo.
        clientName: datos.clientName.trim(),
        clientDocument: datos.clientDocument?.trim() || null,
        clientPhone: datos.clientPhone?.trim() || null,
        subtotal,
        discount: datos.discount ?? 0,
        total,
        deposit: abono,
        balance,
        notes: datos.notes?.trim() || null,
        signature: datos.signature ?? null,
        signedBy: datos.signedBy?.trim() || null,
        createdById: createdById ?? null,
        items: { create: lineas },
        /**
         * El abono que se cobra al emitir también es plata que entró, así que
         * nace como pago. Sin esto, el cierre del día no vería el dinero de
         * las facturas nuevas —solo el de los saldos cobrados después— y
         * cuadraría siempre por debajo.
         *
         * Solo para facturas: una cotización no cobra nada.
         */
        ...(cobraAlEmitir
          ? {
              payments: {
                create: {
                  amount: abono,
                  method: datos.depositMethod ?? PaymentMethod.EFECTIVO,
                  paidAt: cobradoEn,
                  notes: 'Abono al emitir',
                  createdById: createdById ?? null,
                },
              },
            }
          : {}),
      },
      include: { items: { orderBy: { sortOrder: 'asc' } } },
    });

    /**
     * Si nació cobrada —con abono—, lo que se vendió ya salió del estante.
     * Emitida sin abono no descuenta nada: eso lo decide la propia función
     * mirando la factura, aquí solo se le avisa de que cambió.
     */
    await sincronizarSalidasDeFactura(tx, documento.id, createdById);

    return documento;
  });
}

export async function actualizar(id: string, datos: DocumentoEntrada) {
  const existente = await prisma.invoice.findUnique({ where: { id } });
  if (!existente) throw HttpError.notFound('Documento no encontrado');

  if (existente.status === DocumentStatus.ANULADA) {
    throw HttpError.unprocessable('Un documento anulado no se puede editar');
  }

  /**
   * Al editar, el abono NO se toma del formulario: se recalcula sumando los
   * pagos registrados.
   *
   * Antes se escribía `deposit` con lo que viniera del formulario y las filas
   * de pago se quedaban como estaban. Bastaba con abrir una factura con un
   * abono de 5.000 y guardar poniendo 20.000 para que el documento dijera que
   * se pagaron 20.000 mientras en Caja seguían apareciendo 5.000. La factura
   * mentía, y el descuadre no tenía ningún rastro que seguir.
   *
   * El abono es una consecuencia de los pagos, nunca un dato que se escriba a
   * mano. Para cobrar más está el bloque de pagos de la factura.
   */
  const { _sum } = await prisma.payment.aggregate({
    where: { invoiceId: id },
    _sum: { amount: true },
  });
  const cobrado = _sum.amount ?? 0;

  const { lineas, subtotal, total } = calcularTotales(datos.items, datos.discount ?? 0, cobrado);
  const saldo = Math.max(0, total - cobrado);

  // Las líneas se reemplazan por completo: es más simple y más seguro que
  // intentar casar cuáles cambiaron, y el número del documento no se toca.
  return prisma.$transaction(async (tx) => {
    await tx.invoiceItem.deleteMany({ where: { invoiceId: id } });

    const documento = await tx.invoice.update({
      where: { id },
      data: {
        type: datos.type,
        issueDate: datos.issueDate,
        patientId: datos.patientId ?? null,
        clientName: datos.clientName.trim(),
        clientDocument: datos.clientDocument?.trim() || null,
        clientPhone: datos.clientPhone?.trim() || null,
        subtotal,
        discount: datos.discount ?? 0,
        total,
        deposit: cobrado,
        balance: saldo,
        // El estado también sale del saldo: editar las líneas puede dejar una
        // factura pagada con saldo vivo, o al revés.
        status: saldo === 0 ? DocumentStatus.PAGADA : DocumentStatus.EMITIDA,
        notes: datos.notes?.trim() || null,
        signature: datos.signature ?? null,
        signedBy: datos.signedBy?.trim() || null,
        items: { create: lineas },
      },
      include: { items: { orderBy: { sortOrder: 'asc' } } },
    });

    /**
     * Cambiar las líneas de una factura ya cobrada cambia lo que se vendió:
     * quitar el minoxidil tiene que devolverlo al estante, y añadir otro tiene
     * que sacarlo. Sin esto, editar una factura dejaba el inventario contando
     * lo que decía la versión anterior.
     */
    await sincronizarSalidasDeFactura(tx, documento.id);

    return documento;
  });
}

/**
 * Anular, nunca borrar.
 *
 * Una numeración con huecos sin explicación es un problema contable. El
 * documento anulado se conserva, marcado, para que el consecutivo siga
 * teniendo sentido cuando alguien lo revise.
 */
export async function anular(id: string) {
  return prisma.$transaction(async (tx) => {
    const documento = await tx.invoice.update({
      where: { id },
      data: { status: DocumentStatus.ANULADA },
    });

    /**
     * Un documento sin efecto no vendió nada: lo que se le había descontado al
     * inventario vuelve al estante. Si el producto de verdad no volvió —se lo
     * llevaron igual—, eso se anota como una salida a mano, que es lo que es.
     */
    await sincronizarSalidasDeFactura(tx, id);

    return documento;
  });
}

/**
 * Marcar pagada NO es una etiqueta: es cobrar el saldo que falta.
 *
 * Antes escribía `deposit = total`, `balance = 0` y el estado PAGADA de un
 * plumazo, sin crear ningún pago. Eso rompía dos cosas a la vez. Una factura de
 * 40.000 con un abono de 2.000 quedaba marcada como pagada —y el abono
 * reescrito a 40.000, así que ni siquiera quedaba rastro de cuánto se había
 * cobrado de verdad—. Y como no nacía ningún `Payment`, esos 38.000 no
 * aparecían en el cierre del día: la caja cuadraba por debajo y nadie sabía por
 * qué.
 *
 * Ahora registra un pago por el saldo pendiente, con su método, y el estado
 * sale del saldo como en cualquier otro cobro. Si no falta nada por cobrar, no
 * hay nada que hacer.
 */
export async function marcarPagada(id: string, method: PaymentMethod, usuarioId?: string) {
  const documento = await prisma.invoice.findUnique({
    where: { id },
    select: { id: true, type: true, status: true, total: true, deposit: true },
  });
  if (!documento) throw HttpError.notFound('Documento no encontrado');

  if (documento.type !== DocumentType.FACTURA) {
    throw HttpError.unprocessable('Una cotización no se cobra. Conviértela en factura antes.');
  }
  if (documento.status === DocumentStatus.ANULADA) {
    throw HttpError.unprocessable('Esa factura está anulada.');
  }

  const pendiente = documento.total - documento.deposit;
  if (pendiente <= 0) {
    throw HttpError.unprocessable('Esa factura ya está pagada por completo.');
  }

  await caja.registrarPago(
    id,
    { amount: pendiente, method, paidAt: new Date(), notes: 'Cobro del saldo pendiente' },
    usuarioId,
  );

  return prisma.invoice.findUniqueOrThrow({ where: { id } });
}

/* -------------------------------------------------------------------------
 * Consultas
 * ---------------------------------------------------------------------- */

export interface FiltroListado {
  q?: string;
  type?: DocumentType;
  status?: DocumentStatus;
  desde?: Date;
  hasta?: Date;
  take: number;
  skip: number;
  /** Solo las de un médico (el selector del panel). Sin él, las de todos. */
  medicoId?: string | null;
}

/*
 * Los comodines de LIKE se escapan a mano. Prisma pasa el valor como parámetro
 * —no hay inyección posible— pero arma el patrón como `'%' || $1 || '%'`, así
 * que un `%` DENTRO del texto sigue siendo un comodín y devuelve el talonario
 * entero. Es el mismo escape que lleva la búsqueda de pacientes.
 */
const literal = (texto: string) => texto.replace(/[\\%_]/g, (caracter) => `\\${caracter}`);

/**
 * La búsqueda por nombre de cliente va PALABRA POR PALABRA.
 *
 * Era un `contains` del texto entero, y eso fallaba en el caso más corriente de
 * todos: la factura está a nombre de «juan david moncayo muñoz» y quien busca
 * escribe «(nombre) (nombre)», que es como se llama a la gente. Como «juan moncayo»
 * no aparece seguido en esa cadena, la pantalla contestaba «No hay documentos
 * con esos filtros» y parecía que la factura no existía.
 *
 * Donde más dolía era con el asistente: pedirle «descuéntale 20.000 a (nombre)
 * (nombre)» acababa en una lista vacía, con el aviso del abono encima diciendo
 * que abrieras una factura que no salía por ninguna parte.
 *
 * Se exigen TODAS las palabras, así que «juan moncayo» no devuelve a todos los
 * (nombre) del talonario, pero sí a cualquier (nombre) …(nombre)…, estén los apellidos
 * donde estén. La búsqueda de pacientes y la de Por cobrar ya se arreglaron
 * así; esta se quedó atrás, y era la que usaba el asistente.
 *
 * Y con las tildes puestas o quitadas, por lo mismo que en Por cobrar: el
 * `ILIKE` de Postgres ignora las mayúsculas pero NO los acentos, y en el
 * mostrador nadie escribe «(nombre)» con la eñe cuando va con prisa.
 */
function porNombreDelCliente(q: string): Prisma.InvoiceWhereInput {
  const palabras = q.split(/\s+/).filter((palabra) => palabra.length > 0);
  const deUna = (palabra: string): Prisma.InvoiceWhereInput => ({
    OR: variantesDeAcento(palabra).map((v) => ({
      clientName: { contains: literal(v), mode: 'insensitive' as const },
    })),
  });

  if (palabras.length <= 1) return deUna(q.trim() || q);
  return { AND: palabras.map(deUna) };
}

export async function listar(filtro: FiltroListado) {
  const deEseMedico = await caja.dondeFacturaDe(filtro.medicoId ?? null);
  const where: Prisma.InvoiceWhereInput = {
    ...(filtro.medicoId ? { AND: [deEseMedico] } : {}),
    ...(filtro.type ? { type: filtro.type } : {}),
    ...(filtro.status ? { status: filtro.status } : {}),
    ...(filtro.desde || filtro.hasta
      ? {
          issueDate: {
            ...(filtro.desde ? { gte: filtro.desde } : {}),
            ...(filtro.hasta ? { lte: filtro.hasta } : {}),
          },
        }
      : {}),
    ...(filtro.q
      ? {
          OR: [
            porNombreDelCliente(filtro.q),
            { clientDocument: { contains: literal(filtro.q) } },
            { clientPhone: { contains: literal(filtro.q) } },
            // Solo si cabe en la columna: un teléfono también son puros
            // dígitos, y mandarlo como número hacía reventar la consulta.
            ...condicionPorNumero(filtro.q),
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.invoice.findMany({
      where,
      // La firma NO se incluye en el listado a propósito: son decenas de
      // kilobytes por documento que nadie va a mirar en una tabla.
      omit: { signature: true },
      include: {
        items: { orderBy: { sortOrder: 'asc' } },
        patient: { select: { id: true, fullName: true } },
        professional: { select: { id: true, slug: true, label: true, color: true } },
        /**
         * Los abonos, para poder decir CÓMO se pagó cada factura sin abrirla.
         *
         * Van con `select` y no con `include`: las dos firmas del cobro son
         * decenas de kilobytes cada una y en una tabla de 40 documentos eso son
         * varios megabytes que nadie mira. Aquí solo hace falta el medio y la
         * fecha; lo demás se ve en el detalle.
         */
        payments: {
          select: { id: true, amount: true, method: true, paidAt: true },
          orderBy: { paidAt: 'asc' },
        },
      },
      orderBy: [{ issueDate: 'desc' }, { number: 'desc' }],
      take: filtro.take,
      skip: filtro.skip,
    }),
    prisma.invoice.count({ where }),
  ]);

  return { items, total, take: filtro.take, skip: filtro.skip };
}

export async function obtener(id: string) {
  const documento = await prisma.invoice.findUnique({
    where: { id },
    include: {
      items: { orderBy: { sortOrder: 'asc' } },
      patient: { select: { id: true, fullName: true, documentId: true, phone: true } },
      createdBy: { select: { id: true, fullName: true } },
      professional: {
        select: {
          specialty: true,
          isDefault: true,
          billingName: true,
          billingDocument: true,
          billingAddress: true,
          billingPhone: true,
          billingEmail: true,
          whatsappNumber: true,
        },
      },
      payments: {
        orderBy: { paidAt: 'asc' },
        include: { createdBy: { select: { fullName: true } } },
      },
    },
  });

  if (!documento) throw HttpError.notFound('Documento no encontrado');
  return documento;
}

/**
 * El resumen de la cabecera del listado lo calcula `caja.resumenCaja`.
 *
 * Aquí vivía una segunda versión que sumaba lo facturado por su cuenta. Se
 * quitó a propósito: mantener dos funciones calculando «lo del mes» es como se
 * termina con Caja y Facturación mostrando cifras distintas del mismo mes sin
 * que ninguna de las dos parezca equivocada. Además la de aquí medía el rango
 * en UTC y la de Caja en hora de Pasto, así que en algún día del mes
 * discrepaban de verdad.
 */

/**
 * Deshace un "pagada" marcado por error.
 *
 * Vuelve a EMITIDA y deja el abono en cero, que es el estado desde el que se
 * puede corregir. Un documento ANULADO no se reabre: para eso se emite uno
 * nuevo, que es como funciona el papel.
 */
export async function reabrir(id: string) {
  const documento = await prisma.invoice.findUnique({ where: { id } });
  if (!documento) throw HttpError.notFound('Documento no encontrado');

  if (documento.status === DocumentStatus.ANULADA) {
    throw HttpError.unprocessable('Un documento anulado no se reabre: emite uno nuevo');
  }

  /**
   * Recalcular desde los pagos, no poner el cobrado a cero.
   *
   * Ponerlo a cero borraba de un plumazo abonos que sí habían entrado: la
   * factura volvía a deber el total mientras los `Payment` seguían ahí, y el
   * cierre del día contaba una plata que el documento decía no haber recibido.
   * Lo cobrado es la suma de los pagos; si hay que deshacer uno, se quita ese
   * pago, que es un hecho con fecha y método.
   */
  const { _sum } = await prisma.payment.aggregate({
    where: { invoiceId: id },
    _sum: { amount: true },
  });
  const cobrado = _sum.amount ?? 0;

  return prisma.$transaction(async (tx) => {
    const reabierto = await tx.invoice.update({
      where: { id },
      data: {
        status: DocumentStatus.EMITIDA,
        deposit: cobrado,
        balance: Math.max(0, documento.total - cobrado),
      },
    });

    // Reabrir no cambia lo cobrado, así que normalmente no mueve nada; se
    // llama igual porque el estado sí cambió y quien decide es la función.
    await sincronizarSalidasDeFactura(tx, id);

    return reabierto;
  });
}
