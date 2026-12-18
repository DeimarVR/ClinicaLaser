'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Banknote,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Loader2,
  Plus,
  Receipt,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import {
  COLOR_METODO,
  ETIQUETA_ESTADO,
  etiquetaMetodo,
  fechaCorta,
  fechaLarga,
  claveFecha,
  mediosDePago,
  METODOS_PAGO,
  numeroFormateado,
  pesos,
  type Documento,
  type EstadoDocumento,
  type MetodoPago,
  type TipoDocumento,
} from '@/lib/facturacion';
import { hoyEnClinica } from '@/lib/format';
import { desplazar, type Periodo, type PeriodoOTodo } from '@/lib/periodos';
import { api } from '@/lib/apiClient';
// Solo `texto`: el `fecha` del hook choca con el estado de la fecha de esta pantalla.
import { texto, useParametrosDeLaUrl } from '@/lib/parametrosDeLaUrl';

/**
 * Facturación: el talonario, y qué se hizo en el periodo que se esté mirando.
 *
 * Las cifras de arriba NO se calculan aquí ni en el módulo de facturas: salen
 * del mismo resumen que usa Caja. Es la única forma de que las dos pantallas no
 * digan cosas distintas del mismo mes.
 *
 * Ojo con la diferencia, que es la de siempre: FACTURADO es lo vendido en el
 * periodo y COBRADO es el dinero que entró en el periodo, venga de la factura
 * que venga. Una factura de hoy cobrada el martes suma en dos periodos
 * distintos, cada cosa en el suyo.
 */

interface Resumen {
  desde: string;
  hasta: string;
  cobrado: number;
  cobradoPorMedio: Record<MetodoPago, number>;
  pagos: number;
  facturado: number;
  documentos: number;
  porCobrar: number;
}

/** Un abono cobrado en el periodo sobre una factura emitida otro día. */
interface AbonoDeOtroDia {
  id: string;
  paidAt: string;
  amount: number;
  method: MetodoPago;
  reference: string | null;
  recibio: string | null;
  factura: {
    id: string;
    series: string;
    number: number;
    clientName: string;
    issueDate: string;
    total: number;
    balance: number;
  };
}

interface Respuesta {
  items: Documento[];
  total: number;
  periodo: PeriodoOTodo;
  fecha: string;
  resumen: Resumen;
  abonosDeOtroDia: AbonoDeOtroDia[];
}

const FILTROS_TIPO: Array<{ valor: TipoDocumento | ''; etiqueta: string }> = [
  { valor: '', etiqueta: 'Todos' },
  { valor: 'FACTURA', etiqueta: 'Facturas' },
  { valor: 'COTIZACION', etiqueta: 'Cotizaciones' },
];

const FILTROS_ESTADO: Array<{ valor: EstadoDocumento | ''; etiqueta: string }> = [
  { valor: '', etiqueta: 'Cualquier estado' },
  { valor: 'EMITIDA', etiqueta: 'Emitidas' },
  { valor: 'PAGADA', etiqueta: 'Pagadas' },
  { valor: 'ANULADA', etiqueta: 'Anuladas' },
];

const PERIODOS: Array<{ valor: PeriodoOTodo; etiqueta: string }> = [
  { valor: 'dia', etiqueta: 'Día' },
  { valor: 'semana', etiqueta: 'Semana' },
  { valor: 'mes', etiqueta: 'Mes' },
  { valor: 'todo', etiqueta: 'Todo' },
];

/** Con el que abre la pantalla, y al que vuelve cuando se suelta la búsqueda. */
const PERIODO_POR_DEFECTO: PeriodoOTodo = 'dia';

/**
 * Un número del talonario y nada más: «CL-0042».
 *
 * Es el único formato que esta pantalla acepta en `?borrada=`. Mayúsculas,
 * guion y dígitos: lo que produce `numeroFormateado`, sin espacios ni texto
 * suelto donde se pueda colar una frase.
 */
const NUMERO_DE_DOCUMENTO = /^[A-Z]{1,6}-\d{1,6}$/;

