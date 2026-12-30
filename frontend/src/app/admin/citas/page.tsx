'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  CalendarArrowDown as CalendarDown,
  CalendarClock,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileSignature,
  Loader2,
  MessageCircle,
  Plus,
  RotateCw,
  Search,
  X,
} from 'lucide-react';
import { api } from '@/lib/apiClient';
import { buildWhatsAppLink, formatDateKey, formatDateTime, formatPhone, hoyEnClinica } from '@/lib/format';
import { fechaEnPalabras, textoConfirmacionCita, whatsappEnPalabras } from '@/lib/mensajesCita';
import { SITE } from '@/lib/config';
import { MEMBRETE } from '@/lib/facturacion';
import { ReagendarCita } from '@/components/admin/ReagendarCita';
import { NuevaCitaDialog, type DatosCitaNueva } from '@/components/admin/NuevaCitaDialog';
import { tomarTratamientoPedido } from '@/lib/tratamientoPedido';
import {
  DialogoFirmarConsentimiento,
  type PacienteQueFirma,
} from '@/components/admin/FirmarConsentimiento';
// `fecha` se renombra: aquí dentro ese nombre es el de una variable, no el de
// un lector de la dirección, y leer `fecha(parametros, 'fecha')` no ayuda a nadie.
import {
  fecha as fechaDeLaUrl,
  siDice,
  texto,
  useParametrosDeLaUrl,
} from '@/lib/parametrosDeLaUrl';
import { desplazar } from '@/lib/periodos';
import type { AdminUser, AppointmentListItem, AppointmentStatus } from '@/lib/types';
import { confirmar } from '@/components/admin/Dialogo';
import { recienTraida, vinoDelCalendario } from '@/lib/citaDelCalendario';
import { CalendarioCitas, LEYENDA, motivoDeReprogramar, type Bloqueo } from '@/components/admin/CalendarioCitas';
import { useMedicoElegido, type MedicoDelPanel } from '@/lib/medicoElegido';
import type { Festivo } from '@/lib/festivos';
import {
  diaCorto,
  enLaClinica,
  horaCorta,
  rangoEnPalabras,
  semanaDe,
  sumarDias,
  type HorarioSemanal,
} from '@/lib/semanaDeCitas';
import { cierreAlTocarElFondo } from '@/lib/cierreAlTocarElFondo';

/** Lo que responde /api/appointments/importar-calendario. */
interface ResumenImportacion {
  creadas: Array<{ id: string; paciente: string; cuando: string; dia: string; tratamiento: string; avisos: string[] }>;
  yaEstaban: number;
  ignorados: number;
  noSeEntendieron: Array<{ titulo: string; motivo: string }>;
  errores: Array<{ titulo: string; motivo: string }>;
}

const STATUSES: AppointmentStatus[] = [
  'PENDIENTE',
  'CONFIRMADA',
  'COMPLETADA',
  'CANCELADA',
  'NO_ASISTIO',
];

const STATUS_STYLE: Record<AppointmentStatus, string> = {
  PENDIENTE: 'bg-accent-100 text-accent-700',
  CONFIRMADA: 'bg-brand-100 text-brand-800',
  COMPLETADA: 'bg-brand-50 text-brand-700',
  CANCELADA: 'bg-red-50 text-red-700',
  NO_ASISTIO: 'bg-line text-muted',
};

/**
 * El estado y las acciones, en un solo sitio.
 *
 * La pantalla tiene dos formas —tabla en el computador, tarjetas en el
 * teléfono— y estos dos trozos son idénticos en las dos. Sacarlos aquí es lo
 * que impide que dentro de un mes el botón de calendario exista solo en una.
 */
function EstadoCita({
  cita,
  onCambiar,
}: {
  cita: AppointmentListItem;
  onCambiar: (id: string, estado: AppointmentStatus) => void;
}) {
  /**
   * Desde cuándo está en ese estado.
   *
   * El paciente puede confirmar o cancelar desde su enlace, y eso hoy no le
   * llega a nadie: el aviso sale por la Cloud API de WhatsApp, que todavía no
   * está activa. Sin esta línea, una confirmación se queda dentro de la base de
   * datos esperando a que alguien mire la lista y se acuerde de cómo estaba
   * antes. Con la hora al lado, «Confirmada · hace 2 h» se lee de un vistazo.
   */
  const cambiada = cita.status !== 'PENDIENTE' ? desdeCuando(cita.updatedAt) : null;

  return (
    <div className="flex flex-col gap-1">
      <select
        value={cita.status}
        onChange={(evento) => onCambiar(cita.id, evento.target.value as AppointmentStatus)}
        aria-label={`Estado de la cita de ${cita.contactName}`}
        className={`w-fit rounded-full border-0 px-3 py-1.5 text-xs font-medium ${
          STATUS_STYLE[cita.status]
        }`}
      >
        {STATUSES.map((estado) => (
          <option key={estado} value={estado}>
            {estado.charAt(0) + estado.slice(1).toLowerCase().replace('_', ' ')}
          </option>
        ))}
      </select>
      {cambiada && <span className="text-[0.7rem] text-muted">{cambiada}</span>}
    </div>
  );
}

/** «hace 2 h», «hace 3 días». Vacío si hace demasiado como para importar. */
function desdeCuando(iso: string): string | null {
  const minutos = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (!Number.isFinite(minutos) || minutos < 0) return null;
  if (minutos < 1) return 'hace un momento';
  if (minutos < 60) return `hace ${minutos} min`;

  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `hace ${horas} h`;

  const dias = Math.floor(horas / 24);
  return dias <= 30 ? `hace ${dias} ${dias === 1 ? 'día' : 'días'}` : null;
}

/**
 * «Jue 08 oct» a partir de «2026-10-08».
 *
 * Va por `formatDateKey`, que arma la fecha en UTC a propósito. Con
 * `new Date('2026-10-08')` y la zona del navegador el día se corre hacia atrás
 * en Colombia, y un título que diga «Mié 07» encima de las citas del jueves es
 * peor que no poner ninguno.
 */
function diaEnPalabras(clave: string): string {
  const { weekday, day, month } = formatDateKey(clave);
  return `${weekday} ${day} ${month}`;
}

