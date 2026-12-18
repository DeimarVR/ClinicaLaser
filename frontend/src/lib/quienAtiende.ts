/**
 * Quién atiende cada servicio del centro: el especialista, la auxiliar o
 * enfermería.
 *
 * Sirve para que el especialista pueda cerrar SU agenda sin cerrar el centro:
 * el día que no está, lo de la auxiliar y de enfermería sigue, y lo que solo
 * puede hacer él o ella se mueve.
 *
 * Se decide POR EL NOMBRE del servicio y no con una columna, a propósito: así
 * no hace falta migrar la base, y un servicio creado a mano entra solo por su
 * nombre. Las listas vienen de las variables SERVICIOS_DE_AUXILIAR y
 * SERVICIOS_DE_ENFERMERIA (trozos de nombre separados por comas).
 *
 * Lo que no está en ninguna lista cae en MÉDICO, y es el lado seguro: un
 * servicio nuevo que nadie clasificó se mueve cuando el especialista cierra,
 * en vez de dejar a un paciente esperando a alguien que no va a estar.
 *
 * PENDIENTE: pedirle a Clinilaser quién atiende cada tratamiento.
 */

import { env } from '@/server/config/env';

export type QuienAtiende = 'medico' | 'auxiliar' | 'enfermeria';

function sinTildes(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/** «mesoterapia, Plasma rico» → [/\bmesoterapia/, /\bplasma rico/]. */
function listaDeNombres(valor: string | undefined): RegExp[] {
  return String(valor ?? '')
    .split(',')
    .map((trozo) => sinTildes(trozo).trim())
    .filter(Boolean)
    .map((trozo) => new RegExp(`\\b${trozo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
}

/*
 * «CON MÉDICO» EN EL NOMBRE MANDA: un servicio llamado «… con médico» es del
 * especialista aunque otra palabra del nombre esté en la lista de la auxiliar.
 */
const DICE_MEDICO = /\bcon (el |la )?(medic[oa]|doctora?)\b|\bpor (el |la )?(medic[oa]|doctora?)\b/;

export function quienAtiende(nombreDelServicio: string | null | undefined): QuienAtiende {
  const t = sinTildes(nombreDelServicio ?? '');
  if (DICE_MEDICO.test(t)) return 'medico';
  // Enfermería va primero: es la lista más concreta.
  if (listaDeNombres(env.SERVICIOS_DE_ENFERMERIA).some((r) => r.test(t))) return 'enfermeria';
  if (listaDeNombres(env.SERVICIOS_DE_AUXILIAR).some((r) => r.test(t))) return 'auxiliar';
  return 'medico';
}

/**
 * El control después del trasplante NO se decide por el nombre: los primeros
 * días los puede hacer la auxiliar (CONTROL_TRASPLANTE_AUXILIAR_HASTA_DIA) y
 * los demás el especialista. Quien
 * tenga la cita delante lo resuelve con `laHaceLaDoctora` (servidor), que mira
 * cuándo fue el trasplante de ese paciente. Por el nombre solo, cuenta como de
 * la doctora: el lado seguro.
 */
export function esControlDeTrasplante(nombreDelServicio: string | null | undefined): boolean {
  const t = sinTildes(nombreDelServicio ?? '');
  if (POS_TRASPLANTE.test(t)) return true;
  return /\b(control(es)?|revision(es)?)\b/.test(t) && TRASPLANTE.test(t);
}

const TRASPLANTE = /\b(trasplante|transplante)/;
/*
 * «POSTRASPLANTE» EN UNA SOLA PALABRA: en «Control Postrasplante» la palabra
 * «trasplante» no empieza palabra. «Pos(t)trasplante», junto, con guion o
 * separado, es siempre el control: la cirugía nunca se llama así.
 */
const POS_TRASPLANTE = /\bpos(t)?[-\s]?(trasplante|transplante)/;

/**
 * ¿Es la CIRUGÍA de trasplante (capilar, de barba o de cejas)? El control no:
 * es una revisión de veinte minutos.
 *
 * Si hay un día solo de trasplantes (DIA_SOLO_DE_TRASPLANTES), ese día no se
 * agenda nada más.
 */
export function esCirugiaDeTrasplante(nombreDelServicio: string | null | undefined): boolean {
  const t = sinTildes(nombreDelServicio ?? '');
  return (
    TRASPLANTE.test(t) &&
    !esControlDeTrasplante(nombreDelServicio) &&
    !/\b(valoracion|consulta|diagnostico|revision|seguimiento)\b/.test(t)
  );
}

/** ¿Ese día de la semana (0 = domingo) es solo de trasplantes? Sin regla, nunca. */
export function esDiaSoloDeTrasplantes(diaDeLaSemana: number): boolean {
  const dia = String(env.DIA_SOLO_DE_TRASPLANTES ?? '').trim();
  return dia !== '' && Number(dia) === diaDeLaSemana;
}

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** 0 → «domingos» (o «domingo» con `plural` en false). */
export function nombreDelDia(diaDeLaSemana: number, plural = true): string {
  const dia = DIAS[diaDeLaSemana] ?? '';
  return plural && !dia.endsWith('s') ? `${dia}s` : dia;
}

/** Hasta qué día después del trasplante el control lo hace la auxiliar. 0: ninguno. */
export function ultimoDiaDelControlDeLaAuxiliar(): number {
  return Number(env.CONTROL_TRASPLANTE_AUXILIAR_HASTA_DIA ?? 0) || 0;
}

/**
 * DESDE QUÉ HORA se atiende un servicio, según el día.
 *
 *   · Lunes a viernes: lo del ESPECIALISTA desde AGENDA_DOCTORA_DESDE (si la
 *     variable está vacía, no hay regla); lo demás, desde que abre el centro
 *     (eso ya lo dice el horario de la base: aquí no hace falta).
 *   · Sábado y domingo: el horario de siempre.
 *
 * `esDeLaDoctora` lo decide quien llama: casi siempre `soloLaDoctora(nombre)`,
 * pero el control de trasplante depende del paciente (ver `laHaceLaDoctora`).
 * `null`: el horario de siempre.
 */
export function horaMinimaDelServicio(
  nombreDelServicio: string | null | undefined,
  diaDeLaSemana: number,
  esDeLaDoctora = soloLaDoctora(nombreDelServicio),
  desde: string = String(env.AGENDA_DOCTORA_DESDE ?? ''),
): string | null {
  if (diaDeLaSemana === 0 || diaDeLaSemana === 6) return null;
  return esDeLaDoctora && desde ? desde : null;
}

/**
 * El TRASPLANTE (la cirugía) solo los fines de semana, si la clínica lo pide
 * (TRASPLANTES_SOLO_FIN_DE_SEMANA): ocupa el día entero.
 */
export function cirugiaFueraDeFinDeSemana(nombreDelServicio: string | null | undefined, diaDeLaSemana: number): boolean {
  const activa = String(env.TRASPLANTES_SOLO_FIN_DE_SEMANA) === 'true';
  return activa && esCirugiaDeTrasplante(nombreDelServicio) && diaDeLaSemana !== 0 && diaDeLaSemana !== 6;
}

export function soloLaDoctora(nombreDelServicio: string | null | undefined): boolean {
  return quienAtiende(nombreDelServicio) === 'medico';
}

export const COMO_SE_DICE: Record<QuienAtiende, string> = {
  medico: 'la doctora',
  auxiliar: 'la auxiliar',
  enfermeria: 'enfermería',
};
