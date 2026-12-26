import { dondeCitaDe, filtroDeMedico } from '@/server/modules/medicos/medicos.service';
import { z } from 'zod';
import { Role } from '@prisma/client';
import { body, requireRole, route } from '@/server/http';
import { marcarAvisadas, paraReenganchar } from '@/server/modules/appointments/reenganche.service';
import { buildWinBackText } from '@/server/services/whatsapp';
import { telefonoDeLaConversacion } from '@/lib/conversacionWhatsapp';
import { env } from '@/server/config/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * QUIÉN CANCELÓ Y NO HA VUELTO.
 *
 * La misma lista que mira la tarea diaria que manda el WhatsApp —sale de
 * `paraReenganchar`, no de una consulta parecida escrita aquí— y por eso las
 * dos dicen siempre lo mismo. Con la plantilla de Meta aprobada, esta pantalla
 * se queda casi siempre vacía porque el mensaje ya salió solo; sin ella, es la
 * lista de a quién llamar, y es lo que hace que la función sirva desde el
 * primer día sin esperar a que Meta apruebe nada.
 *
 * El texto va armado desde el servidor, con `buildWinBackText`, y no escrito
 * en la pantalla: así lo que recepción manda a mano y lo que manda el sistema
 * dicen lo mismo, palabra por palabra.
 */
export const GET = route(async (req) => {
  const sesion = requireRole(req, Role.ADMIN, Role.RECEPCION);

  const items = await paraReenganchar(new Date(), await dondeCitaDe(await filtroDeMedico(req, sesion)));

  return {
    /** Para que la pantalla sepa si el automático está encendido o no. */
    automatico: Boolean(env.WHATSAPP_TEMPLATE_REENGANCHE),
    dias: env.REENGANCHE_DIAS,
    items: items.map((quien) => ({
      citaId: quien.citaId,
      nombre: quien.nombre,
      telefono: quien.telefono,
      /*
       * Si lo que tenemos es un identificador de Meta en vez de un teléfono
       * —la mitad de las conversaciones del bot llegan así—, se dice. Un
       * `wa.me/CO.1349…` abre WhatsApp diciendo que el número no existe, y
       * quien está en el mostrador se queda pensando que el paciente se dio de
       * baja. Esos se contestan desde la bandeja de WhatsApp, no llamando.
       */
      esNumeroDeVerdad: telefonoDeLaConversacion(quien.telefono, null) !== null,
      pacienteId: quien.pacienteId,
      tratamiento: quien.tratamiento,
      cuandoEra: quien.cuandoEra.toISOString(),
      canceladaEn: quien.cancelledAt.toISOString(),
      /* Lo que se le diría, listo para copiar o para abrir el wa.me. */
      mensaje: buildWinBackText({ contactName: quien.nombre, serviceName: quien.tratamiento }),
    })),
  };
});

const marcarSchema = z.object({
  /** El teléfono, que es por quien se agrupa: una persona, un aviso. */
  telefono: z.string().trim().min(5).max(40),
});

/**
 * «Ya la llamé»: saca a esa persona de la lista, para siempre.
 *
 * Escribe la misma marca que escribiría el envío automático, y eso es
 * deliberado: si fuera otra, a quien recepción acaba de llamar le llegaría
 * además el WhatsApp del sistema a los dos días. Una persona, un aviso, lo
 * mande quien lo mande.
 */
export const POST = route(async (req) => {
  requireRole(req, Role.ADMIN, Role.RECEPCION);
  const { telefono } = await body(req, marcarSchema);

  const hechas = await marcarAvisadas(telefono, new Date());

  return { message: 'Listo, no vuelve a salir', marcadas: hechas.count };
});
