/**
 * LAS TRES COSAS QUE FALLARON EN LA CONVERSACIÓN DEL PANEL.
 *
 *   A) El texto pegado y contradictorio del paso 3
 *      («…quieres mover.Reagendado a…», sin espacio).
 *   B) Por qué vuelve a pedir que se señale la cita (paso 7).
 *   C) El paso 1: se pidió una LISTA de pacientes y se abrió una pantalla.
 *
 * Groq está sustituido por un doble: se le dicta palabra por palabra lo que
 * contesta en cada vuelta, así que lo que se mide aquí es exclusivamente lo que
 * hace NUESTRO código con esa respuesta.
 */
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { env } from './dobles/env.ts';
import { responder } from '../src/server/modules/bot/cerebro.service.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import {
  conUnaSolaPregunta,
  sinFrasesRepetidas,
} from '../src/server/modules/bot/tono.ts';
import { sinRepetir } from '../src/server/modules/asistente/lenguaje.ts';
import {
  herramientasDelPanel,
} from '../src/server/modules/panel/herramientas.ts';
import { rutaDeLaAccion } from '../src/lib/accionDelAsistente.ts';

/* ── Aserciones ───────────────────────────────────────────────────── */

let malos = 0;
let total = 0;
const fallos: string[] = [];

function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `| ${extra}` : '');
  if (!cond) {
    malos += 1;
    fallos.push(`${texto}${extra ? ` — ${extra}` : ''}`);
  }
}

/* ── El doble de Groq ─────────────────────────────────────────────── */

env.GROQ_API_KEY = 'gsk_clave_de_prueba_que_no_existe';
env.GROQ_MODEL = 'openai/gpt-oss-120b';
(env as Record<string, unknown>).AI_AGENT_ENABLED = true;
(env as Record<string, unknown>).AI_TOPE_DIARIO = 0;
(env as Record<string, unknown>).AI_TOPE_MENSUAL = 0;

type Mensaje = {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id?: string; type: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
};
type Cuerpo = { messages: Mensaje[]; tools?: Array<{ function: { name: string } }>; tool_choice?: string };

const vistas: Array<{ cuerpo: Cuerpo }> = [];
type Responder = (opciones?: RequestInit) => Response | Promise<Response>;

let cola: Responder[] = [];
const porDefecto: Responder = () => respuesta({ content: 'Listo.' });

function guion(...rs: Responder[]) {
  cola = [...rs];
  vistas.length = 0;
}

function respuesta(mensaje: Record<string, unknown>, estado = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: mensaje }] }), {
    status: estado,
    headers: { 'content-type': 'application/json' },
  });
}

const diceTexto =
  (t: string | null): Responder =>
  () =>
    respuesta({ content: t });

const pide =
  (nombre: string, args: unknown, id = 'call_1', txt: string | null = null): Responder =>
  () =>
    respuesta({
      content: txt,
      tool_calls: [
        {
          id,
          type: 'function',
          function: { name: nombre, arguments: JSON.stringify(args) },
        },
      ],
    });

const pideVarias =
  (llamadas: Array<{ nombre: string; args: unknown; id: string }>, txt: string | null = null): Responder =>
  () =>
    respuesta({
      content: txt,
      tool_calls: llamadas.map((l) => ({
        id: l.id,
        type: 'function',
        function: { name: l.nombre, arguments: JSON.stringify(l.args) },
      })),
    });

const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (!url.includes('api.groq.com')) return fetchDeVerdad(entrada as never, opciones);
  vistas.push({ cuerpo: JSON.parse(String(opciones?.body ?? '{}')) as Cuerpo });
  const siguiente = cola.length ? (cola.shift() as Responder) : porDefecto;
  return siguiente(opciones);
}) as typeof fetch;

/* ── Utilidades ───────────────────────────────────────────────────── */

const limpiarCupo = () =>
  prisma.setting.deleteMany({ where: { key: { startsWith: 'ia_consumo' } } });

const hablarPanel = (texto: string, extra: Record<string, unknown> = {}) =>
  responder({ canal: 'panel', rol: 'RECEPCION', texto, ...extra } as never);

const deHerramienta = (c: Cuerpo) => c.messages.filter((m) => m.role === 'tool');
const delAsistente = (c: Cuerpo) => c.messages.filter((m) => m.role === 'assistant');

/* ── La ficha y sus DOS citas, como en la conversación real ───────── */

