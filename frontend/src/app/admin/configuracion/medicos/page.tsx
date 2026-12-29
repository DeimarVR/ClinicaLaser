'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, PhoneOff, RefreshCw, Smartphone } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { formatPhone } from '@/lib/format';
import { MigaConfiguracion } from '@/components/admin/MigaConfiguracion';
import { confirmar } from '@/components/admin/Dialogo';
import { ProbarBot } from '@/components/admin/ProbarBot';

/**
 * LOS MÉDICOS Y SU WHATSAPP (26/12).
 *
 * Cada médico contesta por su número, la doctora y el doctor por igual: se
 * escoge de la lista de números de la cuenta de WhatsApp —sin copiar
 * identificadores de Meta a mano— y se registra con el PIN de dos pasos.
 *
 * Desde que queda conectado, lo que le escriban a ese número lo contesta el bot
 * de ese médico, con sus tratamientos y su agenda, y sus recordatorios salen
 * por ese número.
 */

interface Medico {
  id: string;
  slug: string;
  name: string;
  label: string;
  specialty: string;
  color: string;
  isDefault: boolean;
  whatsappPhoneId?: string | null;
  whatsappNumber?: string | null;
  whatsappNotifyPhone?: string | null;
  billingName?: string | null;
  billingDocument?: string | null;
  billingAddress?: string | null;
  billingPhone?: string | null;
  billingEmail?: string | null;
}

interface NumeroDeMeta {
  id: string;
  cuenta: string;
  numero: string;
  nombre: string | null;
  estado: string | null;
  calidad: string | null;
  verificacion: string | null;
  /** De qué médico es hoy. */
  de: string | null;
  /** El número que ese médico dejó: no se le puede dar a otro. */
  eraDe: string | null;
}

interface Sincronizacion {
  pedidaEn?: string;
  requestId?: string | null;
  error?: string | null;
  progreso?: number;
  terminadaEn?: string | null;
}

interface ConexionVista {
  phoneId: string;
  wabaId: string;
  medicoId: string;
  modo: 'coexistencia';
  numero: string | null;
  conectadaEn: string;
  botEncendido?: boolean;
  contactos?: Sincronizacion;
  historial?: Sincronizacion;
  plantillas?: { copiadas: number; yaEstaban: number; fallidas: string[]; en: string };
}

interface EstadoCoexistencia {
  disponible: boolean;
  faltan: string[];
  appId: string | null;
  configId: string | null;
  version: string;
  conexiones: Record<string, ConexionVista>;
  /** El número conectado en Meta, por médico. */
  numeros: Record<string, string | null>;
}

function mensajeDe(fallo: unknown): string {
  return fallo instanceof Error ? fallo.message : 'Algo falló. Inténtalo de nuevo.';
}

function estadoLegible(n: NumeroDeMeta): string {
  if (n.estado === 'CONNECTED') return 'Conectado a la API';
  if (n.verificacion && n.verificacion !== 'VERIFIED') return 'Falta verificarlo con el código en Meta';
  if (n.estado === 'PENDING') return 'Verificado, falta conectarlo';
  return n.estado ? n.estado.toLowerCase() : 'Sin estado';
}

export default function MedicosPage() {
  const [medicos, setMedicos] = useState<Medico[] | null>(null);
  const [coexistencia, setCoexistencia] = useState<EstadoCoexistencia | null>(null);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      const datos = await api.get<{ propio: string | null; items: Medico[] }>('/api/medicos');
      /* Quien es de un solo médico ve la tarjeta de ese médico: la otra no la puede cambiar. */
      setMedicos(datos.propio ? datos.items.filter((m) => m.slug === datos.propio) : datos.items);
      setError(null);
    } catch (fallo) {
      setError(mensajeDe(fallo));
    }
    /* Si esto falla no pasa nada: solo no se ofrece conectar con coexistencia. */
    try {
      setCoexistencia(await api.get<EstadoCoexistencia>('/api/medicos/whatsapp/coexistencia'));
    } catch {
      setCoexistencia(null);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  return (
    <div className="mx-auto max-w-3xl">
      <MigaConfiguracion />
      <h1 className="mt-6 text-3xl">Médicos y su WhatsApp</h1>
      <p className="mt-2 max-w-2xl text-muted">
        Cada médico contesta por su número. Lo que le escriban al número de un médico lo atiende su bot, con sus
        tratamientos y su agenda, y los recordatorios de sus citas salen por ese número.
      </p>

      {error && <p className="mt-6 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {!medicos && !error && (
        <p className="mt-8 flex items-center gap-2 text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Cargando…
        </p>
      )}

      <div className="mt-8 space-y-5">
        {medicos?.map((m) => (
          <TarjetaDelMedico key={m.id} medico={m} coexistencia={coexistencia} onCambio={cargar} />
        ))}
      </div>
    </div>
  );
}

