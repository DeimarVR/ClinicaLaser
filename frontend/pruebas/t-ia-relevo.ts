import { env } from './dobles/env.ts';
import {
  ErrorDeIA,
  cadenaDeProveedores,
  iaDisponible,
  preguntarle,
} from '../src/server/modules/asistente/groq.ts';

/**
 * EL RELEVO ENTRE PROVEEDORES, sin gastar una sola llamada de verdad.
 *
 * Lo que se prueba aquí no es Groq ni Gemini —esos no son nuestros— sino las
 * decisiones nuestras: a quién se le pregunta primero, cuándo se pasa al
 * siguiente, cuánto tiempo se le deja al segundo, y qué llega a la bandeja
 * cuando ninguno pudo. Todo eso en producción solo se ve cuando ya pasó.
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

/* ── Los dobles de los dos proveedores ─────────────────────────────── */

const CLAVE_GROQ = 'gsk_de_prueba_que_no_existe';
const CLAVE_GEMINI = 'AIza_de_prueba_que_no_existe';

env.AI_AGENT_ENABLED = true as unknown as string;
env.GROQ_MODEL = 'openai/gpt-oss-120b';
env.GEMINI_MODEL = 'gemini-2.5-flash';

interface Visto {
  quien: 'groq' | 'gemini';
  url: string;
  cuerpo: Record<string, unknown>;
  autorizacion: string;
  /** Cuánto le quedaba de espera a ESTE intento, leído del cuerpo del doble. */
  cuando: number;
}

let vistas: Visto[] = [];
let arranque = 0;

type Contesta = (visto: Visto) => Promise<Response> | Response;

let deGroq: Contesta = () => cuerpoBueno('Listo.');
let deGemini: Contesta = () => cuerpoBueno('Listo.');

function cuerpoBueno(texto: string | null, tool_calls?: unknown[]): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: texto, tool_calls } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** Un 429 como el de Groq: con `type`/`code` y con `retry-after`. */
function ritmoDeGroq(segundos = '0.4'): Response {
  return new Response(
    JSON.stringify({ error: { type: 'tokens', code: 'rate_limit_exceeded' } }),
    { status: 429, headers: { 'content-type': 'application/json', 'retry-after': segundos } },
  );
}

/** Un 429 como el de Gemini: con `status` y `code` numérico. Otro formato. */
function ritmoDeGemini(): Response {
  return new Response(
    JSON.stringify({ error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }),
    { status: 429, headers: { 'content-type': 'application/json' } },
  );
}

const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (url: unknown, opciones: unknown) => {
  const direccion = String(url);
  const init = (opciones ?? {}) as { body?: string; headers?: Record<string, string> };
  const quien: 'groq' | 'gemini' = direccion.includes('groq.com') ? 'groq' : 'gemini';
  const visto: Visto = {
    quien,
    url: direccion,
    cuerpo: JSON.parse(init.body ?? '{}') as Record<string, unknown>,
    autorizacion: init.headers?.authorization ?? '',
    cuando: Date.now() - arranque,
  };
  vistas.push(visto);
  /*
   * La señal de corte se respeta a mano. `fetch` de verdad rechaza con un error
   * llamado `TimeoutError` cuando vence un `AbortSignal.timeout`, y de eso
   * depende que el código lo lea como timeout y no como un fallo de red. Un
   * doble que ignorara la señal se quedaría colgado para siempre, que es justo
   * lo contrario de lo que hay que probar.
   */
  const senal = (opciones as { signal?: AbortSignal } | undefined)?.signal;
  const contesta = quien === 'groq' ? deGroq : deGemini;
  const corte = new Promise<Response>((_, rechazar) => {
    if (!senal) return;
    const avisar = () =>
      rechazar(Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' }));
    if (senal.aborted) avisar();
    else senal.addEventListener('abort', avisar, { once: true });
  });
  return await Promise.race([Promise.resolve(contesta(visto)), corte]);
}) as typeof fetch;

