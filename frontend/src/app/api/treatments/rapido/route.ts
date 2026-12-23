import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { filtroDeMedico, medicoPorDefecto } from '@/server/modules/medicos/medicos.service';
import { body, requireRole, route } from '@/server/http';
import { aSlug, slugLibre } from '@/server/lib/tratamientos';
import { servicioRapidoSchema } from '../esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Alta rápida de un tratamiento, desde cualquier sitio donde se elija uno.
 *
 * Lo puede hacer ADMIN o PROFESIONAL: quien define un protocolo nuevo suele ser
 * quien está atendiendo, y obligarlo a pedirle el favor a un administrador es
 * justo la fricción que se quiere quitar. Recepción no, porque el precio y la
 * duración salen de aquí.
 */
export const POST = route(async (req) => {
  const sesion = requireRole(req, Role.ADMIN, Role.PROFESIONAL);
  const datos = await body(req, servicioRapidoSchema);
  /* De quién es: del médico que lo crea, del elegido arriba en el panel, o del de por defecto (23/12). */
  const professionalId =
    (await filtroDeMedico(req, sesion)) ?? (await medicoPorDefecto())?.id ?? null;

  const servicio = await prisma.service.create({
    data: {
      name: datos.name,
      slug: await slugLibre(aSlug(datos.name)),
      // Marcadores honestos: dicen que falta escribirlos, en vez de fingir
      // una descripción que nadie redactó.
      shortDesc: 'Pendiente de descripción.',
      description:
        'Este tratamiento se creó desde el panel para poder agendarlo y facturarlo. ' +
        'Falta completar su descripción antes de publicarlo en la web.',
      durationMin: datos.durationMin,
      priceCop: datos.priceCop ?? null,
      sessionsAdvice: datos.sessionsAdvice ?? null,
      category: datos.category,
      active: true,
      published: false,
      professionalId,
    },
  });

  return NextResponse.json(servicio, { status: 201 });
});
