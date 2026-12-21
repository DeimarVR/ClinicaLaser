'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Banknote,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Lock,
  LockOpen,
  Receipt,
  Wallet,
} from 'lucide-react';
import { VistaPreviaFactura } from '@/components/admin/VistaPreviaFactura';
import { CampoQueCrece } from '@/components/ui/CampoQueCrece';
import { api } from '@/lib/apiClient';
import { conPuntosDeMiles, fechaLarga, formatCop, formatDateTime, hoyEnClinica } from '@/lib/format';
// `fecha` se renombra porque dentro de la pantalla ese nombre ya es el estado.
import { fecha as fechaDeLaUrl, texto, useParametrosDeLaUrl } from '@/lib/parametrosDeLaUrl';
import { PERIODOS, desplazar, type Periodo } from '@/lib/periodos';
import type { AdminUser } from '@/lib/types';
import { confirmar } from '@/components/admin/Dialogo';

/**
 * Caja: lo que se cobró y el cierre del día.
 *
 * Separa dos cosas que se confunden todo el tiempo: lo VENDIDO —facturas
 * emitidas en el periodo— y lo COBRADO —dinero que entró, venga de la factura
 * que venga—. Una factura de hoy con abono parcial es venta completa y caja a
 * medias; el saldo que se cobra el martes es caja del martes sin venta nueva.
 *
 * El cierre solo existe para el día: cerrar «la semana» no significa nada
 * cuando lo que se cuadra es el cajón.
 */

const MEDIOS = {
  EFECTIVO: 'Efectivo',
  TRANSFERENCIA: 'Transferencia',
  TARJETA: 'Tarjeta',
  OTRO: 'Otro',
} as const;

type Medio = keyof typeof MEDIOS;

interface Pago {
  id: string;
  amount: number;
  method: Medio;
  paidAt: string;
  reference: string | null;
  notes: string | null;
  invoice: { id: string; number: number; series: string; clientName: string };
  createdBy: { fullName: string } | null;
}

interface Cierre {
  id: string;
  closeDate: string;
  expectedCash: number;
  expectedOther: number;
  expectedTotal: number;
  countedCash: number;
  difference: number;
  invoiceCount: number;
  invoicedTotal: number;
  notes: string | null;
  closedAt: string;
  closedBy: { fullName: string } | null;
}

interface Datos {
  periodo: Periodo;
  fecha: string;
  resumen: {
    desde: string;
    hasta: string;
    cobrado: number;
    cobradoPorMedio: Record<Medio, number>;
    pagos: number;
    facturado: number;
    documentos: number;
    porCobrar: number;
  };
  pagos: Pago[];
  cierre: Cierre | null;
}

function Tarjeta({
  titulo,
  valor,
  pie,
  icono: Icono,
  destacada = false,
}: {
  titulo: string;
  valor: string;
  pie?: string;
  icono: typeof Wallet;
  destacada?: boolean;
}) {
  return (
    <div
      className={`rounded-2xl border p-5 ${
        destacada ? 'border-brand-200 bg-brand-50' : 'border-line bg-surface'
      }`}
    >
      <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-muted">
        <Icono className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
        {titulo}
      </div>
      <p className="mt-2 font-display text-2xl tabular-nums">{valor}</p>
      {pie && <p className="mt-1 text-xs text-muted">{pie}</p>}
    </div>
  );
}

