import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Firmar consentimiento', robots: { index: false, follow: false } };

export default function FirmarLayout({ children }: { children: React.ReactNode }) {
  return children;
}
