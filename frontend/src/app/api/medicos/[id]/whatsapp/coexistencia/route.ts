import { Role } from '@prisma/client';
import { z } from 'zod';
import { body, requireRole, route } from '@/server/http';
import { exigirQueSeaSuMedico } from '@/server/modules/medicos/medicos.service';
import { sinToken } from '@/server/modules/whatsapp/conexiones';
import { conectarConCoexistencia, encenderBot, reintentar } from '@/server/modules/whatsapp/coexistencia';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

const idDeMeta = z.string().trim().regex(/^\d{5,30}$/, 'Ese identificador no es de Meta');

const conectar = z.object({
  /** El código de un solo uso que devuelve el registro de Meta. Se cambia por el token aquí, nunca en el navegador. */
  codigo: z.string().trim().min(10).max(2000),
  /** La cuenta. Si la ventana de Meta no la dijo, se saca del token. */
  wabaId: idDeMeta.nullish(),
  phoneId: idDeMeta.nullish(),
});

/**
 * CONECTAR EL WHATSAPP DEL MÉDICO CON COEXISTENCIA (26/12): sigue en su celular
 * y además lo contesta su bot. Ver `coexistencia.ts`.
 */
export const POST = route<Ctx>(async (req, { params }) => {
  await exigirQueSeaSuMedico(requireRole(req, Role.ADMIN), params.id);
  const datos = await body(req, conectar);
  const r = await conectarConCoexistencia({
    medicoId: params.id,
    codigo: datos.codigo,
    wabaId: datos.wabaId,
    phoneId: datos.phoneId,
    sitio: req.nextUrl.origin,
  });
  return { ok: true, numero: r.numero, nombre: r.nombre, conexion: sinToken(r.conexion) };
});

const reintento = z.union([
  z.object({ que: z.enum(['sincronizacion', 'plantillas']) }),
  z.object({ que: z.literal('bot'), encendido: z.boolean() }),
]);

/** Encender o apagar su bot, o reintentar lo que falló al conectar (contactos e historial, o plantillas). */
export const PATCH = route<Ctx>(async (req, { params }) => {
  await exigirQueSeaSuMedico(requireRole(req, Role.ADMIN), params.id);
  const datos = await body(req, reintento);
  const conexion = datos.que === 'bot' ? await encenderBot(params.id, datos.encendido) : await reintentar(params.id, datos.que);
  return { ok: true, conexion: sinToken(conexion) };
});
