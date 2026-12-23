'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  ChevronDown,
  Download,
  Loader2,
  MessageCircle,
  Plus,
  Search,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { confirmar } from '@/components/admin/Dialogo';
import { api } from '@/lib/apiClient';
import { buildWhatsAppLink } from '@/lib/format';
import { claveFecha, formatCop, telefonoLocal } from '@/lib/format';
import { fechaCorta } from '@/lib/facturacion';
import { texto, useParametrosDeLaUrl } from '@/lib/parametrosDeLaUrl';

/**
 * Quién debe plata.
 *
 * Facturación lista DOCUMENTOS, que es lo correcto para buscar una factura
 * concreta y lo contrario de lo que hace falta para cobrar: un paciente con
 * tres facturas a medias sale tres veces y en ningún lado dice cuánto debe en
 * total. Aquí el sujeto es la PERSONA, que es a quien se llama por teléfono.
 *
 * El orden es por LO ÚLTIMO REGISTRADO: quien acaba de quedar debiendo sale
 * arriba. Es el movimiento real del mostrador —se factura, se abona y hay que
 * volver a esa factura enseguida—, y con el orden por antigüedad quedaba
 * enterrada debajo de deudas de hace meses. La antigüedad no se pierde: cada
 * fila dice cuántos días lleva y las de más de 30 salen marcadas.
 *
 * Nadie marca nada como pagado aquí: se cobra en la factura, y la fila
 * desaparece sola cuando el saldo llega a cero. El saldo sale de los pagos
 * registrados, así que no hay forma de que esta pantalla diga una cosa y la
 * factura otra.
 */

interface FacturaPendiente {
  id: string;
  numero: string;
  issueDate: string;
  total: number;
  deposit: number;
  balance: number;
  dias: number;
}

interface ClienteQueDebe {
  clave: string;
  nombre: string;
  patientId: string | null;
  documento: string | null;
  telefono: string | null;
  debe: number;
  facturas: FacturaPendiente[];
  diasDelMasViejo: number;
  diasDelMasNuevo: number;
}

/** A partir de cuántos días una deuda deja de ser «reciente». */
const VIEJA = 30;

/**
 * La dirección de una factura nueva con este cliente ya escrito.
 *
 * Los datos van por la dirección y no por un estado compartido porque el
 * formulario vive en otra pantalla; así el enlace también se puede abrir en
 * otra pestaña, que es como se atiende a dos personas a la vez en el mostrador.
 */
function nuevaFacturaPara(cliente: ClienteQueDebe): string {
  const datos = new URLSearchParams({ nombre: cliente.nombre });
  if (cliente.patientId) datos.set('pacienteId', cliente.patientId);
  if (cliente.documento) datos.set('cedula', cliente.documento);
  if (cliente.telefono) datos.set('telefono', cliente.telefono);
  return `/admin/facturacion/nueva?${datos.toString()}`;
}

