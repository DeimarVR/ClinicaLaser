/**
 * Todo lo del talonario impreso, en un solo archivo.
 *
 * ⚠️ REVISAR CONTRA EL TALONARIO DE PAPEL antes de imprimir en serie. Estos
 * textos se transcribieron de la foto de la factura; cualquier tilde, coma o
 * número que no cuadre se corrige AQUÍ y queda corregido en toda la app.
 *
 * ⚠️ PENDIENTE CONTABLE: falta confirmar con el contador si el centro está
 * obligado a facturar electrónicamente ante la DIAN. Si lo está, este
 * documento NO reemplaza la factura electrónica: sirve como control interno y
 * como comprobante de caja, y el título se puede cambiar en `TITULOS`.
 */

import { telefonoLocal } from './format';

export const MEMBRETE = {
  nombre: 'CLINILASER',
  /** PENDIENTE: eslogan que use la clínica en su talonario. */
  eslogan: 'Rehabilitación e implante capilar',
  /** PENDIENTE: NIT tal como figura en su RUT o talonario. */
  nit: 'NIT por confirmar',
  direccion: 'Carrera 35 # 17-68, tercer piso',
  /** PENDIENTE: correo oficial de la clínica. */
  correo: '',
  telefono: '3189079443',
  redes: '@clinilaser_capilarpasto',
  /**
   * La lista de servicios del encabezado, en dos o tres líneas.
   * PENDIENTE: confirmar con la clínica los servicios reales.
   */
  servicios: [
    'Rehabilitación capilar · Implante capilar',
    'Tecnología láser · Terapias capilares',
  ],
  /**
   * El texto legal del pie. PENDIENTE: confirmarlo con la clínica y su
   * contador; es el texto común de las facturas cambiarias en Colombia.
   */
  notaLegal:
    'ESTA FACTURA SE ASIMILA EN TODOS SUS EFECTOS LEGALES A UNA LETRA DE CAMBIO, ' +
    'DESPUES DE LA FECHA DE VENCIMIENTO DE LA FACTURA CAMBIARIA COMENZARAN INTERESES ' +
    'DE MORA A LA TASA MAXIMA LEGAL VIGENTE. ART. 774 DEL C.C.',
} as const;

/** Los datos del médico de la factura que hacen falta para su membrete. */
export interface MedicoDeLaFactura {
  specialty: string;
  isDefault: boolean;
  billingName: string | null;
  billingDocument: string | null;
  billingAddress: string | null;
  billingPhone: string | null;
  billingEmail: string | null;
  whatsappNumber: string | null;
}

export interface Membrete {
  nombre: string;
  /** Quien factura, cuando el médico tiene sus propios datos. */
  titular: string;
  eslogan: string;
  nit: string;
  direccion: string;
  correo: string;
  telefono: string;
  redes: string;
  servicios: readonly string[];
}

/**
 * EL MEMBRETE DE CADA MÉDICO (28/12). Cada uno factura por su cuenta: con sus
 * datos puestos (Configuración › Médicos), sus facturas salen con su nombre y
 * su NIT; sin ellos, con los del centro, como siempre.
 *
 * Las redes y la lista de servicios son de la consulta capilar: en las del
 * otro médico no van. Sin teléfono propio queda el del centro, que es por
 * donde hoy se contesta lo suyo.
 */
export function membreteDe(medico: MedicoDeLaFactura | null | undefined): Membrete {
  /* Con el nombre y sin el NIT salía su nombre con el NIT del centro (29/12): hasta tenerlo, todo lo del centro. */
  if (!medico || !medico.billingDocument?.trim()) return { ...MEMBRETE, titular: '' };
  const documento = medico.billingDocument?.trim() ?? '';
  return {
    nombre: MEMBRETE.nombre,
    titular: medico.billingName?.trim() ?? '',
    eslogan: medico.isDefault ? MEMBRETE.eslogan : medico.specialty,
    nit: documento ? (/^\d/.test(documento) ? `NIT ${documento}` : documento) : MEMBRETE.nit,
    direccion: medico.billingAddress?.trim() || MEMBRETE.direccion,
    correo: medico.billingEmail?.trim() || '',
    telefono: telefonoLocal(medico.billingPhone || medico.whatsappNumber || MEMBRETE.telefono),
    redes: medico.isDefault ? MEMBRETE.redes : '',
    servicios: medico.isDefault ? MEMBRETE.servicios : [medico.specialty],
  };
}

