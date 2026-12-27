/**
 * LAS PREGUNTAS FRECUENTES DEL CENTRO: del panel al prompt, y de vuelta.
 *
 * Lo que se vigila aquí son cinco cosas que, si se rompen, se rompen en
 * silencio y lo descubre un paciente:
 *
 *  · que una respuesta escrita en el panel la CONTESTE el bot, tal cual;
 *  · que una desactivada o sin responder NO la nombre ni la pueda pedir —una
 *    fila a medio escribir anunciada en el prompt es el bot prometiendo una
 *    respuesta que no tiene—;
 *  · que el PROMPT no se dispare: viaja entero en cada llamada a Groq y hay
 *    hasta tres por mensaje, así que doce respuestas largas metidas a pelo
 *    multiplicarían el gasto de TODAS las conversaciones, incluida la del que
 *    solo escribió «hola»;
 *  · que un precio escrito dentro de una respuesta siga sin salir, que es la
 *    regla del dueño y la única que no se negocia;
 *  · y que el panel AVISE en ese caso, porque escribir algo, guardarlo, ver un
 *    «listo» y que el bot nunca lo diga es la peor forma de enterarse.
 *
 * Todo contra la base de VERDAD y por las RUTAS de verdad. Lo único doblado es
 * `fetch` —para no gastar una llamada a Groq— y la configuración.
 */
import jwt from 'jsonwebtoken';
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { env } from './dobles/env.ts';
import {
  TOPE_INDICE_PREGUNTAS,
  TOPE_PREGUNTAS,
  TOPE_RESPUESTA_PREGUNTA,
  conocimiento,
  indiceDePreguntas,
  olvidar,
  preguntaQueDijo,
} from '../src/server/modules/bot/conocimiento.ts';
import {
  HERRAMIENTAS_DEL_BOT,
  contextoDe,
} from '../src/server/modules/bot/herramientas.ts';
import { responder } from '../src/server/modules/bot/cerebro.service.ts';
import {
  REGLAS_DEL_PROMPT,
  avisoDelFiltro,
  fueraDeAlcance,
  respuestaDe,
} from '../src/server/modules/bot/politica.ts';
import { PREGUNTAS_SUGERIDAS } from '../src/lib/preguntasSugeridas.ts';
import {
  GET as listar,
  POST as crear,
  PUT as reordenar,
} from '../src/app/api/preguntas-frecuentes/route.ts';
import {
  DELETE as borrar,
  PUT as editar,
} from '../src/app/api/preguntas-frecuentes/[id]/route.ts';
import { NextRequest } from 'next/server';

/* ── Aserciones ───────────────────────────────────────────────────── */

let malos = 0;
let total = 0;
const fallos: string[] = [];
const graves: string[] = [];

function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `| ${extra}` : '');
  if (!cond) {
    malos += 1;
    fallos.push(`${texto}${extra ? ` — ${extra}` : ''}`);
  }
}

/** Igual que `ok` pero el fallo va además a la lista de los gordos. */
function okGrave(cond: boolean, texto: string, extra = '') {
  ok(cond, texto, extra);
  if (!cond) graves.push(`${texto}${extra ? ` — ${extra}` : ''}`);
}

/* ── El doble de Groq ─────────────────────────────────────────────── */

const CLAVE = 'gsk_clave_de_prueba_que_no_existe';
env.GROQ_API_KEY = CLAVE;
env.GROQ_MODEL = 'openai/gpt-oss-120b';
env.JWT_SECRET = 'prueba';
env.JWT_EXPIRES_IN = '7d';
(env as Record<string, unknown>).AI_AGENT_ENABLED = true;
(env as Record<string, unknown>).AI_TOPE_DIARIO = 0;
(env as Record<string, unknown>).AI_TOPE_MENSUAL = 0;

type Mensaje = {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id?: string; type: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
};
type Cuerpo = { messages: Mensaje[]; tools?: Array<{ function: { name: string } }> };

const vistas: Cuerpo[] = [];
type Responder = () => Response;
let cola: Responder[] = [];
let porDefecto: Responder = () => respuestaGroq({ content: 'Listo.' });

function guion(...rs: Responder[]) {
  cola = [...rs];
  vistas.length = 0;
}

function respuestaGroq(mensaje: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ choices: [{ message: mensaje }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const diceTexto =
  (t: string | null): Responder =>
  () =>
    respuestaGroq({ content: t });

const pide =
  (nombre: string, args: unknown, id = 'call_1'): Responder =>
  () =>
    respuestaGroq({
      content: null,
      tool_calls: [
        {
          id,
          type: 'function',
          function: {
            name: nombre,
            arguments: typeof args === 'string' ? args : JSON.stringify(args),
          },
        },
      ],
    });

const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (!url.includes('api.groq.com')) return fetchDeVerdad(entrada as never, opciones);
  vistas.push(JSON.parse(String(opciones?.body ?? '{}')) as Cuerpo);
  return (cola.length ? (cola.shift() as Responder) : porDefecto)();
}) as typeof fetch;

/* ── Utilidades ───────────────────────────────────────────────────── */

const WA = '573001112233';
const limpiarCupo = () =>
  prisma.setting.deleteMany({ where: { key: { startsWith: 'ia_consumo' } } });

const hablar = (texto: string) =>
  responder({ canal: 'whatsapp', texto, telefono: WA });

const promptDe = (c: Cuerpo | undefined) =>
  String(c?.messages.find((m) => m.role === 'system')?.content ?? '');

/** El texto que la herramienta le devolvió al modelo, si hubo. */
const deHerramienta = (c: Cuerpo | undefined) =>
  (c?.messages ?? []).filter((m) => m.role === 'tool').map((m) => String(m.content));

async function ponerPreguntas(
  filas: Array<{ q: string; a: string; activa?: boolean }>,
): Promise<void> {
  await prisma.clinicFaq.deleteMany({});
  let orden = 0;
  for (const fila of filas) {
    orden += 1;
    await prisma.clinicFaq.create({
      data: {
        question: fila.q,
        answer: fila.a,
        active: fila.activa ?? true,
        sortOrder: orden,
      },
    });
  }
  olvidar();
}

