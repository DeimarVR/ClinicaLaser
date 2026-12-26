/**
 * EL SALUDO A LOS PACIENTES ANTERIORES DE LA DOCTORA, POCOS CADA DÍA.
 *
 * Qué hace: los pacientes de la base de la doctora (ver `base.ts`) quedan en una
 * cola. Cada mañana de lunes a sábado, la tarea diaria le manda a los primeros
 * de la cola —25 por defecto— una plantilla aprobada de Meta desde el WhatsApp
 * del centro. Lo que contesten lo atiende el bot como cualquier chat.
 *
 * Por qué pocos al día y no todos de una (lo pidió Deimar, 21/12):
 *  · Meta deja escribirle primero a 250 personas distintas al día mientras el
 *    negocio no esté verificado; 25 dejan sitio de sobra para los recordatorios
 *    y las confirmaciones de citas, que son lo que no puede fallar.
 *  · Si llegan 300 respuestas el mismo día, el equipo no da abasto.
 *  · Ellos conocen el número de la doctora, no este. Si muchos lo reportan, Meta
 *    baja la calidad del número y lo limita. De a poco se ve a tiempo.
 *
 * Dónde se guarda: en la tabla de ajustes, como los acuses de recibo, para no
 * tener que migrar la base. Son ~300 filas pequeñas:
 *   `pacientes-anteriores:config`        → la configuración (ver `Config`)
 *   `pacientes-anteriores:p:<teléfono>`  → cómo va cada paciente (ver `Entrada`)
 *   `pacientes-anteriores:dia:<fecha>`   → cuántos salieron ese día
 *
 * Lo que NO hace: escribirle a nadie mientras esté en pausa, que es como queda
 * al importar. Encenderlo es una decisión de una persona, en el panel.
 */
import { phoneIdActual } from '@/server/modules/whatsapp/lineas';
import { prisma } from '@/server/lib/prisma';
import { createLogger } from '@/server/lib/logger';
import { env, whatsappConfigured } from '@/server/config/env';
import { sendTemplate } from '@/server/services/whatsapp';
import { acusesDeLosMensajes, motivoDelFallo, type EstadoDeEntrega } from '@/server/modules/whatsapp/acuses';
import { getZonedParts, toZonedDateKey } from '@/server/lib/datetime';
import { tokenDeEnlace } from '@/server/lib/tokens';
import { CLASE_DEL_AVISO_AL_EQUIPO, CLASE_DEL_EQUIPO, CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA } from '@/lib/conversacionWhatsapp';
import { notaDeLaBase, prepararImportacion, type FilaDeLaBase } from './base';

const log = createLogger('pacientes-anteriores');

const CLAVE_CONFIG = 'pacientes-anteriores:config';
const PREFIJO = 'pacientes-anteriores:p:';
const PREFIJO_DIA = 'pacientes-anteriores:dia:';

/** Lo que dice la plantilla, con {{1}} donde va el nombre. Se puede cambiar en el panel. */
export const TEXTO_POR_DEFECTO =
  'Hola {{1}}, le saluda Clinilaser, el centro de rehabilitación e implante capilar de la ' +
  'Dra. María Fernanda Eraso. Desde ahora puede agendar sus citas, controles y valoraciones ' +
  'por este WhatsApp, a cualquier hora. ¿Le gustaría que le ayudemos a agendar? Si prefiere no ' +
  'recibir más mensajes, responda NO.';

export interface Config {
  /** Encendido o en pausa. Al importar queda en pausa. */
  activa: boolean;
  /** Cuántos se le mandan al día. */
  porDia: number;
  /** El nombre de la plantilla en Meta. Vacío: todavía no se creó. */
  plantilla: string;
  idioma: string;
  /** El texto de la plantilla tal como se aprobó, con {{1}} para el nombre. */
  texto: string;
  /** Quién dijo que estos pacientes autorizaron los mensajes, y cuándo. */
  autorizacion?: { porId: string; porNombre: string; fecha: string; archivo: string; cantidad: number };
  ultimaTanda?: { fecha: string; enviados: number; detalle: string };
  ultimoError?: { fecha: string; detalle: string };
}

