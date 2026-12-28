/**
 * LOS DOS MÉDICOS DE LA CLÍNICA (23/12/2026).
 *
 * Clinilaser son dos consultas en un mismo lugar: la doctora (capilar) y el
 * doctor (estética). Cada tratamiento es de uno de los dos, y de eso sale todo
 * lo demás: en qué agenda cae la cita, con qué horario, en qué numeración se
 * factura y en qué caja entra la plata.
 *
 * La recepción ve a los dos y cambia con el selector del panel («Doctora |
 * Doctor | Todos»), que llega a la API como `?medico=<slug>`. Un usuario que ES
 * uno de los médicos no elige: ve siempre lo suyo, mande lo que mande.
 *
 * Lo que no dice de quién es (un tratamiento viejo, una prueba) es del médico
 * por defecto, la doctora: era la única antes de separar.
 */
import type { NextRequest } from 'next/server';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import type { AuthPayload } from '@/server/http';

export interface HorarioDelDia {
  open: string;
  close: string;
  breakStart?: string;
  breakEnd?: string;
  /** Hasta qué hora lo ofrecen la web y el bot; después, solo el panel. */
  webUntil?: string;
}

export type HorarioSemanal = Partial<Record<number, HorarioDelDia>>;

export interface Medico {
  id: string;
  slug: string;
  name: string;
  label: string;
  specialty: string;
  color: string;
  sortOrder: number;
  isDefault: boolean;
  /** Null: vale el horario del centro. */
  horario: HorarioSemanal | null;
  slotStepMin: number;
  capacity: number;
  usesGoogleCalendar: boolean;
  billingName: string | null;
  billingDocument: string | null;
  billingAddress: string | null;
  billingPhone: string | null;
  billingEmail: string | null;
  invoiceSeries: string;
  /** Su línea de WhatsApp (ver `whatsapp/lineas.ts`). Nulo = la de la doctora. */
  whatsappPhoneId: string | null;
  whatsappNumber: string | null;
  whatsappNotifyPhone: string | null;
}

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Lee el horario guardado sin confiar en él: lo que no tenga forma de horario se ignora. */
export function leerHorario(crudo: unknown): HorarioSemanal | null {
  if (!crudo || typeof crudo !== 'object') return null;
  const salida: HorarioSemanal = {};
  for (const [clave, valor] of Object.entries(crudo as Record<string, unknown>)) {
    const dia = Number(clave);
    if (!Number.isInteger(dia) || dia < 0 || dia > 6 || !valor || typeof valor !== 'object') continue;
    const v = valor as Record<string, unknown>;
    if (typeof v.open !== 'string' || typeof v.close !== 'string' || !HORA.test(v.open) || !HORA.test(v.close)) continue;
    const dato: HorarioDelDia = { open: v.open, close: v.close };
    if (typeof v.breakStart === 'string' && typeof v.breakEnd === 'string' && HORA.test(v.breakStart) && HORA.test(v.breakEnd)) {
      dato.breakStart = v.breakStart;
      dato.breakEnd = v.breakEnd;
    }
    if (typeof v.webUntil === 'string' && HORA.test(v.webUntil)) dato.webUntil = v.webUntil;
    salida[dia] = dato;
  }
  return salida;
}

type FilaMedico = Prisma.ProfessionalGetPayload<Record<string, never>>;

function aMedico(fila: FilaMedico): Medico {
  return {
    id: fila.id,
    slug: fila.slug,
    name: fila.name,
    label: fila.label,
    specialty: fila.specialty,
    color: fila.color,
    sortOrder: fila.sortOrder,
    isDefault: fila.isDefault,
    horario: leerHorario(fila.hours),
    slotStepMin: Math.min(Math.max(fila.slotStepMin, 5), 240),
    capacity: Math.min(Math.max(fila.capacity, 1), 20),
    usesGoogleCalendar: fila.usesGoogleCalendar,
    billingName: fila.billingName,
    billingDocument: fila.billingDocument,
    billingAddress: fila.billingAddress,
    billingPhone: fila.billingPhone,
    billingEmail: fila.billingEmail,
    invoiceSeries: fila.invoiceSeries,
    whatsappPhoneId: fila.whatsappPhoneId?.trim() || null,
    whatsappNumber: fila.whatsappNumber?.trim() || null,
    whatsappNotifyPhone: fila.whatsappNotifyPhone?.trim() || null,
  };
}

/**
 * Una lectura corta en memoria: el selector, la agenda y la disponibilidad
 * preguntan por los médicos muchas veces por petición, y cambian casi nunca.
 */
let cache: { hasta: number; medicos: Medico[] } | null = null;
const VIGENCIA_MS = 30_000;

export function olvidarMedicos(): void {
  cache = null;
}