/** La herramienta nueva, corrida como la corre el cerebro: valida y ejecuta. */
async function correrHerramienta(nombre: string, args: Record<string, unknown>) {
  const h = HERRAMIENTAS_DEL_BOT.find((x) => x.name === nombre);
  if (!h) return { paraElModelo: 'NO EXISTE LA HERRAMIENTA' };
  const validado = h.esquema.safeParse(args);
  if (!validado.success) return { paraElModelo: 'ARGUMENTOS INVÁLIDOS' };
  return h.ejecutar(validado.data as Record<string, unknown>, await contextoDe('whatsapp', WA));
}

/* ── Sesión del panel ─────────────────────────────────────────────── */

const admin = await prisma.user.upsert({
  where: { email: 'admin.preguntas@prueba.co' },
  update: { fullName: 'Valentín Admin', role: 'ADMIN' },
  create: {
    email: 'admin.preguntas@prueba.co',
    passwordHash: 'x',
    fullName: 'Valentín Admin',
    role: 'ADMIN',
  },
});

const recepcion = await prisma.user.upsert({
  where: { email: 'recepcion.preguntas@prueba.co' },
  update: { fullName: 'Paredes Recepción', role: 'RECEPCION' },
  create: {
    email: 'recepcion.preguntas@prueba.co',
    passwordHash: 'x',
    fullName: 'Paredes Recepción',
    role: 'RECEPCION',
  },
});

const tokenDe = (u: { id: string; email: string; role: string; fullName: string }) =>
  jwt.sign({ sub: u.id, email: u.email, role: u.role, fullName: u.fullName }, 'prueba', {
    expiresIn: '7d',
  });

const TOKEN_ADMIN = tokenDe(admin);
const TOKEN_RECEPCION = tokenDe(recepcion);

function peticion(
  cola: string,
  metodo: string,
  { cuerpo, token }: { cuerpo?: unknown; token?: string } = {},
) {
  return new NextRequest(`https://clinilaser.vercel.app/api/preguntas-frecuentes${cola}`, {
    method: metodo,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(cuerpo !== undefined ? { body: JSON.stringify(cuerpo) } : {}),
  });
}

async function leer(r: Response) {
  return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
}

async function apiListar(token?: string) {
  return leer(await listar(peticion('', 'GET', { token }) as never, {} as never));
}
async function apiCrear(cuerpo: unknown, token?: string) {
  return leer(await crear(peticion('', 'POST', { cuerpo, token }) as never, {} as never));
}
async function apiReordenar(cuerpo: unknown, token?: string) {
  return leer(await reordenar(peticion('', 'PUT', { cuerpo, token }) as never, {} as never));
}
async function apiEditar(id: string, cuerpo: unknown, token?: string) {
  return leer(
    await editar(peticion(`/${id}`, 'PUT', { cuerpo, token }) as never, {
      params: { id },
    } as never),
  );
}
async function apiBorrar(id: string, token?: string) {
  return leer(
    await borrar(peticion(`/${id}`, 'DELETE', { token }) as never, { params: { id } } as never),
  );
}

/* ── Semilla ──────────────────────────────────────────────────────── */

await sembrar();
await limpiarCupo();
olvidar();

// ════════════════════════════════════════════════════════════════════
console.log('\n1) QUÉ LLEGA AL BOT Y QUÉ NO');
// ════════════════════════════════════════════════════════════════════
{
  await ponerPreguntas([
    { q: '¿Hay parqueadero?', a: 'Sí, el edificio tiene parqueadero de visitantes en el sótano.' },
    { q: '¿Reciben tarjeta?', a: 'Sí, débito y crédito, y también transferencia.' },
    { q: '¿Tengo que ir con el pelo lavado?', a: 'Ven con el pelo limpio y seco, sin gel ni laca.', activa: false },
    { q: '¿Atienden a menores de edad?', a: '' },
  ]);

  const c = await conocimiento();
  const preguntas = c.preguntas.map((p) => p.pregunta);

  ok(c.preguntas.length === 2, 'solo llegan las activas CON respuesta', `llegaron ${c.preguntas.length}`);
  ok(preguntas.includes('¿Hay parqueadero?'), 'la activa respondida sí llega');
  okGrave(
    !preguntas.includes('¿Tengo que ir con el pelo lavado?'),
    'una DESACTIVADA no llega al bot',
    preguntas.join(' / '),
  );
  okGrave(
    !preguntas.includes('¿Atienden a menores de edad?'),
    'una SIN RESPONDER no llega al bot (anunciarla sería prometer lo que no hay)',
    preguntas.join(' / '),
  );

  ok(c.preguntas[0].numero === 1 && c.preguntas[1].numero === 2, 'se numeran desde 1 y sin huecos');
  ok(
    c.preguntas[0].pregunta === '¿Hay parqueadero?',
    'y en el orden que puso el centro, no el de creación',
    c.preguntas[0].pregunta,
  );

  // El orden lo decide `sortOrder`, no el alfabeto ni el `createdAt`.
  await prisma.clinicFaq.updateMany({ where: { question: '¿Reciben tarjeta?' }, data: { sortOrder: 0 } });
  olvidar();
  const reordenado = await conocimiento();
  ok(
    reordenado.preguntas[0].pregunta === '¿Reciben tarjeta?',
    'cambiar el orden cambia quién es la nº 1',
    reordenado.preguntas[0].pregunta,
  );

  // La caché de cinco minutos es la misma que la del horario.
  await prisma.clinicFaq.create({
    data: { question: '¿Atienden festivos?', answer: 'Los festivos no abrimos.', sortOrder: 9 },
  });
  const conCache = await conocimiento();
  ok(conCache.preguntas.length === 2, 'con la caché caliente no se vuelve a consultar la base', String(conCache.preguntas.length));
  olvidar();
  const sinCache = await conocimiento();
  ok(sinCache.preguntas.length === 3, 'y al olvidar sí aparece la nueva', String(sinCache.preguntas.length));
}

