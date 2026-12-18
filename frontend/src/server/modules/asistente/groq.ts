import { env } from '@/server/config/env';
import { createLogger } from '@/server/lib/logger';

const log = createLogger('asistente');

/**
 * El cliente del modelo. Lo único de este módulo que habla con fuera.
 *
 * Las claves viven en las variables de entorno del servidor y nunca salen de
 * aquí: el navegador habla con `/api/asistente`, y esta ruta con el proveedor.
 * Si alguna vez se mueve a otro proveedor, se cambia este archivo y nada más.
 */

/**
 * LOS DOS PROVEEDORES, Y POR QUÉ HAY DOS.
 *
 * Groq va primero porque es gratis y es rápido —cosa que aquí no es un lujo:
 * el bot da hasta tres vueltas al modelo dentro de los 60 segundos que Vercel
 * le da al webhook de WhatsApp—. Pero el plan gratuito corta por TOKENS POR
 * MINUTO (8.000) y por día (200.000) para toda la clínica, y cada mensaje del
 * paciente sube unos 2.000 porque lleva las doce herramientas dentro. Tres o
 * cuatro mensajes seguidos y Groq devuelve 429: el paciente leía «en este
 * momento no puedo atenderte» por algo que no era una avería.
 *
 * Gemini va segundo porque se paga —y ya está pagado en el proyecto de Google
 * del centro—, así que no tiene esa pared. Solo entra cuando Groq no pudo, que
 * es exactamente el reparto que se quiere: lo normal sale gratis, y los picos
 * cuestan unos céntimos en vez de dejar a alguien sin respuesta.
 *
 * Lo que hace esto posible sin reescribir nada es que los dos hablan el MISMO
 * dialecto: Gemini publica un punto de entrada compatible con el de OpenAI, que
 * es el que ya usa Groq. Mismo cuerpo, mismos `tools`, mismos `tool_calls` de
 * vuelta. No hay dos formatos que mantener ni dos formas de leer la respuesta;
 * cambia la URL, la clave y el nombre del modelo, y nada más.
 */
const PROVEEDORES = {
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    clave: () => env.GROQ_API_KEY,
    modelo: () => env.GROQ_MODEL,
  },
  gemini: {
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    clave: () => env.GEMINI_API_KEY,
    modelo: () => env.GEMINI_MODEL,
  },
} as const;

export type NombreDeProveedor = keyof typeof PROVEEDORES;

interface Proveedor {
  nombre: NombreDeProveedor;
  url: string;
  clave: string;
  modelo: string;
}

/** El orden por defecto si `IA_PROVEEDORES` no dice otra cosa. */
const ORDEN_POR_DEFECTO: NombreDeProveedor[] = ['groq', 'gemini'];

/**
 * Quién atiende, y en qué orden.
 *
 * Se lee de `IA_PROVEEDORES` («groq,gemini») para que el día que convenga darle
 * la vuelta —o quedarse con uno solo— sea cambiar una variable en Vercel y no
 * desplegar código. Los nombres que no existen se ignoran en silencio a
 * propósito: una errata al escribir la variable no debe apagar el modo IA, que
 * es lo que pasaría si esto reventara.
 *
 * Y lo importante: un proveedor SIN CLAVE no entra en la cadena. Así, mientras
 * `GEMINI_API_KEY` no esté puesta, todo esto se comporta byte por byte como
 * antes de existir —un solo proveedor, un solo intento—, y el día que se ponga
 * la clave el relevo empieza a funcionar sin tocar nada más.
 */
export function cadenaDeProveedores(): Proveedor[] {
  const pedidos = (env.IA_PROVEEDORES ?? '')
    .split(',')
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean);

  const nombres = (pedidos.length ? pedidos : ORDEN_POR_DEFECTO).filter(
    (n): n is NombreDeProveedor => n in PROVEEDORES,
  );

  const cadena: Proveedor[] = [];
  for (const nombre of nombres) {
    // Repetido en la variable («groq,groq») no son dos intentos: es una errata.
    if (cadena.some((p) => p.nombre === nombre)) continue;
    const clave = PROVEEDORES[nombre].clave();
    if (!clave) continue;
    cadena.push({
      nombre,
      url: PROVEEDORES[nombre].url,
      clave,
      modelo: PROVEEDORES[nombre].modelo(),
    });
  }
  return cadena;
}

/**
 * Cuánto se espera según el tipo de llamada.
 *
 * Elegir una acción es una respuesta corta y tiene que sentirse instantánea;
 * redactar un texto da más margen; una tanda de ideas es lo más largo. El
 * navegador espera un poco MÁS que estos números —lo pone el cliente— para que
 * quien corte sea siempre el servidor y la persona reciba un mensaje escrito y
 * no un error de red pelado.
 */
export const ESPERA = {
  accion: 20_000,
  texto: 35_000,
  ideas: 110_000,
} as const;