/** Un doble que no contesta nunca: obliga a que corte el reloj. */
function sordo(): Contesta {
  return () => new Promise<Response>(() => {});
}

function preparar(opciones: {
  groq?: string | null;
  gemini?: string | null;
  orden?: string;
  contestaGroq?: Contesta;
  contestaGemini?: Contesta;
}) {
  vistas = [];
  arranque = Date.now();
  if (opciones.groq === null) delete env.GROQ_API_KEY;
  else env.GROQ_API_KEY = opciones.groq ?? CLAVE_GROQ;
  if (opciones.gemini === null) delete env.GEMINI_API_KEY;
  else env.GEMINI_API_KEY = opciones.gemini ?? CLAVE_GEMINI;
  if (opciones.orden === undefined) delete env.IA_PROVEEDORES;
  else env.IA_PROVEEDORES = opciones.orden;
  deGroq = opciones.contestaGroq ?? (() => cuerpoBueno('Desde Groq.'));
  deGemini = opciones.contestaGemini ?? (() => cuerpoBueno('Desde Gemini.'));
}

const pregunta = { mensajes: [{ role: 'user' as const, content: 'hola' }] };

const herramientas = [
  {
    type: 'function' as const,
    function: {
      name: 'ver_horarios_libres',
      description: 'Mira qué horas están libres.',
      parameters: { type: 'object', properties: { fecha: { type: 'string' } }, required: [] },
    },
  },
];


async function elError(hacer: () => Promise<unknown>): Promise<ErrorDeIA | null> {
  try {
    await hacer();
    return null;
  } catch (fallo) {
    return fallo instanceof ErrorDeIA ? fallo : null;
  }
}