const CONFIG_INICIAL: Config = { activa: false, porDia: 25, plantilla: '', idioma: 'es', texto: TEXTO_POR_DEFECTO };

export type Estado = 'pendiente' | 'enviado' | 'fallido' | 'omitido' | 'no-escribir';

export interface Entrada {
  telefono: string;
  pacienteId: string;
  nombre: string;
  /** Lugar en la cola: se escribe primero al número más bajo. */
  orden: number;
  estado: Estado;
  intentos: number;
  indicador: string;
  /** Fecha de la fila en la base de la doctora (AAAA-MM-DD), si la tenía. */
  fechaEnLaBase: string | null;
  importadoEn: string;
  enviadoEn?: string;
  wamid?: string;
  /** Por qué falló, se omitió o pidió no escribir. */
  motivo?: string;
}

/* ------------------------------------------------------------------ *
 * Lectura y escritura en la tabla de ajustes
 * ------------------------------------------------------------------ */

export async function leerConfig(): Promise<Config> {
  const fila = await prisma.setting.findUnique({ where: { key: CLAVE_CONFIG } });
  if (!fila) return { ...CONFIG_INICIAL };
  try {
    return { ...CONFIG_INICIAL, ...(JSON.parse(fila.value) as Partial<Config>) };
  } catch {
    return { ...CONFIG_INICIAL };
  }
}

async function guardarConfig(config: Config): Promise<void> {
  const value = JSON.stringify(config);
  await prisma.setting.upsert({ where: { key: CLAVE_CONFIG }, create: { key: CLAVE_CONFIG, value }, update: { value } });
}

/** Cambia lo que se puede cambiar desde el panel. */
export async function cambiarConfig(
  cambio: Partial<Pick<Config, 'activa' | 'porDia' | 'plantilla' | 'idioma' | 'texto'>>,
): Promise<Config> {
  const config = await leerConfig();
  const nueva: Config = {
    ...config,
    ...cambio,
    porDia: Math.max(1, Math.min(200, Math.round(cambio.porDia ?? config.porDia))),
    plantilla: (cambio.plantilla ?? config.plantilla).trim(),
    texto: (cambio.texto ?? config.texto).trim() || TEXTO_POR_DEFECTO,
  };
  /* Al encenderlo se olvida el último error: si sigue, la próxima tanda lo vuelve a anotar. */
  if (cambio.activa && !config.activa) delete nueva.ultimoError;
  await guardarConfig(nueva);
  return nueva;
}

export async function leerEntradas(): Promise<Entrada[]> {
  const filas = await prisma.setting.findMany({ where: { key: { startsWith: PREFIJO } } });
  const entradas: Entrada[] = [];
  for (const f of filas) {
    try {
      entradas.push(JSON.parse(f.value) as Entrada);
    } catch {
      /* una fila rota no tumba la lista */
    }
  }
  return entradas.sort((a, b) => a.orden - b.orden);
}

export async function leerEntrada(telefono: string): Promise<Entrada | null> {
  const fila = await prisma.setting.findUnique({ where: { key: PREFIJO + telefono } }).catch(() => null);
  if (!fila) return null;
  try {
    return JSON.parse(fila.value) as Entrada;
  } catch {
    return null;
  }
}