/**
 * El título que se imprime arriba del documento.
 *
 * Está aquí y no incrustado en la vista para poder cambiarlo en un solo sitio
 * el día que el contador diga qué corresponde ("CUENTA DE COBRO",
 * "COMPROBANTE DE VENTA", etc.).
 */
export const TITULOS = {
  FACTURA: 'FACTURA',
  COTIZACION: 'COTIZACIÓN',
} as const;

/**
 * Filas mínimas del cuadro de conceptos, en blanco si no hay tantas líneas.
 *
 * Son 10 y no más porque la hoja tiene que caber en una carta. Medido: con 12
 * filas el documento ocupa 255,2 mm y el área útil con márgenes de 12 mm es
 * 255,4 mm — dos décimas de margen, o sea que cualquier diferencia de fuente
 * entre navegadores lo parte en dos páginas. Con 10 quedan 15 mm de holgura.
 *
 * Una factura con más de 10 conceptos sí pasa a una segunda hoja, igual que
 * pasaría con el talonario de papel.
 */
export const FILAS_IMPRESAS = 10;

export type TipoDocumento = 'FACTURA' | 'COTIZACION';
export type EstadoDocumento = 'BORRADOR' | 'EMITIDA' | 'PAGADA' | 'ANULADA';

export interface LineaDocumento {
  id?: string;
  quantity: number;
  description: string;
  unitPrice: number;
  total?: number;
  /**
   * El producto del inventario, cuando la línea salió del catálogo.
   *
   * Nulo en tratamientos y en conceptos escritos a mano. Es lo que hace que
   * cobrar la factura descuente del estante.
   */
  productId?: string | null;
}

export type MetodoPago = 'EFECTIVO' | 'TRANSFERENCIA' | 'TARJETA' | 'OTRO';

export const METODOS_PAGO: Array<{ id: MetodoPago; etiqueta: string }> = [
  { id: 'EFECTIVO', etiqueta: 'Efectivo' },
  { id: 'TRANSFERENCIA', etiqueta: 'Transferencia' },
  { id: 'TARJETA', etiqueta: 'Tarjeta' },
  { id: 'OTRO', etiqueta: 'Otro' },
];

export function etiquetaMetodo(id: string): string {
  return METODOS_PAGO.find((metodo) => metodo.id === id)?.etiqueta ?? id;
}

/**
 * Cómo se pagó una factura, sin repetir medios.
 *
 * Una factura no tiene «un» método: puede haber entrado la mitad en efectivo y
 * la otra mitad por transferencia dos semanas después. Se devuelven todos, en
 * el orden en que entró el dinero, para que la columna diga la verdad en vez de
 * elegir uno y esconder el resto.
 *
 * Vacío significa que todavía no ha entrado nada, no que se pagara en efectivo.
 */
export function mediosDePago(pagos: PagoRecibido[] | undefined | null): MetodoPago[] {
  if (!pagos?.length) return [];
  return [...new Set(pagos.map((pago) => pago.method))];
}

/** El color de cada medio, para distinguirlos de un vistazo en la tabla. */
export const COLOR_METODO: Record<MetodoPago, string> = {
  EFECTIVO: 'bg-leaf-100 text-leaf-700',
  TRANSFERENCIA: 'bg-brand-50 text-brand-800',
  TARJETA: 'bg-accent-100 text-accent-700',
  OTRO: 'bg-line/60 text-ink/70',
};

export interface PagoRecibido {
  id: string;
  amount: number;
  method: MetodoPago;
  paidAt: string;
  /**
   * Opcionales porque el LISTADO trae los pagos recortados: allí solo hace
   * falta el medio para mostrarlo en la columna, y arrastrar las firmas de cada
   * abono por 40 documentos son varios megabytes por pantallazo. El detalle sí
   * los trae todos.
   */
  reference?: string | null;
  notes?: string | null;
  createdBy?: { fullName: string } | null;
  /**
   * Las dos firmas del cobro, en data URL (PNG).
   *
   * Pueden faltar: un abono que entró cuando el paciente no estaba se registra
   * igual y se marca como sin firmar, porque dejar la caja descuadrada
   * mientras alguien viene a firmar es peor.
   */
  patientSignature?: string | null;
  receivedSignature?: string | null;
  /** Quién recibió el dinero, copiado al cobrar. */
  receivedBy?: string | null;
}

