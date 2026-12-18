import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { env } from './dobles/env.ts';
import { responder } from '../src/server/modules/asistente/agente.service.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';

/**
 * EL ASISTENTE DEL PANEL, sobre el cerebro del bot.
 *
 * La prueba está escrita alrededor de la conversación que tuvo el dueño y que
 * no funcionó: «Reagendar la cita para Dorado» → «¿Qué día y hora?» → «Que citas
 * tiene» → «Busco a «Dorado Baluna».» → «Si» → «Busco a «Dorado Baluna».»…
 *
 * Lo que fallaba no era el intérprete por reglas: era que el motor hacía UNA
 * llamada al modelo y nunca le devolvía el resultado. Sin segunda vuelta, el
 * asistente podía mover la pantalla pero no contestar una pregunta. Así que lo
 * primero que se mide aquí es justo eso: que haya bucle y que de una pregunta
 * salga un DATO.
 *
 * No se gasta ni una llamada real: se reemplaza `globalThis.fetch`.
 */

let malos = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) {
    malos += 1;
    fallos.push(texto + (extra ? ` — ${extra}` : ''));
  }
}
function grave(cond: boolean, texto: string, extra = '') {
  ok(cond, (cond ? '' : '⚠ GRAVE: ') + texto, extra);
}

/* ── El doble del modelo ──────────────────────────────────────────── */

env.GROQ_API_KEY = 'gsk_de_prueba';
env.GROQ_MODEL = 'openai/gpt-oss-120b';
(env as Record<string, unknown>).AI_AGENT_ENABLED = true;
(env as Record<string, unknown>).AI_TOPE_DIARIO = 0;
(env as Record<string, unknown>).AI_TOPE_MENSUAL = 0;
env.ASISTENTE_MOTOR = 'nuevo';

interface Vista {
  cuerpo: { messages: Array<{ role: string; content: string | null }>; tools?: Array<{ function: { name: string } }> };
}
const vistas: Vista[] = [];
type Responder = () => Response;
let cola: Responder[] = [];

function respuesta(mensaje: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ choices: [{ message: mensaje }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
const diceTexto = (t: string | null): Responder => () => respuesta({ content: t });
const pide =
  (nombre: string, args: unknown, txt: string | null = null): Responder =>
  () =>
    respuesta({
      content: txt,
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: nombre, arguments: JSON.stringify(args) } },
      ],
    });

function guion(...rs: Responder[]) {
  cola = [...rs];
  vistas.length = 0;
}

globalThis.fetch = (async (_url: unknown, opciones: unknown) => {
  const init = (opciones ?? {}) as { body?: string };
  vistas.push({ cuerpo: JSON.parse(init.body ?? '{}') });
  const siguiente = cola.shift() ?? diceTexto('Listo.');
  return siguiente();
}) as typeof fetch;

const CONTEXTO = { rol: 'ADMIN', usuario: 'u1' };
const hablar = (mensaje: string, historial: Array<{ role: 'user' | 'assistant'; content: string }> = []) =>
  responder({ message: mensaje, history: historial, pantalla: 'pacientes' } as never, CONTEXTO);

/** Los nombres de las herramientas que se le mandaron al modelo en la vuelta N. */
const herramientasDe = (n: number) => (vistas[n]?.cuerpo.tools ?? []).map((t) => t.function.name);

