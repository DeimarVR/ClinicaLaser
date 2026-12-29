'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2, RotateCcw, Send } from 'lucide-react';
import { api } from '@/lib/apiClient';

/**
 * HABLAR CON EL BOT DE UN MÉDICO COMO SI UNO FUERA UN PACIENTE (29/12), también
 * con el bot apagado. No le escribe a nadie ni deja citas en la agenda: ver
 * `server/modules/bot/ensayo.ts`.
 */

interface Turno {
  de: 'persona' | 'bot';
  texto: string;
  /** Lo que en un chat de verdad le habría avisado al equipo. */
  aviso?: string;
}

interface Respuesta {
  respuestas: string[];
  archivos: string[];
  avisaAlEquipo: { motivo: string; pregunta: string } | null;
  citas: unknown[];
  fichas: unknown[];
}

const nuevoEnsayo = () => Math.random().toString(36).slice(2, 12).padEnd(8, '0');

export function ProbarBot({ medicoId }: { medicoId: string }) {
  const [ensayo, setEnsayo] = useState(nuevoEnsayo);
  const [turnos, setTurnos] = useState<Turno[]>([]);
  const [citas, setCitas] = useState<unknown[]>([]);
  const [fichas, setFichas] = useState<unknown[]>([]);
  const [texto, setTexto] = useState('');
  const [esperando, setEsperando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lista = useRef<HTMLDivElement>(null);

  useEffect(() => {
    lista.current?.scrollTo({ top: lista.current.scrollHeight });
  }, [turnos, esperando]);

  function empezarDeNuevo() {
    setEnsayo(nuevoEnsayo());
    setTurnos([]);
    setCitas([]);
    setFichas([]);
    setError(null);
  }

  async function enviar(e: FormEvent) {
    e.preventDefault();
    const dicho = texto.trim();
    if (!dicho || esperando) return;
    const antes = turnos;
    setTexto('');
    setError(null);
    setTurnos([...antes, { de: 'persona', texto: dicho }]);
    setEsperando(true);
    try {
      const r = await api.post<Respuesta>(`/api/medicos/${medicoId}/whatsapp/ensayo`, {
        ensayo,
        texto: dicho,
        historial: antes.map(({ de, texto: t }) => ({ de, texto: t })).slice(-60),
        citas,
        fichas,
      });
      const dichas: Turno[] = [
        ...r.respuestas.map((t) => ({ de: 'bot' as const, texto: t })),
        ...r.archivos.map((a) => ({ de: 'bot' as const, texto: `📎 ${a}` })),
      ];
      if (!dichas.length) dichas.push({ de: 'bot', texto: '(No contesta nada)' });
      if (r.avisaAlEquipo) dichas[dichas.length - 1].aviso = `${r.avisaAlEquipo.motivo}: «${r.avisaAlEquipo.pregunta}»`;
      setCitas(r.citas);
      setFichas(r.fichas);
      setTurnos([...antes, { de: 'persona', texto: dicho }, ...dichas]);
    } catch (fallo) {
      setTurnos(antes);
      setTexto(dicho);
      setError(fallo instanceof Error ? fallo.message : 'El bot no contestó. Inténtelo otra vez.');
    } finally {
      setEsperando(false);
    }
  }

  return (
    <div className="mt-3 rounded-2xl border border-line bg-white p-3">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs text-muted">
          Escríbale como si fuera un paciente. No le llega a nadie y las citas de aquí no quedan en la agenda.
        </p>
        {turnos.length > 0 && (
          <button type="button" onClick={empezarDeNuevo} disabled={esperando} className="btn-outline shrink-0 px-3 py-1.5 text-xs">
            <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Empezar de nuevo
          </button>
        )}
      </div>
      <div ref={lista} aria-live="polite" className="mt-3 max-h-96 space-y-2 overflow-y-auto">
        {turnos.map((t, i) => (
          <div key={i} className={t.de === 'persona' ? 'flex justify-end' : 'flex flex-col items-start'}>
            <p
              className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm ${
                t.de === 'persona' ? 'bg-brand-700 text-white' : 'bg-slate-100 text-ink'
              }`}
            >
              {t.texto}
            </p>
            {t.aviso && <p className="mt-1 max-w-[85%] text-xs text-muted">Le avisaría al equipo. {t.aviso}</p>}
          </div>
        ))}
        {esperando && <Loader2 className="h-4 w-4 animate-spin text-muted" aria-label="El bot está escribiendo" />}
      </div>
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
      <form onSubmit={(e) => void enviar(e)} className="mt-3 flex gap-2">
        <input
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          maxLength={1000}
          aria-label="Mensaje de prueba"
          placeholder="Hola, ¿cuánto vale la valoración?"
          className="field min-w-0 flex-1"
        />
        <button type="submit" disabled={esperando || !texto.trim()} className="btn-primary px-3 py-2 text-xs">
          <Send className="h-4 w-4" aria-hidden /> Enviar
        </button>
      </form>
    </div>
  );
}
