import type {
  AvailabilityResponse,
  Clinic,
  InstagramFeed,
  ManagedAppointment,
  PatientProgress,
  Service,
} from './types';
import type { Testimonial } from './types';
import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { toZonedDateKey } from '@/server/lib/datetime';
import {
  MAX_ADVANCE_DAYS,
  getAvailability as calcularDisponibilidad,
} from '@/server/services/availability';
import * as appointments from '@/server/modules/appointments/appointments.service';
import { getPatientProgress as leerSeguimiento } from '@/server/modules/public/tracking.service';
import * as consultas from '@/server/consultas';
import { HORARIO_PUBLICO, SITE } from './config';
import { DOCTOR } from './doctor';
import { buildWhatsAppLink, normalizePhone } from '@/server/lib/phone';
import { medicoPorSlug } from '@/server/modules/medicos/medicos.service';
import { HttpError } from '@/server/lib/httpError';

/**
 * Lectura de datos desde componentes de servidor.
 *
 * SOLO PARA EL SERVIDOR. Importar esto desde un componente cliente arrastraría
 * Prisma al paquete del navegador: las páginas que lo usan son todas
 * componentes de servidor, y así debe seguir.
 *
 * Ya no hay una llamada HTTP de por medio. Antes el sitio pedía los datos a la
 * API por red; ahora comparten proceso, así que se consulta la base directo y
 * se ahorra una vuelta completa por petición.
 *
 * Cada función conserva su valor de respaldo: la portada tiene que renderizar
 * aunque la base no responda. Un centro médico sin web es peor que un centro
 * médico con la web sin el feed de Instagram.
 */

/**
 * Deja el resultado en el mismo JSON que antes viajaba por HTTP.
 *
 * Prisma devuelve objetos `Date`; la API los serializaba a texto ISO al
 * responder, y los componentes están escritos contra eso. Al consultar la base
 * directo desaparecía esa conversión y las fechas llegaban como `Date` a un
 * código que espera cadenas. El build lo cazó en el feed de Instagram, pero el
 * mismo desajuste está en citas, sesiones y seguimiento.
 *
 * La ida y vuelta por JSON reproduce exactamente lo que hacía la respuesta
 * HTTP, así que el contrato con las páginas queda igual que antes. Para estos
 * tamaños de datos el costo no se nota.
 */
function comoJson<T>(valor: unknown): T {
  return JSON.parse(JSON.stringify(valor)) as T;
}

async function seguro<T>(consulta: () => Promise<unknown>, respaldo: T): Promise<T> {
  try {
    return comoJson<T>(await consulta());
  } catch {
    return respaldo;
  }
}

const FALLBACK_CLINIC: Clinic = {
  name: SITE.name,
  address: SITE.addressFallback,
  timezone: 'America/Bogota',
  whatsapp: SITE.whatsappFallback,
  whatsappLink: `https://wa.me/${SITE.whatsappFallback}`,
  instagram: SITE.instagramUrl,
  instagramUser: SITE.instagram,
};

export async function getClinic(): Promise<Clinic> {
  try {
    return await consultas.clinicInfo();
  } catch {
    return FALLBACK_CLINIC;
  }
}

/** El WhatsApp del doctor: el que está conectado en Configuración > Médicos. */
export async function getDoctorWhatsapp(): Promise<{ numero: string; link: string }> {
  const numero = await seguro(
    async () => normalizePhone((await medicoPorSlug('doctor'))?.whatsappNumber || DOCTOR.whatsappFallback),
    DOCTOR.whatsappFallback as string,
  );
  return { numero, link: buildWhatsAppLink(numero, DOCTOR.mensaje) };
}

/**
 * Imágenes del inicio, si el centro subió alguna desde el panel.
 *
 * Si falla la consulta devuelve todo en `null` y las secciones caen en sus
 * marcadores: que la base no responda no puede dejar la portada en blanco.
 */
export async function getImagenesDelSitio(): Promise<{
  hero: string | null;
  nosotros: string | null;
}> {
  return seguro(() => consultas.imagenesDelSitio(), { hero: null, nosotros: null });
}

/**
 * El horario en que la clínica abre al público, para la web y para Google: día
 * (0 = domingo) → apertura y cierre. Es fijo (`HORARIO_PUBLICO`) y no sale de
 * la agenda: por la tarde hay citas, pero la puerta no está abierta (nota de
 * voz de la clínica, 29/12/2026). Las horas reservables siguen saliendo de la
 * tabla de horarios.
 */
export async function getHorario(): Promise<HorarioDelCentro | null> {
  return Object.fromEntries(HORARIO_PUBLICO.dias.map((dia) => [dia, HORARIO_PUBLICO.franja]));
}

export type HorarioDelCentro = Record<
  number,
  { open: string; close: string; breakStart?: string; breakEnd?: string } | undefined
>;

/**
 * Un tratamiento con texto de prueba («test plasma») no se muestra en la web.
 * Sigue en el panel y en la agenda, y vuelve a salir al corregirle el texto.
 */
const esDePrueba = (service: { shortDesc: string | null }) => /\btest\b/i.test(service.shortDesc ?? '');

export async function getServices(): Promise<Service[]> {
  const services = await seguro<Service[]>(() => consultas.listServices(), []);
  return services.filter((service) => !esDePrueba(service));
}

export async function getService(slug: string): Promise<Service | null> {
  const service = await seguro<Service | null>(() => consultas.getServiceBySlug(slug), null);
  return service && !esDePrueba(service) ? service : null;
}

export async function getInstagramFeed(take = 8): Promise<InstagramFeed> {
  return seguro<InstagramFeed>(() => consultas.instagramFeed(take), {
    username: SITE.instagram,
    profileUrl: SITE.instagramUrl,
    items: [],
  });
}

export async function getTestimonials(): Promise<Testimonial[]> {
  return seguro(() => consultas.listTestimonials(), []);
}

export async function getAvailability(
  serviceId: string,
  days = 14,
): Promise<AvailabilityResponse | null> {
  return seguro(async () => {
    const service = await prisma.service.findFirst({
      where: { OR: [{ id: serviceId }, { slug: serviceId }], active: true, published: true },
    });
    if (!service) return null;

    return {
      service: { id: service.id, name: service.name, durationMin: service.durationMin },
      timezone: env.CLINIC_TIMEZONE,
      maxAdvanceDays: MAX_ADVANCE_DAYS,
      days: await calcularDisponibilidad({
        fromDate: toZonedDateKey(new Date(), env.CLINIC_TIMEZONE),
        days,
        durationMin: service.durationMin,
        servicio: service.name,
        enLaWeb: true,
      }),
    };
  }, null);
}

export async function getAppointmentByToken(token: string): Promise<ManagedAppointment | null> {
  return seguro(() => appointments.getByManageToken(token), null);
}

/**
 * `null` es SOLO «ese enlace no existe». Un fallo de la base lanza: antes
 * también salía como enlace inválido y se le pedía al paciente un enlace
 * nuevo cuando el suyo estaba bien.
 */
export async function getPatientProgress(token: string): Promise<PatientProgress | null> {
  try {
    return comoJson<PatientProgress>(await leerSeguimiento(token));
  } catch (fallo) {
    if (fallo instanceof HttpError && fallo.status === 404) return null;
    throw fallo;
  }
}