export default function CajaPage() {
  const [fecha, setFecha] = useState(hoyEnClinica());
  const [periodo, setPeriodo] = useState<Periodo>('dia');
  /** Si ya se leyó lo que venía en la dirección. La primera carga lo espera. */
  const [direccionLeida, setDireccionLeida] = useState(false);
  const [datos, setDatos] = useState<Datos | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [usuario, setUsuario] = useState<AdminUser | null>(null);
  /** La factura que se está mirando desde la tabla de pagos. */
  const [viendo, setViendo] = useState<string | null>(null);

  const [contado, setContado] = useState('');
  const [nota, setNota] = useState('');
  const [cerrando, setCerrando] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const respuesta = await api.get<Datos>(`/api/caja?fecha=${fecha}&periodo=${periodo}`);
      setDatos(respuesta);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar la caja');
    } finally {
      setCargando(false);
    }
  }, [fecha, periodo]);

  /*
   * El asistente llega aquí con lo que entendió ya puesto en la dirección:
   * «cuánto entró hoy» lleva a `?periodo=dia&fecha=2026-10-07` y «cómo vamos
   * este mes», a `?periodo=mes`. La pantalla los ignoraba y abría siempre en el
   * día de hoy, así que contestaba sobre un periodo distinto al que se veía.
   *
   * Lo que llega lo escribió un modelo, así que nada se siembra sin comprobar:
   * un valor que no reconozcamos NO se queda a medias, vuelve a su valor por
   * defecto, que es mejor que pedirle a la API un periodo que no existe.
   *
   * Y lo mismo cuando el parámetro no viene, que es la decisión de esta
   * pantalla: se vuelve a HOY EN EL DÍA. A caja se entra a cuadrar el cajón de
   * hoy —el cierre solo existe para el día—, así que ese es el estado neutro.
   * Dejar puesto el mes de marzo que alguien estaba revisando y contestar «te
   * llevo a caja» sería el mismo fallo silencioso de antes al revés: números de
   * un periodo que nadie acaba de pedir, en la pantalla que sirve para contar
   * plata. Quien quiera marzo lo pide, y se respeta.
   *
   * Ojo: al MONTAR con la dirección vacía el hook no llama aquí, así que entrar
   * por el menú no pasa por esto; solo los avisos del asistente.
   */
  useParametrosDeLaUrl((parametros) => {
    const pedido = PERIODOS.find((item) => item.valor === texto(parametros, 'periodo'));
    setPeriodo(pedido ? pedido.valor : 'dia');

    /*
     * La fecha es un día, no un instante: viaja como clave «yyyy-mm-dd», igual
     * que la de `hoyEnClinica()`, y no se construye ningún `Date` con ella,
     * porque eso la leería en UTC y correría el día en Bogotá (UTC-5).
     *
     * `desplazar(…, 0)` solo normaliza esa clave, y de ahí sale la segunda
     * comprobación: si no vuelve igual, el día no existe («2026-02-30») aunque
     * tenga la forma de una fecha.
     */
    const dia = fechaDeLaUrl(parametros, 'fecha');
    setFecha(dia && desplazar(dia, 'dia', 0) === dia ? dia : hoyEnClinica());
  });

  // Los efectos corren en orden de declaración: aquí la dirección ya se leyó.
  useEffect(() => setDireccionLeida(true), []);

  useEffect(() => {
    /*
     * La primera carga espera a la dirección. Sin esperarla se pediría el
     * periodo por defecto y, al sembrarse el de verdad, se pediría otra vez:
     * dos peticiones y, un instante, los números del periodo equivocado.
     */
    if (!direccionLeida) return;
    void cargar();
  }, [cargar, direccionLeida]);

  useEffect(() => {
    void api
      .get<{ user: AdminUser }>('/api/auth/me')
      .then((r) => setUsuario(r.user))
      .catch(() => setUsuario(null));
  }, []);

  async function cerrar() {
    if (contado.trim() === '') {
      setError('Escribe cuánto efectivo hay en el cajón, aunque sea cero.');
      return;
    }
    setCerrando(true);
    setError(null);
    try {
      await api.post('/api/caja/cierre', {
        fecha,
        countedCash: Number(contado),
        notes: nota || null,
      });
      setContado('');
      setNota('');
      void cargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cerrar el día');
    } finally {
      setCerrando(false);
    }
  }

  async function reabrir() {
    if (
      !(await confirmar({
        titulo: 'Reabrir el día',
        mensaje: 'El cierre actual se borra y hay que volver a hacerlo.',
        aceptar: 'Reabrir',
        peligro: true,
      }))
    )
      return;
    try {
      await api.delete(`/api/caja/cierre?fecha=${fecha}`);
      void cargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos reabrir el día');
    }
  }

  const esHoy = fecha === hoyEnClinica();
  const cierre = datos?.cierre ?? null;

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl">Caja</h1>
          <p className="mt-2 max-w-2xl text-muted">
            Lo que entró y lo que se facturó. El cierre cuadra el efectivo contra el cajón.
          </p>
        </div>
      </div>

      {/* ---- Periodo y fecha ---------------------------------------- */}
      <div className="mt-8 flex flex-wrap items-center gap-3">
        <div className="flex rounded-xl border border-line bg-surface p-1">
          {PERIODOS.map((item) => (
            <button
              key={item.valor}
              type="button"
              onClick={() => setPeriodo(item.valor)}
              aria-pressed={periodo === item.valor}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                periodo === item.valor ? 'bg-brand-700 text-white' : 'text-ink/70 hover:bg-brand-50'
              }`}
            >
              {item.etiqueta}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setFecha(desplazar(fecha, periodo, -1))}
            aria-label="Periodo anterior"
            className="btn-outline px-2.5 py-2"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
          </button>
          <input
            type="date"
            value={fecha}
            onChange={(evento) => setFecha(evento.target.value)}
            aria-label="Fecha de referencia"
            className="field w-auto py-2 text-sm"
          />
          <button
            type="button"
            onClick={() => setFecha(desplazar(fecha, periodo, 1))}
            aria-label="Periodo siguiente"
            className="btn-outline px-2.5 py-2"
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.8} aria-hidden />
          </button>
        </div>

        {!esHoy && (
          <button
            type="button"
            onClick={() => setFecha(hoyEnClinica())}
            className="btn-outline px-4 py-2 text-sm"
          >
            Hoy
          </button>
        )}
      </div>

      {error && (
        <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
      )}

      {cargando || !datos ? (
        <div className="flex items-center gap-3 py-20 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando…
        </div>
      ) : (
        <>
          <p className="mt-6 text-sm text-muted">
            {periodo === 'dia'
              ? fechaLarga(datos.fecha)
              : `Del ${fechaLarga(datos.resumen.desde.slice(0, 10))} al ${fechaLarga(
                  desplazar(datos.resumen.hasta.slice(0, 10), 'dia', -1),
                )}`}
          </p>

          <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Tarjeta
              titulo="Cobrado"
              valor={formatCop(datos.resumen.cobrado)}
              pie={`${datos.resumen.pagos} ${datos.resumen.pagos === 1 ? 'pago' : 'pagos'}`}
              icono={Wallet}
              destacada
            />
            <Tarjeta
              titulo="Facturado"
              valor={formatCop(datos.resumen.facturado)}
              pie={`${datos.resumen.documentos} ${
                datos.resumen.documentos === 1 ? 'factura' : 'facturas'
              }`}
              icono={Receipt}
            />
            <Tarjeta
              titulo="Efectivo"
              valor={formatCop(datos.resumen.cobradoPorMedio.EFECTIVO)}
              pie="Es lo que debe estar en el cajón"
              icono={Banknote}
            />
            <Tarjeta
              titulo="Por cobrar"
              valor={formatCop(datos.resumen.porCobrar)}
              pie="Saldos de las facturas del periodo"
              icono={Receipt}
            />
          </div>

          {/* ---- Desglose por medio ---------------------------------- */}
          <div className="mt-4 flex flex-wrap gap-2">
            {(Object.keys(MEDIOS) as Medio[]).map((medio) => (
              <span
                key={medio}
                className="rounded-full border border-line bg-surface px-4 py-2 text-sm"
              >
                <span className="text-muted">{MEDIOS[medio]}: </span>
                <span className="font-medium tabular-nums">
                  {formatCop(datos.resumen.cobradoPorMedio[medio])}
                </span>
              </span>
            ))}
          </div>

          {/* ---- Cierre del día -------------------------------------- */}
          {periodo === 'dia' && (
            <section className="mt-8 rounded-2xl border border-line bg-surface p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <h2 className="flex items-center gap-2 font-display text-xl">
                  {cierre ? (
                    <Lock className="h-4 w-4 text-brand-700" strokeWidth={1.8} aria-hidden />
                  ) : (
                    <LockOpen className="h-4 w-4 text-muted" strokeWidth={1.8} aria-hidden />
                  )}
                  Cierre del día
                </h2>
                {cierre && usuario?.role === 'ADMIN' && (
                  <button type="button" onClick={() => void reabrir()} className="btn-outline px-4 py-2 text-sm">
                    Reabrir
                  </button>
                )}
              </div>

              {cierre ? (
                <div className="mt-5 grid gap-5 sm:grid-cols-2">
                  <dl className="space-y-2 text-sm">
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted">Efectivo esperado</dt>
                      <dd className="tabular-nums">{formatCop(cierre.expectedCash)}</dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted">Efectivo contado</dt>
                      <dd className="tabular-nums">{formatCop(cierre.countedCash)}</dd>
                    </div>
                    <div className="flex justify-between gap-4 border-t border-line pt-2">
                      <dt className="font-medium">Diferencia</dt>
                      <dd
                        className={`font-medium tabular-nums ${
                          cierre.difference === 0
                            ? 'text-brand-700'
                            : cierre.difference > 0
                              ? 'text-accent-700'
                              : 'text-red-600'
                        }`}
                      >
                        {cierre.difference > 0 ? '+' : ''}
                        {formatCop(cierre.difference)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted">Otros medios</dt>
                      <dd className="tabular-nums">{formatCop(cierre.expectedOther)}</dd>
                    </div>
                  </dl>

                  <div className="text-sm text-muted">
                    {/*
                      `closedAt` es un instante. Formateado con la zona del
                      navegador, el cierre de las 20:00 de Pasto visto desde
                      otra zona sale con otra hora y a veces con otro día, justo
                      en el dato que dice cuándo se cuadró el cajón.
                    */}
                    <p>
                      Cerrado por {cierre.closedBy?.fullName ?? 'alguien del equipo'} el{' '}
                      {formatDateTime(cierre.closedAt)}.
                    </p>
                    {cierre.notes && <p className="mt-2 text-ink/80">{cierre.notes}</p>}
                    {cierre.difference !== 0 && (
                      <p className="mt-3 rounded-xl bg-accent-100 px-4 py-3 text-xs text-accent-700">
                        {cierre.difference > 0
                          ? 'Sobró efectivo: puede haber un pago sin registrar.'
                          : 'Faltó efectivo: revisa los pagos del día contra los recibos.'}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="mt-5">
                  <p className="text-sm text-muted">
                    Según el sistema, en el cajón debería haber{' '}
                    <strong className="text-ink">
                      {formatCop(datos.resumen.cobradoPorMedio.EFECTIVO)}
                    </strong>{' '}
                    en efectivo. Cuenta el cajón y escribe lo que hay de verdad.
                  </p>

                  <div className="mt-4 grid items-start gap-4 sm:grid-cols-[12rem_1fr]">
                    <div>
                      <label htmlFor="contado" className="field-label">
                        Efectivo contado *
                      </label>
                      <input
                        id="contado"
                        inputMode="numeric"
                        value={conPuntosDeMiles(contado)}
                        onChange={(evento) =>
                          setContado(evento.target.value.replace(/[^\d]/g, ''))
                        }
                        className="field tabular-nums"
                        placeholder="0"
                      />
                    </div>
                    <div>
                      <label htmlFor="nota-cierre" className="field-label">
                        Nota <span className="font-normal text-muted">(opcional)</span>
                      </label>
                      {/*
                        Nota larga = nota que baja, no que se va de lado. Ver
                        `CampoQueCrece`: sube de alto con lo que se escribe para
                        que no se pierda de vista lo que ya se puso.
                      */}
                      <CampoQueCrece
                        id="nota-cierre"
                        value={nota}
                        onChange={(evento) => setNota(evento.target.value)}
                        className="field"
                        placeholder="Se pagó el domicilio de insumos con caja…"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void cerrar()}
                    disabled={cerrando}
                    className="btn-primary mt-5"
                  >
                    {cerrando ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                        Cerrando…
                      </>
                    ) : (
                      <>
                        <Lock className="h-4 w-4" strokeWidth={2} aria-hidden />
                        Cerrar el día
                      </>
                    )}
                  </button>
                </div>
              )}
            </section>
          )}

          {/* ---- Pagos del periodo ----------------------------------- */}
          <h2 className="mt-10 font-display text-xl">
            Pagos del periodo{' '}
            <span className="text-base font-normal text-muted">({datos.pagos.length})</span>
          </h2>

          {datos.pagos.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-dashed border-line bg-surface px-6 py-12 text-center text-sm text-muted">
              No se registró ningún pago en este periodo.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto rounded-2xl border border-line bg-surface">
              <table className="w-full min-w-[44rem] text-sm">
                <thead className="border-b border-line bg-cream/60 text-left text-xs uppercase tracking-wider text-muted">
                  <tr>
                    <th scope="col" className="px-5 py-4 font-medium">Fecha</th>
                    <th scope="col" className="px-5 py-4 font-medium">Documento</th>
                    <th scope="col" className="px-5 py-4 font-medium">Cliente</th>
                    <th scope="col" className="px-5 py-4 font-medium">Medio</th>
                    <th scope="col" className="px-5 py-4 text-right font-medium">Monto</th>
                  </tr>
                </thead>
                <tbody>
                  {datos.pagos.map((pago) => (
                    <tr key={pago.id} className="border-b border-line/60 last:border-0">
                      {/*
                        `paidAt` es un instante, y esta columna es la que se
                        cruza contra los recibos: en la zona de la clínica
                        siempre, o un pago de las 20:00 sale con el día de
                        mañana para quien mire desde otra zona y el cuadre deja
                        de cuadrar.
                      */}
                      <td className="px-5 py-4 text-muted">{formatDateTime(pago.paidAt)}</td>
                      <td className="px-5 py-4">
                        {/*
                          Cuando un pago no cuadra, lo primero que se quiere ver
                          es contra qué documento entró. Antes había que apuntar
                          el número, irse a Facturación y volver perdiendo el
                          periodo que se estaba revisando.
                        */}
                        <button
                          type="button"
                          onClick={() => setViendo(pago.invoice.id)}
                          className="font-medium tabular-nums text-brand-700 underline-offset-4 hover:underline"
                        >
                          {pago.invoice.series}-{pago.invoice.number}
                        </button>
                      </td>
                      <td className="px-5 py-4">{pago.invoice.clientName}</td>
                      <td className="px-5 py-4">
                        <span className="rounded-full bg-brand-50 px-3 py-1 text-xs text-brand-700">
                          {MEDIOS[pago.method]}
                        </span>
                        {pago.reference && (
                          <span className="ml-2 text-xs text-muted">{pago.reference}</span>
                        )}
                      </td>
                      <td className="px-5 py-4 text-right font-medium tabular-nums">
                        {formatCop(pago.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {viendo && <VistaPreviaFactura invoiceId={viendo} onCerrar={() => setViendo(null)} />}
    </div>
  );
}
