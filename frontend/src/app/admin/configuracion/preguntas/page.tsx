'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bot,
  Loader2,
  MessageCircleQuestion,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/apiClient';
import { MigaConfiguracion } from '@/components/admin/MigaConfiguracion';
import { PREGUNTAS_SUGERIDAS } from '@/lib/preguntasSugeridas';
import type { AdminUser } from '@/lib/types';
import { confirmar } from '@/components/admin/Dialogo';
import { AdjuntoDePregunta, type AdjuntoDeLaPregunta } from '@/components/admin/AdjuntoDePregunta';

/**
 * Lo que el bot contesta cuando le preguntan algo que no es un horario.
 *
 * ------------------------------------------------------------------------
 * Por qué esta pantalla existe
 * ------------------------------------------------------------------------
 *
 * El bot ya sabía horarios, dirección y qué tratamientos hay, porque las tres
 * cosas salen de la base. Lo que la gente pregunta de verdad todos los días —si
 * hay parqueadero, si reciben tarjeta, si hay que pedir cita previa, qué llevar
 * a la primera consulta, si atienden menores, si hay que venir con el pelo
 * lavado— no estaba en ninguna parte del sistema, así que el bot lo trataba como
 * fuera de su trabajo y pasaba el caso a una persona veinte veces al día.
 *
 * Eso lo saben solo en el centro y cambia sin avisar, así que se escribe aquí y
 * no en el código: el día que pongan datáfono, se corrige esta lista y el bot lo
 * nota en cinco minutos, sin desplegar nada.
 *
 * ------------------------------------------------------------------------
 * Las tres cosas que esta pantalla tiene que dejar claras
 * ------------------------------------------------------------------------
 *
 *   1. QUÉ FALTA POR CONTESTAR. Las preguntas de siempre se ofrecen para
 *      añadirlas en blanco. Sin respuesta inventada, nunca: si el sistema dice
 *      que reciben tarjeta y no la reciben, el bot miente con el nombre del
 *      centro encima.
 *
 *   2. CUÁLES USA EL BOT Y CUÁLES NO. Una fila puede estar aquí y no llegar al
 *      bot por tres motivos distintos —sin respuesta, desactivada, o por debajo
 *      del tope del prompt— y el arreglo de cada uno es otro. Así que cada fila
 *      dice cuál es su caso en vez de dejarlo adivinar.
 *
 *   3. CUÁNDO EL FILTRO LA VA A FRENAR. Si alguien escribe una respuesta con un
 *      precio dentro, el bot no la va a poder decir: el filtro de salida la
 *      bloquea y escala a una persona. Eso es la regla del centro y está bien,
 *      pero escribir algo, guardarlo, ver un «listo» y que el bot nunca lo diga
 *      sería desconcertante. Lo avisa el servidor al guardar y en cada carga, y
 *      lo decide el MISMO código que lo frena en producción.
 */

interface Pregunta {
  id: string;
  question: string;
  answer: string;
  sortOrder: number;
  active: boolean;
  updatedAt: string;
  updatedByName: string | null;
  avisoDelFiltro: string | null;
  numeroParaElBot: number | null;
  /** El archivo que sale detrás de la respuesta (video de cómo llegar, medios de pago). */
  adjunto?: AdjuntoDeLaPregunta | null;
  /** De qué médico es (26/12). Nulo = la dicen los dos bots. */
  professionalId?: string | null;
}

interface MedicoDeLaPregunta {
  id: string;
  label: string;
}

/**
 * LOS MÉDICOS, para decir de quién es cada respuesta (26/12). Cada médico tiene
 * su WhatsApp y su bot: lo que es de la doctora (el precio de su valoración, sus
 * cuentas) no lo dice el bot del doctor.
 */
function useMedicos(): MedicoDeLaPregunta[] {
  const [medicos, setMedicos] = useState<MedicoDeLaPregunta[]>([]);
  useEffect(() => {
    void api
      .get<{ items: MedicoDeLaPregunta[] }>('/api/medicos')
      .then((d) => setMedicos(d.items))
      .catch(() => setMedicos([]));
  }, []);
  return medicos;
}

interface Respuesta {
  items: Pregunta[];
  tope: number;
  topeRespuesta: number;
}

