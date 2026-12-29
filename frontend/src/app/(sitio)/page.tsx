import type { Metadata } from 'next';
import { Hero } from '@/components/sections/Hero';
import { Treatments } from '@/components/sections/Treatments';
import { Medicos } from '@/components/sections/Medicos';
import { About } from '@/components/sections/About';
import { Presentacion } from '@/components/sections/Presentacion';
import { Visitanos } from '@/components/sections/Visitanos';
import { Process } from '@/components/sections/Process';
import { TrackingTeaser } from '@/components/sections/TrackingTeaser';
import { FUNCIONES, hayEspecialista } from '@/lib/config';
import { Results } from '@/components/sections/Results';
import { InstagramFeed } from '@/components/sections/InstagramFeed';
import { Testimonials } from '@/components/sections/Testimonials';
import { CallToAction } from '@/components/sections/CallToAction';
import { Section } from '@/components/ui/Section';
import { Accordion } from '@/components/ui/Accordion';
import { FAQS, RESULTADOS, SITE } from '@/lib/config';
import {
  comoScript,
  compartir,
  datosDeLaClinica,
  datosDeLasPreguntas,
  datosDelSitio,
} from '@/lib/seo';
import {
  getClinic,
  getDoctorWhatsapp,
  getHorario,
  getImagenesDelSitio,
  getInstagramFeed,
  getServices,
  getTestimonials,
} from '@/lib/api';

/**
 * La dirección OFICIAL de la portada. Sin esto, con www y sin www —y la web
 * vieja— competían como si fueran páginas distintas. Ver `lib/seo.ts`.
 */
export const metadata: Metadata = {
  alternates: { canonical: '/' },
  openGraph: compartir('/', {
    title: `${SITE.name} · ${SITE.tagline} en ${SITE.city}`,
    description: SITE.description,
  }),
};

/** La landing se regenera cada 5 minutos; el feed de Instagram tiene su propio ciclo. */
export const revalidate = 300;

export default async function HomePage() {
  const [clinic, services, feed, testimonials, imagenes, horario, doctor] = await Promise.all([
    getClinic(),
    getServices(),
    getInstagramFeed(8),
    getTestimonials(),
    getImagenesDelSitio(),
    getHorario(),
    getDoctorWhatsapp(),
  ]);

  // Lo que leen Google, Bing y las IA que buscan por ellos: ver `lib/seo.ts`.
  const datos = [
    datosDeLaClinica(clinic, services, horario, imagenes.hero),
    datosDelSitio(),
    // Sin preguntas confirmadas no se publica un FAQ vacío para Google.
    ...(FAQS.length ? [datosDeLasPreguntas()] : []),
  ];

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={comoScript(datos)} />

      {/* Sin foto propia, cada sección lleva el recuadro azul de la marca. */}
      <Hero
        whatsappLink={clinic.whatsappLink}
        imageUrl={imagenes.hero ?? undefined}
        services={services}
      />
      <Presentacion />
      <Treatments services={services} whatsappLink={clinic.whatsappLink} />
      <Medicos whatsappDoctora={clinic.whatsappLink} whatsappDoctor={doctor.link} />
      <Process imageUrl={imagenes.nosotros ?? undefined} />
      {hayEspecialista && <About imageUrl={imagenes.nosotros ?? undefined} />}
      {FUNCIONES.seguimientoPaciente && <TrackingTeaser />}
      {/* Sin casos autorizados todavía, la portada no muestra una galería vacía. */}
      {RESULTADOS.length > 0 && <Results cases={RESULTADOS} limit={2} />}
      <InstagramFeed feed={feed} />
      <Testimonials testimonials={testimonials} />

      {FAQS.length > 0 && (
      <Section
        id="preguntas"
        title="Preguntas frecuentes"
        intro="Si la tuya no está aquí, escríbenos por WhatsApp y te respondemos."
      >
        <div className="mx-auto max-w-3xl">
          <Accordion items={FAQS} />
        </div>
      </Section>
      )}

      <CallToAction whatsappLink={clinic.whatsappLink} />
      <Visitanos clinic={clinic} horario={horario} />
    </>
  );
}
