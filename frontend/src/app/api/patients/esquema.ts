import { Gender } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { cedulaLimpia, fichaQueYaTiene } from '@/server/modules/patients/busqueda.service';

export const patientBodySchema = z.object({
  fullName: z.string().trim().min(3, 'El nombre completo es obligatorio'),
  /* Solo sus números (24/11): «1.085.123.456» y «1085123456» son la misma (ver `cedulaLimpia`). */
  documentId: z
    .string()
    .trim()
    .min(4)
    .transform((v) => cedulaLimpia(v))
    .optional()
    .nullable(),
  email: z.string().email('Correo inválido').optional().nullable(),
  phone: z.string().trim().min(7, 'El teléfono es obligatorio'),
  birthDate: z.string().datetime().optional().nullable(),
  gender: z.nativeEnum(Gender).default(Gender.NO_DECLARA),
  city: z.string().trim().optional().nullable(),
  medicalNotes: z.string().trim().max(5000).optional().nullable(),
  photoConsent: z.boolean().default(false),
});

/** Al editar, además, se puede reactivar a un paciente archivado. */
export const patientUpdateSchema = patientBodySchema.partial().extend({
  active: z.boolean().optional(),
});

/**
 * La cédula ya es de otro paciente.
 *
 * Sin esto la base respondía «Ya existe un registro con ese documentId», que
 * no dice de quién ni qué hacer; y si el dueño estaba ARCHIVADO, no aparecía
 * en ninguna búsqueda y parecía imposible crear al paciente.
 */
export async function comprobarCedulaLibre(documentId: string | null | undefined, idPropio?: string) {
  const cedula = documentId ? cedulaLimpia(documentId.trim()) : '';
  if (!cedula) return;
  /* Por sus números: una ficha vieja puede tenerla guardada con puntos. */
  const [igual] = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM patients
    WHERE upper(regexp_replace("documentId", '[[:space:].,/_-]', '', 'g')) = ${cedula} AND id <> ${idPropio ?? ''}
    LIMIT 1
  `;
  const dueno = igual
    ? await prisma.patient.findUnique({ where: { id: igual.id }, select: { id: true, fullName: true, active: true } })
    : null;
  if (!dueno || dueno.id === idPropio) return;
  const quien = dueno.active ? dueno.fullName : `${dueno.fullName} (inactivo)`;
  throw HttpError.conflict(
    idPropio
      ? `Esa cédula ya está registrada a nombre de ${quien}. Revisa el número.`
      : dueno.active
        ? `Esa cédula ya es de ${dueno.fullName}. Búscalo en Pacientes en vez de crearlo otra vez.`
        : `Esa cédula es de ${dueno.fullName}, que está inactivo. Búscalo en Pacientes (sale marcado «Inactivo»), ábrelo y reactívalo en vez de crearlo otra vez.`,
  );
}

/**
 * EL MISMO PACIENTE OTRA VEZ (13/11): mismo celular y el mismo nombre escrito
 * de otra forma («jesus pantoja ramos» y «Jesús Pantoja Ramos»). No se crea
 * la segunda ficha: se manda a la que ya existe. Un familiar con el mismo
 * celular y otro nombre sí se puede crear.
 */
export async function comprobarQueNoExiste(nombre: string, telefono: string | null | undefined) {
  const ya = await fichaQueYaTiene(nombre, telefono);
  if (!ya) return;
  throw HttpError.conflict(
    ya.active
      ? `${ya.fullName} ya tiene ficha con ese celular. Búscalo en Pacientes en vez de crearlo otra vez.`
      : `${ya.fullName} ya tiene ficha con ese celular, pero está inactivo. Búscalo en Pacientes (sale marcado «Inactivo») y reactívalo.`,
  );
}
