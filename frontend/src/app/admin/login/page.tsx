'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Loader2, Lock, Mail, TriangleAlert } from 'lucide-react';
import { Logo } from '@/components/site/Logo';
import { api, setToken } from '@/lib/apiClient';
import type { AdminUser } from '@/lib/types';

/**
 * Acceso al panel del centro.
 *
 * Una sola tarjeta centrada: es una pantalla de paso, no un lugar donde nadie
 * se detiene a leer. Todo lo que no sea el formulario compite con él.
 */
export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const data = await api.post<{ token: string; user: AdminUser }>(
        '/api/auth/login',
        { email, password },
        { auth: false },
      );
      setToken(data.token);
      /* Solo a la pantalla de firmas: una dirección cualquiera en el enlace no lleva a ninguna parte. */
      const volver = new URLSearchParams(window.location.search).get('volver');
      router.replace(volver === '/firmar' ? '/firmar' : '/admin');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos iniciar sesión');
      setLoading(false);
    }
  }

  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden bg-cream px-5 py-12">
      {/* Halos de marca, muy tenues: dan color al fondo sin robar atención. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -left-40 -top-40 h-[30rem] w-[30rem] rounded-full bg-brand-200/60 blur-3xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-48 -right-32 h-[28rem] w-[28rem] rounded-full bg-leaf-300/40 blur-3xl"
      />

      <main className="relative w-full max-w-[26rem]">
        <div className="rounded-3xl border border-line bg-surface p-8 shadow-lift sm:p-10">
          <div className="flex justify-center">
            <Logo height={54} />
          </div>

          <div className="mt-8 text-center">
            <h1 className="text-[1.75rem] leading-tight">¡Bienvenido de vuelta!</h1>
            <p className="mt-2 text-sm text-muted">Ingresa tus credenciales para continuar</p>
          </div>

          <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
            <div>
              <label htmlFor="email" className="field-label">
                Correo electrónico
              </label>
              <div className="relative">
                <Mail
                  className="pointer-events-none absolute left-4 top-1/2 h-[1.05rem] w-[1.05rem] -translate-y-1/2 text-muted"
                  strokeWidth={1.8}
                  aria-hidden
                />
                <input
                  id="email"
                  type="email"
                  required
                  autoComplete="email"
                  autoFocus
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className="field bg-brand-50/70 pl-12"
                  placeholder="admin@clinilaser.co"
                />
              </div>
            </div>

            <div>
              <label htmlFor="password" className="field-label">
                Contraseña
              </label>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute left-4 top-1/2 h-[1.05rem] w-[1.05rem] -translate-y-1/2 text-muted"
                  strokeWidth={1.8}
                  aria-hidden
                />
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="field bg-brand-50/70 pl-12 pr-12"
                  placeholder="••••••••"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  aria-pressed={showPassword}
                  className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-xl text-muted transition-colors hover:bg-brand-50 hover:text-brand-700"
                >
                  {showPassword ? (
                    <EyeOff className="h-[1.05rem] w-[1.05rem]" strokeWidth={1.8} aria-hidden />
                  ) : (
                    <Eye className="h-[1.05rem] w-[1.05rem]" strokeWidth={1.8} aria-hidden />
                  )}
                </button>
              </div>
            </div>

            {error && (
              <p
                role="alert"
                className="flex items-start gap-2.5 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700"
              >
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="btn w-full !py-3.5 bg-brand-400 text-brand-900 shadow-soft transition-colors
                         hover:bg-brand-500 hover:shadow-lift active:translate-y-px"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  Entrando…
                </>
              ) : (
                'Iniciar sesión'
              )}
            </button>
          </form>

          <Link
            href="/"
            className="mt-7 flex items-center justify-center gap-2 text-sm text-muted transition-colors hover:text-brand-700"
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            Volver al sitio
          </Link>
        </div>

        <p className="mt-6 text-center text-xs leading-relaxed text-muted">
          Acceso exclusivo del equipo de Clinilaser.
          <br />
          ¿Olvidaste tu contraseña? Pídele a un administrador que te la restablezca.
        </p>
      </main>
    </div>
  );
}
