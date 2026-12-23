import { NextResponse } from 'next/server';
import { AppointmentStatus } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { env } from '@/server/config/env';
import { HttpError } from '@/server/lib/httpError';
import { addDays, parseZonedDateTime, toZonedDateKey } from '@/server/lib/datetime';
import * as service from '@/server/modules/appointments/appointments.service';
import { body, query, requireAuth, route } from '@/server/http';
import { marcasPorMover, type PorMover } from '@/server/modules/agenda/cierres';
import type { PorReprogramar } from '@/lib/types';
import { dondeServicioDe, filtroDeMedico, medicoPorDefecto } from '@/server/modules/medicos/medicos.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const listQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  /**
   * Qué tramo de la agenda se pide.
   *
   * Por defecto, lo que viene. La lista salía entera y en orden ascendente, así
   * que arriba quedaba la cita más vieja del histórico y la agenda de hoy
   * aparecía enterrada páginas más abajo: justo al revés de para qué se abre
   * esta pantalla.
   *
   * `dia` y `from`/`to` siguen mandando si se pasan: son para consultas
   * concretas y no tienen por qué respetar este atajo.
   */
  periodo: z.enum(['proximas', 'pasadas', 'todas']).default('proximas'),
  /**
   * Un día concreto de la agenda: `?dia=2026-10-08`.
   *
   * Es un día del calendario de la clínica, no un instante, y por eso se manda
   * así y no resuelto desde el navegador. `new Date('2026-10-08')` lo lee como
   * medianoche UTC, que en Bogotá son las 7 de la tarde del 7: el filtro
   * arrastraría la noche del día anterior y se dejaría fuera la del día pedido.
   * Convertirlo aquí, con la zona de la clínica, es lo único que no depende de
   * qué portátil haya abierto la pantalla.
   */
  dia: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'El día va como YYYY-MM-DD')
    .optional(),
  status: z.nativeEnum(AppointmentStatus).optional(),
  q: z.string().trim().min(1).optional(),
  take: z.coerce.number().int().min(1).max(200).default(50),
  skip: z.coerce.number().int().min(0).default(0),
});

/**
 * De la medianoche de ese día a la del siguiente, en hora de la clínica.
 *
 * El final se ancla a la medianoche del día SIGUIENTE en vez de sumarle 24
 * horas al comienzo: donde se cambia la hora un día dura 23 o 25, y la suma
 * dejaría fuera —o metería— la última hora de la agenda. Colombia no la cambia,
 * así que el error no se vería aquí nunca; cuesta una línea evitarlo.
 */
function ventanaDelDia(clave: string): { gte: Date; lt: Date } {
  const desde = parseZonedDateTime(clave, '00:00', env.CLINIC_TIMEZONE);
  const claveSiguiente = toZonedDateKey(addDays(desde, 1), env.CLINIC_TIMEZONE);
  // `lt` y no `lte`: una cita a las 00:00 ya es del día siguiente.
  return { gte: desde, lt: parseZonedDateTime(claveSiguiente, '00:00', env.CLINIC_TIMEZONE) };
}