/**
 * Cuántos tokens se le regalan al modelo para pensar, aparte de los de la
 * respuesta. Solo se suman cuando el modelo elegido razona.
 */
const RAZONAMIENTO = 1024;

/**
 * Cuántas veces se reintenta con el MISMO proveedor cuando contesta 429.
 *
 * UNA, y con tope de espera, y solo cuando no hay respaldo detrás. El 429 por
 * tokens-por-minuto se cura solo —el cupo se renueva cada minuto—, así que
 * esperar lo que el proveedor pide y volver a intentar rescata la conversación
 * en vez de mandarla a la bandeja. Pero el webhook de WhatsApp corre dentro de
 * una función de Vercel con 60 segundos (`maxDuration` en
 * `api/whatsapp/webhook/route.ts`) y el bot puede dar hasta tres vueltas al
 * modelo: si aquí se esperara «lo que haga falta», la función se cortaría a la
 * mitad y el paciente se quedaría sin respuesta Y sin aviso, que es peor que
 * escalar.
 *
 * Con Gemini configurado detrás, esta espera no se hace: pasar al segundo
 * proveedor es instantáneo y seguro, mientras esperar es tiempo regalado del
 * presupuesto de la función para volver a tocar la misma puerta cerrada.
 */
const REINTENTOS_POR_RITMO = 1;

/**
 * Lo mínimo que hace falta para que valga la pena llamar al respaldo.
 *
 * El presupuesto de tiempo es UNO para todo el turno, no uno por proveedor: si
 * cada uno arrancara con los 20 segundos enteros, un timeout de Groq seguido de
 * otro de Gemini se comería 40 de los 60 segundos del webhook en una sola de las
 * tres vueltas, y la función moriría a mitad de la segunda. Así que el respaldo
 * hereda lo que sobró; si lo que sobró no alcanza ni para esto, se escala ya en
 * vez de empezar una llamada que se va a cortar.
 */
const MINIMO_PARA_INTENTAR_MS = 3_000;

/**
 * Lo máximo que se espera antes de rendirse, en milisegundos.
 *
 * Si Groq pide más que esto es que el cupo está realmente agotado —no un pico—,
 * y entonces lo honesto es escalar enseguida en vez de tener al paciente
 * mirando el «escribiendo…» para acabar igual.
 */
const TOPE_DE_ESPERA_MS = 5_000;

/** Cuántos milisegundos pide esperar el proveedor, o `null` si pide demasiado. */
function cuantoPideEsperar(respuesta: Response): number | null {
  /*
   * `retry-after` viene en SEGUNDOS y puede traer decimales («0.52»), que es lo
   * normal en el tope por tokens: el cupo se repone poco a poco dentro del
   * minuto. Si no viene la cabecera se espera un segundo, que es el orden de
   * magnitud de este límite; esperar más sería adivinar.
   */
  const dicho = Number.parseFloat(respuesta.headers.get('retry-after') ?? '');
  const ms = Number.isFinite(dicho) && dicho >= 0 ? Math.ceil(dicho * 1000) : 1_000;
  return ms <= TOPE_DE_ESPERA_MS ? ms : null;
}

const dormir = (ms: number) => new Promise((seguir) => setTimeout(seguir, ms));

/**
 * ¿El modelo que va a contestar piensa antes de escribir?
 *
 * Se mira el NOMBRE y no una lista fija de modelos: la lista de Groq cambia
 * cada pocos meses —el `llama-3.3-70b-versatile` que usábamos ya se retiró— y
 * una lista cerrada obliga a tocar código cada vez. Si algún día se vuelve a
 * un modelo que no razona, esto da `false` solo y no hay nada que cambiar.
 *
 * `gemini-2.5` y `gemini-3` entran porque esa familia también razona, y en los
 * dos sitios importa lo mismo: los tokens que gasta pensando salen del tope de
 * la respuesta, así que hay que ampliarlo o el modelo se queda sin presupuesto
 * a mitad de pensar y devuelve una respuesta VACÍA —un fallo que no da error ni
 * dice nada, el más difícil de leer de todos—.
 */
function modeloQueRazona(modelo: string): boolean {
  return /gpt-oss|reason|think|qwen3|gemini-2\.5|gemini-3/i.test(modelo);
}

export interface MensajeGroq {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
    /**
     * Lo que el proveedor cuelga de su propia llamada y quiere de vuelta.
     *
     * Gemini 3 mete aquí una firma de su razonamiento
     * (`extra_content.google.thought_signature`) y, si en la vuelta siguiente
     * no se la devuelves, rechaza la petición entera con un 400. No es un
     * adorno: es cómo enlaza lo que pensó antes de pedir la herramienta con lo
     * que va a escribir después.
     *
     * Por eso el turno del modelo se guarda y se reenvía TAL CUAL en vez de
     * reconstruirlo a partir del nombre y los argumentos, que es lo que se
     * hacía: reconstruido se pierde este campo, y la conversación se cortaba en
     * la segunda vuelta —justo cuando el bot ya había mirado la agenda y le
     * faltaba contestar—.
     */
    extra_content?: unknown;
  }>;
  tool_call_id?: string;
}

