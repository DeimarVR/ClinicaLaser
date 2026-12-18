import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { whereDePaciente } from '@/server/modules/patients/busqueda.service';
import { normalizePhone } from '@/server/lib/phone';
import { tokenDeEnlace } from '@/server/lib/tokens';
import { body, booleanoDeConsulta, query, requireAuth, route } from '@/server/http';
import { comprobarCedulaLibre, comprobarQueNoExiste, patientBodySchema } from './esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const listQuerySchema = z.object({
  q: z.string().trim().min(1).optional(),
  active: booleanoDeConsulta.optional(),
  take: z.coerce.number().int().min(1).max(200).default(30),
  skip: z.coerce.number().int().min(0).default(0),
});

export const GET = route(async (req) => {
  requireAuth(req);
  const q = query(req, listQuerySchema);

  /*
   * El `where` del texto buscado NO se arma aquí: sale de `whereDePaciente`.
   *
   * Estaba escrito en este archivo —palabra por palabra, con los comodines de
   * LIKE escapados— y funcionaba. El motivo de sacarlo es que apareció un
   * tercer consumidor y es el peor posible para una copia: el bot de WhatsApp,
   * que busca la ficha del paciente SOLO, sin que nadie mire el resultado. Dos
   * búsquedas que no se enteran de los arreglos de la otra significan que un día
   * el bot registra como «primera vez» a alguien que lleva dos años en la base
   * porque su apellido lleva eñe. Ver `patients/busqueda.service.ts`, que es
   * donde están ahora los comentarios de por qué va palabra por palabra y por
   * qué se prueban las variantes de tilde.
   */
  const where = {
    ...(q.active === undefined ? {} : { active: q.active }),
    ...(q.q ? whereDePaciente(q.q) : {}),
  };

  const [items, total] = await Promise.all([
    prisma.patient.findMany({
      where,
      /*
       * El `publicToken` NO sale en los listados.
       *
       * Ese token abre la historia del paciente en `/seguimiento/<token>` sin
       * pedir contraseña. Sin este `omit` viajaba al navegador en cada
       * búsqueda del buscador y del chat —ocho fichas cada vez que alguien
       * teclea dos letras— y quedaba a la vista en las herramientas de red de
       * cualquier equipo del mostrador. Quien necesita el enlace lo pide por
       * la ficha concreta, que es donde tiene sentido.
       */
      omit: { publicToken: true },
      include: {
        _count: { select: { plans: true, appointments: true } },
        plans: {
          where: { status: 'ACTIVO' },
          select: {
            id: true,
            title: true,
            totalSessions: true,
            _count: { select: { sessions: true } },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: q.take,
      skip: q.skip,
    }),
    prisma.patient.count({ where }),
  ]);

  return { items, total, take: q.take, skip: q.skip };
});

export const POST = route(async (req) => {
  requireAuth(req);
  const datos = await body(req, patientBodySchema);
  await comprobarCedulaLibre(datos.documentId);
  await comprobarQueNoExiste(datos.fullName, datos.phone);

  const patient = await prisma.patient.create({
    data: {
      ...datos,
      // El enlace de seguimiento del paciente. Se pone a mano y no se deja al
      // valor por defecto de Prisma: ese enlace abre su historia sin pedir
      // contraseña, así que el token tiene que venir del generador seguro.
      publicToken: tokenDeEnlace(),
      phone: normalizePhone(datos.phone),
      email: datos.email?.toLowerCase() ?? null,
      birthDate: datos.birthDate ? new Date(datos.birthDate) : null,
    },
  });

  return NextResponse.json(patient, { status: 201 });
});
