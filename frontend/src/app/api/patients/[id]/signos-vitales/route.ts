import { prisma } from '@/server/lib/prisma';
import { requireAuth, route } from '@/server/http';
import { CAMPOS_VITALES, SIN_SIGNOS, type SignosVitales } from '@/lib/signosVitales';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * LOS ÚLTIMOS SIGNOS VITALES DEL PACIENTE (5/11), para que la sesión nueva
 * venga llena con ellos y solo se corrija lo que cambió.
 *
 * Se miran las sesiones de TODAS sus fichas, capilares y faciales, y cada dato
 * por separado: la talla se toma una vez y no se repite en cada control, así
 * que si la última sesión trae el peso pero no la talla, la talla sale de la
 * anterior que sí la tenga. `fecha` es la de la sesión más reciente de la que
 * salió algo.
 */
export const GET = route(async (req, { params }: { params: { id: string } }) => {
  requireAuth(req);
  const patientId = params.id;
  const conAlgo = {
    OR: CAMPOS_VITALES.map((c) => ({ [c.clave]: { not: null } })),
  };
  const seleccion = {
    sessionDate: true,
    updatedAt: true,
    weightKg: true,
    heightCm: true,
    heartRate: true,
    bloodPressure: true,
  } as const;

  const [capilares, faciales] = await Promise.all([
    prisma.clinicalEntry.findMany({
      where: { record: { patientId }, ...conAlgo },
      orderBy: [{ sessionDate: 'desc' }, { updatedAt: 'desc' }],
      take: 30,
      select: seleccion,
    }),
    prisma.facialEntry.findMany({
      where: { record: { patientId }, ...conAlgo },
      orderBy: [{ sessionDate: 'desc' }, { updatedAt: 'desc' }],
      take: 30,
      select: seleccion,
    }),
  ]);

  const sesiones = [...capilares, ...faciales].sort(
    (a, b) => b.sessionDate.getTime() - a.sessionDate.getTime() || b.updatedAt.getTime() - a.updatedAt.getTime(),
  );
  if (!sesiones.length) return { signos: null };

  const signos: SignosVitales = { ...SIN_SIGNOS };
  let fecha: Date | null = null;
  for (const { clave } of CAMPOS_VITALES) {
    const de = sesiones.find((s) => s[clave]?.trim());
    if (!de) continue;
    signos[clave] = de[clave];
    if (!fecha || de.sessionDate > fecha) fecha = de.sessionDate;
  }
  return { signos: { ...signos, fecha: fecha?.toISOString() ?? null } };
});