/** ¿Esta llamada trae la firma que Gemini exige de vuelta? */
function traeFirma(llamada: NonNullable<MensajeGroq['tool_calls']>[number]): boolean {
  const extra = llamada.extra_content as { google?: { thought_signature?: unknown } } | undefined;
  return Boolean(extra?.google?.thought_signature);
}

/**
 * La conversación, acomodada al proveedor que la va a leer.
 *
 * Existe por el caso que da sentido a todo el relevo: que Groq se quede sin
 * cupo A MITAD de conversación. El bot da hasta tres vueltas al modelo por
 * mensaje, y si la primera la contestó Groq pidiendo una herramienta, lo que
 * llega a Gemini en la segunda es un turno con una llamada que NUNCA va a
 * llevar la firma que Gemini exige —no existe, la escribió otro proveedor—.
 * Sin esto, el relevo salvaría la primera vuelta y moriría en la segunda, que
 * es la que de verdad importa: la que ya tiene los horarios en la mano.
 *
 * Así que cuando el turno no trae lo que este proveedor pide, la conversación
 * se APLANA: el turno con la llamada se convierte en una frase normal y el
 * resultado de la herramienta pasa a contarse como un dato más. Se pierde la
 * forma, no el contenido: el modelo sigue sabiendo qué horas hay libres y
 * quién es la persona. Y es lo único que funciona cuando los dos lados de la
 * conversación los escribieron proveedores distintos.
 */
function acomodarAlProveedor(mensajes: MensajeGroq[], proveedor: Proveedor): MensajeGroq[] {
  const conLlamadas = mensajes.filter((m) => m.tool_calls?.length);

  if (proveedor.nombre !== 'gemini') {
    /*
     * Fuera de Gemini, la firma es basura que no entiende nadie. Se quita, y no
     * por limpieza: un campo que el proveedor no conoce es un 400 esperando, y
     * este viaje —de un turno de Gemini a Groq— ocurre cada vez que el relevo
     * va al revés.
     */
    if (!conLlamadas.some((m) => m.tool_calls?.some((l) => l.extra_content !== undefined))) {
      return mensajes;
    }
    return mensajes.map((m) =>
      m.tool_calls?.length
        ? {
            ...m,
            tool_calls: m.tool_calls.map(({ extra_content: _fuera, ...resto }) => resto),
          }
        : m,
    );
  }

  // Gemini con todas sus firmas puestas: se le manda su conversación intacta.
  if (conLlamadas.every((m) => m.tool_calls?.every(traeFirma))) return mensajes;

  const aplanados: MensajeGroq[] = [];
  for (const mensaje of mensajes) {
    if (mensaje.role === 'assistant' && mensaje.tool_calls?.length) {
      aplanados.push({
        role: 'assistant',
        content: mensaje.content?.trim() || 'Déjame consultarlo en el sistema del centro.',
      });
      continue;
    }
    if (mensaje.role === 'tool') {
      const dato = `Dato del sistema (no lo escribió la persona, no lo repitas literal): ${mensaje.content ?? ''}`;
      const anterior = aplanados[aplanados.length - 1];
      /*
       * Dos resultados seguidos se juntan en UNO. Si se dejaran sueltos saldrían
       * dos turnos de «usuario» pegados, que es una conversación que no existe
       * —nadie habla dos veces sin que le contesten— y que algunos modelos leen
       * mal o rechazan.
       */
      if (anterior?.role === 'user' && anterior.content?.startsWith('Dato del sistema')) {
        anterior.content = `${anterior.content}\n${dato}`;
      } else {
        aplanados.push({ role: 'user', content: dato });
      }
      continue;
    }
    aplanados.push(mensaje);
  }
  return aplanados;
}

