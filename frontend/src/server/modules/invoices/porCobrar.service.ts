import { DocumentStatus, DocumentType, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { toZonedDateKey } from '../../lib/datetime';
import { condicionPorNumero } from '../../lib/numeroDeDocumento';
import { variantesDeAcento } from '../../lib/acentos';
import { dondeFacturaDe } from '../caja/caja.service';

/**
 * Quién debe plata, cuánta, y desde cuándo.
 *
 * La lista de Facturación va por DOCUMENTO, que es lo correcto para buscar una
 * factura concreta pero inútil para cobrar: un paciente con tres facturas a
 * medias aparece tres veces y en ningún sitio dice cuánto debe en total. Aquí
 * el sujeto es el CLIENTE, que es a quien se le llama por teléfono.
 *
 * ── Qué cuenta como deuda ────────────────────────────────────────────────
 *
 * Solo las FACTURAS emitidas con saldo. Una cotización no debe nada —no se ha
 * vendido— y una anulada tampoco, aunque tuviera saldo cuando se anuló.
 *
 * ── Cómo se agrupan ──────────────────────────────────────────────────────
 *
 * Por paciente cuando la factura quedó ligada a una historia, y por nombre
 * cuando no. Al mostrador llega gente a comprar un producto sin ser paciente,
 * y esa deuda también hay que cobrarla. Agrupar solo por paciente las dejaría
 * fuera de la lista; agrupar solo por nombre juntaría a dos homónimos en una
 * sola fila con una deuda que no es de ninguno de los dos.
 */

export interface FacturaPendiente {
  id: string;
  numero: string;
  issueDate: Date;
  total: number;
  /** Lo cobrado hasta ahora. */
  deposit: number;
  /** Lo que falta. */
  balance: number;
  /** Días desde que se emitió. Es lo que convierte «debe» en «debe hace rato». */
  dias: number;
}

export interface ClienteQueDebe {
  /** Estable entre recargas: el id del paciente, o el nombre normalizado. */
  clave: string;
  nombre: string;
  patientId: string | null;
  documento: string | null;
  telefono: string | null;
  /** La suma de los saldos. Es el número por el que se llama. */
  debe: number;
  facturas: FacturaPendiente[];
  /** Del documento más viejo sin saldar. Es la señal de deuda que se enquista. */
  diasDelMasViejo: number;
  /** Del más reciente. Es por donde se ordena la lista. */
  diasDelMasNuevo: number;
}

/** Para agrupar a quien no es paciente: sin tildes, sin dobles espacios, en minúscula. */
function llaveDeNombre(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Los días de mora se cuentan restando DÍAS, no instantes.
 *
 * Aquí se restaban los milisegundos de `issueDate` a los de `new Date()` y se
 * dividía por un día, que es mezclar los dos convenios de fecha del proyecto:
 * `issueDate` es una fecha SIN hora guardada a medianoche UTC, y «ahora» es un
 * instante real que hay que leer en la zona de la clínica. A las 19:00 de Pasto
 * empieza el día UTC siguiente, así que una factura emitida HOY ya daba 1 y la
 * lista de cobro decía «hace 1 día» de algo facturado esa misma tarde.
 *
 * Las dos claves llegan ya en el convenio que le toca a cada una, y como las dos
 * se reconstruyen a medianoche UTC la resta es un múltiplo exacto del día.
 */
function diasEntreClaves(desde: string, hasta: string): number {
  const aMedianocheUtc = (clave: string) => {
    const [anio, mes, dia] = clave.split('-').map(Number);
    return Date.UTC(anio, mes - 1, dia);
  };
  return Math.max(0, Math.round((aMedianocheUtc(hasta) - aMedianocheUtc(desde)) / 86_400_000));
}

/**
 * Busca palabra por palabra y con las tildes puestas o quitadas.
 *
 * Dos cosas que parecen una. La primera: se exigen TODAS las palabras, así que
 * «andres gomez» no devuelve a todos los (nombre) del centro. La segunda:
 * `ILIKE` de Postgres ignora las mayúsculas pero NO las tildes, así que buscar
 * «andres» no encontraba «(nombre) Gómez» — y en el mostrador nadie escribe con
 * tildes. `variantesDeAcento` prueba las combinaciones.
 *
 * La cédula y el teléfono se comparan tal cual: ahí no hay tildes que valgan.
 */
function condicionDeBusqueda(q: string): Prisma.InvoiceWhereInput[] {
  return q
    .split(/\s+/)
    .filter(Boolean)
    .map((palabra) => ({
      OR: [
        ...variantesDeAcento(palabra).map((v) => ({
          clientName: { contains: v, mode: 'insensitive' as const },
        })),
        { clientDocument: { contains: palabra } },
        { clientPhone: { contains: palabra } },
        ...condicionPorNumero(palabra),
      ],
    }));
}

export interface ConsultaPorCobrar {
  /** Nombre, cédula, teléfono o número de factura. */
  q?: string;
  /** La cartera de un médico (23/12). Sin él, la de los dos. */
  medicoId?: string | null;
}

export async function clientesQueDeben(consulta: ConsultaPorCobrar = {}): Promise<{
  items: ClienteQueDebe[];
  /** Lo que el centro tiene por cobrar en total. */
  debenEnTotal: number;
  clientes: number;
}> {
  const q = consulta.q?.trim();

  const facturas = await prisma.invoice.findMany({
    where: {
      type: DocumentType.FACTURA,
      status: DocumentStatus.EMITIDA,
      // `balance` lo mantiene al día el servicio de caja con cada pago; se filtra
      // en la base para no traerse las pagadas y descartarlas aquí.
      balance: { gt: 0 },
      AND: [...(q ? [condicionDeBusqueda(q)].flat() : []), await dondeFacturaDe(consulta.medicoId ?? null)],
    },
    select: {
      id: true,
      number: true,
      series: true,
      issueDate: true,
      total: true,
      deposit: true,
      balance: true,
      patientId: true,
      clientName: true,
      clientDocument: true,
      clientPhone: true,
    },
    // De la más nueva a la más vieja: dentro de cada cliente, la última
    // factura es la que se acaba de emitir y la que se va a mirar primero.
    orderBy: [{ issueDate: 'desc' }, { number: 'desc' }],
  });

  // Hoy, en el calendario de la clínica: es el día que el cobrador tiene en la
  // cabeza cuando lee «hace 3 días», no el día UTC del servidor.
  const claveDeHoy = toZonedDateKey(new Date(), env.CLINIC_TIMEZONE);
  const porCliente = new Map<string, ClienteQueDebe>();

  for (const factura of facturas) {
    const clave = factura.patientId ?? `nombre:${llaveDeNombre(factura.clientName)}`;

    let cliente = porCliente.get(clave);
    if (!cliente) {
      cliente = {
        clave,
        nombre: factura.clientName,
        patientId: factura.patientId,
        documento: factura.clientDocument,
        telefono: factura.clientPhone,
        debe: 0,
        facturas: [],
        diasDelMasViejo: 0,
        diasDelMasNuevo: Number.MAX_SAFE_INTEGER,
      };
      porCliente.set(clave, cliente);
    }

    // `issueDate` se lee en UTC porque es su convenio: ahí se guardó.
    const claveDeEmision = factura.issueDate.toISOString().slice(0, 10);
    const dias = diasEntreClaves(claveDeEmision, claveDeHoy);

    cliente.debe += factura.balance;
    cliente.diasDelMasViejo = Math.max(cliente.diasDelMasViejo, dias);
    cliente.diasDelMasNuevo = Math.min(cliente.diasDelMasNuevo, dias);
    cliente.facturas.push({
      id: factura.id,
      numero: `${factura.series}-${String(factura.number).padStart(4, '0')}`,
      issueDate: factura.issueDate,
      total: factura.total,
      deposit: factura.deposit,
      balance: factura.balance,
      dias,
    });

    /**
     * Los datos de contacto salen de la factura MÁS RECIENTE que los tenga.
     *
     * Las facturas guardan el teléfono congelado del día que se emitieron, y
     * para llamar sirve el último que dejó, no el de hace ocho meses. Como las
     * facturas vienen de la más nueva a la más vieja, solo se rellena lo que
     * siga vacío: la primera que traiga el dato es justamente la más reciente.
     */
    if (!cliente.telefono && factura.clientPhone) cliente.telefono = factura.clientPhone;
    if (!cliente.documento && factura.clientDocument) {
      cliente.documento = factura.clientDocument;
    }
  }

  /**
   * Primero el último registro.
   *
   * Aquí había un orden por antigüedad —lo más viejo arriba— con la idea de
   * perseguir la deuda que se enquista. En el mostrador resultó ser lo
   * contrario de lo que hace falta: se factura, se cobra un abono y hay que
   * volver a esa misma factura un minuto después, y salía enterrada debajo de
   * deudas de hace tres meses.
   *
   * La antigüedad no se pierde: cada fila sigue diciendo cuántos días lleva
   * debiendo y las de más de 30 días siguen marcadas.
   */
  const items = [...porCliente.values()].sort(
    (a, b) => a.diasDelMasNuevo - b.diasDelMasNuevo || b.debe - a.debe,
  );

  return {
    items,
    debenEnTotal: items.reduce((suma, cliente) => suma + cliente.debe, 0),
    clientes: items.length,
  };
}