export default function PorCobrarPage() {
  const [items, setItems] = useState<ClienteQueDebe[]>([]);
  const [debenEnTotal, setDebenEnTotal] = useState(0);
  const [busqueda, setBusqueda] = useState('');
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [descargando, setDescargando] = useState(false);
  /* El recordatorio por el bot (23/12): a quién se le está mandando y qué pasó. */
  const [enviando, setEnviando] = useState<string | null>(null);
  const [enviados, setEnviados] = useState<Record<string, string>>({});
  /*
   * Mientras no se haya mirado la dirección no se consulta nada. La primera
   * carga sale sin espera —la búsqueda está vacía— y el `q` del asistente se
   * siembra un render después: sin esta tranca saldría una petición sin filtro
   * que hay que abortar enseguida para repetirla con el filtro puesto, o sea dos
   * donde había una.
   */
  const [direccionLeida, setDireccionLeida] = useState(false);

  /*
   * El asistente llega con la búsqueda ya hecha: «quién me debe de maría» trae
   * `?q=maria`. Con sembrar el estado basta, porque la consulta se arma a partir
   * de él y el efecto de carga vuelve a pedir los datos solo.
   *
   * Se ASIGNA siempre, también cuando no viene `q`: el hook llama aquí con la
   * dirección vacía si el aviso es del asistente, y eso significa «llévame a por
   * cobrar», o sea la lista completa. Sin esto, pedir primero «quién me debe de
   * maría» y después «llévame a por cobrar» dejaba la pantalla filtrada por
   * maría mientras el chat decía que te llevaba a la lista.
   *
   * Al MONTAR con la dirección vacía el hook no llama aquí, así que entrar por
   * el menú no borra nada: el estado ya nace vacío.
   */
  useParametrosDeLaUrl((parametros) => {
    setBusqueda(texto(parametros, 'q') ?? '');
  });

  /*
   * Va aparte y después del hook de arriba porque ese no avisa cuando la
   * dirección venía sin parámetros, que es el caso de todos los días: si la
   * tranca se levantara solo al sembrar, entrar a mano no cargaría nunca.
   */
  useEffect(() => setDireccionLeida(true), []);

  const cargar = useCallback(
    async (signal?: AbortSignal) => {
      setCargando(true);
      try {
        const parametros = new URLSearchParams();
        if (busqueda.trim()) parametros.set('q', busqueda.trim());

        const datos = await api.get<{
          items: ClienteQueDebe[];
          debenEnTotal: number;
        }>(`/api/por-cobrar?${parametros}`, { signal });

        setItems(datos?.items ?? []);
        setDebenEnTotal(datos?.debenEnTotal ?? 0);
        setError(null);
      } catch (caught) {
        if (signal?.aborted || (caught as Error)?.name === 'AbortError') return;
        setError(
          caught instanceof Error ? caught.message : 'No pudimos cargar lo que falta por cobrar',
        );
      } finally {
        if (!signal?.aborted) setCargando(false);
      }
    },
    [busqueda],
  );

  useEffect(() => {
    if (!direccionLeida) return;
    const control = new AbortController();
    const temporizador = setTimeout(() => void cargar(control.signal), busqueda ? 350 : 0);
    return () => {
      clearTimeout(temporizador);
      control.abort();
    };
  }, [cargar, busqueda, direccionLeida]);

  async function descargar() {
    setDescargando(true);
    setError(null);
    try {
      const parametros = new URLSearchParams();
      if (busqueda.trim()) parametros.set('q', busqueda.trim());
      await api.descargar(`/api/por-cobrar/exportar?${parametros}`, 'Por cobrar.xlsx');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos generar el Excel');
    } finally {
      setDescargando(false);
    }
  }

  /**
   * EL RECORDATORIO DESDE EL BOT (23/12): sale del WhatsApp de la clínica con
   * la plantilla aprobada, aunque la persona no haya escrito. Siempre con un
   * clic y una confirmación: nada se cobra solo.
   */
  async function recordarPorElBot(cliente: ClienteQueDebe) {
    const si = await confirmar({
      titulo: 'Recordar el saldo por el WhatsApp de la clínica',
      mensaje: `A ${cliente.nombre} le llega que tiene un saldo pendiente de ${formatCop(cliente.debe)}, y que si ya pagó mande la foto del comprobante.`,
      aceptar: 'Enviar',
    });
    if (!si) return;
    setEnviando(cliente.clave);
    setError(null);
    try {
      await api.post('/api/por-cobrar/recordar', { facturas: cliente.facturas.map((f) => f.id) });
      setEnviados((antes) => ({ ...antes, [cliente.clave]: 'Enviado por el bot' }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No salió el recordatorio');
    } finally {
      setEnviando(null);
    }
  }

  /** El mensaje de cobro, escrito para no sonar a cobrador. */
  function recordatorio(cliente: ClienteQueDebe): string {
    return [
      'Estimado/a paciente,',
      '',
      `Reciba un cordial saludo de parte de Clinilaser. Le recordamos amablemente que tiene un saldo pendiente de ${formatCop(cliente.debe)}.`,
      '',
      'Puede acercarse al centro o comunicarse con nosotros para coordinar el pago.',
      '',
      'Cordialmente,',
      'Clinilaser.',
    ].join('\n');
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl">Por cobrar</h1>
          <p className="mt-2 max-w-2xl text-muted">
            Quién debe, cuánto y desde cuándo. Primero lo último registrado; lo que lleva más de un
            mes sin cobrarse sale marcado.
          </p>
        </div>

        {/* Con la búsqueda puesta baja solo lo buscado, no toda la lista. */}
        <button
          type="button"
          onClick={() => void descargar()}
          disabled={descargando || items.length === 0}
          className="btn-outline text-sm"
        >
          {descargando ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <Download className="h-4 w-4" strokeWidth={1.8} aria-hidden />
          )}
          Descargar Excel
        </button>
      </div>

      {/* ---- El número grande ------------------------------------------- */}
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl border border-accent-200 bg-accent-100/50 px-5 py-4">
          <p className="text-xs uppercase tracking-wide text-accent-700">Falta por cobrar</p>
          <p className="mt-1 font-display text-3xl tabular-nums text-accent-700">
            {formatCop(debenEnTotal)}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-surface px-5 py-4">
          <p className="text-xs uppercase tracking-wide text-muted">Clientes con saldo</p>
          <p className="mt-1 font-display text-3xl tabular-nums">{items.length}</p>
        </div>
      </div>

      <div className="mt-6 flex min-w-[240px] items-center gap-2 rounded-xl border border-line bg-white px-3 py-2">
        <Search className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} aria-hidden />
        <input
          value={busqueda}
          onChange={(evento) => setBusqueda(evento.target.value)}
          placeholder="Nombre, cédula, teléfono o número de factura…"
          className="w-full bg-transparent text-sm outline-none placeholder:text-muted"
          aria-label="Buscar en lo que falta por cobrar"
        />
      </div>

      {error && (
        <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
      )}

      {cargando && items.length === 0 ? (
        <div className="flex items-center gap-3 py-20 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando…
        </div>
      ) : items.length === 0 ? (
        <div className="mt-8 rounded-3xl border border-dashed border-line bg-surface px-8 py-16 text-center">
          <CheckCircle2 className="mx-auto h-8 w-8 text-brand-400" strokeWidth={1.5} aria-hidden />
          <p className="mt-4 font-display text-lg">
            {busqueda ? 'Nadie con ese dato debe nada' : 'Todo al día'}
          </p>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
            {busqueda
              ? 'Prueba con otro nombre, cédula o número de factura.'
              : 'No hay ninguna factura con saldo pendiente.'}
          </p>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {items.map((cliente) => {
            const desplegado = abierto === cliente.clave;
            const vieja = cliente.diasDelMasViejo >= VIEJA;

            return (
              <li
                key={cliente.clave}
                className={`overflow-hidden rounded-2xl border bg-surface ${
                  vieja ? 'border-accent-300' : 'border-line'
                }`}
              >
                {/*
                  En el teléfono va en dos renglones: arriba el nombre a todo
                  el ancho, abajo el monto con los botones. Todo en una sola
                  fila —como en el escritorio— dejaba al nombre compitiendo por
                  el espacio con tres botones y una cifra de siete dígitos, y
                  «ivonne gamez» salía cortado en «i…».
                */}
                <div className="flex flex-col gap-3 p-5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-display text-lg leading-tight">{cliente.nombre}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted">
                      {cliente.documento && <span>C.C. {cliente.documento}</span>}
                      {cliente.telefono && <span>{telefonoLocal(cliente.telefono)}</span>}
                      <span>
                        {cliente.facturas.length}{' '}
                        {cliente.facturas.length === 1 ? 'factura' : 'facturas'}
                      </span>
                      {/*
                        La antigüedad, en palabras. «hace 94 días» dice mucho
                        más que una fecha de emisión que hay que restar de
                        cabeza para saber si es grave.
                      */}
                      <span className={vieja ? 'font-medium text-accent-700' : ''}>
                        {cliente.diasDelMasViejo === 0
                          ? 'de hoy'
                          : `hace ${cliente.diasDelMasViejo} ${
                              cliente.diasDelMasViejo === 1 ? 'día' : 'días'
                            }`}
                      </span>
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-3 sm:contents">
                    <p className="shrink-0 font-display text-2xl tabular-nums text-accent-700">
                      {formatCop(cliente.debe)}
                    </p>

                    <div className="flex shrink-0 items-center gap-2">
                      {cliente.telefono && (
                        <a
                          href={buildWhatsAppLink(cliente.telefono, recordatorio(cliente))}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Recordarle por WhatsApp"
                          className="btn-outline px-3 py-2 text-sm"
                        >
                          <MessageCircle className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                          <span className="sr-only sm:not-sr-only">Recordar</span>
                        </a>
                      )}
                      {cliente.telefono &&
                        (enviados[cliente.clave] ? (
                          <span className="inline-flex items-center gap-1 text-sm text-leaf-700">
                            <CheckCircle2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                            {enviados[cliente.clave]}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void recordarPorElBot(cliente)}
                            disabled={enviando === cliente.clave}
                            title="Mandarle el recordatorio desde el WhatsApp de la clínica"
                            className="btn-outline px-3 py-2 text-sm"
                          >
                            {enviando === cliente.clave ? (
                              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                            ) : (
                              <Send className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                            )}
                            <span className="sr-only sm:not-sr-only">Por el bot</span>
                          </button>
                        ))}

                      {/*
                        Quien ya debe y vuelve por otro tratamiento. Abre la
                        factura nueva con sus datos ya escritos: no hay que
                        volver a teclear nombre y cédula, que es justo donde se
                        crean los duplicados y donde se pierde el rastro de que
                        las dos deudas son de la misma persona. Ya en el
                        formulario, el propio aviso le recuerda cuánto debía.
                      */}
                      <Link
                        href={nuevaFacturaPara(cliente)}
                        title={`Nueva factura para ${cliente.nombre}`}
                        className="btn-outline px-3 py-2 text-sm"
                      >
                        <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />
                        <span className="sr-only sm:not-sr-only">Nueva factura</span>
                      </Link>

                      <button
                        type="button"
                        onClick={() => setAbierto(desplegado ? null : cliente.clave)}
                        aria-expanded={desplegado}
                        className="btn-outline px-3 py-2 text-sm"
                      >
                        <ChevronDown
                          className={`h-4 w-4 transition-transform ${desplegado ? 'rotate-180' : ''}`}
                          strokeWidth={1.8}
                          aria-hidden
                        />
                        <span className="sr-only sm:not-sr-only">
                          {desplegado ? 'Cerrar' : 'Ver facturas'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>

                {desplegado && (
                  <ul className="border-t border-line bg-cream/40">
                    {cliente.facturas.map((factura) => (
                      <li
                        key={factura.id}
                        className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line/60 px-5 py-3 last:border-0"
                      >
                        <Link
                          href={`/admin/facturacion/${factura.id}`}
                          className="font-medium text-brand-800 hover:underline"
                        >
                          {factura.numero}
                        </Link>
                        <span className="text-sm text-muted">
                          {/*
                            `issueDate` es una fecha SIN hora: se guarda a medianoche
                            UTC. Leerla con la zona de la clínica la corre cinco horas
                            hacia atrás y la factura del 30 salía aquí como del 29 —con
                            la misma factura mostrando otro día en facturación—.
                          */}
                          {fechaCorta(claveFecha(factura.issueDate))}
                        </span>
                        <span className="text-xs text-muted">
                          {formatCop(factura.total)} · abonado {formatCop(factura.deposit)}
                        </span>
                        <span className="ml-auto flex items-center gap-3">
                          <span className="font-medium tabular-nums text-accent-700">
                            {formatCop(factura.balance)}
                          </span>
                          <Link
                            href={`/admin/facturacion/${factura.id}`}
                            className="btn-primary px-3 py-1.5 text-xs"
                          >
                            Cobrar
                          </Link>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {items.length > 0 && (
        <p className="mt-8 flex items-start gap-2 text-xs leading-relaxed text-muted">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
          El saldo sale de los abonos registrados en cada factura. Al cobrar el último peso, el
          cliente desaparece solo de esta lista — aquí no se marca nada a mano.
        </p>
      )}
    </div>
  );
}