export interface RespuestaGroq {
  texto: string;
  /**
   * El `id` viaja aunque el asistente del panel no lo use.
   *
   * Lo necesita el bot público, que es el único que ejecuta las herramientas
   * del lado del servidor y le devuelve el resultado al modelo para que redacte:
   * ese mensaje de vuelta va con `role: 'tool'` y hay que decirle a qué llamada
   * contesta. Sin el `id` no hay forma de emparejarlos y el modelo responde a
   * ciegas o rechaza la conversación entera.
   */
  llamadas: Array<{ id: string; nombre: string; argumentos: Record<string, unknown> }>;
  /**
   * Cuántas llamadas se tiraron por venir ilegibles.
   *
   * Hace falta distinguirlo de «no pidió ninguna herramienta», que es otra cosa
   * completamente. Sin este número, un modelo que decía «voy a mirar la agenda»
   * y pedía la herramienta con los argumentos rotos se leía como un modelo que
   * terminó de escribir: se enviaba el «voy a mirar» al paciente, no se miraba
   * nada, y nadie quedaba avisado. El paciente esperando una respuesta que no
   * iba a llegar nunca.
   */
  ilegibles: number;
  /**
   * Quién contestó al final.
   *
   * No lo usa nadie para decidir nada —a la paciente no le importa qué motor la
   * atendió—, pero hace falta para saber si el relevo está funcionando. Sin
   * esto, «Gemini no entra nunca» y «Gemini entra en la mitad de los mensajes»
   * se ven igual desde fuera: las dos son conversaciones contestadas. Viaja al
   * log de cada llamada, que es donde se mira si hay que pagar el plan de Groq.
   */
  proveedor: NombreDeProveedor;
  /**
   * El turno del modelo TAL CUAL llegó, para devolvérselo sin tocar.
   *
   * Quien encadena vueltas —el bot— tiene que meter en la conversación el turno
   * en el que el modelo pidió la herramienta. Antes lo reconstruía con el
   * nombre y los argumentos, que parecía lo mismo y no lo era: Gemini cuelga de
   * su llamada una firma suya y exige que vuelva, así que un turno rehecho a
   * mano le llega incompleto y rechaza la petición entera.
   *
   * Reenviando esto se acaba el problema para cualquier proveedor, incluidos
   * los campos que todavía no sabemos que existen.
   */
  crudo: MensajeGroq;
}

export class ErrorDeIA extends Error {
  constructor(
    message: string,
    /**
     * `ritmo` va aparte de `proveedor` porque NO es una avería: es el plan
     * gratuito de Groq cortando por consultas por minuto. Se arregla esperando
     * unos segundos, y decirle a la gente «la IA no está disponible» cuando lo
     * único que pasa es eso la manda a buscar un problema que no existe.
     */
    readonly causa: 'apagada' | 'timeout' | 'proveedor' | 'formato' | 'ritmo',
    /**
     * QUÉ pasó exactamente, en pocas palabras y sin nada del paciente dentro.
     *
     * Esto existe por un fallo real que costó una tarde de adivinar. En el panel
     * de WhatsApp una conversación quedó marcada con «La IA falló (proveedor).»
     * y nada más. Debajo de esa única frase caben tres averías que no tienen
     * nada que ver entre sí y que se arreglan de tres maneras distintas:
     *
     *   · la red no llegó a Groq (ECONNREFUSED, socket cortado) → es la red;
     *   · Groq contestó 500 o 503 → es Groq, y se arregla esperando;
     *   · Groq contestó 400 `tool_use_failed` → el modelo llamó a una
     *     herramienta con argumentos que nuestro JSON Schema rechaza, y eso lo
     *     arreglamos NOSOTROS cambiando el esquema.
     *
     * Con «proveedor» a secas las tres se ven iguales en la bandeja, así que la
     * única forma de saber cuál fue era tener los logs de Vercel delante en el
     * momento justo. Aquí viaja el código HTTP y el `type`/`code` que devolvió
     * Groq, que es exactamente lo que distingue las tres.
     *
     * Lo que NO viaja es el cuerpo del error: Groq mete dentro parte del prompt,
     * y el prompt lleva lo que escribió el paciente. Eso se queda fuera tanto de
     * aquí como del log, igual que ya estaba decidido más abajo.
     */
    readonly detalle?: string,
  ) {
    super(message);
    this.name = 'ErrorDeIA';
  }
}

/**
 * ¿Está el modo IA encendido y con al menos una clave puesta?
 *
 * «Al menos una» y no «la de Groq»: con la cadena de proveedores, un centro que
 * solo tenga la clave de Gemini tiene IA perfectamente, y exigir la de Groq
 * dejaría el modo apagado sin que nada explicara por qué.
 */
export function iaDisponible(): boolean {
  /*
   * El `Boolean` no sobra: con `&&` a secas, si la variable no está puesta
   * esto devuelve `undefined` en vez de `false`, y al serializarlo a JSON la
   * clave desaparece de la respuesta. La pantalla recibía un hueco donde
   * esperaba un sí o un no.
   */
  return Boolean(env.AI_AGENT_ENABLED) && cadenaDeProveedores().length > 0;
}

interface Opciones {
  mensajes: MensajeGroq[];
  herramientas?: unknown[];
  /**
   * Si se le deja elegir herramienta o se le prohíbe.
   *
   * `'none'` existe para un caso concreto: la última vuelta del bot, donde hay
   * que obligarle a escribir y no a pedir otra herramienta. Prohibírselo así
   * —con las definiciones PUESTAS y la elección cerrada— no es lo mismo que
   * quitarle la lista de herramientas, y la diferencia importa:
   *
   * Si se le quitan, la conversación que se le manda sigue llevando dentro los
   * turnos `assistant` con `tool_calls` y sus resultados de las vueltas
   * anteriores. Un modelo que ve eso tiende a pedir otra herramienta, y Groq
   * entonces valida esa llamada contra `request.tools` —que ya no está— y
   * rechaza la petición ENTERA con un 400. No devuelve una respuesta que
   * podamos aprovechar: devuelve un error, y el paciente lee «en este momento
   * no puedo atenderte».
   *
   * Con `tool_choice: 'none'` las definiciones viajan, la llamada no puede
   * ocurrir, y el modelo está obligado a redactar. Cuesta lo que pesan las
   * definiciones (unos 1.500 caracteres) en la última vuelta, y solo cuando se
   * llega a ella.
   */
  eleccion?: 'auto' | 'none';
  espera?: number;
  /** Entre 0 y 1. Para elegir una acción va bajo: no se quiere creatividad. */
  temperatura?: number;
  maxTokens?: number;
}

