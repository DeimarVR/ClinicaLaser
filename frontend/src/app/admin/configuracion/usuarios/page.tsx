'use client';

import { useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2, UserPlus } from 'lucide-react';
import { api } from '@/lib/apiClient';
import type { MedicoDelPanel } from '@/lib/medicoElegido';
import type { Role } from '@/lib/types';
import { FirmaPad } from '@/components/admin/FirmaPad';
import { MigaConfiguracion } from '@/components/admin/MigaConfiguracion';

/**
 * LOS USUARIOS Y QUÉ VE CADA UNO (26/12). El de la doctora entra y ve solo lo
 * de ella: su agenda, sus chats, su plata. El servidor es el que filtra; aquí
 * se escoge de qué médico es cada quien.
 */

interface Usuario {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  professionalId: string | null;
  signature: string | null;
}

const PERMISOS: Record<Role, string> = {
  ADMIN: 'Administración',
  RECEPCION: 'Recepción',
  PROFESIONAL: 'Profesional',
};

function mensajeDe(fallo: unknown): string {
  return fallo instanceof Error ? fallo.message : 'Algo falló. Inténtalo de nuevo.';
}

function comoSeVe(medico: MedicoDelPanel): string {
  const nombre = medico.label.toLowerCase();
  return nombre === 'doctor' ? 'Solo lo del doctor' : nombre === 'doctora' ? 'Solo lo de la doctora' : `Solo lo de ${medico.label}`;
}

