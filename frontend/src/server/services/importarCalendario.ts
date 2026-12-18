import { AppointmentSource, AppointmentStatus } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { createLogger } from '../lib/logger';
import { tokenDeEnlace } from '../lib/tokens';
import { addDays, addMinutes, getZonedParts } from '../lib/datetime';
import { getStatus, listarEventos, type EventoDelCalendario } from './googleCalendar';
import { esEventoDeCita, leerTituloDeCita, type CitaLeida } from './tituloDeCita';
import { NOTA_DEL_CALENDARIO } from '@/lib/citaDelCalendario';
import { citaQueYaEstaba } from '@/server/modules/appointments/citaRepetida';

const log = createLogger('importar-calendario');

/**
 * Trae al sistema las citas que se anotaron en Google Calendar a mano.
 *
 * El problema que resuelve: en el mostrador la señal se cae, y sin internet no
 * se puede agendar en el panel. La app de Calendar del celular sí funciona sin
 * señal —guarda el evento en el teléfono y lo sube sola cuando vuelve la
 * conexión—, así que sirve de libreta. Esto es lo que recoge esa libreta.
 *
 * Reglas, en orden de importancia:
 *
 * 1. NO se importa nada que no empiece por «Cita:». El calendario del centro
 *    también tiene reuniones y pedidos, y sin ese filtro cada almuerzo anotado
 *    se convertiría en un paciente.
 * 2. NO se toca lo que ya existe. Un evento que el propio sistema creó ya
 *    tiene su cita, y se reconoce por el identificador del evento.
 * 3. NO se inventa nada. Lo que no se entiende se reporta para que una persona
 *    lo mire; no se rellena con un valor por defecto disimulado.
 * 4. Se importa aunque falten datos. Una cita a medias, marcada como tal, es
 *    mucho mejor que una cita perdida: el paciente va a llegar igual.
 */

/** Ventana que se mira del calendario. */
const DIAS_ATRAS = 30;
const DIAS_ADELANTE = 90;

export interface ResultadoImportacion {
  /**
   * Las que se trajeron, con su id y su día (en hora de la clínica) para que el
   * panel las enseñe todas y lleve a cada una (22/10: «no podemos ver cuáles
   * fueron»).
   */
  creadas: Array<{ id: string; paciente: string; cuando: Date; dia: string; tratamiento: string; avisos: string[] }>;
  yaEstaban: number;
  ignorados: number;
  noSeEntendieron: Array<{ titulo: string; motivo: string }>;
  errores: Array<{ titulo: string; motivo: string }>;
  /**
   * Eventos que eran una cita YA agendada en el sistema (17/11): no se crearon
   * otra vez. Van aparte de `yaEstaban` para que el panel pueda decir cuáles.
   */
  duplicadas?: Array<{ titulo: string; paciente: string; cuando: Date; citaId: string }>;
}

function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ServicioMinimo {
  id: string;
  name: string;
  slug: string;
  durationMin: number;
}

/**
 * Cómo escribe el centro los tratamientos cuando abrevia.
 *
 * Sale de las fichas de papel, no de la imaginación: «PRP» aparece en decenas
 * de hojas y jamás «plasma rico en plaquetas» completo. Sin esta tabla, la
 * abreviatura que más usan sería justo la que no se entiende.
 */
const ABREVIATURAS: Record<string, string> = {
  prp: 'plasma rico en plaquetas',
  plasma: 'plasma rico en plaquetas',
  plasmavit: 'plasma rico en plaquetas',
  meso: 'mesoterapia',
  exo: 'exosomas',
  dx: 'diagnostico',
  valoracion: 'diagnostico',
  valoraciones: 'diagnostico',
  tx: 'trasplante',
  sueroterapia: 'suero terapia',
  sueroterapias: 'suero terapia',
};

/*
 * Las palabras de relleno de un título («cita valoración POR PRIMERA VEZ»): no
 * dicen el tratamiento, y en la última pasada «por» o «cita» encajaban dentro
 * del nombre de cualquier servicio.
 */
const DE_RELLENO = new Set(['cita', 'por', 'primera', 'primer', 'vez', 'para', 'con', 'del', 'una', 'uno', 'nueva', 'nuevo', 'de', 'la', 'el', 'en', 'y']);

