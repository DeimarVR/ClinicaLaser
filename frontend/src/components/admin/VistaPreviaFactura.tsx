'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, Loader2, X } from 'lucide-react';
import { DocumentoImpreso } from '@/components/admin/DocumentoImpreso';
import { api } from '@/lib/apiClient';
import { ETIQUETA_ESTADO, numeroFormateado, type Documento } from '@/lib/facturacion';

/**
 * La factura, tal como se imprime, sin poder tocarla.
 *
 * Nace en Caja: cuando un pago no cuadra, lo primero que se quiere ver es el
 * documento contra el que entró ese dinero, y hasta ahora eso obligaba a
 * apuntar el número, irse a Facturación, buscarlo y volver perdiendo el
 * periodo que se estaba revisando. Aquí se abre encima y se cierra.
 *
 * Es deliberadamente de SOLO LECTURA. Cuadrar una caja es una tarea de
 * comprobar, no de corregir: si desde aquí se pudiera editar la factura, la
 * salida fácil ante un descuadre sería cambiar el documento hasta que las
 * cuentas den, que es exactamente lo que un cierre debe hacer imposible. Para
 * corregir de verdad está el enlace a la factura, que es un paso consciente.
 */
export function VistaPreviaFactura({
  invoiceId,
  onCerrar,
}: {
  invoiceId: string;
  onCerrar: () => void;
}) {
  const [documento, setDocumento] = useState<Documento | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vigente = true;

    void api
      .get<Documento>(`/api/invoices/${invoiceId}`)
      .then((datos) => {
        if (vigente) setDocumento(datos);
      })
      .catch((caught: unknown) => {
        if (vigente) {
          setError(caught instanceof Error ? caught.message : 'No pudimos abrir la factura');
        }
      });

    return () => {
      vigente = false;
    };
  }, [invoiceId]);

  // Escape cierra, como en el resto de los diálogos del panel.
  useEffect(() => {
    function alPulsar(evento: KeyboardEvent) {
      if (evento.key === 'Escape') onCerrar();
    }
    window.addEventListener('keydown', alPulsar);
    return () => window.removeEventListener('keydown', alPulsar);
  }, [onCerrar]);

  return (
    <div className="no-imprimir fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-4 backdrop-blur-sm sm:p-6">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-4">
          <div className="min-w-0">
            <h2 className="font-display text-lg">
              {documento ? numeroFormateado(documento) : 'Factura'}
            </h2>
            {documento && (
              <p className="truncate text-sm text-muted">
                {documento.clientName} · {ETIQUETA_ESTADO[documento.status].texto}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            {/*
              No hay botón de imprimir a propósito. La regla de impresión del
              proyecto oculta todo menos `.hoja`, y este diálogo entero lleva
              `no-imprimir`: imprimir desde aquí sacaría una hoja en blanco.
              Para imprimir está la factura, a un clic de «Abrir».
            */}
            {documento && (
              <Link
                href={`/admin/facturacion/${documento.id}`}
                className="btn-outline px-3 py-2 text-sm"
              >
                <ExternalLink className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Abrir la factura
              </Link>
            )}
            <button
              type="button"
              onClick={onCerrar}
              aria-label="Cerrar la vista previa"
              className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-brand-50"
            >
              <X className="h-5 w-5" strokeWidth={1.8} aria-hidden />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-cream/50 p-4 sm:p-6">
          {error && (
            <p className="rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
          )}

          {!documento && !error && (
            <p className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Abriendo la factura…
            </p>
          )}

          {documento && <DocumentoImpreso documento={documento} />}
        </div>
      </div>
    </div>
  );
}