/** El abono que el asistente entendió, ya comprobado. */
interface AbonoEntendido {
  valor: number;
  /** Nulo cuando no lo dijeron, o cuando llegó un medio que no existe. */
  metodo: MetodoPago | null;
}

/** «13 de septiembre de 2026», «del 7 al 13 de septiembre de 2026». */
function tituloDelRango(resumen: Resumen | undefined, periodo: PeriodoOTodo): string {
  if (periodo === 'todo') return 'Histórico completo';
  if (!resumen) return '';

  const desde = claveFecha(resumen.desde);
  // El final del rango viene exclusivo: el último día es el anterior.
  const hasta = claveFecha(new Date(new Date(resumen.hasta).getTime() - 86_400_000));

  if (periodo === 'dia') return fechaLarga(desde);

  // Dentro del mismo mes basta con el día: «del 7 al 13 de septiembre de 2026»
  // se lee de un vistazo, repetir el mes y el año dos veces no.
  const mismoMes = desde.slice(0, 7) === hasta.slice(0, 7);
  return mismoMes
    ? `del ${Number(desde.slice(8))} al ${fechaLarga(hasta)}`
    : `del ${fechaLarga(desde)} al ${fechaLarga(hasta)}`;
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
      className={`rounded-2xl border p-4 sm:p-5 ${
        destacada ? 'border-brand-200 bg-brand-50' : 'border-line bg-surface'
      }`}
    >
      <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-muted">
        <Icono className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
        {titulo}
      </div>
      <p className="mt-2 font-display text-xl tabular-nums sm:text-2xl">{valor}</p>
      {pie && <p className="mt-1 text-xs leading-snug text-muted">{pie}</p>}
    </div>
  );
}

