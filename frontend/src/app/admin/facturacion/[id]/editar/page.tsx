'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { FacturaForm } from '@/components/admin/FacturaForm';
import { api } from '@/lib/apiClient';
import { numeroFormateado, type Documento } from '@/lib/facturacion';

export default function EditarDocumentoPage({ params }: { params: { id: string } }) {
  const [documento, setDocumento] = useState<Documento | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<Documento>(`/api/invoices/${params.id}`)
      .then(setDocumento)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'No pudimos cargar el documento'),
      );
  }, [params.id]);

  if (error) {
    return <p className="rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>;
  }

  if (!documento) {
    return (
      <div className="flex items-center gap-3 py-20 text-muted">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        Cargando…
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl">
      <Link
        href={`/admin/facturacion/${documento.id}`}
        className="mb-6 inline-flex items-center gap-2 text-sm text-muted transition-colors hover:text-brand-800"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
        Volver al documento
      </Link>

      <h1 className="text-3xl">Editar {numeroFormateado(documento)}</h1>
      <p className="mb-8 mt-2 text-muted">
        El número y la serie no cambian. Los conceptos se reemplazan por completo al guardar.
      </p>

      <FacturaForm documento={documento} />
    </div>
  );
}
