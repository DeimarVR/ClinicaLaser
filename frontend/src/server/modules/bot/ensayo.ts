import { AsyncLocalStorage } from 'node:async_hooks';
import { AppointmentStatus, type Appointment } from '@prisma/client';
import { HttpError } from '@/server/lib/httpError';

/**
 * EL ENSAYO (29/12, el dueño: «revisa todo muy bien antes de prenderlo»).
 *
 * Hablar con el bot de un médico como si uno fuera un paciente, con el bot
 * todavía apagado: el mismo cerebro, el mismo modelo, la agenda de verdad… y
 * nada de lo que haga queda en ninguna parte. No se manda ningún WhatsApp
 * (quien manda es `whatsapp.ts`, y aquí no pasa por él), y lo que el bot escribe
 * en la base —crear, mover, cancelar o confirmar una cita, registrar una ficha—
 * se hace sobre las citas de este ensayo, que viven en la memoria.
 *
 * Va con `AsyncLocalStorage` por lo mismo que las líneas (ver `lineas.ts`): se
 * fija una vez y lo ve todo lo que corre debajo. Fuera del ensayo, `ensayo()`
 * es nulo y nada cambia.
 */
export interface CitaDeEnsayo {
  id: string;
  servicio: string;
  servicioId: string;
  minutos: number;
  startsAt: Date;
  nombre: string;
  telefono: string;
  estado: AppointmentStatus;
  tocadaEn: Date;
}

/** Quien se registró en el ensayo: sin esto, el bot lo olvidaba y le volvía a pedir los datos. */
export interface FichaDeEnsayo {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
  email: string | null;
  active: boolean;
}

const almacen = new AsyncLocalStorage<{ citas: CitaDeEnsayo[]; fichas: FichaDeEnsayo[] }>();

export function enEnsayo<T>(citas: CitaDeEnsayo[], fn: () => Promise<T>, fichas: FichaDeEnsayo[] = []): Promise<T> {
  return almacen.run({ citas, fichas }, fn);
}

/** Las citas del ensayo en curso, o nulo si esto es de verdad. */
export function ensayo(): { citas: CitaDeEnsayo[]; fichas: FichaDeEnsayo[] } | null {
  return almacen.getStore() ?? null;
}

/** Una cita del ensayo con la forma de la de la base: es lo que esperan los que la piden. */
export function comoCita(c: CitaDeEnsayo): Appointment {
  return {
    id: c.id,
    manageToken: c.id,
    serviceId: c.servicioId,
    patientId: null,
    contactName: c.nombre,
    contactPhone: c.telefono,
    startsAt: c.startsAt,
    endsAt: new Date(c.startsAt.getTime() + c.minutos * 60_000),
    status: c.estado,
  } as Appointment;
}

/** Cambia una cita del ensayo. Una que no es del ensayo no se toca: es de un paciente. */
export function cambiarEnEnsayo(id: string, cambio: Partial<CitaDeEnsayo>): Appointment {
  const cita = ensayo()?.citas.find((c) => c.id === id);
  if (!cita) throw HttpError.notFound('Esa cita no es de este ensayo');
  Object.assign(cita, cambio, { tocadaEn: new Date() });
  return comoCita(cita);
}