/** Los medios con los que se pagó una factura, en pastillas. */
function Medios({ documento }: { documento: Documento }) {
  const medios = mediosDePago(documento.payments);

  if (medios.length === 0) {
    return (
      <span className="text-xs text-muted">
        {documento.type === 'COTIZACION' ? '—' : 'Sin abonos'}
      </span>
    );
  }

  return (
    <span className="flex flex-wrap gap-1">
      {medios.map((medio) => (
        <span
          key={medio}
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${COLOR_METODO[medio]}`}
        >
          {etiquetaMetodo(medio)}
        </span>
      ))}
    </span>
  );
}

export default function FacturacionPage() {
  const [datos, setDatos] = useState<Respuesta | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [busqueda, setBusqueda] = useState('');
  const [tipo, setTipo] = useState<TipoDocumento | ''>('');
  const [estado, setEstado] = useState<EstadoDocumento | ''>('');
  const [periodo, setPeriodo] = useState<PeriodoOTodo>(PERIODO_POR_DEFECTO);
  const [fecha, setFecha] = useState(hoyEnClinica());
  /** La factura que se borró en la pantalla anterior, si venía una. */
  const [borrada, setBorrada] = useState<string | null>(null);
  /** El abono que entendió el asistente, para que la persona sepa qué poner. */
  const [abono, setAbono] = useState<AbonoEntendido | null>(null);
  const [descargando, setDescargando] = useState(false);

  /*
   * UNA sola lectura de la dirección para todo lo que llega por ahí: la factura
   * borrada, la búsqueda que siembra el asistente y el abono que entendió.
   *
   * No pueden ser lecturas separadas, y el motivo es que cada una limpia la
   * dirección al acabar: la que corriera segunda se la encontraría vacía y
   * perdería lo suyo, así que llegar con `?q=maria&borrada=…` mostraba el aviso
   * y tiraba la búsqueda. Leyendo una vez y repartiendo, los casos conviven
   * y el hook limpia cuando ya no hace falta nada de la dirección.
   *
   * El hook, además, resuelve lo que el efecto a mano no podía: pedirle una
   * factura al asistente estando ya en esta pantalla no la vuelve a montar, y un
   * efecto de montaje no se enteraría nunca. Lo de no usar `useSearchParams`
   * sigue igual que antes, y el por qué está explicado en el propio hook.
   *
   * Cada cosa se ASIGNA, no se asigna solo cuando viene: el hook llama aquí
   * también con la dirección vacía si el aviso es del asistente, y eso es una
   * orden —«llévame a facturación, sin filtros»—. Un parámetro que no viene
   * suelta lo suyo; si no, la pantalla se quedaba clavada en la búsqueda
   * anterior mientras el chat decía que te llevaba sin filtros, y un aviso de
   * hace dos preguntas seguía puesto como si acabara de pasar.
   */
  useParametrosDeLaUrl((parametros) => {
    /*
     * `borrada` trae SOLO el número del documento y la frase se arma aquí.
     *
     * Antes llegaba la frase ya escrita y se pintaba tal cual en el recuadro
     * verde con el visto, que es el lenguaje de «hecho, por el sistema». Nadie
     * la validaba, así que bastaba mandarle un enlace a recepción para que el
     * panel —ya autenticado— afirmara lo que quisiera el que escribió el
     * enlace: «se anuló la CL-0042 a petición de la administradora», y debajo
     * el listado filtrado por ese cliente para darle cuerpo. Y el hook limpia
     * la dirección acto seguido, así que no quedaba ni rastro de que venía de
     * fuera. No es XSS —React escapa— sino hablar con la voz del sistema, que
     * para una estafa telefónica sobre cobros sirve igual.
     *
     * Lo que no encaje en el formato se descarta en silencio: quedarse sin
     * confirmación es mucho menos grave que confirmar algo que no pasó.
     */
    const numeroBorrado = texto(parametros, 'borrada');
    setBorrada(numeroBorrado && NUMERO_DE_DOCUMENTO.test(numeroBorrado) ? numeroBorrado : null);

    /*
     * El abono que entendió el asistente: «regístrale un abono de 50 mil a la
     * factura de (nombre)». Aquí NO se registra —eso es plata, y se confirma
     * dentro de la factura, que es donde está el formulario—, pero tirarlo era
     * peor que no leerlo: el chat decía que lo dejaba listo y la persona abría
     * la factura sin saber qué poner. Así que se lee y se enseña.
     *
     * Dígitos pelados y un medio de la lista; cualquier otra cosa no se pinta.
     * El valor sale de un `number` validado en el emisor, de modo que un «50.000»
     * o un «cincuenta mil» significa que alguien escribió la dirección a mano.
     */
    const valor = parametros.get('abonoValor')?.trim();
    const metodo = METODOS_PAGO.find((item) => item.id === parametros.get('abonoMetodo')?.trim());
    setAbono(
      valor && /^\d{1,9}$/.test(valor) && Number(valor) > 0
        ? { valor: Number(valor), metodo: metodo?.id ?? null }
        : null,
    );

    // Sembrar la búsqueda ya recarga el listado: `filtros` depende de ella.
    const buscado = texto(parametros, 'q');
    setBusqueda(buscado ?? '');
    /*
     * Con búsqueda, el periodo se abre a «todo». Sin esto la búsqueda llegaba
     * con el filtro de mes puesto, así que pedirle al asistente «búscame la
     * factura de Ivonne» —que casi siempre es una factura vieja con saldo—
     * devolvía una lista vacía y parecía que la factura no existía. Es la misma
     * trampa que esta pantalla ya avisa más abajo cuando alguien busca a mano.
     *
     * Y sin búsqueda vuelve al día: ese «todo» no lo eligió nadie, lo forzó la
     * búsqueda anterior, y soltarla tiene que soltarlo también.
     */
    setPeriodo(buscado ? 'todo' : PERIODO_POR_DEFECTO);
  });

  /**
   * Los mismos filtros que el listado, para el listado y para la descarga.
   *
   * Se arman una sola vez: si la descarga construyera los suyos por su lado,
   * el día que se agregue un filtro nuevo el Excel traería otra cosa que la
   * tabla y nadie sabría cuál de los dos números es el bueno.
   */
  const filtros = useCallback(() => {
    const parametros = new URLSearchParams();
    if (busqueda.trim()) parametros.set('q', busqueda.trim());
    if (tipo) parametros.set('type', tipo);
    if (estado) parametros.set('status', estado);
    parametros.set('periodo', periodo);
    parametros.set('fecha', fecha);
    return parametros;
  }, [busqueda, tipo, estado, periodo, fecha]);

  const cargar = useCallback(async () => {
    setCargando(true);

    try {
      setDatos(await api.get<Respuesta>(`/api/invoices?${filtros().toString()}`));
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar la facturación');
    } finally {
      setCargando(false);
    }
  }, [filtros]);

  async function descargar() {
    setDescargando(true);
    setError(null);
    try {
      await api.descargar(`/api/invoices/exportar?${filtros().toString()}`, 'Facturación.xlsx');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos generar el Excel');
    } finally {
      setDescargando(false);
    }
  }

  // Se espera a que deje de escribir antes de consultar.
  useEffect(() => {
    const temporizador = setTimeout(() => void cargar(), 300);
    return () => clearTimeout(temporizador);
  }, [cargar]);

  const resumen = datos?.resumen;
  const esHoy = fecha === hoyEnClinica();
  const conFecha = periodo !== 'todo';

  /** Lo cobrado, partido por medio, para el pie de la tarjeta de caja. */
  const detallePorMedio = resumen
    ? (Object.entries(resumen.cobradoPorMedio) as Array<[MetodoPago, number]>)
        .filter(([, monto]) => monto > 0)
        .map(([medio, monto]) => `${etiquetaMetodo(medio)} $ ${pesos(monto)}`)
        .join(' · ')
    : '';

  /** El abono entendido, en una frase; el medio solo si lo dijeron. */
  const resumenDelAbono = abono
    ? `$ ${pesos(abono.valor)}${
        abono.metodo ? ` en ${etiquetaMetodo(abono.metodo).toLowerCase()}` : ''
      }`
    : null;

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl">Facturación</h1>
          <p className="mt-2 text-muted">
            Facturas y cotizaciones del centro, con el mismo formato del talonario.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/*
            Descarga lo mismo que está en pantalla, con los filtros puestos.
            Va aquí arriba y no escondido al final de la tabla porque casi
            siempre se pide para mandárselo al contador, y eso se decide antes
            de ponerse a mirar filas.
          */}
          <button
            type="button"
            onClick={() => void descargar()}
            disabled={descargando}
            className="btn-outline text-sm"
          >
            {descargando ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Download className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            )}
            Descargar Excel
          </button>
          <Link href="/admin/facturacion/nueva" className="btn-primary">
            <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />
            Nueva Factura
          </Link>
        </div>
      </div>

      {/* ---- Qué periodo se está mirando -------------------------------- */}
      <div className="mt-8 flex flex-wrap items-center gap-3">
        <div className="flex rounded-xl border border-line bg-surface p-1">
          {PERIODOS.map((item) => (
            <button
              key={item.valor}
              type="button"
              onClick={() => setPeriodo(item.valor)}
              aria-pressed={periodo === item.valor}
              className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors sm:px-4 ${
                periodo === item.valor ? 'bg-brand-700 text-white' : 'text-ink/70 hover:bg-brand-50'
              }`}
            >
              {item.etiqueta}
            </button>
          ))}
        </div>

        {conFecha && (
          <>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setFecha(desplazar(fecha, periodo as Periodo, -1))}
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
                onClick={() => setFecha(desplazar(fecha, periodo as Periodo, 1))}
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
          </>
        )}
      </div>

      {/* ---- Lo que se hizo en el periodo ------------------------------- */}
      {resumen && (
        <>
          {/* `first-letter` y no `capitalize`: capitalize pone mayúscula en
              CADA palabra y dejaba «Del 1 Al 13 De Septiembre De 2026». */}
          <p className="mt-4 text-sm text-muted first-letter:uppercase">
            {tituloDelRango(resumen, periodo)}
          </p>

          {/*
            Dos columnas ya en el teléfono: apiladas, las cuatro tarjetas
            ocupaban una pantalla entera y había que bajar del todo para ver la
            primera factura.
          */}
          <div className="mt-3 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <Tarjeta
              titulo="Cobrado"
              valor={`$ ${pesos(resumen.cobrado)}`}
              pie={detallePorMedio || 'Sin movimientos'}
              icono={Wallet}
              destacada
            />
            <Tarjeta
              titulo="Facturado"
              valor={`$ ${pesos(resumen.facturado)}`}
              pie={`${resumen.documentos} ${resumen.documentos === 1 ? 'factura' : 'facturas'}`}
              icono={Receipt}
            />
            <Tarjeta
              titulo="Por cobrar"
              valor={`$ ${pesos(resumen.porCobrar)}`}
              pie="Saldo de lo facturado en el periodo"
              icono={Banknote}
            />
            <Tarjeta
              titulo="Abonos recibidos"
              valor={String(resumen.pagos)}
              pie={resumen.pagos === 1 ? 'un cobro registrado' : 'cobros registrados'}
              icono={FileText}
            />
          </div>
        </>
      )}

      {/* ---- Filtros ------------------------------------------------------ */}
      <div className="mt-8 flex flex-wrap items-center gap-3">
        <div className="flex min-w-[240px] flex-1 items-center gap-2 rounded-xl border border-line bg-white px-3 py-2">
          <Search className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} aria-hidden />
          <input
            value={busqueda}
            onChange={(evento) => setBusqueda(evento.target.value)}
            placeholder="Número, nombre, cédula o teléfono…"
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted"
            aria-label="Buscar documentos"
          />
        </div>

        <select
          value={tipo}
          onChange={(evento) => setTipo(evento.target.value as TipoDocumento | '')}
          aria-label="Filtrar por tipo"
          className="rounded-xl border border-line bg-white px-3 py-2 text-sm outline-none"
        >
          {FILTROS_TIPO.map((opcion) => (
            <option key={opcion.etiqueta} value={opcion.valor}>{opcion.etiqueta}</option>
          ))}
        </select>

        <select
          value={estado}
          onChange={(evento) => setEstado(evento.target.value as EstadoDocumento | '')}
          aria-label="Filtrar por estado"
          className="rounded-xl border border-line bg-white px-3 py-2 text-sm outline-none"
        >
          {FILTROS_ESTADO.map((opcion) => (
            <option key={opcion.etiqueta} value={opcion.valor}>{opcion.etiqueta}</option>
          ))}
        </select>
      </div>

      {error && <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>}

      {/*
        El verde con el visto dice «el sistema hizo esto», así que dentro solo
        va una frase de la casa con un número comprobado. Nunca texto que venga
        de la dirección.
      */}
      {borrada && (
        <div className="mt-6 flex items-center gap-3 rounded-2xl bg-leaf-100 px-5 py-4 text-sm text-leaf-700">
          <Check className="h-4 w-4 shrink-0" strokeWidth={2.2} aria-hidden />
          <span className="min-w-0 flex-1">Se borró el documento {borrada}.</span>
          <button
            type="button"
            onClick={() => setBorrada(null)}
            aria-label="Cerrar el aviso"
            className="shrink-0 rounded-full p-1"
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
          </button>
        </div>
      )}

      {/*
        El abono entendido va en otro color y con otro icono A PROPÓSITO: no se
        ha registrado nada, y pintarlo de verde con un visto haría creer que sí.
        Dice lo que hay que teclear y dónde.
      */}
      {resumenDelAbono && (
        <div className="mt-6 flex items-start gap-3 rounded-2xl bg-accent-100 px-5 py-4 text-sm text-accent-700">
          <Wallet className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
          <span className="min-w-0 flex-1">
            Abono entendido: <strong className="font-medium">{resumenDelAbono}</strong>. Abre la
            factura y regístralo ahí; desde esta pantalla no se guarda.
          </span>
          <button
            type="button"
            onClick={() => setAbono(null)}
            aria-label="Cerrar el aviso del abono"
            className="shrink-0 rounded-full p-1"
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
          </button>
        </div>
      )}

      {/*
        Con la búsqueda escrita y un periodo puesto, avisar que hay más fuera de
        él. Desde que la pantalla abre en «Día», buscar a alguien que tiene una
        factura hoy escondía todas las anteriores sin decir nada.
      */}
      {busqueda.trim() && conFecha && datos && datos.items.length > 0 && (
        <p className="mt-4 text-xs text-muted">
          Solo se muestran los de este periodo.{' '}
          <button
            type="button"
            onClick={() => setPeriodo('todo')}
            className="font-medium text-brand-800 hover:underline"
          >
            Buscar en todos los documentos
          </button>
        </p>
      )}

      {/* ---- Listado ------------------------------------------------------ */}
      {cargando && !datos ? (
        <div className="flex items-center gap-3 py-20 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando…
        </div>
      ) : datos && datos.items.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-line bg-surface px-6 py-16 text-center">
          <p className="text-sm text-muted">
            {conFecha
              ? 'No hay documentos de este periodo con esos filtros.'
              : 'No hay documentos con esos filtros.'}
          </p>
          {/*
            La escotilla de salida del filtro por fecha. Sin esto, buscar una
            factura de marzo estando en «mes» no devuelve nada y parece que la
            factura se perdió.
          */}
          {conFecha && (
            <button
              type="button"
              onClick={() => setPeriodo('todo')}
              className="btn-outline mt-4 px-4 py-2 text-sm"
            >
              Buscar en todos los documentos
            </button>
          )}
        </div>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-2xl border border-line bg-surface">
          <table className="w-full min-w-[820px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th scope="col" className="px-5 py-3 font-semibold">Número</th>
                <th scope="col" className="px-5 py-3 font-semibold">Fecha</th>
                <th scope="col" className="px-5 py-3 font-semibold">Cliente</th>
                <th scope="col" className="px-5 py-3 text-right font-semibold">Total</th>
                <th scope="col" className="px-5 py-3 text-right font-semibold">Saldo</th>
                <th scope="col" className="px-5 py-3 font-semibold">Pago</th>
                <th scope="col" className="px-5 py-3 font-semibold">Estado</th>
              </tr>
            </thead>
            <tbody>
              {datos?.items.map((documento) => {
                const etiqueta = ETIQUETA_ESTADO[documento.status];
                return (
                  <tr key={documento.id} className="border-b border-line/60 last:border-0">
                    <td className="px-5 py-3">
                      <Link
                        href={`/admin/facturacion/${documento.id}`}
                        className="flex items-center gap-2 font-medium text-brand-800 hover:underline"
                      >
                        <FileText className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} aria-hidden />
                        {numeroFormateado(documento)}
                      </Link>
                      {documento.type === 'COTIZACION' && (
                        <span className="ml-6 text-xs text-muted">Cotización</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-muted">
                      {fechaCorta(claveFecha(documento.issueDate))}
                    </td>
                    <td className="max-w-[220px] truncate px-5 py-3">{documento.clientName}</td>
                    <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums">
                      $ {pesos(documento.total)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums">
                      {documento.balance > 0 ? (
                        <span className="font-medium text-accent-700">$ {pesos(documento.balance)}</span>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <Medios documento={documento} />
                    </td>
                    <td className="px-5 py-3">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${etiqueta.clase}`}>
                        {etiqueta.texto}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {datos && datos.items.length > 0 && datos.total > datos.items.length && (
        <p className="mt-4 text-center text-xs text-muted">
          Mostrando {datos.items.length} de {datos.total} documentos.
        </p>
      )}

      <AbonosDeOtrosDias abonos={datos?.abonosDeOtroDia ?? []} />
    </div>
  );
}

/**
 * LOS ABONOS DEL PERIODO QUE NO ESTÁN EN LA TABLA DE ARRIBA.
 *
 * Por qué existe esta tabla, que es el arreglo de un fallo que reportó la
 * clínica: arriba, COBRADO cuenta la plata que ENTRÓ en el periodo y el listado
 * enseña las facturas EMITIDAS en el periodo. Las dos reglas están bien y no
 * son la misma, así que un abono de hoy sobre una factura de septiembre suma en
 * el total y no sale en ninguna fila. El día que lo vieron, el cobrado decía
 * 1.061.000 con seis facturas por 561.000 en pantalla, y los 500.000 de
 * diferencia eran un abono de una factura del mes pasado: medio millón en la
 * mano, contado en el total, y ni una línea que dijera de dónde venía.
 *
 * Con esto, lo de arriba más lo de aquí es exactamente el COBRADO, y el conteo
 * de caja se cierra en esta pantalla sin ir a buscar factura por factura.
 *
 * Va DEBAJO del listado y no arriba a propósito: lo normal es que esté vacía, y
 * una tabla vacía entre el resumen y las facturas es ruido todos los días para
 * servir un día. Cuando hay algo, se ve igual, porque la pantalla ya está
 * abajo cuando se está contando.
 */
function AbonosDeOtrosDias({ abonos }: { abonos: AbonoDeOtroDia[] }) {
  if (abonos.length === 0) return null;

  const suma = abonos.reduce((total, abono) => total + abono.amount, 0);

  return (
    <section className="mt-10">
      <h2 className="font-display text-lg">Abonos de facturas de otros días</h2>
      <p className="mt-1 text-sm text-muted">
        Entraron en este periodo, así que están sumados en el{' '}
        <strong className="font-medium text-ink">Cobrado</strong> de arriba, pero su factura es de
        otra fecha y por eso no sale en la lista. Son{' '}
        <strong className="font-medium text-ink">$ {pesos(suma)}</strong> en{' '}
        {abonos.length === 1 ? 'un cobro' : `${abonos.length} cobros`}.
      </p>

      <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-surface">
        <table className="w-full min-w-[820px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th scope="col" className="px-5 py-3 font-semibold">Factura</th>
              <th scope="col" className="px-5 py-3 font-semibold">Emitida</th>
              <th scope="col" className="px-5 py-3 font-semibold">Cliente</th>
              <th scope="col" className="px-5 py-3 text-right font-semibold">Abono</th>
              <th scope="col" className="px-5 py-3 font-semibold">Pago</th>
              <th scope="col" className="px-5 py-3 text-right font-semibold">Saldo</th>
              <th scope="col" className="px-5 py-3 font-semibold">Recibió</th>
            </tr>
          </thead>
          <tbody>
            {abonos.map((abono) => (
              <tr key={abono.id} className="border-b border-line/60 last:border-0">
                <td className="px-5 py-3">
                  <Link
                    href={`/admin/facturacion/${abono.factura.id}`}
                    className="flex items-center gap-2 font-medium text-brand-800 hover:underline"
                  >
                    <FileText className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} aria-hidden />
                    {numeroFormateado(abono.factura)}
                  </Link>
                </td>
                <td className="whitespace-nowrap px-5 py-3 text-muted">
                  {fechaCorta(claveFecha(abono.factura.issueDate))}
                </td>
                <td className="max-w-[200px] truncate px-5 py-3">{abono.factura.clientName}</td>
                <td className="whitespace-nowrap px-5 py-3 text-right font-medium tabular-nums">
                  $ {pesos(abono.amount)}
                </td>
                <td className="px-5 py-3">
                  <span
                    className={`rounded-full px-2.5 py-1 text-xs font-medium ${COLOR_METODO[abono.method]}`}
                  >
                    {etiquetaMetodo(abono.method)}
                  </span>
                  {abono.reference && (
                    <span className="ml-2 text-xs text-muted">{abono.reference}</span>
                  )}
                </td>
                {/* El saldo que le queda a ESA factura después del abono: es lo
                    que se contesta cuando el paciente pregunta cuánto debe. */}
                <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums">
                  {abono.factura.balance > 0 ? (
                    <span className="font-medium text-accent-700">
                      $ {pesos(abono.factura.balance)}
                    </span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
                <td className="max-w-[180px] truncate px-5 py-3 text-muted">
                  {abono.recibio ?? '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
