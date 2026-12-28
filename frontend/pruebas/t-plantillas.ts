import jwt from 'jsonwebtoken';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import {
  CLASE_DEL_PANEL,
  comoSeLlamaElEstado,
  destinoDeConversacion,
  esCitaVigente,
} from '../src/lib/conversacionWhatsapp.ts';
import {
  fechaEnPalabras,
  fechaLargaEnEspanol,
  horaEnPalabras,
  primerNombre,
  textoReagendamientoCita,
} from '../src/lib/mensajesCita.ts';
import {
  HUECO_CUANDO,
  HUECO_HORA,
  HUECO_NOMBRE,
  HUECO_TRATAMIENTO,
  huecosQueFaltan,
  textoParaElPanel,
} from '../src/lib/mensajesDelPanel.ts';
import {
  CLAVES_DE_PLANTILLA,
  PLANTILLAS,
} from '../src/lib/plantillasWhatsapp.ts';
import { buildRescheduleText } from '../src/server/services/whatsapp.ts';
import { formatLongEs } from '../src/server/lib/datetime.ts';
import { POST as mandarPlantilla } from '../src/app/api/whatsapp/conversaciones/[telefono]/plantilla/route.ts';
import { POST as contestarTexto } from '../src/app/api/whatsapp/conversaciones/[telefono]/route.ts';
import { NextRequest } from 'next/server';

/*
 * El reloj se pone el JUEVES 10 de septiembre: la cita de prueba es el viernes
 * 11, y el recordatorio solo se manda para citas de MAÑANA (dice «tu cita de
 * mañana»). Sin esto la prueba dependería del día en que se corre.
 */
{
  const DESFASE = new Date('2026-09-10T17:00:00.000Z').getTime() - Date.now();
  const Real = Date;
  class Reloj extends Real {
    constructor(...a: unknown[]) {
      if (a.length === 0) super(Real.now() + DESFASE);
      else super(...(a as [string]));
    }
    static now() {
      return Real.now() + DESFASE;
    }
  }
  globalThis.Date = Reloj as DateConstructor;
}

/**
 * Las plantillas aprobadas desde el panel, y los textos de los botones rápidos.
 *
 * Todo pasa por las RUTAS DE VERDAD y contra la base de VERDAD. Lo único doblado
 * es `fetch`, para no llamar a Meta, y la configuración.
 *
 * Lo que de verdad se vigila aquí son tres cosas que, si se rompen, se rompen en
 * silencio y lo descubre el paciente:
 *
 *  · que la plantilla SÍ se pueda mandar con la ventana de 24 h cerrada, que es
 *    el único caso para el que existe esta ruta;
 *  · que las tres variables vayan en el orden con que están dadas de alta en Meta
 *    —cambiarlo no da ningún error: le llega al paciente un mensaje diciendo que
 *    su tratamiento se llama «Pilar»—;
 *  · que el destino se resuelva IGUAL que en el POST de texto (teléfono por `to`,
 *    BSUID por `recipient`), porque las dos funciones que lo calculan están
 *    duplicadas mientras no se pueda tocar la otra ruta.
 */

let malos = 0;
let total = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) {
    malos += 1;
    fallos.push(texto + (extra ? ` — ${extra}` : ''));
  }
}

/* ── Entorno ────────────────────────────────────────────────────────── */

env.WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.WHATSAPP_API_VERSION = 'v26.0';
env.JWT_SECRET = 'prueba';
env.JWT_EXPIRES_IN = '7d';
env.WHATSAPP_TEMPLATE_CONFIRMATION = 'confirmacion_cita';
env.WHATSAPP_TEMPLATE_REMINDER = 'recordatorio_cita';
env.WHATSAPP_TEMPLATE_RESCHEDULE = 'cita_reprogramada';

const TELEFONO = '573001112233';
const BSUID = 'CO.1145287538227545';
const NUESTRO_NUMERO = '1317116364824953';
const ZONA = 'America/Bogota';

const HORA = 60 * 60_000;