/** Lo que se escribe al lado del tratamiento y no lo identifica: «trasplante 1500 UF». */
const NO_DICEN_EL_TRATAMIENTO = new Set(['uf', 'ufs', 'unidades', 'unidad', 'foliculares', 'folicular', 'foliculos', 'injertos', 'sesion', 'sesiones']);

/**
 * Del texto del título al tratamiento del catálogo.
 *
 * Se busca por nombre y por slug, primero exacto y después por partes: quien
 * escribe «meso» en el celular quiere «Mesoterapia capilar», y quien escribe
 * «prp» quiere «Plasma rico en plaquetas». Si no hay forma de saberlo, se
 * devuelve null y quien llama decide —nunca se elige «el primero» a ciegas,
 * porque eso mete a un paciente en un tratamiento que nadie pidió—.
 */
export function buscarTratamiento(texto: string | null, servicios: ServicioMinimo[]): ServicioMinimo | null {
  if (!texto) return null;
  const crudo = normalizar(texto);
  if (!crudo) return null;
  /*
   * Primero tal cual, antes de traducir abreviaturas (13/11): «valoración
   * virtual» es un tratamiento con nombre propio, y traducida quedaba en
   * «diagnostico virtual», que encajaba con el diagnóstico tricológico.
   */
  const tal = servicios.find((s) => normalizar(s.name) === crudo || normalizar(s.slug) === crudo);
  if (tal) return tal;
  /*
   * Las abreviaturas también DENTRO de la frase (5/11): «valoración primera vez»
   * no es «valoracion» a secas, así que no se traducía, no encajaba con nada y
   * acababa como «no se reconoció el tratamiento… hay que revisarlo», aunque
   * quedara justo en el diagnóstico tricológico, que es la valoración. Cinco
   * citas del sábado 14 de noviembre así.
   */
  const buscado =
    ABREVIATURAS[crudo] ??
    crudo
      .split(' ')
      .map((p) => ABREVIATURAS[p] ?? p)
      .join(' ');

  const exacto = servicios.find(
    (s) => normalizar(s.name) === buscado || normalizar(s.slug) === buscado,
  );
  if (exacto) return exacto;

  /*
   * POR PALABRAS, Y GANA EL QUE MÁS SE PAREZCA (17/11). «trasplante 1500 UF»
   * —el número de unidades foliculares va siempre en el título— caía en
   * «Control Postrasplante»: «postrasplante» CONTIENE «trasplante» y el control
   * es el primero de la lista por ser el más corto. Ahora cada palabra suma
   * según cómo encaja: entera (3), como comienzo de otra (2) o metida dentro
   * (1). Los números y las unidades («1500», «UF») no cuentan.
   */
  const palabras = [...new Set(buscado.split(' '))].filter(
    (p) => p.length >= 2 && !DE_RELLENO.has(p) && !NO_DICEN_EL_TRATAMIENTO.has(p) && !/\d/.test(p),
  );
  if (!palabras.length) return null;
  const puntuados = servicios
    .map((s) => {
      const nombre = normalizar(s.name);
      const piezas = new Set(`${nombre} ${normalizar(s.slug)}`.split(' ').filter(Boolean));
      let puntos = buscado.includes(nombre) ? 5 : 0;
      for (const p of palabras) {
        if (piezas.has(p)) puntos += 3;
        else if ([...piezas].some((x) => (p.length >= 4 && x.startsWith(p)) || (x.length >= 4 && p.startsWith(x)))) puntos += 2;
        else if (p.length >= 4 && [...piezas].some((x) => x.includes(p))) puntos += 1;
      }
      return { s, puntos, largo: nombre.split(' ').filter((x) => !DE_RELLENO.has(x)).length };
    })
    .filter((x) => x.puntos > 0)
    .sort((x, y) => y.puntos - x.puntos);
  if (!puntuados.length) return null;
  const empatados = puntuados.filter((x) => x.puntos === puntuados[0].puntos);
  if (empatados.length === 1) return empatados[0].s;
  /*
   * Empate: «trasplante» a secas es el capilar (es un centro capilar). Si no,
   * el de nombre más corto, siempre que sea el único así; si no, no se adivina
   * («sueroterapia» con siete sueroterapias distintas) y queda el aviso.
   */
  const capilar = empatados.filter((x) => /\bcapilar\b/.test(normalizar(x.s.name)));
  if (capilar.length === 1) return capilar[0].s;
  const corto = Math.min(...empatados.map((x) => x.largo));
  const losMasCortos = empatados.filter((x) => x.largo === corto);
  return losMasCortos.length === 1 ? losMasCortos[0].s : null;
}

