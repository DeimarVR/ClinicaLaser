import { CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO } from '@/lib/conversacionWhatsapp';
import { primerNombre } from '@/lib/mensajesCita';
import { TITULO_DEL_AVISO, textoDeLaPlantilla, type TipoDeAviso } from '@/lib/avisosDeCita';
import { env } from '@/server/config/env';
import { formatLongEs } from '@/server/lib/datetime';
import { prisma } from '@/server/lib/prisma';

/**
 * Qué AVISO de cita es cada fila nuestra de una conversación, para pintarlo
 * como tarjeta (ver `avisosDeCita.ts`) en vez de como la carta que guardaba.
 *
 * Las filas no dicen el tipo en una columna: se deduce del `raw.origen` con
 * que se guardaron y, en las del panel, del nombre de la plantilla. Las viejas
 * (de antes de que existiera el `origen` de la confirmación) caen en
 * «recordatorio», que es lo que eran.
 */

interface FilaNuestra {
  id: string;
  kind: string;
  raw: unknown;
  replyText: string | null;
  appointmentId: string | null;
}

export interface AvisoDeLaFila {
  tipo: TipoDeAviso;
  titulo: string;
  servicio: string | null;
  /** El inicio de la cita, o null si no se sabe de qué cita era. */
  cuando: Date | null;
  /** Lo que le llegó al paciente, tal cual. */
  texto: string;
}

/** Plantilla de Meta → tipo de aviso. Con los nombres configurados y los de serie. */
function tipoPorPlantilla(nombre: string): TipoDeAviso | null {
  const pares: Array<[string | undefined, TipoDeAviso]> = [
    [env.WHATSAPP_TEMPLATE_CONFIRMATION, 'confirmacion'],
    [env.WHATSAPP_TEMPLATE_REMINDER, 'recordatorio'],
    [env.WHATSAPP_TEMPLATE_RESCHEDULE, 'reagendamiento'],
    [env.WHATSAPP_TEMPLATE_REENGANCHE, 'reenganche'],
    [env.WHATSAPP_TEMPLATE_CITA_POR_MOVER, 'por-mover'],
    [env.WHATSAPP_TEMPLATE_CONFIRMAR_ASISTENCIA, 'confirmar-asistencia'],
    [env.WHATSAPP_TEMPLATE_VALORACION_VIRTUAL, 'valoracion-virtual'],
    ['confirmacion_cita', 'confirmacion'],
    ['recordatorio_cita', 'recordatorio'],
    ['cita_reprogramada', 'reagendamiento'],
    ['reenganche_cita', 'reenganche'],
    ['cita_por_reprogramar', 'por-mover'],
    ['confirmar_asistencia', 'confirmar-asistencia'],
  ];
  return pares.find(([n]) => n && n === nombre)?.[1] ?? null;
}

export function tipoDeLaFila(fila: Pick<FilaNuestra, 'kind' | 'raw' | 'replyText'>): TipoDeAviso | null {
  const raw = (fila.raw ?? {}) as { origen?: unknown; plantilla?: unknown };
  const origen = typeof raw.origen === 'string' ? raw.origen : '';
  if (fila.kind === CLASE_DEL_PANEL) {
    if (origen !== 'panel-plantilla' || typeof raw.plantilla !== 'string') return null;
    return tipoPorPlantilla(raw.plantilla);
  }
  if (fila.kind !== CLASE_DEL_RECORDATORIO) return null;
  if (origen === 'confirmacion') return 'confirmacion';
  if (origen === 'valoracion-virtual') return 'valoracion-virtual';
  if (origen === 'reenganche') return 'reenganche';
  if (origen === 'cierre-doctora' || origen === 'cierre-centro' || origen === 'festivo' || origen === 'reagendar-equipo' || origen === 'segundo-aviso') return 'por-mover';
  if (origen === 'confirmar-asistencia') return 'confirmar-asistencia';
  /*
   * Los reenganches viejos se guardaban como «recordatorio»: se reconocen por
   * SU frase («Vimos que canceló su cita…»). Solo «reagendarla» no vale: el
   * recordatorio también dice «si desea reagendarla», y salía como reenganche.
   */
  if (/vimos que (cancel[oó]|su cita .* se cancel[oó])/i.test(fila.replyText ?? '')) return 'reenganche';
  return 'recordatorio';
}

/** ¿Se mandó con plantilla? Si no había plantilla configurada salió el texto guardado. */
function salioConPlantilla(tipo: TipoDeAviso, raw: unknown): boolean {
  if ((raw as { origen?: unknown } | null)?.origen === 'panel-plantilla') return true;
  switch (tipo) {
    case 'confirmacion':
      return Boolean(env.WHATSAPP_TEMPLATE_CONFIRMATION);
    case 'recordatorio':
      return Boolean(env.WHATSAPP_TEMPLATE_REMINDER);
    case 'reagendamiento':
      return Boolean(env.WHATSAPP_TEMPLATE_RESCHEDULE);
    case 'reenganche':
      return Boolean(env.WHATSAPP_TEMPLATE_REENGANCHE);
    case 'confirmar-asistencia':
      return true;
    default:
      return false;
  }
}

/**
 * Los avisos de unas filas: id de la fila → aviso. `citaDeRespaldo` es la de la
 * conversación, para las filas viejas del panel que no guardaban su cita.
 * Nunca lanza: sin esto la conversación se ve igual, con el texto guardado.
 */
export async function avisosDeLasFilas(
  filas: FilaNuestra[],
  citaDeRespaldo: string | null,
): Promise<Map<string, AvisoDeLaFila>> {
  const mapa = new Map<string, AvisoDeLaFila>();
  try {
    const conTipo = filas
      .map((fila) => ({ fila, tipo: tipoDeLaFila(fila) }))
      .filter((x): x is { fila: FilaNuestra; tipo: TipoDeAviso } => x.tipo !== null);
    if (!conTipo.length) return mapa;

    const ids = [
      ...new Set(
        conTipo
          .map((x) => x.fila.appointmentId ?? citaDeRespaldo)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const citas = new Map(
      (
        await prisma.appointment.findMany({
          where: { id: { in: ids } },
          select: { id: true, startsAt: true, contactName: true, service: { select: { name: true } } },
        })
      ).map((c) => [c.id, c]),
    );

    for (const { fila, tipo } of conTipo) {
      const cita = citas.get(fila.appointmentId ?? citaDeRespaldo ?? '');
      const cuando = cita ? formatLongEs(cita.startsAt, env.CLINIC_TIMEZONE) : null;
      const deLaPlantilla =
        cita && cuando && salioConPlantilla(tipo, fila.raw)
          ? textoDeLaPlantilla(tipo, {
              nombre: primerNombre(cita.contactName),
              servicio: cita.service.name,
              cuando,
            })
          : null;
      mapa.set(fila.id, {
        tipo,
        titulo: TITULO_DEL_AVISO[tipo],
        servicio: cita?.service.name ?? null,
        cuando: cita?.startsAt ?? null,
        texto: deLaPlantilla ?? fila.replyText ?? '',
      });
    }
  } catch {
    /* la conversación se pinta igual, con el texto guardado */
  }
  return mapa;
}
