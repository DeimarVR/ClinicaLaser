import { prisma } from '@/server/lib/prisma';
import {
  CLAVE_WORD,
  type CandidatoParaHistoria,
  type PacienteConHistoria,
  type PersonaCruzada,
} from '@/lib/historiaEnWord';
import { HttpError } from '@/server/lib/httpError';
import { tokenDeEnlace } from '@/server/lib/tokens';
import {
  cedulaLimpia,
  esElMismoNombre,
  esNombreParecido,
  puedeSerSuNombre,
  telefonoONada,
  whereDePaciente,
} from '@/server/modules/patients/busqueda.service';

const CAMPOS = { id: true, fullName: true, phone: true, documentId: true } as const;

/**
 * Los pacientes para Control de pacientes (26/12, juan): primero los que ya
 * tienen su historia, por la atención más reciente, y después los demás.
 */
export async function pacientesConHistoria(q: string): Promise<{ items: PacienteConHistoria[]; conHistoria: number; total: number }> {
  const grupos = await prisma.$queryRaw<Array<{ patientId: string; historias: number; ultima: string | null }>>`
    SELECT "patientId", count(*)::int AS historias,
           coalesce(max(nullif(data->>'fecha', '')), to_char(max("createdAt"), 'YYYY-MM-DD')) AS ultima
    FROM clinical_forms WHERE kind = ${CLAVE_WORD}
    GROUP BY "patientId"
  `;
  const porId = new Map(grupos.map((g) => [g.patientId, g]));
  const where = { active: true, ...(q ? whereDePaciente(q) : {}) };
  const ids = [...porId.keys()];
  const [con, sin, conHistoria, total] = await Promise.all([
    prisma.patient.findMany({ where: { AND: [where, { id: { in: ids } }] }, select: CAMPOS }),
    prisma.patient.findMany({ where: { AND: [where, { id: { notIn: ids } }] }, select: CAMPOS, orderBy: { fullName: 'asc' }, take: 200 }),
    prisma.patient.count({ where: { active: true, id: { in: ids } } }),
    prisma.patient.count({ where: { active: true } }),
  ]);
  const primero = con
    .map((p) => ({ ...p, historias: porId.get(p.id)!.historias, ultima: porId.get(p.id)!.ultima }))
    .sort((a, b) => (b.ultima ?? '').localeCompare(a.ultima ?? '') || a.fullName.localeCompare(b.fullName));
  return { items: [...primero, ...sin.map((p) => ({ ...p, historias: 0, ultima: null }))], conHistoria, total };
}

/**
 * ¿De qué ficha es cada historia? Solo es seguro si coinciden el nombre Y la
 * cédula o el celular (con la cédula basta el nombre de pila): en los Word de la clínica hay cédulas y celulares
 * copiados de otro paciente, y una historia en la ficha equivocada es peor que
 * una sin subir. Lo demás se propone y lo escoge una persona.
 */
export async function cruzarPersonas(
  personas: Array<{ clave: string; nombre: string; documento: string; celular: string }>,
): Promise<PersonaCruzada[]> {
  const [fichas, citas] = await Promise.all([
    prisma.patient.findMany({ select: CAMPOS }),
    prisma.appointment.findMany({
      where: { googleEventId: { not: null }, contactPhone: { not: '' } },
      select: { contactName: true, contactPhone: true },
      orderBy: { startsAt: 'desc' },
    }),
  ]);
  return personas.map((p) => {
    const cedula = cedulaLimpia(p.documento);
    const celularDeSuCita = telefonoONada(citas.find((c) => esElMismoNombre(c.contactName, p.nombre))?.contactPhone);
    const celular = celularDeSuCita ?? telefonoONada(p.celular);
    const candidatos: CandidatoParaHistoria[] = [];
    for (const f of fichas) {
      const porque = [
        cedula && f.documentId && cedulaLimpia(f.documentId) === cedula ? 'cédula' : '',
        celular && f.phone === celular ? 'celular' : '',
        esNombreParecido(p.nombre, f.fullName) ? 'nombre' : '',
      ].filter(Boolean);
      if (porque.length) candidatos.push({ ...f, porque });
    }
    candidatos.sort((a, b) => b.porque.length - a.porque.length);
    const seguros = candidatos.filter(
      (c) => (c.porque.includes('nombre') && c.porque.length > 1) || (c.porque.includes('cédula') && puedeSerSuNombre(p.nombre, c.fullName)),
    );
    return { clave: p.clave, seguro: seguros.length === 1 ? seguros[0].id : null, celularDeSuCita, candidatos: candidatos.slice(0, 5) };
  });
}

/**
 * La ficha donde va la historia: la escogida, a la que solo se le completa lo
 * que tenía vacío, o una nueva. El celular que ya estaba no se toca: es el del
 * calendario.
 */
export async function fichaParaHistoria(datos: {
  patientId?: string | null;
  nombre: string;
  documento: string;
  celular: string;
  nacimiento: string;
  avisos: string[];
}): Promise<{ id: string; yaTiene: string[] }> {
  const cedula = cedulaLimpia(datos.documento);
  const duenoDeLaCedula = cedula
    ? (await prisma.patient.findMany({ where: { documentId: { not: null } }, select: CAMPOS })).find((f) => cedulaLimpia(f.documentId!) === cedula)
    : undefined;
  const birthDate = datos.nacimiento ? new Date(`${datos.nacimiento}T12:00:00.000Z`) : null;
  const notas = datos.avisos.join('\n');

  if (!datos.patientId) {
    if (duenoDeLaCedula) throw HttpError.conflict(`Esa cédula ya es de ${duenoDeLaCedula.fullName}.`);
    const creada = await prisma.patient.create({
      data: {
        fullName: datos.nombre.trim(),
        phone: telefonoONada(datos.celular) ?? '',
        documentId: cedula || null,
        birthDate,
        medicalNotes: notas || null,
        publicToken: tokenDeEnlace(),
      },
      select: { id: true },
    });
    return { id: creada.id, yaTiene: [] };
  }

  const ficha = await prisma.patient.findUnique({ where: { id: datos.patientId } });
  if (!ficha) throw HttpError.notFound('Esa ficha ya no existe');
  await prisma.patient.update({
    where: { id: ficha.id },
    data: {
      ...(!ficha.documentId && cedula && !duenoDeLaCedula ? { documentId: cedula } : {}),
      ...(!ficha.birthDate && birthDate ? { birthDate } : {}),
      ...(!ficha.phone && telefonoONada(datos.celular) ? { phone: telefonoONada(datos.celular)! } : {}),
      ...(notas && !ficha.medicalNotes?.includes(notas)
        ? { medicalNotes: [ficha.medicalNotes?.trim(), notas].filter(Boolean).join('\n\n') }
        : {}),
    },
  });
  const guardadas = await prisma.clinicalForm.findMany({ where: { patientId: ficha.id, kind: CLAVE_WORD }, select: { data: true } });
  return { id: ficha.id, yaTiene: guardadas.map((g) => (g.data as { nombre?: string }).nombre ?? '') };
}
