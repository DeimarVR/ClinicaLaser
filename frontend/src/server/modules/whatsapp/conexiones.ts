import { prisma } from '@/server/lib/prisma';
import { cifrar, descifrar } from '@/server/lib/cifrado';

/**
 * LOS NÚMEROS CONECTADOS CON COEXISTENCIA (26/12).
 *
 * Un número que se conecta sin quitarlo del celular del médico vive en SU
 * cuenta de WhatsApp, no en la del centro, y se maneja con un token que Meta
 * entrega para ese número y nada más. Aquí se guarda ese token —cifrado— y lo
 * que hace falta saber de la conexión.
 *
 * Va en `settings` (`wa:conexion:<phoneId>`) y no en columnas del médico, para
 * no tocar el esquema: la línea ya se sabe por `whatsappPhoneId` del médico, y
 * esto es solo lo que le falta para hablar por ella.
 */

const PREFIJO = 'wa:conexion:';

export interface Sincronizacion {
  pedidaEn?: string;
  requestId?: string | null;
  error?: string | null;
  /** Para el historial: cuánto ha llegado (0–100) y si el médico no lo quiso compartir. */
  progreso?: number;
  terminadaEn?: string | null;
}

export interface Conexion {
  phoneId: string;
  /** La cuenta de WhatsApp (WABA) del número. Las plantillas viven aquí. */
  wabaId: string;
  medicoId: string;
  modo: 'coexistencia';
  numero: string | null;
  conectadaEn: string;
  /**
   * Si el bot contesta por este número (28/12). Al conectar queda en `false`:
   * los chats entran al panel, pero nadie les escribe a los pacientes del médico
   * hasta que estén sus tratamientos y su horario y se encienda a mano. Las
   * conexiones sin este dato son de antes: encendido.
   */
  botEncendido?: boolean;
  contactos?: Sincronizacion;
  historial?: Sincronizacion;
  plantillas?: { copiadas: number; yaEstaban: number; fallidas: string[]; en: string };
}

interface Guardada extends Conexion {
  token: string;
}

/* Cada mensaje que sale por la línea pregunta por su token: un minuto de memoria evita ir a la base cada vez. */
const memoria = new Map<string, { hasta: number; conexion: (Conexion & { token: string | null }) | null }>();

export function olvidarConexiones(): void {
  memoria.clear();
}

export async function guardarConexion(conexion: Conexion, token: string): Promise<void> {
  const valor: Guardada = { ...conexion, token: cifrar(token) };
  await prisma.setting.upsert({
    where: { key: PREFIJO + conexion.phoneId },
    create: { key: PREFIJO + conexion.phoneId, value: JSON.stringify(valor) },
    update: { value: JSON.stringify(valor) },
  });
  memoria.delete(conexion.phoneId);
}

/** La conexión de un número, con el token ya descifrado. Null si no hay. */
export async function conexionDe(phoneId: string | null | undefined): Promise<(Conexion & { token: string | null }) | null> {
  if (!phoneId) return null;
  const guardada = memoria.get(phoneId);
  if (guardada && guardada.hasta > Date.now()) return guardada.conexion;
  let conexion: (Conexion & { token: string | null }) | null = null;
  try {
    const fila = await prisma.setting.findUnique({ where: { key: PREFIJO + phoneId } });
    if (fila) {
      const valor = JSON.parse(fila.value) as Guardada;
      conexion = { ...valor, token: descifrar(valor.token) };
    }
  } catch {
    conexion = null;
  }
  memoria.set(phoneId, { hasta: Date.now() + 60_000, conexion });
  return conexion;
}

/** Cambia lo que se sabe de la conexión (cómo va la sincronización, las plantillas) sin tocar el token. */
export async function anotarEnLaConexion(phoneId: string, cambio: Partial<Conexion>): Promise<void> {
  const fila = await prisma.setting.findUnique({ where: { key: PREFIJO + phoneId } });
  if (!fila) return;
  const valor = JSON.parse(fila.value) as Guardada;
  await prisma.setting.update({
    where: { key: PREFIJO + phoneId },
    data: { value: JSON.stringify({ ...valor, ...cambio, phoneId: valor.phoneId, token: valor.token }) },
  });
  memoria.delete(phoneId);
}

export async function borrarConexion(phoneId: string): Promise<void> {
  await prisma.setting.deleteMany({ where: { key: PREFIJO + phoneId } });
  memoria.delete(phoneId);
}

/** Lo que se le puede enseñar al panel: todo menos el token. */
export function sinToken(conexion: (Conexion & { token?: string | null }) | null): Conexion | null {
  if (!conexion) return null;
  const { token: _token, ...resto } = conexion;
  return resto;
}