export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  const q = query(req, listQuerySchema);
  /* El selector del panel (23/12): las citas de un médico o las de los dos. */
  const medicoId = await filtroDeMedico(req, sesion);
  const deEseMedico = medicoId ? { service: await dondeServicioDe(medicoId) } : {};

  /**
   * El corte es el comienzo de HOY en hora de la clínica, no «ahora».
   *
   * Con «ahora», una cita de las 9 de la mañana desaparecía de la lista a las
   * 9:01, y es justo la que recepción sigue necesitando el resto del día para
   * anotar que el paciente vino, facturarle o abrirle la ficha.
   */
  const inicioDeHoy = parseZonedDateTime(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: env.CLINIC_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date()),
    '00:00',
    env.CLINIC_TIMEZONE,
  );

  /**
   * Un día pedido manda sobre el resto: es lo más concreto que se puede pedir,
   * y quien lo manda junto a un tramo o a un `from`/`to` se está contradiciendo.
   */
  const rangoDelPeriodo = q.dia
    ? { startsAt: ventanaDelDia(q.dia) }
    : q.from || q.to
      ? {
          startsAt: {
            ...(q.from ? { gte: new Date(q.from) } : {}),
            ...(q.to ? { lte: new Date(q.to) } : {}),
          },
        }
      : q.periodo === 'proximas'
        ? { startsAt: { gte: inicioDeHoy } }
        : q.periodo === 'pasadas'
          ? { startsAt: { lt: inicioDeHoy } }
          : {};

  const where = {
    ...deEseMedico,
    ...(q.status ? { status: q.status } : {}),
    ...rangoDelPeriodo,
    /**
     * Se busca por los datos de contacto de la cita Y por la cédula de la ficha
     * vinculada. Los primeros son los que se escribieron al agendar —que puede
     * ser un familiar llamando— y la cédula es lo único que identifica sin
     * ambigüedad a un paciente con homónimo.
     */
    ...(q.q
      ? {
          OR: [
            { contactName: { contains: q.q, mode: 'insensitive' as const } },
            { contactPhone: { contains: q.q } },
            { contactEmail: { contains: q.q, mode: 'insensitive' as const } },
            { patient: { documentId: { contains: q.q } } },
            { patient: { fullName: { contains: q.q, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.appointment.findMany({
      where,
      include: {
        // El id hace falta para reagendar: la agenda de huecos se pide por servicio.
        service: {
          select: {
            id: true,
            name: true,
            slug: true,
            durationMin: true,
            // De qué médico es la cita: color y carril en la agenda (23/12).
            professional: { select: { id: true, slug: true, label: true, color: true } },
          },
        },
        patient: { select: { id: true, fullName: true, publicToken: true } },
      },
      /**
       * Lo pasado se lee del revés: lo primero que se busca en el histórico es
       * lo de ayer, no lo del año pasado. La agenda de UN día no: es una
       * jornada, y se lee de la mañana a la tarde aunque el día ya haya pasado.
       */
      orderBy: {
        startsAt: q.periodo === 'pasadas' && !q.dia && !q.from && !q.to ? 'desc' : 'asc',
      },
      take: q.take,
      skip: q.skip,
    }),
    prisma.appointment.count({ where }),
  ]);

  /*
   * Las que esperan que el paciente escoja otro día (3/11): la agenda las
   * marca «Por reprogramar» y no deja pedirles confirmación.
   */
  const marcas = await marcasPorMover(items.map((c) => c.id)).catch(() => new Map<string, PorMover>());
  /* Un tratamiento que no dice de quién es, es de la doctora (23/12): así sale con su color. */
  const porDefecto = await medicoPorDefecto().catch(() => null);
  const deQuien = porDefecto
    ? { id: porDefecto.id, slug: porDefecto.slug, label: porDefecto.label, color: porDefecto.color }
    : null;
  const conMarca = items.map((c0) => {
    const c = c0.service && !c0.service.professional ? { ...c0, service: { ...c0.service, professional: deQuien } } : c0;
    const m = marcas.get(c.id);
    const porReprogramar: PorReprogramar | null = m
      ? {
          motivo: m.motivo ?? 'doctora',
          avisado: m.avisado !== false,
          segundoAviso: m.segundoAviso ? new Date(m.segundoAviso).toISOString() : null,
        }
      : null;
    return { ...c, porReprogramar };
  });

  return { items: conMarca, total, take: q.take, skip: q.skip };
});

/**
 * Alta de cita desde el panel.
 *
 * La fecha llega partida en `fecha` + `hora`, en hora de la clínica, y no como
 * un instante ya resuelto. Es a propósito: si el navegador construyera el
 * instante con `new Date('2026-09-01T09:30')` usaría SU zona horaria, y una
 * cita agendada desde un portátil con la zona mal puesta —o desde otro país—
 * quedaría corrida. Aquí se convierte con la zona de la clínica, que es la
 * única que manda.
 */
const createSchema = z.object({
  serviceId: z.string().min(1),
  contactName: z.string().trim().min(2, 'Escribe el nombre del paciente'),
  contactPhone: z.string().trim().min(7, 'El teléfono es obligatorio'),
  contactEmail: z.string().email('Ese correo no es válido').optional().or(z.literal('')),
  message: z.string().trim().max(1000).optional(),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Elige una fecha'),
  hora: z.string().regex(/^\d{2}:\d{2}$/, 'Elige una hora'),
  patientId: z.string().optional(),
});

export const POST = route(async (req) => {
  requireAuth(req);
  const datos = await body(req, createSchema);

  let startsAt: Date;
  try {
    startsAt = parseZonedDateTime(datos.fecha, datos.hora, env.CLINIC_TIMEZONE);
  } catch {
    throw HttpError.badRequest('La fecha y la hora no son válidas');
  }

  const result = await service.createBooking({
    serviceId: datos.serviceId,
    contactName: datos.contactName,
    contactPhone: datos.contactPhone,
    contactEmail: datos.contactEmail || undefined,
    message: datos.message,
    patientId: datos.patientId || undefined,
    startsAt,
    source: 'PRESENCIAL',
    /**
     * El centro agenda con el paciente delante: puede caer fuera del horario
     * publicado o a más de 60 días. Lo que NO se salta —nunca— es el cruce con
     * otra cita, que es lo único que de verdad importa aquí.
     */
    desdeElPanel: true,
  });

  return NextResponse.json(result, { status: 201 });
});