export default function PreguntasDelCentroPage() {
  const medicos = useMedicos();
  const [items, setItems] = useState<Pregunta[]>([]);
  const [tope, setTope] = useState(12);
  const [topeRespuesta, setTopeRespuesta] = useState(600);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [alerta, setAlerta] = useState<string | null>(null);
  const [usuario, setUsuario] = useState<AdminUser | null>(null);
  const [moviendo, setMoviendo] = useState(false);

  const [editando, setEditando] = useState<Pregunta | null>(null);
  const [creando, setCreando] = useState<string | null>(null);

  /*
   * `silencioso`: recargar DESPUÉS de mover, activar, borrar o adjuntar sin
   * tapar la lista con el «Cargando…». Antes cada acción hacía desaparecer la
   * lista un momento y en el celular la página saltaba (revisión del 20/10).
   * Solo la primera carga enseña el aviso.
   */
  const cargar = useCallback(async ({ silencioso = false }: { silencioso?: boolean } = {}) => {
    if (!silencioso) setCargando(true);
    setError(null);
    try {
      const datos = await api.get<Respuesta>('/api/preguntas-frecuentes');
      setItems(datos.items);
      setTope(datos.tope);
      setTopeRespuesta(datos.topeRespuesta);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar las preguntas');
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    void api
      .get<{ user: AdminUser }>('/api/auth/me')
      .then((r) => setUsuario(r.user))
      .catch(() => setUsuario(null));
  }, []);

  /**
   * Las sugeridas que todavía no están creadas.
   *
   * Se compara por el texto de la pregunta sin tildes ni signos, porque quien
   * la escribió a mano casi seguro no puso los mismos signos de interrogación
   * que esta lista. Comparando literalmente, la pantalla seguiría ofreciendo
   * «¿Hay parqueadero?» a quien ya escribió «Hay parqueadero» y acabaría con la
   * lista duplicada.
   */
  const yaEstan = new Set(items.map((p) => aplanarPregunta(p.question)));
  const faltan = PREGUNTAS_SUGERIDAS.filter((p) => !yaEstan.has(aplanarPregunta(p)));

  const sinResponder = items.filter((p) => !p.answer.trim()).length;
  const activas = items.filter((p) => p.numeroParaElBot !== null).length;

  async function mover(indice: number, hacia: -1 | 1) {
    const destino = indice + hacia;
    if (destino < 0 || destino >= items.length) return;

    /*
     * La lista se reordena en pantalla ANTES de que conteste el servidor, y si
     * el servidor falla se recarga. Es un reordenamiento: quien pulsa la flecha
     * tiene que ver la fila moverse, y esperar medio segundo a cada clic hace
     * que se pulse tres veces y acaben tres peticiones cruzadas.
     */
    const nuevo = [...items];
    [nuevo[indice], nuevo[destino]] = [nuevo[destino], nuevo[indice]];
    setItems(nuevo);
    setMoviendo(true);
    setError(null);

    try {
      await api.put('/api/preguntas-frecuentes', { ids: nuevo.map((p) => p.id) });
      // Se recarga porque mover cambia QUÉ CABE en el prompt: la fila que sube
      // puede haber echado a otra, y eso solo lo sabe el servidor.
      await cargar({ silencioso: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos guardar el orden');
      await cargar({ silencioso: true });
    } finally {
      setMoviendo(false);
    }
  }

  async function alternarActiva(pregunta: Pregunta) {
    setError(null);
    setAlerta(null);
    try {
      const r = await api.put<{ aviso: string | null }>(
        `/api/preguntas-frecuentes/${pregunta.id}`,
        { question: pregunta.question, answer: pregunta.answer, active: !pregunta.active },
      );
      setAviso(
        pregunta.active
          ? `«${pregunta.question}» queda desactivada: el bot ya no la usa.`
          : `«${pregunta.question}» queda activa.`,
      );
      if (r.aviso) setAlerta(r.aviso);
      await cargar({ silencioso: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cambiarla');
    }
  }

  async function borrar(pregunta: Pregunta) {
    if (
      !(await confirmar({
        titulo: 'Borrar la pregunta',
        mensaje: `«${pregunta.question}»: se pierde la respuesta escrita y no hay forma de recuperarla.\n\nSi solo quieres que el bot deje de usarla, desactívala: el texto se queda guardado.`,
        aceptar: 'Borrar',
        peligro: true,
      }))
    ) {
      return;
    }

    setError(null);
    try {
      await api.delete(`/api/preguntas-frecuentes/${pregunta.id}`);
      setAviso(`«${pregunta.question}» se borró.`);
      await cargar({ silencioso: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos borrarla');
    }
  }

  return (
    <div className="mx-auto max-w-4xl">
      <MigaConfiguracion />

      <div className="mt-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl">Preguntas que contesta el bot</h1>
          <p className="mt-2 max-w-2xl text-muted">
            Lo que la gente pregunta todos los días y solo sabéis vosotras: si hay parqueadero,
            cómo se paga, qué llevar a la primera consulta. Lo que escribas aquí es lo que repite
            el bot, tal cual, por WhatsApp y por el chat de la web. Un cambio puede tardar hasta
            cinco minutos en notarse.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreando('')}
          className="btn-primary shrink-0"
        >
          <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />
          Nueva pregunta
        </button>
      </div>

      {/*
        Lo que el bot NUNCA va a contestar, dicho de entrada y no escondido en
        una ayuda. Es la primera cosa que alguien va a intentar escribir aquí
        —el precio de la valoración, que es lo que más preguntan— y descubrirlo
        después de haberlo escrito y guardado es la peor forma de enterarse.
      */}
      <div className="mt-6 rounded-2xl bg-accent-100/60 px-5 py-4 text-sm text-accent-700">
        <p className="font-medium">Hay cosas que el bot no va a decir, escribas lo que escribas.</p>
        <p className="mt-1.5 leading-relaxed">
          Precios y promociones, opiniones sobre lo que tiene una persona, promesas de resultados o
          de cuántas sesiones hacen falta, y datos de otros pacientes. Si una respuesta lleva algo
          de eso dentro, el bot no la dice: contesta que eso se ve en la valoración y avisa para que
          lo atienda una persona. Al guardar te avisamos si pasa.
        </p>
      </div>

      {error && <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>}
      {aviso && (
        <p className="mt-6 rounded-2xl bg-brand-50 px-5 py-4 text-sm text-brand-800">{aviso}</p>
      )}
      {alerta && (
        <div className="mt-6 flex gap-3 rounded-2xl bg-accent-100 px-5 py-4 text-sm text-accent-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
          <p className="leading-relaxed">{alerta}</p>
        </div>
      )}

      {cargando ? (
        <div className="flex items-center gap-3 py-20 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando…
        </div>
      ) : (
        <>
          {items.length > 0 && (
            <p className="mt-7 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
              <Bot className="h-4 w-4 text-brand-700" strokeWidth={1.8} aria-hidden />
              <span>
                El bot usa <strong className="text-ink">{activas}</strong> de {items.length}.
              </span>
              {sinResponder > 0 && (
                <span className="text-accent-700">
                  Quedan {sinResponder} sin responder.
                </span>
              )}
              {activas >= tope && (
                <span className="text-accent-700">
                  Llegaste al tope de {tope}: las de más abajo no las conoce. Sube las que más
                  preguntan.
                </span>
              )}
            </p>
          )}

          {items.length === 0 ? (
            <div className="mt-8 rounded-2xl border border-dashed border-line bg-surface px-6 py-14 text-center">
              <MessageCircleQuestion
                className="mx-auto h-7 w-7 text-brand-300"
                strokeWidth={1.5}
                aria-hidden
              />
              <p className="mx-auto mt-3 max-w-md text-sm text-muted">
                Todavía no hay ninguna. Abajo están las que más os preguntan por WhatsApp: añádelas
                y escribe la respuesta de cada una con vuestras palabras.
              </p>
            </div>
          ) : (
            <ul className="mt-5 space-y-3">
              {items.map((pregunta, indice) => (
                <li
                  key={pregunta.id}
                  className="rounded-2xl border border-line bg-surface p-5"
                >
                  <div className="flex items-start gap-3">
                    {/*
                      Las flechas, no arrastrar. Esta pantalla se usa en el
                      celular del mostrador tanto como en el portátil, y
                      arrastrar en una lista con scroll en una pantalla táctil
                      es de las cosas que no se consiguen a la primera.
                    */}
                    <div className="flex shrink-0 flex-col gap-1">
                      <button
                        type="button"
                        onClick={() => void mover(indice, -1)}
                        disabled={indice === 0 || moviendo}
                        title="Subir: el bot conoce las de arriba"
                        aria-label={`Subir «${pregunta.question}»`}
                        className="rounded-lg border border-line p-1.5 text-ink/60 transition-colors hover:bg-brand-50 disabled:opacity-30"
                      >
                        <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => void mover(indice, 1)}
                        disabled={indice === items.length - 1 || moviendo}
                        title="Bajar"
                        aria-label={`Bajar «${pregunta.question}»`}
                        className="rounded-lg border border-line p-1.5 text-ink/60 transition-colors hover:bg-brand-50 disabled:opacity-30"
                      >
                        <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                      </button>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2
                          className={`font-display text-lg leading-tight ${pregunta.numeroParaElBot === null ? 'text-muted' : ''}`}
                        >
                          {pregunta.question}
                        </h2>
                        <EstadoDeLaPregunta pregunta={pregunta} tope={tope} />
                        {pregunta.professionalId && medicos.length > 1 && (
                          <span className="rounded-full border border-line px-2 py-0.5 text-[0.65rem] font-semibold text-muted">
                            Solo {medicos.find((m) => m.id === pregunta.professionalId)?.label.toLowerCase() ?? 'un médico'}
                          </span>
                        )}
                      </div>

                      {pregunta.answer.trim() ? (
                        <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-ink/80">
                          {pregunta.answer}
                        </p>
                      ) : (
                        <p className="mt-2 text-sm italic text-accent-700">
                          Sin responder. Esta la tenéis que contestar vosotras: no la inventamos.
                        </p>
                      )}

                      <AdjuntoDePregunta
                        preguntaId={pregunta.id}
                        adjunto={pregunta.adjunto}
                        onCambio={() => void cargar({ silencioso: true })}
                      />

                      {pregunta.avisoDelFiltro && (
                        <div className="mt-3 flex gap-2 rounded-xl bg-accent-100 px-4 py-3 text-xs leading-relaxed text-accent-700">
                          <AlertTriangle
                            className="mt-0.5 h-3.5 w-3.5 shrink-0"
                            strokeWidth={1.8}
                            aria-hidden
                          />
                          <span>{pregunta.avisoDelFiltro}</span>
                        </div>
                      )}

                      <div className="mt-4 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditando(pregunta)}
                          className="btn-outline px-3 py-2 text-sm"
                        >
                          <Pencil className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                          {pregunta.answer.trim() ? 'Editar' : 'Escribir la respuesta'}
                        </button>
                        {/*
                          Sin respuesta, el botón de activar va DESHABILITADO en
                          vez de dejar pulsar y contestar un 422. El servidor lo
                          rechaza igual —es ahí donde tiene que estar la regla—,
                          pero ofrecer un botón que solo devuelve un error se
                          lee como que el panel está roto.
                        */}
                        <button
                          type="button"
                          onClick={() => void alternarActiva(pregunta)}
                          disabled={!pregunta.active && !pregunta.answer.trim()}
                          className="btn-outline px-3 py-2 text-sm disabled:opacity-40"
                          title={
                            pregunta.active
                              ? 'El bot deja de usarla. El texto no se pierde.'
                              : pregunta.answer.trim()
                                ? 'El bot vuelve a usarla.'
                                : 'Primero hay que escribir la respuesta.'
                          }
                        >
                          {pregunta.active ? 'Desactivar' : 'Activar'}
                        </button>
                        {usuario?.role === 'ADMIN' && (
                          <button
                            type="button"
                            onClick={() => void borrar(pregunta)}
                            title="Se pierde la respuesta. No tiene vuelta."
                            className="btn-outline px-3 py-2 text-sm text-red-600 hover:border-red-300 hover:bg-red-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                            Borrar
                          </button>
                        )}
                        {pregunta.updatedByName && (
                          <span className="ml-auto text-xs text-muted">
                            La escribió {pregunta.updatedByName}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {faltan.length > 0 && (
            <section className="mt-10 rounded-2xl border border-dashed border-line bg-cream/40 p-6">
              <h2 className="font-display text-lg">Las que más os preguntan</h2>
              <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">
                Estas las añadimos en blanco y desactivadas: la respuesta la escribís vosotras. No
                ponemos ninguna por defecto a propósito —si aquí dijera que recibís tarjeta y no la
                recibís, el bot se lo diría a los pacientes en nombre del centro—.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                {faltan.map((pregunta) => (
                  <button
                    key={pregunta}
                    type="button"
                    onClick={() => setCreando(pregunta)}
                    className="rounded-full border border-line bg-surface px-4 py-2 text-sm text-ink/80 transition-colors hover:border-brand-300 hover:bg-brand-50"
                  >
                    <Plus className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                    {pregunta}
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {(creando !== null || editando) && (
        <PreguntaDialog
          pregunta={editando}
          preguntaSugerida={creando ?? ''}
          topeRespuesta={topeRespuesta}
          onCerrar={() => {
            setCreando(null);
            setEditando(null);
          }}
          onGuardado={(avisoDelServidor) => {
            setCreando(null);
            setEditando(null);
            setAlerta(avisoDelServidor);
            setAviso(avisoDelServidor ? null : 'Guardado.');
            void cargar({ silencioso: true });
          }}
        />
      )}
    </div>
  );
}

/** Sin tildes, sin signos y en minúsculas, para comparar dos preguntas. */
function aplanarPregunta(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ *
 * El estado de una fila
 * ------------------------------------------------------------------ */

/**
 * La etiqueta que dice si el bot la usa, y si no, por qué no.
 *
 * Los tres motivos de que no la use se arreglan de formas distintas —escribir la
 * respuesta, activarla, o subirla en la lista—, así que decir solo «el bot no la
 * usa» dejaría a quien lo lee sin saber qué hacer.
 */
function EstadoDeLaPregunta({ pregunta, tope }: { pregunta: Pregunta; tope: number }) {
  if (pregunta.numeroParaElBot !== null) {
    return (
      <span className="rounded-full bg-brand-50 px-3 py-1 text-xs text-brand-700">
        El bot la usa
      </span>
    );
  }

  if (!pregunta.answer.trim()) {
    return (
      <span className="rounded-full bg-accent-100 px-3 py-1 text-xs text-accent-700">
        Falta la respuesta
      </span>
    );
  }

  if (!pregunta.active) {
    return (
      <span className="rounded-full bg-line/60 px-3 py-1 text-xs text-ink/60">Desactivada</span>
    );
  }

  return (
    <span className="rounded-full bg-accent-100 px-3 py-1 text-xs text-accent-700">
      Fuera del tope de {tope}: súbela
    </span>
  );
}

/* ------------------------------------------------------------------ *
 * Alta y edición
 * ------------------------------------------------------------------ */

function PreguntaDialog({
  pregunta,
  preguntaSugerida,
  topeRespuesta,
  onCerrar,
  onGuardado,
}: {
  pregunta: Pregunta | null;
  preguntaSugerida: string;
  topeRespuesta: number;
  onCerrar: () => void;
  onGuardado: (aviso: string | null) => void;
}) {
  const medicos = useMedicos();
  const [form, setForm] = useState({
    question: pregunta?.question ?? preguntaSugerida,
    answer: pregunta?.answer ?? '',
    professionalId: pregunta?.professionalId ?? null,
    /*
     * Al crear arranca DESACTIVADA y al editar se respeta lo que tenía.
     *
     * Es el único valor por defecto defendible: lo que se crea desde las
     * sugerencias viene sin respuesta, y una fila activa sin respuesta no se
     * puede guardar. Arrancar en activo haría que la mitad de las creaciones
     * fallaran con un error de validación en la primera pantalla que alguien ve.
     */
    active: pregunta?.active ?? false,
  });
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sobran = form.answer.length - topeRespuesta;

  /* Escape cierra, como en los demás diálogos del panel. */
  useEffect(() => {
    const alTeclear = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape' && !guardando) onCerrar();
    };
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [guardando, onCerrar]);

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();

    if (form.question.trim().length < 8) {
      setError('Escribe la pregunta como la hace la gente, por ejemplo «¿Hay parqueadero?».');
      return;
    }
    if (form.active && !form.answer.trim()) {
      setError(
        'Para que el bot la use hace falta la respuesta. Guárdala desactivada mientras la piensas.',
      );
      return;
    }
    if (sobran > 0) {
      setError(`La respuesta se pasa por ${sobran} caracteres del tope de ${topeRespuesta}.`);
      return;
    }

    setGuardando(true);
    setError(null);
    try {
      const r = pregunta
        ? await api.put<{ aviso: string | null }>(
            `/api/preguntas-frecuentes/${pregunta.id}`,
            form,
          )
        : await api.post<{ aviso: string | null }>('/api/preguntas-frecuentes', form);
      onGuardado(r.aviso ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos guardar la pregunta');
      setGuardando(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="titulo-pregunta"
      className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm"
    >
      <form
        onSubmit={enviar}
        noValidate
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-surface p-8"
      >
        <h2 id="titulo-pregunta" className="font-display text-2xl">
          {pregunta ? 'Editar la pregunta' : 'Nueva pregunta'}
        </h2>
        <p className="mt-1 text-sm text-muted">
          La respuesta la repite el bot tal cual, así que escríbela como se lo dirías a un paciente
          por WhatsApp.
        </p>

        <div className="mt-7 space-y-5">
          <div>
            <label htmlFor="p-pregunta" className="field-label">
              La pregunta *
            </label>
            <input
              id="p-pregunta"
              // eslint-disable-next-line jsx-a11y/no-autofocus -- es un diálogo: el foco va a su primer campo
              autoFocus
              value={form.question}
              onChange={(evento) => setForm({ ...form, question: evento.target.value })}
              className="field"
              placeholder="¿Hay parqueadero?"
            />
            <p className="mt-1.5 text-xs text-muted">
              Como la escribe la gente. El bot la lleva en cada mensaje, así que cuanto más corta,
              mejor.
            </p>
          </div>

          <div>
            <label htmlFor="p-respuesta" className="field-label">
              La respuesta <span className="font-normal text-muted">(puedes dejarla para luego)</span>
            </label>
            <textarea
              id="p-respuesta"
              rows={6}
              value={form.answer}
              onChange={(evento) => setForm({ ...form, answer: evento.target.value })}
              /*
                16px en el celular, igual que el resto del panel: por debajo de
                eso iOS hace zoom al enfocar el campo y no lo deshace.
              */
              className="field h-36 resize-none text-base leading-relaxed sm:text-sm"
              placeholder="Sí, el edificio tiene parqueadero para visitantes en el sótano."
              spellCheck
            />
            <p
              className={`mt-1.5 text-xs ${sobran > 0 ? 'text-red-600' : 'text-muted'}`}
            >
              {form.answer.length} de {topeRespuesta} caracteres. Es un mensaje de WhatsApp: dos o
              tres frases.
            </p>
          </div>

          {medicos.length > 1 && (
            <div>
              <label htmlFor="p-medico" className="field-label">
                ¿Qué bot la contesta?
              </label>
              <select
                id="p-medico"
                className="field"
                value={form.professionalId ?? ''}
                onChange={(evento) => setForm({ ...form, professionalId: evento.target.value || null })}
              >
                <option value="">Los dos (la doctora y el doctor)</option>
                {medicos.map((m) => (
                  <option key={m.id} value={m.id}>
                    Solo el de {m.label.toLowerCase() === 'doctora' ? 'la doctora' : m.label.toLowerCase() === 'doctor' ? 'el doctor' : m.label}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-xs text-muted">
                Cada médico tiene su WhatsApp. Lo que es de uno solo (su precio, sus cuentas) no lo dice el otro.
              </p>
            </div>
          )}

          <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-line px-4 py-3">
            <input
              type="checkbox"
              checked={form.active}
              onChange={(evento) => setForm({ ...form, active: evento.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-brand-300 text-brand-700 focus:ring-brand-500"
            />
            <span className="text-sm">
              El bot ya puede contestar esto
              <span className="mt-0.5 block text-xs text-muted">
                Déjalo sin marcar mientras la respuesta no esté lista. Sin marcar, la pregunta se
                queda aquí apuntada y el bot no la nombra.
              </span>
            </span>
          </label>
        </div>

        {error && (
          <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
        )}

        <div className="mt-8 flex flex-wrap gap-3">
          <button type="submit" disabled={guardando} className="btn-primary flex-1">
            {guardando ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                Guardando…
              </>
            ) : (
              'Guardar'
            )}
          </button>
          <button type="button" onClick={onCerrar} className="btn-outline px-6">
            Cancelar
          </button>
        </div>
      </form>
    </div>
  );
}
