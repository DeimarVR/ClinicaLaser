import { enLaLineaDelMedico } from '@/server/modules/whatsapp/lineas';
import { Prisma, Role, SessionStatus } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import * as whatsapp from '@/server/services/whatsapp';
import { body, requireAuth, requireRole, route } from '@/server/http';
import { borrarArchivosSinUso } from '@/server/storage';
import { sessionUpdateSchema } from '../esquemas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

export const PUT = route<Ctx>(async (req, { params }) => {
  const sesion = requireAuth(req);
  const { notifyPatient, ...data } = await body(req, sessionUpdateSchema);

  const existing = await prisma.treatmentSession.findUnique({
    where: { id: params.id },
    include: { plan: { include: { patient: true, service: { select: { professionalId: true } } } } },
  });
  if (!existing) throw HttpError.notFound('Sesión no encontrada');

  // Al marcarla como completada se sella la fecha automáticamente y se deja
  // registrado qué profesional la atendió.
  const completing =
    data.status === SessionStatus.COMPLETADA && existing.status !== SessionStatus.COMPLETADA;

  const update: Prisma.TreatmentSessionUncheckedUpdateInput = {};

  if (data.scheduledAt) update.scheduledAt = new Date(data.scheduledAt);
  if (data.status !== undefined) update.status = data.status;
  if (data.clinicalNotes !== undefined) update.clinicalNotes = data.clinicalNotes;
  if (data.patientSummary !== undefined) update.patientSummary = data.patientSummary;
  if (data.homeCare !== undefined) update.homeCare = data.homeCare;
  if (data.productsUsed !== undefined) update.productsUsed = data.productsUsed;
  if (data.metrics !== undefined) update.metrics = data.metrics ?? Prisma.DbNull;
  if (data.professionalId !== undefined) update.professionalId = data.professionalId;

  if (data.performedAt !== undefined) {
    update.performedAt = data.performedAt ? new Date(data.performedAt) : null;
  }

  if (completing) {
    update.performedAt ??= new Date();
    update.professionalId ??= sesion.sub;
  }

  const session = await prisma.treatmentSession.update({
    where: { id: existing.id },
    data: update,
    include: { photos: true },
  });

  let whatsappResult: whatsapp.SendResult | null = null;
  if (notifyPatient) {
    /* Por el WhatsApp del médico del tratamiento (26/12). */
    whatsappResult = await enLaLineaDelMedico(existing.plan.service?.professionalId, () =>
      whatsapp.sendText(
        existing.plan.patient.phone,
        whatsapp.buildSessionUpdateText(
          existing.plan.patient.fullName,
          session.sessionNumber,
          existing.plan.totalSessions,
          existing.plan.patient.publicToken,
        ),
      ),
    );
  }

  return { session, whatsapp: whatsappResult };
});

/** Borrar una sesión borra sus notas clínicas y sus fotos: solo ADMIN. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  requireRole(req, Role.ADMIN);
  const fotos = await prisma.sessionPhoto.findMany({ where: { sessionId: params.id }, select: { url: true } });
  await prisma.treatmentSession.delete({ where: { id: params.id } });
  await borrarArchivosSinUso(fotos.map((f) => f.url));
  return { message: 'Sesión eliminada' };
});