/**
 * Una pregunta al modelo, con relevo.
 *
 * Se intenta con el primer proveedor de la cadena y, si no pudo, con el
 * siguiente. Lo que sale de aquí ya está desmenuzado en texto y llamadas a
 * herramientas. Si NINGUNO pudo, sale como `ErrorDeIA` con su causa, para que
 * quien llame decida si cae al respaldo por reglas o avisa.
 */
export async function preguntarle(opciones: Opciones): Promise<RespuestaGroq> {
  if (!iaDisponible()) throw new ErrorDeIA('El modo IA está apagado', 'apagada');

  const cadena = cadenaDeProveedores();
  const espera = opciones.espera ?? ESPERA.accion;

  /*
   * El reloj arranca UNA vez, aquí, y no en cada proveedor. Ver
   * `MINIMO_PARA_INTENTAR_MS`: el presupuesto es del turno, no de cada intento.
   */
  const limite = Date.now() + espera;

  /*
   * Lo que falló en cada puerta, en orden, para que la bandeja lo cuente
   * entero. «429 en Groq y 400 en Gemini» y «la red no llegó a ninguno» se
   * arreglan de maneras distintas, y con un solo detalle —el del último— no
   * hay forma de distinguirlas: quedaría escrito que falló Gemini, cuando lo
   * que de verdad pasó fue que se agotó el cupo de Groq.
   */
  const fallos: string[] = [];
  let ultimo: ErrorDeIA | null = null;

  for (let i = 0; i < cadena.length; i += 1) {
    const proveedor = cadena[i];
    const hayRespaldo = i + 1 < cadena.length;

    const queda = limite - Date.now();
    if (queda < MINIMO_PARA_INTENTAR_MS) {
      fallos.push(`${proveedor.nombre}: ya no quedaba tiempo`);
      break;
    }

    try {
      const respuesta = await unaLlamada(proveedor, opciones, Math.min(espera, queda), hayRespaldo);
      // Solo se anota cuando contestó el respaldo: el camino normal no es noticia.
      if (i > 0) log.warn('contestó el proveedor de respaldo', { proveedor: proveedor.nombre });
      return respuesta;
    } catch (fallo) {
      // Un fallo que no es nuestro —un error de programación— no se traga.
      if (!(fallo instanceof ErrorDeIA)) throw fallo;
      ultimo = fallo;
      fallos.push(`${proveedor.nombre}: ${fallo.detalle ?? fallo.causa}`);
      if (hayRespaldo) {
        log.warn('se pasa al proveedor de respaldo', {
          falló: proveedor.nombre,
          causa: fallo.causa,
          sigue: cadena[i + 1].nombre,
        });
      }
    }
  }

  /*
   * La causa que sube es la del ÚLTIMO que falló, porque es la que describe el
   * estado en el que quedó la petición. El detalle, en cambio, lleva las dos: la
   * causa decide la frase que lee la persona, el detalle es para quien arregla.
   */
  throw new ErrorDeIA(
    ultimo?.message ?? 'Ningún proveedor de IA contestó',
    ultimo?.causa ?? 'proveedor',
    fallos.join(' · ') || 'sin proveedores',
  );
}

/**
 * Una llamada a UN proveedor, con su límite de tiempo.
 *
 * `hayRespaldo` dice si detrás viene otro proveedor. Solo cambia una cosa: si
 * hay respaldo, un 429 no se espera —se pasa el turno al siguiente, que es más
 * rápido y más seguro—; si no lo hay, se espera lo que pida y se reintenta una
 * vez, que es la única carta que queda.
 */
