import { SkinType } from '@prisma/client';
import { signoSchema } from '@/server/lib/signosVitales';
import { z } from 'zod';
import { env } from '@/server/config/env';
import { parseZonedDateTime } from '@/server/lib/datetime';
import { claveFechaSchema } from '@/server/lib/fechaDia';

/**
 * Esquema de la ficha facial.
 *
 * Vive aquí y no en `route.ts` porque Next solo admite exportaciones con
 * nombres conocidos en un archivo de ruta.
 *
 * Las fechas llegan como «AAAA-MM-DD» y se convierten con la zona de la
 * clínica, no con la del navegador: una ficha abierta desde un equipo con la
 * zona mal puesta no puede quedar fechada el día anterior.
 */

/* Que la fecha EXISTA: «2026-02-31» se corría al 3 de marzo sin avisar. */
const fecha = claveFechaSchema;

/** Igual que en la ficha capilar: solo PNG y con tope de tamaño. */
const firma = z
  .string()
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, 'La firma debe ser una imagen PNG')
  .max(600_000, 'La firma es demasiado pesada')
  .optional()
  .nullable();

const lineaSchema = z.object({
  id: z.string().optional(),
  sessionDate: fecha,
  sessionLabel: z.string().trim().max(40).optional().nullable(),
  serviceId: z.string().optional().nullable(),
  zones: z.array(z.string()).default([]),
  productId: z.string().optional().nullable(),
  productName: z.string().trim().max(120).optional().nullable(),
  lotNumber: z.string().trim().max(60).optional().nullable(),
  /**
   * Decimal a propósito: 1,5 ml de bioestimulador es una cantidad real y
   * redondearla sería falsear la historia clínica. Es la excepción a la regla
   * de enteros que rige el dinero.
   */
  quantity: z.coerce.number().min(0).optional().nullable(),
  quantityUnit: z.string().trim().max(12).optional().nullable(),
  technique: z.string().trim().max(300).optional().nullable(),
  findings: z.string().trim().max(1000).optional().nullable(),
  homeCare: z.string().trim().max(1000).optional().nullable(),
  /* Signos vitales de la sesión (5/11). Ver `@/lib/signosVitales`. */
  weightKg: signoSchema('weightKg'),
  heightCm: signoSchema('heightCm'),
  heartRate: signoSchema('heartRate'),
  bloodPressure: signoSchema('bloodPressure'),
  nextControl: fecha.optional().nullable().or(z.literal('')),
  nextControlTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida')
    .optional()
    .nullable()
    .or(z.literal('')),
  nextControlServiceId: z.string().optional().nullable(),
  professionalSignature: firma,
  patientSignature: firma,
});

export const fichaFacialSchema = z.object({
  patientId: z.string().min(1, 'Elige el paciente'),
  openedAt: fecha,
  patientName: z.string().trim().min(2, 'Falta el nombre del paciente'),
  patientDocument: z.string().trim().max(30).optional().nullable(),
  patientAge: z.coerce.number().int().min(0).max(120).optional().nullable(),
  patientPhone: z.string().trim().max(30).optional().nullable(),
  skinType: z.nativeEnum(SkinType).optional().nullable().or(z.literal('')),
  skinCondition: z.string().trim().max(120).optional().nullable(),
  concerns: z.array(z.string().trim().max(80)).default([]),
  allergies: z.string().trim().max(500).optional().nullable(),
  contraindications: z.string().trim().max(500).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  entries: z.array(lineaSchema).max(60).default([]),
  version: z.string().trim().max(40).nullish(),
  claveDeEnvio: z.string().trim().min(8).max(80).nullish(),
});

/**
 * Pasa lo que llegó por HTTP a lo que espera el servicio.
 *
 * Las fechas se convierten con la zona de la CLÍNICA y a mediodía: a mediodía
 * porque una fecha sin hora convertida a medianoche se corre al día anterior en
 * cuanto alguien la formatea en otra zona, y eso en una historia clínica es un
 * error que nadie detecta hasta que importa.
 */
export function aEntrada(datos: z.infer<typeof fichaFacialSchema>) {
  const zona = env.CLINIC_TIMEZONE;

  return {
    ...datos,
    skinType: datos.skinType || null,
    openedAt: parseZonedDateTime(datos.openedAt, '12:00', zona),
    entries: datos.entries.map((linea) => ({
      ...linea,
      sessionDate: parseZonedDateTime(linea.sessionDate, '12:00', zona),
      nextControl: linea.nextControl ? parseZonedDateTime(linea.nextControl, '12:00', zona) : null,
    })),
  };
}