export default function UsuariosPage() {
  const [usuarios, setUsuarios] = useState<Usuario[] | null>(null);
  const [yo, setYo] = useState('');
  const [medicos, setMedicos] = useState<MedicoDelPanel[]>([]);
  const [aviso, setAviso] = useState<{ bien: boolean; texto: string } | null>(null);
  const [guardando, setGuardando] = useState<string | null>(null);
  const [creando, setCreando] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const [u, m] = await Promise.all([
        api.get<{ yo: string; items: Usuario[] }>('/api/usuarios'),
        api.get<{ items: MedicoDelPanel[] }>('/api/medicos'),
      ]);
      setUsuarios(u.items);
      setYo(u.yo);
      setMedicos(m.items);
    } catch (fallo) {
      setAviso({ bien: false, texto: mensajeDe(fallo) });
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function cambiar(usuario: Usuario, cambio: Partial<Pick<Usuario, 'role' | 'professionalId' | 'signature'>>) {
    setGuardando(usuario.id);
    setAviso(null);
    try {
      await api.put(`/api/usuarios/${usuario.id}`, cambio);
      setAviso({ bien: true, texto: `Guardado para ${usuario.fullName}.` });
      await cargar();
    } catch (fallo) {
      setAviso({ bien: false, texto: mensajeDe(fallo) });
    } finally {
      setGuardando(null);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <MigaConfiguracion />
      <h1 className="mt-6 text-3xl">Usuarios</h1>
      <p className="mt-2 max-w-2xl text-muted">
        Quién entra al panel y qué ve. Si es uno de los médicos, ve solo sus citas, sus chats y su facturación.
      </p>

      {aviso && (
        <p
          role="status"
          className={`mt-6 rounded-2xl px-4 py-3 text-sm ${aviso.bien ? 'bg-leaf-100 text-leaf-700' : 'bg-red-50 text-red-700'}`}
        >
          {aviso.texto}
        </p>
      )}
      {!usuarios && !aviso && (
        <p className="mt-8 flex items-center gap-2 text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Cargando…
        </p>
      )}

      <ul className="mt-8 space-y-3">
        {usuarios?.map((u) => (
          <li key={u.id} className="rounded-3xl border border-line bg-surface p-5">
            <p className="font-medium">
              {u.fullName}
              {u.id === yo && <span className="ml-2 text-sm font-normal text-muted">(tú)</span>}
            </p>
            <p className="text-sm text-muted">{u.email}</p>
            {u.id === yo ? (
              <p className="mt-3 text-sm text-muted">{PERMISOS[u.role]} · Ve todo</p>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <Escoger
                  id={`ve-${u.id}`}
                  etiqueta="Qué ve"
                  valor={u.professionalId ?? ''}
                  ocupado={guardando === u.id}
                  opciones={[['', 'Todo, los dos médicos'], ...medicos.map((m) => [m.id, comoSeVe(m)] as [string, string])]}
                  onCambio={(v) => void cambiar(u, { professionalId: v || null })}
                />
                <Escoger
                  id={`permiso-${u.id}`}
                  etiqueta="Permiso"
                  valor={u.role}
                  ocupado={guardando === u.id}
                  opciones={Object.entries(PERMISOS)}
                  onCambio={(v) => void cambiar(u, { role: v as Role })}
                />
                <FirmaDeUsuario usuario={u} ocupado={guardando === u.id} onGuardar={(signature) => cambiar(u, { signature })} />
              </div>
            )}
          </li>
        ))}
      </ul>

      {usuarios &&
        (creando ? (
          <UsuarioNuevo
            medicos={medicos}
            onCancelar={() => setCreando(false)}
            onListo={async (nombre) => {
              setCreando(false);
              setAviso({ bien: true, texto: `${nombre} ya puede entrar al panel.` });
              await cargar();
            }}
          />
        ) : (
          <button type="button" onClick={() => setCreando(true)} className="btn-primary mt-6">
            <UserPlus className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            Crear un usuario
          </button>
        ))}
    </div>
  );
}

function Escoger({
  id,
  etiqueta,
  valor,
  opciones,
  ocupado = false,
  onCambio,
}: {
  id: string;
  etiqueta: string;
  valor: string;
  opciones: Array<[string, string]>;
  ocupado?: boolean;
  onCambio: (valor: string) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {etiqueta}
      </label>
      <select id={id} className="field" value={valor} disabled={ocupado} onChange={(e) => onCambio(e.target.value)}>
        {opciones.map(([v, texto]) => (
          <option key={v} value={v}>
            {texto}
          </option>
        ))}
      </select>
    </div>
  );
}

function UsuarioNuevo({
  medicos,
  onListo,
  onCancelar,
}: {
  medicos: MedicoDelPanel[];
  onListo: (nombre: string) => Promise<void>;
  onCancelar: () => void;
}) {
  const [datos, setDatos] = useState({ fullName: '', email: '', password: '', role: 'RECEPCION', professionalId: '' });
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [verClave, setVerClave] = useState(false);
  const poner = (campo: keyof typeof datos) => (valor: string) => setDatos((d) => ({ ...d, [campo]: valor }));

  async function crear(evento: React.FormEvent) {
    evento.preventDefault();
    setEnviando(true);
    setError(null);
    try {
      await api.post('/api/usuarios', { ...datos, professionalId: datos.professionalId || null });
      await onListo(datos.fullName.trim());
    } catch (fallo) {
      setError(mensajeDe(fallo));
      setEnviando(false);
    }
  }

  return (
    <form onSubmit={crear} noValidate className="mt-6 rounded-3xl border border-line bg-surface p-6">
      <h2 className="font-display text-xl">Usuario nuevo</h2>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {(
          [
            ['fullName', 'Nombre completo', 'text'],
            ['email', 'Correo con el que entra', 'email'],
          ] as const
        ).map(([campo, etiqueta, tipo]) => (
          <div key={campo}>
            <label htmlFor={`nuevo-${campo}`} className="field-label">
              {etiqueta}
            </label>
            <input
              id={`nuevo-${campo}`}
              type={tipo}
              autoComplete="off"
              className="field"
              value={datos[campo]}
              onChange={(e) => poner(campo)(e.target.value)}
            />
          </div>
        ))}
        <Escoger
          id="nuevo-ve"
          etiqueta="Qué ve"
          valor={datos.professionalId}
          opciones={[['', 'Todo, los dos médicos'], ...medicos.map((m) => [m.id, comoSeVe(m)] as [string, string])]}
          onCambio={poner('professionalId')}
        />
        <Escoger id="nuevo-permiso" etiqueta="Permiso" valor={datos.role} opciones={Object.entries(PERMISOS)} onCambio={poner('role')} />
        <div className="sm:col-span-2">
          <label htmlFor="nuevo-password" className="field-label">
            Contraseña inicial
          </label>
          <div className="relative">
            <input
              id="nuevo-password"
              type={verClave ? 'text' : 'password'}
              autoComplete="new-password"
              className="field pr-12"
              value={datos.password}
              onChange={(e) => poner('password')(e.target.value)}
            />
            <button
              type="button"
              onClick={() => setVerClave((visible) => !visible)}
              aria-label={verClave ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              aria-pressed={verClave}
              className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-xl text-muted transition-colors hover:bg-brand-50 hover:text-brand-700"
            >
              {verClave ? (
                <EyeOff className="h-[1.05rem] w-[1.05rem]" strokeWidth={1.8} aria-hidden />
              ) : (
                <Eye className="h-[1.05rem] w-[1.05rem]" strokeWidth={1.8} aria-hidden />
              )}
            </button>
          </div>
          <p className="mt-1.5 text-xs text-muted">Mínimo 8 caracteres. Después la cambia en «Mi cuenta».</p>
        </div>
      </div>
      {error && <p className="mt-4 text-sm text-red-700">{error}</p>}
      <div className="mt-6 flex gap-2">
        <button type="submit" disabled={enviando} className="btn-primary disabled:opacity-50">
          {enviando ? 'Creando…' : 'Crear usuario'}
        </button>
        <button type="button" onClick={onCancelar} className="btn-outline">
          Cancelar
        </button>
      </div>
    </form>
  );
}

/** La firma o el sello que sale en los documentos que hace este usuario. */
function FirmaDeUsuario({ usuario, ocupado, onGuardar }: { usuario: Usuario; ocupado: boolean; onGuardar: (firma: string | null) => Promise<void> }) {
  const [abierta, setAbierta] = useState(false);
  const [firma, setFirma] = useState(usuario.signature);

  if (!abierta) {
    return (
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        {usuario.signature ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={usuario.signature} alt={`Firma de ${usuario.fullName}`} className="h-12 rounded-lg border border-line bg-white p-1" />
        ) : (
          <span className="text-sm text-muted">Sin firma guardada</span>
        )}
        <button type="button" onClick={() => setAbierta(true)} className="btn-outline px-4 py-2 text-sm">
          {usuario.signature ? 'Cambiar firma' : 'Poner firma'}
        </button>
      </div>
    );
  }
  return (
    <div className="sm:col-span-2">
      <FirmaPad valor={firma} onCambio={setFirma} ayuda="Sale en las fórmulas, facturas y fichas que haga este usuario." />
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={ocupado || firma === usuario.signature}
          onClick={() => void onGuardar(firma).then(() => setAbierta(false))}
          className="btn-primary px-4 py-2 text-sm"
        >
          Guardar firma
        </button>
        <button
          type="button"
          onClick={() => {
            setFirma(usuario.signature);
            setAbierta(false);
          }}
          className="btn-outline px-4 py-2 text-sm"
        >
          Cancelar
        </button>
      </div>
    </div>
  );
}