await sembrar();
await limpiarCupo();
olvidar();

const servicios = await prisma.service.findMany({});
const valoracion = servicios.find((s) => s.name.includes('Valoración'))!;
const meso = servicios.find((s) => s.name.includes('Mesoterapia'))!;

const TEL = '573001112233';

await prisma.patient.deleteMany({ where: { phone: { in: [TEL, '573009998877'] } } });
const dorado = await prisma.patient.create({
  data: {
    fullName: 'dorado horacio baluna ramón',
    documentId: '1085312187',
    phone: TEL,
    publicToken: `tok-pub-${Math.random().toString(36).slice(2, 10)}`,
  },
});

/** Dos citas próximas, como las dos que tenía Dorado: una el día +4 y otra el +8. */
async function dosCitas() {
  await prisma.appointment.deleteMany({});
  const hacer = async (dias: number, hora: number, servicioId: string, min: number) => {
    const d = new Date(Date.now() + dias * 24 * 60 * 60_000);
    d.setUTCHours(hora, 0, 0, 0);
    return prisma.appointment.create({
      data: {
        serviceId: servicioId,
        patientId: dorado.id,
        contactName: dorado.fullName,
        contactPhone: TEL,
        startsAt: d,
        endsAt: new Date(d.getTime() + min * 60_000),
        status: 'PENDIENTE',
        manageToken: `tok-${Math.random().toString(36).slice(2, 12)}`,
        source: 'TELEFONO',
      },
    });
  };
  const a = await hacer(4, 21, valoracion.id, valoracion.durationMin); // 4:00 p. m. Bogotá
  const b = await hacer(8, 17, meso.id, meso.durationMin); // 12:00 p. m. Bogotá
  return { a, b };
}

const { a: citaMartes, b: citaSabado } = await dosCitas();
/*
 * El JUEVES al que se mueve, porque así lo dice el texto («para el jueves»):
 * el primero desde dentro de 9 días, después de las dos citas. Antes era
 * «dentro de 6 días» —el día que tocara— y la prueba fallaba los miércoles: la
 * cita de +8 caía en jueves y «para el jueves» la escogía. Eso destapó un
 * error de verdad (el destino tomado como cuál), arreglado en `sinElDestino`.
 */
const nuevaFecha = (() => {
  for (let dias = 9; dias < 16; dias += 1) {
    const d = new Date(Date.now() + dias * 24 * 60 * 60_000);
    if (d.getUTCDay() === 4) return d.toISOString().slice(0, 10);
  }
  throw new Error('sin jueves');
})();

/**
 * Un día laborable de aquí a dos semanas —08–18 con pausa 12–14—, y JUEVES,
 * porque el texto de la prueba dice «para el jueves 15»: el destino tiene que
 * ser el que dice el texto, como lo pondría el modelo (ver `nuevaFecha`).
 */
const LABORABLE = (() => {
  for (let dias = 10; dias < 25; dias += 1) {
    const d = new Date(Date.now() + dias * 24 * 60 * 60_000);
    if (d.getUTCDay() === 4) return d.toISOString().slice(0, 10);
  }
  throw new Error('sin laborable');
})();

console.log('\nficha =', dorado.fullName, '| citas =', citaMartes.id, citaSabado.id, '\n');

/* ════════════════════════════════════════════════════════════════════
 * A) EL TEXTO PEGADO Y CONTRADICTORIO DEL PASO 3
 * ════════════════════════════════════════════════════════════════════ */

console.log('A) EL TEXTO PEGADO DEL PASO 3');

const FRASE_1 = 'Indícame cuál de las dos citas de Dorado quieres mover.';
const FRASE_2 = 'Reagendado a jueves 15 de octubre a las 12:00 p. m. la cita del sábado 17.';
const PEGADO = `${FRASE_1}${FRASE_2}`;