async function main() {
  /*
   * Una vela para que node no apague la luz a mitad de la prueba.
   *
   * `AbortSignal.timeout` usa un temporizador SIN referencia: no cuenta como
   * trabajo pendiente. Cuando lo único que queda vivo es ese reloj —el caso del
   * proveedor que no contesta—, node decide que no hay nada que hacer y sale con
   * código 0 sin terminar, y la prueba se leía como «pasó» cuando ni había
   * llegado al final.
   */
  const vela = setInterval(() => {}, 100);

  console.log('\n=== LA CADENA: quién entra y en qué orden ===\n');

  preparar({});
  let cadena = cadenaDeProveedores();
  ok(
    cadena.map((p) => p.nombre).join(',') === 'groq,gemini',
    'con las dos claves, Groq va primero y Gemini de respaldo',
    cadena.map((p) => p.nombre).join(','),
  );

  preparar({ gemini: null });
  cadena = cadenaDeProveedores();
  ok(
    cadena.length === 1 && cadena[0].nombre === 'groq',
    'sin clave de Gemini, la cadena es solo Groq (como antes de existir esto)',
    JSON.stringify(cadena.map((p) => p.nombre)),
  );

  preparar({ groq: null });
  cadena = cadenaDeProveedores();
  ok(
    cadena.length === 1 && cadena[0].nombre === 'gemini',
    'sin clave de Groq, Gemini atiende solo',
    JSON.stringify(cadena.map((p) => p.nombre)),
  );
  ok(iaDisponible(), 'el modo IA está disponible con SOLO la clave de Gemini');

  preparar({ orden: 'gemini,groq' });
  cadena = cadenaDeProveedores();
  ok(
    cadena.map((p) => p.nombre).join(',') === 'gemini,groq',
    'IA_PROVEEDORES le da la vuelta al orden',
    cadena.map((p) => p.nombre).join(','),
  );

  /*
   * «grok» con K es la errata más probable de todas: es como se escribe el otro
   * modelo, el de X. Si eso apagara la IA, el síntoma sería «el bot dejó de
   * contestar» sin una sola pista de por qué.
   */
  preparar({ orden: 'grok,gemini' });
  cadena = cadenaDeProveedores();
  ok(
    cadena.length === 1 && cadena[0].nombre === 'gemini',
    'un nombre mal escrito («grok» con K) se ignora y el resto sigue valiendo',
    JSON.stringify(cadena.map((p) => p.nombre)),
  );

  preparar({ orden: 'groq,groq,gemini' });
  cadena = cadenaDeProveedores();
  ok(
    cadena.map((p) => p.nombre).join(',') === 'groq,gemini',
    'un proveedor repetido en la variable no son dos intentos',
    cadena.map((p) => p.nombre).join(','),
  );

  preparar({ orden: '  GROQ , Gemini ' });
  cadena = cadenaDeProveedores();
  ok(
    cadena.map((p) => p.nombre).join(',') === 'groq,gemini',
    'la variable aguanta espacios y mayúsculas',
    cadena.map((p) => p.nombre).join(','),
  );

  preparar({ orden: 'inventado' });
  ok(!iaDisponible(), 'con la variable entera inventada no hay IA (y no revienta)');

  preparar({ groq: null, gemini: null });
  ok(!iaDisponible(), 'sin ninguna clave no hay IA');
  const apagada = await elError(() => preguntarle(pregunta));
  ok(apagada?.causa === 'apagada', 'y preguntar entonces da «apagada», no «proveedor»', apagada?.causa);

  console.log('\n=== EL RELEVO: Groq se queda sin cupo ===\n');

  preparar({ contestaGroq: () => ritmoDeGroq() });
  let r = await preguntarle(pregunta);
  ok(r.texto === 'Desde Gemini.', 'un 429 de Groq lo contesta Gemini', r.texto);
  ok(r.proveedor === 'gemini', 'y la respuesta dice quién contestó', r.proveedor);
  ok(
    vistas.filter((v) => v.quien === 'groq').length === 1,
    'con respaldo detrás, a Groq NO se le insiste: se pasa el turno enseguida',
    `intentos a groq: ${vistas.filter((v) => v.quien === 'groq').length}`,
  );
  ok(
    vistas[vistas.length - 1].autorizacion === `Bearer ${CLAVE_GEMINI}`,
    'a Gemini se le manda su propia clave, no la de Groq',
  );
  ok(
    vistas[vistas.length - 1].cuerpo.model === 'gemini-2.5-flash',
    'y su propio modelo',
    String(vistas[vistas.length - 1].cuerpo.model),
  );
  ok(
    vistas[vistas.length - 1].url.startsWith(
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    ),
    'al punto de entrada compatible con OpenAI, que es el que habla este dialecto',
    vistas[vistas.length - 1].url,
  );

  /*
   * El caso que de verdad dolía: sin Gemini configurado, un 429 era el final.
   * Ese camino tiene que seguir EXACTO —esperar lo que pida y reintentar una
   * vez— porque es lo único que queda cuando no hay respaldo.
   */
  preparar({ gemini: null, contestaGroq: () => ritmoDeGroq('0.2') });
  let fallo = await elError(() => preguntarle(pregunta));
  ok(fallo?.causa === 'ritmo', 'sin respaldo, el 429 sube como «ritmo»', fallo?.causa);
  ok(
    vistas.length === 2,
    'y antes de rendirse se reintenta UNA vez, como hasta ahora',
    `intentos: ${vistas.length}`,
  );
  ok(
    vistas[1].cuando >= 180,
    'esperando lo que pidió la cabecera retry-after',
    `esperó ${vistas[1].cuando} ms`,
  );

  preparar({ gemini: null, contestaGroq: () => ritmoDeGroq('600') });
  fallo = await elError(() => preguntarle(pregunta));
  ok(
    vistas.length === 1 && fallo?.causa === 'ritmo',
    'si pide esperar diez minutos no se espera: se escala ya',
    `intentos: ${vistas.length}`,
  );

  console.log('\n=== EL RELEVO: otras averías, no solo el cupo ===\n');

  preparar({
    contestaGroq: () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    },
  });
  r = await preguntarle(pregunta);
  ok(r.proveedor === 'gemini', 'si la red no llega a Groq, contesta Gemini', r.proveedor);

  preparar({ contestaGroq: () => new Response('<html>502</html>', { status: 502 }) });
  r = await preguntarle(pregunta);
  ok(r.proveedor === 'gemini', 'un 502 de Groq también se releva', r.proveedor);

  preparar({ contestaGroq: () => new Response('no soy json', { status: 200 }) });
  r = await preguntarle(pregunta);
  ok(r.proveedor === 'gemini', 'un 200 que no es JSON también se releva', r.proveedor);

  preparar({ orden: 'gemini,groq', contestaGemini: () => ritmoDeGemini() });
  r = await preguntarle(pregunta);
  ok(
    r.proveedor === 'groq' && r.texto === 'Desde Groq.',
    'el relevo funciona igual al revés: si Gemini se agota, contesta Groq',
    r.proveedor,
  );

  console.log('\n=== CUANDO NINGUNO PUDO ===\n');

  preparar({
    contestaGroq: () => ritmoDeGroq(),
    contestaGemini: () => ritmoDeGemini(),
  });
  fallo = await elError(() => preguntarle(pregunta));
  ok(fallo?.causa === 'ritmo', 'los dos sin cupo sube como «ritmo»', fallo?.causa);
  ok(
    /groq/.test(fallo?.detalle ?? '') && /gemini/.test(fallo?.detalle ?? ''),
    'y el detalle nombra a los DOS, no solo al último',
    fallo?.detalle,
  );
  ok(
    /RESOURCE_EXHAUSTED/.test(fallo?.detalle ?? ''),
    'leyendo el formato de error de Gemini, que no es el de Groq',
    fallo?.detalle,
  );
  ok(
    /rate_limit_exceeded/.test(fallo?.detalle ?? ''),
    'y el de Groq, que sí lo era',
    fallo?.detalle,
  );

  preparar({
    contestaGroq: () => ritmoDeGroq(),
    contestaGemini: () =>
      new Response(JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT' } }), {
        status: 400,
      }),
  });
  fallo = await elError(() => preguntarle(pregunta));
  ok(
    fallo?.causa === 'proveedor',
    'si el último falla por otra cosa, la causa es la de ese último',
    fallo?.causa,
  );
  ok(
    /429/.test(fallo?.detalle ?? '') && /INVALID_ARGUMENT/.test(fallo?.detalle ?? ''),
    'pero el detalle conserva que el primero fue un 429 de cupo',
    fallo?.detalle,
  );

  console.log('\n=== LA FIRMA DE GEMINI: SE GUARDA Y SE DEVUELVE ===\n');

  const FIRMA = { google: { thought_signature: 'EoQCCoECAWkUfRNBFObO' } };
  const conFirma = () =>
    cuerpoBueno(null, [
      {
        id: 'call_abc',
        type: 'function',
        extra_content: FIRMA,
        function: { name: 'ver_horarios_libres', arguments: '{"fecha":"mañana"}' },
      },
    ]);

  preparar({ orden: 'gemini', contestaGemini: conFirma });
  r = await preguntarle({ ...pregunta, herramientas });
  ok(
    (r.crudo.tool_calls?.[0] as { extra_content?: unknown } | undefined)?.extra_content !==
      undefined,
    'el turno crudo conserva lo que el proveedor colgó de su llamada',
  );
  ok(
    r.crudo.tool_calls?.[0]?.id === 'call_abc' && r.llamadas[0].id === 'call_abc',
    'y el id del turno crudo es el mismo con el que se contestará el resultado',
  );

  /*
   * Una llamada rota NO puede quedarse dentro del turno crudo: nadie le va a
   * mandar su resultado, y un turno que pide algo sin respuesta es un 400 en la
   * vuelta siguiente. Esto es lo que se rompería al reenviar el turno tal cual
   * en vez de rehacerlo, así que se comprueba.
   */
  preparar({
    orden: 'gemini',
    contestaGemini: () =>
      cuerpoBueno(null, [
        {
          id: 'buena',
          type: 'function',
          extra_content: FIRMA,
          function: { name: 'ver_horarios_libres', arguments: '{"fecha":"mañana"}' },
        },
        {
          id: 'rota',
          type: 'function',
          function: { name: 'ver_horarios_libres', arguments: '{roto' },
        },
      ]),
  });
  r = await preguntarle({ ...pregunta, herramientas });
  ok(
    r.crudo.tool_calls?.length === 1 && r.crudo.tool_calls[0].id === 'buena',
    'la llamada ilegible se cae también del turno crudo',
    JSON.stringify(r.crudo.tool_calls?.map((l) => l.id)),
  );
  ok(r.ilegibles === 1, 'y se sigue contando como ilegible');

  console.log('\n=== CRUZAR DE PROVEEDOR A MITAD DE CONVERSACIÓN ===\n');

  /*
   * El caso que da sentido al relevo entero: Groq contestó la primera vuelta
   * pidiendo una herramienta, se quedó sin cupo, y la segunda la tiene que
   * contestar Gemini con un historial que nunca va a llevar su firma.
   */
  const historialDeGroq: typeof pregunta.mensajes = [
    { role: 'user', content: 'quiero una cita mañana' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_0',
          type: 'function',
          function: { name: 'ver_horarios_libres', arguments: '{"fecha":"mañana"}' },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'call_0', content: 'Libres: 2:00 p. m. y 3:00 p. m.' },
  ];

  preparar({ orden: 'gemini' });
  await preguntarle({ mensajes: historialDeGroq, herramientas });
  let enviado = vistas[vistas.length - 1].cuerpo.messages as Array<Record<string, unknown>>;
  ok(
    !enviado.some((m) => Array.isArray(m.tool_calls)),
    'a Gemini no le llega un turno con una llamada sin firma: se aplana',
    JSON.stringify(enviado.map((m) => m.role)),
  );
  ok(
    !enviado.some((m) => m.role === 'tool'),
    'y el resultado de la herramienta deja de ser un turno «tool»',
  );
  ok(
    enviado.some((m) => typeof m.content === 'string' && /2:00 p\. m\./.test(m.content as string)),
    'pero el dato sigue ahí: se pierde la forma, no lo que el modelo necesita saber',
  );
  ok(
    !enviado.some((m, i) => i > 0 && m.role === enviado[i - 1].role),
    'y no quedan dos turnos seguidos del mismo lado, que es una conversación que no existe',
    JSON.stringify(enviado.map((m) => m.role)),
  );

  /* Con la firma puesta, en cambio, a Gemini se le manda su conversación tal cual. */
  preparar({ orden: 'gemini' });
  await preguntarle({
    mensajes: [
      historialDeGroq[0],
      {
        ...historialDeGroq[1],
        tool_calls: [{ ...historialDeGroq[1].tool_calls![0], extra_content: FIRMA }],
      },
      historialDeGroq[2],
    ],
    herramientas,
  });
  enviado = vistas[vistas.length - 1].cuerpo.messages as Array<Record<string, unknown>>;
  ok(
    enviado.some((m) => Array.isArray(m.tool_calls)),
    'con la firma puesta, la conversación le llega intacta',
  );

  /* Y al revés: la firma de Gemini no se le manda a Groq, que no sabe qué es. */
  preparar({ orden: 'groq' });
  await preguntarle({
    mensajes: [
      historialDeGroq[0],
      {
        ...historialDeGroq[1],
        tool_calls: [{ ...historialDeGroq[1].tool_calls![0], extra_content: FIRMA }],
      },
      historialDeGroq[2],
    ],
    herramientas,
  });
  enviado = vistas[vistas.length - 1].cuerpo.messages as Array<Record<string, unknown>>;
  const aGroq = enviado.find((m) => Array.isArray(m.tool_calls)) as
    | { tool_calls: Array<Record<string, unknown>> }
    | undefined;
  ok(
    aGroq !== undefined && aGroq.tool_calls[0].extra_content === undefined,
    'a Groq se le quita la firma de Gemini: un campo que no conoce es un 400 esperando',
  );
  ok(
    aGroq?.tool_calls[0].id === 'call_0' && enviado.some((m) => m.role === 'tool'),
    'pero el turno sigue siendo el mismo, con su id y su resultado',
  );

  console.log('\n=== EL ERROR QUE DE VERDAD LLEGÓ: MODELO RETIRADO ===\n');

  /*
   * Esto no es un caso inventado: es lo que contestó Google la primera vez que
   * se probó con la clave de verdad. Y trae dos trampas a la vez —el cuerpo
   * envuelto en un array y la frase útil dentro de `message`— que juntas hacían
   * que en la bandeja se leyera «HTTP 404 sin detalle», o sea nada.
   */
  const retirado = () =>
    new Response(
      JSON.stringify([
        {
          error: {
            code: 404,
            message:
              'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.8-flash for the latest features.',
            status: 'NOT_FOUND',
          },
        },
      ]),
      { status: 404, headers: { 'content-type': 'application/json' } },
    );

  preparar({ orden: 'gemini', contestaGemini: retirado });
  fallo = await elError(() => preguntarle(pregunta));
  ok(
    /NOT_FOUND/.test(fallo?.detalle ?? ''),
    'el error envuelto en un array se lee igual (Gemini devuelve así sus 404)',
    fallo?.detalle,
  );
  ok(
    /gemini-3\.8-flash/.test(fallo?.detalle ?? ''),
    'y en un 404 viaja el mensaje, que dice el modelo de reemplazo: media reparación',
    fallo?.detalle,
  );

  /*
   * Lo de arriba vale SOLO para los 404. En cualquier otro fallo el `message`
   * lleva parte de lo que se le mandó al modelo —y eso incluye lo que escribió
   * el paciente—, así que no puede acabar en el log de Vercel ni en la bandeja.
   */
  preparar({
    orden: 'gemini',
    contestaGemini: () =>
      new Response(
        JSON.stringify({
          error: {
            code: 400,
            status: 'INVALID_ARGUMENT',
            message: 'Invalid value at contents[1]: «me llamo Dorado Baluna, cédula 1089992187»',
          },
        }),
        { status: 400 },
      ),
  });
  fallo = await elError(() => preguntarle(pregunta));
  ok(
    /INVALID_ARGUMENT/.test(fallo?.detalle ?? ''),
    'de un 400 sale el tipo del error',
    fallo?.detalle,
  );
  ok(
    !/Baluna|1089992187/.test(fallo?.detalle ?? ''),
    'pero NUNCA el mensaje: ahí dentro va lo que escribió el paciente',
    fallo?.detalle,
  );

  console.log('\n=== EL PRESUPUESTO DE TIEMPO ES UNO, NO UNO POR PROVEEDOR ===\n');

  /*
   * Esto es lo que impide que el relevo mate la función de Vercel. El webhook
   * tiene 60 segundos y el bot da hasta tres vueltas de 20: si cada proveedor
   * arrancara con los 20 enteros, dos timeouts en una sola vuelta se comerían
   * 40 y la segunda vuelta moriría a medias.
   */
  preparar({ contestaGroq: sordo() });
  const empezo = Date.now();
  fallo = await elError(() => preguntarle({ ...pregunta, espera: 4_000 }));
  const tardo = Date.now() - empezo;
  ok(
    vistas.filter((v) => v.quien === 'gemini').length === 0,
    'si el primero se come el presupuesto entero, al segundo no se le llama',
  );
  ok(tardo < 6_000, 'y el turno acaba dentro de su espera, no en el doble', `tardó ${tardo} ms`);
  ok(fallo?.causa === 'timeout', 'subiendo «timeout», que es lo que pasó', fallo?.causa);

  /*
   * El caso de verdad frecuente: el 429 es instantáneo, así que a Gemini le
   * queda casi todo el presupuesto. Que es justo por lo que esto sirve.
   */
  preparar({
    contestaGroq: () => ritmoDeGroq(),
    contestaGemini: (visto) => {
      ok(visto.cuando < 500, 'a Gemini se le llama enseguida tras el 429', `a los ${visto.cuando} ms`);
      return cuerpoBueno('Desde Gemini.');
    },
  });
  r = await preguntarle({ ...pregunta, espera: 20_000 });
  ok(r.proveedor === 'gemini', 'y contesta con el presupuesto casi intacto');

  console.log('\n=== LO QUE SE LE MANDA A GEMINI ===\n');

  preparar({ contestaGroq: () => ritmoDeGroq() });
  await preguntarle({ ...pregunta, herramientas, eleccion: 'none', maxTokens: 400 });
  const aGemini = vistas[vistas.length - 1].cuerpo;
  ok(Array.isArray(aGemini.tools), 'las herramientas viajan a Gemini igual que a Groq');
  ok(
    aGemini.tool_choice === 'none',
    'y la elección cerrada de la última vuelta también',
    String(aGemini.tool_choice),
  );
  ok(
    aGemini.max_completion_tokens === 400 + 1024,
    'con el presupuesto de pensar añadido: gemini-2.5 razona y esos tokens salen del mismo tope',
    String(aGemini.max_completion_tokens),
  );
  ok(
    aGemini.reasoning_effort === 'low',
    'y con el razonamiento en bajo, que es lo que hace falta aquí',
    String(aGemini.reasoning_effort),
  );

  env.GEMINI_MODEL = 'gemini-2.0-flash';
  preparar({ contestaGroq: () => ritmoDeGroq() });
  await preguntarle({ ...pregunta, maxTokens: 400 });
  ok(
    vistas[vistas.length - 1].cuerpo.reasoning_effort === undefined,
    'un modelo que no razona no recibe reasoning_effort (lo rechazaría)',
  );
  env.GEMINI_MODEL = 'gemini-2.5-flash';

  console.log('\n=== LAS HERRAMIENTAS QUE DEVUELVE GEMINI ===\n');

  preparar({
    contestaGroq: () => ritmoDeGroq(),
    contestaGemini: () =>
      cuerpoBueno(null, [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'ver_horarios_libres', arguments: '{"fecha":"mañana"}' },
        },
      ]),
  });
  r = await preguntarle({ ...pregunta, herramientas });
  ok(
    r.llamadas.length === 1 && r.llamadas[0].argumentos.fecha === 'mañana',
    'los argumentos en texto JSON se leen igual que los de Groq',
  );
  ok(r.ilegibles === 0, 'y no se cuentan como ilegibles');

  /*
   * El traductor de Gemini a veces deja los argumentos ya desmenuzados, porque
   * en su formato propio son un objeto. Pasárselos a JSON.parse reventaba, y la
   * llamada se contaba como ilegible: el bot decía «voy a mirar la agenda» y no
   * miraba nada.
   */
  preparar({
    contestaGroq: () => ritmoDeGroq(),
    contestaGemini: () =>
      cuerpoBueno(null, [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'ver_horarios_libres', arguments: { fecha: 'mañana' } },
        },
      ]),
  });
  r = await preguntarle({ ...pregunta, herramientas });
  ok(
    r.llamadas.length === 1 && r.llamadas[0].argumentos.fecha === 'mañana',
    'y si vienen ya como objeto, se usan tal cual en vez de tirarse',
  );
  ok(r.ilegibles === 0, 'tampoco se cuentan como ilegibles');

  preparar({
    contestaGroq: () => ritmoDeGroq(),
    contestaGemini: () =>
      cuerpoBueno(null, [
        { id: '', type: 'function', function: { name: 'ver_horarios_libres', arguments: '{roto' } },
      ]),
  });
  r = await preguntarle({ ...pregunta, herramientas });
  ok(
    r.ilegibles === 1 && r.llamadas.length === 0,
    'unos argumentos de verdad rotos siguen contándose como ilegibles',
  );

  globalThis.fetch = fetchDeVerdad;
  clearInterval(vela);

  console.log(`\n${malos === 0 ? 'TODO BIEN' : `${malos} FALLOS`}`);
  for (const f of fallos) console.log('  · ' + f);
  process.exit(malos === 0 ? 0 : 1);
}

void main();
