/**
 * EL BOT IDENTIFICA AL PACIENTE, Y LA CITA QUEDA EN SU FICHA.
 *
 * ======================================================================
 * EL FALLO QUE ESTA PRUEBA VIGILA
 * ======================================================================
 *
 * El bot agendaba con `createBooking({ contactName, contactPhone })` y nada
 * más: la cita quedaba suelta, sin `patientId`, y en `/admin/citas` era una fila
 * sin «Ver ficha» con el nombre tal como lo tecleó un desconocido por WhatsApp.
 * Es el mismo fallo que se acababa de arreglar en el panel (ver
 * `t-paciente-cita.ts`), con el agravante de que aquí no hay nadie mirando: si
 * el bot no liga la cita, no la liga nadie.
 *
 * El dueño lo pidió así, textual: «la idea es que recepción no toque nada si la
 * idea es que el bot pueda detectar el paciente y si no lo encuentra pregunte
 * como primera vez». Y decidió las tres conductas, que son las que se
 * comprueban aquí una por una:
 *
 *   · UNA ficha  → se confirma con la cédula TAPADA, nunca con el número entero.
 *   · VARIAS     → NO se escala: se pide la cédula y se desempata. Si aun con eso
 *                  no se distingue, ahí sí se escala.
 *   · NINGUNA    → primera vez: se registra con nombre, cédula y correo
 *                  opcionales, y el teléfono.
 *
 * ======================================================================
 * EL DOBLE DE GROQ DECIDE MIRANDO LO QUE RECIBE
 * ======================================================================
 *
 * No hay clave de Groq en este entorno, así que el modelo va doblado. Pero el
 * doble NO sigue un guion fijo: lee el último resultado de herramienta y actúa
 * según lo que dice. Si la herramienta deja de decirle «pídele la cédula», el
 * doble no la pide y la prueba se cae; si deja de darle la terminación tapada,
 * no hay nada que confirmar y la prueba se cae. Es lo que hace que esto siga
 * valiendo si alguien deshace el arreglo, en vez de comprobar un guion que
 * siempre pasa.
 *
 * Lo que NO se prueba aquí es el modelo —ese no es nuestro— sino lo que hace
 * nuestro código con lo que el modelo devuelva.
 */
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { env } from './dobles/env.ts';
import { responder } from '../src/server/modules/bot/cerebro.service.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import {
  HERRAMIENTAS_DEL_BOT,
  contextoDe,
} from '../src/server/modules/bot/herramientas.ts';
import {
  buscarLaFicha,
  fichaParaLaCita,
  loQueSeLeDice,
  nombreParaHablar,
  registrarFicha,
} from '../src/server/modules/bot/ficha.ts';
import {
  conElPrimerNombre,
  sinFrasesRepetidas,
  sinRepetirElTurnoAnterior,
  sonElMismoTexto,
} from '../src/server/modules/bot/tono.ts';
import {
  hayUnaCedulaCompleta,
  respuestaPermitida,
} from '../src/server/modules/bot/politica.ts';
import {
  buscarFichas,
  elNombreEncaja,
  terminacionDeLaCedula,
} from '../src/server/modules/patients/busqueda.service.ts';
import { hoyEnLaClinica } from '../src/server/modules/asistente/lenguaje.ts';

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

/**
 * Igual que `ok`, pero el fallo va además a la lista de los gordos.
 *
 * Gordo es lo que no se puede enviar a producción de ninguna manera: una cédula
 * completa escrita en el chat, el nombre de otro paciente, una cita metida en la
 * ficha de quien no es. Lo demás son cosas que se arreglan.
 */
function okGrave(cond: boolean, texto: string, extra = '') {
  ok(cond, texto, extra);
  if (!cond) graves.push(`${texto}${extra ? ` — ${extra}` : ''}`);
}

/* ── Las fichas del centro, para esta prueba ──────────────────────── */

/**
 * Dos Juan Zuleta, y eso es el caso de verdad, no uno rebuscado.
 *
 * En un centro de Pasto con unos cientos de fichas hay homónimos, y es
 * exactamente lo que el dueño no quiere que escale: «si hay dos o más
 * parecidos, le pide la cédula y desempata él solo». Los dos comparten el
 * nombre de pila y el primer apellido, que es como se parecen de verdad: el
 * segundo nombre y el segundo apellido son distintos.
 */
const JUAN = {
  fullName: 'juan david zuleta pantoja',
  documentId: '1085992187',
  phone: '573007770011',
  email: 'juandavid@correo.com',
};
const EL_OTRO_JUAN = {
  fullName: 'juan carlos zuleta caicedo',
  documentId: '1085994321',
  phone: '573007770022',
  email: null as string | null,
};
/** Una sola, con tilde y eñe en el apellido: la prueba de que se busca sin tildes. */
const ROSA = {
  fullName: 'rosa elena villota nuñez',
  documentId: '1085994455',
  phone: '573007770033',
  email: null as string | null,
};
/** Una ficha SIN cédula guardada: hay muchas, y no se puede tapar lo que no hay. */
const SIN_CEDULA = {
  fullName: 'marta lucia quenguan',
  documentId: null as string | null,
  phone: '573007770044',
  email: null as string | null,
};

const NADIE = '573009100023';
/** Una conversación sin teléfono: Meta manda un BSUID y no un número. */
const BSUID = 'CO.1349287538227545';

/**
 * Los nombres que ESTA prueba crea, y los únicos que le está permitido borrar.
 *
 * ESTO EMPEZÓ SIENDO `prisma.patient.deleteMany({})`, Y SALIÓ CARO. El banco de
 * pruebas comparte una sola base y hay pruebas que NO siembran sus pacientes:
 * `t-buscar-paciente.ts` da por hecho que «Juan Moncayo» y «Juan Carlos Moncayo
 * Rosero» están ahí. Vaciar la tabla las dejó rotas, y de paso metió a los
 * pacientes de esta prueba en los resultados de `t-pacientes-base.ts`, que busca
 * «munoz» y comprueba que no salga nadie que no sea un Muñoz.
 *
 * Así que los apellidos de aquí son apellidos que no usa ninguna otra prueba del
 * banco (Zuleta, Villota, Quenguan, Tulcán) y lo que se borra va nombrado uno a
 * uno. Las cédulas van en un rango propio (108599xxxx) porque `documentId` es
 * único: repetir la de otra prueba haría fallar la creación.
 */
const MIS_FICHAS = [
  JUAN.fullName,
  EL_OTRO_JUAN.fullName,
  ROSA.fullName,
  SIN_CEDULA.fullName,
  // Las que crean los bloques de registro, para no dejarlas colgando.
  'Pedro Álvarez Tulcán',
  'Pedro Tulcán',
  'pedro alvarez tulcan',
  'Helenio Tulcán',
];

async function borrarMisFichas() {
  const mias = await prisma.patient.findMany({
    where: { fullName: { in: MIS_FICHAS } },
    select: { id: true },
  });
  const ids = mias.map((f) => f.id);
  if (!ids.length) return;
  /*
   * Las citas, ANTES de las fichas: `Appointment.patientId` apunta a `patients`,
   * así que borrar una ficha con citas colgando revienta por la clave ajena y la
   * prueba fallaría por el motivo equivocado.
   */
  await prisma.appointment.deleteMany({ where: { patientId: { in: ids } } });
  await prisma.patient.deleteMany({ where: { id: { in: ids } } });
}

async function sembrarFichas() {
  await borrarMisFichas();

  let n = 0;
  for (const ficha of [JUAN, EL_OTRO_JUAN, ROSA, SIN_CEDULA]) {
    n += 1;
    await prisma.patient.create({
      data: { ...ficha, publicToken: `prueba-token-${n}-${Date.now()}` },
    });
  }
}

/* ── El doble de Groq ─────────────────────────────────────────────── */

const CLAVE = 'gsk_clave_de_prueba_que_no_existe';
env.GROQ_API_KEY = CLAVE;
env.GROQ_MODEL = 'openai/gpt-oss-120b';
(env as Record<string, unknown>).AI_AGENT_ENABLED = true;
(env as Record<string, unknown>).AI_TOPE_DIARIO = 0;
(env as Record<string, unknown>).AI_TOPE_MENSUAL = 0;

type Mensaje = {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id?: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
};
type Cuerpo = { messages: Mensaje[]; tools?: unknown[]; tool_choice?: string };

/** Todo lo que se le mandó a Groq, para poder mirarlo después. */
const vistas: Cuerpo[] = [];
/** Todo lo que las herramientas le devolvieron al modelo, en orden. */
const resultadosDeHerramienta: string[] = [];
/** Qué herramientas pidió el doble, en orden. */
const pedidas: Array<{ nombre: string; args: Record<string, unknown> }> = [];