let enviados: Array<{ url: string; cuerpo: Record<string, unknown> }> = [];
let respuestaDeMeta: () => Response = () =>
  new Response(JSON.stringify({ messages: [{ id: 'wamid.PLANTILLA' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  enviados.push({ url: String(url), cuerpo: JSON.parse(String(init?.body ?? '{}')) });
  return respuestaDeMeta();
}) as typeof fetch;

ponerWhatsappConfigurado(true);

/* ── Sesión ─────────────────────────────────────────────────────────── */

const usuario = await prisma.user.upsert({
  where: { email: 'recepcion.plantillas@prueba.co' },
  update: { fullName: 'Paredes Recepción' },
  create: {
    email: 'recepcion.plantillas@prueba.co',
    passwordHash: 'x',
    fullName: 'Paredes Recepción',
    role: 'RECEPCION',
  },
});

const TOKEN = jwt.sign(
  { sub: usuario.id, email: usuario.email, role: usuario.role, fullName: usuario.fullName },
  'prueba',
  { expiresIn: '7d' },
);

function pedir(
  clave: string,
  cola: string,
  { cuerpo, conSesion = true }: { cuerpo?: unknown; conSesion?: boolean } = {},
) {
  return new NextRequest(
    `https://clinilaser.vercel.app/api/whatsapp/conversaciones/${encodeURIComponent(clave)}${cola}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(conSesion ? { authorization: `Bearer ${TOKEN}` } : {}),
      },
      ...(cuerpo !== undefined ? { body: JSON.stringify(cuerpo) } : {}),
    },
  );
}

async function mandar(
  clave: string,
  cuerpo: unknown,
  opciones?: { conSesion?: boolean },
) {
  const r = await mandarPlantilla(
    pedir(clave, '/plantilla', { cuerpo, ...opciones }) as never,
    { params: { telefono: clave } } as never,
  );
  return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
}

async function mandarTexto(clave: string, texto: string) {
  const r = await contestarTexto(
    pedir(clave, '', { cuerpo: { texto } }) as never,
    { params: { telefono: clave } } as never,
  );
  return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
}

/* ── Semilla ────────────────────────────────────────────────────────── */

/** El tratamiento y la cita que van a rellenar las variables. */
const servicio = await prisma.service.upsert({
  where: { slug: 'mesoterapia-capilar-prueba' },
  update: { name: 'Mesoterapia capilar' },
  create: {
    slug: 'mesoterapia-capilar-prueba',
    name: 'Mesoterapia capilar',
    shortDesc: 'x',
    description: 'x',
  },
});

/** Una fecha fija: así los textos se pueden comparar carácter por carácter. */
const CUANDO = new Date('2026-09-11T23:30:00.000Z'); // viernes 11 de septiembre, 6:30 pm en Pasto

async function sembrarCita(nombre = 'Pilar Valentín Dorecia') {
  return prisma.appointment.create({
    data: {
      serviceId: servicio.id,
      contactName: nombre,
      contactPhone: TELEFONO,
      startsAt: CUANDO,
      endsAt: new Date(CUANDO.getTime() + HORA),
      manageToken: `tok-${Math.random().toString(36).slice(2)}`,
    },
  });
}

interface Semilla {
  wamid: string;
  clave: string;
  bsuid: string | null;
  texto: string | null;
  haceHoras: number;
  escalado?: boolean;
  citaId?: string | null;
}

async function sembrar(filas: Semilla[]) {
  for (const fila of filas) {
    await prisma.whatsappMessage.create({
      data: {
        wamid: fila.wamid,
        fromPhone: fila.clave,
        fromUserId: fila.bsuid,
        toPhoneId: NUESTRO_NUMERO,
        kind: 'text',
        body: fila.texto,
        profileName: fila.clave === BSUID ? 'Deimar' : 'Pilar Valentín',
        sentAt: new Date(Date.now() - fila.haceHoras * HORA),
        raw: { prueba: true },
        handledAt: new Date(),
        needsHuman: fila.escalado ?? false,
        needsHumanReason: fila.escalado ? 'Pregunta por su cita.' : null,
        appointmentId: fila.citaId ?? null,
      },
    });
  }
}

async function limpiar() {
  await prisma.whatsappMessage.deleteMany({});
  await prisma.appointment.deleteMany({ where: { serviceId: servicio.id } });
  enviados = [];
}

/* ════════════════════════════════════════════════════════════════════
 * 1. Los textos de los botones rápidos
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 1. Los textos que rellenan los botones ───');

const citaParaTexto = {
  paciente: 'Pilar Valentín Dorecia',
  tratamiento: 'Mesoterapia capilar',
  cuando: CUANDO,
};

{
  const texto = textoParaElPanel('confirmacion', citaParaTexto);
  ok(texto.includes('viernes 11 de septiembre a las 6:30 pm'), 'la confirmación lleva el día y la hora en palabras');
  ok(texto.includes('Clinilaser'), 'y firma como firma el centro');
  ok(texto.includes('Carrera 35 # 17-68'), 'y dice la sede completa');
  ok(texto.includes('318 907 9443'), 'y el WhatsApp en grupos de tres');
  ok(huecosQueFaltan(texto).length === 0, 'sin ningún hueco pendiente');
}
{
  const texto = textoParaElPanel('recordatorio', citaParaTexto);
  ok(texto.includes('*6:30pm*'), 'el recordatorio lleva la hora en negrita', texto.slice(0, 40));
  ok(texto.includes('mañana'), 'y dice «mañana», como el automático');
  ok(huecosQueFaltan(texto).length === 0, 'sin huecos');
}
{
  const texto = textoParaElPanel('reagendamiento', citaParaTexto);
  ok(texto.includes('Hola Pilar,'), 'el reagendamiento saluda por el primer nombre', texto.split('\n')[0]);
  ok(texto.includes('Mesoterapia capilar'), 'y nombra el tratamiento');
  ok(
    texto.includes(fechaLargaEnEspanol(CUANDO, ZONA)),
    'y lleva la fecha en el formato del aviso automático',
    fechaLargaEnEspanol(CUANDO, ZONA),
  );
  ok(huecosQueFaltan(texto).length === 0, 'sin huecos');
}

/* Las reglas del bot: ni precios, ni diagnósticos, ni promesas. */
{
  const prohibido =
    /(\$|\bcop\b|\bprecio|\bvale\b|\bcuesta\b|\bdiagn[óo]stic|\bgarantiz|\bresultado garantiz|\bcur(a|ar)\b)/i;
  for (const clave of CLAVES_DE_PLANTILLA) {
    const texto = textoParaElPanel(clave, citaParaTexto);
    ok(!prohibido.test(texto), `el texto de «${clave}» no habla de precios ni promete resultados`);
  }
}

console.log('\n─── 2. Sin cita: plantilla con huecos, y no se puede enviar ───');
{
  const confirmacion = textoParaElPanel('confirmacion', null);
  ok(confirmacion.includes(HUECO_CUANDO), 'la confirmación sin cita deja el hueco del día');
  ok(huecosQueFaltan(confirmacion).includes(HUECO_CUANDO), 'y `huecosQueFaltan` lo encuentra');

  const recordatorio = textoParaElPanel('recordatorio', null);
  ok(recordatorio.includes(HUECO_HORA), 'el recordatorio sin cita deja el hueco de la hora');

  const reagendado = textoParaElPanel('reagendamiento', null);
  ok(reagendado.includes(HUECO_NOMBRE), 'el reagendamiento sin cita deja el hueco del nombre');
  ok(reagendado.includes(HUECO_TRATAMIENTO), 'y el del tratamiento');
  ok(huecosQueFaltan(reagendado).length === 3, 'tres huecos pendientes', String(huecosQueFaltan(reagendado).length));

  ok(huecosQueFaltan('Su cita quedó para el jueves a las 3.').length === 0, 'un texto escrito a mano no tiene huecos');
}

console.log('\n─── 3. El reagendamiento dice LO MISMO que el automático ───');
{
  /*
   * La prueba que sujeta la duplicación consciente: `textoReagendamientoCita` en
   * `src/lib/mensajesCita.ts` tiene que dar exactamente lo mismo que
   * `buildRescheduleText` en `src/server/services/whatsapp.ts`. Si alguien
   * corrige una coma en uno de los dos, esto falla aquí y no en el WhatsApp de un
   * paciente.
   */
  const datos = {
    contactName: 'Pilar Valentín Dorecia',
    contactPhone: TELEFONO,
    serviceName: 'Mesoterapia capilar',
    startsAt: CUANDO,
    manageToken: 'tok-abc',
  };
  const delServidor = buildRescheduleText(datos);
  const delPanel = textoReagendamientoCita({
    nombre: primerNombre(datos.contactName),
    centro: env.CLINIC_NAME,
    tratamiento: datos.serviceName,
    cuando: fechaLargaEnEspanol(CUANDO, env.CLINIC_TIMEZONE),
    enlace: `${env.PUBLIC_WEB_URL}/cita/${datos.manageToken}`,
  });
  ok(delPanel === delServidor, 'el texto compartido es idéntico al del aviso automático', JSON.stringify(delPanel.slice(0, 60)));

  ok(
    fechaLargaEnEspanol(CUANDO, ZONA) === formatLongEs(CUANDO, ZONA),
    'y `fechaLargaEnEspanol` da lo mismo que `formatLongEs`',
    `${fechaLargaEnEspanol(CUANDO, ZONA)} / ${formatLongEs(CUANDO, ZONA)}`,
  );
  ok(
    fechaEnPalabras(CUANDO, ZONA) === 'viernes 11 de septiembre a las 6:30 pm',
    'la fecha en palabras del centro no cambió',
    fechaEnPalabras(CUANDO, ZONA),
  );
  ok(horaEnPalabras(CUANDO, ZONA) === '6:30pm', 'ni la hora sola', horaEnPalabras(CUANDO, ZONA));
}

/* ════════════════════════════════════════════════════════════════════
 * 4. La ruta: las tres plantillas, con la ventana CERRADA
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 4. Con la ventana cerrada, la plantilla SÍ sale ───');
{
  await limpiar();
  const cita = await sembrarCita();
  // 40 horas: la ventana de 24 h está cerrada sin discusión.
  await sembrar([
    { wamid: 'w.cerrada.1', clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 40, escalado: true },
    { wamid: 'w.cerrada.2', clave: TELEFONO, bsuid: null, texto: '¿Y mi cita?', haceHoras: 40, citaId: cita.id },
  ]);

  /* Primero se comprueba que el texto libre SÍ está prohibido ahí. */
  const conTexto = await mandarTexto(TELEFONO, 'Su cita quedó confirmada');
  ok(conTexto.estado === 422, 'el texto libre se rechaza con la ventana cerrada', `HTTP ${conTexto.estado}`);
  ok(enviados.length === 0, 'y no se llama a Meta para el texto libre');

  /* Y que la plantilla no. */
  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' });
  ok(r.estado === 200, 'la plantilla se manda igual con la ventana cerrada', `HTTP ${r.estado}`);
  ok(r.cuerpo.enviado === true, 'y la ruta dice que salió');
  ok(enviados.length === 1, 'una sola llamada a Meta', String(enviados.length));

  const c = enviados[0]?.cuerpo ?? {};
  ok(c.type === 'template', 'el cuerpo es de tipo plantilla', String(c.type));
  const plantilla = c.template as Record<string, unknown>;
  ok(plantilla?.name === 'confirmacion_cita', 'con el nombre que dice la variable de entorno', String(plantilla?.name));
  ok((plantilla?.language as Record<string, string>)?.code === 'es', 'en español', JSON.stringify(plantilla?.language));

  const componentes = plantilla?.components as Array<Record<string, unknown>>;
  const parametros = componentes?.[0]?.parameters as Array<{ type: string; text: string }>;
  ok(parametros?.length === 3, 'con las tres variables', String(parametros?.length));
  ok(parametros?.[0]?.text === 'Pilar', '1ª variable: el primer nombre', String(parametros?.[0]?.text));
  ok(parametros?.[1]?.text === 'Mesoterapia capilar', '2ª variable: el tratamiento', String(parametros?.[1]?.text));
  ok(
    parametros?.[2]?.text === formatLongEs(CUANDO, ZONA),
    '3ª variable: la fecha y la hora, igual que el envío automático',
    String(parametros?.[2]?.text),
  );
  ok(
    parametros?.every((p) => p.type === 'text'),
    'todas declaradas como texto',
  );
  ok(enviados[0]?.url.includes('/v26.0/1317116364824953/messages'), 'contra nuestro número y la versión configurada', enviados[0]?.url);
}

console.log('\n─── 5. Las otras dos plantillas ───');
for (const [clave, esperado] of [
  ['recordatorio', 'recordatorio_cita_usted'],
  ['reagendamiento', 'cita_reprogramada'],
] as const) {
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: `w.${clave}`, clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 40, citaId: cita.id },
  ]);

  const r = await mandar(TELEFONO, { plantilla: clave });
  const nombre = ((enviados[0]?.cuerpo?.template as Record<string, unknown>) ?? {}).name;
  ok(r.estado === 200 && nombre === esperado, `«${clave}» manda la plantilla «${esperado}»`, String(nombre));
  ok(r.cuerpo.plantilla === clave, 'y la respuesta dice cuál fue', String(r.cuerpo.plantilla));
}

console.log('\n─── 6. El destino: teléfono por «to», BSUID por «recipient» ───');
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'w.bsuid.1', clave: BSUID, bsuid: BSUID, texto: 'Hola', haceHoras: 40, citaId: cita.id },
    /* Una entrega sin BSUID, para comprobar que se busca en TODAS las filas. */
    { wamid: 'w.bsuid.2', clave: BSUID, bsuid: null, texto: '¿Me confirma?', haceHoras: 39 },
  ]);

  const r = await mandar(BSUID, { plantilla: 'confirmacion' });
  const c = enviados[0]?.cuerpo ?? {};
  ok(r.estado === 200, 'una conversación sin teléfono también recibe la plantilla', `HTTP ${r.estado}`);
  ok(c.recipient === BSUID, 'el BSUID va en «recipient»', String(c.recipient));
  ok(!('to' in c), 'y NO en «to» (ponerlo ahí falla en Meta)', JSON.stringify(Object.keys(c)));
  ok(c.recipient_type === 'individual', '«recipient_type» sigue siendo individual', String(c.recipient_type));
}
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'w.tel.1', clave: TELEFONO, bsuid: 'CO.999888777', texto: 'Hola', haceHoras: 40, citaId: cita.id },
  ]);

  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' });
  const c = enviados[0]?.cuerpo ?? {};
  ok(r.estado === 200 && c.to === TELEFONO, 'con teléfono manda el teléfono, aunque haya BSUID', String(c.to));
  ok(!('recipient' in c), 'y entonces «recipient» no se manda', JSON.stringify(Object.keys(c)));

  /*
   * Y el criterio es el MISMO que el del POST de texto. Las dos funciones que lo
   * calculan están duplicadas mientras no se pueda tocar la otra ruta, así que
   * esto es lo que impide que se separen: se resuelve el destino con la función
   * compartida y se compara con lo que acabó yendo a Meta.
   */
  const filas = await prisma.whatsappMessage.findMany({
    where: { fromPhone: TELEFONO },
    select: { kind: true, fromUserId: true, toPhoneId: true, sentAt: true },
    orderBy: { sentAt: 'desc' },
  });
  const destino = destinoDeConversacion(TELEFONO, filas);
  ok(destino.telefono === TELEFONO, 'la función compartida resuelve el mismo teléfono', String(destino.telefono));
  ok(destino.bsuid === 'CO.999888777', 'y el mismo BSUID', String(destino.bsuid));
  ok(destino.toPhoneId === NUESTRO_NUMERO, 'y a cuál de nuestros números escribió', destino.toPhoneId);
}

console.log('\n─── 7. La fila de salida queda guardada y la conversación atendida ───');
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'w.guardar.1', clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 40, escalado: true, citaId: cita.id },
    { wamid: 'w.guardar.2', clave: TELEFONO, bsuid: null, texto: '¿Hola?', haceHoras: 39, escalado: true },
  ]);

  const r = await mandar(TELEFONO, { plantilla: 'recordatorio' });
  ok(r.estado === 200 && r.cuerpo.guardado === true, 'la ruta dice que quedó guardado');
  ok(r.cuerpo.atendida === true, 'y que la conversación se marcó');
  ok(r.cuerpo.aviso === null, 'sin ningún aviso de algo a medias', String(r.cuerpo.aviso));
  ok(r.cuerpo.marcados === 2, 'los DOS mensajes escalados se marcan, no solo el último', String(r.cuerpo.marcados));
  ok(r.cuerpo.atendidaPor === 'Paredes Recepción', 'firmada por quien la mandó', String(r.cuerpo.atendidaPor));

  const salida = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.PLANTILLA' } });
  ok(Boolean(salida), 'hay una fila de salida con el wamid que devolvió Meta');
  ok(salida?.kind === CLASE_DEL_PANEL, 'marcada como del panel', String(salida?.kind));
  ok(salida?.body === null, 'con el body en nulo: el paciente no dijo nada');
  ok(Boolean(salida?.replyText?.includes('recordatorio_cita')), 'el replyText dice qué plantilla salió', String(salida?.replyText));
  ok(Boolean(salida?.replyText?.includes('Mesoterapia capilar')), 'y con qué datos', String(salida?.replyText));
  ok(salida?.humanHandledById === usuario.id, 'firmada por el usuario de la sesión');
  ok(salida?.needsHuman === false, 'y no vuelve a pedir una persona');
  ok(salida?.handledAt !== null, 'con handledAt puesto, para que el bot no le conteste a nuestro propio mensaje');
  ok(
    (salida?.raw as Record<string, unknown>)?.origen === 'panel-plantilla',
    'el raw dice que salió de un botón de plantilla',
    JSON.stringify((salida?.raw as Record<string, unknown>)?.origen),
  );
  ok(
    (salida?.raw as Record<string, unknown>)?.plantilla === 'recordatorio_cita',
    'y qué plantilla fue, para poder migrar estas filas después',
  );

  const pendientes = await prisma.whatsappMessage.count({
    where: { fromPhone: TELEFONO, needsHuman: true, humanHandledAt: null },
  });
  ok(pendientes === 0, 'la conversación ya no espera a nadie', String(pendientes));
}

console.log('\n─── 8. Lo que NO se puede mandar ───');
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'w.cerrado.1', clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 40, citaId: cita.id },
  ]);

  const inventada = await mandar(TELEFONO, { plantilla: 'promocion_navidad' });
  ok(inventada.estado === 422, 'una plantilla que no es de las tres se rechaza', `HTTP ${inventada.estado}`);
  ok(enviados.length === 0, 'y no se llama a Meta');

  const vacia = await mandar(TELEFONO, {});
  ok(vacia.estado === 422, 'sin plantilla también se rechaza', `HTTP ${vacia.estado}`);

  const nombreSuelto = await mandar(TELEFONO, { plantilla: 'confirmacion_cita' });
  ok(
    nombreSuelto.estado === 422,
    'ni siquiera el nombre REAL de Meta vale: la lista es de claves nuestras',
    `HTTP ${nombreSuelto.estado}`,
  );
  ok(enviados.length === 0, 'nunca se llamó a Meta en ninguno de los tres');
}

console.log('\n─── 9. Sin sesión ───');
{
  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' }, { conSesion: false });
  ok(r.estado === 401, 'sin token de sesión no se manda nada', `HTTP ${r.estado}`);
  ok(enviados.length === 0, 'y no se llama a Meta');
}

console.log('\n─── 10. Falta la variable de entorno de la plantilla ───');
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'w.sinvar.1', clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 40, citaId: cita.id },
  ]);

  const guardada = env.WHATSAPP_TEMPLATE_RESCHEDULE;
  delete (env as Record<string, unknown>).WHATSAPP_TEMPLATE_RESCHEDULE;

  const r = await mandar(TELEFONO, { plantilla: 'reagendamiento' });
  ok(r.estado === 503, 'se contesta 503 y no un 500', `HTTP ${r.estado}`);
  const mensaje = String(r.cuerpo.message ?? '');
  ok(mensaje.includes('WHATSAPP_TEMPLATE_RESCHEDULE'), 'el error dice QUÉ variable falta', mensaje.slice(0, 80));
  ok(mensaje.includes('Vercel'), 'y DÓNDE se pone');
  ok(mensaje.includes('cita_reprogramada'), 'y cómo se llama la plantilla en Meta');
  ok(enviados.length === 0, 'sin intentar la llamada a Meta');

  const filas = await prisma.whatsappMessage.count({ where: { kind: CLASE_DEL_PANEL } });
  ok(filas === 0, 'y sin guardar nada', String(filas));

  env.WHATSAPP_TEMPLATE_RESCHEDULE = guardada;
}

console.log('\n─── 11. Sin cita asociada no hay aviso que mandar ───');
{
  await limpiar();
  await sembrar([
    { wamid: 'w.sincita.1', clave: TELEFONO, bsuid: null, texto: 'Buenas', haceHoras: 40 },
  ]);

  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' });
  ok(r.estado === 422, 'se rechaza con 422', `HTTP ${r.estado}`);
  ok(
    String(r.cuerpo.message ?? '').includes('no tiene ninguna cita asociada'),
    'y se dice exactamente eso',
    String(r.cuerpo.message).slice(0, 70),
  );
  ok(
    (r.cuerpo.details as Record<string, unknown>)?.sinCita === true,
    'con la pista para que la pantalla apague los botones',
  );
  ok(enviados.length === 0, 'y no se llama a Meta');
}

console.log('\n─── 12. La cita que alguien borró ───');
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'w.borrada.1', clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 40, citaId: cita.id },
  ]);
  await prisma.appointment.delete({ where: { id: cita.id } });

  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' });
  ok(r.estado === 422, 'también 422', `HTTP ${r.estado}`);
  ok(
    String(r.cuerpo.message ?? '').includes('ya no existe'),
    'pero con otro motivo: la cita ya no está',
    String(r.cuerpo.message).slice(0, 70),
  );
}

console.log('\n─── 13. Conversación que no existe ───');
{
  await limpiar();
  const r = await mandar('573009998877', { plantilla: 'confirmacion' });
  ok(r.estado === 404, 'un número que nunca escribió da 404', `HTTP ${r.estado}`);
}

console.log('\n─── 14. Con la ventana ABIERTA también vale ───');
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'w.abierta.1', clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 1, citaId: cita.id },
  ]);

  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' });
  ok(r.estado === 200, 'una plantilla es legal a cualquier hora', `HTTP ${r.estado}`);
}

console.log('\n─── 15. Cuando Meta la rechaza (plantilla en revisión) ───');
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'w.rechazo.1', clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 40, citaId: cita.id },
  ]);

  respuestaDeMeta = () =>
    new Response(
      JSON.stringify({ error: { message: 'Template name does not exist in the translation' } }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );

  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' });
  ok(r.estado === 502, '502 y no 500: el que falló fue Meta', `HTTP ${r.estado}`);
  const mensaje = String(r.cuerpo.message ?? '');
  ok(mensaje.includes('Template name does not exist'), 'el motivo de Meta se devuelve tal cual', mensaje.slice(0, 70));
  ok(mensaje.includes('confirmacion_cita'), 'diciendo qué plantilla era');
  ok(mensaje.includes('revisión'), 'y la pista de dónde mirarlo');

  const filas = await prisma.whatsappMessage.count({ where: { kind: CLASE_DEL_PANEL } });
  ok(filas === 0, 'nada se guardó: la conversación sigue pendiente y a la vista', String(filas));

  respuestaDeMeta = () =>
    new Response(JSON.stringify({ messages: [{ id: 'wamid.PLANTILLA' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
}

console.log('\n─── 16. Sin Cloud API configurada no se culpa a Meta ───');
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'w.sincloud.1', clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 40, citaId: cita.id },
  ]);

  ponerWhatsappConfigurado(false);
  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' });
  ok(r.estado === 503, 'se contesta 503', `HTTP ${r.estado}`);
  ok(String(r.cuerpo.message ?? '').includes('Integraciones'), 'y se dice dónde se arregla');
  ok(enviados.length === 0, 'sin intentar la llamada');
  ponerWhatsappConfigurado(true);
}

console.log('\n─── 17. La clave de la conversación se sigue validando ───');
{
  for (const mala of ['../../etc/passwd', "57300' OR 1=1", 'abc']) {
    const r = await mandar(mala, { plantilla: 'confirmacion' });
    ok(r.estado === 422, `«${mala}» no es una clave válida`, `HTTP ${r.estado}`);
  }
}

console.log('\n─── 18. La lista cerrada y su catálogo ───');
{
  ok(CLAVES_DE_PLANTILLA.length === 3, 'hay exactamente tres plantillas', String(CLAVES_DE_PLANTILLA.length));
  for (const clave of CLAVES_DE_PLANTILLA) {
    const p = PLANTILLAS[clave];
    ok(Boolean(p?.etiqueta && p.explicacion && p.variableDeEntorno && p.nombreEnMeta), `«${clave}» está descrita entera`);
  }
  ok(
    PLANTILLAS.confirmacion.variableDeEntorno === 'WHATSAPP_TEMPLATE_CONFIRMATION' &&
      PLANTILLAS.recordatorio.variableDeEntorno === 'WHATSAPP_TEMPLATE_REMINDER' &&
      PLANTILLAS.reagendamiento.variableDeEntorno === 'WHATSAPP_TEMPLATE_RESCHEDULE',
    'cada una apunta a su variable de entorno',
  );
}

console.log('\n─── 19. La lista dice cuándo escribió LA PERSONA, no cuándo escribimos nosotros ───');
{
  /*
   * Es el campo con el que la bandeja decide el aviso de «Nuevo». Si contara
   * nuestras propias filas, una respuesta escrita desde el otro mostrador marcaría
   * la conversación como si el paciente hubiera escrito.
   */
  await limpiar();
  await sembrar([
    { wamid: 'w.lista.1', clave: TELEFONO, bsuid: null, texto: 'Hola', haceHoras: 5 },
  ]);
  /* Y una fila NUESTRA, dos horas más nueva que la del paciente. */
  await prisma.whatsappMessage.create({
    data: {
      wamid: 'w.lista.panel',
      fromPhone: TELEFONO,
      toPhoneId: NUESTRO_NUMERO,
      kind: CLASE_DEL_PANEL,
      body: null,
      replyText: 'Le confirmamos su cita',
      sentAt: new Date(Date.now() - 3 * HORA),
      raw: { origen: 'panel' },
      handledAt: new Date(),
      needsHuman: false,
    },
  });

  const { GET: listar } = await import(
    '../src/app/api/whatsapp/conversaciones/route.ts'
  );
  const r = await listar(
    new NextRequest('https://clinilaser.vercel.app/api/whatsapp/conversaciones?take=10', {
      headers: { authorization: `Bearer ${TOKEN}` },
    }) as never,
    {} as never,
  );
  const cuerpo = (await r.json()) as { items: Array<Record<string, unknown>> };
  const fila = cuerpo.items.find((i) => i.telefono === TELEFONO);

  ok(Boolean(fila), 'la conversación sale en la lista');
  const ultimoEn = new Date(String(fila?.ultimoEn)).getTime();
  const delPaciente = new Date(String(fila?.ultimoDelPacienteEn)).getTime();
  ok(Number.isFinite(delPaciente), 'la lista devuelve «ultimoDelPacienteEn»', String(fila?.ultimoDelPacienteEn));
  ok(ultimoEn > delPaciente, 'y es ANTERIOR al último movimiento: la fila del panel no cuenta', `${fila?.ultimoEn} vs ${fila?.ultimoDelPacienteEn}`);
  ok(
    Math.abs(delPaciente - (Date.now() - 5 * HORA)) < 60_000,
    'apunta al mensaje del paciente de hace 5 horas',
  );
  ok(fila?.mensajes === 2, 'el total de mensajes sigue contando las dos filas', String(fila?.mensajes));
}

console.log('\n─── 20. Una conversación con solo filas nuestras ───');
{
  await limpiar();
  await prisma.whatsappMessage.create({
    data: {
      wamid: 'w.solopanel',
      fromPhone: TELEFONO,
      toPhoneId: NUESTRO_NUMERO,
      kind: CLASE_DEL_PANEL,
      body: null,
      replyText: 'Buenas',
      sentAt: new Date(),
      raw: { origen: 'panel' },
      handledAt: new Date(),
      needsHuman: false,
    },
  });

  const { GET: listar } = await import(
    '../src/app/api/whatsapp/conversaciones/route.ts'
  );
  const r = await listar(
    new NextRequest('https://clinilaser.vercel.app/api/whatsapp/conversaciones?take=10', {
      headers: { authorization: `Bearer ${TOKEN}` },
    }) as never,
    {} as never,
  );
  const cuerpo = (await r.json()) as { items: Array<Record<string, unknown>> };
  const fila = cuerpo.items.find((i) => i.telefono === TELEFONO);
  ok(fila?.ultimoDelPacienteEn === null, 'sin mensajes entrantes el campo viene nulo, no inventado', String(fila?.ultimoDelPacienteEn));
}

/* ════════════════════════════════════════════════════════════════════
 * N. LA CITA CANCELADA NO SIRVE PARA AVISAR
 *
 * Esto salió de una prueba en producción. La conversación guarda el
 * `appointmentId` de la cita que se agendó desde ella, y el panel la leía por
 * ese id SIN MIRAR EL ESTADO: después de cancelarla, la pantalla seguía
 * diciendo «el bot agendó …» y el botón de confirmación redactaba «le
 * confirmamos su cita» con los datos de una cita que ya no existe.
 *
 * Con una plantilla es peor que con texto libre: no se puede revisar antes de
 * que salga ni retirar después.
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── N. Una cita que ya no está vigente ───');

ok(esCitaVigente('PENDIENTE'), 'PENDIENTE sí está vigente');
ok(esCitaVigente('CONFIRMADA'), 'CONFIRMADA sí está vigente');
ok(!esCitaVigente('CANCELADA'), 'CANCELADA no');
ok(!esCitaVigente('NO_ASISTIO'), 'NO_ASISTIO tampoco');
ok(!esCitaVigente('COMPLETADA'), 'COMPLETADA tampoco: ya pasó');
ok(!esCitaVigente(null), 'sin estado, no se da por vigente');
ok(!esCitaVigente(undefined), 'ni con el campo ausente');

for (const estado of ['CANCELADA', 'NO_ASISTIO', 'COMPLETADA'] as const) {
  await limpiar();
  const cita = await sembrarCita();
  await prisma.appointment.update({ where: { id: cita.id }, data: { status: estado } });
  await sembrar([
    { wamid: `wamid.nv-${estado}`, clave: TELEFONO, bsuid: null, texto: 'hola', haceHoras: 50, citaId: cita.id },
  ]);

  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' });
  ok(r.estado === 422, `con la cita ${estado} la plantilla se rechaza`, String(r.estado));
  ok(
    String(r.cuerpo.message ?? '').includes(comoSeLlamaElEstado(estado)),
    `y el mensaje dice en qué estado está (${comoSeLlamaElEstado(estado)})`,
    String(r.cuerpo.message).slice(0, 90),
  );
  ok(enviados.length === 0, 'y NO se llama a Meta', String(enviados.length));
  const salidas = await prisma.whatsappMessage.count({ where: { kind: CLASE_DEL_PANEL } });
  ok(salidas === 0, 'ni queda ninguna fila de salida');
}

/* Y la contraprueba: con la cita vigente sigue saliendo como siempre. */
{
  await limpiar();
  const cita = await sembrarCita();
  await sembrar([
    { wamid: 'wamid.nv-ok', clave: TELEFONO, bsuid: null, texto: 'hola', haceHoras: 50, citaId: cita.id },
  ]);
  const r = await mandar(TELEFONO, { plantilla: 'confirmacion' });
  ok(r.estado === 200, 'con la cita PENDIENTE la plantilla sí sale', String(r.estado));
  ok(enviados.length === 1, 'y Meta recibe exactamente un envío', String(enviados.length));
}

await limpiar();
ponerWhatsappConfigurado(false);

console.log('\n════════════════════════════════');
console.log(`${total - malos} / ${total} aserciones`);
if (malos) {
  console.log(`${malos} FALLOS`);
  for (const f of fallos) console.log(' ·', f);
} else {
  console.log('TODO BIEN');
}
process.exit(malos ? 1 : 0);