async function main() {
  await sembrar();
  olvidar();

  await prisma.appointment.deleteMany({});
  await prisma.patient.deleteMany({ where: { documentId: '1085992187' } });
  const dorado = await prisma.patient.create({
    data: {
      fullName: 'dorado horacio baluna ramón',
      documentId: '1085992187',
      phone: '573007770011',
      active: true,
      publicToken: `pt-${Math.random().toString(36).slice(2, 12)}`,
    },
  });
  const valoracion = await prisma.service.findFirst({ where: { name: { contains: 'Valoraci' } } });
  const cuando = new Date(Date.now() + 72 * 60 * 60_000);
  await prisma.appointment.create({
    data: {
      serviceId: valoracion!.id,
      patientId: dorado.id,
      contactName: dorado.fullName,
      contactPhone: dorado.phone,
      startsAt: cuando,
      endsAt: new Date(cuando.getTime() + 60 * 60_000),
      status: 'PENDIENTE',
      manageToken: `tok-${Math.random().toString(36).slice(2, 12)}`,
      source: 'WEB',
    },
  });

  console.log('\n═══ 1) Hay bucle de herramientas (lo que NO había) ═══');
  {
    guion(
      pide('citas_del_paciente', { q: 'Dorado Baluna' }),
      diceTexto('Dorado tiene una valoración el domingo a las 2:00 p. m.'),
    );
    const r = await hablar('Que citas tiene Dorado baluna');

    grave(vistas.length === 2, 'se llamó DOS veces al modelo: pregunta y respuesta', `${vistas.length}`);
    const resultado = vistas[1]?.cuerpo.messages.find((m) => m.role === 'tool');
    grave(
      resultado !== undefined,
      'la segunda llamada lleva el RESULTADO de la herramienta',
      JSON.stringify(vistas[1]?.cuerpo.messages.map((m) => m.role)),
    );
    grave(
      /baluna/i.test(String(resultado?.content)),
      'y ese resultado trae los datos de verdad, leídos de la base',
      String(resultado?.content).slice(0, 90),
    );
    ok(
      r.reply === 'Dorado tiene una valoración el domingo a las 2:00 p. m.',
      'lo que se le enseña es lo que escribió el modelo, no una frase enlatada',
      r.reply,
    );
    grave(!/^Busco a /.test(r.reply), 'y NUNCA «Busco a «…».»', r.reply);
  }

  console.log('\n═══ 2) La conversación que se quedó en bucle ═══');
  {
    /*
     * «Reagendar la cita para Dorado» → el modelo pide el día y la hora. Antes
     * esto ya funcionaba; lo que fallaba era lo de después.
     */
    guion(diceTexto('¿Para qué día y hora la muevo?'));
    const uno = await hablar('Reagendar la cita para Dorado');
    ok(uno.reply.includes('día'), 'pregunta el día y la hora', uno.reply);
    ok(!uno.action, 'y no mueve ninguna pantalla todavía');

    /*
     * «Que citas tiene» → ahora contesta con el dato. Antes contestaba «Busco a
     * «Dorado Baluna».» y se quedaba ahí para siempre.
     */
    guion(
      pide('citas_del_paciente', { q: 'Dorado' }),
      diceTexto('Tiene una valoración el domingo a las 2:00 p. m. ¿La muevo a otro día?'),
    );
    const dos = await hablar('Que citas tiene', [
      { role: 'user', content: 'Reagendar la cita para Dorado' },
      { role: 'assistant', content: '¿Para qué día y hora la muevo?' },
    ]);
    grave(
      /valoración|2:00/i.test(dos.reply) && !/^Busco a /.test(dos.reply),
      'contesta con la cita, no con «Busco a…»',
      dos.reply,
    );
  }

  console.log('\n═══ 3) Las de siempre siguen moviendo la pantalla ═══');
  {
    guion(pide('navegar', { pantalla: 'caja' }), diceTexto('Te llevo a caja.'));
    const r = await hablar('Llévame a caja');
    ok(r.action?.type === 'navegar', 'la acción viaja al navegador', JSON.stringify(r.action));
    ok(
      (r.action as { pantalla?: string } | undefined)?.pantalla === 'caja',
      'con la pantalla puesta',
      JSON.stringify(r.action),
    );
    ok(r.reply === 'Te llevo a caja.', 'y el texto es el del modelo', r.reply);
  }

  console.log('\n═══ 4) Un formulario relleno NO es un dato guardado ═══');
  {
    guion(
      pide('nueva_cita', { paciente: 'Dorado Baluna', fecha: '2026-10-20', hora: '15:00' }),
      diceTexto('Te dejo el formulario listo.'),
    );
    const r = await hablar('Agéndale una cita a Dorado el 20 a las 3');
    ok(r.action?.type === 'nueva_cita', 'abre el formulario de cita', JSON.stringify(r.action));
    const resultado = vistas[1]?.cuerpo.messages.find((m) => m.role === 'tool');
    grave(
      /nada se ha guardado/i.test(String(resultado?.content)),
      'y al modelo se le dice que todavía no se guardó nada',
      String(resultado?.content).slice(-80),
    );
    const citas = await prisma.appointment.count();
    grave(citas === 1, 'ninguna cita nueva en la base: guardar lo hace la persona', String(citas));
  }

  console.log('\n═══ 5) Lo que el panel SÍ puede decir y el bot no ═══');
  {
    /*
     * El portero de salida del bot bloquea precios y datos clínicos. En el
     * panel no corre: preguntar el precio es el trabajo de quien pregunta.
     */
    guion(diceTexto('La valoración está en 80.000 pesos.'));
    const r = await hablar('cuánto vale la valoración');
    grave(
      /80\.000/.test(r.reply),
      'un precio llega entero al mostrador, sin portero de por medio',
      r.reply,
    );
  }

  console.log('\n═══ 6) El permiso sigue viniendo del rol ═══');
  {
    guion(diceTexto('Hola.'));
    await hablar('hola');
    const todas = herramientasDe(0);
    ok(todas.includes('citas_del_paciente'), 'el asistente tiene la consulta de citas');
    ok(todas.includes('agenda_del_dia'), 'y la de la agenda del día');
    ok(todas.includes('navegar'), 'y las de siempre');
    /*
     * El panel SÍ confirma, cancela y mueve citas: lo pidió el dueño («si tiene
     * que cancelar, cancela»). Lo que se vigila es que no se cuele `agendar`,
     * la del bot, que escribe la cita sola: en el panel se agenda con
     * `nueva_cita`, que abre el formulario con los datos ya puestos para que
     * quien esté en el mostrador lo vea antes de guardar.
     */
    ok(todas.includes('cancelar_cita'), 'y cancela citas');
    ok(todas.includes('reagendar_cita'), 'y las mueve');
    ok(todas.includes('confirmar_cita'), 'y las confirma');
    grave(
      !todas.includes('agendar'),
      'y NO lleva la de agendar del bot: en el panel se agenda con «nueva_cita»',
      todas.join(','),
    );

    guion(diceTexto('Hola.'));
    await responder({ message: 'hola', history: [], pantalla: 'inicio' } as never, {
      rol: 'RECEPCION',
      usuario: 'u2',
    });
    const deRecepcion = herramientasDe(0);
    ok(
      deRecepcion.length > 0 && deRecepcion.length <= todas.length,
      'recepción ve sus herramientas, no más que la administradora',
      `${deRecepcion.length} vs ${todas.length}`,
    );
  }

  console.log('\n═══ 7) Sin IA mandan las reglas, y lo que no entienden se dice ═══');
  {
    (env as Record<string, unknown>).AI_AGENT_ENABLED = false;
    /*
     * ESTE BLOQUE CAMBIÓ DE SENTIDO, y conviene saber qué pedía antes.
     *
     * Pedía que sin modelo el asistente NO devolviera ninguna acción y
     * contestara solo que no hay servicio. La intención era buena —que no
     * suelte una frase enlatada con cara de haber entendido— pero el precio
     * era que el día que se acaba el tope a media tarde el chat del mostrador
     * deja de servir para TODO, incluido llevar a una pantalla, que es lo
     * único que nunca necesitó un modelo. Y pasa: el tope existe para eso.
     *
     * Lo que se conserva es la distinción, que es lo que de verdad importaba:
     * «llévame a caja» lo entiende una lista de palabras sin margen de error, y
     * la pantalla que se abre es la prueba de que entendió. «¿Cuántas citas
     * tuvimos en agosto?» no lo entiende nadie sin modelo, y ahí sí hay que
     * decir que no hay servicio en vez de adivinar.
     */
    const r = await hablar('Llévame a caja');
    ok(
      (r.action as Record<string, unknown> | undefined)?.type === 'navegar',
      'una orden de pantalla sí se atiende sin modelo',
      JSON.stringify(r.action),
    );
    const q = await hablar('¿cuántas citas tuvimos en agosto del año pasado?');
    grave(
      !q.action,
      'lo que las reglas NO entienden no se contesta con una acción inventada',
      JSON.stringify(q.action),
    );
    ok(/no puedo|sin servicio/i.test(q.reply), 'y se dice que no hay servicio', q.reply);
    (env as Record<string, unknown>).AI_AGENT_ENABLED = true;
  }

  console.log('\n═══ 8) La agenda de un día contesta con datos ═══');
  {
    /*
     * El día en la zona DEL CENTRO, no en UTC. Una cita de las 7 de la tarde en
     * Pasto es del día siguiente en UTC, así que `toISOString()` preguntaba por
     * el día equivocado y la prueba fallaba por el huso, no por el código.
     */
    const dia = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Bogota',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(cuando);
    guion(pide('agenda_del_dia', { fecha: dia }), diceTexto('Ese día hay una cita.'));
    await hablar('cómo está la agenda ese día');
    const resultado = vistas[1]?.cuerpo.messages.find((m) => m.role === 'tool');
    grave(
      /baluna/i.test(String(resultado?.content)),
      'la agenda del día trae los pacientes de verdad',
      String(resultado?.content).slice(0, 90),
    );
  }

  console.log(`\n${malos === 0 ? 'TODO BIEN' : `${malos} FALLOS`}`);
  for (const f of fallos) console.log('  · ' + f);
  await prisma.$disconnect();
  process.exit(malos === 0 ? 0 : 1);
}

void main();