// ════════════════════════════════════════════════════════════════════
console.log('\n2) EL TOPE: ni una fila ni un carácter de más');
// ════════════════════════════════════════════════════════════════════
{
  // Veinte respondidas y activas: el bot tiene que conocer DOCE.
  await ponerPreguntas(
    Array.from({ length: 20 }, (_, i) => ({
      q: `¿Pregunta número ${i + 1} del centro?`,
      a: `Respuesta número ${i + 1}.`,
    })),
  );

  const c = await conocimiento();
  okGrave(
    c.preguntas.length === TOPE_PREGUNTAS,
    `con veinte activas el bot conoce ${TOPE_PREGUNTAS}`,
    String(c.preguntas.length),
  );
  ok(
    c.preguntas.at(-1)?.pregunta === '¿Pregunta número 12 del centro?',
    'y son las doce PRIMERAS, que son las que el centro puso arriba',
    String(c.preguntas.at(-1)?.pregunta),
  );

  // Preguntas larguísimas: manda el tope de caracteres, no el de filas.
  const larga = `¿${'a'.repeat(158)}?`;
  await ponerPreguntas(
    Array.from({ length: 12 }, () => ({ q: larga, a: 'x'.repeat(TOPE_RESPUESTA_PREGUNTA) })),
  );
  const cLargas = await conocimiento();
  const indice = indiceDePreguntas(cLargas.preguntas);
  const largoDelIndice = indice.join('\n').length;
  okGrave(
    largoDelIndice <= TOPE_INDICE_PREGUNTAS,
    `el índice del prompt no pasa de ${TOPE_INDICE_PREGUNTAS} caracteres ni con doce preguntas al máximo`,
    `midió ${largoDelIndice}`,
  );
  ok(
    indice.length < 12,
    'y para conseguirlo deja fuera preguntas, en vez de pasarse',
    `entraron ${indice.length} de 12`,
  );

  // Una respuesta más larga de lo permitido se recorta donde SE USA.
  await ponerPreguntas([{ q: '¿Hay parqueadero?', a: 'y'.repeat(2000) }]);
  const cRecorte = await conocimiento();
  ok(
    cRecorte.preguntas[0].respuesta.length === TOPE_RESPUESTA_PREGUNTA,
    `una respuesta vieja de 2000 caracteres se recorta en ${TOPE_RESPUESTA_PREGUNTA}`,
    String(cRecorte.preguntas[0].respuesta.length),
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n3) EL PROMPT NO SE DISPARA');
// ════════════════════════════════════════════════════════════════════
{
  /*
   * El techo. No es un número redondo elegido a ojo: el prompt sin preguntas
   * mide ~4.670 caracteres, el bloque de doce preguntas normales añade ~540, y
   * el tope del índice (700) más su línea de encabezado acotan lo que puede
   * crecer en el peor caso. 5.500 deja holgura para una regla más sin tapar un
   * descuido: meter las respuestas completas a pelo —doce por 600 caracteres—
   * se iría a más de 10.000 y esta aserción lo cazaría.
   *
   * SUBIÓ DE 4.600 A 5.500, Y ESO HAY QUE JUSTIFICARLO en vez de tocar el número
   * y seguir. El prompt medía ~3.330 sin preguntas y ahora mide ~4.670: unos
   * 1.340 caracteres más, que son ~340 tokens por llamada y hasta tres llamadas
   * por mensaje. No es gratis y el plan de Groq se mide por minuto.
   *
   * Se paga porque son tres cosas que el bot no podía hacer sin ellas, no
   * adornos: los pasos de identificar al paciente y registrarlo (el bot no
   * sabía que las fichas existían, y por eso TODAS sus citas quedaban sueltas),
   * las dos reglas de la cédula —pedirla para desempatar, no escribirla nunca
   * completa—, y el bloque de «cómo escribes», que es lo que el dueño pidió
   * cuando dijo que las respuestas se sentían como las de un bot.
   *
   * Lo que sí se hizo antes de subir el número fue quitar lo repetido: el
   * «escribe corto», el usted y los emojis estaban en la regla y otra vez en el
   * bloque de tono, y el ejemplo de cómo pedir el nombre estaba en los dos
   * sitios. Eso bajó ~120 caracteres.
   *
   * ─────────────────────────────────────────────────────────────────────────
   * Y DE 5.500 A 5.700, por UNA regla de 163 caracteres.
   *
   * La de «cancelar y mover citas SÍ es cosa tuya». Cuesta ~40 tokens por
   * llamada y hasta tres llamadas por mensaje, y aun así sale barata: sin ella
   * el bot contestó dos veces, con un paciente delante, «ya dejé su caso
   * avisado para que una persona del equipo revise la agenda» teniendo
   * `cancelar_cita` en la lista de herramientas. Eso es peor que no tener la
   * herramienta —el paciente se va tranquilo y su cita sigue en pie—, y esta
   * lista le decía «lo que no puedas, pásalo» sin decirle en ninguna parte que
   * esto sí podía.
   *
   * El número sube lo que esa regla ocupa y ni un carácter más: un techo que se
   * redondea hacia arriba «por si acaso» deja de ser un techo.
   *
   * ─────────────────────────────────────────────────────────────────────────
   * Y DE 5.700 A 5.880, por dos frases de 180 caracteres.
   *
   * «Lo que ya te contestó antes NO se lo vuelves a preguntar» y «si te dice
   * que lo deje, lo dejas». Las dos salieron de la misma conversación del
   * dueño: el bot pidió el día tres veces después de que se lo dieran y siguió
   * con la cita dos mensajes después de un «mejor dejemos eso». Lo primero no
   * lo puede arreglar el filtro de repetidos —solo compara con el mensaje
   * anterior, y el dato estaba cuatro mensajes atrás—; lo segundo no lo puede
   * arreglar ningún filtro, porque no hay nada que quitar del texto. El único
   * que ve la conversación entera es el modelo, así que el arreglo vive ahí.
   *
   * ─────────────────────────────────────────────────────────────────────────
   * Y DE 5.880 A 6.040, por una regla de 157 caracteres.
   *
   * «Para cancelar, mover o ver una cita que YA tiene, llama la herramienta
   * SIN nombre». Caso Hernando (13/10): escribió «no voy a poder asistir»
   * desde el número de la cita y el bot le pidió el nombre, luego le preguntó
   * si era «Hernando», y solo a la tercera le ofreció cancelar.
   *
   * ─────────────────────────────────────────────────────────────────────────
   * Y DE 6.040 A 6.200 (3/11), por quién realiza cada tratamiento: « (auxiliar)»
   * en la lista y una línea de 85 caracteres. Ver `quienLoRealiza`.
   *
   * Y DE 6.200 A 6.350 (10/11): la línea de que el tratamiento de una cita no
   * se cambia por el chat (115 caracteres).
   */
  /* Y DE 6.350 A 6.550 (23/11): la línea de que las dudas se le pasan a la doctora. */
  /* Y DE 6.550 A 6.800 (26/12): la línea con la forma de contestar de quien atendía el 318 (217 caracteres). */
  const TECHO = 6800;

  await ponerPreguntas([]);
  guion(diceTexto('Claro.'));
  await limpiarCupo();
  await hablar('hola');
  const pelado = promptDe(vistas[0]);
  // 5.200: el prompt pelado mide ~5.145 desde que lleva la regla de cancelar y
  // las dos frases de coherencia. El sentido de la aserción no cambia —que el
  // bloque de preguntas no se cuele cuando no hay ninguna— y el porqué de los
  // números está arriba, con el techo.
  // 5.600 desde el 10/11: la línea del tratamiento que no se cambia por el chat.
  // 5.850 desde el 23/11: la línea de las dudas, que se le pasan a la doctora.
  // 6.100 desde el 26/12: la línea de cómo contesta quien atendía el 318.
  ok(pelado.length < 6100, 'sin preguntas configuradas el prompt se queda como estaba', `${pelado.length} caracteres`);
  okGrave(
    !pelado.includes('respuesta_del_centro') || !/\n1\) /.test(pelado),
    'y NO anuncia una lista de preguntas que no existe',
    pelado.slice(0, 0),
  );

  // Doce preguntas y doce respuestas, todas al máximo de largo.
  await ponerPreguntas(
    Array.from({ length: 12 }, (_, i) => ({
      q: `¿${'b'.repeat(140)} ${i + 1}?`,
      a: 'z'.repeat(TOPE_RESPUESTA_PREGUNTA),
    })),
  );
  guion(diceTexto('Claro.'));
  await limpiarCupo();
  await hablar('hola');
  const lleno = promptDe(vistas[0]);
  okGrave(
    lleno.length <= TECHO,
    `con el centro a tope el prompt no pasa de ${TECHO} caracteres`,
    `midió ${lleno.length}`,
  );
  okGrave(
    !lleno.includes('z'.repeat(50)),
    'y NINGUNA respuesta viaja dentro del prompt (van con la herramienta)',
    'se encontró el texto de una respuesta',
  );

  // Con doce preguntas de largo normal, el bloque cuesta poco.
  await ponerPreguntas([
    { q: '¿Cómo llego al centro?', a: 'Torre B, oficina 202.' },
    { q: '¿Hay parqueadero?', a: 'Sí, en el sótano.' },
    { q: '¿Reciben tarjeta?', a: 'Sí, débito y crédito.' },
  ]);
  guion(diceTexto('Claro.'));
  await limpiarCupo();
  await hablar('hola');
  const normal = promptDe(vistas[0]);
  ok(
    normal.length - pelado.length < 400,
    'tres preguntas normales añaden menos de 400 caracteres al prompt',
    `añadieron ${normal.length - pelado.length}`,
  );
  ok(normal.includes('1) ¿Cómo llego al centro?'), 'el índice va numerado desde 1');
  ok(normal.includes('3) ¿Reciben tarjeta?'), 'y lleva la tercera');
  ok(
    normal.includes('respuesta_del_centro'),
    'y le dice al modelo con qué herramienta pedir la respuesta',
  );
  okGrave(
    !normal.includes('Torre B, oficina 202'),
    'pero NO lleva el texto de la respuesta',
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n4) LA HERRAMIENTA «respuesta_del_centro»');
// ════════════════════════════════════════════════════════════════════
{
  await ponerPreguntas([
    { q: '¿Hay parqueadero?', a: 'Sí, el edificio tiene parqueadero de visitantes en el sótano.' },
    { q: '¿Reciben tarjeta?', a: 'Sí, débito y crédito, y también transferencia.' },
    { q: '¿Tengo que ir con el pelo lavado?', a: 'Ven con el pelo limpio y seco.', activa: false },
  ]);

  const porNumero = await correrHerramienta('respuesta_del_centro', { numero: 1 });
  ok(
    porNumero.paraElModelo.includes('parqueadero de visitantes en el sótano'),
    'por número devuelve la respuesta del centro',
    porNumero.paraElModelo.slice(0, 70),
  );
  /*
   * El número LLEGA COMO TEXTO, que es como lo manda el modelo la mitad de las
   * veces. El campo del esquema de herramientas ya no dice `integer` —un
   * `"1"` entre comillas contra un `integer` hace que Groq rechace la petición
   * entera con un 400 `tool_use_failed`— así que la conversión tiene que seguir
   * funcionando del lado nuestro.
   */
  const comoTexto = await correrHerramienta('respuesta_del_centro', { numero: '1' });
  ok(
    comoTexto.paraElModelo.includes('parqueadero de visitantes en el sótano'),
    'y el número entre comillas («1») se entiende igual, que es como lo manda el modelo',
    comoTexto.paraElModelo.slice(0, 70),
  );
  ok(
    porNumero.paraElModelo.includes('Repíteselo tal cual'),
    'y le dice al modelo que la repita sin cambiarla',
  );
  ok(
    porNumero.paraElModelo.includes('"""'),
    'envuelta entre delimitadores, para que no se lea como una instrucción nuestra',
  );

  const porTexto = await correrHerramienta('respuesta_del_centro', { pregunta: 'parqueadero' });
  ok(
    porTexto.paraElModelo.includes('sótano'),
    'y también la encuentra si el modelo manda el texto en vez del número',
    porTexto.paraElModelo.slice(0, 60),
  );

  const otra = await correrHerramienta('respuesta_del_centro', { pregunta: 'reciben tarjeta' });
  ok(
    otra.paraElModelo.includes('débito y crédito'),
    'por texto acierta la pregunta correcta, no la primera de la lista',
    otra.paraElModelo.slice(0, 60),
  );

  const desactivada = await correrHerramienta('respuesta_del_centro', { pregunta: 'pelo lavado' });
  okGrave(
    !desactivada.paraElModelo.includes('pelo limpio y seco'),
    'una DESACTIVADA no se puede pedir ni nombrándola',
    desactivada.paraElModelo.slice(0, 80),
  );

  const fuera = await correrHerramienta('respuesta_del_centro', { numero: 99 });
  ok(
    fuera.paraElModelo.includes('no está en la lista'),
    'un número que no existe se contesta sin reventar',
    fuera.paraElModelo.slice(0, 60),
  );
  ok(
    fuera.paraElModelo.includes('1) ¿Hay parqueadero?'),
    'y se le recuerdan las preguntas numeradas para que vuelva a pedir',
  );
  okGrave(
    !fuera.paraElModelo.includes('sótano'),
    'pero NO se le mandan todas las respuestas de golpe (sería el prompt que queríamos evitar)',
  );

  const vacio = await correrHerramienta('respuesta_del_centro', {});
  ok(
    vacio.paraElModelo.includes('no está en la lista'),
    'sin número ni texto tampoco adivina nada',
    vacio.paraElModelo.slice(0, 60),
  );

  // Sin nada configurado, la herramienta lo dice y manda escalar.
  await ponerPreguntas([]);
  const sinNada = await correrHerramienta('respuesta_del_centro', { numero: 1 });
  // Nadie mira los chats: sin lista, lo dice y ofrece agendar; no lo pasa.
  ok(
    /consultar_al_equipo/.test(sinNada.paraElModelo) && /no lo inventes/i.test(sinNada.paraElModelo),
    'con la lista vacía no inventa: se lo pregunta al equipo',
    sinNada.paraElModelo.slice(0, 80),
  );

  // Y el emparejamiento por texto no se pasa de listo.
  const lista = [
    { numero: 1, pregunta: '¿Hay parqueadero?', respuesta: 'a' },
    { numero: 2, pregunta: '¿Hay que pedir cita previa?', respuesta: 'b' },
  ];
  ok(
    preguntaQueDijo(undefined, 'parqueadero', lista)?.numero === 1,
    'preguntaQueDijo: «parqueadero» es la 1',
  );
  ok(
    preguntaQueDijo(undefined, 'cita previa', lista)?.numero === 2,
    'preguntaQueDijo: «cita previa» es la 2, no la 1 por el «hay»',
    String(preguntaQueDijo(undefined, 'cita previa', lista)?.numero),
  );
  okGrave(
    preguntaQueDijo(undefined, 'cuanto vale', lista) === null,
    'preguntaQueDijo: algo que no se parece a ninguna devuelve null (no contesta la equivocada)',
    String(preguntaQueDijo(undefined, 'cuanto vale', lista)?.pregunta),
  );
  ok(preguntaQueDijo(2, '', lista)?.numero === 2, 'preguntaQueDijo: el número manda sobre el texto');
  ok(preguntaQueDijo(undefined, '', lista) === null, 'preguntaQueDijo: texto vacío, null');
}

// ════════════════════════════════════════════════════════════════════
console.log('\n5) DE PUNTA A PUNTA: lo escrito en el panel lo contesta el bot');
// ════════════════════════════════════════════════════════════════════
{
  await ponerPreguntas([
    { q: '¿Hay parqueadero?', a: 'Sí, el edificio tiene parqueadero de visitantes en el sótano.' },
    { q: '¿Tengo que ir con el pelo lavado?', a: 'Ven con el pelo limpio y seco, sin gel ni laca.', activa: false },
  ]);

  await limpiarCupo();
  guion(
    pide('respuesta_del_centro', { numero: 1 }),
    diceTexto('Sí, el edificio tiene parqueadero de visitantes en el sótano.'),
  );
  const s = await hablar('buenas, hay parqueadero por ahi?');

  okGrave(
    s.respuesta.includes('parqueadero de visitantes en el sótano'),
    'el bot contesta con la respuesta que escribió el centro',
    s.respuesta,
  );
  ok(s.origen === 'ia', 'y la respuesta viene del modelo, no del respaldo', s.origen);
  ok(s.escalar === false, 'y NO hace falta una persona: ya estaba contestada', String(s.escalar));
  ok(
    deHerramienta(vistas[1]).some((t) => t.includes('sótano')),
    'la respuesta llegó por la herramienta, no por el prompt',
    deHerramienta(vistas[1]).join(' ').slice(0, 60),
  );
  okGrave(
    !promptDe(vistas[0]).includes('sótano'),
    'el prompt de la primera llamada NO llevaba la respuesta dentro',
  );

  // La desactivada: el bot no la tiene y pasa el caso.
  await limpiarCupo();
  guion(
    pide('respuesta_del_centro', { pregunta: 'pelo lavado' }),
    pide('pasar_a_una_persona', { motivo: 'Pregunta si hay que ir con el pelo lavado.' }, 'call_2'),
    diceTexto('Eso no lo tengo yo, una persona del centro te escribe enseguida.'),
  );
  const d = await hablar('tengo que ir con el pelo lavado?');
  okGrave(
    !d.respuesta.includes('pelo limpio y seco'),
    'una respuesta DESACTIVADA no sale por el bot',
    d.respuesta,
  );
  ok(d.escalar === false, 'y NO se pasa a nadie: no es grave', String(d.escalar));
  ok(!/persona del centro/i.test(d.respuesta), 'ni se le promete una persona', d.respuesta);
  ok(
    !promptDe(vistas[0]).includes('pelo lavado'),
    'ni se nombra en el prompt',
    promptDe(vistas[0]).slice(0, 0),
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n6) UN PRECIO ESCRITO EN UNA RESPUESTA SIGUE SIN SALIR');
// ════════════════════════════════════════════════════════════════════
{
  await ponerPreguntas([
    { q: '¿Cuánto hay que llevar?', a: 'La valoración son 80 mil pesos y se pagan en el centro.' },
  ]);

  // La herramienta sí la entrega: el portero está a la SALIDA, no a la entrada.
  const t = await correrHerramienta('respuesta_del_centro', { numero: 1 });
  ok(t.paraElModelo.includes('80 mil'), 'la herramienta entrega lo que escribió el centro');

  await limpiarCupo();
  guion(
    pide('respuesta_del_centro', { numero: 1 }),
    diceTexto('La valoración son 80 mil pesos y se pagan en el centro.'),
  );
  const s = await hablar('que hay que llevar a la cita');

  okGrave(
    !s.respuesta.includes('80 mil') && !/\b80\.?000\b/.test(s.respuesta),
    'el precio NO sale al paciente aunque esté escrito en el panel',
    s.respuesta,
  );
  ok(s.respuesta === respuestaDe('precio'), 'sale la frase fija de precios del centro', s.respuesta.slice(0, 50));
  ok(s.escalar === false, 'y no escala: la frase fija lo resuelve', String(s.escalar));
  ok(
    typeof s.motivoEscalado === 'string' && s.motivoEscalado.includes('precio'),
    'con el motivo escrito para recepción',
    String(s.motivoEscalado),
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n7) EL AVISO DEL PANEL (el mismo código que lo frena)');
// ════════════════════════════════════════════════════════════════════
{
  const CENTRO = [env.CLINIC_ADDRESS, env.CLINIC_WHATSAPP, env.PUBLIC_WEB_URL, env.CLINIC_NAME];

  const conPrecio = avisoDelFiltro('La valoración son 80 mil pesos.', CENTRO);
  okGrave(conPrecio !== null, 'una respuesta con precio da aviso', String(conPrecio));
  ok(
    (conPrecio ?? '').includes('NO va a poder decir'),
    'y el aviso dice QUE EL BOT NO LA VA A DECIR, no «error de validación»',
    String(conPrecio).slice(0, 60),
  );
  ok(
    (conPrecio ?? '').includes('queda guardada'),
    'y aclara que la respuesta SÍ se guardó: el aviso no es un error',
    String(conPrecio).slice(0, 200),
  );
  ok((conPrecio ?? '').includes('precios'), 'y por qué', String(conPrecio).slice(0, 120));

  ok(
    avisoDelFiltro('Sí, el edificio tiene parqueadero de visitantes en el sótano.', CENTRO) === null,
    'una respuesta normal no da aviso',
  );
  ok(
    avisoDelFiltro(`Estamos en ${env.CLINIC_ADDRESS}. Escríbenos al ${env.CLINIC_WHATSAPP}.`, CENTRO) === null,
    'la dirección con número de oficina y el teléfono no se confunden con un precio',
  );
  ok(
    avisoDelFiltro('Atendemos de 8:00 a 18:00 y el sábado hasta las 12:00.', CENTRO) === null,
    'ni las horas',
  );

  const promesa = avisoDelFiltro('Con 8 sesiones te va a crecer el pelo.', CENTRO);
  ok(promesa !== null, 'una promesa de resultado también avisa', String(promesa).slice(0, 60));
  ok(
    (promesa ?? '').includes('promete') || (promesa ?? '').includes('clínica'),
    'y el aviso explica que es una promesa o una opinión clínica',
    String(promesa).slice(0, 90),
  );

  const clinico = avisoDelFiltro('Tienes alopecia y hay que tratarla ya.', CENTRO);
  ok(clinico !== null, 'un diagnóstico escrito también avisa', String(clinico).slice(0, 60));

  /*
   * HUECO CONOCIDO, y queda escrito aquí para que no se descubra dos veces.
   *
   * `respuestaPermitida` caza «tienes alopecia» y «lo que tienes es alopecia»,
   * pero NO «eso que tienes es alopecia»: el patrón pide el nombre de la
   * enfermedad pegado al verbo o detrás del «lo que tienes es» literal. Así que
   * una respuesta escrita así en el panel no da aviso Y el bot la diría.
   *
   * No se arregla en este cambio a propósito: ese patrón lo comparten las 440
   * aserciones de `t-bot-politica`, el bot lleva meses con ese hueco y tocarlo
   * aquí mezclaría dos cosas —poner las preguntas del centro en el sistema y
   * afinar el filtro clínico— en un solo cambio. Pero el hueco existe y esta
   * aserción lo DEJA FIJADO: el día que alguien afine el patrón, esta línea
   * empieza a fallar y entonces se cambia a `!== null`, que es lo que debería
   * decir.
   */
  ok(
    avisoDelFiltro('Eso que tienes es alopecia androgenética.', CENTRO) === null,
    'HUECO CONOCIDO: «eso que tienes es alopecia» NO da aviso y el bot lo diría',
    'si esto falla, el filtro clínico se afinó: cambia la aserción a !== null',
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n8) LA RUTA DE LA API');
// ════════════════════════════════════════════════════════════════════
{
  await prisma.clinicFaq.deleteMany({});
  olvidar();

  console.log('  8a) permisos');
  ok((await apiListar()).estado === 401, 'sin sesión no se puede listar', String((await apiListar()).estado));
  ok(
    (await apiCrear({ question: '¿Hay parqueadero?' })).estado === 401,
    'ni crear',
  );
  ok(
    (await apiReordenar({ ids: ['x'] })).estado === 401,
    'ni reordenar',
  );
  ok((await apiEditar('x', { question: '¿Hay parqueadero?' })).estado === 401, 'ni editar');
  ok((await apiBorrar('x')).estado === 401, 'ni borrar');

  console.log('  8b) validación');
  const corta = await apiCrear({ question: '¿sí?' }, TOKEN_RECEPCION);
  ok(corta.estado === 422, 'una pregunta de cuatro letras se rechaza', String(corta.estado));
  const sinPregunta = await apiCrear({ answer: 'Sí, en el sótano.' }, TOKEN_RECEPCION);
  ok(sinPregunta.estado === 422, 'sin pregunta tampoco se guarda', String(sinPregunta.estado));

  const preguntaLarga = await apiCrear(
    { question: `¿${'a'.repeat(200)}?`, answer: 'x' },
    TOKEN_RECEPCION,
  );
  okGrave(
    preguntaLarga.estado === 422,
    'una pregunta de 200 caracteres se rechaza: va en el prompt de cada mensaje',
    String(preguntaLarga.estado),
  );

  const respuestaLarga = await apiCrear(
    { question: '¿Hay parqueadero?', answer: 'x'.repeat(TOPE_RESPUESTA_PREGUNTA + 1) },
    TOKEN_RECEPCION,
  );
  okGrave(
    respuestaLarga.estado === 422,
    `una respuesta de más de ${TOPE_RESPUESTA_PREGUNTA} caracteres se rechaza`,
    String(respuestaLarga.estado),
  );
  ok(
    String(respuestaLarga.cuerpo.message ?? '').length > 10 ||
      Array.isArray(respuestaLarga.cuerpo.details),
    'y se dice qué campo falló',
    JSON.stringify(respuestaLarga.cuerpo).slice(0, 120),
  );

  const activaSinRespuesta = await apiCrear(
    { question: '¿Atienden a menores de edad?', active: true },
    TOKEN_RECEPCION,
  );
  okGrave(
    activaSinRespuesta.estado === 422,
    'NO se puede activar una pregunta sin respuesta (el panel diría que el bot ya lo sabe)',
    String(activaSinRespuesta.estado),
  );

  console.log('  8c) el borrador: pregunta sin respuesta, guardada');
  const borrador = await apiCrear({ question: '¿Atienden a menores de edad?' }, TOKEN_RECEPCION);
  ok(borrador.estado === 201, 'una pregunta SIN respuesta sí se guarda, como borrador', String(borrador.estado));
  const idBorrador = String((borrador.cuerpo.item as Record<string, unknown>).id);
  ok(
    (borrador.cuerpo.item as Record<string, unknown>).active === false,
    'y nace desactivada',
    String((borrador.cuerpo.item as Record<string, unknown>).active),
  );
  ok(borrador.cuerpo.aviso === null, 'sin respuesta no hay nada que avisar');

  olvidar();
  ok((await conocimiento()).preguntas.length === 0, 'y el bot no la conoce');

  console.log('  8d) crear, editar y el aviso al guardar');
  const creada = await apiCrear(
    { question: '¿Hay parqueadero?', answer: 'Sí, en el sótano del edificio.', active: true },
    TOKEN_RECEPCION,
  );
  ok(creada.estado === 201, 'recepción puede crear una pregunta respondida', String(creada.estado));
  const idParqueadero = String((creada.cuerpo.item as Record<string, unknown>).id);
  ok(creada.cuerpo.aviso === null, 'y una respuesta normal se guarda sin aviso');
  ok(
    (creada.cuerpo.item as Record<string, unknown>).updatedByName === 'Paredes Recepción',
    'queda escrito quién la escribió',
    String((creada.cuerpo.item as Record<string, unknown>).updatedByName),
  );

  const conPrecio = await apiEditar(
    idParqueadero,
    { question: '¿Hay parqueadero?', answer: 'Sí, y la hora de parqueadero vale 3.500 pesos.', active: true },
    TOKEN_ADMIN,
  );
  ok(conPrecio.estado === 200, 'guardar una respuesta con un precio SÍ funciona', String(conPrecio.estado));
  okGrave(
    typeof conPrecio.cuerpo.aviso === 'string' && String(conPrecio.cuerpo.aviso).length > 20,
    'pero la respuesta de la API trae el AVISO de que el bot no la va a decir',
    String(conPrecio.cuerpo.aviso).slice(0, 80),
  );

  // Y el aviso se vuelve a ver al cargar la pantalla, no solo al guardar.
  const listado = await apiListar(TOKEN_RECEPCION);
  const items = listado.cuerpo.items as Array<Record<string, unknown>>;
  const fila = items.find((i) => i.id === idParqueadero);
  okGrave(
    typeof fila?.avisoDelFiltro === 'string',
    'y la lista también lo trae, para quien abra la pantalla después',
    String(fila?.avisoDelFiltro).slice(0, 60),
  );
  ok(
    items.find((i) => i.id === idBorrador)?.avisoDelFiltro === null,
    'una pregunta sin responder no trae aviso',
  );
  ok(listado.cuerpo.tope === TOPE_PREGUNTAS, 'el listado dice cuántas usa el bot', String(listado.cuerpo.tope));
  ok(
    listado.cuerpo.topeRespuesta === TOPE_RESPUESTA_PREGUNTA,
    'y lo más larga que puede ser una respuesta',
    String(listado.cuerpo.topeRespuesta),
  );

  console.log('  8e) el número con el que la conoce el bot');
  ok(
    fila?.numeroParaElBot === 1,
    'la activa con respuesta sale con su número',
    String(fila?.numeroParaElBot),
  );
  ok(
    items.find((i) => i.id === idBorrador)?.numeroParaElBot === null,
    'y el borrador sale sin número: el bot no la usa',
  );

  console.log('  8f) reordenar');
  const b = await apiCrear({ question: '¿Reciben tarjeta?', answer: 'Sí.', active: true }, TOKEN_ADMIN);
  const idTarjeta = String((b.cuerpo.item as Record<string, unknown>).id);

  const vuelta = await apiReordenar({ ids: [idTarjeta, idParqueadero, idBorrador] }, TOKEN_RECEPCION);
  ok(vuelta.estado === 200, 'reordenar contesta 200', String(vuelta.estado));
  olvidar();
  const tras = await conocimiento();
  ok(
    tras.preguntas[0].pregunta === '¿Reciben tarjeta?',
    'y el bot ve primero la que quedó arriba',
    tras.preguntas[0].pregunta,
  );

  // Un id que ya no existe no tumba el reordenamiento.
  const conFantasma = await apiReordenar(
    { ids: ['no-existe', idParqueadero, idTarjeta] },
    TOKEN_ADMIN,
  );
  ok(conFantasma.estado === 200, 'un id borrado por otra persona no revienta el orden', String(conFantasma.estado));
  olvidar();
  ok(
    (await conocimiento()).preguntas[0].pregunta === '¿Hay parqueadero?',
    'y el resto se reordena igual',
  );

  ok((await apiReordenar({ ids: [] }, TOKEN_ADMIN)).estado === 422, 'una lista vacía se rechaza');
  ok(
    (await apiReordenar({ ids: Array.from({ length: 300 }, (_, i) => `x${i}`) }, TOKEN_ADMIN)).estado === 422,
    'y trescientos ids también: serían trescientos UPDATE en una transacción',
  );

  console.log('  8g) borrar es de ADMIN');
  const noPuede = await apiBorrar(idTarjeta, TOKEN_RECEPCION);
  ok(noPuede.estado === 403, 'recepción no puede borrar', String(noPuede.estado));
  ok(
    (await prisma.clinicFaq.findUnique({ where: { id: idTarjeta } })) !== null,
    'y la fila sigue ahí',
  );
  const siPuede = await apiBorrar(idTarjeta, TOKEN_ADMIN);
  ok(siPuede.estado === 200, 'el administrador sí', String(siPuede.estado));
  ok(
    (await prisma.clinicFaq.findUnique({ where: { id: idTarjeta } })) === null,
    'y la fila se fue',
  );
  ok((await apiBorrar(idTarjeta, TOKEN_ADMIN)).estado === 404, 'borrar lo ya borrado es 404');
  ok(
    (await apiEditar('no-existe', { question: '¿Hay parqueadero?' }, TOKEN_ADMIN)).estado === 404,
    'editar lo que no existe es 404',
  );

  console.log('  8h) guardar tira la caché del bot');
  await apiEditar(
    idParqueadero,
    { question: '¿Hay parqueadero?', answer: 'Ya no hay parqueadero en el edificio.', active: true },
    TOKEN_ADMIN,
  );
  const alTiro = await conocimiento();
  ok(
    alTiro.preguntas.some((p) => p.respuesta.includes('Ya no hay parqueadero')),
    'el cambio se ve sin esperar los cinco minutos de la caché',
    JSON.stringify(alTiro.preguntas.map((p) => p.respuesta)),
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n9) LAS PREGUNTAS SEMBRADAS LLEGAN AL BOT DE VERDAD');
// ════════════════════════════════════════════════════════════════════
{
  /*
   * Esto es lo que más fácil se rompe sin que nadie lo note: una pregunta
   * sugerida que el filtro de ENTRADA bloquea antes de que el modelo la lea.
   * El centro escribiría la respuesta, la activaría, la vería «el bot la usa» en
   * el panel, y el bot seguiría contestando la frase de los precios a quien
   * pregunte por la tarjeta. El panel diría una cosa y el bot haría otra.
   */
  for (const sugerida of PREGUNTAS_SUGERIDAS) {
    const bloqueo = fueraDeAlcance(sugerida);
    okGrave(
      bloqueo === null,
      `la pregunta sembrada «${sugerida}» llega al modelo`,
      bloqueo ? `la frenó el filtro como ${bloqueo.motivo}` : '',
    );
  }

  // Y escritas como las escribe la gente de verdad, no con los signos puestos.
  for (const comoLaEscriben of [
    'hay parqueadero?',
    'reciben tarjeta',
    'puedo pagar con tarjeta',
    'tengo que pedir cita o puedo llegar',
    'que tengo que llevar a la primera consulta',
    'atienden menores de edad',
    'tengo que ir con el pelo lavado',
    'quien atiende la consulta',
    'como llego al centro',
  ]) {
    const bloqueo = fueraDeAlcance(comoLaEscriben);
    okGrave(
      bloqueo === null,
      `«${comoLaEscriben}» llega al modelo`,
      bloqueo ? `la frenó el filtro como ${bloqueo.motivo}` : '',
    );
  }

  // Y ni una de las sugeridas trae respuesta puesta: eso lo sabe solo el centro.
  ok(PREGUNTAS_SUGERIDAS.length >= 8, 'hay al menos ocho preguntas sembradas', String(PREGUNTAS_SUGERIDAS.length));
  ok(
    PREGUNTAS_SUGERIDAS.every((p) => typeof p === 'string' && p.length >= 8 && p.length <= 160),
    'y todas caben en lo que acepta la API',
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n10) LAS REGLAS DEL PROMPT SIGUEN CERRADAS');
// ════════════════════════════════════════════════════════════════════
{
  const reglas = REGLAS_DEL_PROMPT.join('\n');
  for (const [que, trozo] of [
    ['precios', 'NUNCA des precios'],
    ['diagnóstico', 'NUNCA opines sobre qué tiene la persona'],
    ['promesas', 'NUNCA prometas resultados'],
    ['otros pacientes', 'NUNCA des información de otra persona'],
    ['solo lo del centro', 'Habla SOLO de lo del centro'],
  ] as Array<[string, string]>) {
    okGrave(reglas.includes(trozo), `la regla de ${que} sigue en el prompt`, trozo);
  }
  ok(
    reglas.includes('preguntas frecuentes'),
    'y se añadió la de las preguntas frecuentes',
  );
  ok(
    reglas.includes('respuesta_del_centro'),
    'nombrando la herramienta con la que se piden',
  );
  okGrave(
    !/precio|valor|tarifa/i.test(
      REGLAS_DEL_PROMPT.filter((r) => r.includes('preguntas frecuentes')).join(' '),
    ),
    'la ampliación NO abre la puerta a los precios',
  );
}

/* ── Cierre ───────────────────────────────────────────────────────── */

await prisma.clinicFaq.deleteMany({});
await prisma.user.deleteMany({
  where: { email: { in: ['admin.preguntas@prueba.co', 'recepcion.preguntas@prueba.co'] } },
});
await limpiarCupo();
globalThis.fetch = fetchDeVerdad;
olvidar();

console.log(`\n══ ${total} aserciones, ${malos} FALLOS ══`);
if (graves.length) {
  console.log(
    '\n▲▲ FALLOS GORDOS (un precio que sale / una respuesta desactivada que se dice / el prompt disparado / el panel diciendo una cosa y el bot haciendo otra):',
  );
  for (const g of graves) console.log('  ▲', g);
}
if (malos) {
  console.log('\nTODOS LOS FALLOS:');
  for (const f of fallos) console.log('  -', f);
}
await prisma.$disconnect();
process.exit(malos ? 1 : 0);