/**
 * ¿Es este texto, entero, un tratamiento? Por nombre, por slug o por una
 * abreviatura sola («valoración», «prp»). Más estricto que `buscarTratamiento`:
 * sirve para decidir si lo que parecía un nombre de paciente es un tratamiento.
 */
function buscarTratamientoExacto(texto: string, servicios: ServicioMinimo[]): ServicioMinimo | null {
  const crudo = normalizar(texto);
  if (!crudo) return null;
  const traducido = ABREVIATURAS[crudo] ?? crudo;
  return (
    servicios.find((s) => normalizar(s.name) === crudo || normalizar(s.slug) === crudo) ??
    (traducido.length >= 4
      ? servicios.find((s) => normalizar(s.name).startsWith(traducido) || normalizar(s.slug).startsWith(traducido))
      : undefined) ??
    null
  );
}

/**
 * El tratamiento que se usa cuando no se reconoce el escrito.
 *
 * Perder la cita es peor que ponerle el tratamiento equivocado: el paciente va
 * a llegar de todas formas, y una etiqueta mal puesta se corrige en un clic
 * desde la agenda mientras que una cita que nunca se registró no la ve nadie.
 * Se prefiere el diagnóstico o la valoración —la visita más corta y más
 * genérica— y, si no existe, la de menor duración.
 */
function tratamientoDeReserva(servicios: ServicioMinimo[]): ServicioMinimo | null {
  // La virtual también dice «valoración», pero no es la visita genérica (13/11).
  const generico = servicios.find((s) => {
    const texto = `${normalizar(s.name)} ${normalizar(s.slug)}`;
    return (texto.includes('diagnostico') || texto.includes('valoracion')) && !texto.includes('virtual');
  });
  return generico ?? servicios[0] ?? null;
}

/** El teléfono como lo guarda la base: con indicativo y sin «+». */
function telefonoGuardable(telefono: string | null): string {
  return telefono ? `57${telefono}` : '';
}

/**
 * Busca al paciente antes de crear uno nuevo.
 *
 * Por cédula primero, que es lo único que identifica de verdad. Por teléfono
 * después: es lo que ya nos salvó de duplicar a (nombre) cuando la cédula venía
 * mal escrita.
 *
 * Y POR EL NOMBRE COMPLETO, SOLO SI EL EVENTO NO TRAE NI CÉDULA NI TELÉFONO
 * (11/11). «Cita: andrea ramos» creó una ficha nueva sin teléfono cuando ya
 * existía «(nombre) Ramos» con su número: quedaron dos fichas, y la cita sin
 * teléfono, sin confirmación y sin recordatorio. Se une solo si el nombre es
 * IDÉNTICO (sin tildes ni mayúsculas) y hay UNA sola ficha así. Con dos —hay
 * homónimos en la base, y un homónimo mal unido mezcla dos historias clínicas—
 * la cita queda sin ficha y con el aviso de escoger cuál; no se crea otra.
 */
interface PacienteDeLaCita {
  id: string | null;
  creado: boolean;
  /** El teléfono de la ficha encontrada, para la cita que no lo traía. */
  telefono?: string;
  /** Cuántas fichas se llaman igual, cuando no se pudo escoger. */
  homonimos?: number;
}

