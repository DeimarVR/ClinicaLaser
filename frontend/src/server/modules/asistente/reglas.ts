import type { RespuestaDelAgente } from './tipos';
import { PANTALLAS, type Pantalla } from './herramientas';
import {
  DIAS,
  fechaDeLaFrase,
  horaDeLaFrase,
  hoyEnLaClinica,
  loQueQueda,
  normalizar,
  plataDeLaFrase,
} from './lenguaje';

/**
 * El asistente sin inteligencia artificial.
 *
 * Existe para que el chat NUNCA quede muerto: si la IA está apagada, si se cae
 * Groq, si se acabó el tope de gasto o si tarda demasiado, estas reglas cubren
 * lo que se pide todos los días. No entiende matices; entiende órdenes.
 *
 * Con la IA encendida, estas reglas son el plan B y no el plan A: el modelo
 * entiende matices que ninguna lista de palabras clave va a cubrir. Pero
 * cubren de sobra lo que se pide a diario, así que un día sin Groq el panel
 * sigue siendo usable en vez de quedarse con un chat que solo pide perdón.
 *
 * Una regla devuelve null si no es lo suyo; se recorren en orden y gana la
 * primera que reconoce la frase. El orden importa: las consultas van antes que
 * «navegar», que es la más amplia y se las comería.
 */

type Regla = (frase: string, t: string) => RespuestaDelAgente | null;

const respuesta = (
  reply: string,
  action?: RespuestaDelAgente['action'],
  extra: Partial<RespuestaDelAgente> = {},
): RespuestaDelAgente => ({ reply, action, origen: 'reglas', ...extra });

/** Cómo se dice cada pantalla en el día a día del centro. */
const COMO_LA_LLAMAN: Array<[RegExp, Pantalla]> = [
  [/\b(caja|cierre|cierre de caja)\b/, 'caja'],
  [/\b(por cobrar|deudas?|lo que (me |nos )?deben|cartera)\b/, 'por-cobrar'],
  [/\b(factura(s|cion)?|facturas)\b/, 'facturacion'],
  [/\b(inventario|productos?|stock|existencias?)\b/, 'inventario'],
  [/\b(citas?|agenda|agendamiento)\b/, 'citas'],
  [/\b(control de pacientes?|controles|historias?|fichas?)\b/, 'control-pacientes'],
  [/\b(pacientes?)\b/, 'pacientes'],
  [/\b(consentimientos?|firmas?)\b/, 'consentimientos'],
  [/\b(fotos?|galeria|resultados?)\b/, 'fotos'],
  [/\b(tratamientos?|servicios?)\b/, 'tratamientos'],
  /*
   * WhatsApp va ANTES de «mensajes» a propósito: el orden decide, y «mírame
   * los mensajes de whatsapp» —que es como se dice en el mostrador— caía en
   * la bandeja del formulario de la web, que no tiene nada que ver. «El bot»
   * también lleva aquí: para quien atiende, el bot ES esta pantalla, porque
   * es el único sitio donde se ve lo que hizo.
   */
  [/\b(whatsapp|whats|wasap|wasapp|wpp|bot)\b/, 'whatsapp'],
  [/\b(mensajes?|contacto)\b/, 'mensajes'],
  [/\b(sitio|pagina|web|landing)\b/, 'sitio'],
  [/\b(inicio|panel|tablero|home)\b/, 'inicio'],
];

const VERBOS_IR = /\b(llevame|lleveme|ir|vamos|anda|abre(me)?|abrir|muestrame|muestra|ver|quiero ver|necesito ver|entra|ve)\b/;
const VERBOS_BUSCAR = /\b(busca(me)?|buscar|encuentra|encontrar|donde esta|dame)\b/;