async function unaLlamada(
  proveedor: Proveedor,
  {
    mensajes,
    herramientas,
    eleccion = 'auto',
    temperatura = 0.2,
    maxTokens = 1024,
  }: Opciones,
  espera: number,
  hayRespaldo: boolean,
): Promise<RespuestaGroq> {
  const razona = modeloQueRazona(proveedor.modelo);

  /*
   * El bucle existe SOLO para el 429 por ritmo. Cualquier otro fallo sale a la
   * primera: un 400 por un argumento mal formado o un 503 de Groq no mejoran
   * porque se repitan, y repetirlos solo gasta el tiempo de la función.
   *
   * El reloj de corte se crea DENTRO de cada intento a propósito: un
   * `AbortSignal.timeout` empieza a contar al crearse, así que uno compartido
   * dejaría al segundo intento con lo que sobró del primero —y a veces con
   * nada, abortando antes de salir—.
   */
  let intentosPorRitmo = 0;
  let bruto: Response;

  for (;;) {
    const corte = AbortSignal.timeout(espera);

    try {
      bruto = await fetch(proveedor.url, {
        method: 'POST',
        signal: corte,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${proveedor.clave}`,
        },
        body: JSON.stringify({
          model: proveedor.modelo,
          messages: acomodarAlProveedor(mensajes, proveedor),
          temperature: temperatura,
          /*
           * `max_completion_tokens` y no `max_tokens`: el segundo es el nombre
           * viejo, que Groq todavía acepta pero ya marcó como obsoleto.
           *
           * El añadido de RAZONAMIENTO no sobra. Los modelos que razonan gastan
           * tokens pensando ANTES de escribir, y ese gasto sale del mismo tope.
           * Con el tope pelado, el modelo se queda sin presupuesto pensando y
           * devuelve una respuesta vacía —que es un fallo difícil de leer: ni da
           * error ni dice nada—. Así, el texto que de verdad se ve conserva su
           * presupuesto entero.
           */
          max_completion_tokens: maxTokens + (razona ? RAZONAMIENTO : 0),
          /*
           * «low» a propósito: aquí no se le pide al modelo que resuelva un
           * problema, se le pide que elija una acción o redacte un párrafo. Más
           * razonamiento sería más espera y más tokens del cupo gratuito, que en
           * Groq se mide por minuto.
           */
          ...(razona ? { reasoning_effort: 'low' } : {}),
          ...(herramientas?.length ? { tools: herramientas, tool_choice: eleccion } : {}),
        }),
      });
    } catch (fallo) {
      const porTiempo = fallo instanceof Error && fallo.name === 'TimeoutError';
      /*
       * De un fallo de red se guarda el NOMBRE y el CÓDIGO, no el mensaje entero.
       * `ECONNREFUSED` o `UND_ERR_SOCKET` dicen lo que hay que saber —no se llegó
       * a hablar con Groq— en dos palabras, y no arrastran la URL ni cabeceras.
       */
      const red = (() => {
        if (porTiempo) return `espera de ${espera} ms agotada`;
        if (!(fallo instanceof Error)) return 'fallo sin forma de error';
        /*
         * El código de red vive casi siempre en `cause`, no en el error de
         * arriba: `fetch` rechaza con un `TypeError: fetch failed` y es su `cause`
         * la que lleva el `ECONNREFUSED`, el `ENOTFOUND` o el `UND_ERR_SOCKET`.
         * Sin mirar ahí, el detalle que llega a la bandeja dice «TypeError» y no
         * distingue un DNS caído de un socket cortado a mitad.
         */
        const codigoDe = (x: unknown) =>
          x && typeof x === 'object' && typeof (x as { code?: unknown }).code === 'string'
            ? (x as { code: string }).code
            : null;
        const codigo = codigoDe(fallo) ?? codigoDe((fallo as Error & { cause?: unknown }).cause);
        return [fallo.name, codigo].filter(Boolean).join('/') || 'fallo de red';
      })();
      log.error('el proveedor no respondió', {
        proveedor: proveedor.nombre,
        causa: porTiempo ? 'timeout' : 'red',
        detalle: red,
      });
      throw new ErrorDeIA(
        `${proveedor.nombre} no respondió`,
        porTiempo ? 'timeout' : 'proveedor',
        red,
      );
    }

    if (!bruto.ok) {
      /*
       * El cuerpo del error se queda en el log y NUNCA sube al usuario: trae el
       * modelo, a veces parte del prompt, y siempre un tono que no es el del
       * centro. Arriba se traduce a una frase corta en español.
       */
      const detalle = await bruto.text().catch(() => '');
      /*
       * Del cuerpo del error solo sale el TIPO y el código, nunca el texto
       * entero: Groq devuelve dentro parte del prompt, y el prompt lleva lo que
       * acabó de teclear la recepcionista —el nombre o la cédula de un
       * paciente—. Eso acabaría en los logs de Vercel, que es justo lo que se
       * comparte cuando algo se depura.
       */
      let resumen = 'sin detalle';
      try {
        /*
         * `status` además de `type`/`code` porque los dos proveedores no nombran
         * igual sus averías. Groq manda `{"error":{"type":"...","code":"..."}}`
         * y Gemini manda `{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}`:
         * mirando solo los campos de Groq, todo fallo de Gemini llegaba a la
         * bandeja como «sin detalle», que es justo lo que este campo existe para
         * no volver a tener. El `code` numérico se deja fuera porque repite el
         * HTTP que ya va delante.
         *
         * Y el cuerpo puede venir envuelto en un ARRAY —`[{"error":{…}}]`—, que
         * es lo que devuelve Gemini en los 404. Eso no es un detalle de estilo:
         * buscando `.error` en la raíz de un array no se encuentra nada, y el
         * primer 404 de verdad que nos llegó —el modelo retirado— se leyó en la
         * bandeja como «HTTP 404 sin detalle», o sea sin la única frase que
         * decía qué hacer.
         */
        interface CuerpoDeError {
          error?: { type?: string; code?: string | number; status?: string; message?: string };
        }
        const leido = JSON.parse(detalle) as CuerpoDeError | CuerpoDeError[];
        const malo = (Array.isArray(leido) ? leido[0]?.error : leido?.error) ?? null;

        const partes: Array<string | null | undefined> = [
          malo?.type,
          malo?.status,
          typeof malo?.code === 'string' ? malo.code : null,
        ];
        /*
         * En un 404 —y SOLO en un 404— se añade el mensaje recortado. El mensaje
         * se deja fuera en todo lo demás porque ahí dentro viaja parte de lo que
         * se le mandó al modelo, y eso lleva lo que escribió el paciente. Pero un
         * 404 habla del MODELO, no de la conversación, y ese texto es justo el
         * que hace falta: «este modelo ya no está disponible, usa este otro» se
         * arregla cambiando una variable, mientras «HTTP 404 NOT_FOUND» manda a
         * alguien a revisar la red durante media hora.
         */
        if (bruto.status === 404 && typeof malo?.message === 'string') {
          partes.push(malo.message.replace(/\s+/g, ' ').slice(0, 140));
        }
        resumen = partes.filter(Boolean).join('/') || 'sin detalle';
      } catch {
        resumen = 'cuerpo ilegible';
      }
      log.error('el proveedor devolvió error', {
        proveedor: proveedor.nombre,
        estado: bruto.status,
        tipo: resumen,
      });
      /*
       * El código HTTP y el tipo van JUNTOS en el detalle, y en ese orden, porque
       * leídos juntos son un diagnóstico: «400 invalid_request_error/tool_use_failed»
       * dice que el esquema de una herramienta rechazó lo que escribió el modelo, y
       * «503 internal_server_error» dice que hay que esperar. Separados no dicen
       * nada: hay 400 que son culpa nuestra y 400 que son del modelo.
       */
      const queDevolvio = `HTTP ${bruto.status} ${resumen}`;
      /*
       * 429 es el fallo más probable de todos con el plan gratuito: son 30
       * consultas y 8.000 tokens por minuto para toda la clínica, y cada mensaje
       * del chat sube unos 2.000 porque lleva las doce herramientas dentro. Tres
       * o cuatro mensajes seguidos y Groq corta.
       *
       * Qué se hace con él depende de si hay respaldo detrás.
       *
       * SIN respaldo —solo Groq configurado— se espera lo que pida y se intenta
       * UNA vez más: el cupo por minuto se repone solo, así que la mayoría de
       * estos 429 son un bache de segundos y no una pared, y esperar es la única
       * carta que queda. Lo que no se hace es esperar más de `TOPE_DE_ESPERA_MS`
       * ni reintentar dos veces: con el webhook corriendo dentro de 60 segundos,
       * insistir acabaría cortando la función a la mitad, y entonces el paciente
       * no recibe ni respuesta ni aviso.
       *
       * CON respaldo no se espera nada: se sale ya y arriba se llama a Gemini,
       * que contesta igual y no tiene esta pared. Dormir aquí sería gastar
       * segundos del presupuesto del turno para volver a tocar la misma puerta
       * cerrada, teniendo la de al lado abierta.
       */
      if (bruto.status === 429 && !hayRespaldo && intentosPorRitmo < REINTENTOS_POR_RITMO) {
        const espera429 = cuantoPideEsperar(bruto);
        if (espera429 !== null) {
          intentosPorRitmo += 1;
          log.warn('el proveedor pidió esperar por ritmo; se reintenta', {
            proveedor: proveedor.nombre,
            ms: espera429,
          });
          await dormir(espera429);
          continue;
        }
      }

      throw new ErrorDeIA(
        `${proveedor.nombre} respondió ${bruto.status}`,
        bruto.status === 429 ? 'ritmo' : 'proveedor',
        queDevolvio,
      );
    }

    break;
  }

  let datos: {
    choices?: Array<{ message?: MensajeGroq; finish_reason?: string }>;
  };
  try {
    datos = (await bruto.json()) as typeof datos;
  } catch {
    throw new ErrorDeIA(
      `${proveedor.nombre} devolvió algo que no es JSON`,
      'formato',
      'respuesta 200 que no es JSON',
    );
  }

  const mensaje = datos.choices?.[0]?.message;
  if (!mensaje) {
    throw new ErrorDeIA(
      `${proveedor.nombre} devolvió una respuesta vacía`,
      'formato',
      'JSON sin choices[0].message',
    );
  }

  const llamadas: RespuestaGroq['llamadas'] = [];
  /*
   * Las llamadas del turno crudo que SÍ se entendieron, con su `id` ya puesto.
   *
   * Hacen falta aparte porque el turno crudo se reenvía tal cual en la vuelta
   * siguiente, y ahí dentro cada llamada tiene que cumplir dos cosas: llevar el
   * mismo `id` con el que se contesta su resultado, y no estar si no se va a
   * contestar. Una llamada ilegible no se ejecuta, así que nadie le va a
   * mandar su `role: 'tool'`, y un turno con una llamada sin respuesta es un
   * 400 en los dos proveedores.
   */
  const conservadas: NonNullable<MensajeGroq['tool_calls']> = [];
  let ilegibles = 0;
  for (const llamada of mensaje.tool_calls ?? []) {
    /*
     * El `id` se rellena si no viene. Groq casi siempre lo manda, pero cuando
     * no lo hace el daño es desproporcionado: el turno del assistant viaja sin
     * `id` y el resultado sin `tool_call_id` —`JSON.stringify` borra los
     * `undefined`—, y la petición siguiente se rechaza entera con un 400
     * `tool_use_failed`. En el chat eso sale como «no estoy disponible», o sea
     * como una caída del proveedor que no ha ocurrido.
     *
     * Un identificador inventado por nosotros vale igual: lo único que se
     * comprueba al otro lado es que el del turno y el del resultado coincidan.
     */
    const id =
      typeof llamada.id === 'string' && llamada.id ? llamada.id : `call_${llamadas.length}`;
    /*
     * Los argumentos vienen como texto JSON, y a veces vienen rotos. Una
     * llamada ilegible se descarta y se sigue: vale más contestar sin acción
     * que reventar la petición entera.
     */
    try {
      /*
       * Casi siempre `arguments` es TEXTO con JSON dentro, que es lo que manda
       * el formato. Pero el punto de entrada compatible de Gemini traduce desde
       * su formato propio —donde los argumentos ya son un objeto— y en algunas
       * versiones los deja pasar sin volver a serializar. Pasárselos a
       * `JSON.parse` entonces revienta, y la llamada se contaba como ilegible:
       * el bot decía «voy a mirar la agenda» y no miraba nada. Si ya vienen
       * desmenuzados, se usan tal cual.
       */
      const crudos: unknown = llamada.function.arguments;
      const argumentos = (
        crudos && typeof crudos === 'object'
          ? crudos
          : JSON.parse((crudos as string) || '{}')
      ) as Record<string, unknown>;
      llamadas.push({ id, nombre: llamada.function.name, argumentos });
      conservadas.push({ ...llamada, id });
    } catch {
      ilegibles += 1;
      log.error('argumentos ilegibles', { herramienta: llamada.function.name });
    }
  }

  /*
   * UNA RESPUESTA 200 SIN TEXTO Y SIN HERRAMIENTAS (1/12, (nombre), (nombre),
   * (nombre), (nombre)). No es un error para el proveedor, así que antes no se
   * pasaba al de respaldo: el turno seguía vacío, el rescate salía vacío
   * también y el paciente leía «no alcancé a responderle». Si hay otro
   * proveedor detrás, una respuesta vacía se trata como un fallo y se le
   * pregunta a él. Si es el último, se devuelve vacía como siempre y arriba
   * se rescata. El `finish_reason` queda en el registro: «length» dice que
   * se le acabó el presupuesto razonando.
   */
  const fin = datos.choices?.[0]?.finish_reason ?? 'sin finish_reason';
  if (!(mensaje.content ?? '').trim() && !llamadas.length && !ilegibles) {
    log.warn('el proveedor contestó vacío', { proveedor: proveedor.nombre, fin, hayRespaldo });
    if (hayRespaldo) {
      throw new ErrorDeIA(
        `${proveedor.nombre} devolvió una respuesta vacía`,
        'formato',
        `200 sin texto ni herramientas (${fin})`,
      );
    }
  }

  return {
    texto: (mensaje.content ?? '').trim(),
    llamadas,
    ilegibles,
    proveedor: proveedor.nombre,
    /*
     * Si TODAS las llamadas vinieron rotas, el turno se queda sin ninguna: con
     * las rotas dentro sería un turno que pide algo que nadie va a contestar, y
     * eso es un 400 en la vuelta siguiente.
     */
    /*
     * El `role` se pone a mano aunque venga: si el proveedor lo omitiera, este
     * turno entraría en la conversación sin decir quién habla, y lo que se
     * rompe entonces no es esta llamada sino la SIGUIENTE —el modelo lee un
     * turno sin dueño—. Lo pilló una prueba vieja cuando el turno pasó a
     * reenviarse tal cual en vez de rehacerse.
     */
    crudo: {
      ...mensaje,
      role: 'assistant',
      tool_calls: conservadas.length ? conservadas : undefined,
    },
  };
}