function TarjetaDelMedico({
  medico,
  coexistencia,
  onCambio,
}: {
  medico: Medico;
  coexistencia: EstadoCoexistencia | null;
  onCambio: () => Promise<void>;
}) {
  const [personal, setPersonal] = useState(medico.whatsappNotifyPhone ?? '');
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<{ bien: boolean; texto: string } | null>(null);
  /* Cómo se está conectando: con un número de la cuenta del centro (PIN), o el de su celular (coexistencia). */
  const [conectando, setConectando] = useState<null | 'pin' | 'celular'>(null);
  const conexion = coexistencia?.conexiones[medico.id] ?? null;

  async function guardarPersonal() {
    setGuardando(true);
    setAviso(null);
    try {
      await api.put(`/api/medicos/${medico.id}`, { whatsappNotifyPhone: personal.trim() || null });
      setAviso({ bien: true, texto: 'Guardado.' });
      await onCambio();
    } catch (fallo) {
      setAviso({ bien: false, texto: mensajeDe(fallo) });
    } finally {
      setGuardando(false);
    }
  }

  async function quitar() {
    const si = await confirmar({
      titulo: `¿Quitarle el número a ${medico.label.toLowerCase()}?`,
      mensaje:
        (medico.isDefault
          ? 'Sus recordatorios y su bot vuelven a salir por el número que tenía antes. '
          : 'Su bot deja de contestar por ese número y sus recordatorios vuelven a salir por el número de la doctora. ') +
        (conexion
          ? 'Su WhatsApp Business sigue funcionando en el celular, pero lo que le escriban ya no se ve aquí.'
          : 'Los mensajes que lleguen a ese número quedan sin respuesta hasta que se vuelva a conectar.'),
      aceptar: 'Quitar',
      peligro: true,
    });
    if (!si) return;
    try {
      await api.delete(`/api/medicos/${medico.id}/whatsapp`);
      await onCambio();
    } catch (fallo) {
      setAviso({ bien: false, texto: mensajeDe(fallo) });
    }
  }

  const conectado = Boolean(medico.whatsappPhoneId);
  const numero = coexistencia?.numeros[medico.id] ?? medico.whatsappNumber;

  return (
    <section className="rounded-3xl border border-line bg-surface p-6">
      <div className="flex items-center gap-3">
        <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: medico.color }} aria-hidden />
        <h2 className="font-display text-xl leading-tight">{medico.label}</h2>
        <span className="text-sm text-muted">
          {medico.name}
          {medico.specialty ? ` · ${medico.specialty}` : ''}
        </span>
      </div>

      <div className="mt-4 space-y-4 text-sm">
          {conectado ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-leaf-100 px-4 py-3">
              <p className="flex items-center gap-2 text-leaf-700">
                <CheckCircle2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Su WhatsApp: {numero ? formatPhone(numero) : 'conectado'}.{' '}
                {conexion?.botEncendido === false ? 'Su bot está apagado' : 'Lo contesta su bot'}
                {conexion ? ', y sigue en su celular' : ''}.
              </p>
              {(!medico.isDefault || conexion) && (
                <button type="button" onClick={() => void quitar()} className="btn-outline px-3 py-1.5 text-xs">
                  Quitar
                </button>
              )}
            </div>
          ) : (
            <p className="flex items-center gap-2 text-muted">
              <PhoneOff className="h-4 w-4" strokeWidth={1.8} aria-hidden />
              {medico.isDefault
                ? 'Todavía no tiene un número conectado.'
                : `Todavía no tiene su número. Mientras tanto, lo ${delMedico(medico)} se contesta por el de la doctora.`}
            </p>
          )}

          {conexion && <EstadoDelCelular medico={medico} conexion={conexion} onCambio={onCambio} />}

          {conectando === null && (
            <div className="flex flex-wrap gap-2">
              {coexistencia?.disponible && (
                <button type="button" onClick={() => setConectando('celular')} className="btn-primary px-4 py-2 text-sm">
                  <Smartphone className="mr-1.5 inline h-4 w-4 align-[-3px]" strokeWidth={1.8} aria-hidden />
                  {conexion ? 'Volver a conectar su celular' : 'Conectar el WhatsApp de su celular'}
                </button>
              )}
              {/* El del PIN deja el número solo en el sistema, sin celular: no se ofrece si se puede conectar el del celular. */}
              {coexistencia?.disponible === false && (
                <button
                  type="button"
                  onClick={() => setConectando('pin')}
                  className={`${conectado ? 'btn-outline' : 'btn-primary'} px-4 py-2 text-sm`}
                >
                  {conectado ? 'Cambiar su número' : 'Conectar su número'}
                </button>
              )}
            </div>
          )}
          {conectando === null && !medico.isDefault && coexistencia && !coexistencia.disponible && (
            <p className="rounded-2xl border border-dashed border-line px-4 py-3 text-xs text-muted">
              <Smartphone className="mr-1 inline h-3.5 w-3.5 align-[-2px]" strokeWidth={1.8} aria-hidden />
              Conectar su WhatsApp <strong>sin quitárselo del celular</strong> se activa cuando Meta apruebe a Solventra
              como proveedor de tecnología.
            </p>
          )}
          {conectando === 'pin' && (
            <ConectarNumero
              medico={medico}
              onListo={async (texto) => {
                setConectando(null);
                setAviso({ bien: true, texto });
                await onCambio();
              }}
              onCancelar={() => setConectando(null)}
            />
          )}
          {conectando === 'celular' && coexistencia && (
            <ConectarSuCelular
              medico={medico}
              estado={coexistencia}
              onListo={async (texto) => {
                setConectando(null);
                setAviso({ bien: true, texto });
                await onCambio();
              }}
              onCancelar={() => setConectando(null)}
            />
          )}

          {medico.isDefault ? (
            <p className="text-muted">
              {medico.whatsappNotifyPhone
                ? `Las dudas médicas de sus pacientes llegan al ${formatPhone(medico.whatsappNotifyPhone)}.`
                : 'Las dudas médicas de sus pacientes todavía no le llegan a nadie.'}
            </p>
          ) : (
          <div>
            <label htmlFor={`personal-${medico.id}`} className="field-label">
              Su WhatsApp personal (opcional)
            </label>
            <p className="mb-2 text-xs text-muted">
              A ese número el bot le pasa las dudas médicas que le escriban. Sin él, le llegan a su mismo número, desde el otro WhatsApp del centro.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                id={`personal-${medico.id}`}
                className="field max-w-xs"
                inputMode="tel"
                autoComplete="off"
                placeholder="300 123 4567"
                value={personal}
                onChange={(e) => setPersonal(e.target.value)}
              />
              <button
                type="button"
                disabled={guardando}
                onClick={() => void guardarPersonal()}
                className="btn-outline px-4 py-2 text-sm"
              >
                {guardando ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>
          )}
      </div>

      <DatosDelMedico medico={medico} onCambio={onCambio} />

      {aviso && (
        <p className={`mt-4 text-sm ${aviso.bien ? 'text-leaf-700' : 'text-red-700'}`} role="status">
          {aviso.texto}
        </p>
      )}
    </section>
  );
}

