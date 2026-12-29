import type { Metadata } from 'next';
import Image from 'next/image';
import { enlaceAlMapa } from '@/components/sections/Visitanos';
import { getClinic, getDoctorWhatsapp } from '@/lib/api';
import { SITE } from '@/lib/config';
import { AREAS_DOCTOR, DOCTOR, MAS_PEDIDOS, RUTA_DOCTOR, TECNOLOGIAS_LASER } from '@/lib/doctor';
import { formatPhone } from '@/lib/format';
import { comoScript, compartir, datosDelDoctor } from '@/lib/seo';

const TITULO = 'Medicina y cirugía estética en Pasto';
const DESCRIPCION = `${DOCTOR.nombre} en Clinilaser Pasto: cirugía estética, medicina estética, tratamientos láser y estética corporal. Pide tu valoración.`;

export const metadata: Metadata = {
  title: TITULO,
  description: DESCRIPCION,
  alternates: { canonical: RUTA_DOCTOR },
  openGraph: compartir(RUTA_DOCTOR, { title: `${TITULO} · ${SITE.name}`, description: DESCRIPCION }),
};

export const revalidate = 300;

export default async function MedicinaEsteticaPage() {
  const [clinic, whatsapp] = await Promise.all([getClinic(), getDoctorWhatsapp()]);

  const datos = [
    { titulo: 'Valoración', texto: `${DOCTOR.valoracion}. Se descuenta del valor de tu tratamiento.` },
    { titulo: 'Horario', texto: `${DOCTOR.horario} Sin cita te atienden por orden de llegada. ${DOCTOR.tarde}` },
    { titulo: 'Virtual', texto: 'También puedes hacer la valoración por videollamada, con pago por adelantado.' },
  ];

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={comoScript(datosDelDoctor(whatsapp.numero))} />

      <section className="bg-brand-900 pb-16 pt-32 text-on-deep sm:pb-20 sm:pt-44">
        <div className="shell">
          <div className="mb-7 flex items-center gap-5">
            <Image
              src={DOCTOR.foto}
              alt={DOCTOR.nombre}
              width={176}
              height={176}
              priority
              className="h-24 w-24 shrink-0 rounded-full object-cover sm:h-32 sm:w-32"
            />
            <p className="eyebrow-deep">{DOCTOR.nombre}</p>
          </div>
          <h1 className="max-w-[14ch] text-[2.7rem] leading-[1.02] text-white sm:text-6xl lg:text-7xl">
            Medicina y cirugía estética
          </h1>
          <div className="mt-9 flex flex-wrap items-center gap-x-6 gap-y-4">
            <a
              href={whatsapp.link}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-on-dark px-7 py-3.5 text-base"
            >
              Pedir valoración por WhatsApp
            </a>
            <span className="text-on-deep-muted">{formatPhone(whatsapp.numero)}</span>
          </div>

          <dl className="mt-14 grid gap-x-10 border-b border-white/15 md:grid-cols-3 md:border-b-0">
            {datos.map((dato) => (
              <div key={dato.titulo} className="border-t border-white/15 py-5">
                <dt className="font-sub text-lg font-bold text-white">{dato.titulo}</dt>
                <dd className="mt-1.5 leading-relaxed text-on-deep-muted">{dato.texto}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="bg-brand-100 py-16 sm:py-20">
        <div className="shell">
          <h2 className="text-3xl sm:text-4xl">Nuevos y más pedidos</h2>
          <ul className="mt-8 flex flex-wrap gap-2.5">
            {MAS_PEDIDOS.map((nombre) => (
              <li key={nombre} className="rounded-3xl bg-surface px-5 py-3 font-medium leading-snug text-brand-700">
                {nombre}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="shell py-16 sm:py-24">
        {AREAS_DOCTOR.map((area) => (
          <section
            key={area.id}
            id={area.id}
            className="grid scroll-mt-24 gap-6 border-t border-line py-10 first:border-t-0 first:pt-0 sm:py-14 lg:grid-cols-[1fr_1.7fr] lg:gap-16"
          >
            <h2 className="text-[1.75rem] leading-tight sm:text-4xl">{area.titulo}</h2>
            <ul className="gap-x-12 sm:columns-2">
              {area.tratamientos.map((nombre) => (
                <li key={nombre} className="break-inside-avoid py-2 text-[1.05rem] leading-snug">
                  {nombre}
                </li>
              ))}
            </ul>
          </section>
        ))}

        <section className="card mt-4 p-7 sm:p-10">
          <h2 className="text-2xl sm:text-3xl">Equipos láser</h2>
          <p className="mt-4 text-lg leading-relaxed text-muted">{TECNOLOGIAS_LASER.join(' · ')}</p>
        </section>
      </div>

      <section className="shell pb-20 sm:pb-28">
        <div className="rounded-[2rem] bg-brand-700 px-7 py-12 text-white sm:px-12 sm:py-16">
          <h2 className="text-[2.2rem] leading-[1.04] text-white sm:text-5xl">Pide tu valoración</h2>
          <p className="mt-4 max-w-[34em] text-lg leading-relaxed text-on-deep">
            Edificio Clinilaser, {clinic.address}. Timbra en el videoportero, a la derecha de la puerta, y sube al
            tercer piso.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a
              href={whatsapp.link}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-on-dark px-7 py-3.5 text-base"
            >
              Escribir por WhatsApp
            </a>
            <a
              href={enlaceAlMapa(clinic)}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-line-light px-7 py-3.5 text-base"
            >
              Cómo llegar
            </a>
          </div>
        </div>
      </section>
    </>
  );
}
