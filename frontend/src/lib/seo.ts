import type { Metadata } from 'next';
import type { Clinic, Service } from './types';
import type { HorarioDelCentro } from './api';
import { FAQS, LEGAL, SITE, SOCIAL } from './config';
import { DOCTOR, RUTA_DOCTOR } from './doctor';

/**
 * LO QUE LEEN LOS BUSCADORES (y las IA que buscan por ellos).
 *
 * Por qué existe: el 15/10 se le preguntó a ChatGPT por «la página de
 * Clinilaser» y devolvió una tienda de otra empresa; en Google, de este
 * dominio solo estaba indexada la portada, y lo que salía primero era la web
 * anterior (clinilaser.vercel.app). Una IA que busca no «conoce» la web: lee lo
 * que Google y Bing tienen de ella. Así que lo que se cuida aquí es que cada
 * página diga sin ambigüedad qué es, de quién es y cuál es su dirección
 * oficial:
 *
 *   · el canónico de cada página (la www, siempre la misma);
 *   · los datos estructurados de la clínica, completos y con el horario de la
 *     agenda —la misma tabla con que se agenda, no uno escrito a mano—;
 *   · el nombre del sitio, para que Google lo enseñe como «Clinilaser» y no
 *     como el dominio;
 *   · las preguntas frecuentes y cada tratamiento, ligados a la clínica.
 *
 * Todo sale de los datos ya publicados en la web: aquí no se escribe nada que
 * no esté también en pantalla.
 */

/** La URL absoluta y oficial de una ruta del sitio: `canonica('/contacto')`. */
export function canonica(ruta = '/'): string {
  const base = SITE.url.replace(/\/+$/, '');
  return ruta === '/' ? base : `${base}${ruta.startsWith('/') ? ruta : `/${ruta}`}`;
}

/**
 * La imagen de `app/opengraph-image.tsx`, dicha a mano. Next la debería poner
 * sola, pero en cuanto una página trae su propio `openGraph` deja de hacerlo
 * (comprobado en el build: ninguna página la llevaba).
 */
export const IMAGEN_PARA_COMPARTIR = {
  url: '/opengraph-image',
  width: 1200,
  height: 630,
  alt: `${SITE.name} · ${SITE.tagline} en ${SITE.city}`,
};

/**
 * El `openGraph` de una página. En Next, el de una página REEMPLAZA entero al
 * del layout: poner solo `{ url }` borraba el nombre del sitio, el idioma y la
 * imagen del enlace compartido. Esto los vuelve a poner.
 */
export function compartir(
  ruta: string,
  extra: { title?: string; description?: string } = {},
): NonNullable<Metadata['openGraph']> {
  return {
    type: 'website',
    locale: 'es_CO',
    siteName: SITE.name,
    url: ruta,
    images: [IMAGEN_PARA_COMPARTIR],
    ...extra,
  };
}

/** El id con que las demás piezas se refieren a la clínica. */
const ID_CLINICA = () => `${canonica('/')}#clinica`;
const ID_SITIO = () => `${canonica('/')}#sitio`;

const DIAS_SCHEMA = [
  'https://schema.org/Sunday',
  'https://schema.org/Monday',
  'https://schema.org/Tuesday',
  'https://schema.org/Wednesday',
  'https://schema.org/Thursday',
  'https://schema.org/Friday',
  'https://schema.org/Saturday',
];

/**
 * El horario en el formato de schema.org. Con pausa de almuerzo, el día va en
 * dos tramos: decir «de 8 a 6» cuando a mediodía se cierra es mandar a alguien
 * a la puerta cerrada.
 */
function horarioParaSchema(horario: HorarioDelCentro | null) {
  if (!horario) return undefined;
  const tramos: Array<{
    '@type': string;
    dayOfWeek: string;
    opens: string;
    closes: string;
  }> = [];
  for (let dia = 0; dia < 7; dia += 1) {
    const h = horario[dia];
    if (!h) continue;
    const partes =
      h.breakStart && h.breakEnd
        ? [
            [h.open, h.breakStart],
            [h.breakEnd, h.close],
          ]
        : [[h.open, h.close]];
    for (const [opens, closes] of partes) {
      if (opens < closes) {
        tramos.push({
          '@type': 'OpeningHoursSpecification',
          dayOfWeek: DIAS_SCHEMA[dia],
          opens,
          closes,
        });
      }
    }
  }
  return tramos.length ? tramos : undefined;
}

