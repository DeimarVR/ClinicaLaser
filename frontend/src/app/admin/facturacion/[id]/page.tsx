'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Ban, Loader2, Mail, Pencil, Printer, Trash2 } from 'lucide-react';
import { BorrarFacturaDialog } from '@/components/admin/BorrarFacturaDialog';
import { EnviarFacturaCorreo, cuando } from '@/components/admin/EnviarFacturaCorreo';
import { DocumentoImpreso } from '@/components/admin/DocumentoImpreso';
import { api } from '@/lib/apiClient';
import { ETIQUETA_ESTADO, numeroFormateado, type Documento } from '@/lib/facturacion';
import { PagosDeFactura } from '@/components/admin/PagosDeFactura';
import type { AdminUser } from '@/lib/types';
import { confirmar } from '@/components/admin/Dialogo';

export default function DetalleDocumentoPage({ params }: { params: { id: string } }) {
  const [documento, setDocumento] = useState<Documento | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const [esAdmin, setEsAdmin] = useState(false);
  const [borrando, setBorrando] = useState(false);
  /* «Enviar por correo» (5/11): el diálogo y el último envío, para decirlo arriba. */
  const [porCorreo, setPorCorreo] = useState(false);
  const [ultimoEnvio, setUltimoEnvio] = useState<{ para: string; en: string } | null>(null);
  const router = useRouter();

  useEffect(() => {
    void api
      .get<{ ultimoEnvio: { para: string; en: string } | null }>(`/api/invoices/${params.id}/correo`)
      .then((datos) => setUltimoEnvio(datos.ultimoEnvio))
      .catch(() => {});
  }, [params.id]);

  const cargar = useCallback(async () => {
    try {
      setDocumento(await api.get<Documento>(`/api/invoices/${params.id}`));
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar el documento');
    } finally {
      setCargando(false);
    }
  }, [params.id]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    void api
      .get<{ user: AdminUser }>('/api/auth/me')
      .then((datos) => setEsAdmin(datos.user.role === 'ADMIN'))
      .catch(() => setEsAdmin(false));
  }, []);

  async function cambiarEstado(accion: 'anular') {
    if (accion === 'anular') {
      const seguro = await confirmar({
        titulo: 'Anular el documento',
        mensaje:
          'Queda marcado y sin efecto, pero no se borra: el consecutivo tiene que seguir siendo continuo.',
        aceptar: 'Anular',
        peligro: true,
      });
      if (!seguro) return;
    }

    setTrabajando(true);
    setError(null);
    try {
      await api.patch(`/api/invoices/${params.id}/estado`, { accion });
      await cargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos actualizar el documento');
    } finally {
      setTrabajando(false);
    }
  }

  if (cargando) {
    return (
      <div className="flex items-center gap-3 py-20 text-muted">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        Cargando…
      </div>
    );
  }

  if (!documento) {
    return (
      <div className="mx-auto max-w-3xl">
        <p className="rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">
          {error ?? 'Documento no encontrado'}
        </p>
        <Link href="/admin/facturacion" className="mt-6 inline-block text-sm text-brand-800 hover:underline">
          Volver a facturación
        </Link>
      </div>
    );
  }

  const etiqueta = ETIQUETA_ESTADO[documento.status];
  const anulado = documento.status === 'ANULADA';
  /**
   * Una cotización es un presupuesto, no una deuda: no se cobra ni se marca
   * pagada. Se imprime, se edita, o se convierte en factura cuando el paciente
   * acepta.
   */
  const esCotizacion = documento.type === 'COTIZACION';

  return (
    <div className="mx-auto max-w-5xl">
      {/* Todo este bloque desaparece al imprimir: solo sale la hoja. */}
      <div className="no-imprimir">
        <Link
          href="/admin/facturacion"
          className="mb-6 inline-flex items-center gap-2 text-sm text-muted transition-colors hover:text-brand-800"
        >
          <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
          Volver a facturación
        </Link>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-3xl">{numeroFormateado(documento)}</h1>
              <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${etiqueta.clase}`}>
                {etiqueta.texto}
              </span>
            </div>
            <p className="mt-2 text-muted">
              {documento.clientName}
              {documento.createdBy ? ` · Elaborado por ${documento.createdBy.fullName}` : ''}
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            <button type="button" onClick={() => window.print()} className="btn-primary">
              <Printer className="h-4 w-4" strokeWidth={2} aria-hidden />
              Imprimir
            </button>

            {!anulado && (
              <button
                type="button"
                onClick={() => setPorCorreo(true)}
                className="flex items-center gap-2 rounded-xl border border-brand-700 px-4 py-2.5 text-sm font-medium text-brand-800 transition-colors hover:bg-brand-50"
              >
                <Mail className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Enviar por correo
              </button>
            )}

            {!anulado && (
              <Link
                href={`/admin/facturacion/${documento.id}/editar`}
                className="flex items-center gap-2 rounded-xl border border-line px-4 py-2.5 text-sm font-medium transition-colors hover:bg-cream"
              >
                <Pencil className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Editar
              </Link>
            )}

            {!anulado && (
              <button
                type="button"
                onClick={() => cambiarEstado('anular')}
                disabled={trabajando}
                className="flex items-center gap-2 rounded-xl border border-red-200 px-4 py-2.5 text-sm font-medium text-red-600 transition-colors hover:bg-red-50 disabled:opacity-50"
              >
                <Ban className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Anular
              </button>
            )}

            {/*
              Borrar aparece SOLO cuando ya está anulada. Es lo que hace que
              borrar nunca sea el primer clic sobre un documento en uso: para
              llegar aquí hay que haber decidido antes que no vale.
            */}
            {anulado && esAdmin && (
              <button
                type="button"
                onClick={() => setBorrando(true)}
                className="flex items-center gap-2 rounded-xl border border-red-200 px-4 py-2.5 text-sm font-medium text-red-600 transition-colors hover:bg-red-50"
              >
                <Trash2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Borrar
              </button>
            )}
          </div>
        </div>

        {ultimoEnvio && (
          <p className="mt-4 text-sm text-leaf-700">
            Enviada a {ultimoEnvio.para} el {cuando(ultimoEnvio.en)}.
          </p>
        )}

        {error && (
          <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
        )}

        {documento.patient && (
          <p className="mt-6 text-sm text-muted">
            Vinculado a{' '}
            <Link
              href={`/admin/pacientes/${documento.patient.id}`}
              className="font-medium text-brand-800 hover:underline"
            >
              {documento.patient.fullName}
            </Link>
          </p>
        )}

        {!esCotizacion && (
          <PagosDeFactura documento={documento} esAdmin={esAdmin} onCambio={() => void cargar()} />
        )}

        <p className="mt-6 text-xs text-muted">Vista previa de impresión:</p>
      </div>

      <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-white p-4 shadow-soft print:mt-0 print:overflow-visible print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <DocumentoImpreso documento={documento} />
      </div>

      {porCorreo && (
        <EnviarFacturaCorreo
          facturaId={documento.id}
          numero={numeroFormateado(documento)}
          onCerrar={() => setPorCorreo(false)}
          onEnviada={(envio) => {
            setUltimoEnvio(envio);
            setPorCorreo(false);
          }}
        />
      )}

      {borrando && (
        <BorrarFacturaDialog
          facturaId={documento.id}
          numero={numeroFormateado(documento)}
          onCerrar={() => setBorrando(false)}
          onBorrada={() => {
            /*
             * El documento ya no existe: quedarse aquí mostraría una factura
             * borrada, y recargar daría un 404.
             *
             * Por la dirección viaja SOLO el número del documento, no la frase.
             * Antes iba el mensaje entero y el listado lo pintaba tal cual en
             * un recuadro verde con un visto: cualquiera podía mandarle a
             * recepción un enlace que afirmara, con la voz del sistema, que se
             * anuló una factura que nadie anuló. La frase se arma en el
             * listado, que es quien sabe lo que de verdad pasó.
             *
             * Y `replace`, no `push`: con `push`, el botón de atrás volvía a
             * una factura que ya no existe y daba 404.
             */
            router.replace(
              `/admin/facturacion?borrada=${encodeURIComponent(numeroFormateado(documento))}`,
            );
          }}
        />
      )}
    </div>
  );
}