/** Su nombre y los datos que salen en sus facturas (28/12): cada médico factura por su cuenta. */
function DatosDelMedico({ medico, onCambio }: { medico: Medico; onCambio: () => Promise<void> }) {
  const [abierto, setAbierto] = useState(false);
  const [datos, setDatos] = useState({
    name: medico.name,
    billingName: medico.billingName ?? '',
    billingDocument: medico.billingDocument ?? '',
    billingAddress: medico.billingAddress ?? '',
    billingPhone: medico.billingPhone ?? '',
    billingEmail: medico.billingEmail ?? '',
  });
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<{ bien: boolean; texto: string } | null>(null);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setGuardando(true);
    setAviso(null);
    try {
      await api.put(`/api/medicos/${medico.id}`, {
        name: datos.name.trim(),
        billingName: datos.billingName.trim() || null,
        billingDocument: datos.billingDocument.trim() || null,
        billingAddress: datos.billingAddress.trim() || null,
        billingPhone: datos.billingPhone.trim() || null,
        billingEmail: datos.billingEmail.trim() || null,
      });
      await onCambio();
      setAbierto(false);
      setAviso({ bien: true, texto: 'Guardado.' });
    } catch (fallo) {
      setAviso({ bien: false, texto: mensajeDe(fallo) });
    } finally {
      setGuardando(false);
    }
  }

  const campos: Array<[keyof typeof datos, string, string]> = [
    ['name', 'Cómo se muestra en el panel y a los pacientes', 'Dr. Nombre Apellido'],
    ['billingName', 'Nombre en la factura', 'Como está en el RUT'],
    ['billingDocument', 'NIT', '123456789-0'],
    ['billingAddress', 'Dirección', 'Carrera 35 # 17-68, tercer piso'],
    ['billingPhone', 'Teléfono (opcional)', '300 123 4567'],
    ['billingEmail', 'Correo (opcional)', 'correo@ejemplo.com'],
  ];

  return (
    <div className="mt-5 border-t border-line pt-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-semibold">Datos para sus facturas</p>
          <p className="text-muted">
            {medico.billingName || medico.billingDocument
              ? [medico.billingName, medico.billingDocument && `NIT ${medico.billingDocument}`, medico.billingAddress]
                  .filter(Boolean)
                  .join(' · ')
              : 'Sin llenar: sus facturas salen con los datos del centro.'}
          </p>
        </div>
        {!abierto && (
          <button type="button" onClick={() => setAbierto(true)} className="btn-outline px-3 py-1.5 text-xs">
            Editar
          </button>
        )}
      </div>

      {abierto && (
        <form onSubmit={(e) => void guardar(e)} className="mt-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {campos.map(([clave, rotulo, ejemplo]) => (
              <div key={clave}>
                <label htmlFor={`${clave}-${medico.id}`} className="field-label">
                  {rotulo}
                </label>
                <input
                  id={`${clave}-${medico.id}`}
                  className="field"
                  type={clave === 'billingEmail' ? 'email' : 'text'}
                  autoComplete="off"
                  required={clave === 'name'}
                  placeholder={ejemplo}
                  value={datos[clave]}
                  onChange={(e) => setDatos((d) => ({ ...d, [clave]: e.target.value }))}
                />
              </div>
            ))}
          </div>
          <div className="mt-4 flex gap-2">
            <button type="submit" disabled={guardando} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">
              {guardando ? 'Guardando…' : 'Guardar'}
            </button>
            <button type="button" onClick={() => setAbierto(false)} className="btn-outline px-4 py-2 text-sm">
              Cancelar
            </button>
          </div>
        </form>
      )}
      {aviso && (
        <p className={`mt-3 ${aviso.bien ? 'text-leaf-700' : 'text-red-700'}`} role="status">
          {aviso.texto}
        </p>
      )}
    </div>
  );
}