const reglas: Regla[] = [
  /* ---- Saludos y qué sabe hacer ----------------------------------- */
  (_, t) => {
    if (!/^(hola|buenas|buenos dias|buenas tardes|buenas noches|hey|que tal)\b/.test(t)) return null;
    return respuesta(
      'Hola. Puedo llevarte a cualquier pantalla, buscar pacientes y facturas, ' +
        'consultar la caja, lo que falta por cobrar y el inventario, y dejarte listos los ' +
        'formularios de factura, cita o paciente. Dime qué necesitas.',
    );
  },
  (_, t) => {
    if (!/\b(que (puedes|sabes) hacer|ayuda|en que me ayudas|opciones)\b/.test(t)) return null;
    return respuesta(
      'Prueba con: «llévame a caja», «busca a juan moncayo», «cuánto entró hoy», ' +
        '«qué hay que comprar», «hazle una factura a maría por 64 mil», ' +
        '«agéndame a pedro mañana a las 3» o «entraron 5 kapilsan».',
    );
  },

  /* ---- Consultas ---------------------------------------------------- */
  (frase, t) => {
    if (!/\b(cuanto (entro|se facturo|hicimos|llevamos)|como (vamos|va la caja)|caja de)\b/.test(t)) {
      return null;
    }
    const periodo = /\bmes\b/.test(t) ? 'mes' : /\bsemana\b/.test(t) ? 'semana' : 'dia';
    const fecha = fechaDeLaFrase(frase) ?? hoyEnLaClinica();
    return respuesta('Te muestro el resumen de caja.', { type: 'consultar_caja', periodo, fecha });
  },
  (frase, t) => {
    if (!/\b(quien (me |nos )?debe|por cobrar|cuanto (me |nos )?deben|deudas?|cartera)\b/.test(t)) {
      return null;
    }
    const q = loQueQueda(frase, /\b(quien|me|nos|debe|deben|por cobrar|cuanto|deudas?|cartera|de)\b/gi);
    return respuesta(
      'Aquí está lo que falta por cobrar.',
      { type: 'consultar_por_cobrar', ...(q.length > 2 ? { q } : {}) },
    );
  },
  (_, t) => {
    if (!/\b(que (hay que|tengo que|hace falta) (comprar|pedir)|que falta|esta(n)? (bajo|agotad))/.test(t)) {
      return null;
    }
    return respuesta('Esto es lo que está por debajo del mínimo.', {
      type: 'consultar_inventario',
      soloBajos: true,
    });
  },
  /*
   * La agenda VA ANTES que la pregunta por existencias.
   *
   * Estaba después, y «qué hay en la agenda hoy» se convertía en una búsqueda
   * en el inventario de un producto llamado «qué en la agenda hoy»: la regla
   * de existencias se disparaba con el «hay» suelto y se comía la frase.
   */
  (frase, t) => {
    const nombraLaAgenda = /\b(agenda|citas?)\b/.test(t);
    /*
     * «quién viene» y «quién tengo» valen por sí solas. Antes esta regla
     * exigía además la palabra «agenda» o «cita», así que «quién viene
     * mañana» —que es como se pregunta de verdad— no la entendía nadie.
     */
    const preguntaPorElDia = /\bquien (viene|tengo|atiendo|atendemos)\b/.test(t);
    if (!nombraLaAgenda && !preguntaPorElDia) return null;
    if (!/\b(que (hay|tengo)|como (esta|va)|agenda de|citas de)\b/.test(t) && !preguntaPorElDia) {
      return null;
    }
    const fecha = fechaDeLaFrase(frase) ?? hoyEnLaClinica();
    return respuesta('Te muestro la agenda.', { type: 'consultar_agenda', fecha });
  },
  (frase, t) => {
    /*
     * Hace falta una palabra que de verdad pregunte por cantidad. Con el «hay»
     * suelto bastaba, y cualquier frase que lo llevara dentro acababa siendo
     * una búsqueda de producto.
     */
    if (!/\b(cuantos?|cuanta|quedan?|tenemos)\b/.test(t)) return null;
    const q = loQueQueda(frase, /\b(cuantos?|cuanta|quedan?|hay|tenemos|de|del|en inventario|me)\b/gi);
    if (q.length < 3) return null;
    return respuesta(`Busco «${q}» en el inventario.`, { type: 'consultar_inventario', q });
  },

  /* ---- Buscar ------------------------------------------------------- */
  /*
   * Tiene que haber un verbo de buscar o de abrir, no basta con que aparezca
   * la palabra «paciente».
   *
   * Sin esa exigencia, «saqué 2 minoxidil para un paciente» y «cuál es el
   * pronóstico de este paciente» entraban aquí y se convertían en una
   * búsqueda sin sentido. Lo atrapó la prueba: una regla que se dispara de
   * más es peor que una que se queda corta, porque la que se queda corta deja
   * pasar la frase al modelo y la otra se la roba.
   */
  (frase, t) => {
    if (!VERBOS_BUSCAR.test(t) && !VERBOS_IR.test(t)) return null;
    // «busca la factura 120» es de la regla siguiente, no de esta.
    if (/\bfactura\b/.test(t)) return null;
    /*
     * Hace falta la palabra «paciente», O un «busca A fulano»: en español ese
     * «a» delante del nombre es lo que distingue buscar a una persona de
     * buscar una cosa («busca kapilsan»).
     *
     * Sin esa segunda vía, «busca a juan moncayo» no lo entendía nadie — y es
     * literalmente el ejemplo que el propio asistente pone cuando le preguntan
     * qué sabe hacer.
     */
    const porLaPalabra = /\b(paciente|historia|ficha)\b/.test(t);
    const porElNombre = /\b(busca(me)?|buscar|encuentra|encontrar|dame)\s+a\s+[a-z]/.test(t);
    if (!porLaPalabra && !porElNombre) return null;
    const q = loQueQueda(
      frase,
      VERBOS_BUSCAR,
      VERBOS_IR,
      /\b(el|la|al|a|de|del|paciente|historia|ficha|me|por favor)\b/gi,
    );
    if (q.length < 2) return null;
    return respuesta(`Busco a «${q}».`, { type: 'buscar_paciente', q });
  },
  (frase, t) => {
    if (!/\bfactura\b/.test(t)) return null;
    if (!VERBOS_BUSCAR.test(t) && !VERBOS_IR.test(t)) return null;
    if (/\b(nueva|hazle|hacer|crear|crea)\b/.test(t)) return null;
    const q = loQueQueda(
      frase,
      VERBOS_BUSCAR,
      VERBOS_IR,
      /\b(el|la|al|a|de|del|factura|numero|me|por favor)\b/gi,
    );
    if (q.length < 2) return null;
    return respuesta(`Busco la factura de «${q}».`, { type: 'buscar_factura', q });
  },

  /* ---- Rellenar formularios ---------------------------------------- */
  (frase, t) => {
    if (!/\b(factura|cobrar?le|cobro)\b/.test(t)) return null;
    if (!/\b(nueva|hazle|hacer|haz|crear|crea|generar|genera|ponle)\b/.test(t)) return null;
    const valor = plataDeLaFrase(frase) ?? undefined;
    const cliente = nombreDespuesDe(frase, /\b(a|para)\b/);
    return respuesta(
      'Te dejo lista la factura. Revísala antes de guardar.',
      { type: 'nueva_factura', ...(cliente ? { cliente } : {}), ...(valor ? { valor } : {}) },
    );
  },
  (frase, t) => {
    /*
     * Esta regla abría el formulario de cita nueva con solo ver la palabra
     * «agenda». «Llévame a agenda», «abre la agenda», «muéstrame la agenda» y
     * hasta «agenda» a secas abrían una cita en blanco —y «llévame a agenda»
     * la abría con un paciente llamado «agenda»—. La agenda es, casi siempre,
     * un sitio al que ir, no una cita que crear.
     *
     * Ahora hacen falta dos cosas: que NO haya un verbo de ir, y que haya o
     * bien un verbo de agendar CON terminación (agéndame, agendar, agendemos:
     * el sustantivo «agenda» pelado ya no cuenta), o bien la palabra «cita»
     * junto a un verbo de crear.
     */
    if (VERBOS_IR.test(t)) return null;
    const verboDeAgendar = /\b(agenda(me|le|r|mos)|programa(r|me|le)?)\b/.test(t);
    const pideUnaCita =
      /\bcitas?\b/.test(t) && /\b(nueva|nuevo|crear?|crea|haz(le|me)?|pon(le|me)?|separa(le|me)?)\b/.test(t);
    if (!verboDeAgendar && !pideUnaCita) return null;
    const fecha = fechaDeLaFrase(frase) ?? undefined;
    const hora = horaDeLaFrase(frase) ?? undefined;
    const paciente = nombreDespuesDe(frase, /\b(a|para)\b/);
    return respuesta('Te abro la cita con lo que entendí. Confirma el horario antes de guardar.', {
      type: 'nueva_cita',
      ...(paciente ? { paciente } : {}),
      ...(fecha ? { fecha } : {}),
      ...(hora ? { hora } : {}),
      // Para elegir el tratamiento del catálogo en el formulario; no va a la URL.
      motivo: frase,
    });
  },
  (frase, t) => {
    if (!/\bpaciente\b/.test(t) || !/\b(nuevo|nueva|crear|crea|registra|agrega)\b/.test(t)) {
      return null;
    }
    /*
     * Se intenta primero por «se llama» y «llamado», y solo después por
     * «paciente». Con un único marcador, «registra un paciente nuevo que se
     * llama juan moncayo» daba como nombre «nuevo»: lo que sigue a «paciente»
     * es el adjetivo, no la persona.
     */
    const nombre =
      nombreDespuesDe(frase, /\b(se llama|llamad[oa])\b/) ??
      nombreDespuesDe(frase, /\b(paciente)\b/);
    return respuesta('Te abro el formulario de paciente nuevo.', {
      type: 'nuevo_paciente',
      ...(nombre ? { nombre } : {}),
    });
  },

  /* ---- Inventario: escribir (pide confirmación) --------------------- */
  (frase, t) => {
    const entrada = /\b(entraron|llegaron|ingreso|ingresaron|compre|compramos|recibimos)\b/.test(t);
    const salida = /\b(saque|sacamos|salieron|se uso|usamos|gaste|gastamos)\b/.test(t);
    if (!entrada && !salida) return null;

    const cantidad = (frase.match(/\b(\d{1,4})\b/) ?? [])[1];
    if (!cantidad) return null;

    const producto = loQueQueda(
      frase,
      /\b(entraron|llegaron|ingreso|ingresaron|compre|compramos|recibimos|saque|sacamos|salieron|se uso|usamos|gaste|gastamos)\b/gi,
      /\b\d{1,4}\b/g,
      /\b(de|del|unidades?|cajas?|para|un|una|unos|unas|el|la|los|las)\b/gi,
    );
    if (producto.length < 2) return null;

    const tipo = entrada ? 'ENTRADA' : 'SALIDA';
    return respuesta(
      `Voy a registrar ${tipo === 'SALIDA' ? 'una salida' : 'una entrada'} de ${cantidad} de «${producto}». ¿Lo confirmo?`,
      { type: 'movimiento_inventario', producto, tipo, cantidad: Number(cantidad) },
      {
        necesitaConfirmar: true,
        resumen: `${tipo === 'SALIDA' ? 'Sacar' : 'Ingresar'} ${cantidad} de «${producto}».`,
      },
    );
  },

  /* ---- Navegar. Va de última: es la más amplia y se comería a las demás. */
  (frase, t) => {
    // «agenda» a secas también es un sitio al que ir, como «caja» o «citas».
    if (!VERBOS_IR.test(t) && !/^(caja|inventario|citas?|agenda|pacientes|facturacion)$/.test(t)) {
      return null;
    }
    for (const [patron, pantalla] of COMO_LA_LLAMAN) {
      if (patron.test(t)) {
        return respuesta(`Te llevo a ${pantalla.replace('-', ' ')}.`, { type: 'navegar', pantalla });
      }
    }
    return null;
  },
];