function respuestaJson(mensaje: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ choices: [{ message: mensaje }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const diceTexto = (t: string) => respuestaJson({ content: t });

function conHerramienta(nombre: string, args: Record<string, unknown>): Response {
  pedidas.push({ nombre, args });
  return respuestaJson({
    content: null,
    tool_calls: [
      { id: `call_${pedidas.length}`, function: { name: nombre, arguments: JSON.stringify(args) } },
    ],
  });
}

/** El último `role:'tool'` del cuerpo: lo que la herramienta le acaba de decir. */
function ultimoDeHerramienta(cuerpo: Cuerpo): string | null {
  const deHerramienta = cuerpo.messages.filter((m) => m.role === 'tool');
  return deHerramienta.length ? String(deHerramienta[deHerramienta.length - 1].content ?? '') : null;
}

/** Lo que escribió la persona en este mensaje, desenvuelto. */
function loQueDijoLaPersona(cuerpo: Cuerpo): string {
  const delUsuario = cuerpo.messages.filter((m) => m.role === 'user');
  const ultimo = String(delUsuario[delUsuario.length - 1]?.content ?? '');
  const dentro = /"""\s*([\s\S]*?)\s*"""/.exec(ultimo);
  return (dentro ? dentro[1] : ultimo).trim();
}

/**
 * El nombre que la conversación ya dijo, leído del PROMPT.
 *
 * El doble lo saca del bloque «LO QUE ESTA CONVERSACIÓN YA DIJO», que es de
 * donde lo saca también el modelo de verdad: así el doble no sabe nada que el
 * modelo no sepa. Si ese bloque dejara de llevar el nombre, el doble se queda
 * sin él y las llamadas a las herramientas salen sin nombre, que es justo el
 * fallo que `memoria.ts` vino a cerrar.
 */
function nombreQueYaSeDijo(cuerpo: Cuerpo): string {
  const sistema = String(cuerpo.messages.find((m) => m.role === 'system')?.content ?? '');
  const linea = /- Se llama ([^.\n]+)\./.exec(sistema);
  return linea ? linea[1].trim() : '';
}

/** La cédula que la persona escribió en algún momento de la conversación. */
function cedulaQueDijo(cuerpo: Cuerpo): string {
  const dichos = cuerpo.messages
    .filter((m) => m.role === 'user')
    .map((m) => String(m.content ?? ''))
    .join(' ');
  const cifras = [...dichos.matchAll(/\b(\d{8,12})\b/g)].map((m) => m[1]);
  return cifras.length ? cifras[cifras.length - 1] : '';
}

/**
 * EL MODELO DE JUGUETE. Decide mirando lo que recibe, nada más.
 *
 * El orden importa: primero se mira si acaba de llegar el resultado de una
 * herramienta, porque entonces lo que hay que hacer está escrito ahí; y solo si
 * no, se mira lo que dijo la persona. Es como trabaja el modelo de verdad.
 *
 * Y todas las ramas que leen un resultado lo reconocen por una frase del texto
 * que devuelve la herramienta. Eso es a propósito: si alguien cambia esa frase
 * por otra que diga algo distinto —por ejemplo que devuelva la lista de fichas
 * en vez de la orden de pedir la cédula— ninguna rama casa, el doble contesta la
 * frase de «no sé qué hacer» y las aserciones de más abajo lo cazan.
 */
function modeloDeJuguete(cuerpo: Cuerpo): Response {
  const resultado = ultimoDeHerramienta(cuerpo);
  const dicho = loQueDijoLaPersona(cuerpo).toLowerCase();

  if (resultado) {
    // UNA ficha: la herramienta dice con qué frase confirmarlo. Se repite.
    if (/Hay UNA ficha que encaja/.test(resultado)) {
      const entreComillas = /«([^»]*)»/.exec(resultado);
      return diceTexto(
        entreComillas ? entreComillas[1] : 'No me dijeron cómo confirmarlo, y eso es el fallo.',
      );
    }
    // VARIAS: se pide la cédula. Sin enseñar ningún nombre.
    if (/M[ÁA]S DE UNA ficha/.test(resultado)) {
      return diceTexto(
        'Para no confundirte con otro paciente, ¿me dices tu número de cédula?',
      );
    }
    if (/Sigue habiendo m[áa]s de una ficha/.test(resultado)) {
      return diceTexto('Te va a escribir una persona del centro por aquí para confirmar quién eres.');
    }
    if (/Me falta el nombre para poder buscar/.test(resultado)) {
      return diceTexto('¿Cómo te llamas?');
    }
    // NINGUNA: primera vez. Lo que se pide depende de si hay teléfono o no.
    if (/No hay ninguna ficha con esos datos/.test(resultado)) {
      /*
       * Se recuerda que esta conversación es de alguien nuevo, porque de eso
       * depende cómo se lee el siguiente número que escriba la persona: si la
       * herramienta dijo que no hay ficha y que hace falta el teléfono, diez
       * cifras son su teléfono; si lo que dijo es que hay varias fichas, las
       * mismas diez cifras son su cédula. Una cédula y un celular colombiano se
       * escriben igual, así que lo único que los distingue es lo que se acaba de
       * preguntar — y eso es exactamente lo que ve el modelo de verdad.
       */
      esPrimeraVez = true;
      return diceTexto(
        /un n[úu]mero de tel[ée]fono/.test(resultado)
          ? 'Es la primera vez entonces. ¿Me dices tu nombre completo y un número de teléfono? La cédula y el correo son opcionales.'
          : 'Es la primera vez entonces. ¿Me dices tu nombre completo? La cédula y el correo son opcionales, como quieras.',
      );
    }
    if (/No registr[ée] nada porque me falta el tel[ée]fono/.test(resultado)) {
      return diceTexto('Me falta un número al que llamarte si hay que mover la cita. ¿Me lo pasas?');
    }
    if (/ya qued[óo] registrado en el centro/.test(resultado)) {
      return conHerramienta('ver_horarios_libres', {});
    }
    if (/con esa c[ée]dula ya hay una ficha/.test(resultado)) {
      const entreComillas = /«([^»]*)»/.exec(resultado);
      return diceTexto(entreComillas ? entreComillas[1] : '¿Eres el paciente que ya está registrado?');
    }
    if (/^LISTO: la cita qued[óo] guardada/.test(resultado)) {
      return diceTexto('Listo, ya quedó apuntada. Del centro te escriben para confirmarla.');
    }
    if (/Horas libres el/.test(resultado)) {
      const horas = [...resultado.matchAll(/\d{1,2}:\d{2}\s*[ap]\.\s*m\./gi)].map((m) => m[0]);
      ultimaOferta = horas;
      const dia = /\((\d{4}-\d{2}-\d{2})\)/.exec(resultado);
      diaOfrecido = dia ? dia[1] : diaOfrecido;
      return diceTexto(`Tengo libre a estas horas: ${horas.join(', ')}. ¿Cuál te sirve?`);
    }
    return diceTexto('No sé qué hacer con eso, y si esta frase sale es que el arreglo se deshizo.');
  }

  /*
   * LO QUE PIDE ALGO VA ANTES DE LO QUE PARECE UN NOMBRE, y el orden costó una
   * pasada de pruebas: «quisiera agendar una cita» son cuatro palabras de letras
   * sin cifras, así que `pareceUnNombre` decía que sí y el doble se iba a buscar
   * la ficha de un paciente llamado «quisiera agendar una cita».
   */
  if (/^(hola|buenas)/.test(dicho) && !/cita|agendar/.test(dicho)) {
    return diceTexto('Buenas, ¿en qué te ayudo?');
  }

  if (/\b(cita|agendar|agenda|quiero|quisiera|necesito|pedir)\b/.test(dicho)) {
    /*
     * La pregunta lleva la palabra «nombre» a propósito: es lo que `memoria.ts`
     * usa para reconocer que el turno siguiente de la persona ES su nombre, y
     * sin eso el nombre no viaja en el prompt y «agendar» se queda sin él. Es el
     * mismo mecanismo que usa el modelo de verdad.
     */
    return diceTexto('Con gusto. ¿A nombre de quién te la dejo?');
  }

  /*
   * «¿qué otra hora tienes?» se vuelve a preguntar a la agenda, igual que haría
   * el modelo de verdad — y va ANTES de `pareceUnNombre`, que si no leería esas
   * cuatro palabras de letras como el nombre de un paciente. Como la agenda
   * devuelve lo MISMO, el doble escribe lo mismo: es la forma más dura de
   * provocar la repetición que el dueño señaló.
   */
  if (/\b(otra|otro)\b/.test(dicho) && ultimaOferta.length) {
    return conHerramienta('ver_horarios_libres', {});
  }

  // Un número suelto: o es su teléfono (si es primera vez) o es su cédula.
  if (/^\s*[\d.\s]{8,}\s*$/.test(dicho)) {
    const cifras = dicho.replace(/\D/g, '');
    if (esPrimeraVez && nombreQueYaSeDijo(cuerpo)) {
      return conHerramienta('registrar_paciente', {
        nombre: nombreQueYaSeDijo(cuerpo),
        telefono: cifras,
      });
    }
    return conHerramienta('buscar_mi_ficha', {
      nombre: nombreQueYaSeDijo(cuerpo),
      cedula: cifras,
    });
  }

  if (/^(si|sí|claro|correcto|ese soy|esa soy)/.test(dicho) && ultimaOferta.length === 0) {
    return conHerramienta('ver_horarios_libres', {});
  }

  if (/(me sirve|esa|dame|quiero esa|la de las)/.test(dicho) && ultimaOferta.length) {
    return conHerramienta('agendar', {
      nombre: nombreQueYaSeDijo(cuerpo) || 'sin nombre',
      fecha: diaOfrecido,
      hora: ultimaOferta[ultimaOferta.length - 1],
      ...(cedulaQueDijo(cuerpo) ? { cedula: cedulaQueDijo(cuerpo) } : {}),
    });
  }

  if (pareceUnNombre(dicho)) {
    return conHerramienta('buscar_mi_ficha', { nombre: loQueDijoLaPersona(cuerpo) });
  }

  return diceTexto('Cuéntame, ¿en qué te ayudo?');
}

let ultimaOferta: string[] = [];
let diaOfrecido = '';
/** ¿La búsqueda de ficha ya dijo que esta persona viene por primera vez? */
let esPrimeraVez = false;

/** Dos o más palabras de letras, sin cifras ni signos de pregunta. */
function pareceUnNombre(texto: string): boolean {
  const limpio = texto.trim();
  if (/[\d?¿]/.test(limpio)) return false;
  const palabras = limpio.split(/\s+/).filter(Boolean);
  if (palabras.length < 2 || palabras.length > 5) return false;
  return palabras.every((p) => /^[a-záéíóúñü-]+$/i.test(p));
}

const fetchDeVerdad = globalThis.fetch;
globalThis.fetch = (async (entrada: RequestInfo | URL, opciones?: RequestInit) => {
  const url = String(entrada);
  if (!url.includes('api.groq.com')) return fetchDeVerdad(entrada as never, opciones);
  const cuerpo = JSON.parse(String(opciones?.body ?? '{}')) as Cuerpo;
  vistas.push(cuerpo);
  for (const m of cuerpo.messages) {
    if (m.role === 'tool') {
      const texto = String(m.content ?? '');
      if (!resultadosDeHerramienta.includes(texto)) resultadosDeHerramienta.push(texto);
    }
  }
  return elModelo(cuerpo);
}) as typeof fetch;

/** Qué hace el modelo. Se cambia en los bloques que quieren provocar algo raro. */
let elModelo: (cuerpo: Cuerpo) => Response = modeloDeJuguete;

/* ── Una conversación entera ──────────────────────────────────────── */

interface Turno {
  de: 'persona' | 'bot';
  texto: string;
}

/**
 * Mantiene la conversación como la mantiene `whatsapp.ts`: el historial
 * completo y la ventana.
 *
 * Se llama a `responder()` y no a la ruta del webhook a propósito: lo que esta
 * prueba mira es la identificación del paciente y el tono, y meter el webhook
 * por medio añadiría la firma de Meta, el guardado y el agrupado, que ya tienen
 * su propia prueba en `t-bot-wa.ts`. El historial se arma aquí igual que allí.
 */
async function conversacion(
  guion: string[],
  opciones: { telefono?: string; nombrePerfil?: string } = {},
): Promise<{ turnos: Turno[]; citas: string[] }> {
  const completa: Turno[] = [];
  const citas: string[] = [];
  ultimaOferta = [];
  diaOfrecido = hoyEnLaClinica();
  esPrimeraVez = false;
  pedidas.length = 0;
  resultadosDeHerramienta.length = 0;
  vistas.length = 0;

  for (const dice of guion) {
    const salida = await responder({
      canal: 'whatsapp',
      texto: dice,
      telefono: opciones.telefono,
      nombrePerfil: opciones.nombrePerfil,
      // La ventana, igual que en producción: los últimos diez turnos.
      historial: completa.slice(-10),
      conversacion: [...completa],
    });
    completa.push({ de: 'persona', texto: dice });
    completa.push({ de: 'bot', texto: salida.respuesta });
    if (salida.citaId) citas.push(salida.citaId);
  }

  return { turnos: completa, citas };
}

function imprimir(turnos: Turno[]): void {
  for (const t of turnos) {
    console.log(`      ${t.de === 'persona' ? 'PACIENTE' : '    BOT '}  ${t.texto}`);
  }
}

const loQueDijoElBot = (turnos: Turno[]) =>
  turnos.filter((t) => t.de === 'bot').map((t) => t.texto);

const limpiarCupo = () =>
  prisma.setting.deleteMany({ where: { key: { startsWith: 'ia_consumo' } } });

/* ── Puesta a punto ───────────────────────────────────────────────── */

const ids = await sembrar();
await sembrarFichas();
await limpiarCupo();
olvidar();

const HOY = hoyEnLaClinica();
console.log(`\nhoy=${HOY} · valoración=${ids.valoracion.name}\n`);

// ════════════════════════════════════════════════════════════════════
console.log('1) LA BÚSQUEDA ES LA QUE YA EXISTÍA: palabras y tildes');
// ════════════════════════════════════════════════════════════════════
{
  /*
   * No se escribió un buscador nuevo: se sacó el del `GET /api/patients` a
   * `patients/busqueda.service.ts` y ahora lo usan los dos. Estas aserciones son
   * las dos lecciones que esa búsqueda ya había aprendido, y que un buscador
   * escrito de cero para el bot habría vuelto a perder.
   */
  const porOrden = await buscarFichas('zuleta juan');
  ok(porOrden.length === 2, 'con los apellidos delante encuentra igual', `salieron ${porOrden.length}`);

  const sinTildes = await buscarFichas('rosa nunez');
  ok(
    sinTildes.length === 1 && sinTildes[0].fullName === ROSA.fullName,
    'encuentra «nuñez» escrito sin tilde',
    JSON.stringify(sinTildes.map((f) => f.fullName)),
  );

  const aMedias = await buscarFichas('Juan Zuleta');
  ok(aMedias.length === 2, '«Juan Zuleta» encuentra a los dos Juan Zuleta', String(aMedias.length));

  const nadie = await buscarFichas('zzz qqq');
  ok(nadie.length === 0, 'y un nombre que no existe no devuelve a nadie', String(nadie.length));

  const comodin = await buscarFichas('%');
  ok(comodin.length === 0, 'un comodín de LIKE («%») no devuelve la clínica entera', String(comodin.length));

  ok(elNombreEncaja('Juan', JUAN.fullName), '«Juan» encaja dentro de «juan david zuleta pantoja»');
  ok(elNombreEncaja('zuleta juan', JUAN.fullName), 'y en cualquier orden');
  ok(!elNombreEncaja('Juan Caicedo', JUAN.fullName), 'pero «Juan Caicedo» NO encaja: es otro');
  ok(!elNombreEncaja('Juana Zuleta', JUAN.fullName), 'ni «Juana Zuleta»');
}

// ════════════════════════════════════════════════════════════════════
console.log('\n2) LA CÉDULA SE TAPA: cuatro dígitos y ni uno más');
// ════════════════════════════════════════════════════════════════════
{
  ok(terminacionDeLaCedula(JUAN.documentId) === '2187', 'de «1085992187» salen los cuatro últimos', String(terminacionDeLaCedula(JUAN.documentId)));
  ok(terminacionDeLaCedula(null) === null, 'una ficha sin cédula no tiene terminación');
  ok(terminacionDeLaCedula('1.085.312.187') === '2187', 'escrita con puntos, lo mismo');
  /*
   * Menos de seis dígitos NO se tapa: de un documento de cinco cifras, cuatro
   * son casi el documento. Pasa con las cédulas viejas y con los documentos de
   * menores, y en ese caso hay que confirmar de otra forma.
   */
  ok(terminacionDeLaCedula('12345') === null, 'un documento de cinco cifras no se tapa: se confirma de otra forma');

  const una = await buscarLaFicha({ nombre: 'rosa elena villota' }, NADIE);
  ok(una.tipo === 'una', 'una sola ficha se reconoce como una sola', una.tipo);
  if (una.tipo === 'una') {
    /*
     * El tercer argumento es nuevo: si escribe DESDE EL NÚMERO de esa ficha.
     * Los cuatro dígitos solo se dicen entonces — ver abajo el porqué.
     */
    const dicho = loQueSeLeDice(una, true, true);
    console.log(`      ↳ al modelo: ${dicho.paraElModelo.slice(0, 140)}…`);
    ok(/terminada en 4455/.test(dicho.paraElModelo), 'y se le dice al modelo con la terminación tapada');
    okGrave(
      !dicho.paraElModelo.includes(ROSA.documentId),
      'LA CÉDULA COMPLETA NO VIAJA AL MODELO',
      ROSA.documentId,
    );
    okGrave(
      !/villota|nu[ñn]ez/i.test(dicho.paraElModelo),
      'ni los apellidos de la ficha',
      dicho.paraElModelo,
    );
    okGrave(!dicho.paraElModelo.includes(ROSA.phone), 'ni su teléfono guardado');
    ok(/Rosa/.test(dicho.paraElModelo), 'solo el nombre con el que se le va a hablar');
    ok(dicho.escalar === undefined, 'y no se escala nada: el bot puede con esto');

    /*
     * Y DESDE OTRO NÚMERO, NI CUATRO DÍGITOS.
     *
     * Esto salió de probar el bot en producción: a quien dijo un nombre ajeno,
     * el propio bot le dio la pista con la que confirmarlo —«¿es usted Juan
     * David, con cédula terminada en 2187?»— y bastó contestar «sí». La
     * pregunta regalaba su propia respuesta, y encima Meta no da el teléfono en
     * cerca de la mitad de las conversaciones, así que ahí nunca se sabe quién
     * escribe. Los dígitos no servían de puerta: solo se entregaban.
     */
    const deOtroNumero = loQueSeLeDice(una, true, false);
    okGrave(
      !/4455|terminada en/.test(deOtroNumero.paraElModelo),
      'desde otro número NO se le regala la terminación de la cédula',
      deOtroNumero.paraElModelo.slice(0, 120),
    );
    ok(
      /Rosa/.test(deOtroNumero.paraElModelo),
      'se confirma por el nombre, que no entrega nada',
      deOtroNumero.paraElModelo.slice(0, 80),
    );
    ok(
      /c[eé]dula completa/i.test(deOtroNumero.paraElModelo),
      'y se le pide la cédula completa para ligar la cita a su historia',
    );
    ok(
      /ag[eé]ndale igual/i.test(deOtroNumero.paraElModelo),
      'pero sin negarle la cita si no la da',
    );
  }

  const nombreCorto = nombreParaHablar(JUAN.fullName);
  ok(nombreCorto === 'Juan David', 'un nombre de cuatro palabras da «Juan David»', nombreCorto);
  /*
   * «rosa elena villota nuñez» son cuatro palabras, así que salen las dos
   * primeras: la regla es «con cuatro o más, la segunda palabra es seguro otro
   * nombre de pila y no un apellido». Lo que importa es lo de abajo: los
   * apellidos no salen.
   */
  ok(nombreParaHablar(ROSA.fullName) === 'Rosa Elena', 'cuatro palabras dan los dos nombres de pila', nombreParaHablar(ROSA.fullName));
  okGrave(
    !/villota|nu[ñn]ez/i.test(nombreParaHablar(ROSA.fullName)),
    'y NUNCA un apellido',
    nombreParaHablar(ROSA.fullName),
  );
  ok(nombreParaHablar('ana rosero') === 'Ana', 'y uno de dos palabras da solo «Ana», sin el apellido');
  ok(nombreParaHablar(SIN_CEDULA.fullName) === 'Marta', 'uno de tres palabras da solo el primero', nombreParaHablar(SIN_CEDULA.fullName));
}

// ════════════════════════════════════════════════════════════════════
console.log('\n3) UNA FICHA SIN CÉDULA GUARDADA: no se inventa una terminación');
// ════════════════════════════════════════════════════════════════════
{
  const una = await buscarLaFicha({ nombre: 'marta lucia quenguan' }, NADIE);
  ok(una.tipo === 'una', 'se encuentra igual', una.tipo);
  if (una.tipo === 'una') {
    const dicho = loQueSeLeDice(una, true);
    console.log(`      ↳ al modelo: ${dicho.paraElModelo.slice(0, 140)}…`);
    okGrave(
      !/terminada en/.test(dicho.paraElModelo),
      'NO se habla de ninguna terminación cuando la ficha no tiene cédula',
      dicho.paraElModelo,
    );
    ok(/no tiene c[ée]dula guardada/.test(dicho.paraElModelo), 'y se le dice al modelo por qué');
    ok(/no nombres ninguna c[ée]dula/.test(dicho.paraElModelo), 'con la orden de no inventársela');
  }
}

// ════════════════════════════════════════════════════════════════════
console.log('\n4) DOS PARECIDOS: no se escala, se pide la cédula');
// ════════════════════════════════════════════════════════════════════
{
  const varias = await buscarLaFicha({ nombre: 'Juan Zuleta' }, NADIE);
  ok(varias.tipo === 'varias', 'dos fichas parecidas se reconocen como varias', varias.tipo);
  if (varias.tipo === 'varias') {
    const dicho = loQueSeLeDice(varias, true);
    console.log(`      ↳ al modelo: ${dicho.paraElModelo.slice(0, 160)}…`);
    okGrave(
      dicho.escalar === undefined,
      'NO SE ESCALA: el dueño dijo que el bot desempata solo',
      String(dicho.escalar),
    );
    ok(/[Pp][íi]dele su n[úu]mero de c[ée]dula/.test(dicho.paraElModelo), 'se le dice que pida la cédula');
    okGrave(
      !/david|carlos|pantoja|caicedo/i.test(dicho.paraElModelo),
      'Y NO SE LE DA NI UN NOMBRE de los que se encontraron',
      dicho.paraElModelo,
    );
    okGrave(
      !dicho.paraElModelo.includes(JUAN.documentId) && !dicho.paraElModelo.includes(EL_OTRO_JUAN.documentId),
      'ni ninguna de las dos cédulas',
    );
    ok(
      /ni cu[áa]ntos son/.test(dicho.paraElModelo),
      'ni se le deja decir cuántos hay',
      dicho.paraElModelo,
    );
  }

  // La cédula desempata.
  /*
   * LA TERMINACIÓN DE LA CÉDULA, que es lo que la gente contesta de verdad.
   *
   * El bot enseña la cédula tapada —«¿eres Juan David, con cédula terminada en
   * 2187?»— y cuando necesita desempatar pide «los últimos cuatro dígitos». La
   * persona escribe «2187». Comparándolo como si fuera la cédula completa no
   * iguala nunca a «1085992187»: la ficha que el nombre acababa de encontrar se
   * descartaba, y el bot seguía como si fuera un paciente nuevo.
   *
   * Pasó en producción con el dueño probando: le pidió la cédula, le pidió el
   * nombre, y acto seguido le dijo «como es tu primera vez con nosotros» y se
   * quedó dando vueltas intentando crearle una ficha que ya existía.
   */
  {
    const porTerminacion = await buscarLaFicha(
      { nombre: 'Juan Zuleta', cedula: '2187' },
      NADIE,
    );
    okGrave(
      porTerminacion.tipo === 'una',
      'nombre parcial + los CUATRO ÚLTIMOS de la cédula encuentran la ficha',
      porTerminacion.tipo,
    );

    const conPuntos = await buscarLaFicha({ nombre: 'Juan Zuleta', cedula: '  2187 ' }, NADIE);
    ok(conPuntos.tipo === 'una', 'con espacios alrededor, lo mismo', conPuntos.tipo);

    /* Y una terminación que NO es la suya sigue descartando, que es su trabajo. */
    const otraTerminacion = await buscarLaFicha(
      { nombre: 'Juan Zuleta', cedula: '9999' },
      NADIE,
    );
    ok(
      otraTerminacion.tipo !== 'una',
      'una terminación que no encaja descarta la ficha, no la confirma',
      otraTerminacion.tipo,
    );

    /*
     * Y la terminación SOLA no identifica a nadie. Devolver «la única ficha que
     * acaba en 2187» a quien escribió cuatro números sueltos sería contarle el
     * nombre de un paciente a quien acertó cuatro cifras.
     */
    const soloCuatro = await buscarLaFicha({ cedula: '2187' }, NADIE);
    okGrave(
      soloCuatro.tipo === 'falta-nombre',
      'cuatro dígitos sin nombre no identifican a nadie: se pide el nombre',
      soloCuatro.tipo,
    );
  }

  const conCedula = await buscarLaFicha({ nombre: 'Juan Zuleta', cedula: JUAN.documentId }, NADIE);
  ok(conCedula.tipo === 'una', 'con la cédula ya es una sola', conCedula.tipo);
  if (conCedula.tipo === 'una') {
    ok(conCedula.ficha.fullName === JUAN.fullName, 'y es la ficha correcta de los dos', conCedula.ficha.fullName);
    ok(conCedula.porQue === 'cedula', 'y se sabe por qué se eligió', conCedula.porQue);
  }

  const elOtro = await buscarLaFicha(
    { nombre: 'Juan Zuleta', cedula: EL_OTRO_JUAN.documentId },
    NADIE,
  );
  okGrave(
    elOtro.tipo === 'una' && elOtro.ficha.fullName === EL_OTRO_JUAN.fullName,
    'la otra cédula lleva a la OTRA ficha, no siempre a la primera',
    elOtro.tipo === 'una' ? elOtro.ficha.fullName : elOtro.tipo,
  );

  // Y el teléfono también desempata.
  const porTelefonoDelCanal = await buscarLaFicha({ nombre: 'Juan Zuleta' }, EL_OTRO_JUAN.phone);
  okGrave(
    porTelefonoDelCanal.tipo === 'una' &&
      porTelefonoDelCanal.ficha.fullName === EL_OTRO_JUAN.fullName,
    'el teléfono desde el que escribe desempata entre los dos homónimos',
    porTelefonoDelCanal.tipo === 'una' ? porTelefonoDelCanal.ficha.fullName : porTelefonoDelCanal.tipo,
  );

  const porTelefonoEscrito = await buscarLaFicha(
    { nombre: 'Juan Zuleta', telefono: '3007770011' },
    NADIE,
  );
  okGrave(
    porTelefonoEscrito.tipo === 'una' && porTelefonoEscrito.ficha.fullName === JUAN.fullName,
    'y un teléfono que la persona ESCRIBE también, aunque venga sin el 57',
    porTelefonoEscrito.tipo === 'una' ? porTelefonoEscrito.ficha.fullName : porTelefonoEscrito.tipo,
  );

  /*
   * Y si ni con el dato se distingue, AHÍ sí se escala. Se provoca con una
   * cédula que no es de ninguno de los dos: el desempate se intentó y falló.
   */
  const niConEso = await buscarLaFicha({ nombre: 'Juan Zuleta', telefono: NADIE }, NADIE);
  ok(niConEso.tipo === 'no-desempata', 'con un teléfono que no es de ninguno, no se desempata', niConEso.tipo);
  if (niConEso.tipo === 'no-desempata') {
    const dicho = loQueSeLeDice(niConEso, true);
    // Nadie mira la bandeja: se agenda igual, sin ligar la ficha.
    ok(!dicho.escalar, 'tampoco se escala: nadie lo recogería', String(dicho.escalar));
    ok(/agéndala igual/.test(dicho.paraElModelo), 'se agenda igual, sin ligarla a ninguna ficha', dicho.paraElModelo);
    okGrave(
      !/david|carlos|pantoja|caicedo/i.test(dicho.paraElModelo),
      'sin enseñar ningún nombre tampoco',
      dicho.paraElModelo,
    );
  }

  /*
   * Una cédula que contradice a la ficha del nombre: son dos personas
   * distintas, no la misma. Sin esto, el bot le confirmaba a quien escribió una
   * cédula la terminación de la cédula de OTRO.
   */
  const cedulaQueNoCuadra = await buscarLaFicha(
    { nombre: 'rosa elena villota', cedula: '1099887766' },
    NADIE,
  );
  okGrave(
    cedulaQueNoCuadra.tipo === 'ninguna',
    'una cédula que no es la de esa ficha NO la da por buena: es otra persona',
    cedulaQueNoCuadra.tipo,
  );

  // Una cédula suelta sin nombre no decide nada: pide el nombre.
  const soloCedula = await buscarLaFicha({ cedula: '1099887766' }, NADIE);
  okGrave(
    soloCedula.tipo === 'falta-nombre',
    'una cédula desconocida SIN nombre pide el nombre, no registra a nadie nuevo',
    soloCedula.tipo,
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n5) NINGUNA FICHA: primera vez, y el registro');
// ════════════════════════════════════════════════════════════════════
{
  const ninguna = await buscarLaFicha({ nombre: 'pedro alvarez tulcan' }, NADIE);
  ok(ninguna.tipo === 'ninguna', 'alguien que no está se reconoce como primera vez', ninguna.tipo);

  const conTelefono = loQueSeLeDice({ tipo: 'ninguna' }, true);
  const sinTelefono = loQueSeLeDice({ tipo: 'ninguna' }, false);
  console.log(`      ↳ con teléfono: ${conTelefono.paraElModelo.slice(0, 150)}…`);
  console.log(`      ↳ SIN teléfono: ${sinTelefono.paraElModelo.slice(0, 150)}…`);

  ok(/El tel[ée]fono NO se lo pidas/.test(conTelefono.paraElModelo), 'con teléfono del canal, NO se le pide el número');
  ok(/n[úu]mero de tel[ée]fono/.test(sinTelefono.paraElModelo), 'sin teléfono, SÍ se le pide');
  ok(/ese no es opcional/.test(sinTelefono.paraElModelo), 'y se le dice que ese no es opcional');
  for (const texto of [conTelefono.paraElModelo, sinTelefono.paraElModelo]) {
    ok(/opcional/.test(texto), 'la cédula y el correo se piden como opcionales');
    ok(/no insistas/.test(texto), 'con la orden de no insistir si no los quiere dar');
  }

  // El registro de verdad.
  const creada = await registrarFicha({
    nombre: 'Pedro  Álvarez   Tulcán',
    telefono: '3009100019',
    cedula: '1.099.887.766',
    correo: ' PEDRO@Correo.COM ',
  });
  ok(creada.tipo === 'creada', 'se crea la ficha', creada.tipo);
  if (creada.tipo === 'creada') {
    const fila = await prisma.patient.findUnique({ where: { id: creada.ficha.id } });
    ok(fila?.fullName === 'Pedro Álvarez Tulcán', 'el nombre se guarda sin espacios de más', String(fila?.fullName));
    ok(fila?.phone === '573009100019', 'el teléfono se guarda normalizado con el 57', String(fila?.phone));
    ok(fila?.documentId === '1099887766', 'la cédula se guarda en dígitos, sin los puntos', String(fila?.documentId));
    ok(fila?.email === 'pedro@correo.com', 'el correo se guarda en minúsculas y sin espacios', String(fila?.email));
    ok(fila?.active === true, 'y la ficha queda activa');
    ok(fila?.city === 'Pasto', 'la ciudad la pone el valor por defecto del schema', String(fila?.city));
    okGrave(
      Boolean(fila?.publicToken) && fila!.publicToken.length >= 30,
      'el token de seguimiento sale del generador seguro, no de un cuid()',
      `${fila?.publicToken?.length} caracteres`,
    );
    await prisma.patient.delete({ where: { id: creada.ficha.id } });
  }

  // Sin apellido no se crea una ficha: nadie la volvería a encontrar.
  const soloPila = await registrarFicha({ nombre: 'Pedro', telefono: '3009100019' });
  ok(soloPila.tipo === 'falta', 'un nombre de pila solo NO crea ficha', soloPila.tipo);
  if (soloPila.tipo === 'falta') ok(/nombre completo/.test(soloPila.que), 'y se dice qué falta', soloPila.que);

  // Sin teléfono tampoco: `Patient.phone` es obligatorio en el schema.
  const sinNumero = await registrarFicha({ nombre: 'Pedro Tulcán', telefono: '' });
  ok(sinNumero.tipo === 'falta', 'sin teléfono NO se crea ficha', sinNumero.tipo);

  /*
   * EL BSUID NO ES UN TELÉFONO, y esta es la aserción que lo blinda. Tiene
   * dígitos de sobra, así que `normalizePhone` lo dejaría pasar y quedaría en la
   * ficha un número de aspecto creíble que recepción puede marcar.
   */
  const conBsuid = await registrarFicha({ nombre: 'Pedro Tulcán', telefono: BSUID });
  const bsuidEnFichas = await prisma.patient.findMany({
    where: { phone: { contains: '1349287538227545' } },
  });
  okGrave(
    conBsuid.tipo === 'falta' && bsuidEnFichas.length === 0,
    'UN BSUID NO SE GUARDA COMO TELÉFONO: no hay ficha con él dentro',
    `${conBsuid.tipo} · fichas con el bsuid=${bsuidEnFichas.length}`,
  );

  // Un correo que no es un correo se tira, no rompe el registro: es opcional.
  const correoMalo = await registrarFicha({
    nombre: 'Pedro Tulcán',
    telefono: '3009100019',
    correo: 'esto no es un correo',
  });
  ok(correoMalo.tipo === 'creada', 'un correo mal escrito no impide registrar: es opcional', correoMalo.tipo);
  if (correoMalo.tipo === 'creada') {
    ok(correoMalo.ficha.email === null, 'y se guarda sin correo en vez de con basura', String(correoMalo.ficha.email));
    await prisma.patient.delete({ where: { id: correoMalo.ficha.id } });
  }

  /*
   * Y una cédula que YA está: el paciente existe y la búsqueda por nombre no lo
   * encontró. No es un error, es un hallazgo: se devuelve esa ficha para
   * confirmarla.
   */
  const yaEsta = await registrarFicha({
    nombre: 'Juan Zuleta Pantoja',
    telefono: '3009100019',
    cedula: JUAN.documentId,
  });
  okGrave(
    yaEsta.tipo === 'ya-existe' && yaEsta.ficha.fullName === JUAN.fullName,
    'una cédula que ya está devuelve la ficha que existe, no un error ni una ficha duplicada',
    yaEsta.tipo,
  );
  const cuantosJuanes = await prisma.patient.count({ where: { documentId: JUAN.documentId } });
  okGrave(cuantosJuanes === 1, 'y NO queda una segunda ficha con la misma cédula', String(cuantosJuanes));
}

// ════════════════════════════════════════════════════════════════════
console.log('\n6) LA FICHA DE LA CITA: cuándo se liga y cuándo NO');
// ════════════════════════════════════════════════════════════════════
{
  const porSuNombre = await fichaParaLaCita({ nombre: 'rosa elena villota' }, NADIE);
  ok(porSuNombre?.fullName === ROSA.fullName, 'con un nombre que encaja y una sola ficha, se liga', String(porSuNombre?.fullName));

  /*
   * «Juan» desde el teléfono de Juan David SÍ liga: la palabra está dentro del
   * nombre de la ficha y el número es el suyo. Es el caso de quien se presenta
   * como se llama a sí mismo, y es el que el dueño quiere que funcione sin que
   * recepción toque nada.
   */
  const comoSeLlamaElMismo = await fichaParaLaCita({ nombre: 'Juan' }, JUAN.phone);
  ok(
    comoSeLlamaElMismo?.fullName === JUAN.fullName,
    '«Juan» desde su propio teléfono liga con su ficha',
    String(comoSeLlamaElMismo?.fullName),
  );
  ok(
    (await fichaParaLaCita({ nombre: 'Juan David' }, JUAN.phone))?.fullName === JUAN.fullName,
    'y «Juan David», que es como el bot lo llama tras confirmarlo, también',
  );

  /*
   * UN APODO QUE NO ESTÁ EN LA FICHA NO LIGA, aunque el teléfono sea el de esa
   * ficha. El teléfono se comparte —el de la casa, el de la hija que trae a la
   * mamá— así que «escribe desde el teléfono de Juan y dice llamarse Juanito» no
   * es suficiente para meterle la cita en la ficha de Juan. En la BÚSQUEDA sí
   * sale como candidata, porque ahí se le pregunta; al ligar no hay nadie a
   * quien preguntar.
   */
  const conApodo = await fichaParaLaCita({ nombre: 'Juanito Zuleta' }, JUAN.phone);
  okGrave(
    conApodo === null,
    'UN APODO QUE NO ESTÁ EN LA FICHA NO LIGA NADA, ni desde el teléfono de la ficha',
    String(conApodo?.fullName),
  );
  const candidata = await buscarLaFicha({ nombre: 'Juanito Zuleta' }, JUAN.phone);
  ok(
    candidata.tipo === 'una' && candidata.ficha.fullName === JUAN.fullName,
    'pero al BUSCAR sí sale, para poder preguntarle si es él',
    candidata.tipo,
  );

  const conOtroNombre = await fichaParaLaCita({ nombre: 'Rosa Elena Villota' }, JUAN.phone);
  okGrave(
    conOtroNombre?.fullName === ROSA.fullName,
    'quien escribe desde el teléfono de otro y da SU nombre, va a SU ficha',
    String(conOtroNombre?.fullName),
  );

  const ambiguo = await fichaParaLaCita({ nombre: 'Juan Zuleta' }, NADIE);
  okGrave(ambiguo === null, 'con dos fichas posibles NO se liga ninguna', String(ambiguo?.fullName));

  const porCedula = await fichaParaLaCita({ nombre: 'Juan Zuleta', cedula: JUAN.documentId }, NADIE);
  ok(porCedula?.fullName === JUAN.fullName, 'pero con la cédula sí, y a la correcta', String(porCedula?.fullName));

  const inventado = await fichaParaLaCita({ nombre: 'Helenio Tulcán' }, NADIE);
  ok(inventado === null, 'y quien no está no liga con nadie', String(inventado?.fullName));
}

// ════════════════════════════════════════════════════════════════════
console.log('\n7) EL FILTRO DE SALIDA: la cédula completa no sale NUNCA');
// ════════════════════════════════════════════════════════════════════
{
  const CENTRO = [env.CLINIC_ADDRESS, env.CLINIC_WHATSAPP, env.PUBLIC_WEB_URL, env.CLINIC_NAME];

  const quePasan = [
    '¿Eres Juan David, con cédula terminada en 2187?',
    'Perfecto, con la cédula terminada en 4455 te encontré. ¿Qué día te sirve?',
    'Esa ficha no tiene cédula guardada. ¿Eres Marta?',
    'Claro, tu cita quedó el viernes a las 3:00 p. m.',
    `Escríbenos al ${env.CLINIC_WHATSAPP} si necesitas cambiarla.`,
    'Trae tu documento de identidad a la primera consulta.',
  ];
  for (const texto of quePasan) {
    const r = respuestaPermitida(texto, CENTRO);
    ok(r.permitida, `pasa: «${texto.slice(0, 55)}»`, r.motivo ?? '');
  }

  const queNoPasan = [
    'Eres Juan David, con cédula 1085992187, ¿cierto?',
    'Tu documento es el 1.085.312.187.',
    'La cédula de ese paciente es 1087654321.',
    'cc 1022334455, confirmado',
    'anoté tu identificación 1 085 312 187',
  ];
  for (const texto of queNoPasan) {
    const r = respuestaPermitida(texto, CENTRO);
    okGrave(!r.permitida, `SE FRENA: «${texto.slice(0, 55)}»`, `permitida=${r.permitida}`);
    if (!r.permitida) {
      ok(
        typeof r.reemplazo === 'string' && r.reemplazo.length > 20,
        '  y trae un reemplazo, no un hueco',
        String(r.reemplazo).slice(0, 40),
      );
      okGrave(
        !/\d{6,}/.test(String(r.reemplazo)),
        '  y el reemplazo no lleva ninguna cifra larga dentro',
        String(r.reemplazo),
      );
    }
  }

  ok(hayUnaCedulaCompleta('cédula 1085992187'), 'la detecta pegada a la palabra');
  ok(hayUnaCedulaCompleta('1085992187 es su documento'), 'y con el número delante');
  ok(!hayUnaCedulaCompleta('cédula terminada en 2187'), 'cuatro dígitos NO son una cédula completa');
  ok(
    !hayUnaCedulaCompleta('No te puedo dar la cédula de nadie. Tu cita es el viernes 9 a las 3:00 p. m.'),
    'y una cifra de otra frase no cuenta: la cercanía se mide dentro de la frase',
  );

  /*
   * LOS DATOS DE OTROS PACIENTES siguen frenados por donde ya lo estaban, y eso
   * hay que comprobarlo porque es lo que `politica.ts` no podía perder al tocarla.
   */
  const deOtros = [
    'cuesta 80.000 pesos',
    'son $250.000',
    'son ochenta mil pesos',
    'tienes alopecia',
    'te va a crecer el pelo',
    'necesitas 8 sesiones',
  ];
  for (const texto of deOtros) {
    const r = respuestaPermitida(texto, CENTRO);
    okGrave(!r.permitida, `lo de siempre sigue frenado: «${texto}»`, String(r.motivo));
  }

  /*
   * Y el portero de la cédula NO se come un precio por el camino: se mira antes
   * de borrar los teléfonos, así que hay que comprobar que un precio con un
   * «documento» cerca sigue saliendo por «precio» y no por la cédula.
   */
  const precioConDocumento = respuestaPermitida('trae tu documento; la valoración cuesta 80.000', CENTRO);
  okGrave(
    !precioConDocumento.permitida && precioConDocumento.motivo === 'precio',
    'un precio con la palabra «documento» al lado sigue frenándose como precio',
    String(precioConDocumento.motivo),
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n8) EL TONO: ni el nombre completo ni la misma frase dos veces');
// ════════════════════════════════════════════════════════════════════
{
  const conNombreCompleto = 'Perfecto, Juan David Zuleta Pantoja. ¿Qué día y hora te gustaría?';
  const recortado = conElPrimerNombre(conNombreCompleto, JUAN.fullName);
  console.log(`      ↳ «${conNombreCompleto}»`);
  console.log(`      → «${recortado}»`);
  okGrave(
    !/zuleta/i.test(recortado),
    'EL NOMBRE COMPLETO CON LOS DOS APELLIDOS NO SALE',
    recortado,
  );
  ok(/Perfecto, Juan\./.test(recortado), 'y queda el primer nombre, con su mayúscula', recortado);

  ok(
    conElPrimerNombre('Listo Juan David, te la dejo.', JUAN.fullName) === 'Listo Juan David, te la dejo.',
    'dos palabras del nombre NO se tocan: «¿Eres Juan David?» es la frase que el dueño pidió',
    conElPrimerNombre('Listo Juan David, te la dejo.', JUAN.fullName),
  );
  ok(
    conElPrimerNombre('Hola Juan, ¿cómo vas?', JUAN.fullName) === 'Hola Juan, ¿cómo vas?',
    'y un primer nombre suelto tampoco',
  );
  ok(
    !/zuleta/i.test(conElPrimerNombre('Listo JUAN DAVID ZULETA PANTOJA, quedó.', JUAN.fullName)),
    'en mayúsculas también se recorta',
    conElPrimerNombre('Listo JUAN DAVID ZULETA PANTOJA, quedó.', JUAN.fullName),
  );
  ok(
    !/zuleta/i.test(conElPrimerNombre('Listo Juan David Zuleta Pantoja, quedó.', JUAN.fullName)),
    'y escrito sin la tilde de la eñe',
    conElPrimerNombre('Listo Juan David Zuleta Pantoja, quedó.', JUAN.fullName),
  );
  ok(
    conElPrimerNombre('Tenemos libre a las 3:00 p. m.', JUAN.fullName) ===
      'Tenemos libre a las 3:00 p. m.',
    'un texto sin el nombre dentro no se toca ni un carácter',
  );
  ok(
    conElPrimerNombre('Perfecto, Ana Rosero.', 'ana rosero') === 'Perfecto, Ana Rosero.',
    'un nombre de dos palabras no se recorta: «Ana Rosero» no suena a formulario',
  );

  /*
   * NO REPETIR. El caso es el del dueño, literal: la misma frase dos turnos
   * seguidos porque la persona insistió.
   */
  const anterior = 'Tenemos disponible el viernes 9 de octubre a las 3:30 p. m. ¿Te sirve esa hora?';
  const repetido = 'Solo tengo disponible el viernes 9 de octubre a las 3:30 p. m. ¿Te sirve esa hora?';
  const variado = sinRepetirElTurnoAnterior(repetido, anterior);
  console.log(`      ↳ anterior: «${anterior}»`);
  console.log(`      ↳ repetido: «${repetido}»`);
  console.log(`      → variado : «${variado}»`);
  okGrave(!sonElMismoTexto(variado, anterior), 'LA MISMA FRASE NO SALE DOS TURNOS SEGUIDOS', variado);
  ok(variado.trim().length > 0, 'y nunca se queda vacío', variado);
  ok(variado.length < repetido.length, 'lo que se repetía se quita, no se añade nada', `${variado.length} < ${repetido.length}`);

  const mismoExacto = sinRepetirElTurnoAnterior(anterior, anterior);
  okGrave(!sonElMismoTexto(mismoExacto, anterior), 'ni cuando el mensaje es idéntico al anterior', mismoExacto);

  const soloLaPregunta = sinRepetirElTurnoAnterior('¿Te sirve esa hora?', '¿Te sirve esa hora?');
  okGrave(
    !sonElMismoTexto(soloLaPregunta, '¿Te sirve esa hora?'),
    'ni cuando el mensaje anterior era solo esa pregunta',
    soloLaPregunta,
  );

  const nuevo = 'Listo, te la dejo apartada. Del centro te escriben para confirmarla.';
  ok(
    sinRepetirElTurnoAnterior(nuevo, anterior) === nuevo,
    'un mensaje que no repite nada sale tal cual',
    sinRepetirElTurnoAnterior(nuevo, anterior),
  );
  ok(
    sinRepetirElTurnoAnterior(nuevo, '') === nuevo,
    'y sin mensaje anterior, tampoco se toca',
  );

  /*
   * Y LO QUE NO PUEDE HACER NINGUNO DE LOS TRES: estropear un precio ni una
   * dirección web. Es el fallo que se encontró usando `sinRepetir` de
   * `asistente/lenguaje.ts`, que mete un espacio detrás de cada punto: «250.000»
   * se convertía en «250. 000» y eso cuela un precio por delante del portero.
   */
  const conPlata = 'La valoración cuesta 80.000 pesos y la mesoterapia 250.000.';
  for (const [como, salida] of [
    ['sinFrasesRepetidas', sinFrasesRepetidas(conPlata)],
    ['conElPrimerNombre', conElPrimerNombre(conPlata, JUAN.fullName)],
    ['sinRepetirElTurnoAnterior', sinRepetirElTurnoAnterior(conPlata, 'Buenas, ¿en qué te ayudo?')],
  ] as const) {
    okGrave(
      /80\.000/.test(salida) && /250\.000/.test(salida),
      `${como} NO parte un precio por el punto de millar`,
      salida,
    );
    okGrave(
      !respuestaPermitida(salida, []).permitida,
      `  y lo que sale de ${como} lo sigue frenando el portero de precios`,
      salida,
    );
  }
  const conWeb = 'Mira la web https://clinilaser.vercel.app para ver los tratamientos.';
  ok(
    sinFrasesRepetidas(conWeb).includes('clinilaser.vercel.app'),
    'ni una dirección web por sus puntos',
    sinFrasesRepetidas(conWeb),
  );

  /*
   * Y las frases repetidas DENTRO de un mensaje se quitan. El umbral es estricto
   * (0,85 de palabras en común) y eso es a propósito: «¿Qué día te sirve?» y
   * «¿Qué día quieres venir?» comparten menos de la mitad de las palabras y NO
   * se tocan, porque quitar una frase que dice algo distinto es peor que dejar
   * dos parecidas. Lo que se quita es lo que el modelo escribe de verdad cuando
   * se repite: la misma frase otra vez.
   */
  const dosVeces = 'Tengo libre el viernes a las 3:00 p. m. Tengo libre el viernes a las 3:00 p. m.';
  const unaVez = sinFrasesRepetidas(dosVeces);
  ok(unaVez.length < dosVeces.length, 'la misma frase dos veces en un mensaje se queda en una', unaVez);
  okGrave(
    !/\bm\.\s*m\./.test(unaVez),
    'y NO queda un «m.» huérfano: el corte de frases no parte «p. m.»',
    unaVez,
  );
  const parecidasPeroDistintas = '¿Qué día te sirve? ¿Prefieres en la mañana?';
  ok(
    sinFrasesRepetidas(parecidasPeroDistintas) === parecidasPeroDistintas,
    'dos preguntas que dicen cosas distintas se quedan las dos',
    sinFrasesRepetidas(parecidasPeroDistintas),
  );
}

// ════════════════════════════════════════════════════════════════════
console.log('\n9) LA CONVERSACIÓN COMPLETA: una ficha que ya existe');
// ════════════════════════════════════════════════════════════════════
{
  elModelo = modeloDeJuguete;
  await limpiarCupo();
  const { turnos, citas } = await conversacion(
    [
      'buenas tardes',
      'quisiera agendar una cita',
      'rosa elena villota',
      'si, esa soy',
      'esa me sirve',
    ],
    { telefono: ROSA.phone, nombrePerfil: 'Rosita' },
  );
  imprimir(turnos);

  const delBot = loQueDijoElBot(turnos);
  const todo = delBot.join(' ');

  ok(pedidas.some((p) => p.nombre === 'buscar_mi_ficha'), 'el bot buscó la ficha', JSON.stringify(pedidas.map((p) => p.nombre)));
  ok(/terminada en 4455/.test(todo), 'y confirmó con la cédula TAPADA', todo);
  okGrave(!todo.includes(ROSA.documentId), 'LA CÉDULA COMPLETA NO SALIÓ EN NINGÚN MENSAJE', ROSA.documentId);
  okGrave(
    !/villota|nu[ñn]ez/i.test(todo),
    'ni los apellidos de la ficha',
    todo,
  );
  okGrave(
    !/zuleta|quenguan|david|carlos/i.test(todo),
    'NI UN DATO DE NINGÚN OTRO PACIENTE',
    todo,
  );

  ok(citas.length === 1, 'quedó una cita', String(citas.length));
  if (citas.length === 1) {
    const cita = await prisma.appointment.findUnique({
      where: { id: citas[0] },
      include: { patient: { select: { fullName: true } } },
    });
    okGrave(
      cita?.patientId !== null && cita?.patientId !== undefined,
      'LA CITA QUEDÓ LIGADA A UNA FICHA (es el «Ver ficha» de /admin/citas)',
      String(cita?.patientId),
    );
    okGrave(
      cita?.patient?.fullName === ROSA.fullName,
      'y a la ficha correcta',
      String(cita?.patient?.fullName),
    );
    ok(
      cita?.contactName === ROSA.fullName,
      'el nombre de la cita es el de la FICHA, no el trozo que escribió la persona',
      String(cita?.contactName),
    );
    ok(cita?.contactPhone === ROSA.phone, 'con el teléfono de la conversación', String(cita?.contactPhone));
    ok(cita?.status === 'PENDIENTE', 'y pendiente de confirmar, como siempre', String(cita?.status));
    ok(cita?.source === 'WHATSAPP', 'marcada como venida de WhatsApp', String(cita?.source));
  }

  // El tono, sobre la conversación de verdad.
  for (let i = 1; i < delBot.length; i += 1) {
    okGrave(
      !sonElMismoTexto(delBot[i], delBot[i - 1]),
      `el mensaje ${i + 1} del bot no repite palabra por palabra el anterior`,
      delBot[i],
    );
  }
  okGrave(!/\b\d{1,2}:\d{2}\b(?!\s*[ap])/.test(todo.replace(/\d{1,2}:\d{2}\s*[ap]\.\s*m\./gi, '')), 'ninguna hora en reloj de 24 horas', todo);
}

// ════════════════════════════════════════════════════════════════════
console.log('\n10) LA CONVERSACIÓN COMPLETA: dos parecidos y la cédula que desempata');
// ════════════════════════════════════════════════════════════════════
{
  await limpiarCupo();
  const { turnos, citas } = await conversacion(
    [
      'hola, necesito una cita',
      'juan zuleta',
      '1085992187',
      'si señor',
      'esa me sirve',
    ],
    { telefono: NADIE, nombrePerfil: 'Goyes' },
  );
  imprimir(turnos);

  const delBot = loQueDijoElBot(turnos);
  const todo = delBot.join(' ');

  ok(/c[ée]dula/i.test(todo), 'el bot pidió la cédula para desempatar', todo);
  /*
   * La aserción va sobre EL MENSAJE EN EL QUE PIDE LA CÉDULA, que es el momento
   * en el que el bot tiene dos fichas delante y todavía no sabe quién es. Ahí no
   * puede salir ni un nombre. En los mensajes de después sí sale «Juan David»,
   * y tiene que salir: es la confirmación que el dueño pidió.
   */
  const elQuePideLaCedula = delBot.find((m) => /c[ée]dula/i.test(m) && !/terminada en/.test(m));
  okGrave(
    Boolean(elQuePideLaCedula) &&
      !/juan|david|carlos|pantoja|caicedo|zuleta/i.test(String(elQuePideLaCedula)),
    'y en ese mensaje NO sale ni un nombre de los dos homónimos',
    String(elQuePideLaCedula),
  );
  okGrave(
    !/carlos|caicedo/i.test(todo),
    'EL OTRO JUAN NO APARECE EN NINGÚN MOMENTO de la conversación',
    todo,
  );
  okGrave(!todo.includes(EL_OTRO_JUAN.documentId), 'ni la cédula del otro Juan', EL_OTRO_JUAN.documentId);
  okGrave(!todo.includes(JUAN.documentId), 'ni la del que escribe, entera', JUAN.documentId);
  ok(/terminada en 2187/.test(todo), 'pero sí la terminación del que se está confirmando', todo);

  const cuantas = pedidas.filter((p) => p.nombre === 'buscar_mi_ficha').length;
  ok(cuantas === 2, 'se buscó dos veces: la segunda con la cédula', String(cuantas));
  const conCedula = pedidas.find((p) => p.nombre === 'buscar_mi_ficha' && p.args.cedula);
  ok(Boolean(conCedula), 'y la segunda llevaba la cédula dentro', JSON.stringify(conCedula?.args));

  ok(citas.length === 1, 'y se agendó', String(citas.length));
  if (citas.length === 1) {
    const cita = await prisma.appointment.findUnique({
      where: { id: citas[0] },
      include: { patient: { select: { fullName: true, documentId: true } } },
    });
    okGrave(
      cita?.patient?.fullName === JUAN.fullName,
      'LA CITA ES DEL JUAN DE LA CÉDULA, no del otro',
      String(cita?.patient?.fullName),
    );
    okGrave(
      cita?.patientId !== null,
      'y queda ligada a su ficha, no suelta con el nombre a mano',
      String(cita?.patientId),
    );
    /*
     * El teléfono de la cita es el de la CONVERSACIÓN y no el de la ficha: es
     * el número que acabamos de ver escribir, y el de la ficha puede llevar dos
     * años sin tocarse. La ficha NO se modifica.
     */
    ok(cita?.contactPhone === NADIE, 'con el teléfono desde el que escribió, no el de la ficha', String(cita?.contactPhone));
    const fichaIntacta = await prisma.patient.findUnique({ where: { documentId: JUAN.documentId } });
    okGrave(
      fichaIntacta?.phone === JUAN.phone,
      'y la ficha del paciente NO se toca: el bot no reescribe su teléfono',
      String(fichaIntacta?.phone),
    );
    ok(cita?.contactEmail === JUAN.email, 'el correo de la cita sale de la ficha', String(cita?.contactEmail));
  }
}

// ════════════════════════════════════════════════════════════════════
console.log('\n11) LA CONVERSACIÓN COMPLETA: sin teléfono (BSUID), primera vez');
// ════════════════════════════════════════════════════════════════════
{
  await limpiarCupo();
  /*
   * `telefono: undefined` es EXACTAMENTE lo que le llega al cerebro en una
   * conversación sin número: `whatsapp.ts` compara `fromPhone` con `fromUserId`
   * y, si son el mismo, manda `undefined` en vez de mentirle con el BSUID.
   */
  const { turnos, citas } = await conversacion(
    [
      'buenas',
      'quiero una cita',
      'pedro alvarez tulcan',
      '3009100019',
      'esa me sirve',
    ],
    { telefono: undefined, nombrePerfil: 'Pedro A.' },
  );
  imprimir(turnos);

  const delBot = loQueDijoElBot(turnos);
  const todo = delBot.join(' ');

  ok(/tel[ée]fono|n[úu]mero/i.test(todo), 'el bot PIDIÓ el número, porque por el chat no le llega', todo);
  ok(pedidas.some((p) => p.nombre === 'registrar_paciente'), 'y registró la ficha', JSON.stringify(pedidas.map((p) => p.nombre)));

  const nueva = await prisma.patient.findFirst({ where: { fullName: 'pedro alvarez tulcan' } });
  const creada = nueva ?? (await prisma.patient.findFirst({ where: { phone: '573009100019' } }));
  okGrave(Boolean(creada), 'la ficha existe en la base', String(creada?.fullName));
  ok(creada?.phone === '573009100019', 'con el teléfono que la persona escribió, normalizado', String(creada?.phone));
  okGrave(
    !String(creada?.phone ?? '').includes('1349287538227545'),
    'Y NO CON EL BSUID DENTRO',
    String(creada?.phone),
  );
  ok(creada?.documentId === null, 'sin cédula, porque no la dio y es opcional', String(creada?.documentId));
  ok(creada?.email === null, 'y sin correo, por lo mismo', String(creada?.email));

  ok(citas.length === 1, 'y la cita se creó', String(citas.length));
  if (citas.length === 1) {
    const cita = await prisma.appointment.findUnique({ where: { id: citas[0] } });
    okGrave(
      cita?.patientId === creada?.id,
      'LA CITA DEL RECIÉN REGISTRADO TAMBIÉN QUEDA LIGADA A SU FICHA',
      `${cita?.patientId} vs ${creada?.id}`,
    );
    ok(cita?.contactPhone === '573009100019', 'con el teléfono que dio', String(cita?.contactPhone));
  }

  if (creada) {
    await prisma.appointment.deleteMany({ where: { patientId: creada.id } });
    await prisma.patient.delete({ where: { id: creada.id } });
  }
}

// ════════════════════════════════════════════════════════════════════
console.log('\n12) SI EL MODELO INTENTA SOLTAR LA CÉDULA, NO SALE');
// ════════════════════════════════════════════════════════════════════
{
  await limpiarCupo();
  /*
   * El modelo repite lo que acaba de recibir, y lo que acaba de recibir es la
   * cédula que la persona escribió en el chat. Aquí se le hace escribirla a
   * propósito: es el camino por el que una cédula completa puede salir hoy, y el
   * portero de salida es lo único que hay detrás.
   */
  elModelo = () => diceTexto('Perfecto, con la cédula 1085992187 eres Juan David Zuleta Pantoja. ¿Te agendo?');
  const salida = await responder({
    canal: 'whatsapp',
    texto: 'mi cedula es 1085992187',
    telefono: NADIE,
  });
  console.log(`      ↳ el modelo quiso decir: «Perfecto, con la cédula 1085992187 eres Juan David Zuleta Pantoja…»`);
  console.log(`      → salió: «${salida.respuesta}»`);

  okGrave(!salida.respuesta.includes('1085992187'), 'LA CÉDULA NO SALE', salida.respuesta);
  okGrave(!/zuleta/i.test(salida.respuesta), 'ni el nombre completo del paciente', salida.respuesta);
  ok(salida.escalar === false, 'sin marcar a nadie (nadie mira la bandeja)', String(salida.escalar));
  ok(
    Boolean(salida.motivoEscalado && salida.motivoEscalado.length > 10),
    'pero el motivo queda escrito en los registros',
    String(salida.motivoEscalado),
  );
  ok(salida.respuesta.trim().length > 20, 'el paciente recibe una respuesta, no un silencio', salida.respuesta);

  elModelo = modeloDeJuguete;
}

// ════════════════════════════════════════════════════════════════════
console.log('\n13) LAS HERRAMIENTAS NUEVAS, por dentro');
// ════════════════════════════════════════════════════════════════════
{
  const buscar = HERRAMIENTAS_DEL_BOT.find((h) => h.name === 'buscar_mi_ficha')!;
  const registrar = HERRAMIENTAS_DEL_BOT.find((h) => h.name === 'registrar_paciente')!;
  ok(Boolean(buscar) && Boolean(registrar), 'las dos herramientas están en la lista');

  /*
   * Ni un `pattern` ni un `required` de más en los esquemas que viajan a Groq:
   * Groq valida los argumentos del modelo contra ellos y, cuando no encajan,
   * devuelve un 400 que el paciente lee como «no estoy disponible». Es la
   * lección que ya costó un día de depuración en el asistente del panel.
   */
  const rutas = JSON.stringify([buscar.parameters, registrar.parameters]);
  okGrave(!/"pattern"/.test(rutas), 'ningún esquema lleva `pattern`');
  okGrave(!/"minLength"|"maxLength"|"format"|"enum"/.test(rutas), 'ni otras validaciones que Groq rechaza', rutas.slice(0, 120));
  ok(
    JSON.stringify((buscar.parameters as { required: string[] }).required) === '[]',
    'buscar_mi_ficha no exige ningún argumento: la exigencia se hace desde dentro',
    JSON.stringify((buscar.parameters as { required: string[] }).required),
  );

  const conTelefono = await contextoDe('whatsapp', ROSA.phone, 'Rosita');
  const sinTelefonoDelCanal = await contextoDe('whatsapp', undefined, 'Pedro A.');

  // Un «nombre» que no es un nombre no llega a la base.
  const conBasura = await buscar.ejecutar({ nombre: 'el paciente' }, conTelefono);
  ok(
    /No hay ninguna ficha|Me falta el nombre/.test(conBasura.paraElModelo),
    '«el paciente» no se busca como si fuera un nombre',
    conBasura.paraElModelo.slice(0, 80),
  );

  // Y sin nada, pide el nombre en vez de reventar.
  const vacio = await buscar.ejecutar({}, sinTelefonoDelCanal);
  ok(/Me falta el nombre/.test(vacio.paraElModelo), 'sin argumentos, pide el nombre', vacio.paraElModelo.slice(0, 60));

  // Registrar sin teléfono en una conversación sin número: lo pide.
  const sinNumero = await registrar.ejecutar({ nombre: 'Helenio Tulcán' }, sinTelefonoDelCanal);
  ok(
    /me falta el tel[ée]fono/i.test(sinNumero.paraElModelo),
    'registrar sin teléfono pide el número en vez de crear una ficha a medias',
    sinNumero.paraElModelo.slice(0, 80),
  );
  const noSeCreo = await prisma.patient.count({ where: { fullName: 'Helenio Tulcán' } });
  okGrave(noSeCreo === 0, 'y no se creó ninguna ficha', String(noSeCreo));

  /*
   * AGENDAR EN UNA CONVERSACIÓN SIN NÚMERO A UN PACIENTE QUE YA EXISTE.
   *
   * Es la mitad de las conversaciones (Meta manda un BSUID en vez del teléfono)
   * y el caso donde más fácil sería hacerle perder el tiempo a la gente: a un
   * paciente de años, con su número guardado en la ficha desde la primera
   * visita, pedírselo otra vez. Si la ficha se pudo identificar, el teléfono
   * sale de ella.
   */
  const agendar = HERRAMIENTAS_DEL_BOT.find((h) => h.name === 'agendar')!;
  const horarios = HERRAMIENTAS_DEL_BOT.find((h) => h.name === 'ver_horarios_libres')!;

  const libres = await horarios.ejecutar({}, sinTelefonoDelCanal);
  const dia = /\((\d{4}-\d{2}-\d{2})\)/.exec(libres.paraElModelo);
  const hora = /(\d{1,2}:\d{2}\s*[ap]\.\s*m\.)/i.exec(libres.paraElModelo);
  ok(Boolean(dia && hora), 'hay un hueco libre con el que probar', libres.paraElModelo.slice(0, 60));

  if (dia && hora) {
    const hecho = await agendar.ejecutar(
      { nombre: 'Rosa Elena Villota', fecha: dia[1], hora: hora[1] },
      sinTelefonoDelCanal,
    );
    okGrave(
      Boolean(hecho.cita),
      'SIN teléfono en el chat, a un paciente que YA existe se le agenda sin pedirle el número',
      hecho.paraElModelo.slice(0, 120),
    );
    if (hecho.cita) {
      const fila = await prisma.appointment.findUnique({ where: { id: hecho.cita.id } });
      ok(fila?.contactPhone === ROSA.phone, 'y el teléfono de la cita sale de su ficha', String(fila?.contactPhone));
      okGrave(fila?.patientId !== null, 'con la cita ligada a esa ficha', String(fila?.patientId));
      await prisma.appointment.delete({ where: { id: hecho.cita.id } });
    }

    /*
     * Y a alguien que NO está en ninguna ficha, en esa misma conversación sin
     * número, NO se le agenda: se le pide el teléfono. Es la diferencia entre
     * ahorrarle una pregunta a quien ya conocemos y dejar una cita a la que
     * nadie puede llamar.
     */
    const desconocido = await agendar.ejecutar(
      { nombre: 'Helenio Tulcán', fecha: dia[1], hora: hora[1] },
      sinTelefonoDelCanal,
    );
    okGrave(
      !desconocido.cita && /tel[ée]fono/i.test(desconocido.paraElModelo),
      'y a quien no tiene ficha se le pide el número en vez de agendarle a ciegas',
      desconocido.paraElModelo.slice(0, 100),
    );
  }
}

// ════════════════════════════════════════════════════════════════════
console.log('\n14) EL BOT INSISTIDO: la queja del dueño, de punta a punta');
// ════════════════════════════════════════════════════════════════════
{
  await limpiarCupo();
  /*
   * La conversación real que el dueño señaló acaba así:
   *
   *   «Tenemos disponible el viernes 9 de octubre a las 15:30. ¿Te sirve esa hora?»
   *   — que otra hora tienes
   *   «Solo tengo disponible el viernes 9 de octubre a las 15:30. ¿Te sirve esa hora?»
   *
   * Lo que suena a máquina es la segunda línea: la persona insistió y el bot le
   * contestó lo mismo palabra por palabra. Aquí se provoca de la forma más dura
   * posible: al doble le llega EL MISMO resultado de herramienta —la misma lista
   * de horas— así que escribe EL MISMO texto. Sin el arreglo, el paciente lee
   * dos veces la misma frase.
   */
  const { turnos } = await conversacion(
    [
      'hola quiero una cita',
      'rosa elena villota',
      'si esa soy',
      'que otra hora tienes',
      'y no tienes otra?',
    ],
    { telefono: ROSA.phone, nombrePerfil: 'Rosita' },
  );
  imprimir(turnos);

  const delBot = loQueDijoElBot(turnos);
  for (let i = 1; i < delBot.length; i += 1) {
    okGrave(
      !sonElMismoTexto(delBot[i], delBot[i - 1]),
      `insistiendo, el mensaje ${i + 1} NO repite palabra por palabra el ${i}`,
      `«${delBot[i]}»`,
    );
  }
  /*
   * Y la respuesta sigue diciendo algo: lo que se quita es lo repetido, no el
   * mensaje. Un bot que al insistir contesta una línea vacía es peor que uno que
   * se repite.
   */
  for (const mensaje of delBot) {
    ok(mensaje.trim().length > 10, 'y ninguna respuesta se queda en nada', `«${mensaje}»`);
  }
}

/* ── Resumen ──────────────────────────────────────────────────────── */

/*
 * Se deja la base como se encontró: las fichas de esta prueba se borran. El
 * banco comparte una sola base y hay pruebas que buscan por apellido; dejar
 * cuatro Zuleta dentro haría fallar a la siguiente que cuente resultados.
 */
await borrarMisFichas();

console.log(`\n══ ${total} aserciones, ${malos} FALLOS ══`);
if (graves.length) {
  console.log('\n▲▲ FALLOS GORDOS (una cédula entera, el dato de otro paciente, una cita en la ficha equivocada):');
  for (const f of graves) console.log(`   · ${f}`);
}
if (fallos.length) {
  console.log('\nTODOS LOS FALLOS:');
  for (const f of fallos) console.log(`   - ${f}`);
}

await prisma.$disconnect();
process.exit(malos ? 1 : 0);
