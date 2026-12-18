import { importarCitasDelCalendario } from '@/server/services/importarCalendario';
import { requireAuth, route } from '@/server/http';
import { env } from '@/server/config/env';
import { confirmarCitasDelCalendario } from '@/server/modules/agenda/confirmarDelCalendario';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Trae al sistema las citas anotadas a mano en Google Calendar.
 *
 * Existe además de la tarea diaria porque esperar al día siguiente no sirve:
 * cuando vuelve la señal, quien está en el mostrador quiere ver las citas en la
 * agenda ahora, no mañana. La tarea automática es la red de seguridad para el
 * día que nadie toque el botón.
 *
 * Es idempotente: cada cita creada guarda el identificador de su evento, así
 * que tocarlo diez veces seguidas no duplica nada.
 */
export const POST = route(async (req) => {
  requireAuth(req);
  const resultado = await importarCitasDelCalendario();
  /*
   * Y la confirmación a las que acaban de entrar (11/11), de día: con el botón
   * no se espera a la pasada de la hora. Si falla, la importación ya quedó.
   */
  const hora = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: env.CLINIC_TIMEZONE, hour: 'numeric', hourCycle: 'h23' }).format(new Date()),
  );
  if (resultado.creadas.length && hora >= 7 && hora < 21) {
    await confirmarCitasDelCalendario().catch(() => null);
  }
  return resultado;
});
