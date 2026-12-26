'use client';

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, MessageCircle, PhoneOff, RefreshCw } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { formatPhone } from '@/lib/format';
import { MigaConfiguracion } from '@/components/admin/MigaConfiguracion';
import { confirmar } from '@/components/admin/Dialogo';

/**
 * LOS MÉDICOS Y SU WHATSAPP (26/12).
 *
 * Cada médico contesta por su número. La doctora usa el principal del centro
 * (el que está en Vercel) y aquí solo se ve. Al doctor se le conecta el suyo:
 * se escoge de la lista de números de la cuenta de WhatsApp —sin copiar
 * identificadores de Meta a mano— y se registra con el PIN de dos pasos.
 *
 * Desde que queda conectado, lo que le escriban a ese número lo contesta el bot
 * del doctor, con sus tratamientos y su agenda, y sus recordatorios salen por
 * ese número.
 */

interface Medico {
  id: string;
  name: string;
  label: string;
  specialty: string;
  color: string;
  isDefault: boolean;
  whatsappPhoneId?: string | null;
  whatsappNumber?: string | null;
  whatsappNotifyPhone?: string | null;
}

interface NumeroDeMeta {
  id: string;
  cuenta: string;
  numero: string;
  nombre: string | null;
  estado: string | null;
  calidad: string | null;
  verificacion: string | null;
  principal: boolean;
  de: string | null;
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
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      const datos = await api.get<{ items: Medico[] }>('/api/medicos');
      setMedicos(datos.items);
      setError(null);
    } catch (fallo) {
      setError(mensajeDe(fallo));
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
          <TarjetaDelMedico key={m.id} medico={m} onCambio={cargar} />
        ))}
      </div>
    </div>
  );
}

function TarjetaDelMedico({ medico, onCambio }: { medico: Medico; onCambio: () => Promise<void> }) {
  const [personal, setPersonal] = useState(medico.whatsappNotifyPhone ?? '');
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<{ bien: boolean; texto: string } | null>(null);
  const [conectando, setConectando] = useState(false);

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
        'Su bot deja de contestar por ese número y sus recordatorios vuelven a salir por el número principal. ' +
        'Los mensajes que lleguen a ese número quedan sin respuesta hasta que se vuelva a conectar.',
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

      {medico.isDefault ? (
        <div className="mt-4 space-y-2 text-sm">
          <p className="flex items-center gap-2">
            <MessageCircle className="h-4 w-4 text-brand-700" strokeWidth={1.8} aria-hidden />
            Contesta por el número principal del centro
            {medico.whatsappNumber ? `: ${formatPhone(medico.whatsappNumber)}` : ''}.
          </p>
          <p className="text-muted">
            Sus dudas médicas le llegan a{' '}
            {medico.whatsappNotifyPhone ? formatPhone(medico.whatsappNotifyPhone) : 'nadie todavía'}. Ese número y el
            principal se cambian en Vercel.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4 text-sm">
          {conectado ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-leaf-100 px-4 py-3">
              <p className="flex items-center gap-2 text-leaf-700">
                <CheckCircle2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Su WhatsApp: {medico.whatsappNumber ? formatPhone(medico.whatsappNumber) : 'conectado'}. Lo contesta
                su bot.
              </p>
              <button type="button" onClick={() => void quitar()} className="btn-outline px-3 py-1.5 text-xs">
                Quitar
              </button>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-muted">
              <PhoneOff className="h-4 w-4" strokeWidth={1.8} aria-hidden />
              Sin número propio: hoy lo de {medico.label.toLowerCase() === 'doctor' ? 'el doctor' : medico.label.toLowerCase()} se
              contesta por el número principal.
            </p>
          )}

          {!conectando ? (
            <button type="button" onClick={() => setConectando(true)} className="btn-primary px-4 py-2 text-sm">
              {conectado ? 'Cambiar su número' : 'Conectar su número'}
            </button>
          ) : (
            <ConectarNumero
              medico={medico}
              onListo={async (texto) => {
                setConectando(false);
                setAviso({ bien: true, texto });
                await onCambio();
              }}
              onCancelar={() => setConectando(false)}
            />
          )}

          <div>
            <label htmlFor={`personal-${medico.id}`} className="field-label">
              Su WhatsApp personal (opcional)
            </label>
            <p className="mb-2 text-xs text-muted">
              A ese número el bot le pasa las dudas médicas que le escriban. Sin él, le llegan al equipo.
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
        </div>
      )}

      {aviso && (
        <p className={`mt-4 text-sm ${aviso.bien ? 'text-leaf-700' : 'text-red-700'}`} role="status">
          {aviso.texto}
        </p>
      )}
    </section>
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
      const libre = datos.items.find((n) => !n.principal && (!n.de || n.de === medico.label));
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
      await onListo(`Listo: el ${r.numero} ya es el WhatsApp de ${medico.label.toLowerCase() === 'doctor' ? 'el doctor' : medico.label.toLowerCase()}.`);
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
            const ocupado = n.principal || (n.de !== null && n.de !== medico.label);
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
                      {n.principal ? 'Número principal (doctora)' : n.de ? `Ya es de ${n.de.toLowerCase()}` : estadoLegible(n)}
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