/**
 * Devuelve el tramo de la frase ORIGINAL que corresponde a un tramo ya
 * normalizado, palabra por palabra. Así se recuperan tildes y mayúsculas.
 */
function conSusTildes(frase: string, normalizado: string): string | undefined {
  const palabras = normalizado.split(/\s+/).filter(Boolean);
  if (!palabras.length) return undefined;

  const originales = frase.split(/\s+/).filter(Boolean);
  const salida: string[] = [];
  let desde = 0;
  for (const palabra of palabras) {
    const donde = originales.findIndex(
      (suya, i) => i >= desde && normalizar(suya).replace(/[^a-z0-9]/g, '') === palabra,
    );
    // Si no se encuentra, se devuelve lo normalizado antes que nada.
    if (donde === -1) return normalizado;
    salida.push(originales[donde]);
    desde = donde + 1;
  }
  return salida.join(' ');
}

/** El nombre que viene después de «a», «para», «el paciente»… */
function nombreDespuesDe(frase: string, marca: RegExp): string | undefined {
  const t = normalizar(frase);
  /*
   * El corte va contra el texto YA normalizado, así que las palabras de aquí
   * tienen que ir sin tildes y sin eñe. Decía «mañana» y por eso nunca
   * cortaba: «agéndame a pedro mañana a las 3» dejaba el paciente en «pedro
   * manana», y la cita se abría con un nombre que no existe.
   */
  /*
   * La lista de corte lleva TODAS las palabras de función que pueden venir
   * detrás del nombre, no solo las que abren una fecha. Faltaban «en», «como»,
   * «sin» y el «a la» de «a la 1» —solo estaba «a las», con la ese— y se
   * pegaban al nombre: «agéndame a juan en la tarde» abría la cita para un
   * paciente llamado «juan en», y «a la 1» para «juan a». Un nombre con una
   * preposición dentro no encuentra a nadie en la base.
   *
   * Y las palabras cortan solo si son la palabra ENTERA: sin el `\b` del final,
   * «(nombre) Delgado» se cortaba por el «de», «(nombre) (nombre)» por el «con»,
   * «(nombre) (nombre)» por el «por» y «(nombre) (nombre)» por el «la». La cita se abría para
   * «(nombre)» y el apellido se perdía. El `\d` se queda fuera del `\b` a propósito:
   * una hora como «10:30» no tiene frontera entre el 1 y el 0.
   */
  const CORTAN =
    'por|para|de|el|la|los|con|que|en|al|como|sin|desde|hasta|' +
    `manana|pasado|hoy|tarde|noche|a las?|${DIAS.join('|')}`;
  const encontrado = t.match(
    new RegExp(`${marca.source}\\s+([a-z\\s]{3,60}?)(?=\\s+(?:(?:${CORTAN})\\b|\\d)|$)`, 'i'),
  );
  const normalizado = encontrado?.[2]?.trim();

  /*
   * El corte se hace sobre el texto normalizado, pero lo que se devuelve son
   * las palabras ORIGINALES: «agéndame a (nombre) (nombre)» tiene que dar «(nombre)
   * (nombre)» y no «maria jose». El buscador de la base distingue las tildes, y un
   * nombre sin ellas en el formulario es un nombre que alguien va a corregir a
   * mano cada vez.
   */
  const nombre = normalizado ? conSusTildes(frase, normalizado) : undefined;
  if (!nombre || nombre.length < 3) return undefined;
  /*
   * Palabras que no son nombres de persona por mucho que sigan a un «a». El
   * filtro va contra el texto NORMALIZADO: antes se aplicaba sobre el nombre
   * tal cual lo escribió la persona, y como la expresión está en minúsculas,
   * una frase a gritos se lo saltaba entera. «AGÉNDAME UNA CITA A LAS 3 EL
   * VIERNES» abría la cita para un paciente llamado «LAS», y «HAZLE UNA FACTURA
   * A LAS 3 POR 50 MIL» le cobraba a un cliente «LAS».
   */
  const NO_SON_NOMBRES = /^(las?|los?|un|una|el|mi|su|este|esta|ver|cobrar|nuevo|nueva|otro|otra)\b/;
  if (NO_SON_NOMBRES.test(normalizar(nombre))) return undefined;
  return nombre;
}

/**
 * Lee la frase con las reglas. Devuelve null si ninguna la reconoce.
 *
 * Que devuelva null NO es un fallo: significa «esto no lo cubro, páselo a la
 * IA». Solo cuando la IA tampoco está se convierte en el mensaje de «no te
 * entendí».
 */
export function interpretar(frase: string): RespuestaDelAgente | null {
  const t = normalizar(frase);
  for (const regla of reglas) {
    const salida = regla(frase, t);
    if (salida) return salida;
  }
  return null;
}

/** Lo que se contesta cuando no hay IA y las reglas tampoco entendieron. */
export function noEntendi(): RespuestaDelAgente {
  return respuesta(
    'No te entendí. Puedo llevarte a una pantalla, buscar un paciente o una factura, ' +
      'consultar caja, por cobrar o inventario, y dejarte listo un formulario. ' +
      'Prueba con «llévame a caja» o «busca a juan moncayo».',
  );
}

export const PANTALLAS_VALIDAS = PANTALLAS;