async function buscarOCrearPaciente(cita: CitaLeida): Promise<PacienteDeLaCita> {
  const telefono = telefonoGuardable(cita.telefono);

  if (cita.documento) {
    const porDocumento = await prisma.patient.findUnique({
      where: { documentId: cita.documento },
      select: { id: true },
    });
    if (porDocumento) return { id: porDocumento.id, creado: false };
  }

  if (telefono) {
    const porTelefono = await prisma.patient.findFirst({
      where: { phone: telefono },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (porTelefono) return { id: porTelefono.id, creado: false };
  }

  if (!cita.documento && !telefono) {
    const buscado = normalizar(cita.nombre);
    const primera = buscado.split(' ')[0];
    if (buscado.includes(' ') && primera) {
      const candidatos = await prisma.patient.findMany({
        where: { fullName: { contains: primera, mode: 'insensitive' } },
        select: { id: true, fullName: true, phone: true },
        take: 200,
      });
      const iguales = candidatos.filter((p) => normalizar(p.fullName) === buscado);
      if (iguales.length === 1) {
        return { id: iguales[0].id, creado: false, telefono: iguales[0].phone || undefined };
      }
      if (iguales.length > 1) return { id: null, creado: false, homonimos: iguales.length };
    }
  }

  const faltantes: string[] = [];
  if (!cita.telefono) faltantes.push('el teléfono');
  if (!cita.documento) faltantes.push('la cédula');

  const creado = await prisma.patient.create({
    data: {
      fullName: cita.nombre,
      documentId: cita.documento,
      phone: telefono,
      publicToken: tokenDeEnlace(),
      medicalNotes: faltantes.length
        ? `Agendado desde Google Calendar. Falta ${faltantes.join(' y ')}.`
        : 'Agendado desde Google Calendar.',
    },
    select: { id: true },
  });
  return { id: creado.id, creado: true };
}

export async function importarCitasDelCalendario(): Promise<ResultadoImportacion> {
  const resultado: ResultadoImportacion = {
    creadas: [], yaEstaban: 0, ignorados: 0, noSeEntendieron: [], errores: [],
  };

  const ahora = new Date();
  const eventos = await listarEventos(addDays(ahora, -DIAS_ATRAS), addDays(ahora, DIAS_ADELANTE));

  const deCitas = eventos.filter((e) => esEventoDeCita(e.titulo));
  resultado.ignorados = eventos.length - deCitas.length;
  if (deCitas.length === 0) return resultado;

  /**
   * Se preguntan de una sola vez los eventos ya importados, en vez de uno por
   * uno dentro del bucle: con noventa días de agenda eso serían noventa idas a
   * la base para no hacer nada.
   */
  const yaImportados = new Set(
    (
      await prisma.appointment.findMany({
        where: { googleEventId: { in: deCitas.map((e) => e.id) } },
        select: { googleEventId: true },
      })
    ).map((a) => a.googleEventId as string),
  );
  /* Y los que ya se vieron repetidos de una cita del sistema (ver `citaQueYaEstaba`). */
  for (const marca of await prisma.setting
    .findMany({ where: { key: { in: deCitas.map((e) => `${PREFIJO_DUPLICADO}${e.id}`) } }, select: { key: true } })
    .catch(() => [])) {
    yaImportados.add(marca.key.slice(PREFIJO_DUPLICADO.length));
  }

  const servicios = await prisma.service.findMany({
    where: { active: true },
    select: { id: true, name: true, slug: true, durationMin: true },
    orderBy: { durationMin: 'asc' },
  });

  for (const evento of deCitas) {
    if (yaImportados.has(evento.id)) {
      resultado.yaEstaban += 1;
      continue;
    }

    const cita = leerTituloDeCita(evento.titulo, evento.descripcion);
    if (!cita) {
      resultado.noSeEntendieron.push({
        titulo: evento.titulo,
        motivo: 'No se encontró un nombre de paciente después de «Cita:»',
      });
      continue;
    }

    /*
     * EL TRATAMIENTO ANTES QUE EL NOMBRE (13/11): «Cita : valoración virtual -
     * (nombre) (nombre) - 352172060» entró con el paciente «valoración virtual» y
     * el tratamiento «(nombre) (nombre) 352172060». Si lo que quedó de nombre es
     * un tratamiento y lo que quedó de tratamiento no lo es, van al revés.
     */
    if (cita.tratamiento && buscarTratamientoExacto(cita.nombre, servicios) && !buscarTratamiento(cita.tratamiento, servicios)) {
      const nombre = cita.tratamiento.replace(/\d[\d\s-]*/g, ' ').replace(/\s+/g, ' ').trim();
      const numero = (cita.tratamiento.match(/\d[\d\s-]{5,}/)?.[0] ?? '').replace(/\D/g, '');
      if (nombre.replace(/[^a-zA-ZÁÉÍÓÚÑáéíóúñ]/g, '').length >= 2) {
        cita.tratamiento = cita.nombre;
        cita.nombre = nombre;
        if (numero && !cita.telefono) cita.avisos.push(`El número «${numero}» del título no es un celular válido: revísenlo`);
      }
    }

    /*
     * LA MISMA CITA, AGENDADA DOS VECES (17/11, (nombre) Mazzillo): en el centro
     * una persona la agendó en el panel y otra la escribió en el calendario, y
     * entraron las dos. Si ya hay una cita viva de la misma persona a esa hora,
     * el evento no crea otra: queda anotado como repetido y no se vuelve a mirar.
     */
    const yaEstaba = await citaQueYaEstaba(evento.inicio, cita.nombre).catch(() => null);
    if (yaEstaba) {
      await prisma.setting
        .upsert({
          where: { key: `${PREFIJO_DUPLICADO}${evento.id}` },
          create: { key: `${PREFIJO_DUPLICADO}${evento.id}`, value: yaEstaba.id },
          update: { value: yaEstaba.id },
        })
        .catch(() => null);
      resultado.yaEstaban += 1;
      (resultado.duplicadas ??= []).push({ titulo: evento.titulo, paciente: cita.nombre, cuando: evento.inicio, citaId: yaEstaba.id });
      continue;
    }

    let tratamiento = buscarTratamiento(cita.tratamiento, servicios);
    if (!tratamiento) {
      tratamiento = tratamientoDeReserva(servicios);
      if (!tratamiento) {
        resultado.noSeEntendieron.push({
          titulo: evento.titulo,
          motivo: 'No hay ningún tratamiento activo en el catálogo',
        });
        continue;
      }
      // Reemplaza al aviso del lector en vez de sumarse: los dos dicen lo
      // mismo y este además cuenta con qué quedó.
      cita.avisos = cita.avisos.filter((a) => !a.includes('tratamiento'));
      cita.avisos.push(
        cita.tratamiento
          ? `No se reconoció el tratamiento «${cita.tratamiento}»: quedó como «${tratamiento.name}», hay que revisarlo`
          : `El título no decía el tratamiento: quedó como «${tratamiento.name}», hay que revisarlo`,
      );
    }

    try {
      await crearCitaImportada(evento, cita, tratamiento, resultado);
    } catch (error) {
      const motivo = error instanceof Error ? error.message : String(error);
      log.error('No se pudo importar el evento', { titulo: evento.titulo, motivo });
      resultado.errores.push({ titulo: evento.titulo, motivo });
    }
  }

  return resultado;
}

const PREFIJO_DUPLICADO = 'calendario:duplicado:';
/**
 * UNA HORA QUE NO PUEDE SER (12/11, (nombre)): el evento estaba a las 2:00 a. m.
 * —se escribió «2:00» pensando en la tarde— y la cita entró así. Él dijo que
 * era a las 10 y el bot no supo qué creerle. La cita se registra igual (ver
 * abajo), pero con un aviso para que la corrijan, y la confirmación no sale
 * hasta que la hora tenga sentido: «su cita es a las 2:00 a. m.» confunde.
 */
export function horaFueraDeAtencion(inicio: Date): boolean {
  const { hour } = getZonedParts(inicio, env.CLINIC_TIMEZONE);
  return hour < 6 || hour >= 21;
}

function horaParaLeer(inicio: Date): string {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: env.CLINIC_TIMEZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(inicio);
}

async function crearCitaImportada(
  evento: EventoDelCalendario,
  cita: CitaLeida,
  tratamiento: ServicioMinimo,
  resultado: ResultadoImportacion,
): Promise<void> {
  const paciente = await buscarOCrearPaciente(cita);

  /**
   * La hora sale del evento, no del catálogo.
   *
   * Es una cita que YA se acordó con el paciente: el sistema la registra, no la
   * decide. Por eso tampoco se comprueba el horario de atención ni el cruce con
   * otra cita —rechazarla no la deshace, solo la deja sin registrar y el
   * paciente llega igual—. Los cruces se ven después en la agenda, que es donde
   * alguien puede resolverlos hablando con el paciente.
   */
  const fin = evento.fin > evento.inicio
    ? evento.fin
    : addMinutes(evento.inicio, tratamiento.durationMin);

  if (paciente.homonimos) {
    cita.avisos.push(
      `Hay ${paciente.homonimos} pacientes que se llaman «${cita.nombre}»: la cita quedó sin ficha, escojan cuál es`,
    );
  } else if (!paciente.creado && paciente.telefono && !cita.telefono) {
    cita.avisos.push('El evento no traía teléfono: se tomó el de su ficha');
  }
  if (horaFueraDeAtencion(evento.inicio)) {
    cita.avisos.push(
      `La hora del evento (${horaParaLeer(evento.inicio)}) está fuera del horario de atención: revisen la hora; la confirmación al paciente no sale hasta corregirla`,
    );
  }
  const avisos = [...cita.avisos];
  if (paciente.creado) avisos.push('Paciente nuevo, creado desde el calendario');

  const nota = [
    NOTA_DEL_CALENDARIO,
    `Título del evento: ${evento.titulo}`,
    ...cita.avisos,
  ].join(' ');

  const creada = await prisma.appointment.create({
    select: { id: true },
    data: {
      serviceId: tratamiento.id,
      patientId: paciente.id,
      contactName: cita.nombre,
      contactPhone: telefonoGuardable(cita.telefono) || paciente.telefono || '',
      message: nota,
      startsAt: evento.inicio,
      endsAt: fin,
      status: AppointmentStatus.PENDIENTE,
      source: AppointmentSource.PRESENCIAL,
      // Es lo que impide importarla dos veces: la próxima pasada ve este
      // identificador y sabe que ese evento ya tiene su cita.
      googleEventId: evento.id,
      googleHtmlLink: evento.htmlLink,
      manageToken: tokenDeEnlace(),
    },
  });

  /*
   * DOS PASADAS A LA VEZ (3/11). Ahora el calendario se trae cada hora, y en el
   * plan Hobby cada tarea sale en cualquier minuto de su hora: la de las 11 y la
   * de las 12 pueden cruzarse, o una con el botón. Las dos ven el evento sin
   * cita y las dos la crean. Ya guardada, se mira si otra pasada creó la misma
   * ANTES (mismo evento, guardada primero); si es así, esta sobra y se borra
   * —con el paciente, si lo acababa de crear ella—. Es la misma idea que
   * `quedaSiCabe` en las reservas, sin candado de Postgres por el mismo motivo.
   */
  const fila = await prisma.appointment.findUnique({ where: { id: creada.id }, select: { createdAt: true } });
  const anterior = fila
    ? await prisma.appointment.findFirst({
        where: {
          googleEventId: evento.id,
          id: { not: creada.id },
          OR: [{ createdAt: { lt: fila.createdAt } }, { createdAt: fila.createdAt, id: { lt: creada.id } }],
        },
        select: { id: true },
      })
    : null;
  if (anterior) {
    await prisma.appointment.delete({ where: { id: creada.id } }).catch(() => null);
    // Solo si nadie más lo usa: la otra pasada pudo encontrar a este mismo
    // paciente, y borrarlo le dejaría la cita sin paciente.
    const loUsan = paciente.creado
      ? await prisma.appointment.count({ where: { patientId: paciente.id } })
      : 1;
    if (loUsan === 0 && paciente.id) await prisma.patient.delete({ where: { id: paciente.id } }).catch(() => null);
    resultado.yaEstaban += 1;
    return;
  }

  resultado.creadas.push({
    id: creada.id,
    paciente: cita.nombre,
    cuando: evento.inicio,
    dia: new Intl.DateTimeFormat('en-CA', {
      timeZone: env.CLINIC_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(evento.inicio),
    tratamiento: tratamiento.name,
    avisos,
  });
}

/** Para el resumen del cron, en una línea. */
export function resumirImportacion(r: ResultadoImportacion): string {
  const partes = [`${r.creadas.length} citas nuevas`];
  if (r.yaEstaban) partes.push(`${r.yaEstaban} ya estaban`);
  if (r.noSeEntendieron.length) partes.push(`${r.noSeEntendieron.length} sin entender`);
  if (r.errores.length) partes.push(`${r.errores.length} con error`);
  return partes.join(', ');
}

/** Igual que arriba, pero sin reventar si Google no está conectado. */
export async function importarSiSePuede(): Promise<string> {
  /*
   * «CONECTADO» ES LO QUE DICE EL PANEL, NO LA VARIABLE (5/11). Aquí se miraba
   * solo `GOOGLE_REFRESH_TOKEN`, y el centro conectó su calendario desde el
   * panel, que guarda el permiso en la base: la variable nunca existió en
   * Vercel. Cada pasada automática —la diaria y las de cada hora— decía
   * «agenda de Google sin conectar: no se importó nada», y solo el botón
   * traía citas (11 de golpe el 4/11). Es la misma comprobación que usa el
   * panel para pintar «Conectado».
   */
  const estado = await getStatus().catch(() => null);
  if (!estado?.connected) return 'agenda de Google sin conectar: no se importó nada';
  try {
    return resumirImportacion(await importarCitasDelCalendario());
  } catch (error) {
    const motivo = error instanceof Error ? error.message : String(error);
    log.error('Falló la importación desde el calendario', motivo);
    return `no se pudo importar: ${motivo}`;
  }
}