/** La hora tal como la escribe una dirección: `?hora=15:00`. Nada más vale. */
function horaDeLaUrl(parametros: URLSearchParams): string | null {
  const valor = texto(parametros, 'hora');
  return valor && /^([01]\d|2[0-3]):[0-5]\d$/.test(valor) ? valor : null;
}

/**
 * La confirmación de una cita, lista para mandar por WhatsApp.
 *
 * Usa el mismo texto que enviaría el sistema solo: la plantilla vive en
 * `mensajesCita` justamente para que el mensaje sea idéntico salga por donde
 * salga, y corregir una frase no deje dos versiones circulando.
 */
function mensajeDeLaCita(cita: AppointmentListItem): string {
  return textoConfirmacionCita({
    centro: SITE.nombreEnMensajes,
    sede: SITE.addressFallback,
    // La zona es la de la clínica, no la del navegador: alguien revisando la
    // agenda desde otro país no puede hacer que el mensaje diga otra hora.
    cuando: fechaEnPalabras(cita.startsAt, 'America/Bogota'),
    whatsapp: whatsappEnPalabras(MEMBRETE.telefono),
  });
}

/**
 * EL BOT LE PIDE AL PACIENTE QUE CONFIRME SI VIENE.
 *
 * Antes este botón abría el WhatsApp de quien estuviera en el computador con
 * el texto escrito: salía desde SU número y la respuesta le llegaba a ella, no
 * al bot. Ahora lo manda el WhatsApp del centro (plantilla del recordatorio,
 * con el botón «Confirmar mi cita»), queda en la conversación del panel y el
 * «sí» del paciente lo recoge el bot. Si el envío falla, se ofrece el camino
 * de antes: abrir el propio WhatsApp con el mensaje escrito.
 */
function PedirConfirmacion({ cita }: { cita: AppointmentListItem }) {
  const [estado, setEstado] = useState<'listo' | 'enviando' | 'enviado' | 'fallo'>('listo');
  const [motivo, setMotivo] = useState<string | null>(null);
  const vigente =
    (cita.status === 'PENDIENTE' || cita.status === 'CONFIRMADA') &&
    new Date(cita.startsAt).getTime() > Date.now();

  async function enviar() {
    if (estado === 'enviando') return;
    const ok = await confirmar({
      titulo: 'Pedirle que confirme la cita',
      mensaje:
        `El WhatsApp del centro le enviará a ${cita.contactName} un aviso de su cita del ` +
        `${fechaEnPalabras(cita.startsAt, 'America/Bogota')}. Si contesta que sí va, el bot la ` +
        'deja confirmada; si no puede, le ayuda a moverla.',
      aceptar: 'Enviar',
    });
    if (!ok) return;
    setEstado('enviando');
    setMotivo(null);
    try {
      await api.post(`/api/appointments/${cita.id}/recordatorio`, {});
      setEstado('enviado');
    } catch (caught) {
      setEstado('fallo');
      setMotivo(caught instanceof Error ? caught.message : 'No se pudo enviar');
    }
  }

  /*
   * Por reprogramar (3/11): al paciente se le pidió OTRO día. Pedirle que
   * confirme este lo haría venir a una cita que no hay; el servidor también lo
   * frena.
   */
  if (vigente && cita.porReprogramar) {
    return (
      <span title={motivoDeReprogramar(cita)} className="max-w-[9rem] text-[11px] italic leading-tight text-rose-800/80">
        Sin confirmar: esperando que escoja día
      </span>
    );
  }

  if (!vigente) {
    return (
      <span title="La cita ya pasó o no está vigente" className="text-muted/40">
        <MessageCircle className="h-4 w-4" strokeWidth={1.8} aria-hidden />
      </span>
    );
  }

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        onClick={() => void enviar()}
        disabled={estado === 'enviando'}
        title={
          estado === 'enviado'
            ? 'Enviado por el bot. En la conversación del panel se ve si le llegó.'
            : 'Pedirle por el bot que confirme si viene'
        }
        aria-label="Pedirle por WhatsApp que confirme la cita"
        className={`transition-colors ${
          estado === 'enviado'
            ? 'text-[#25D366]'
            : estado === 'fallo'
              ? 'text-red-600'
              : 'text-muted hover:text-[#25D366]'
        }`}
      >
        {estado === 'enviando' ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : (
          <MessageCircle className="h-4 w-4" strokeWidth={1.8} />
        )}
      </button>
      {estado === 'fallo' && (
        <span className="absolute right-0 top-6 z-10 w-64 rounded-xl border border-red-200 bg-white p-3 text-xs leading-relaxed text-red-700 shadow-lift">
          No se envió: {motivo}
          <a
            href={buildWhatsAppLink(cita.contactPhone, mensajeDeLaCita(cita))}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 block font-medium text-brand-700 underline"
          >
            Mandarlo desde mi WhatsApp
          </a>
          <button type="button" onClick={() => setEstado('listo')} className="mt-1 text-muted underline">
            Cerrar
          </button>
        </span>
      )}
    </span>
  );
}

