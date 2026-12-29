import { AppointmentStatus, Role } from '@prisma/client';
import { z } from 'zod';
import { body, LIMITES, limitar, requireRole, route } from '@/server/http';
import { HttpError } from '@/server/lib/httpError';
import { prisma } from '@/server/lib/prisma';
import { comoVaElGasto } from '@/server/modules/asistente/gasto';
import { exigirQueSeaSuMedico } from '@/server/modules/medicos/medicos.service';
import { responder } from '@/server/modules/bot/cerebro.service';
import { enEnsayo, type CitaDeEnsayo } from '@/server/modules/bot/ensayo';
import { conLinea, lineaDelMedico, paraLaLinea } from '@/server/modules/whatsapp/lineas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Ctx = { params: { id: string } };

/** Un número que no es de nadie: así no aparece la cita ni la ficha de ningún paciente. */
const TELEFONO_DE_ENSAYO = '573000000000';

/** Respuestas del día que los ensayos no tocan. */
const RESERVA_PARA_PACIENTES = 80;

const pedido = z.object({
  /** El ensayo en curso: lo que el bot anota mientras espera un «sí» va con él. */
  ensayo: z.string().regex(/^[a-z0-9]{6,20}$/),
  texto: z.string().trim().min(1).max(1000),
  historial: z.array(z.object({ de: z.enum(['persona', 'bot']), texto: z.string().max(4000) })).max(60),
  citas: z
    .array(
      z.object({
        id: z.string().regex(/^ensayo-\d+$/),
        servicio: z.string().max(200),
        servicioId: z.string().max(60),
        minutos: z.number().int().min(5).max(1440),
        startsAt: z.coerce.date(),
        nombre: z.string().max(160),
        telefono: z.string().max(30),
        estado: z.nativeEnum(AppointmentStatus),
        tocadaEn: z.coerce.date(),
      }),
    )
    .max(20),
  fichas: z
    .array(
      z.object({
        id: z.literal('ensayo'),
        fullName: z.string().max(160),
        phone: z.string().max(30),
        documentId: z.string().max(20).nullable(),
        email: z.string().max(160).nullable(),
        active: z.boolean(),
      }),
    )
    .max(20)
    .default([]),
});

/**
 * PROBAR EL BOT DE UN MÉDICO sin encenderlo y sin escribirle a nadie: el mismo
 * cerebro que contesta por WhatsApp, por la línea de ese médico. Ver `ensayo.ts`.
 */
export const POST = route<Ctx>(async (req, { params }) => {
  await exigirQueSeaSuMedico(requireRole(req, Role.ADMIN), params.id);
  limitar(req, 'ensayo', LIMITES.asistente);
  const datos = await body(req, pedido);
  /* Probar no puede dejar sin respuestas a los pacientes de verdad: el tope diario de la IA es de todos. */
  const { dia } = await comoVaElGasto();
  if (dia.tope > 0 && dia.usado >= dia.tope - RESERVA_PARA_PACIENTES) {
    throw HttpError.conflict('Hoy ya se hicieron muchas pruebas. Lo que queda del día se deja para contestarles a los pacientes.');
  }
  const clave = `ensayo-${datos.ensayo}`;
  const citas: CitaDeEnsayo[] = datos.citas;
  const linea = await lineaDelMedico(params.id);

  /* Lo que quedó anotado de ensayos viejos no le sirve a nadie. */
  await prisma.setting.deleteMany({
    where: { key: { startsWith: 'bot:', contains: ':ensayo-' }, updatedAt: { lt: new Date(Date.now() - 3_600_000) } },
  });

  const salida = await conLinea(linea, () =>
    enEnsayo(citas, async () => {
      const s = await responder({
        canal: 'whatsapp',
        texto: datos.texto,
        telefono: TELEFONO_DE_ENSAYO,
        claveDeLaConversacion: clave,
        historial: datos.historial.slice(-10),
        conversacion: datos.historial,
      });
      /* Lo mismo que hace `whatsapp.ts` antes de mandarlo. */
      return {
        ...s,
        respuesta: s.origen === 'ia' ? s.respuesta : paraLaLinea(s.respuesta),
        pedirAyuda: s.pedirAyuda && { ...s.pedirAyuda, motivo: paraLaLinea(s.pedirAyuda.motivo) },
      };
    }, datos.fichas),
  );

  return {
    respuestas: [salida.respuesta, ...(salida.mensajesDelCentro ?? [])].filter(Boolean),
    archivos: (salida.adjuntos ?? []).map((a) => a.nombre),
    avisaAlEquipo: salida.pedirAyuda
      ? { motivo: salida.pedirAyuda.motivo, pregunta: salida.pedirAyuda.pregunta ?? datos.texto }
      : null,
    origen: salida.origen,
    gasto: dia,
    citas,
    fichas: datos.fichas,
  };
});
