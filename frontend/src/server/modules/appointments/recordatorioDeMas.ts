import { AppointmentStatus } from '@prisma/client';
import { parseZonedDateTime, toZonedDateKey } from '@/server/lib/datetime';

/**
 * EL RECORDATORIO QUE YA NO HACE FALTA (18/11, (nombre)). A las 4:31 p. m. le
 * llegó la confirmación de su cita de mañana, contestó «aya estaré», la cita
 * quedó CONFIRMADA, y a las 5:31 p. m. le llegó además el recordatorio
 * pidiéndole que confirmara. Ya lo había hecho una hora antes.
 *
 * Si la confirmación salió HOY y la cita ya está confirmada, el recordatorio de
 * mañana no se manda: el paciente tiene los datos de hoy mismo y ya dijo que
 * viene. La cita tampoco cuenta como «falta avisar» en el panel.
 */
export function sobraElRecordatorio(
  cita: { status: AppointmentStatus; whatsappConfirmationSentAt: Date | null },
  zona: string,
  ahora = new Date(),
): boolean {
  if (cita.status !== AppointmentStatus.CONFIRMADA || !cita.whatsappConfirmationSentAt) return false;
  const inicioDeHoy = parseZonedDateTime(toZonedDateKey(ahora, zona), '00:00', zona);
  return cita.whatsappConfirmationSentAt >= inicioDeHoy;
}
