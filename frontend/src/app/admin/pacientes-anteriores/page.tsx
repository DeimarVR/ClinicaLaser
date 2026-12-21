'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FileSpreadsheet, Loader2, Pause, Play, Send, Upload } from 'lucide-react';
import { api, ApiError } from '@/lib/apiClient';

/**
 * EL SALUDO A LOS PACIENTES ANTERIORES DE LA DOCTORA.
 *
 * Tres cosas en una pantalla, en el orden en que se usan: subir la base (una
 * vez), dejar lista la plantilla y encender el envío, y después mirar cómo va.
 * Lo que hace por debajo está explicado en
 * `server/modules/pacientesAnteriores/campana.service.ts`.
 */

type Estado = 'pendiente' | 'enviado' | 'fallido' | 'omitido' | 'no-escribir';
type Entrega = 'sent' | 'delivered' | 'read' | 'failed' | null;

interface Config {
  activa: boolean;
  porDia: number;
  plantilla: string;
  idioma: string;
  texto: string;
  autorizacion?: { porNombre: string; fecha: string; archivo: string; cantidad: number };
  ultimaTanda?: { fecha: string; enviados: number; detalle: string };
  ultimoError?: { fecha: string; detalle: string };
}

interface Fila {
  telefono: string;
  nombre: string;
  orden: number;
  estado: Estado;
  indicador: string;
  fechaEnLaBase: string | null;
  enviadoEn?: string;
  motivo?: string;
  entrega: Entrega;
  falloDeEntrega: string | null;
  respondio: boolean;
}

interface Resumen {
  config: Config;
  hoy: { fecha: string; enviados: number };
  diasQueFaltan: number | null;
  laDeHoyYaCorrio: boolean;
  conteo: Record<
    'total' | 'pendientes' | 'enviados' | 'entregados' | 'leidos' | 'respondieron' | 'noEscribir' | 'fallidos' | 'omitidos',
    number
  >;
  filas: Fila[];
}

interface Revision {
  hojas: string[];
  resumen: { encolados: number; creados: number; yaEranPacientes: number; yaEnLaCola: number; sinCelular: number; repetidos: number };
  primeros: Array<{ nombre: string; indicador: string; hoja: string }>;
  sinCelular: Array<{ nombre: string; celda: string; hoja: string; fila: number }>;
}

const FILTROS: Array<{ id: string; label: string; cumple: (f: Fila) => boolean }> = [
  { id: 'todos', label: 'Todos', cumple: () => true },
  { id: 'pendientes', label: 'En cola', cumple: (f) => f.estado === 'pendiente' },
  { id: 'enviados', label: 'Enviados', cumple: (f) => Boolean(f.enviadoEn) },
  { id: 'respondieron', label: 'Respondieron', cumple: (f) => f.respondio },
  { id: 'no-escribir', label: 'No escribir', cumple: (f) => f.estado === 'no-escribir' },
  { id: 'problemas', label: 'Con problema', cumple: (f) => f.estado === 'fallido' || f.estado === 'omitido' || f.entrega === 'failed' },
];

const fechaCorta = (iso: string) =>
  new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', timeZone: 'America/Bogota' });

const telefonoVisible = (t: string) => (t.startsWith('57') && t.length === 12 ? `${t.slice(2, 5)} ${t.slice(5, 8)} ${t.slice(8)}` : t);

function estadoEnPalabras(f: Fila): { texto: string; tono: string } {
  if (f.estado === 'no-escribir') return { texto: 'No escribir', tono: 'bg-line/70 text-ink/80' };
  if (f.estado === 'fallido' || f.entrega === 'failed') return { texto: 'No se pudo enviar', tono: 'bg-red-50 text-red-700' };
  if (f.estado === 'omitido') return { texto: 'Omitido', tono: 'bg-accent-100 text-accent-700' };
  if (f.respondio) return { texto: 'Respondió', tono: 'bg-leaf-100 text-leaf-700' };
  if (f.entrega === 'read') return { texto: 'Leído', tono: 'bg-brand-100 text-brand-700' };
  if (f.entrega === 'delivered') return { texto: 'Entregado', tono: 'bg-brand-50 text-brand-700' };
  if (f.enviadoEn) return { texto: 'Enviado', tono: 'bg-brand-50 text-brand-700' };
  return { texto: 'En cola', tono: 'bg-cream text-muted' };
}