{
  console.log('  A1) NUESTRO código NO pega el texto de una vuelta con el de la siguiente');
  /*
   * Vuelta 0: el modelo escribe la primera frase Y pide la herramienta.
   * Vuelta 1: el modelo escribe la segunda frase y ya no pide nada.
   * Si el bucle de `conversar()` acumulara textos, la salida llevaría las dos.
   */
  guion(
    pide(
      'reagendar_cita',
      { q: 'dorado baluna', fecha: nuevaFecha, hora: '12:00' },
      'r1',
      FRASE_1,
    ),
    diceTexto(FRASE_2),
  );
  const s = await hablarPanel('quiero reagendar una cita de dorado baluna para el jueves') // sin decir cuál: desde que el texto elige la cita, «del sábado» ya no daría lista;

  ok(s.respuesta === FRASE_2, 'solo sale el texto de la ÚLTIMA vuelta', JSON.stringify(s.respuesta));
  ok(
    !s.respuesta.includes(FRASE_1),
    'la frase de la vuelta anterior NO aparece en lo que lee el mostrador',
  );
  /*
   * Y sin embargo esa frase sí existe: viaja de vuelta al modelo como su propio
   * turno, que es lo único que `conversar()` hace con ella (cerebro.service.ts:728).
   */
  const suTurno = delAsistente(vistas[1].cuerpo).find((m) => m.tool_calls?.length);
  ok(
    suTurno?.content === FRASE_1,
    'pero sí se le devuelve al modelo dentro de su turno, pegada a la llamada',
    JSON.stringify(suTurno?.content),
  );
  ok(
    String(deHerramienta(vistas[1].cuerpo)[0]?.content).includes('enseñando la lista'),
    'y junto al resultado que dice que todavía hay que elegir',
  );
}

{
  console.log('  A2) el modelo lo manda PEGADO en una sola respuesta y sale TAL CUAL');
  guion(diceTexto(PEGADO));
  const s = await hablarPanel('quiero reagendar la cita del sabado 17 para el jueves 15');
  ok(s.respuesta === PEGADO, 'byte por byte lo que dijo el modelo', JSON.stringify(s.respuesta));
  ok(
    /mover\.Reagendado/.test(s.respuesta),
    'el punto sigue sin espacio detrás: nada partió la frase',
  );
  ok(
    s.escalar === false,
    'y no se avisa a nadie de que el bot afirmó un cambio que no hizo',
    `escalar=${s.escalar}`,
  );
}

{
  console.log('  A3) ARREGLADO: FIN_DE_FRASE ya no exige un espacio detrás del «?»');
  /*
   * Lo que esta parte documentaba: `enFrases` —el partidor que usan las tres
   * funciones de tono.ts— pedía un espacio detrás del cierre, así que las
   * preguntas pegadas («¿Qué día?¿A qué hora?») llegaban como UNA sola frase y
   * los tres filtros devolvían el texto intacto. Ahora el partidor tiene una
   * segunda alternativa sin espacio, permitida solo detrás de «?», «!» y los
   * puntos suspensivos: con el punto partiría «p. m.» y los decimales.
   */
  const repetidaConEspacio = '¿Qué día lo quieres? ¿Qué día lo quieres?';
  const repetidaPegada = '¿Qué día lo quieres?¿Qué día lo quieres?';
  ok(
    sinFrasesRepetidas(repetidaConEspacio) === '¿Qué día lo quieres?',
    'con espacio, sinFrasesRepetidas quita la repetida',
    JSON.stringify(sinFrasesRepetidas(repetidaConEspacio)),
  );
  ok(
    sinFrasesRepetidas(repetidaPegada) === '¿Qué día lo quieres?',
    'y SIN espacio también la quita',
    JSON.stringify(sinFrasesRepetidas(repetidaPegada)),
  );

  /*
   * Y esto es la captura de producción que está COPIADA en el comentario de
   * cerebro.service.ts:969 — sin espacios, tal como salió. La prueba que la
   * vigila (t-bot-cerebro, 13c) le puso los espacios.
   */
  const captura =
    '¿Qué día y a qué hora lo agendamos?¿Cuál es el motivo de la cita?¿Qué día lo quieres?' +
    '¿A qué hora?¿Y el motivo de la cita? Necesito el día, la hora y el motivo para crear la cita.';
  const podada = conUnaSolaPregunta(sinFrasesRepetidas(captura));
  ok(
    (podada.match(/\?/g) ?? []).length === 1,
    'la captura real (sin espacios) queda con UNA sola pregunta',
    `quedaron ${(podada.match(/\?/g) ?? []).length}`,
  );
  const conEspacios = captura.replace(/\?(?=[¿A-ZÁÉÍÓÚÑ])/g, '? ');
  const podada2 = conUnaSolaPregunta(sinFrasesRepetidas(conEspacios));
  ok(
    (podada2.match(/\?/g) ?? []).length < 5,
    'y con los espacios puestos se poda igual: las dos variantes están cubiertas',
    `quedaron ${(podada2.match(/\?/g) ?? []).length}`,
  );

  /* El motor viejo del panel sí partía detrás de cualquier punto. */
  ok(
    sinRepetir(PEGADO).includes('mover. Reagendado'),
    'el `sinRepetir` del motor viejo sí habría metido el espacio',
    JSON.stringify(sinRepetir(PEGADO)),
  );
}