async function guardarEntrada(e: Entrada): Promise<void> {
  const key = PREFIJO + e.telefono;
  const value = JSON.stringify(e);
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

async function enviadosEl(dia: string): Promise<number> {
  const fila = await prisma.setting.findUnique({ where: { key: PREFIJO_DIA + dia } });
  return fila ? Number(fila.value) || 0 : 0;
}

async function sumarAlDia(dia: string): Promise<void> {
  const key = PREFIJO_DIA + dia;
  const actual = await enviadosEl(dia);
  const value = String(actual + 1);
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/* ------------------------------------------------------------------ *
 * Importar
 * ------------------------------------------------------------------ */

export interface ResultadoDeImportacion {
  /** Los que entraron a la cola en esta importación. */
  encolados: number;
  /** Pacientes nuevos creados en el sistema. */
  creados: number;
  /** Celulares que ya eran pacientes del sistema: se encolan con su ficha de siempre. */
  yaEranPacientes: number;
  /** Ya estaban en la cola de una importación anterior: no se tocan. */
  yaEnLaCola: number;
  sinCelular: number;
  repetidos: number;
}

/**
 * Mira qué pasaría al importar, sin escribir nada.
 *
 * Es lo que enseña la pantalla antes del botón: cuántos entran, cuántos ya
 * eran pacientes, cuántos no tienen celular. Comparte el cálculo con
 * `importar` para que lo que se muestra sea exactamente lo que se hace.
 */
export async function revisarImportacion(filas: FilaDeLaBase[]) {
  const { validos, sinCelular, repetidos } = prepararImportacion(filas);
  const telefonos = validos.map((f) => f.telefono!);
  const [pacientes, enCola] = await Promise.all([
    prisma.patient.findMany({ where: { phone: { in: telefonos } }, select: { id: true, phone: true } }),
    prisma.setting.findMany({ where: { key: { in: telefonos.map((t) => PREFIJO + t) } }, select: { key: true } }),
  ]);
  const pacientePorTelefono = new Map(pacientes.map((p) => [p.phone, p.id]));
  const yaEnCola = new Set(enCola.map((s) => s.key.slice(PREFIJO.length)));
  const nuevos = validos.filter((f) => !yaEnCola.has(f.telefono!));
  return {
    validos,
    nuevos,
    sinCelular,
    repetidos,
    pacientePorTelefono,
    resumen: {
      encolados: nuevos.length,
      creados: nuevos.filter((f) => !pacientePorTelefono.has(f.telefono!)).length,
      yaEranPacientes: nuevos.filter((f) => pacientePorTelefono.has(f.telefono!)).length,
      yaEnLaCola: validos.length - nuevos.length,
      sinCelular: sinCelular.length,
      repetidos: repetidos.length,
    } satisfies ResultadoDeImportacion,
  };
}

/**
 * Crea los pacientes que faltan y los pone en la cola, en pausa.
 *
 * Exige que una persona confirme que estos pacientes autorizaron recibir
 * mensajes de la clínica, y lo deja escrito con su nombre y la fecha: es lo que
 * pide la ley de datos (Ley 1581) y lo único que respalda al centro si alguien
 * pregunta por qué le escribieron.
 *
 * Volver a importar el mismo archivo no duplica nada: quien ya está en la cola
 * se queda como esté (enviado, pendiente o pidió no escribir).
 */
export async function importar(
  filas: FilaDeLaBase[],
  quien: { id: string; nombre: string },
  archivo: string,
  ahora = new Date(),
): Promise<ResultadoDeImportacion> {
  const { nuevos, pacientePorTelefono, resumen } = await revisarImportacion(filas);
  if (!nuevos.length) return resumen;

  /* Los pacientes que no existían, con lo que la doctora sabía de ellos. */
  const porCrear = nuevos.filter((f) => !pacientePorTelefono.has(f.telefono!));
  for (const f of porCrear) {
    const creado = await prisma.patient.create({
      data: {
        fullName: f.nombre || 'Paciente sin nombre',
        phone: f.telefono!,
        medicalNotes: notaDeLaBase(f),
        publicToken: tokenDeEnlace(),
      },
      select: { id: true },
    });
    pacientePorTelefono.set(f.telefono!, creado.id);
  }

  /* La cola sigue después de lo que ya hubiera. */
  const ultimo = await leerEntradas();
  const base = ultimo.length ? Math.max(...ultimo.map((e) => e.orden)) + 1 : 0;
  await prisma.setting.createMany({
    skipDuplicates: true,
    data: nuevos.map((f, i) => ({
      key: PREFIJO + f.telefono,
      value: JSON.stringify({
        telefono: f.telefono!,
        pacienteId: pacientePorTelefono.get(f.telefono!)!,
        nombre: f.nombre,
        orden: base + i,
        estado: 'pendiente',
        intentos: 0,
        indicador: f.indicador,
        fechaEnLaBase: f.fecha ? f.fecha.toISOString().slice(0, 10) : null,
        importadoEn: ahora.toISOString(),
      } satisfies Entrada),
    })),
  });

  const config = await leerConfig();
  config.autorizacion = {
    porId: quien.id,
    porNombre: quien.nombre,
    fecha: ahora.toISOString(),
    archivo,
    cantidad: (config.autorizacion?.cantidad ?? 0) + nuevos.length,
  };
  await guardarConfig(config);
  log.info('base de pacientes anteriores importada', { encolados: nuevos.length, creados: porCrear.length });
  return resumen;
}

/* ------------------------------------------------------------------ *
 * Enviar
 * ------------------------------------------------------------------ */

/** «María Fernanda López» → «María». El saludo va con el primer nombre. */
export function primerNombre(nombre: string): string {
  return nombre.trim().split(/\s+/)[0] || 'Hola';
}

/** El texto de la plantilla con el nombre puesto, como lo lee el paciente. */
export function textoPara(config: Pick<Config, 'texto'>, nombre: string): string {
  return config.texto.replace(/\{\{\s*1\s*\}\}/g, primerNombre(nombre));
}

const CLASES_NUESTRAS = [CLASE_DEL_PANEL, CLASE_DEL_RECORDATORIO, CLASE_DEL_EQUIPO, CLASE_DEL_AVISO_AL_EQUIPO, CLASE_IMPORTADA, CLASE_IMPORTADA_NUESTRA];
const DIA_MS = 86_400_000;

/**
 * Por qué no escribirle hoy a este paciente, o null si se le puede escribir.
 *
 *  · Si escribió en el último mes ya está en contacto: un saludo de «ahora
 *    puede agendar por aquí» encima de su conversación sobra.
 *  · Si ya tiene una cita por venir, igual.
 */
async function motivoParaNoEscribir(e: Entrada, ahora: Date): Promise<string | null> {
  const escribio = await prisma.whatsappMessage.findFirst({
    where: { fromPhone: e.telefono, kind: { notIn: CLASES_NUESTRAS }, sentAt: { gte: new Date(ahora.getTime() - 30 * DIA_MS) } },
    select: { id: true },
  });
  if (escribio) return 'Ya escribió al WhatsApp en el último mes';
  const cita = await prisma.appointment.findFirst({
    where: {
      startsAt: { gte: ahora },
      status: { in: ['PENDIENTE', 'CONFIRMADA'] },
      OR: [{ patientId: e.pacienteId }, { contactPhone: e.telefono }],
    },
    select: { id: true },
  });
  if (cita) return 'Ya tiene una cita agendada';
  return null;
}

/**
 * Deja el mensaje escrito en la conversación, como hace el recordatorio.
 *
 * Así el bot lo ve: si el paciente contesta «sí, quiero agendar», el modelo lee
 * «[bot] Hola Juan, le saluda Clinilaser…» y entiende a qué dice que sí. Va con
 * la clase del recordatorio para que el bot no crea que hay una persona
 * atendiendo, y con `handledAt` puesto para que no se conteste a sí mismo.
 * Nunca lanza: el WhatsApp ya está en el teléfono del paciente.
 */
async function dejarEnLaConversacion(e: Entrada, texto: string, wamid: string | null, ahora: Date): Promise<void> {
  try {
    await prisma.whatsappMessage.create({
      data: {
        wamid: wamid ?? `pacientes-anteriores.${e.telefono}`,
        fromPhone: e.telefono,
        fromUserId: null,
        toPhoneId: phoneIdActual(),
        kind: CLASE_DEL_RECORDATORIO,
        body: null,
        replyText: texto,
        sentAt: ahora,
        handledAt: ahora,
        needsHuman: false,
        appointmentId: null,
        raw: { origen: 'pacientes-anteriores', messageId: wamid },
      },
    });
  } catch (fallo) {
    log.error('el saludo salió pero no se pudo guardar en la conversación', { detalle: String(fallo).slice(0, 200) });
  }
}

export interface ResultadoDeTanda {
  enviados: number;
  omitidos: number;
  fallidos: number;
  /** Por qué no salió nada, cuando no salió nada. */
  detalle: string;
}

/**
 * Manda la tanda del día.
 *
 * `desde` dice quién la pide: la tarea diaria no manda los domingos; desde el
 * panel sí se puede, porque es una persona la que decide. En los dos casos se
 * respeta el cupo del día: lo que salió por el panel cuenta para la tarea de
 * la mañana y al revés, para que nunca salgan más de los que se eligieron.
 */
export async function enviarTanda(desde: 'tarea' | 'panel', ahora = new Date()): Promise<ResultadoDeTanda> {
  const config = await leerConfig();
  const nada = (detalle: string): ResultadoDeTanda => ({ enviados: 0, omitidos: 0, fallidos: 0, detalle });

  if (!config.activa) return nada('en pausa');
  if (!config.plantilla) return nada('falta el nombre de la plantilla');
  if (!whatsappConfigured) return nada('WhatsApp no está configurado');
  const zona = env.CLINIC_TIMEZONE;
  const domingo = new Date(`${toZonedDateKey(ahora, zona)}T12:00:00Z`).getUTCDay() === 0;
  if (desde === 'tarea' && domingo) return nada('los domingos no se escribe');

  const dia = toZonedDateKey(ahora, zona);
  const cupo = config.porDia - (await enviadosEl(dia));
  if (cupo <= 0) return nada(`ya salieron los ${config.porDia} de hoy`);

  const pendientes = (await leerEntradas()).filter((e) => e.estado === 'pendiente');
  if (!pendientes.length) return nada('no queda nadie en la cola');

  let enviados = 0;
  let omitidos = 0;
  let fallidos = 0;
  let fallosSeguidos = 0;
  let ultimoFallo = '';

  for (const e of pendientes) {
    if (enviados >= cupo) break;

    const motivo = await motivoParaNoEscribir(e, ahora);
    if (motivo) {
      await guardarEntrada({ ...e, estado: 'omitido', motivo });
      omitidos += 1;
      continue;
    }

    const texto = textoPara(config, e.nombre);
    const r = await sendTemplate(e.telefono, config.plantilla, [primerNombre(e.nombre)], { idioma: config.idioma });
    if (r.sent) {
      fallosSeguidos = 0;
      enviados += 1;
      await sumarAlDia(dia);
      await guardarEntrada({ ...e, estado: 'enviado', enviadoEn: ahora.toISOString(), wamid: r.messageId, motivo: undefined });
      await dejarEnLaConversacion(e, texto, r.messageId ?? null, ahora);
      continue;
    }

    /*
     * Si Meta rechaza, se reintenta otro día; a los tres intentos se da por
     * perdido. Y si fallan tres seguidos, se para la tanda: lo más probable es
     * que el problema sea de todos (la plantilla, el pago, el token) y seguir
     * solo gastaría la cola.
     */
    fallidos += 1;
    fallosSeguidos += 1;
    ultimoFallo = r.reason;
    const intentos = e.intentos + 1;
    await guardarEntrada({ ...e, intentos, estado: intentos >= 3 ? 'fallido' : 'pendiente', motivo: r.reason });
    if (fallosSeguidos >= 3) break;
  }

  const detalle = fallosSeguidos >= 3 ? `parada: ${ultimoFallo}` : `enviados ${enviados}, omitidos ${omitidos}, fallidos ${fallidos}`;
  const despues = await leerConfig();
  despues.ultimaTanda = { fecha: ahora.toISOString(), enviados, detalle };
  if (fallosSeguidos >= 3) despues.ultimoError = { fecha: ahora.toISOString(), detalle: ultimoFallo };
  await guardarConfig(despues);
  log.info('tanda de pacientes anteriores', { desde, enviados, omitidos, fallidos });
  return { enviados, omitidos, fallidos, detalle };
}

/** La que corre en la tarea diaria. Devuelve una línea para el registro. */
export async function tandaDelDia(): Promise<string> {
  const r = await enviarTanda('tarea');
  return r.enviados || r.omitidos || r.fallidos ? r.detalle : `nada: ${r.detalle}`;
}

/**
 * Manda la plantilla a un número cualquiera, para probarla.
 *
 * No toca la cola ni el cupo: es para ver con un celular propio que la
 * plantilla está bien escrita y que Meta la entrega, ANTES de encender el envío.
 */
export async function probar(telefono: string, nombre: string): Promise<{ enviado: boolean; detalle: string }> {
  const config = await leerConfig();
  if (!config.plantilla) return { enviado: false, detalle: 'Primero escribe el nombre de la plantilla.' };
  const r = await sendTemplate(telefono, config.plantilla, [primerNombre(nombre)], { idioma: config.idioma });
  return { enviado: r.sent, detalle: r.sent ? 'Enviado. Revisa ese WhatsApp.' : r.reason };
}

/* ------------------------------------------------------------------ *
 * «No me escriban más»
 * ------------------------------------------------------------------ */

const normalizar = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * ¿Pide que no le escriban más?
 *
 * `tambienUnNoSuelto`: un «no» o «no gracias» a secas solo cuenta como «no me
 * escriban» si es lo primero que contesta al saludo, porque el saludo termina
 * con «si prefiere no recibir más mensajes, responda NO». Más adelante en la
 * conversación, ese mismo «no» puede ser a cualquier otra pregunta del bot.
 */
export function pideNoMasMensajes(texto: string, tambienUnNoSuelto: boolean): boolean {
  const t = normalizar(texto).replace(/[.!¡,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (tambienUnNoSuelto && /^(no|no gracias|no muchas gracias|stop|baja)$/.test(t)) return true;
  return (
    /\bno (me )?(vuelvan a |sigan |vuelva a |siga )?(escrib|envi|mand)\w*/.test(t) ||
    /\bno (quiero|deseo) (recibir|que me (escriban|envien|manden))/.test(t) ||
    /\bno (me )?interesa\b/.test(t) ||
    /\bno estoy interesad[oa]\b/.test(t) ||
    /\bdej(en|e) de (escribir|enviar|mandar)/.test(t) ||
    /\bno mas mensajes\b/.test(t) ||
    /\b(borr|elimin|quit)\w* (mi )?(numero|contacto|datos)\b/.test(t)
  );
}

/**
 * Si este chat es de un paciente al que se le mandó el saludo hace menos de un
 * mes y pide no recibir más mensajes, lo marca y devuelve true.
 *
 * Lo llama el bot antes de pensar. Nunca lanza: si algo falla, el bot sigue
 * como siempre y el paciente recibe una respuesta normal.
 */
export async function atenderNoEscribir(clave: string, texto: string, ahora = new Date()): Promise<boolean> {
  try {
    const e = await leerEntrada(clave);
    if (!e || e.estado !== 'enviado' || !e.enviadoEn) return false;
    const enviado = new Date(e.enviadoEn);
    if (ahora.getTime() - enviado.getTime() > 30 * DIA_MS) return false;
    /* ¿El bot ya le contestó algo después del saludo? Entonces un «no» suelto es a otra cosa. */
    const yaHablaron = await prisma.whatsappMessage.findFirst({
      where: { fromPhone: clave, sentAt: { gt: enviado }, replyText: { not: null }, kind: { notIn: CLASES_NUESTRAS } },
      select: { id: true },
    });
    if (!pideNoMasMensajes(texto, !yaHablaron)) return false;
    await guardarEntrada({ ...e, estado: 'no-escribir', motivo: `Pidió no recibir más mensajes: «${texto.slice(0, 80)}»` });
    log.info('paciente anterior pidió no recibir más mensajes');
    return true;
  } catch (fallo) {
    log.warn('no se pudo revisar si pidió no escribir', { detalle: String(fallo).slice(0, 150) });
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * Lo que muestra el panel
 * ------------------------------------------------------------------ */

export interface FilaDelPanel extends Entrada {
  entrega: EstadoDeEntrega | null;
  falloDeEntrega: string | null;
  respondio: boolean;
}

export async function resumen(ahora = new Date()) {
  const [config, entradas] = await Promise.all([leerConfig(), leerEntradas()]);
  const enviadas = entradas.filter((e) => e.wamid);
  const acuses = await acusesDeLosMensajes(enviadas.map((e) => e.wamid!));

  /* Quién contestó después del saludo: un mensaje suyo posterior al envío. */
  const conEnvio = entradas.filter((e) => e.enviadoEn);
  const desde = conEnvio.length ? new Date(Math.min(...conEnvio.map((e) => new Date(e.enviadoEn!).getTime()))) : ahora;
  const respuestas = conEnvio.length
    ? await prisma.whatsappMessage.findMany({
        where: { fromPhone: { in: conEnvio.map((e) => e.telefono) }, kind: { notIn: CLASES_NUESTRAS }, sentAt: { gt: desde } },
        select: { fromPhone: true, sentAt: true },
      })
    : [];
  const ultimaRespuesta = new Map<string, number>();
  for (const r of respuestas) {
    ultimaRespuesta.set(r.fromPhone, Math.max(ultimaRespuesta.get(r.fromPhone) ?? 0, r.sentAt.getTime()));
  }

  const filas: FilaDelPanel[] = entradas.map((e) => {
    const acuse = e.wamid ? acuses.get(e.wamid) : undefined;
    return {
      ...e,
      entrega: acuse?.estado ?? (e.wamid ? 'sent' : null),
      falloDeEntrega: acuse?.estado === 'failed' ? motivoDelFallo(acuse.errores) : null,
      respondio: Boolean(e.enviadoEn && (ultimaRespuesta.get(e.telefono) ?? 0) > new Date(e.enviadoEn).getTime()),
    };
  });

  const cuenta = (f: (x: FilaDelPanel) => boolean) => filas.filter(f).length;
  const dia = toZonedDateKey(ahora, env.CLINIC_TIMEZONE);
  const pendientes = cuenta((x) => x.estado === 'pendiente');
  const hora = getZonedParts(ahora, env.CLINIC_TIMEZONE).hour;

  return {
    config,
    hoy: { fecha: dia, enviados: await enviadosEl(dia) },
    /* Cuántos días faltan al ritmo elegido, para que se vea cuándo termina. */
    diasQueFaltan: config.porDia ? Math.ceil(pendientes / config.porDia) : null,
    /* La tarea corre a las 9 de la mañana: antes de esa hora, la de hoy todavía no salió. */
    laDeHoyYaCorrio: hora >= 9,
    conteo: {
      total: filas.length,
      pendientes,
      enviados: cuenta((x) => Boolean(x.enviadoEn)),
      entregados: cuenta((x) => x.entrega === 'delivered' || x.entrega === 'read'),
      leidos: cuenta((x) => x.entrega === 'read'),
      respondieron: cuenta((x) => x.respondio),
      noEscribir: cuenta((x) => x.estado === 'no-escribir'),
      fallidos: cuenta((x) => x.estado === 'fallido' || x.entrega === 'failed'),
      omitidos: cuenta((x) => x.estado === 'omitido'),
    },
    filas,
  };
}

/** Vuelve a poner en la cola a uno omitido o fallido (por ejemplo, tras corregir su número). */
export async function volverAEncolar(telefono: string): Promise<boolean> {
  const e = await leerEntrada(telefono);
  if (!e || e.estado === 'no-escribir' || e.estado === 'enviado') return false;
  await guardarEntrada({ ...e, estado: 'pendiente', intentos: 0, motivo: undefined });
  return true;
}