/** Lee un archivo del navegador como base64, sin el prefijo «data:…;base64,». */
function enBase64(archivo: File): Promise<string> {
  return new Promise((resolver, fallar) => {
    const lector = new FileReader();
    lector.onload = () => resolver(String(lector.result).split(',')[1] ?? '');
    lector.onerror = () => fallar(new Error('No se pudo leer el archivo'));
    lector.readAsDataURL(archivo);
  });
}

export default function PacientesAnterioresPage() {
  const [datos, setDatos] = useState<Resumen | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      setDatos(await api.get<Resumen>('/api/pacientes-anteriores'));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No pudimos cargar la información.');
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-3xl">Pacientes anteriores</h1>
      <p className="mt-2 max-w-3xl text-muted">
        Los pacientes de la base de la doctora que autorizaron recibir mensajes. Cada mañana, de lunes a
        sábado, el sistema les escribe a unos pocos desde el WhatsApp de la clínica, y lo que contesten lo
        atiende el bot.
      </p>

      {error && <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>}
      {aviso && (
        <p role="status" className="mt-6 rounded-2xl bg-leaf-100 px-5 py-4 text-sm text-leaf-700">
          {aviso}
        </p>
      )}

      {cargando ? (
        <div className="flex items-center gap-3 py-20 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando…
        </div>
      ) : (
        datos && (
          <>
            <Importar
              yaHay={datos.conteo.total}
              alTerminar={(texto) => {
                setAviso(texto);
                void cargar();
              }}
            />
            {datos.conteo.total > 0 && (
              <>
                <Envio datos={datos} alCambiar={cargar} setAviso={setAviso} setError={setError} />
                <Progreso datos={datos} alCambiar={cargar} />
              </>
            )}
          </>
        )
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Importar({ yaHay, alTerminar }: { yaHay: number; alTerminar: (texto: string) => void }) {
  const [archivo, setArchivo] = useState<File | null>(null);
  const [revision, setRevision] = useState<Revision | null>(null);
  const [autorizado, setAutorizado] = useState(false);
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [abierto, setAbierto] = useState(yaHay === 0);

  async function revisar(elegido: File) {
    setArchivo(elegido);
    setRevision(null);
    setAutorizado(false);
    setError(null);
    setTrabajando(true);
    try {
      const contenido = await enBase64(elegido);
      setRevision(await api.post<Revision>('/api/pacientes-anteriores/importar', { archivo: elegido.name, contenido }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo revisar el archivo.');
    } finally {
      setTrabajando(false);
    }
  }

  async function importar() {
    if (!archivo || !autorizado) return;
    setTrabajando(true);
    setError(null);
    try {
      const contenido = await enBase64(archivo);
      const r = await api.post<{ resumen: Revision['resumen'] }>('/api/pacientes-anteriores/importar', {
        archivo: archivo.name,
        contenido,
        confirmar: true,
        autorizado: true,
      });
      setArchivo(null);
      setRevision(null);
      setAbierto(false);
      alTerminar(
        `Listo: ${r.resumen.encolados} pacientes quedaron en la cola (${r.resumen.creados} fichas nuevas). ` +
          'El envío está en pausa hasta que lo enciendas.',
      );
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo importar.');
    } finally {
      setTrabajando(false);
    }
  }

  if (!abierto) {
    return (
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-5 py-4">
        <p className="text-sm text-muted">
          <FileSpreadsheet className="mr-2 inline h-4 w-4 align-[-2px]" strokeWidth={1.8} aria-hidden />
          {yaHay} pacientes en la base. Si subes el archivo otra vez, solo entran los que falten.
        </p>
        <button type="button" className="btn-outline px-4 py-2 text-sm" onClick={() => setAbierto(true)}>
          Subir otra base
        </button>
      </div>
    );
  }

  return (
    <section className="card mt-6 p-6" aria-labelledby="importar-titulo">
      <h2 id="importar-titulo" className="font-display text-xl">
        Subir la base
      </h2>
      <p className="mt-1 text-sm text-muted">
        El Excel de la doctora (.xlsx). Se leen las hojas que tengan columnas NOMBRE y CELULAR; lo demás
        (diagnóstico, tratamiento, valor y observaciones) queda en la ficha de cada paciente.
      </p>

      <label className="btn-outline mt-5 inline-flex cursor-pointer px-4 py-2.5 text-sm">
        <Upload className="h-4 w-4" strokeWidth={1.8} aria-hidden />
        {archivo ? archivo.name : 'Elegir archivo'}
        <input
          type="file"
          accept=".xlsx"
          className="sr-only"
          onChange={(e) => {
            const elegido = e.target.files?.[0];
            if (elegido) void revisar(elegido);
            e.target.value = '';
          }}
        />
      </label>

      {trabajando && (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Leyendo…
        </p>
      )}
      {error && <p className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      {revision && (
        <div className="mt-5 space-y-4">
          <ul className="grid gap-3 sm:grid-cols-3">
            <Dato valor={revision.resumen.encolados} texto="entran a la cola" fuerte />
            <Dato valor={revision.resumen.sinCelular} texto="sin celular válido" />
            <Dato valor={revision.resumen.repetidos} texto="repetidos (queda el más reciente)" />
          </ul>
          {revision.resumen.yaEranPacientes > 0 && (
            <p className="text-sm text-muted">
              {revision.resumen.yaEranPacientes} ya tenían ficha en el sistema: se usa la que hay.
            </p>
          )}
          {revision.resumen.yaEnLaCola > 0 && (
            <p className="text-sm text-muted">{revision.resumen.yaEnLaCola} ya estaban en la cola y no se tocan.</p>
          )}
          {revision.sinCelular.length > 0 && (
            <details className="rounded-xl bg-cream px-4 py-3 text-sm">
              <summary className="cursor-pointer font-medium">Ver los que no tienen celular</summary>
              <ul className="mt-2 space-y-1 text-muted">
                {revision.sinCelular.map((f) => (
                  <li key={`${f.hoja}-${f.fila}`}>
                    {f.nombre || 'Sin nombre'} — hoja {f.hoja}, fila {f.fila}
                    {f.celda ? ` (celda: «${f.celda}»)` : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}

          <label className="flex items-start gap-3 rounded-xl border border-line px-4 py-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-brand-500"
              checked={autorizado}
              onChange={(e) => setAutorizado(e.target.checked)}
            />
            <span>
              Confirmo que estos pacientes autorizaron recibir mensajes de la clínica. Queda registrado con mi
              nombre y la fecha de hoy.
            </span>
          </label>

          <button
            type="button"
            className="btn-primary"
            disabled={!autorizado || trabajando || revision.resumen.encolados === 0}
            onClick={() => void importar()}
          >
            Importar {revision.resumen.encolados} pacientes
          </button>
        </div>
      )}
    </section>
  );
}

function Dato({ valor, texto, fuerte }: { valor: number; texto: string; fuerte?: boolean }) {
  return (
    <li className={`rounded-xl px-4 py-3 ${fuerte ? 'bg-brand-50' : 'bg-cream'}`}>
      <p className={`font-display text-2xl tabular-nums ${fuerte ? 'text-brand-700' : 'text-ink'}`}>{valor}</p>
      <p className="text-sm text-muted">{texto}</p>
    </li>
  );
}

/* ------------------------------------------------------------------ */

function Envio({
  datos,
  alCambiar,
  setAviso,
  setError,
}: {
  datos: Resumen;
  alCambiar: () => Promise<void>;
  setAviso: (t: string | null) => void;
  setError: (t: string | null) => void;
}) {
  const { config } = datos;
  const [plantilla, setPlantilla] = useState(config.plantilla);
  const [porDia, setPorDia] = useState(String(config.porDia));
  const [texto, setTexto] = useState(config.texto);
  const [telefonoPrueba, setTelefonoPrueba] = useState('');
  const [trabajando, setTrabajando] = useState<string | null>(null);

  const cambios = plantilla !== config.plantilla || Number(porDia) !== config.porDia || texto !== config.texto;

  async function guardar(extra: Partial<Config> = {}) {
    setTrabajando('guardar');
    setError(null);
    try {
      await api.put('/api/pacientes-anteriores', { plantilla, porDia: Number(porDia) || 25, texto, ...extra });
      await alCambiar();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo guardar.');
      return false;
    } finally {
      setTrabajando(null);
    }
  }

  async function accion(cuerpo: Record<string, unknown>, nombre: string) {
    setTrabajando(nombre);
    setError(null);
    setAviso(null);
    try {
      const r = await api.post<{ enviado?: boolean; detalle?: string; enviados?: number }>('/api/pacientes-anteriores/enviar', cuerpo);
      if (nombre === 'probar') setAviso(r.enviado ? 'Prueba enviada. Revisa ese WhatsApp.' : `No salió: ${r.detalle}`);
      else setAviso(r.enviados ? `Salieron ${r.enviados} mensajes.` : `No salió nada: ${r.detalle}.`);
      await alCambiar();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo hacer.');
    } finally {
      setTrabajando(null);
    }
  }

  const ejemplo = texto.replace(/\{\{\s*1\s*\}\}/g, datos.filas.find((f) => f.estado === 'pendiente')?.nombre.split(' ')[0] ?? 'Juan');

  return (
    <section className="card mt-6 p-6" aria-labelledby="envio-titulo">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="envio-titulo" className="font-display text-xl">
            Envío
          </h2>
          <p className="mt-1 text-sm text-muted">
            {config.activa
              ? `Encendido: ${config.porDia} por día, de lunes a sábado a las 9 a. m.`
              : 'En pausa: no se le escribe a nadie hasta que lo enciendas.'}
            {datos.diasQueFaltan
              ? datos.diasQueFaltan === 1
                ? ' Al ritmo elegido, termina en un día.'
                : ` Al ritmo elegido, faltan unos ${datos.diasQueFaltan} días.`
              : ''}
          </p>
        </div>
        <button
          type="button"
          className={config.activa ? 'btn-outline' : 'btn-primary'}
          disabled={trabajando !== null || (!config.activa && !config.plantilla)}
          onClick={async () => {
            if (await guardar({ activa: !config.activa })) {
              setAviso(config.activa ? 'Envío en pausa.' : 'Envío encendido. La próxima tanda sale mañana a las 9 a. m.');
            }
          }}
          title={!config.activa && !config.plantilla ? 'Primero escribe el nombre de la plantilla' : undefined}
        >
          {config.activa ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
          {config.activa ? 'Pausar' : 'Encender'}
        </button>
      </div>

      {config.ultimoError && (
        <p className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
          La última tanda se paró el {fechaCorta(config.ultimoError.fecha)}: {config.ultimoError.detalle}
        </p>
      )}

      <div className="mt-5 grid gap-4 sm:grid-cols-[1fr_10rem]">
        <div>
          <label htmlFor="pa-plantilla" className="field-label">
            Nombre de la plantilla en Meta
          </label>
          <input
            id="pa-plantilla"
            className="field"
            placeholder="saludo_pacientes_anteriores"
            value={plantilla}
            onChange={(e) => setPlantilla(e.target.value.trim().toLowerCase())}
          />
        </div>
        <div>
          <label htmlFor="pa-dia" className="field-label">
            Mensajes por día
          </label>
          <input
            id="pa-dia"
            className="field tabular-nums"
            inputMode="numeric"
            value={porDia}
            onChange={(e) => setPorDia(e.target.value.replace(/\D/g, '').slice(0, 3))}
          />
        </div>
      </div>

      <div className="mt-4">
        <label htmlFor="pa-texto" className="field-label">
          Texto de la plantilla <span className="font-normal text-muted">(igual al aprobado en Meta; {'{{1}}'} es el nombre)</span>
        </label>
        <textarea id="pa-texto" className="field min-h-[7rem]" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <p className="mt-2 rounded-xl bg-cream px-4 py-3 text-sm text-muted">
          <span className="font-medium text-ink">Así le llega: </span>
          {ejemplo}
        </p>
      </div>

      {cambios && (
        <button type="button" className="btn-primary mt-4" disabled={trabajando !== null} onClick={() => void guardar()}>
          Guardar cambios
        </button>
      )}

      <div className="mt-6 grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
        <div>
          <label htmlFor="pa-prueba" className="field-label">
            Probar con un número
          </label>
          <div className="flex gap-2">
            <input
              id="pa-prueba"
              className="field"
              inputMode="tel"
              placeholder="300 123 4567"
              value={telefonoPrueba}
              onChange={(e) => setTelefonoPrueba(e.target.value)}
            />
            <button
              type="button"
              className="btn-outline shrink-0 px-4"
              disabled={trabajando !== null || !config.plantilla || telefonoPrueba.replace(/\D/g, '').length < 10}
              onClick={() => void accion({ accion: 'probar', telefono: telefonoPrueba, nombre: 'Prueba' }, 'probar')}
            >
              <Send className="h-4 w-4" aria-hidden />
              Probar
            </button>
          </div>
          <p className="mt-1.5 text-xs text-muted">No cuenta para el cupo ni toca la cola.</p>
        </div>
        <div>
          <p className="field-label">Tanda de hoy</p>
          <p className="text-sm text-muted">
            Hoy salieron {datos.hoy.enviados} de {config.porDia}.
            {!datos.laDeHoyYaCorrio && config.activa ? ' La automática sale a las 9 a. m.' : ''}
          </p>
          <button
            type="button"
            className="btn-outline mt-2 px-4 py-2 text-sm"
            disabled={trabajando !== null || !config.activa || datos.hoy.enviados >= config.porDia}
            onClick={() => void accion({ accion: 'tanda' }, 'tanda')}
          >
            Enviar la de hoy ahora
          </button>
        </div>
      </div>

      {config.autorizacion && (
        <p className="mt-5 flex items-start gap-2 text-xs text-muted">
          <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0 text-leaf-700" aria-hidden />
          Autorización de mensajes confirmada por {config.autorizacion.porNombre} el{' '}
          {fechaCorta(config.autorizacion.fecha)} ({config.autorizacion.archivo}).
        </p>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */

function Progreso({ datos, alCambiar }: { datos: Resumen; alCambiar: () => Promise<void> }) {
  const [filtro, setFiltro] = useState('todos');
  const filas = useMemo(() => datos.filas.filter(FILTROS.find((f) => f.id === filtro)!.cumple), [datos.filas, filtro]);
  const c = datos.conteo;

  return (
    <section className="card mt-6 p-6" aria-labelledby="progreso-titulo">
      <h2 id="progreso-titulo" className="font-display text-xl">
        Cómo va
      </h2>
      <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Dato valor={c.pendientes} texto="en cola" />
        <Dato valor={c.enviados} texto={`enviados (${c.leidos} leídos)`} fuerte />
        <Dato valor={c.respondieron} texto="respondieron" />
        <Dato valor={c.noEscribir + c.fallidos + c.omitidos} texto="no escribir, omitidos o fallidos" />
      </ul>

      <div className="mt-5 flex flex-wrap gap-2" role="tablist" aria-label="Filtrar pacientes">
        {FILTROS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filtro === f.id}
            onClick={() => setFiltro(f.id)}
            className={`rounded-full px-3.5 py-1.5 text-sm transition-colors ${
              filtro === f.id ? 'bg-brand-700 text-white' : 'bg-cream text-ink hover:bg-brand-50'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[36rem] text-left text-sm">
          <thead className="text-xs text-muted">
            <tr className="border-b border-line">
              <th className="py-2 pr-3 font-medium">Paciente</th>
              <th className="py-2 pr-3 font-medium">Celular</th>
              <th className="py-2 pr-3 font-medium">En la base</th>
              <th className="py-2 pr-3 font-medium">Estado</th>
              <th className="py-2 font-medium" />
            </tr>
          </thead>
          <tbody>
            {filas.slice(0, 200).map((f) => {
              const estado = estadoEnPalabras(f);
              const motivo = f.falloDeEntrega ?? f.motivo;
              return (
                <tr key={f.telefono} className="border-b border-line/70 align-top">
                  <td className="py-2.5 pr-3">{f.nombre}</td>
                  <td className="py-2.5 pr-3 tabular-nums text-muted">{telefonoVisible(f.telefono)}</td>
                  <td className="py-2.5 pr-3 text-muted">{f.indicador || '—'}</td>
                  <td className="py-2.5 pr-3">
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${estado.tono}`}>{estado.texto}</span>
                    {f.enviadoEn && <span className="ml-2 text-xs text-muted">{fechaCorta(f.enviadoEn)}</span>}
                    {motivo && <p className="mt-1 text-xs text-muted">{motivo}</p>}
                  </td>
                  <td className="py-2.5 text-right">
                    {(f.estado === 'omitido' || f.estado === 'fallido') && (
                      <button
                        type="button"
                        className="text-xs font-medium text-brand-600 underline-offset-2 hover:underline"
                        onClick={async () => {
                          await api.post('/api/pacientes-anteriores/enviar', { accion: 'encolar', telefono: f.telefono });
                          await alCambiar();
                        }}
                      >
                        Volver a la cola
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filas.length > 200 && <p className="mt-3 text-xs text-muted">Se muestran los primeros 200 de {filas.length}.</p>}
        {!filas.length && <p className="py-6 text-center text-sm text-muted">Nadie en este filtro.</p>}
      </div>
    </section>
  );
}