export async function listarMedicos(opciones: { incluirInactivos?: boolean } = {}): Promise<Medico[]> {
  if (!opciones.incluirInactivos && cache && cache.hasta > Date.now()) return cache.medicos;
  const filas = await prisma.professional.findMany({
    where: opciones.incluirInactivos ? {} : { active: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  const medicos = filas.map(aMedico);
  if (!opciones.incluirInactivos) cache = { hasta: Date.now() + VIGENCIA_MS, medicos };
  return medicos;
}

/** El médico de lo que no dice de quién es. Null solo si la tabla está vacía. */
export async function medicoPorDefecto(): Promise<Medico | null> {
  const medicos = await listarMedicos();
  return medicos.find((m) => m.isDefault) ?? medicos[0] ?? null;
}

export async function medicoPorId(id: string | null | undefined): Promise<Medico | null> {
  if (!id) return medicoPorDefecto();
  const medicos = await listarMedicos();
  return medicos.find((m) => m.id === id) ?? (await medicoPorDefecto());
}

export async function medicoPorSlug(slug: string | null | undefined): Promise<Medico | null> {
  if (!slug) return null;
  const medicos = await listarMedicos();
  return medicos.find((m) => m.slug === slug) ?? null;
}

/**
 * El médico de un tratamiento, por id o por nombre (el bot y la agenda vieja
 * hablan por nombre). Sin tratamiento, o si no dice de quién es, el de por
 * defecto.
 */
export async function medicoDelServicio(servicio: { id?: string | null; name?: string | null } | null | undefined): Promise<Medico | null> {
  if (!servicio?.id && !servicio?.name) return medicoPorDefecto();
  const fila = await prisma.service.findFirst({
    where: servicio.id ? { id: servicio.id } : { name: { equals: servicio.name ?? '', mode: 'insensitive' } },
    select: { professionalId: true },
  });
  return medicoPorId(fila?.professionalId ?? null);
}

/* ---------------------------------------------------------------------------
 * El filtro de cada petición del panel.
 * ------------------------------------------------------------------------- */

const usuarioMedico = new Map<string, { hasta: number; medicoId: string | null }>();

export function olvidarUsuarioMedico(userId: string): void {
  usuarioMedico.delete(userId);
}

/** El médico que ES el usuario, si es uno de ellos. */
export async function medicoDelUsuario(userId: string): Promise<string | null> {
  const guardado = usuarioMedico.get(userId);
  if (guardado && guardado.hasta > Date.now()) return guardado.medicoId;
  const fila = await prisma.user.findUnique({ where: { id: userId }, select: { professionalId: true } });
  const medicoId = fila?.professionalId ?? null;
  usuarioMedico.set(userId, { hasta: Date.now() + VIGENCIA_MS, medicoId });
  return medicoId;
}

/** Quien es de un solo médico no cambia el WhatsApp del otro, aunque sea administración (28/12). */
export async function exigirQueSeaSuMedico(sesion: AuthPayload, medicoId: string): Promise<void> {
  const propio = await medicoDelUsuario(sesion.sub);
  if (propio && propio !== medicoId) throw HttpError.forbidden('Tu usuario solo puede cambiar lo de su médico.');
}

/**
 * De qué médico pide ver esta petición. Null = de todos.
 *
 * El usuario que es médico ve lo suyo siempre: no hay parámetro que le abra lo
 * del otro. La recepción y la administración eligen con `?medico=`; un slug que
 * no existe es un error, no «todos»: mostrar todo cuando se pidió uno es justo
 * el tipo de confusión que el selector existe para evitar.
 */
export async function filtroDeMedico(req: NextRequest, sesion: AuthPayload): Promise<string | null> {
  const propio = await medicoDelUsuario(sesion.sub);
  if (propio) return propio;
  /* El selector del panel viaja como encabezado; la dirección también vale (descargas, enlaces). */
  const pedido = req.nextUrl.searchParams.get('medico') || req.headers.get('x-medico');
  if (!pedido || pedido === 'todos') return null;
  const medico = await medicoPorSlug(pedido);
  if (!medico) throw HttpError.badRequest('Ese médico no existe');
  return medico.id;
}

/**
 * La condición para los tratamientos de un médico. Lo que no dice de quién es
 * cuenta como del médico por defecto.
 */
export async function dondeServicioDe(medicoId: string): Promise<Prisma.ServiceWhereInput> {
  const porDefecto = await medicoPorDefecto();
  return porDefecto?.id === medicoId
    ? { OR: [{ professionalId: medicoId }, { professionalId: null }] }
    : { professionalId: medicoId };
}

/** Las citas del médico que pide ver esta petición; sin médico, todas. */
export async function dondeCitaDe(medicoId: string | null): Promise<Prisma.AppointmentWhereInput> {
  return medicoId ? { service: await dondeServicioDe(medicoId) } : {};
}

/**
 * El usuario que ES un médico no abre lo del otro ni con el enlace directo. Se
 * contesta como si no existiera. Quien no es médico (recepción) pasa siempre.
 */
export async function exigirQueSeaSuyo(sesion: AuthPayload, medicoId: string | null | undefined): Promise<void> {
  const propio = await medicoDelUsuario(sesion.sub);
  if (!propio) return;
  const deQuien = medicoId ?? (await medicoPorDefecto())?.id;
  if (deQuien !== propio) throw HttpError.notFound('No encontramos eso en tu cuenta');
}
