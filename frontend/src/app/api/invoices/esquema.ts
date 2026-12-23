import { DocumentStatus, DocumentType, PaymentMethod } from '@prisma/client';
import { z } from 'zod';
import { claveFechaSchema, fechaDesdeClave } from '@/server/lib/fechaDia';

/**
 * El dinero se valida como ENTERO de pesos.
 *
 * No hay centavos en el talonario y no los va a haber aquí: un `.5` colado en
 * el precio unitario se propagaría al subtotal, al total y al saldo, y el
 * papel dejaría de cuadrar con la pantalla.
 */
const pesos = z.number({ invalid_type_error: 'Debe ser un número' })
  .int('No se usan centavos')
  .min(0, 'No puede ser negativo')
  .max(999_999_999, 'Valor fuera de rango');

/** Reexportado para no romper lo que ya importa desde aquí. */
export { fechaDesdeClave };
export const claveFecha = claveFechaSchema;

export const lineaSchema = z.object({
  quantity: z.number().int().min(1, 'Mínimo 1').max(9_999),
  description: z.string().trim().min(1, 'Escribe el concepto').max(240),
  unitPrice: pesos,
  /**
   * El producto del inventario, cuando la línea se eligió del catálogo.
   *
   * Es lo que permite descontar la venta al cobrar la factura. Va aparte de la
   * descripción porque la descripción es texto libre y editable: buscar el
   * producto por su nombre significaría descontar el equivocado el día que
   * alguien corrija una tilde o que dos productos se llamen parecido.
   */
  productId: z.string().trim().min(1).nullish(),
});

export const documentoSchema = z.object({
  type: z.nativeEnum(DocumentType).default(DocumentType.FACTURA),
  issueDate: claveFecha,
  patientId: z.string().trim().min(1).nullish(),
  clientName: z.string().trim().min(2, 'Escribe el nombre del cliente').max(160),
  clientDocument: z.string().trim().max(40).nullish(),
  clientPhone: z.string().trim().max(40).nullish(),
  items: z.array(lineaSchema).min(1, 'Agrega al menos un concepto').max(40),
  discount: pesos.default(0),
  deposit: pesos.default(0),
  /**
   * Cómo se pagó ese abono inicial.
   *
   * Antes no existía y el abono al emitir se guardaba SIEMPRE como efectivo.
   * Si el paciente pagaba por transferencia, el cierre del día esperaba ese
   * dinero en el cajón y el conteo salía corto todas las veces, sin que nada
   * dijera por qué.
   */
  depositMethod: z.nativeEnum(PaymentMethod).default('EFECTIVO'),
  notes: z.string().trim().max(600).nullish(),

  /**
   * Firma en data URL.
   *
   * Se exige que sea exactamente un PNG en base64. No es paranoia de más: este
   * valor termina en el `src` de una etiqueta `<img>` de la factura impresa, y
   * aceptar cualquier cadena dejaría meter ahí un `data:text/html` con script
   * dentro. Además el tope de tamaño evita que alguien guarde la foto original
   * del celular —varios megabytes— dentro de cada documento.
   */
  signature: z
    .string()
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, 'La firma debe ser una imagen PNG')
    .max(600_000, 'La firma es demasiado pesada')
    .nullish(),
  signedBy: z.string().trim().max(120).nullish(),
  /** El médico del documento (su slug): cada uno factura con su numeración (23/12). */
  medico: z.string().trim().min(1).max(40).optional(),
});

export const listadoSchema = z.object({
  q: z.string().trim().min(1).optional(),
  type: z.nativeEnum(DocumentType).optional(),
  status: z.nativeEnum(DocumentStatus).optional(),
  desde: claveFecha.optional(),
  hasta: claveFecha.optional(),
  /**
   * Qué tanto abarca el listado y el resumen que lo acompaña.
   *
   * `todo` es lo histórico y existe por una razón concreta: con el periodo
   * puesto en «mes», buscar una factura de marzo no devolvería nada y parecería
   * que la factura se perdió. Es la escotilla de salida del filtro.
   *
   * `desde`/`hasta` sueltos siguen funcionando y mandan sobre el periodo, para
   * no romper lo que ya los usaba.
   */
  periodo: z.enum(['dia', 'semana', 'mes', 'todo']).default('mes'),
  /** Día de referencia del periodo. Por defecto, hoy en la clínica. */
  fecha: claveFecha.optional(),
  take: z.coerce.number().int().min(1).max(200).default(40),
  skip: z.coerce.number().int().min(0).default(0),
});

export const estadoSchema = z.object({
  accion: z.enum(['pagar', 'anular', 'reabrir']),
  /** Cobrar el saldo exige decir cómo entró la plata; el resto no lo usa. */
  method: z.nativeEnum(PaymentMethod).default(PaymentMethod.EFECTIVO),
});
