import { Header } from '@/components/site/Header';
import { Footer } from '@/components/site/Footer';
import { WhatsAppFab } from '@/components/site/WhatsAppFab';
import { AvisoCookies } from '@/components/site/AvisoCookies';
import { PageTransition } from '@/components/ui/PageTransition';
import { getClinic, getServices } from '@/lib/api';

/**
 * Envoltura de todas las páginas públicas: cabecera, pie y botón de WhatsApp.
 * El panel (/admin) usa su propio layout y no incluye nada de esto.
 */
export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  const [clinic, services] = await Promise.all([getClinic(), getServices()]);

  return (
    <>
      <Header whatsappLink={clinic.whatsappLink} />
      <main id="contenido">
        <PageTransition>{children}</PageTransition>
      </main>
      <Footer clinic={clinic} services={services} />
      <WhatsAppFab href={clinic.whatsappLink} />
      <AvisoCookies />
    </>
  );
}
