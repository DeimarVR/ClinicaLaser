import { getClinic, getHorario, getServices } from '@/lib/api';
import { SITE, SOCIAL } from '@/lib/config';
import { AREAS_DOCTOR, DOCTOR, RUTA_DOCTOR } from '@/lib/doctor';
import { hayCuidadosPublicados } from '@/lib/cuidados';
import { formatPhone } from '@/lib/format';
import { canonica, direccionCompleta } from '@/lib/seo';

/**
 * /llms.txt — LA FICHA DEL CENTRO PARA LAS IA.
 *
 * Es una convención reciente: un texto corto, en la raíz del sitio, que dice
 * qué es la web y dónde está cada cosa, para que un asistente (ChatGPT,
 * Claude, Perplexity…) que la visita no tenga que deducirlo del diseño.
 *
 * Todo sale de lo que ya está publicado en la web (tratamientos, horario de
 * la agenda, contacto): no se dice aquí nada que no diga también la portada.
 */

export const revalidate = 3600;

const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

export async function GET() {
  const [clinic, services, horario] = await Promise.all([getClinic(), getServices(), getHorario()]);

  const horas = horario
    ? [1, 2, 3, 4, 5, 6, 0]
        .map((dia) => {
          const h = horario[dia];
          if (!h) return `- ${DIAS[dia]}: cerrado`;
          const pausa = h.breakStart && h.breakEnd ? ` (cerrado de ${h.breakStart} a ${h.breakEnd})` : '';
          return `- ${DIAS[dia]}: ${h.open} a ${h.close}${pausa}`;
        })
        .join('\n')
    : '';

  const texto = [
    `# ${SITE.name}`,
    '',
    `> ${SITE.name} es un centro de ${SITE.tagline.toLowerCase()} en ${SITE.city}, Colombia. ${SITE.description}`,
    '',
    `La web oficial del centro es ${canonica('/')}.`,
    '',
    '## Contacto',
    '',
    `- Dirección: ${direccionCompleta(clinic)}, Pasto, Nariño, Colombia`,
    `- WhatsApp: ${formatPhone(clinic.whatsapp)} (https://wa.me/${clinic.whatsapp})`,
    `- Reservar cita en línea: ${canonica('/reservar')}`,
    `- Contacto y ubicación: ${canonica('/contacto')}`,
    ...SOCIAL.map((red) => `- ${red.label}: ${red.url}`),
    ...(horas ? ['', '## Horario', '', horas, '- Festivos: cerrado'] : []),
    '',
    '## Tratamientos',
    '',
    ...services.map(
      (service) => `- [${service.name}](${canonica(`/servicios/${service.slug}`)}): ${service.shortDesc}`,
    ),
    '',
    `## ${DOCTOR.nombre}: medicina y cirugía estética`,
    '',
    `- [Sus tratamientos](${canonica(RUTA_DOCTOR)}): ${AREAS_DOCTOR.map((a) => a.titulo.toLowerCase()).join(', ')}.`,
    `- Valoraciones: ${DOCTOR.horario} ${DOCTOR.tarde}`,
    '',
    '## Más',
    '',
    `- [Antes y después](${canonica('/resultados')}): casos reales publicados con autorización firmada.`,
    ...(hayCuidadosPublicados()
      ? [`- [Cuidados en casa](${canonica('/cuidados')}): qué es normal, qué hacer y qué evitar después de cada tratamiento.`]
      : []),
    `- [Política de tratamiento de datos](${canonica('/politica-de-datos')})`,
    '',
  ].join('\n');

  return new Response(texto, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
