import { Role } from '@prisma/client';
import { requireRole, route } from '@/server/http';
import { listarMedicos } from '@/server/modules/medicos/medicos.service';
import { conexionDe, sinToken, type Conexion } from '@/server/modules/whatsapp/conexiones';
import { numerosDeLosMedicos } from '@/server/modules/whatsapp/lineas';
import { datosDelRegistro, faltaParaCoexistencia } from '@/server/modules/whatsapp/coexistencia';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * ¿Se puede conectar el WhatsApp de un médico sin quitárselo del celular? Y cómo
 * va cada número que ya se conectó así (26/12). Nunca devuelve tokens.
 */
export const GET = route(async (req) => {
  requireRole(req, Role.ADMIN);
  const faltan = faltaParaCoexistencia();
  const medicos = await listarMedicos({ incluirInactivos: true });
  const conexiones: Record<string, Conexion> = {};
  for (const m of medicos) {
    const c = sinToken(await conexionDe(m.whatsappPhoneId));
    if (c) conexiones[m.id] = c;
  }
  /* El número que está conectado de verdad en Meta: puede no ser el que se le da a la gente. */
  const numeros = Object.fromEntries((await numerosDeLosMedicos()).map((n) => [n.id, n.numero]));
  return { disponible: faltan.length === 0, faltan, ...datosDelRegistro(), conexiones, numeros };
});
