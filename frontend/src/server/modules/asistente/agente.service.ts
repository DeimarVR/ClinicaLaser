import { env } from '@/server/config/env';
import { createLogger } from '@/server/lib/logger';
import { ESPERA, ErrorDeIA, iaDisponible, preguntarle, type MensajeGroq } from './groq';
import { herramientasDe, loQueHace, PANTALLAS, paraElModelo, POR_NOMBRE } from './herramientas';
import { responder as responderConElBot } from '../bot/cerebro.service';
import { fechaDeLaFrase, horaDeLaFrase, hoyEnLaClinica, plataDeLaFrase, sinRepetir } from './lenguaje';
import { interpretar, noEntendi } from './reglas';
import { firmarPase } from './pase';
import type { Peticion, RespuestaDelAgente } from './tipos';

const log = createLogger('asistente');

/**
 * El asistente del panel.
 *
 * Dos modos, y el orden importa: si la IA está encendida se le pregunta a
 * ella, porque entiende matices que ninguna lista de palabras clave cubre. Si
 * está apagada, si falla, si tarda o si se acabó el tope del día, mandan las
 * reglas. El chat nunca se queda mudo.
 *
 * Lo que el modelo NO hace, y esto es el diseño entero: no lee la base de
 * datos ni escribe en ella. Recibe lo que escribió la persona y devuelve QUÉ
 * acción corresponde y con qué parámetros. La búsqueda, el guardado y los
 * permisos siguen pasando por las rutas de siempre, con su `requireRole` y sus
 * validaciones. Una alucinación del modelo es, como mucho, una acción que no
 * se aplica.
 */