function AccionesCita({
  cita,
  sincronizando,
  onEnviarAlCalendario,
  onReagendar,
  onFirmar,
}: {
  cita: AppointmentListItem;
  sincronizando: string | null;
  onEnviarAlCalendario: (id: string) => void;
  onReagendar: (cita: AppointmentListItem) => void;
  onFirmar: (cita: AppointmentListItem) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <PedirConfirmacion cita={cita} />
      {/*
        Reagendar desde aquí. El paciente tiene su enlace, pero lo normal es que
        escriba por WhatsApp pidiendo otro día; sin este botón la única salida
        era cancelar y crear otra cita, y eso rompe el enlace del paciente,
        pierde el evento del calendario y deja dos citas donde hubo una.
      */}
      <button
        type="button"
        onClick={() => onReagendar(cita)}
        title="Mover a otro día u hora"
        aria-label={`Reagendar la cita de ${cita.contactName}`}
        className="text-muted transition-colors hover:text-brand-700"
      >
        <CalendarClock className="h-4 w-4" strokeWidth={1.8} />
      </button>

      {/*
        Firmar el consentimiento desde la fila de la cita.

        Es el momento exacto en que se firma: la persona llega, se la marca como
        que vino, y antes de entrar firma. Hasta ahora había que salir de la
        agenda, entrar a Consentimientos y volver a buscar en un buscador a
        alguien que ya estaba en pantalla — con el riesgo de elegir al homónimo
        en un documento que después no se puede corregir.

        Solo si la cita está enlazada a una ficha: un consentimiento se firma a
        nombre de un paciente de la base, y una cita de contacto suelto —las que
        entran del calendario sin cédula— no tiene a quién atribuirlo. Para esas,
        el camino sigue siendo crear la ficha primero, que es lo correcto.
      */}
      {cita.patient && cita.status !== 'CANCELADA' && (
        <button
          type="button"
          onClick={() => onFirmar(cita)}
          title="Firmar un consentimiento con este paciente"
          aria-label={`Firmar consentimiento con ${cita.patient.fullName}`}
          className="text-muted transition-colors hover:text-brand-700"
        >
          <FileSignature className="h-4 w-4" strokeWidth={1.8} />
        </button>
      )}

      {cita.googleHtmlLink ? (
        <a
          href={cita.googleHtmlLink}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Abrir en Google Calendar"
          className="text-muted transition-colors hover:text-brand-700"
        >
          <ExternalLink className="h-4 w-4" strokeWidth={1.8} />
        </a>
      ) : (
        cita.status !== 'CANCELADA' && (
          <button
            type="button"
            onClick={() => onEnviarAlCalendario(cita.id)}
            disabled={sincronizando === cita.id}
            title="Esta cita no está en Google Calendar"
            aria-label={`Mandar al calendario la cita de ${cita.contactName}`}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-accent-700 transition-colors hover:bg-accent-100 disabled:opacity-50"
          >
            {sincronizando === cita.id ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <CalendarPlus className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            )}
            Sin calendario
          </button>
        )
      )}
    </div>
  );
}

function PacienteDeLaCita({ cita }: { cita: AppointmentListItem }) {
  return (
    <>
      <p className="font-medium">{cita.contactName}</p>
      {/*
        Las que se trajeron de Google Calendar (anotadas allá sin conexión). Las
        de las últimas 24 horas resaltan: son las que hay que mirar (22/10).
      */}
      {vinoDelCalendario(cita.message) && (
        <span
          title={cita.message ?? undefined}
          className={`mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
            recienTraida(cita) ? 'bg-leaf-100 text-leaf-700' : 'bg-brand-50 text-muted'
          }`}
        >
          <CalendarDown className="h-3 w-3" strokeWidth={2} aria-hidden />
          {recienTraida(cita) ? 'Nueva del calendario' : 'Del calendario'}
        </span>
      )}
      {cita.porReprogramar && cita.status !== 'CANCELADA' && (
        <>
          <span
            title={motivoDeReprogramar(cita)}
            className="mt-1 inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-medium text-rose-800"
          >
            <RotateCw className="h-3 w-3" strokeWidth={2} aria-hidden />
            Por reprogramar
          </span>
          <p className="mt-0.5 text-[11px] text-rose-800/80">
            {cita.porReprogramar.motivo === 'festivo'
              ? 'Cae en festivo'
              : cita.porReprogramar.motivo === 'equipo'
                ? 'Lo pidió el equipo'
                : cita.porReprogramar.motivo === 'paciente'
                  ? 'El paciente avisó que no puede'
                  : cita.porReprogramar.motivo === 'cierre'
                    ? 'La clínica no atiende ese día'
                    : 'Doctora cerró el día'}
            {!cita.porReprogramar.avisado
              ? ' · no se le pudo escribir'
              : cita.porReprogramar.segundoAviso
                ? ' · 2.º aviso enviado'
                : ''}
          </p>
        </>
      )}
      <p className="mt-0.5 text-xs text-muted">{formatPhone(cita.contactPhone)}</p>
      {cita.patient && (
        <Link
          href={`/admin/pacientes/${cita.patient.id}`}
          className="mt-1 inline-block text-xs text-brand-700 underline underline-offset-2"
        >
          Ver ficha
        </Link>
      )}
    </>
  );
}

/** Cómo se mira la agenda. «Lista» es la tabla de siempre. */
type Vista = 'dia' | 'semana' | 'lista';

/** Lo que devuelve /api/agenda/horario. */
interface HorarioDeLaAgenda {
  horario: HorarioSemanal;
  bloqueos: Bloqueo[];
  cerradosDoctora: string[];
  festivos?: Festivo[];
}

/**
 * Una cita tocada en el calendario: lo mismo que su fila en la lista —quién,
 * qué, cuándo, el estado y los mismos botones—, en una ventana pequeña. Son los
 * mismos componentes de la lista a propósito: si mañana se agrega un botón,
 * sale en los dos sitios.
 */
function DetalleCita({
  cita,
  sincronizando,
  onCerrar,
  onCambiarEstado,
  onEnviarAlCalendario,
  onReagendar,
  onFirmar,
}: {
  cita: AppointmentListItem;
  sincronizando: string | null;
  onCerrar: () => void;
  onCambiarEstado: (id: string, estado: AppointmentStatus) => void;
  onEnviarAlCalendario: (id: string) => void;
  onReagendar: (cita: AppointmentListItem) => void;
  onFirmar: (cita: AppointmentListItem) => void;
}) {
  const ini = enLaClinica(cita.startsAt);
  const fin = enLaClinica(cita.endsAt);
  useEffect(() => {
    const alPulsar = (e: KeyboardEvent) => e.key === 'Escape' && onCerrar();
    window.addEventListener('keydown', alPulsar);
    return () => window.removeEventListener('keydown', alPulsar);
  }, [onCerrar]);
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-brand-900/40 p-5 backdrop-blur-sm"
      // Solo cierra si el clic empieza y termina en el fondo (no al soltar una selección o un trazo fuera).
      {...cierreAlTocarElFondo(onCerrar)}
    >
      <div role="dialog" aria-modal="true" aria-label={`Cita de ${cita.contactName}`} className="w-full max-w-sm rounded-3xl bg-surface p-6 shadow-lift">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <PacienteDeLaCita cita={cita} />
          </div>
          <button type="button" onClick={onCerrar} aria-label="Cerrar" className="shrink-0 text-muted hover:text-ink">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
        <p className="mt-4 text-sm font-medium">{cita.service.name}</p>
        <p className="mt-0.5 text-sm text-muted">
          {diaEnPalabras(ini.dia)} · {horaCorta(ini.minutos)} – {horaCorta(fin.minutos)}
        </p>
        <div className="mt-4">
          <EstadoCita cita={cita} onCambiar={onCambiarEstado} />
        </div>
        <div className="mt-4 border-t border-line pt-4">
          <AccionesCita
            cita={cita}
            sincronizando={sincronizando}
            onEnviarAlCalendario={onEnviarAlCalendario}
            onReagendar={onReagendar}
            onFirmar={onFirmar}
          />
        </div>
      </div>
    </div>
  );
}

