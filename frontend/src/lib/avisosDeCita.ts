/**
 * Los AVISOS de cita que manda el centro (confirmación, recordatorio, cambio
 * de hora…), como se ven en el panel.
 *
 * Antes el panel pintaba una carta («Estimada/o paciente… Saludos cordiales»)
 * que NO era lo que había recibido el paciente: a él le llega la plantilla
 * aprobada en Meta, más corta y con otras palabras. Aquí está el texto de cada
 * plantilla tal como está aprobada, para enseñar lo que de verdad le llegó, y
 * el título corto con que se resume en la conversación.
 *
 * Si se edita una plantilla en Meta hay que cambiarla aquí también: el panel
 * no puede leer el texto aprobado.
 */

export type TipoDeAviso =
  | 'confirmacion'
  | 'recordatorio'
  | 'reagendamiento'
  | 'reenganche'
  | 'por-mover'
  | 'confirmar-asistencia'
  | 'valoracion-virtual';

export const TITULO_DEL_AVISO: Record<TipoDeAviso, string> = {
  confirmacion: 'Confirmación de cita',
  recordatorio: 'Recordatorio de la cita',
  reagendamiento: 'Aviso de cambio de hora',
  reenganche: 'Invitación a reagendar',
  'por-mover': 'Aviso: hay que mover la cita',
  'confirmar-asistencia': 'Pedido de confirmación',
  'valoracion-virtual': 'Instrucciones de la valoración virtual',
};

/** Cómo se dice en la lista de conversaciones: «Se le envió la …». */
export const EN_LA_LISTA: Record<TipoDeAviso, string> = {
  confirmacion: 'la confirmación de cita',
  recordatorio: 'el recordatorio de la cita',
  reagendamiento: 'el aviso de cambio de hora',
  reenganche: 'la invitación a reagendar',
  'por-mover': 'el aviso de que hay que mover la cita',
  'confirmar-asistencia': 'el pedido de confirmación',
  'valoracion-virtual': 'las instrucciones de la valoración virtual',
};

export interface DatosDelAviso {
  /** Primer nombre, como va en la plantilla. */
  nombre: string;
  servicio: string;
  /** «lunes, 26 de octubre de 2026, 4:30 p. m.», como lo arma el servidor. */
  cuando: string;
}

/** El texto que le llegó al paciente con cada plantilla aprobada en Meta. */
export function textoDeLaPlantilla(tipo: TipoDeAviso, d: DatosDelAviso): string | null {
  switch (tipo) {
    case 'confirmacion':
      return (
        `Hola ${d.nombre}, su cita en Cliniláser Capilar quedó agendada.\n\n` +
        `Tratamiento: ${d.servicio}\nFecha y hora: ${d.cuando}\n\n` +
        'Le esperamos en el edificio Clinilaser, Carrera 35 # 17-68, tercer piso, Pasto. Si necesita cambiarla, escríbanos por aquí.'
      );
    case 'recordatorio':
      return (
        `Hola ${d.nombre}, le recordamos su cita de mañana en Cliniláser Capilar.\n\n` +
        `Tratamiento: ${d.servicio}\nFecha y hora: ${d.cuando}\n\n` +
        'Le esperamos en el edificio Clinilaser, Carrera 35 # 17-68, tercer piso, Pasto. Si no puede venir, respóndanos por aquí para moverla.'
      );
    case 'reagendamiento':
      return (
        `Hola ${d.nombre}, cambiamos la hora de su cita en Cliniláser Capilar.\n\n` +
        `Tratamiento: ${d.servicio}\nNueva fecha y hora: ${d.cuando}\n\n` +
        'Si esa hora no le sirve, respóndanos por aquí y la movemos.'
      );
    case 'reenganche':
      return (
        `Hola ${d.nombre}, le saludamos de Clinilaser. Vimos que su cita de ${d.servicio} se canceló ` +
        'y queremos saber si le gustaría reagendarla. Respóndanos por este chat y con gusto le buscamos un espacio.'
      );
    case 'confirmar-asistencia':
      return (
        `Hola ${d.nombre}, le escribimos de Clinilaser para confirmar su cita de ${d.servicio} ` +
        `el ${d.cuando}. ¿Nos confirma su asistencia? Respóndanos «sí», o si no puede venir, ` +
        'por aquí le ayudamos a moverla.'
      );
    default:
      return null;
  }
}