export interface Documento {
  id: string;
  number: number;
  series: string;
  type: TipoDocumento;
  status: EstadoDocumento;
  issueDate: string;
  patientId: string | null;
  clientName: string;
  clientDocument: string | null;
  clientPhone: string | null;
  items: Array<LineaDocumento & { id: string; total: number; sortOrder: number }>;
  subtotal: number;
  discount: number;
  total: number;
  deposit: number;
  balance: number;
  notes: string | null;
  /**
   * PNG en data URL, congelado al emitir.
   *
   * Opcional en el tipo porque el LISTADO no la trae: son decenas de kilobytes
   * por documento. Solo el detalle (`GET /api/invoices/:id`) la incluye.
   */
  signature?: string | null;
  signedBy?: string | null;
  createdAt: string;
  patient?: { id: string; fullName: string } | null;
  createdBy?: { id: string; fullName: string } | null;
  /** De qué médico es, con sus datos para el membrete. Solo en el detalle. */
  professional?: MedicoDeLaFactura | null;
  /** Los abonos recibidos, del más viejo al más nuevo. Solo en el detalle. */
  payments?: PagoRecibido[];
}

const MES_CORTO = [
  'ene', 'feb', 'mar', 'abr', 'may', 'jun',
  'jul', 'ago', 'sep', 'oct', 'nov', 'dic',
] as const;

/**
 * «12 sep 2026», para las tablas.
 *
 * Sale de la clave de fecha y NO de `Intl` con la zona de la clínica: las
 * fechas de documento se guardan a medianoche UTC, y formatearlas en hora de
 * Pasto las corre al día anterior. Es el mismo error que ya obligó a que
 * `claveFecha` leyera en UTC.
 */
export function fechaCorta(clave: string): string {
  const [anio, mes, dia] = clave.split('-');
  return `${Number(dia)} ${MES_CORTO[Number(mes) - 1]} ${anio}`;
}

/** "CL-0001". Cuatro dígitos, como el talonario. */
export function numeroFormateado(doc: Pick<Documento, 'series' | 'number'>): string {
  return `${doc.series}-${String(doc.number).padStart(4, '0')}`;
}

/**
 * Pesos sin el símbolo, con puntos de miles: "1.250.000".
 *
 * En la factura la columna ya dice "$", repetirlo en cada celda ensucia.
 */
export function pesos(valor: number): string {
  return new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(valor);
}

/**
 * Reexportados desde `format.ts`.
 *
 * Vivían aquí, pero el control evolutivo necesita exactamente los mismos
 * ayudantes de fecha-sin-hora. Dos copias de esto es como se termina con una
 * pantalla mostrando el 30 y otra el 29.
 */
export {
  claveFecha,
  hoyEnClinica,
  partesFecha,
  fechaLarga,
  NOMBRES_MES,
  telefonoLocal,
} from './format';

/** Los mismos totales que calcula el servidor, para la vista previa en vivo. */
export function calcularTotales(items: LineaDocumento[], discount: number, deposit: number) {
  const subtotal = items.reduce((suma, item) => suma + item.quantity * item.unitPrice, 0);
  const total = Math.max(0, subtotal - discount);
  const balance = Math.max(0, total - deposit);
  return { subtotal, total, balance };
}

export const ETIQUETA_ESTADO: Record<EstadoDocumento, { texto: string; clase: string }> = {
  BORRADOR: { texto: 'Borrador', clase: 'bg-line/60 text-ink/70' },
  EMITIDA: { texto: 'Emitida', clase: 'bg-accent-100 text-accent-700' },
  PAGADA: { texto: 'Pagada', clase: 'bg-leaf-100 text-leaf-700' },
  ANULADA: { texto: 'Anulada', clase: 'bg-red-50 text-red-700' },
};