export default function CitasPage() {
  const [items, setItems] = useState<AppointmentListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<AppointmentStatus | ''>('');
  /**
   * Qué tramo de la agenda se está mirando.
   *
   * Arranca en «Próximas» porque esta pantalla se abre para trabajar el día,
   * no para consultar el archivo. Antes salía todo junto en orden ascendente:
   * arriba la cita más vieja que existiera y la de hoy enterrada abajo.
   */
  const [periodo, setPeriodo] = useState<'proximas' | 'pasadas' | 'todas'>('proximas');
  /**
   * Un día concreto de la agenda, «2026-10-08», o vacío si no se eligió ninguno.
   *
   * Es como se pregunta por la agenda hablando —«quién viene el jueves»— y lo
   * único que esta pantalla no sabía contestar: con los tres tramos había que
   * recorrer la lista a ojo hasta encontrar el día.
   */
  const [dia, setDia] = useState('');
  /** Si ya se leyó lo que venía en la dirección. La primera carga lo espera. */
  const [direccionLeida, setDireccionLeida] = useState(false);
  const [creando, setCreando] = useState(false);
  /** Lo que entendió el asistente, para que el alta no empiece en blanco. */
  const [citaSugerida, setCitaSugerida] = useState<DatosCitaNueva | null>(null);
  const [importando, setImportando] = useState(false);
  /** Lo que devolvió la última traída del calendario, para poder revisarlo. */
  const [resumen, setResumen] = useState<ResumenImportacion | null>(null);
  /** Null mientras no se sabe; luego, si la agenda de Google está conectada. */
  const [agendaConectada, setAgendaConectada] = useState<boolean | null>(null);
  const [esAdmin, setEsAdmin] = useState(false);
  const [sincronizando, setSincronizando] = useState<string | null>(null);
  /** La cita que se está moviendo de día. */
  const [reagendando, setReagendando] = useState<AppointmentListItem | null>(null);
  /**
   * El paciente que está firmando, si alguien está firmando.
   *
   * Se guarda el PACIENTE y no la cita: lo que se firma no tiene nada que ver
   * con el día ni con el tratamiento de la cita —es un documento del paciente—,
   * y quedarse con la cita entera invitaría a enlazarlos el día que alguien
   * piense que el consentimiento es «de esta cita».
   */
  const [firmando, setFirmando] = useState<PacienteQueFirma | null>(null);

  /**
   * CALENDARIO (27/10). Semana en el computador y día en el teléfono, donde
   * siete columnas no caben. `ancla` es el día que se está mirando; la semana
   * es la que lo contiene.
   */
  const [vista, setVista] = useState<Vista>('semana');
  const [ancla, setAncla] = useState(() => hoyEnClinica());
  const [delCalendario, setDelCalendario] = useState<AppointmentListItem[]>([]);
  const [horario, setHorario] = useState<HorarioDeLaAgenda | null>(null);
  /*
   * Los dos médicos (23/12). En «Todos» cada día se parte en un carril por
   * médico; con uno elegido, o si quien mira es uno de ellos, un solo carril.
   */
  const medicoElegido = useMedicoElegido();
  const [medicos, setMedicos] = useState<{ items: MedicoDelPanel[]; propio: string | null }>({ items: [], propio: null });
  useEffect(() => {
    api
      .get<{ items: MedicoDelPanel[]; propio: string | null }>('/api/medicos')
      .then(setMedicos)
      .catch(() => {});
  }, []);
  const carrilesDeMedico = !medicos.propio && medicoElegido === 'todos' ? medicos.items : [];
  const [cargandoCalendario, setCargandoCalendario] = useState(false);
  /** La cita que se tocó en el calendario. */
  const [abierta, setAbierta] = useState<AppointmentListItem | null>(null);
  const diasVisibles = vista === 'dia' ? [ancla] : semanaDe(ancla);
  const primerDia = diasVisibles[0];
  const ultimoDia = diasVisibles[diasVisibles.length - 1];

  const cargarCalendario = useCallback(async () => {
    setCargandoCalendario(true);
    setError(null);
    try {
      /*
       * Se pide un día de más a cada lado en UTC: el calendario reparte cada
       * cita en su día con la hora de la CLÍNICA, así que lo que sobra no se
       * pinta, y lo que cae cerca de la medianoche no se pierde.
       */
      const params = new URLSearchParams({
        from: `${sumarDias(primerDia, -1)}T00:00:00.000Z`,
        to: `${sumarDias(ultimoDia, 2)}T00:00:00.000Z`,
        take: '200',
      });
      const [citas, agenda] = await Promise.all([
        api.get<{ items: AppointmentListItem[] }>(`/api/appointments?${params.toString()}`),
        api.get<HorarioDeLaAgenda>(`/api/agenda/horario?desde=${primerDia}&hasta=${ultimoDia}`),
      ]);
      setDelCalendario(citas.items);
      setHorario(agenda);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar la agenda');
    } finally {
      setCargandoCalendario(false);
    }
    // El médico va en el encabezado de cada llamada: cambiarlo tiene que volver a pedir la agenda.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primerDia, ultimoDia, medicoElegido]);

  useEffect(() => {
    if (!direccionLeida || vista === 'lista') return;
    void cargarCalendario();
  }, [cargarCalendario, direccionLeida, vista]);


  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ take: '100' });
      if (query) params.set('q', query);
      if (statusFilter) params.set('status', statusFilter);
      /*
       * Un día elegido sustituye al tramo, no se suma: pedir «el jueves» dentro
       * de «próximas» no devolvería nada en cuanto ese jueves fuera el de la
       * semana pasada, y quien eligió el día no tiene por qué adivinar primero
       * el tramo. El día se manda como clave y el servidor lo convierte con la
       * zona de la clínica; aquí no se construye ningún instante.
       */
      if (dia) params.set('dia', dia);
      else params.set('periodo', periodo);

      const data = await api.get<{ items: AppointmentListItem[] }>(
        `/api/appointments?${params.toString()}`,
      );
      setItems(data.items);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos cargar las citas');
    } finally {
      setLoading(false);
    }
    // El médico va en el encabezado de cada llamada: cambiarlo tiene que volver a pedir la agenda.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, statusFilter, periodo, dia, medicoElegido]);

  /** Recarga lo que se esté viendo: el calendario o la lista. */
  const recargar = useCallback(() => {
    if (vista === 'lista') void load();
    else void cargarCalendario();
  }, [vista, load, cargarCalendario]);

  useEffect(() => {
    /*
     * La primera carga espera a la dirección. Sin la tranca, al montar salía una
     * petición sin filtros y, en cuanto el día del asistente se sembraba, otra
     * con él: dos peticiones y un instante con la agenda de otro tramo en
     * pantalla justo cuando el chat decía que te llevaba al jueves.
     */
    if (!direccionLeida || vista !== 'lista') return;
    // Espera a que el usuario deje de escribir antes de consultar.
    const timer = setTimeout(() => void load(), query ? 400 : 0);
    return () => clearTimeout(timer);
  }, [load, query, direccionLeida, vista]);

  /*
   * El asistente llega con lo que entendió ya puesto en la dirección: a
   * `?fecha=2026-10-08` cuando le preguntan «quién viene mañana» y a
   * `?nueva=1&paciente=…&fecha=…&hora=…` cuando le piden agendar. La pantalla lo
   * ignoraba, así que su «te abro la cita con lo que entendí» no era verdad: se
   * quedaba en el listado, entero y sin filtrar.
   */
  useParametrosDeLaUrl((parametros) => {
    /*
     * Dos comprobaciones, no una: el lector de la dirección solo mira la FORMA
     * «yyyy-mm-dd», y «2026-02-31» la tiene. `desplazar(…, 0)` normaliza la
     * clave, así que si no vuelve igual es que ese día no existe; el servidor lo
     * rodaría al 3 de marzo y la pantalla mostraría las citas de ese día bajo el
     * título del que se pidió —un día de agenda mal etiquetado es un paciente al
     * que no se llama—. Mismo criterio que en Caja, a propósito.
     */
    const pedida = fechaDeLaUrl(parametros, 'fecha');
    const diaPedido = pedida && desplazar(pedida, 'dia', 0) === pedida ? pedida : null;

    /*
     * Se asigna siempre, también cuando no hay fecha que valga: un aviso del
     * asistente sin `fecha` es «llévame a la agenda», y dejar puesto el día de la
     * pregunta anterior —«quién viene el jueves» y después «muéstrame la
     * agenda»— clavaba la pantalla en el jueves mientras el chat decía otra
     * cosa. Al MONTAR con la dirección vacía el hook no llama aquí, así que
     * entrar por el menú no pisa nada.
     */
    setDia(diaPedido ?? '');
    /*
     * Con el calendario (27/10): un día pedido se abre en la vista de ese día;
     * un filtro de estado o de tramo (los de la campana) solo existe en la
     * lista, así que va a la lista.
     */
    if (diaPedido) setAncla(diaPedido);

    /*
     * `estado` y `periodo` los manda la campana de avisos: «3 citas sin
     * confirmar» lleva a `?estado=PENDIENTE`, y las canceladas a
     * `?estado=CANCELADA&periodo=todas`.
     *
     * Sin leerlos, el aviso llegaba a la agenda ENTERA y había que volver a
     * poner a mano el filtro que el aviso ya decía — con lo que el número de la
     * campana y lo que se veía en pantalla no coincidían, y lo que se cuenta
     * por tres pasos no se hace.
     *
     * El valor se comprueba contra `STATUSES` antes de usarlo: esto llega de la
     * barra de direcciones, así que puede venir cualquier cosa, y un filtro con
     * un estado inventado deja la lista vacía sin decir por qué.
     *
     * Se asignan SIEMPRE, por lo mismo que el día: un aviso que llega sin
     * estado es «llévame a la agenda», y dejar puesto el filtro de la pregunta
     * anterior clavaba la pantalla en las canceladas mientras el chat decía
     * otra cosa. Al montar con la dirección vacía el hook no llama aquí.
     */
    const estadoPedido = texto(parametros, 'estado');
    setStatusFilter(
      estadoPedido && (STATUSES as string[]).includes(estadoPedido)
        ? (estadoPedido as AppointmentStatus)
        : '',
    );

    const periodoPedido = texto(parametros, 'periodo');
    setPeriodo(
      periodoPedido === 'todas' || periodoPedido === 'pasadas' || periodoPedido === 'proximas'
        ? periodoPedido
        : 'proximas',
    );
    setVista(estadoPedido || periodoPedido ? 'lista' : diaPedido ? 'dia' : 'semana');

    /*
     * `fecha` y `nueva` vienen juntos al agendar y se atienden los dos: el alta
     * es un diálogo encima del listado, así que al cerrarlo queda debajo la
     * agenda de ese mismo día —justo lo que hace falta para comprobar que la
     * cita entró donde se quería—.
     *
     * `motivo`, que el asistente también manda, NO va a la nota: el tratamiento
     * se elige de un catálogo con duración, no de un texto libre. Lo que sí se
     * hace es elegirlo del catálogo cuando encaja con uno solo.
     */
    if (siDice(parametros, 'nueva')) {
      setCitaSugerida({
        paciente: texto(parametros, 'paciente') ?? undefined,
        /*
         * Si el asistente resolvió a QUIÉN se refería —porque solo había uno
         * con ese nombre, o porque se eligió en el chat—, la cita llega
         * enlazada a su ficha y con su teléfono. Sin eso, cada cita pedida por
         * el chat creaba un contacto suelto y el historial del paciente se
         * partía en dos.
         */
        pacienteId: texto(parametros, 'pacienteId') ?? undefined,
        telefono: texto(parametros, 'telefono') ?? undefined,
        cedula: texto(parametros, 'cedula') ?? undefined,
        correo: texto(parametros, 'correo') ?? undefined,
        fecha: diaPedido ?? undefined,
        hora: horaDeLaUrl(parametros) ?? undefined,
        // Solo para ELEGIR del catálogo si encaja con uno (ver NuevaCitaDialog).
        tratamiento: tomarTratamientoPedido(),
      });
      setCreando(true);
    }
  });

  /*
   * Va aparte y DESPUÉS del hook de arriba: los efectos corren en orden de
   * declaración, así que al llegar aquí la dirección ya se leyó. No puede
   * levantarse dentro de `aplicar`, porque con la dirección vacía —entrar por el
   * menú, que es lo de todos los días— el hook no llama a nada y la pantalla no
   * cargaría nunca.
   */
  useEffect(() => setDireccionLeida(true), []);

  /*
   * En el teléfono la semana no cabe: arranca en el día. Solo si nadie eligió
   * ya otra vista (la dirección corre antes que esto).
   */
  useEffect(() => {
    if (window.innerWidth < 640) setVista((v) => (v === 'semana' ? 'dia' : v));
  }, []);

  useEffect(() => {
    /**
     * Sin esto, una cita sin evento parece un fallo suelto. Casi siempre es lo
     * mismo para todas: la agenda no está conectada. Saberlo cambia el mensaje
     * de «reintenta» a «conéctala», que es lo único que arregla el problema.
     */
    void api
      .get<{ googleCalendar: { connected: boolean } }>('/api/integrations/status')
      .then((datos) => setAgendaConectada(datos.googleCalendar.connected))
      .catch(() => setAgendaConectada(null));

    void api
      .get<{ user: AdminUser }>('/api/auth/me')
      .then((datos) => setEsAdmin(datos.user.role === 'ADMIN'))
      .catch(() => setEsAdmin(false));
  }, []);

  async function enviarAlCalendario(id: string) {
    setSincronizando(id);
    setError(null);
    try {
      await api.post(`/api/appointments/${id}/calendario`, {});
      recargar();
      setAbierta(null);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'No pudimos mandar la cita al calendario',
      );
    } finally {
      setSincronizando(null);
    }
  }

  /**
   * Abre la firma con el paciente de la cita.
   *
   * La cédula no viaja en el listado de citas, así que no se manda: el
   * formulario la enseña solo cuando la tiene, y el PDF la saca de la ficha al
   * firmar —de la base, no de esta pantalla—.
   */
  function abrirFirma(cita: AppointmentListItem) {
    if (!cita.patient) return;
    setFirmando({ id: cita.patient.id, fullName: cita.patient.fullName });
  }

  async function changeStatus(id: string, status: AppointmentStatus) {
    // Actualización optimista: la lista responde de inmediato.
    const cambiar = (lista: AppointmentListItem[]) =>
      lista.map((item) => (item.id === id ? { ...item, status } : item));
    setItems(cambiar);
    setDelCalendario(cambiar);
    setAbierta((actual) => (actual && actual.id === id ? { ...actual, status } : actual));
    try {
      await api.patch(`/api/appointments/${id}/status`, { status });
    } catch {
      recargar();
    }
  }

  async function importar() {
    setImportando(true);
    try {
      const datos = await api.post<ResumenImportacion>('/api/appointments/importar-calendario');
      setResumen(datos);
      if (datos.creadas.length > 0) recargar();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No pudimos traer las citas del calendario');
    } finally {
      setImportando(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl">Citas</h1>
          {/*
            Con un día elegido se dice cuál: el filtro es un `input type="date"`
            que muestra «08/10/2026», y eso no contesta «quién viene el jueves».
          */}
          <p className="mt-2 text-muted">
            {vista !== 'lista'
              ? 'Agenda del centro. Toque un espacio libre para crear una cita, o una cita para verla.'
              : dia
                ? `Agenda del ${diaEnPalabras(dia)}.`
                : 'Agenda del centro, en orden cronológico.'}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {/*
            El puente con la libreta de Google. En el mostrador la señal se
            cae, y la app de Calendar del celular sí guarda sin internet; esto
            recoge lo que se anotó allá. La tarea de la madrugada también lo
            hace sola, pero esperar al día siguiente no sirve cuando la señal
            acaba de volver y hay que ver la agenda ahora.
          */}
          <button
            type="button"
            onClick={() => void importar()}
            disabled={importando}
            title="Trae las citas que se anotaron en Google Calendar sin conexión"
            className="btn-outline"
          >
            {importando ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <CalendarDown className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            )}
            Traer del calendario
          </button>
          <button type="button" onClick={() => setCreando(true)} className="btn-primary">
            <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />
            Nueva cita
          </button>
        </div>
      </div>

      {/*
        El resultado se queda en pantalla hasta que la persona lo cierra: si
        una cita entró con el tratamiento sin reconocer o sin teléfono, hay que
        ir a arreglarla, y un aviso que se desvanece solo no deja hacerlo.
      */}
      {resumen && (
        <div className="mt-6 rounded-2xl border border-line bg-surface px-5 py-4">
          <div className="flex items-start justify-between gap-4">
            <p className="text-sm font-medium">
              {resumen.creadas.length === 0
                ? 'No había citas nuevas en el calendario.'
                : `Se trajeron ${resumen.creadas.length} ${
                    resumen.creadas.length === 1 ? 'cita' : 'citas'
                  } del calendario.`}
              {resumen.yaEstaban > 0 && (
                <span className="font-normal text-muted">
                  {' '}
                  {resumen.yaEstaban} ya estaban.
                </span>
              )}
            </p>
            <button
              type="button"
              onClick={() => setResumen(null)}
              aria-label="Cerrar el resumen"
              className="shrink-0 text-muted hover:text-ink"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>

          {/*
            TODAS las que se trajeron, no solo las que tienen avisos (22/10:
            «no podemos ver cuáles fueron»). Cada una lleva a su día en la
            agenda, donde además sale marcada como «Nueva del calendario».
          */}
          {resumen.creadas.length > 0 && (
            <ul className="mt-3 divide-y divide-line border-t border-line">
              {resumen.creadas.map((c) => (
                <li key={c.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm">
                      <span className="font-medium">{c.paciente}</span>
                      <span className="text-muted"> · {c.tratamiento}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-muted">{fechaEnPalabras(c.cuando, 'America/Bogota')}</p>
                    {c.avisos.length > 0 && (
                      <p className="mt-1 text-xs text-accent-700">{c.avisos.join('. ')}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setDia(c.dia);
                      setAncla(c.dia);
                    }}
                    className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-brand-700 underline underline-offset-2 hover:bg-brand-50"
                  >
                    Ver ese día
                  </button>
                </li>
              ))}
            </ul>
          )}

          {resumen.noSeEntendieron.length > 0 && (
            <div className="mt-3 border-t border-line pt-3">
              <p className="text-xs font-medium text-red-700">
                Estos eventos no se pudieron traer:
              </p>
              <ul className="mt-1.5 space-y-1 text-xs text-red-700/90">
                {resumen.noSeEntendieron.map((n, i) => (
                  <li key={`nada-${i}`}>
                    «{n.titulo}» — {n.motivo}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/*
        Día, Semana o Lista (27/10). La lista es la de siempre, con su buscador y
        sus filtros; el calendario se mueve con las flechas.
      */}
      <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-xl border border-line bg-surface p-1">
          {(
            [
              ['dia', 'Día'],
              ['semana', 'Semana'],
              ['lista', 'Lista'],
            ] as const
          ).map(([valor, etiqueta]) => (
            <button
              key={valor}
              type="button"
              onClick={() => setVista(valor)}
              aria-pressed={vista === valor}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                vista === valor ? 'bg-brand-700 text-white' : 'text-ink/70 hover:bg-brand-50'
              }`}
            >
              {etiqueta}
            </button>
          ))}
        </div>
        {vista !== 'lista' && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAncla((a) => sumarDias(a, vista === 'dia' ? -1 : -7))}
              aria-label={vista === 'dia' ? 'Día anterior' : 'Semana anterior'}
              className="grid h-9 w-9 place-items-center rounded-full border border-line bg-surface text-muted hover:text-ink"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => setAncla(hoyEnClinica())}
              className="rounded-full border border-line bg-surface px-4 py-1.5 text-sm font-semibold hover:bg-brand-50"
            >
              Hoy
            </button>
            <button
              type="button"
              onClick={() => setAncla((a) => sumarDias(a, vista === 'dia' ? 1 : 7))}
              aria-label={vista === 'dia' ? 'Día siguiente' : 'Semana siguiente'}
              className="grid h-9 w-9 place-items-center rounded-full border border-line bg-surface text-muted hover:text-ink"
            >
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
            <span className="ml-1 text-sm font-semibold">
              {vista === 'dia' ? diaEnPalabras(ancla) : rangoEnPalabras(primerDia, ultimoDia)}
            </span>
          </div>
        )}
      </div>

      {vista === 'lista' && (
      <div className="mt-4 flex flex-wrap gap-3">
        <div className="relative min-w-[16rem] flex-1">
          <Search
            className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            strokeWidth={1.8}
            aria-hidden
          />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar por nombre, cédula, teléfono o correo"
            aria-label="Buscar citas"
            className="field pl-11"
          />
        </div>

        {/*
          Mientras hay un día elegido el tramo queda en pausa: los dos filtran lo
          mismo —el cuándo— y el día es más preciso, así que mandarlos juntos a la
          API solo puede dar listas vacías. Se ve apagado para que nadie piense
          que «Próximas» sigue aplicándose, pero se deja tocable: tocar un tramo
          suelta el día, que es la forma natural de volver a la agenda de siempre.
        */}
        <div
          className={`flex rounded-xl border border-line p-1 transition-opacity ${
            dia ? 'opacity-50' : ''
          }`}
        >
          {(
            [
              ['proximas', 'Próximas'],
              ['pasadas', 'Pasadas'],
              ['todas', 'Todas'],
            ] as const
          ).map(([valor, etiqueta]) => (
            <button
              key={valor}
              type="button"
              onClick={() => {
                setPeriodo(valor);
                setDia('');
              }}
              aria-pressed={!dia && periodo === valor}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                !dia && periodo === valor
                  ? 'bg-brand-700 text-white'
                  : 'text-ink/70 hover:bg-brand-50'
              }`}
            >
              {etiqueta}
            </button>
          ))}
        </div>

        {/*
          El día va junto a los tramos y no en una barra aparte porque es un tramo
          más, el más corto: la jornada. Al lado lleva su propia X, porque un
          `input type="date"` no se puede vaciar a mano en todos los navegadores y
          sin ella el día elegido no se quitaría nunca.
        */}
        <div className="flex items-center gap-1.5">
          <input
            type="date"
            value={dia}
            onChange={(evento) => setDia(evento.target.value)}
            aria-label="Ver las citas de un día concreto"
            title="Ver las citas de un solo día"
            className="field w-auto"
          />
          {dia && (
            <button
              type="button"
              onClick={() => setDia('')}
              aria-label={`Quitar el filtro del ${diaEnPalabras(dia)}`}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-brand-50 hover:text-ink"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>

        <select
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value as AppointmentStatus | '')}
          aria-label="Filtrar por estado"
          className="field w-auto"
        >
          <option value="">Todos los estados</option>
          {STATUSES.map((status) => (
            <option key={status} value={status}>
              {status.charAt(0) + status.slice(1).toLowerCase().replace('_', ' ')}
            </option>
          ))}
        </select>
      </div>
      )}

      {error && (
        <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
      )}

      {vista !== 'lista' ? (
        <div className="mt-4">
          {/* En el día, los días de la semana arriba para saltar de uno a otro. */}
          {vista === 'dia' && (
            <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
              {semanaDe(ancla).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setAncla(d)}
                  aria-pressed={d === ancla}
                  className={`w-12 shrink-0 rounded-xl border py-1.5 text-center text-[11px] uppercase ${
                    d === ancla
                      ? 'border-brand-700 bg-brand-700 text-white'
                      : 'border-line bg-surface text-muted hover:bg-brand-50'
                  }`}
                >
                  {diaCorto(d)}
                  <span className={`block font-display text-lg leading-tight ${d === ancla ? 'text-white' : 'text-ink'}`}>
                    {Number(d.slice(8))}
                  </span>
                </button>
              ))}
            </div>
          )}
          {horario ? (
            <div className={`relative transition-opacity ${cargandoCalendario ? 'opacity-60' : ''}`}>
              <CalendarioCitas
                dias={diasVisibles}
                citas={delCalendario}
                medicos={carrilesDeMedico}
                horario={horario.horario}
                bloqueos={horario.bloqueos}
                cerradosDoctora={horario.cerradosDoctora}
                festivos={horario.festivos}
                hoy={hoyEnClinica()}
                onCita={setAbierta}
                onEspacio={(diaTocado, hora) => {
                  setCitaSugerida({ fecha: diaTocado, hora });
                  setCreando(true);
                }}
              />
            </div>
          ) : (
            <div className="flex items-center gap-3 py-20 text-muted">
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
              Cargando la agenda…
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted">
            {medicos.items.map((m) => (
              <span key={m.id} className="inline-flex items-center gap-1.5 font-medium text-ink">
                <i className="inline-block h-3 w-3 rounded-sm" style={{ background: m.color }} aria-hidden />
                {m.label}
              </span>
            ))}
            {LEYENDA.map((l) => (
              <span key={l.etiqueta} className="inline-flex items-center gap-1.5">
                <i className={`inline-block h-3 w-3 rounded-sm border-l-[3px] ${l.clase}`} aria-hidden />
                {l.etiqueta}
              </span>
            ))}
            <span>Rayado: cerrado o bloqueado.</span>
            <span>Las canceladas se ven en «Lista».</span>
          </div>
        </div>
      ) : loading ? (
        <div className="flex items-center gap-3 py-20 text-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Cargando citas…
        </div>
      ) : items.length === 0 ? (
        <p className="mt-8 rounded-2xl border border-dashed border-line bg-surface px-6 py-16 text-center text-sm text-muted">
          {/* «Ese día no hay nada» es una respuesta; «no coincide nada», una duda. */}
          {dia && !query && !statusFilter
            ? `No hay ninguna cita el ${diaEnPalabras(dia)}.`
            : 'No hay citas que coincidan con la búsqueda.'}
        </p>
      ) : (
        <>
          {agendaConectada === false && (
            <p className="mt-8 rounded-2xl border border-accent-300 bg-accent-100 px-5 py-4 text-sm text-accent-700">
              <strong className="font-semibold">
                Las citas no se están enviando a Google Calendar.
              </strong>{' '}
              La agenda no está conectada, así que se guardan aquí pero no aparecen en el
              calendario del centro.{' '}
              {esAdmin ? (
                <Link href="/admin/integraciones" className="underline underline-offset-2">
                  Conectarla en Integraciones
                </Link>
              ) : (
                'Pídele a un administrador que la conecte en Integraciones.'
              )}
            </p>
          )}

        {/*
          Una tabla de cinco columnas no cabe en un teléfono, y con scroll
          lateral la mitad de las citas se quedan sin fecha, sin estado y sin
          acciones —que es justo lo que uno viene a mirar—. Debajo de `sm` cada
          cita es una tarjeta; de ahí para arriba, la tabla de siempre.
        */}
        <ul className="mt-8 space-y-3 sm:hidden">
          {items.map((appointment) => (
            <li
              key={appointment.id}
              className="rounded-2xl border border-line bg-surface p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <PacienteDeLaCita cita={appointment} />
                </div>
                <EstadoCita cita={appointment} onCambiar={changeStatus} />
              </div>

              <p className="mt-3 text-sm">{appointment.service.name}</p>
              <p className="mt-0.5 text-sm text-muted">
                {formatDateTime(appointment.startsAt)}
              </p>

              <div className="mt-3 border-t border-line/60 pt-3">
                <AccionesCita
                  cita={appointment}
                  sincronizando={sincronizando}
                  onEnviarAlCalendario={(id) => void enviarAlCalendario(id)}
                  onReagendar={setReagendando}
                  onFirmar={abrirFirma}
                />
              </div>
            </li>
          ))}
        </ul>

        <div className="mt-8 hidden overflow-x-auto rounded-2xl border border-line bg-surface sm:block">
          <table className="w-full min-w-[52rem] text-sm">
            <thead className="border-b border-line bg-cream/60 text-left text-xs uppercase tracking-wider text-muted">
              <tr>
                <th scope="col" className="px-5 py-4 font-medium">Paciente</th>
                <th scope="col" className="px-5 py-4 font-medium">Tratamiento</th>
                <th scope="col" className="px-5 py-4 font-medium">Fecha</th>
                <th scope="col" className="px-5 py-4 font-medium">Estado</th>
                <th scope="col" className="px-5 py-4 font-medium">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {items.map((appointment) => (
                <tr key={appointment.id} className="align-top">
                  <td className="px-5 py-4">
                    <PacienteDeLaCita cita={appointment} />
                  </td>
                  <td className="px-5 py-4">{appointment.service.name}</td>
                  <td className="whitespace-nowrap px-5 py-4">
                    {formatDateTime(appointment.startsAt)}
                  </td>
                  <td className="px-5 py-4">
                    <EstadoCita cita={appointment} onCambiar={changeStatus} />
                  </td>
                  <td className="px-5 py-4">
                    <AccionesCita
                      cita={appointment}
                      sincronizando={sincronizando}
                      onEnviarAlCalendario={(id) => void enviarAlCalendario(id)}
                      onReagendar={setReagendando}
                      onFirmar={abrirFirma}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      {abierta && (
        <DetalleCita
          cita={abierta}
          sincronizando={sincronizando}
          onCerrar={() => setAbierta(null)}
          onCambiarEstado={changeStatus}
          onEnviarAlCalendario={(id) => void enviarAlCalendario(id)}
          onReagendar={(c) => {
            setAbierta(null);
            setReagendando(c);
          }}
          onFirmar={(c) => {
            setAbierta(null);
            abrirFirma(c);
          }}
        />
      )}

      {firmando && (
        <DialogoFirmarConsentimiento
          paciente={firmando}
          onCerrar={() => setFirmando(null)}
          /*
            Al terminar solo se cierra: la agenda que hay debajo no cambia
            porque alguien haya firmado, y recargarla movería la lista justo
            cuando la persona va a seguir atendiendo esa misma cita.
          */
          onFirmado={() => setFirmando(null)}
        />
      )}

      {reagendando && (
        <ReagendarCita
          cita={reagendando}
          onCerrar={() => setReagendando(null)}
          onHecho={() => {
            setReagendando(null);
            recargar();
          }}
        />
      )}

      {creando && (
        <NuevaCitaDialog
          // Se suelta al cerrar: la siguiente cita que se abra con el botón de
          // arriba tiene que salir en blanco, no con el paciente de la anterior.
          inicial={citaSugerida ?? undefined}
          onCerrar={() => {
            setCreando(false);
            setCitaSugerida(null);
          }}
          onCreada={() => {
            setCreando(false);
            setCitaSugerida(null);
            recargar();
          }}
        />
      )}
    </div>
  );
}
