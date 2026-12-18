'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, Trash2, X } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { formatCop } from '@/lib/format';

/**
 * Confirmar el borrado de una factura anulada.
 *
 * Como el de pacientes: primero mira, después pregunta. Aquí lo que hay que
 * saber antes de decir que sí no es solo si se puede, sino qué va a pasar con
 * el NÚMERO — si la siguiente factura lo va a reutilizar o si va a quedar
 * saltado. Eso no se puede descubrir después.
 */

interface Estado {
  id: string;
  numero: string;
  clientName: string;
  status: string;
  total: number;
  pagos: number;
  movimientos: number;
  sePuedeBorrar: boolean;
  motivo: string | null;
  liberaElNumero: boolean;
}

interface Props {
  facturaId: string;
  /** Para titular el diálogo mientras carga lo demás. */
  numero: string;
  onCerrar: () => void;
  onBorrada: (mensaje: string) => void;
}

export function BorrarFacturaDialog({ facturaId, numero, onCerrar, onBorrada }: Props) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [cargando, setCargando] = useState(true);
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    api
      .get<Estado>(`/api/invoices/${facturaId}/eliminar`)
      .then((datos) => {
        if (vivo) setEstado(datos);
      })
      .catch((caught: unknown) => {
        if (vivo) {
          setError(caught instanceof Error ? caught.message : 'No pudimos revisar la factura');
        }
      })
      .finally(() => {
        if (vivo) setCargando(false);
      });
    return () => {
      vivo = false;
    };
  }, [facturaId]);

  useEffect(() => {
    function alTeclear(evento: KeyboardEvent) {
      if (evento.key === 'Escape' && !trabajando) onCerrar();
    }
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [onCerrar, trabajando]);

  async function borrar() {
    setTrabajando(true);
    setError(null);
    try {
      const salida = await api.delete<{ message: string }>(`/api/invoices/${facturaId}/eliminar`);
      onBorrada(salida?.message ?? `Se borró ${numero}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos borrar la factura');
      setTrabajando(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="borrar-factura-titulo"
    >
      <div className="max-h-[90vh] w-full min-w-0 max-w-md overflow-y-auto rounded-3xl bg-surface p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <h2 id="borrar-factura-titulo" className="font-display text-2xl leading-tight">
            Borrar {estado?.numero ?? numero}
          </h2>
          <button
            type="button"
            onClick={onCerrar}
            disabled={trabajando}
            aria-label="Cerrar"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-brand-50 disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {cargando ? (
          <div className="flex items-center gap-3 py-12 text-muted">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Revisando la factura…
          </div>
        ) : estado?.sePuedeBorrar ? (
          <>
            <p className="mt-4 text-sm leading-relaxed text-muted">
              Está anulada y no tiene ningún abono registrado, así que no se pierde ningún
              movimiento de caja. Se borra {estado.numero} de {estado.clientName} por{' '}
              {formatCop(estado.total)}.
            </p>

            {/*
              Lo del número es lo que de verdad hay que saber antes de decir que
              sí: si queda libre o si queda saltado. Descubrirlo después, cuando
              el contador pregunte por qué falta un número, es tarde.
            */}
            <div
              className={`mt-4 rounded-2xl border p-4 text-sm leading-relaxed ${
                estado.liberaElNumero
                  ? 'border-leaf-300 bg-leaf-100/60 text-leaf-700'
                  : 'border-accent-200 bg-accent-100/60 text-brand-900'
              }`}
            >
              {estado.liberaElNumero ? (
                <>
                  Es la última factura emitida, así que el número queda libre:{' '}
                  <strong>la próxima factura vuelve a ser {estado.numero}</strong> y no queda
                  ningún hueco en el consecutivo.
                </>
              ) : (
                <>
                  Ojo: ya se emitieron facturas después de esta, así que{' '}
                  <strong>el número {estado.numero} va a quedar saltado</strong> en el
                  consecutivo. Un hueco en la numeración es de lo primero que pregunta un
                  contador.
                </>
              )}
            </div>

            <p className="mt-3 text-sm leading-relaxed text-muted">Esto no se puede deshacer.</p>

            {error && (
              <p className="mt-5 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
            )}

            <div className="mt-7 flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={onCerrar}
                disabled={trabajando}
                className="btn-outline sm:flex-1"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void borrar()}
                disabled={trabajando}
                className="btn bg-red-600 text-white hover:bg-red-700 sm:flex-1"
              >
                {trabajando ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <>
                    <Trash2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                    Sí, borrarla
                  </>
                )}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="mt-4 flex items-start gap-3 rounded-2xl border border-accent-200 bg-accent-100/60 p-4">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-accent-700"
                strokeWidth={2}
                aria-hidden
              />
              <p className="min-w-0 text-sm leading-relaxed text-brand-900">
                {estado?.motivo ?? error ?? 'No pudimos revisar la factura.'}
              </p>
            </div>

            <button type="button" onClick={onCerrar} className="btn-outline mt-6 w-full">
              Entendido
            </button>
          </>
        )}
      </div>
    </div>
  );
}