function ConectarNumero({
  medico,
  onListo,
  onCancelar,
}: {
  medico: Medico;
  onListo: (texto: string) => Promise<void>;
  onCancelar: () => void;
}) {
  const [numeros, setNumeros] = useState<NumeroDeMeta[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elegido, setElegido] = useState<string>('');
  const [pin, setPin] = useState('');
  const [enviando, setEnviando] = useState(false);

  const buscar = useCallback(async () => {
    setError(null);
    setNumeros(null);
    try {
      const datos = await api.get<{ items: NumeroDeMeta[] }>('/api/medicos/whatsapp/numeros');
      setNumeros(datos.items);
      const libre = datos.items.find((n) => !n.de && (!n.eraDe || n.eraDe === medico.label));
      setElegido((actual) => actual || libre?.id || '');
    } catch (fallo) {
      setError(mensajeDe(fallo));
    }
  }, [medico.label]);

  useEffect(() => {
    void buscar();
  }, [buscar]);

  async function conectar() {
    setEnviando(true);
    setError(null);
    try {
      const r = await api.post<{ numero: string }>(`/api/medicos/${medico.id}/whatsapp`, { phoneId: elegido, pin });
      setPin('');
      await onListo(`Listo: el ${r.numero} ya es el WhatsApp ${delMedico(medico)}.`);
    } catch (fallo) {
      setError(mensajeDe(fallo));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="rounded-2xl border border-line p-4">
      <p className="text-sm">
        Primero se agrega el número en WhatsApp Manager de Meta y se verifica con el código que le llega por SMS o
        llamada. Después aparece aquí.
      </p>

      <div className="mt-3 flex items-center justify-between">
        <span className="field-label mb-0">Números de la cuenta</span>
        <button type="button" onClick={() => void buscar()} className="inline-flex items-center gap-1 text-xs text-brand-700">
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden /> Volver a buscar
        </button>
      </div>

      {!numeros && !error && (
        <p className="mt-2 flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Buscando en Meta…
        </p>
      )}

      {numeros && numeros.length === 0 && (
        <p className="mt-2 text-sm text-muted">No hay números en la cuenta. Agrégalo primero en WhatsApp Manager.</p>
      )}

      {numeros && numeros.length > 0 && (
        <ul className="mt-2 space-y-2">
          {numeros.map((n) => {
            const ocupado = [n.de, n.eraDe].some((m) => m !== null && m !== medico.label);
            return (
              <li key={n.id}>
                <label
                  className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2 text-sm ${
                    elegido === n.id ? 'border-brand-400 bg-brand-50' : 'border-line'
                  } ${ocupado ? 'cursor-not-allowed opacity-50' : ''}`}
                >
                  <input
                    type="radio"
                    name={`numero-${medico.id}`}
                    className="mt-1"
                    disabled={ocupado}
                    checked={elegido === n.id}
                    onChange={() => setElegido(n.id)}
                  />
                  <span>
                    <span className="font-semibold">{n.numero}</span>
                    {n.nombre ? ` · ${n.nombre}` : ''}
                    <span className="block text-xs text-muted">
                      {n.de === medico.label
                        ? 'Es el que usa hoy'
                        : n.de
                          ? `Es de ${n.de.toLowerCase()}`
                          : n.eraDe
                            ? `Lo usaba antes ${n.eraDe.toLowerCase()}`
                            : estadoLegible(n)}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      <label htmlFor={`pin-${medico.id}`} className="field-label mt-4 block">
        PIN de verificación en dos pasos (6 números)
      </label>
      <p className="mb-2 text-xs text-muted">
        Si el número ya tiene PIN en Meta, es ese. Si no, el que escribas aquí queda puesto: anótalo en un lugar
        seguro. No se guarda en el sistema.
      </p>
      <input
        id={`pin-${medico.id}`}
        className="field max-w-[10rem] tracking-[0.3em]"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
      />

      {error && <p className="mt-3 text-sm text-red-700">{error}</p>}

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          disabled={enviando || !elegido || pin.length !== 6}
          onClick={() => void conectar()}
          className="btn-primary px-4 py-2 text-sm disabled:opacity-50"
        >
          {enviando ? 'Conectando…' : 'Conectar'}
        </button>
        <button type="button" onClick={onCancelar} className="btn-outline px-4 py-2 text-sm">
          Cancelar
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * El WhatsApp del celular del médico (coexistencia, 26/12)
 * ------------------------------------------------------------------ */

interface FbSdk {
  init(opciones: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(
    alTerminar: (respuesta: { authResponse?: { code?: string } | null; status?: string }) => void,
    opciones: Record<string, unknown>,
  ): void;
}

declare global {
  interface Window {
    FB?: FbSdk;
  }
}

/* Solo mensajes de Facebook de verdad: «algofacebook.com» no vale. */
const DE_FACEBOOK = /^https:\/\/([a-z0-9-]+\.)*facebook\.com$/;

let sdk: Promise<FbSdk> | null = null;

/**
 * Carga el SDK de Facebook SOLO cuando se va a conectar un número: el panel no
 * lo lleva en ninguna otra página. Se carga antes del clic que abre Meta,
 * porque si la ventana se abre después de una espera el navegador la bloquea.
 */
function cargarSdk(appId: string, version: string): Promise<FbSdk> {
  if (sdk) return sdk;
  sdk = new Promise<FbSdk>((resolver, rechazar) => {
    const listo = () => {
      if (!window.FB) return rechazar(new Error('No cargó Facebook.'));
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolver(window.FB);
    };
    if (window.FB) return listo();
    const script = document.createElement('script');
    script.src = 'https://connect.facebook.net/es_LA/sdk.js';
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = listo;
    script.onerror = () => {
      sdk = null;
      rechazar(new Error('No se pudo abrir Facebook. Revisa la conexión o algún bloqueador de anuncios.'));
    };
    document.body.appendChild(script);
  });
  return sdk;
}

function nombreDe(medico: Medico): string {
  const nombre = medico.label.toLowerCase();
  return nombre === 'doctor' ? 'el doctor' : nombre === 'doctora' ? 'la doctora' : nombre;
}

/** «del doctor» y no «de el doctor». */
function delMedico(medico: Medico): string {
  const nombre = nombreDe(medico);
  return nombre.startsWith('el ') ? `del ${nombre.slice(3)}` : `de ${nombre}`;
}

function ConectarSuCelular({
  medico,
  estado,
  onListo,
  onCancelar,
}: {
  medico: Medico;
  estado: EstadoCoexistencia;
  onListo: (texto: string) => Promise<void>;
  onCancelar: () => void;
}) {
  const [fase, setFase] = useState<'cargando' | 'listo' | 'en-meta' | 'guardando'>('cargando');
  const [error, setError] = useState<string | null>(null);
  const codigo = useRef<string | null>(null);
  const cuenta = useRef<{ wabaId: string | null; phoneId: string | null } | null>(null);
  const enviado = useRef(false);
  const intentoActual = useRef(0);

  useEffect(() => {
    if (!estado.appId) return;
    cargarSdk(estado.appId, estado.version)
      .then(() => setFase('listo'))
      .catch((fallo) => setError(mensajeDe(fallo)));
  }, [estado.appId, estado.version]);

  /* Se guarda cuando están las dos cosas: el código (llega al cerrar Meta) y la cuenta (llega por mensaje). */
  const guardarSiEstaTodo = useCallback(async (sinEsperarLaCuenta = false) => {
    if (enviado.current || !codigo.current || (!cuenta.current?.wabaId && !sinEsperarLaCuenta)) return;
    enviado.current = true;
    setFase('guardando');
    setError(null);
    try {
      const r = await api.post<{ numero: string }>(`/api/medicos/${medico.id}/whatsapp/coexistencia`, {
        codigo: codigo.current,
        wabaId: cuenta.current?.wabaId ?? null,
        phoneId: cuenta.current?.phoneId ?? null,
      });
      await onListo(`Listo: el ${r.numero} ya es el WhatsApp ${delMedico(medico)}, y sigue en su celular.`);
    } catch (fallo) {
      setError(mensajeDe(fallo));
      setFase('listo');
    } finally {
      /* El código de Meta sirve una sola vez: si algo falló, hay que volver a abrir Meta. */
      codigo.current = null;
      cuenta.current = null;
      enviado.current = false;
    }
  }, [medico, onListo]);

  useEffect(() => {
    const alMensaje = (evento: MessageEvent) => {
      if (!DE_FACEBOOK.test(evento.origin)) return;
      let datos: unknown = evento.data;
      if (typeof datos === 'string') {
        try {
          datos = JSON.parse(datos);
        } catch {
          return;
        }
      }
      const d = datos as { type?: string; event?: string; data?: Record<string, string | undefined> } | null;
      if (d?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (d.event?.startsWith('FINISH')) {
        cuenta.current = { wabaId: d.data?.waba_id ?? null, phoneId: d.data?.phone_number_id ?? null };
        void guardarSiEstaTodo();
      } else if (d.event === 'CANCEL' || d.event === 'ERROR') {
        setFase('listo');
        setError(
          d.data?.error_message
            ? `Meta dijo: ${d.data.error_message}`
            : 'Se cerró la ventana de Meta antes de terminar. Puedes volver a abrirla.',
        );
      }
    };
    window.addEventListener('message', alMensaje);
    return () => window.removeEventListener('message', alMensaje);
  }, [guardarSiEstaTodo]);

  function abrirMeta() {
    if (!window.FB || !estado.configId) return;
    setError(null);
    setFase('en-meta');
    codigo.current = null;
    cuenta.current = null;
    /*
     * Se mira si el navegador dejó abrir la ventana. Si él o un bloqueador de anuncios la bloquea, Meta no avisa y la
     * tarjeta se quedaba en «Terminando en Meta…» para siempre (28/12).
     */
    const intento = (intentoActual.current += 1);
    const abrirDeVerdad = window.open;
    let ventana: Window | null | undefined;
    window.open = (...args: Parameters<typeof window.open>) => (ventana = abrirDeVerdad.apply(window, args));
    const alTerminar = (respuesta: { authResponse?: { code?: string } | null }) => {
      /* Una ventana de un intento anterior ya no cuenta. */
      if (intento !== intentoActual.current) return;
      const c = respuesta.authResponse?.code;
      if (!c) {
        setFase('listo');
        setError((actual) => actual ?? 'No se terminó la conexión en Meta. Puedes volver a intentarlo.');
        return;
      }
      codigo.current = c;
      void guardarSiEstaTodo();
      /* La cuenta llega por mensaje casi siempre antes; si no llega, el servidor la saca del token. El código vence rápido. */
      window.setTimeout(() => {
        if (intento === intentoActual.current) void guardarSiEstaTodo(true);
      }, 3_000);
    };
    try {
      window.FB.login(alTerminar, {
        config_id: estado.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' },
      });
    } finally {
      window.open = abrirDeVerdad;
    }
    if (ventana === null) {
      setFase('listo');
      setError(
        'El navegador bloqueó la ventana de Meta. Si usa un bloqueador de anuncios (o Brave), páuselo para esta página, recárguela y vuelva a abrirla. Si no, permita las ventanas emergentes de este sitio.',
      );
    }
  }

  return (
    <div className="rounded-2xl border border-line p-4 text-sm">
      <p className="font-semibold">Conectar el WhatsApp del celular {delMedico(medico)}</p>
      <p className="mt-1 text-muted">
        Su número sigue funcionando en su celular igual que hoy, con sus chats. Además, lo que le escriban lo ve el
        panel. Su bot queda apagado al conectar: no le escribe a nadie hasta que usted lo encienda aquí mismo.
      </p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-muted">
        <li>Necesita la app <strong>WhatsApp Business</strong> actualizada en su celular (no el WhatsApp normal).</li>
        <li>Tenga el celular a la mano: Meta le pide aprobar la conexión desde la app.</li>
        <li>Se traen sus contactos y los chats de los últimos 6 meses (los de grupo no).</li>
        <li>Si tiene WhatsApp abierto en un computador, se le cierra: lo vuelve a abrir después.</li>
      </ul>

      {error && <p className="mt-3 text-red-700">{error}</p>}
      {fase === 'en-meta' && (
        <p className="mt-3 rounded-2xl bg-brand-50 px-4 py-3" role="status">
          Siga en la ventana de Facebook que se abrió. Si no la ve, búsquela detrás de esta o ábrala de nuevo.
        </p>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={fase !== 'listo' && fase !== 'en-meta'}
          onClick={abrirMeta}
          className="btn-primary px-4 py-2 text-sm disabled:opacity-50"
        >
          {fase === 'cargando' && !error ? 'Preparando…' : fase === 'en-meta' ? 'Abrir Meta otra vez' : fase === 'guardando' ? 'Conectando…' : 'Abrir Meta para conectar'}
        </button>
        <button type="button" onClick={onCancelar} className="btn-outline px-4 py-2 text-sm">
          Cancelar
        </button>
      </div>
    </div>
  );
}

function estadoDeSincronizacion(s: Sincronizacion | undefined, que: 'contactos' | 'historial'): string {
  if (!s) return 'sin pedir';
  if (s.error) return s.error;
  if (s.terminadaEn) return que === 'contactos' ? 'traídos' : 'traído completo';
  if (que === 'historial' && typeof s.progreso === 'number') return `llegando (${s.progreso} %)`;
  return s.requestId ? 'pedidos a Meta, llegando' : 'sin pedir';
}

function EstadoDelCelular({
  medico,
  conexion,
  onCambio,
}: {
  medico: Medico;
  conexion: ConexionVista;
  onCambio: () => Promise<void>;
}) {
  const [trabajando, setTrabajando] = useState<null | 'sincronizacion' | 'plantillas' | 'bot'>(null);
  const [probando, setProbando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dentroDelPlazo = Date.now() - new Date(conexion.conectadaEn).getTime() < 24 * 3_600_000;
  const faltaSincronizar = !conexion.contactos?.requestId || !conexion.historial?.requestId;

  async function reintentar(que: 'sincronizacion' | 'plantillas') {
    setTrabajando(que);
    setError(null);
    try {
      await api.patch(`/api/medicos/${medico.id}/whatsapp/coexistencia`, { que });
      await onCambio();
    } catch (fallo) {
      setError(mensajeDe(fallo));
    } finally {
      setTrabajando(null);
    }
  }

  const botEncendido = conexion.botEncendido !== false;
  async function cambiarBot() {
    if (!botEncendido) {
      const si = await confirmar({
        titulo: `¿Encender el bot ${delMedico(medico)}?`,
        mensaje:
          'Desde ese momento les contesta solo a los pacientes que escriban a ese número. Revise antes que estén sus tratamientos y su horario.',
        aceptar: 'Encender',
      });
      if (!si) return;
    }
    setTrabajando('bot');
    setError(null);
    try {
      await api.patch(`/api/medicos/${medico.id}/whatsapp/coexistencia`, { que: 'bot', encendido: !botEncendido });
      await onCambio();
    } catch (fallo) {
      setError(mensajeDe(fallo));
    } finally {
      setTrabajando(null);
    }
  }

  const p = conexion.plantillas;
  return (
    <div className="rounded-2xl border border-line px-4 py-3">
      <p className="flex items-center gap-2 font-semibold">
        <Smartphone className="h-4 w-4 text-brand-700" strokeWidth={1.8} aria-hidden />
        Sigue en su celular (coexistencia)
      </p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted">Bot</dt>
        <dd>{botEncendido ? 'encendido: les contesta a los pacientes' : 'apagado: los chats se ven aquí, pero no contesta'}</dd>
        <dt className="text-muted">Contactos</dt>
        <dd>{estadoDeSincronizacion(conexion.contactos, 'contactos')}</dd>
        <dt className="text-muted">Chats anteriores</dt>
        <dd>{estadoDeSincronizacion(conexion.historial, 'historial')}</dd>
        <dt className="text-muted">Plantillas</dt>
        <dd>
          {p
            ? `${p.copiadas} copiadas a su cuenta (Meta las revisa)${p.yaEstaban ? `, ${p.yaEstaban} ya estaban` : ''}${
                p.fallidas.length ? `. No se pudieron copiar: ${p.fallidas.join(', ')}` : ''
              }`
            : 'sin copiar'}
        </dd>
      </dl>
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={trabajando !== null}
          onClick={() => void cambiarBot()}
          className={`${botEncendido ? 'btn-outline' : 'btn-primary'} px-3 py-1.5 text-xs`}
        >
          {trabajando === 'bot' ? 'Guardando…' : botEncendido ? 'Apagar el bot' : 'Encender el bot'}
        </button>
        {faltaSincronizar && dentroDelPlazo && (
          <button
            type="button"
            disabled={trabajando !== null}
            onClick={() => void reintentar('sincronizacion')}
            className="btn-outline px-3 py-1.5 text-xs"
          >
            {trabajando === 'sincronizacion' ? 'Pidiendo…' : 'Volver a pedir contactos y chats'}
          </button>
        )}
        <button
          type="button"
          disabled={trabajando !== null}
          onClick={() => void reintentar('plantillas')}
          className="btn-outline px-3 py-1.5 text-xs"
        >
          {trabajando === 'plantillas' ? 'Copiando…' : 'Copiar las plantillas otra vez'}
        </button>
        <button type="button" onClick={() => setProbando(!probando)} aria-expanded={probando} className="btn-outline px-3 py-1.5 text-xs">
          {probando ? 'Cerrar la prueba' : 'Probar el bot'}
        </button>
      </div>
      {probando && <ProbarBot medicoId={medico.id} />}
    </div>
  );
}