/** Lo único que viaja a Groq además de lo que la persona escribió. */
function instrucciones(rol: string, pantalla?: string): string {
  return [
    'Eres el asistente del panel de Clinilaser, un centro de rehabilitación e implante capilar en Pasto, Colombia.',
    'Hablas con el equipo del centro, no con pacientes.',
    '',
    'CÓMO RESPONDES',
    '- Siempre en español, en el tono de un compañero de trabajo: breve, claro y cotidiano.',
    '- Una o dos frases. Nada de listas largas ni de explicar lo que vas a hacer antes de hacerlo.',
    '- Si usas una herramienta, el texto acompaña la acción; no la repite ni la describe paso a paso.',
    '',
    'QUÉ HACES',
    '- Para cualquier cosa que se pueda hacer con una herramienta, úsala. No expliques cómo hacerlo a mano.',
    '- Si falta un dato para la herramienta, pregunta por ese dato y no uses la herramienta todavía.',
    '- Pregunta como habla la gente. NUNCA pidas una fecha en formato YYYY-MM-DD ni ningún otro formato técnico: pregunta «¿qué día?» y conviértelo tú.',
    '- El año no lo inventas. Si no dicen el año, es el de hoy, o el que viene si ese día ya pasó.',
    '- Un día suelto («el 9», «el día 9») es de ESTE mes; si ese día ya pasó, del mes que viene. NUNCA preguntes de qué mes es.',
    '- Una hora suelta entre la 1 y las 6 es de la tarde. No preguntes si es am o pm.',
    '- Pregunta como mucho UNA cosa, y solo si sin ella no se puede hacer nada. Es mejor dejar el formulario abierto con lo que entendiste que interrogar a quien está atendiendo.',
    '- Si piden algo que ninguna herramienta cubre, dilo en una frase. No lo inventes.',
    '',
    'QUÉ NO HACES',
    '- No das consejo médico, ni diagnósticos, ni dosis, ni pronósticos. Eso lo decide la profesional.',
    '- No te inventas precios, saldos, existencias ni fechas: no ves la base de datos. Si preguntan un dato, usa la herramienta de consulta que corresponda.',
    '- No prometes resultados de ningún tratamiento.',
    '',
    `Hoy es ${hoyEnLaClinica()}. La zona horaria del centro es ${env.CLINIC_TIMEZONE}.`,
    `Quien te escribe tiene el rol ${rol}.`,
    /*
     * La pantalla se comprueba contra la lista de verdad antes de meterla en
     * las instrucciones. Venía del navegador y se interpolaba tal cual: no
     * sirve para gran cosa —quien la manda es quien pregunta— pero es un dato
     * del cliente colándose en el mensaje de sistema, y eso no se hace.
     */
    pantalla && Object.hasOwn(PANTALLAS, pantalla)
      ? `Ahora mismo está en la pantalla «${pantalla}».`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Arregla lo que el modelo escribió mal antes de descartarlo.
 *
 * Pasa constantemente: se le pide una fecha en YYYY-MM-DD y contesta «mañana»,
 * o un valor en pesos y contesta «64 mil». Tirar la acción por eso sería
 * perder una orden que se entendió bien. Se traduce aquí y, si aun así no
 * cuadra, entonces sí se descarta.
 */
/**
 * Pone un año creíble en una fecha que ya viene bien escrita.
 *
 * El modelo inventa años. Pasó de verdad: «agéndame una cita el día 9» abrió el
 * formulario en el **9 de octubre de 2006**. Formato correcto, validación
 * superada, año de hace veinte años — y una cita en el pasado se guarda sin que
 * nada proteste.
 *
 * Así que el año no se da por bueno: si cae fuera del año pasado, este y el que
 * viene, se descarta y se recalcula. El día y el mes sí son del modelo, que es
 * lo que de verdad dijo la persona.
 */
function conAnioSensato(clave: string, hoy: string): string {
  const [anio, mes, dia] = clave.split('-');
  const actual = Number(hoy.slice(0, 4));
  if (Math.abs(Number(anio) - actual) <= 1) return clave;

  const esteAnio = `${actual}-${mes}-${dia}`;
  /*
   * Si al reanclarlo queda muy atrás, se entiende el del año que viene: nadie
   * agenda en enero del año que ya pasó. Seis meses es el mismo criterio que
   * usa `fechaDeLaFrase` para «el 5 de enero» dicho en diciembre.
   */
  const distancia = (Date.parse(`${esteAnio}T00:00:00Z`) - Date.parse(`${hoy}T00:00:00Z`)) / 86_400_000;
  if (Number.isFinite(distancia) && distancia < -183) return `${actual + 1}-${mes}-${dia}`;
  return esteAnio;
}

function enderezar(params: Record<string, unknown>): Record<string, unknown> {
  const limpio: Record<string, unknown> = { ...params };

  if (typeof limpio.fecha === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(limpio.fecha)) {
    /*
     * Un número pelado en el campo FECHA es el día del mes. Fuera de este
     * campo «9» no significa nada —podría ser una hora o una cantidad— pero
     * aquí sí, y es lo que contesta el modelo cuando la persona dijo «el 9».
     */
    const soloNumero = limpio.fecha.trim();
    const leida = /^\d{1,2}$/.test(soloNumero)
      ? fechaDeLaFrase(`el ${soloNumero}`)
      : fechaDeLaFrase(limpio.fecha);
    if (leida) limpio.fecha = leida;
    else delete limpio.fecha;
  }

  if (typeof limpio.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(limpio.fecha)) {
    limpio.fecha = conAnioSensato(limpio.fecha, hoyEnLaClinica());
  }

  if (typeof limpio.hora === 'string' && !/^\d{2}:\d{2}$/.test(limpio.hora)) {
    const leida = horaDeLaFrase(limpio.hora);
    if (leida) limpio.hora = leida;
    else delete limpio.hora;
  }

  for (const campo of ['valor', 'cantidad'] as const) {
    if (typeof limpio[campo] === 'string') {
      const leido = plataDeLaFrase(limpio[campo] as string);
      if (leido !== null) limpio[campo] = leido;
      else delete limpio[campo];
    }
  }

  // Una cadena vacía es un campo que el modelo no supo llenar, no un valor.
  for (const [clave, valor] of Object.entries(limpio)) {
    if (typeof valor === 'string' && valor.trim() === '') delete limpio[clave];
  }

  return limpio;
}

/** Lo que se le dice a la persona cuando la IA no pudo. Corto y sin detalles. */
function disculpa(causa: ErrorDeIA['causa']): string {
  if (causa === 'timeout') return 'La IA tardó demasiado. Inténtalo otra vez.';
  /*
   * Esta frase importa: con el plan gratuito pasa a menudo, y es lo que le
   * dice a la persona que espere diez segundos en vez de ir a buscar a quien
   * sepa de computadores.
   */
  if (causa === 'ritmo') {
    return 'Vamos muy rápido para el plan de la IA. Espera unos segundos y repítemelo.';
  }
  return 'La IA no está disponible ahora mismo. Puedo seguir con lo básico: dime la frase completa, por ejemplo «agéndame a Ana López el 9 a las 6pm».';
}

export interface Contexto {
  rol: string;
  /** Quién escribe. El pase de confirmación se firma a su nombre. */
  usuario: string;
  /** Lo llama la ruta antes de gastar; devuelve false si se pasó del tope. */
  reservarCupo?: () => Promise<boolean>;
  /** Lo llama la ruta si la llamada falló, para no cobrar lo que no se usó. */
  devolverCupo?: () => Promise<void>;
}

/**
 * EL MOTOR NUEVO: el mismo cerebro que el bot de WhatsApp.
 *
 * ------------------------------------------------------------------------
 * Qué estaba roto, en una frase
 * ------------------------------------------------------------------------
 *
 * Lo de abajo —lo que sigue siendo el motor viejo— hace UNA llamada al modelo,
 * coge la primera herramienta que pida, la convierte en una orden para la
 * pantalla y contesta con una frase enlatada. Nunca hay segunda vuelta, así
 * que el modelo jamás ve el resultado de nada: el asistente puede MOVER la
 * pantalla, pero no puede RESPONDER una pregunta.
 *
 * Eso es lo que el dueño vio: preguntó «¿qué citas tiene (nombre)?» y el asistente
 * contestó «Busco a «(nombre) (nombre)».» cuatro veces seguidas. No era un bucle ni
 * el intérprete por reglas: era un asistente sin forma de contestar. Lo único
 * que sabía hacer con un nombre era abrir el buscador de pacientes, y como ya
 * estaba en esa pantalla, por fuera no pasaba nada.
 *
 * ------------------------------------------------------------------------
 * Por qué el cerebro del bot y no uno nuevo
 * ------------------------------------------------------------------------
 *
 * Porque ya existe, lleva meses en producción y tiene unas dos mil
 * comprobaciones detrás. Da el bucle de herramientas, el relevo a Gemini, el
 * manejo de fechas y horas, el «esto no lo sé» honesto y la confirmación en dos
 * pasos. Mantener dos motores es lo que hizo que el de ustedes fuera siempre el
 * peor de los dos.
 *
 * Lo que NO se comparte, y es deliberado: la lista de herramientas (ahí vive el
 * permiso), el prompt, el portero de salida —que bloquea precios y datos
 * clínicos, justo lo que el mostrador necesita leer— y el filtro de tono. Todo
 * eso lo decide el canal dentro del cerebro.
 *
 * El interruptor `ASISTENTE_MOTOR=viejo` devuelve el de antes sin desplegar,
 * por si algo no cuadra con una paciente delante. Se borra cuando sobre.
 */
export async function responder(
  peticion: Peticion,
  contexto: Contexto,
): Promise<RespuestaDelAgente> {
  if (env.ASISTENTE_MOTOR !== 'viejo') {
    return conElCerebroDelBot(peticion, contexto);
  }
  return conElMotorViejo(peticion, contexto);
}

/**
 * El intérprete por palabras, firmado, para cuando no hay modelo.
 *
 * No contesta preguntas —no lee la base— pero sí lleva a una pantalla con el
 * filtro puesto, que es la mitad de lo que se le pide al asistente en el
 * mostrador. Quedarse completamente mudo cuando se acaba el tope de la tarde
 * es peor que contestar lo que sí se sabe hacer.
 */
function porReglasFirmadas(peticion: Peticion, contexto: Contexto): RespuestaDelAgente | null {
  const salida = interpretar(peticion.message);
  if (!salida?.necesitaConfirmar || !salida.action) return salida;
  const { type, ...params } = salida.action;
  return { ...salida, pase: firmarPase(contexto.usuario, type, params) };
}

async function conElCerebroDelBot(
  peticion: Peticion,
  contexto: Contexto,
): Promise<RespuestaDelAgente> {
  if (!iaDisponible()) {
    /*
     * Sin modelo mandan las reglas, y si tampoco entienden se dice la verdad.
     * Lo que NO se hace es disimular: el aviso dice que falta el servicio de
     * IA, no que no se entendió la frase.
     */
    return (
      porReglasFirmadas(peticion, contexto) ?? {
        reply:
          'Ahora mismo no puedo responderte: el asistente está sin servicio de IA. ' +
          'Si se repite, revisa el tope diario en la configuración.',
        origen: 'reglas',
      }
    );
  }

  if (contexto.reservarCupo && !(await contexto.reservarCupo())) {
    log.error('tope de IA alcanzado');
    return (
      porReglasFirmadas(peticion, contexto) ?? {
        reply:
          'Se alcanzó el tope de uso de la IA de hoy. Puedo seguir con lo básico: llevarte a una ' +
          'pantalla, buscar un paciente o una factura, y consultar caja, por cobrar o inventario. ' +
          'Si hace falta más, se sube el tope en la configuración.',
        origen: 'reglas',
      }
    );
  }

  try {
    const salida = await responderConElBot({
      canal: 'panel',
      rol: contexto.rol,
      pantalla: peticion.pantalla,
      /*
       * La ficha señalada en la lista de botones, si se señaló una. Viaja por
       * su lado y no dentro del texto: lo que desempata a tres pacientes que se
       * llaman igual es el identificador, no el nombre que se vuelve a escribir.
       */
      pacienteElegido: peticion.pacienteElegido,
      citaElegida: peticion.citaElegida,
      texto: peticion.message,
      historial: peticion.history.map((m) => ({
        de: m.role === 'user' ? ('persona' as const) : ('bot' as const),
        texto: m.content,
      })),
    });

    return {
      reply: salida.respuesta,
      /*
       * La acción viaja tal cual la armó la herramienta. El navegador ya sabe
       * ejecutarla: son los mismos tipos de siempre (`src/lib/accionDelAsistente.ts`).
       */
      action: salida.accion as RespuestaDelAgente['action'],
      origen: salida.origen === 'ia' ? 'ia' : 'reglas',
    };
  } catch (fallo) {
    await contexto.devolverCupo?.();
    log.error('el asistente falló', { detalle: String(fallo).slice(0, 200) });
    /*
     * Si los dos proveedores están caídos y la frase es de las que las reglas
     * entienden, se atiende igual. El aviso de avería solo sale cuando tampoco
     * las reglas pueden hacer nada con ella.
     */
    return (
      porReglasFirmadas(peticion, contexto) ?? {
        reply: 'Se me cruzaron los cables. Inténtalo otra vez en un momento.',
        origen: 'reglas',
      }
    );
  }
}

async function conElMotorViejo(
  peticion: Peticion,
  contexto: Contexto,
): Promise<RespuestaDelAgente> {
  const disponibles = herramientasDe(contexto.rol);

  /*
   * Las reglas también firman su propuesta.
   *
   * Es el camino que atiende cuando la IA está apagada, cuando se acabó el tope
   * y cuando Groq falla, o sea la mayor parte del tiempo. Si solo firmara el
   * camino de la IA, la garantía se caería justo cuando el sistema está peor.
   */
  const conPase = (salida: RespuestaDelAgente | null): RespuestaDelAgente | null => {
    if (!salida?.necesitaConfirmar || !salida.action) return salida;
    const { type, ...params } = salida.action;
    return { ...salida, pase: firmarPase(contexto.usuario, type, params) };
  };

  /* ---- Reglas, cuando no hay IA ------------------------------------- */
  if (!iaDisponible()) {
    return conPase(interpretar(peticion.message)) ?? noEntendi();
  }

  /* ---- Tope de gasto ------------------------------------------------ */
  if (contexto.reservarCupo && !(await contexto.reservarCupo())) {
    log.error('tope de IA alcanzado');
    const porReglas = conPase(interpretar(peticion.message));
    if (porReglas) return porReglas;
    return {
      reply:
        'Se alcanzó el tope de uso de la IA. Puedo seguir con lo básico: llevarte a una ' +
        'pantalla, buscar un paciente o una factura, y consultar caja, por cobrar o inventario.',
      origen: 'reglas',
    };
  }

  /* ---- Modo IA ------------------------------------------------------ */
  const mensajes: MensajeGroq[] = [
    { role: 'system', content: instrucciones(contexto.rol, peticion.pantalla) },
    ...peticion.history.map((m) => ({ role: m.role, content: m.content }) as MensajeGroq),
    { role: 'user', content: peticion.message },
  ];

  try {
    const bruto = await preguntarle({
      mensajes,
      herramientas: paraElModelo(disponibles),
      espera: ESPERA.accion,
      temperatura: 0.2,
    });

    /*
     * Lo que escribió el modelo pasa por el quitarrepetidos antes de usarse.
     * Los modelos que razonan sueltan a veces sus borradores en la respuesta
     * final —la misma pregunta cinco veces seguidas y sin espacios— y quien lo
     * lee en el mostrador ve un asistente que tartamudea.
     */
    const salida = { ...bruto, texto: sinRepetir(bruto.texto) };

    /*
     * Solo la primera llamada. El modelo a veces propone tres acciones de
     * golpe, y en un panel donde cada acción cambia de pantalla eso es un
     * desastre: se hace una, se ve el resultado, y se sigue.
     */
    const llamada = salida.llamadas[0];
    if (!llamada) {
      return {
        reply: salida.texto || 'No estoy seguro de qué necesitas. ¿Me lo dices de otra forma?',
        origen: 'ia',
      };
    }

    const herramienta = POR_NOMBRE.get(llamada.nombre);
    if (!herramienta || !disponibles.includes(herramienta)) {
      log.error('el modelo pidió una herramienta que no existe o no le toca', {
        herramienta: llamada.nombre,
        rol: contexto.rol,
      });
      return {
        reply: salida.texto || 'Eso no lo puedo hacer desde aquí.',
        origen: 'ia',
      };
    }

    const validado = herramienta.esquema.safeParse(enderezar(llamada.argumentos));
    if (!validado.success) {
      log.error('parámetros inválidos del modelo', {
        herramienta: llamada.nombre,
        fallo: validado.error.issues[0]?.message,
      });
      return {
        reply:
          salida.texto ||
          'Me falta un dato para hacer eso. ¿Me lo dices completo?',
        origen: 'ia',
      };
    }

    const params = validado.data as Record<string, unknown>;
    const action = { type: herramienta.name, ...params };

    if (herramienta.riesgo === 'escribir') {
      const resumen = herramienta.confirmacion?.(params) ?? 'Esta acción cambia datos.';
      return {
        reply: salida.texto || `${resumen} ¿Lo confirmo?`,
        action,
        necesitaConfirmar: true,
        resumen,
        /*
         * El pase viaja con la propuesta y tiene que volver con el sí. Es lo
         * que le permite al servidor saber que esto SE PROPUSO, en vez de
         * fiarse de que el navegador haya enseñado un resumen.
         */
        pase: firmarPase(contexto.usuario, herramienta.name, params),
        origen: 'ia',
      };
    }

    /*
     * Si el modelo no escribió nada —y devolver solo la acción es lo más
     * común—, se cuenta qué se hizo en vez de un «Listo.» que no dice nada.
     */
    return { reply: salida.texto || loQueHace(herramienta.name, params), action, origen: 'ia' };
  } catch (fallo) {
    const causa = fallo instanceof ErrorDeIA ? fallo.causa : 'proveedor';

    /*
     * El cupo se devuelve solo si Groq NO llegó a trabajar.
     *
     * Antes se devolvía siempre, y eso abría el agujero que el tope existe
     * para tapar: cuando la llamada se corta por tiempo, Groq ya generó la
     * respuesta y la cobra —somos nosotros los que dejamos de esperar—, y lo
     * mismo cuando contesta algo que no se entiende. Devolver ahí es gastar
     * sin que el contador avance: el tope nunca se alcanza y la factura sí.
     *
     * Un error del proveedor o de red, en cambio, no se cobra: eso sí vuelve.
     */
    // Un corte por ritmo tampoco se cobra: Groq ni llegó a generar nada.
    const groqTrabajo = causa === 'timeout' || causa === 'formato';
    if (!groqTrabajo) await contexto.devolverCupo?.();
    log.error('el agente cayó al respaldo', { causa, detalle: String(fallo).slice(0, 200) });

    /*
     * Si las reglas entienden la frase, se contesta como si nada: a quien
     * pregunta no le importa qué motor la atendió. El aviso de que la IA falló
     * solo aparece cuando tampoco las reglas pueden.
     */
    const porReglas = conPase(interpretar(peticion.message));
    if (porReglas) return porReglas;

    return { reply: disculpa(causa), origen: 'reglas' };
  }
}
