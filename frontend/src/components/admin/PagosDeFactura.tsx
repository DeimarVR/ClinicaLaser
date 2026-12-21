'use client';

import { useEffect, useState } from 'react';
import { Loader2, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { FirmaPad } from './FirmaPad';
import { api } from '@/lib/apiClient';
import { conPuntosDeMiles, formatCop, formatDateShort, hoyEnClinica } from '@/lib/format';
import { METODOS_PAGO, etiquetaMetodo, type Documento, type MetodoPago } from '@/lib/facturacion';
import { confirmar } from '@/components/admin/Dialogo';

/**
 * Los abonos de una factura: cuánto entró, cuándo y cómo.
 *
 * Antes esto no existía en pantalla. La única acción era «Marcar pagada», que
 * saldaba el documento de un plumazo, así que una factura de 40.000 con un
 * abono de 2.000 acababa marcada como pagada y sin rastro de lo que se había
 * cobrado de verdad. Aquí cada abono es una línea con su método, y el estado
 * de la factura sale del saldo, no de un botón.
 *
 * Una cotización no aparece por aquí: no se cobra, se imprime o se convierte.
 *
 * ── Las dos firmas ───────────────────────────────────────────────────────
 *
 * Cada abono se firma dos veces: el paciente, que reconoce lo que entregó, y
 * quien recibió el dinero. Es lo que resuelve un «yo ya le aboné 50.000 a la
 * niña» contra un «acá no aparece», que sin papel de por medio no se resuelve
 * de ninguna manera.
 *
 * La del paciente se dibuja en el momento. La de quien recibe sale sola de la
 * firma guardada de quien está en sesión —un toque menos por cobro— y se puede
 * volver a dibujar si ese día cobra otra persona.
 *
 * Pero NO son obligatorias. Una transferencia que entra de noche se registra
 * igual y queda señalada como sin firmar: dejar la caja descuadrada hasta que
 * el paciente venga a firmar es peor que un abono con una marca.
 */

interface Props {
  documento: Documento;
  /** Solo el administrador puede quitar un pago mal anotado. */
  esAdmin: boolean;
  onCambio: () => void;
}

export function PagosDeFactura({ documento, esAdmin, onCambio }: Props) {
  const [abierto, setAbierto] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    amount: '',
    method: 'EFECTIVO' as MetodoPago,
    fecha: hoyEnClinica(),
    reference: '',
  });

  /** La del paciente: se dibuja cada vez, delante de quien cobra. */
  const [firmaPaciente, setFirmaPaciente] = useState<string | null>(null);
  /** La de quien recibe: se propone desde su firma guardada. */
  const [firmaRecibe, setFirmaRecibe] = useState<string | null>(null);
  const [quienRecibe, setQuienRecibe] = useState('');

  /**
   * Se trae la firma guardada del usuario UNA vez, al montar.
   *
   * Si no tiene ninguna, el recuadro sale en blanco para dibujarla ahí mismo.
   * No se bloquea nada por eso: quien no haya guardado su firma todavía tiene
   * que poder cobrar igual.
   */
  useEffect(() => {
    api
      .get<{ user: { fullName: string; signature: string | null } }>('/api/auth/me')
      .then((datos) => {
        setFirmaRecibe((actual) => actual ?? datos.user.signature);
        setQuienRecibe((actual) => actual || datos.user.fullName);
      })
      .catch(() => {
        // Sin firma guardada se dibuja a mano, como antes.
      });
  }, []);

  const pagos = documento.payments ?? [];
  const cobrado = pagos.reduce((suma, pago) => suma + pago.amount, 0);
  const pendiente = Math.max(0, documento.total - documento.deposit);
  const anulada = documento.status === 'ANULADA';
  /** Lo que lleva escrito en el campo, para decirle qué va a quedar debiendo. */
  const montoEscrito = Number.parseInt(form.amount.replace(/\D/g, ''), 10) || 0;

  async function registrar(evento: React.FormEvent) {
    evento.preventDefault();
    const monto = Number.parseInt(form.amount.replace(/\D/g, ''), 10);

    if (!monto || monto <= 0) {
      setError('Escribe cuánto abonó.');
      return;
    }
    if (monto > pendiente) {
      setError(`El abono supera el saldo, que es de ${formatCop(pendiente)}.`);
      return;
    }

    setGuardando(true);
    setError(null);
    try {
      await api.post(`/api/invoices/${documento.id}/pagos`, {
        amount: monto,
        method: form.method,
        fecha: form.fecha,
        reference: form.reference || null,
        patientSignature: firmaPaciente,
        receivedSignature: firmaRecibe,
        receivedBy: quienRecibe.trim() || null,
      });
      setForm({ amount: '', method: 'EFECTIVO', fecha: hoyEnClinica(), reference: '' });
      // La del paciente se borra: la del siguiente cobro es de otra persona.
      // La de quien recibe se queda, que sigue siendo la misma.
      setFirmaPaciente(null);
      setAbierto(false);
      onCambio();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos registrar el abono');
    } finally {
      setGuardando(false);
    }
  }

  async function quitar(pagoId: string) {
    if (
      !(await confirmar({
        titulo: 'Quitar el abono',
        mensaje: 'El saldo de la factura vuelve a como estaba antes de este abono.',
        aceptar: 'Quitar abono',
        peligro: true,
      }))
    )
      return;

    setError(null);
    try {
      await api.delete(`/api/invoices/${documento.id}/pagos?pagoId=${pagoId}`);
      onCambio();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos quitar el abono');
    }
  }

  return (
    <section className="mt-6 rounded-2xl border border-line bg-surface p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-lg">Pagos</h2>
          <p className="mt-1 text-sm text-muted">
            {pagos.length === 0
              ? 'Todavía no se ha cobrado nada de esta factura.'
              : `${pagos.length} ${pagos.length === 1 ? 'abono' : 'abonos'} por ${formatCop(cobrado)}.`}
          </p>
        </div>

        {!anulada && pendiente > 0 && (
          <button
            type="button"
            onClick={() => {
              /**
               * El campo se abre EN BLANCO.
               *
               * Antes venía con el saldo ya escrito y debajo una línea que
               * explicaba de dónde salía esa cifra. Se leía al revés: parecía
               * que el sistema estaba diciendo cuánto se había abonado la vez
               * pasada, no cuánto se va a cobrar ahora. Un campo vacío no se
               * puede malinterpretar, y para el caso normal —cobrar todo lo que
               * falta— está el botón de «Pago completo».
               */
              setForm((actual) => ({ ...actual, amount: '' }));
              setAbierto((estaba) => !estaba);
            }}
            className="btn-primary text-sm"
          >
            <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />
            Registrar pago
          </button>
        )}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl bg-cream/70 px-4 py-3">
          <p className="text-xs uppercase tracking-wide text-muted">Total</p>
          <p className="mt-0.5 font-display text-lg tabular-nums">{formatCop(documento.total)}</p>
        </div>
        <div className="rounded-xl bg-cream/70 px-4 py-3">
          <p className="text-xs uppercase tracking-wide text-muted">Cobrado</p>
          <p className="mt-0.5 font-display text-lg tabular-nums">{formatCop(documento.deposit)}</p>
        </div>
        <div
          className={`rounded-xl px-4 py-3 ${
            pendiente > 0 ? 'bg-accent-100' : 'bg-brand-100'
          }`}
        >
          <p className="text-xs uppercase tracking-wide text-muted">
            {pendiente > 0 ? 'Falta por cobrar' : 'Saldo'}
          </p>
          <p
            className={`mt-0.5 font-display text-lg tabular-nums ${
              pendiente > 0 ? 'text-accent-700' : 'text-brand-800'
            }`}
          >
            {formatCop(pendiente)}
          </p>
        </div>
      </div>

      {abierto && (
        <form onSubmit={registrar} className="mt-5 rounded-2xl border border-line p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="pago-monto" className="field-label">
                ¿Cuánto va a abonar? *
              </label>
              <div className="flex items-stretch gap-2">
                <input
                  id="pago-monto"
                  inputMode="numeric"
                  value={conPuntosDeMiles(form.amount)}
                  onChange={(evento) =>
                    setForm({ ...form, amount: evento.target.value.replace(/[^\d]/g, '') })
                  }
                  className="field tabular-nums"
                  placeholder="0"
                  autoFocus
                />
                {/*
                  Cobrar todo lo que falta es el caso normal y ahora es un
                  botón, no un valor escrito de antemano que hay que borrar
                  cuando el paciente trae menos.
                */}
                <button
                  type="button"
                  onClick={() => setForm((actual) => ({ ...actual, amount: String(pendiente) }))}
                  className="btn-outline shrink-0 whitespace-nowrap px-3 py-2 text-xs"
                >
                  Pago completo
                </button>
              </div>
              {/*
                Solo aparece cuando ya hay una cifra escrita, y habla del
                FUTURO: qué va a quedar debiendo después de este cobro. Es lo
                contrario del texto que había antes, que parecía contar algo que
                ya había pasado.
              */}
              {montoEscrito > 0 && montoEscrito <= pendiente && (
                <p className="mt-1.5 text-xs text-muted">
                  {montoEscrito === pendiente
                    ? 'Con esto la factura queda en cero.'
                    : `Queda debiendo ${formatCop(pendiente - montoEscrito)}.`}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="pago-metodo" className="field-label">
                Cómo pagó *
              </label>
              <select
                id="pago-metodo"
                value={form.method}
                onChange={(evento) =>
                  setForm({ ...form, method: evento.target.value as MetodoPago })
                }
                className="field"
              >
                {METODOS_PAGO.map((metodo) => (
                  <option key={metodo.id} value={metodo.id}>
                    {metodo.etiqueta}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pago-fecha" className="field-label">
                Fecha del pago *
              </label>
              <input
                id="pago-fecha"
                type="date"
                value={form.fecha}
                onChange={(evento) => setForm({ ...form, fecha: evento.target.value })}
                className="field"
              />
            </div>

            <div>
              <label htmlFor="pago-ref" className="field-label">
                Referencia <span className="font-normal text-muted">(opcional)</span>
              </label>
              <input
                id="pago-ref"
                value={form.reference}
                onChange={(evento) => setForm({ ...form, reference: evento.target.value })}
                className="field"
                placeholder="N.º de aprobación, últimos dígitos…"
              />
            </div>
          </div>

          {/* ---- Las dos firmas del cobro --------------------------------- */}
          <div className="mt-5 grid gap-5 border-t border-line pt-5 sm:grid-cols-2">
            <div>
              <p className="field-label">Firma del paciente</p>
              <p className="mb-2 text-xs text-muted">
                Que firme quien entrega el dinero, aquí mismo en la pantalla.
              </p>
              <FirmaPad
                valor={firmaPaciente}
                onCambio={setFirmaPaciente}
                ayuda="Queda guardada con este abono, tal como está ahora."
              />
            </div>

            <div>
              <p className="field-label">Firma de quien recibe</p>
              <p className="mb-2 text-xs text-muted">
                Viene puesta la tuya. Si hoy cobra otra persona, bórrala y que firme ella.
              </p>
              <FirmaPad
                valor={firmaRecibe}
                onCambio={setFirmaRecibe}
                ayuda="Queda guardada con este abono. Cambiar tu firma después no toca los cobros ya hechos."
              />
              <label htmlFor="pago-recibe" className="mt-3 block">
                <span className="sr-only">Nombre de quien recibe</span>
                <input
                  id="pago-recibe"
                  value={quienRecibe}
                  onChange={(evento) => setQuienRecibe(evento.target.value)}
                  className="field"
                  placeholder="Nombre de quien recibe"
                />
              </label>
            </div>
          </div>

          {/*
            Se avisa ANTES de guardar, no después. Un abono sin firma se puede
            registrar —hay transferencias que entran de noche— pero que quede
            claro en el momento, no cuando alguien reclame dentro de tres meses.
          */}
          {(!firmaPaciente || !firmaRecibe) && (
            <p className="mt-4 flex items-start gap-2 rounded-xl bg-accent-100/70 px-4 py-3 text-xs leading-relaxed text-accent-700">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
              <span>
                {!firmaPaciente && !firmaRecibe
                  ? 'Falta la firma del paciente y la de quien recibe.'
                  : !firmaPaciente
                    ? 'Falta la firma del paciente.'
                    : 'Falta la firma de quien recibe.'}{' '}
                Se puede registrar igual, pero el abono va a quedar marcado como sin firmar.
              </span>
            </p>
          )}

          <div className="mt-5 flex flex-col gap-3 sm:flex-row">
            <button type="submit" disabled={guardando} className="btn-primary sm:flex-1">
              {guardando ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : (
                'Registrar el pago'
              )}
            </button>
            <button type="button" onClick={() => setAbierto(false)} className="btn-outline sm:flex-1">
              Cancelar
            </button>
          </div>
        </form>
      )}

      {error && (
        <p className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
      )}

      {pagos.length > 0 && (
        <ul className="mt-5 divide-y divide-line border-t border-line">
          {pagos.map((pago) => (
            <li key={pago.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
              <span className="font-display text-base tabular-nums">{formatCop(pago.amount)}</span>
              <span className="rounded-full bg-cream px-2.5 py-0.5 text-xs text-ink/70">
                {etiquetaMetodo(pago.method)}
              </span>
              <span className="text-sm text-muted">{formatDateShort(pago.paidAt)}</span>
              {pago.reference && (
                <span className="text-xs text-muted">Ref. {pago.reference}</span>
              )}
              {pago.notes && <span className="text-xs text-muted">{pago.notes}</span>}

              {/*
                Las firmas, en chiquito. No es decoración: es lo que permite
                mirar la lista y ver de un vistazo cuáles quedaron sin firmar
                sin tener que abrir nada.
              */}
              {pago.patientSignature || pago.receivedSignature ? (
                <span className="flex items-center gap-3">
                  {pago.patientSignature && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={pago.patientSignature}
                      alt="Firma del paciente"
                      title="Firma del paciente"
                      className="h-7 w-auto max-w-[6rem] object-contain"
                    />
                  )}
                  {pago.receivedSignature && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={pago.receivedSignature}
                      alt={`Firma de ${pago.receivedBy ?? 'quien recibió'}`}
                      title={`Recibió ${pago.receivedBy ?? ''}`.trim()}
                      className="h-7 w-auto max-w-[6rem] object-contain"
                    />
                  )}
                </span>
              ) : (
                <span
                  className="flex items-center gap-1 rounded-full bg-accent-100 px-2 py-0.5 text-xs text-accent-700"
                  title="Este abono se registró sin las firmas"
                >
                  <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                  Sin firma
                </span>
              )}

              <span className="ml-auto flex items-center gap-3">
                {pago.receivedBy ? (
                  <span className="text-xs text-muted">Recibió {pago.receivedBy}</span>
                ) : (
                  pago.createdBy && (
                    <span className="text-xs text-muted">{pago.createdBy.fullName}</span>
                  )
                )}
                {esAdmin && !anulada && (
                  <button
                    type="button"
                    onClick={() => void quitar(pago.id)}
                    aria-label="Quitar este abono"
                    title="Quitar este abono"
                    className="rounded-lg p-1.5 text-muted transition-colors hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