{
  console.log('  A4) de dónde saca el modelo las DOS afirmaciones en una sola vuelta');
  /*
   * Dos llamadas en el MISMO turno, que es lo que hacen estos modelos: una sin
   * `cual` (no sabe cuál es → acción «elegir_cita») y otra con la pista y
   * «confirmado: si» (sí la encuentra → la mueve de verdad). Al modelo le llegan
   * los dos resultados juntos: «dile que elija» y «LISTO: quedó movida».
   */
  await dosCitas();
  guion(
    pideVarias([
      { nombre: 'reagendar_cita', args: { q: 'dorado baluna', fecha: nuevaFecha, hora: '12:00' }, id: 'x1' },
      {
        nombre: 'reagendar_cita',
        args: {
          q: 'dorado baluna',
          cual: 'mesoterapia',
          fecha: nuevaFecha,
          hora: '12:00',
          confirmado: 'si',
        },
        id: 'x2',
      },
    ]),
    diceTexto(PEGADO),
  );
  const s = await hablarPanel('quiero reagendar una cita de dorado baluna para el jueves 15');
  const dichos = deHerramienta(vistas[1].cuerpo).map((m) => String(m.content));
  ok(
    dichos.some((d) => d.includes('enseñando la lista')),
    'al modelo le llega «todavía hay que elegir»',
  );
  /*
   * ARREGLADO. La segunda llamada traía «confirmado: si» puesto por el MODELO:
   * la persona había escrito «quiero reagendar…», que no es un sí. Antes eso
   * bastaba para mover la cita; ahora el servidor se niega y se lo dice.
   */
  ok(
    dichos.some((d) => d.includes('NO lo he hecho')),
    'y la OTRA llamada se rechaza: el «confirmado» lo puso el modelo, no la persona',
    dichos.map((d) => d.slice(0, 50)).join(' || '),
  );
  ok(
    (s.accion as Record<string, unknown>)?.type === 'elegir_cita',
    'la acción que gana es la de elegir: los botones salen debajo del texto',
    JSON.stringify((s.accion as Record<string, unknown>)?.type),
  );
  ok(s.respuesta === PEGADO, 'y el texto contradictorio se envía entero', JSON.stringify(s.respuesta));
}

{
  console.log('  A5) con una hora libre, la segunda llamada TAMPOCO mueve la cita sin un sí de la persona');
  await dosCitas();
  const antes = await prisma.appointment.findMany({ orderBy: { startsAt: 'asc' } });
  guion(
    pideVarias([
      { nombre: 'reagendar_cita', args: { q: 'dorado baluna', fecha: LABORABLE, hora: '15:00' }, id: 'y1' },
      {
        nombre: 'reagendar_cita',
        args: {
          q: 'dorado baluna',
          cual: 'mesoterapia',
          fecha: LABORABLE,
          hora: '15:00',
          confirmado: 'si',
        },
        id: 'y2',
      },
    ]),
    diceTexto(PEGADO),
  );
  const s = await hablarPanel('quiero reagendar una cita de dorado baluna para el jueves 15');
  const despues = await prisma.appointment.findUnique({ where: { id: antes[1].id } });
  /*
   * ARREGLADO: esto era el fallo gordo de esta conversación. Con la hora libre,
   * la cita se movía mientras la pantalla seguía preguntando cuál mover. Ahora
   * no se mueve nada hasta que la persona diga que sí de su puño y letra.
   */
  ok(
    despues!.startsAt.getTime() === antes[1].startsAt.getTime(),
    'la cita NO se movió: nadie dijo que sí, solo el modelo',
    `${antes[1].startsAt.toISOString()} → ${despues!.startsAt.toISOString()}`,
  );
  ok(
    (s.accion as Record<string, unknown>)?.type === 'elegir_cita',
    'y aun así salen los botones para elegir una cita que ya está movida',
    JSON.stringify((s.accion as Record<string, unknown>)?.type),
  );
}