/**
 * La dirección para Google: la del entorno (CLINIC_ADDRESS) y, si no hay, la
 * de respaldo del sitio. Sin la ciudad al final: va aparte, en
 * `addressLocality`.
 */
export function direccionCompleta(clinic: Clinic): string {
  const elegida = clinic.address.trim() || SITE.addressFallback;
  return elegida.replace(/,?\s*Pasto\.?$/i, '');
}

/** La clínica: qué es, dónde está, cuándo abre y por dónde se la encuentra. */
export function datosDeLaClinica(
  clinic: Clinic,
  services: Service[],
  horario: HorarioDelCentro | null,
  imagen?: string | null,
) {
  return {
    '@context': 'https://schema.org',
    '@type': ['MedicalClinic', 'LocalBusiness'],
    '@id': ID_CLINICA(),
    name: SITE.name,
    alternateName: ['Clinilaser Capilar', 'Clinilaser Pasto'],
    description: SITE.description,
    url: canonica('/'),
    logo: canonica('/logo.png'),
    image: imagen || canonica('/logo.png'),
    telephone: `+${clinic.whatsapp}`,
    email: LEGAL.correoDatos || undefined,
    address: {
      '@type': 'PostalAddress',
      streetAddress: direccionCompleta(clinic),
      addressLocality: 'Pasto',
      addressRegion: 'Nariño',
      addressCountry: 'CO',
    },
    areaServed: [
      { '@type': 'City', name: 'Pasto' },
      { '@type': 'AdministrativeArea', name: 'Nariño' },
    ],
    hasMap: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
      `${SITE.name} ${direccionCompleta(clinic)}`,
    )}`,
    openingHoursSpecification: horarioParaSchema(horario),
    sameAs: SOCIAL.map((red) => red.url),
    medicalSpecialty: 'Dermatology',
    availableService: services.map((service) => ({
      '@type': 'MedicalProcedure',
      name: service.name,
      description: service.shortDesc,
      url: canonica(`/servicios/${service.slug}`),
    })),
  };
}

/**
 * El sitio en sí. Es lo que usa Google para escribir «Clinilaser» encima
 * del resultado en vez del dominio, y lo que liga la web a la clínica.
 */
export function datosDelSitio() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': ID_SITIO(),
    name: SITE.name,
    alternateName: ['Clinilaser', 'Clinilaser Pasto'],
    url: canonica('/'),
    inLanguage: 'es-CO',
    publisher: { '@id': ID_CLINICA() },
  };
}

/** Las preguntas frecuentes de la portada, tal como se ven en ella. */
export function datosDeLasPreguntas() {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQS.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: { '@type': 'Answer', text: faq.answer },
    })),
  };
}

/** El doctor, ligado a la clínica. Sin especialidad: la clínica no la ha confirmado. */
export function datosDelDoctor(whatsapp: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Person',
    name: DOCTOR.nombre,
    url: canonica(RUTA_DOCTOR),
    telephone: `+${whatsapp}`,
    worksFor: { '@id': ID_CLINICA() },
  };
}

/** Un tratamiento, ligado a la clínica que lo hace, con su ruta de migas. */
export function datosDelTratamiento(service: Service) {
  const url = canonica(`/servicios/${service.slug}`);
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'MedicalProcedure',
      '@id': `${url}#tratamiento`,
      name: service.name,
      description: service.shortDesc,
      url,
      ...(service.imageUrl ? { image: service.imageUrl } : {}),
      provider: { '@id': ID_CLINICA() },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: SITE.name,
          item: canonica('/'),
        },
        { '@type': 'ListItem', position: 2, name: service.name, item: url },
      ],
    },
  ];
}

/**
 * Para meter datos estructurados en una página. `<` se escapa: un texto del
 * panel con «</script>» cerraría la etiqueta y lo que siguiera se ejecutaría.
 */
export function comoScript(datos: unknown): { __html: string } {
  return { __html: JSON.stringify(datos).replace(/</g, '\\u003c') };
}