/* ════════════════════════════════════════════════════════════════════
 * B) POR QUÉ VUELVE A PEDIR QUE SE SEÑALE (PASO 7)
 * ════════════════════════════════════════════════════════════════════ */

console.log('\nB) EL BOTÓN SEÑALADO SOLO VALE PARA UN MENSAJE');

{
  await dosCitas();
  const citas = await prisma.appointment.findMany({ orderBy: { startsAt: 'asc' } });
  const laSegunda = citas[1];

  console.log('  B1) primera llamada CON ctx.citaElegida: la cita ya está resuelta');
  guion(
    pide('reagendar_cita', { q: 'dorado baluna', fecha: nuevaFecha, hora: '12:00' }, 'b1'),
    diceTexto('¿A qué hora la pasamos el jueves 15?'),
  );
  const conId = await hablarPanel('Esa: la del sábado 17', {
    pacienteElegido: dorado.id,
    citaElegida: laSegunda.id,
  });
  const dichoConId = String(deHerramienta(vistas[1].cuerpo)[0]?.content ?? '');
  ok(
    conId.accion === undefined,
    'no se pide elegir nada: con el id no hay duda',
    JSON.stringify(conId.accion),
  );
  ok(
    dichoConId.includes('La cita que se movería'),
    'la herramienta llega hasta leer la cita en voz alta',
    dichoConId.slice(0, 90),
  );

  console.log('  B2) el mensaje SIGUIENTE, sin citaElegida: vuelve a empezar de cero');
  guion(
    pide('reagendar_cita', { q: 'dorado baluna', fecha: nuevaFecha, hora: '17:30' }, 'b2'),
    diceTexto('Por favor, selecciona cuál de las citas de Dorado Horacio quieres mover.'),
  );
  const sinId = await hablarPanel('5:30 me sirve');
  const accion = (sinId.accion ?? {}) as Record<string, unknown>;
  ok(
    accion.type === 'elegir_cita',
    'el servidor devuelve OTRA VEZ la acción «elegir_cita» (paso 7, literal)',
    JSON.stringify(accion.type),
  );
  ok(
    Array.isArray(accion.opciones) && (accion.opciones as unknown[]).length === 2,
    'con las dos citas de siempre dentro',
    JSON.stringify((accion.opciones as unknown[])?.length),
  );
  ok(
    String(deHerramienta(vistas[1].cuerpo)[0]?.content ?? '').includes('no sé cuál es'),
    'y al modelo se le dice que no sabe de qué cita se habla',
  );

  console.log('  B3) y ni el historial lo salva: el id no está escrito en ningún turno');
  guion(
    pide('reagendar_cita', { q: 'dorado baluna', fecha: nuevaFecha, hora: '17:30' }, 'b3'),
    diceTexto('Selecciona cuál de las citas quieres mover.'),
  );
  const conHistorial = await hablarPanel('5:30 me sirve', {
    historial: [
      { de: 'persona', texto: 'quiero reagendar la cita del sabado 17 para el jueves 15' },
      { de: 'bot', texto: 'Dorado Horacio Baluna Ramón tiene 2 citas próximas. ¿Cuál?' },
      { de: 'persona', texto: 'Esa: la del sábado 17' },
      { de: 'bot', texto: '¿A qué hora la pasamos el jueves 15?' },
    ],
  });
  ok(
    (conHistorial.accion as Record<string, unknown>)?.type === 'elegir_cita',
    'con el historial entero delante, sigue pidiendo que se señale',
    JSON.stringify((conHistorial.accion as Record<string, unknown>)?.type),
  );
  const prompt = JSON.stringify(vistas[0].cuerpo.messages);
  ok(
    !prompt.includes(laSegunda.id),
    'porque el id de la cita señalada no viaja en ningún mensaje de la conversación',
  );
}

/* ════════════════════════════════════════════════════════════════════
 * C) EL PASO 1: SE PIDIÓ UNA LISTA Y SE ABRIÓ UNA PANTALLA
 * ════════════════════════════════════════════════════════════════════ */

console.log('\nC) «QUÉ PACIENTES HAY CON EL NOMBRE DORADO BALUNA»');

{
  console.log('  C1) la herramienta que el modelo tiene para un nombre ABRE pantalla');
  guion(
    pide('buscar_paciente', { q: 'dorado baluna' }, 'c1'),
    diceTexto('Se abrió la ficha del paciente Dorado Baluna.'),
  );
  const s = await hablarPanel('que pacientes hay con el nombre dorado baluna');
  const accion = (s.accion ?? {}) as Record<string, unknown>;
  ok(accion.type === 'buscar_paciente', 'sale una acción de navegación', JSON.stringify(accion.type));
  ok(
    rutaDeLaAccion(accion as never) === '/admin/pacientes?q=dorado+baluna',
    'que lleva a la pantalla de pacientes filtrada',
    String(rutaDeLaAccion(accion as never)),
  );
  const dicho = String(deHerramienta(vistas[1].cuerpo)[0]?.content ?? '');
  ok(
    dicho.includes('La pantalla se abre sola'),
    'y lo que se le cuenta al modelo es que se abrió una pantalla, no cuántos hay',
    dicho.slice(0, 95),
  );
  ok(!/\b\d+\b/.test(dicho.replace(/[^\d ]/g, '')), 'sin ningún número de fichas dentro');
}

{
  console.log('  C2) NINGUNA herramienta del panel contesta «hay N pacientes» sin abrir nada');
  const todas = herramientasDelPanel('ADMIN');
  const nombres = todas.map((h) => h.name);
  console.log('      herramientas:', nombres.join(', '));

  /* Las que responden con datos: las que no llevan acción. Se prueban todas. */
  const soloDatos: string[] = [];
  for (const h of todas) {
    if (h.name === 'movimiento_inventario') continue; // escribe; no se ejecuta aquí
    const r = await h
      .ejecutar({ q: 'dorado baluna', fecha: '2026-10-09', pantalla: 'pacientes' } as never, {
        canal: 'panel',
        rol: 'ADMIN',
      } as never)
      .catch(() => ({ paraElModelo: '', accion: { type: 'x' } }));
    if (!(r as { accion?: unknown }).accion) soloDatos.push(h.name);
  }
  console.log('      sin abrir pantalla:', soloDatos.join(', '));
  // Las de promociones también contestan sin abrir pantalla, pero no hablan de pacientes.
  const deFichas = soloDatos.filter((n) => !/descuento/.test(n));
  ok(
    deFichas.length === 2 &&
      deFichas.includes('citas_del_paciente') &&
      deFichas.includes('agenda_del_dia'),
    'las únicas dos que contestan con datos son de CITAS, no de pacientes',
    soloDatos.join(', '),
  );
  ok(
    !nombres.some((n) => /^(pacientes|cuantos|fichas)/.test(n)),
    'no hay ninguna herramienta que liste o cuente fichas',
  );
  const descripcionDeBuscar = todas.find((h) => h.name === 'buscar_paciente')?.description ?? '';
  ok(
    /abre su ficha/.test(descripcionDeBuscar),
    'y la descripción de «buscar_paciente» le promete al modelo que ABRE SU FICHA',
    descripcionDeBuscar.slice(0, 80),
  );
}

{
  console.log('  C3) el único sitio donde se cuentan fichas está dentro de «citas_del_paciente»');
  await prisma.patient.deleteMany({ where: { phone: '573009998877' } });
  await prisma.patient.create({
    data: {
      fullName: 'dorado fanny baluna dorecia',
      documentId: '1085399999',
      phone: '573009998877',
      publicToken: `tok-pub-${Math.random().toString(36).slice(2, 10)}`,
    },
  });
  const herramienta = herramientasDelPanel('ADMIN').find((h) => h.name === 'citas_del_paciente')!;
  const r = await herramienta.ejecutar({ q: 'dorado baluna' } as never, {
    canal: 'panel',
    rol: 'ADMIN',
  } as never);
  console.log('      →', r.paraElModelo);
  ok(
    /Hay 2 fichas/.test(r.paraElModelo),
    'ahí sí sale el número, pero como desvío para desambiguar citas',
    r.paraElModelo.slice(0, 70),
  );
  ok(!r.accion, 'eso sí: sin abrir pantalla');
}

/* ── Cierre ───────────────────────────────────────────────────────── */

await prisma.appointment.deleteMany({});
await prisma.patient.deleteMany({ where: { phone: { in: [TEL, '573009998877'] } } });
await limpiarCupo();
globalThis.fetch = fetchDeVerdad;

console.log(`\n══ ${total} aserciones, ${malos} FALLOS ══`);
if (malos) {
  console.log('\nFALLOS:');
  for (const f of fallos) console.log('  -', f);
}
await prisma.$disconnect();
process.exit(malos ? 1 : 0);
