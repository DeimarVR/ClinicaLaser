import { env } from '@/server/config/env';
import { dondeServicioDe, listarMedicos, medicoPorDefecto, medicoPorId } from '@/server/modules/medicos/medicos.service';
import { hayVariasLineas, leerWhatsappDelCentro, lineaActual, lineas } from '@/server/modules/whatsapp/lineas';
import { DOCTOR_VALORACION_HASTA, horarioDe } from '@/server/services/availability';
import { esValoracionVirtual } from '@/lib/valoracionVirtual';
import { prisma } from '@/server/lib/prisma';
import { DIAS, hoyEnLaClinica } from '../asistente/lenguaje';
import { distancia } from '@/lib/parecido';
import { adjuntosDePreguntas, type Adjunto } from '../whatsapp/adjuntos';

/**
 * Lo único que el bot sabe de la clínica, y de dónde lo saca.
 *
 * Todo sale de la base o de la configuración; aquí no hay un solo dato escrito
 * a mano. La razón es la de siempre con los datos duplicados: el día que el
 * centro cambie el horario del sábado, lo va a cambiar en Horarios del panel y
 * no en un archivo de código. Si el horario estuviera escrito aquí, el bot
 * seguiría citando el viejo durante meses y nadie lo notaría hasta que alguien
 * llegara a una puerta cerrada.
 *
 * Lo que NO entra aquí, aunque esté en la base:
 *
 *   - El precio de los tratamientos (`Service.priceCop`). Está a un `select` de
 *     distancia y se queda fuera a propósito: la regla del centro es que los
 *     valores se dan en la valoración. Si el dato no llega al modelo, el modelo
 *     no lo puede decir ni queriendo, y eso es más fuerte que pedírselo.
 *
 *   - El número de sesiones recomendadas (`sessionsAdvice`). Igual: decir
 *     «son 8 sesiones» antes de que la vean es una promesa.
 *
 *   - Cualquier cosa de un paciente. El bot público no toca `Patient` ni
 *     `Appointment` para leer: solo pregunta por huecos libres.
 */

/**
 * Cuántas preguntas frecuentes puede llegar a conocer el bot.
 *
 * DOCE, y el número está elegido con la calculadora, no a ojo.
 *
 * El prompt del sistema viaja ENTERO en cada llamada a Groq, y hay hasta tres
 * llamadas por mensaje (`VUELTAS` en el cerebro). Hoy el prompt mide unos 2.000
 * caracteres. Una respuesta escrita por el centro mide entre 150 y 400
 * caracteres, así que meter veinte respuestas completas a pelo sumaría unos
 * 6.000 caracteres —el prompt se multiplicaría por cuatro— y lo pagaría CADA
 * conversación, incluida la del que solo escribió «hola». Por eso al prompt
 * entran solo las PREGUNTAS, que miden unos 40 caracteres cada una: doce
 * preguntas son ~500 caracteres, un 25% más de prompt y no un 300%.
 *
 * La respuesta completa se pide con la herramienta `respuesta_del_centro`, y
 * solo viaja en las conversaciones que de verdad preguntan algo de la lista.
 * Es el mismo reparto que ya tenían los tratamientos: los nombres en el prompt,
 * el detalle con la herramienta.
 *
 * Y hay un tope además del presupuesto: una lista de cuarenta preguntas haría
 * que el modelo tuviera que elegir entre cuarenta opciones en cada mensaje, y
 * eligiendo mal contesta la pregunta equivocada. Doce es lo que cabe en una
 * decisión. Cuando el centro tenga más, la pantalla le avisa de que el bot usa
 * las doce primeras y que reordene para decidir cuáles.
 */
export const TOPE_PREGUNTAS = 12;

/**
 * El techo en caracteres del bloque de preguntas dentro del prompt.
 *
 * El tope de doce cuenta filas; este cuenta caracteres, y hacen falta los dos.
 * Nada impide que alguien escriba una pregunta de 300 caracteres —«¿Si vengo de
 * Ipiales y llego tarde porque el trayecto…?»— y doce así serían 3.600
 * caracteres, o sea justo lo que este reparto quería evitar. Al pasarse del
 * techo se dejan de añadir preguntas; las que caben son las primeras, que son
 * las que el centro puso arriba.
 */
export const TOPE_INDICE_PREGUNTAS = 700;

/** Lo más largo que puede medir una respuesta escrita en el panel. */
export const TOPE_RESPUESTA_PREGUNTA = 600;

/** Una pregunta frecuente ya lista para el bot, con su número en la lista. */
export interface PreguntaDelCentro {
  /**
   * Su sitio en la lista, empezando en 1.
   *
   * Es lo que el prompt le enseña al modelo y lo que la herramienta recibe de
   * vuelta, y por eso se calcula aquí y no en cada sitio: el índice del prompt y
   * la herramienta tienen que estar numerando lo MISMO. Si se numerara dos
   * veces, un filtro que cambiara en un lado y no en el otro haría que el bot
   * pidiera la pregunta 3 y le llegara la 4, y contestaría del parqueadero a
   * quien preguntó por la tarjeta sin que nada diera error.
   */
  numero: number;
  pregunta: string;
  respuesta: string;
  /** Un archivo que sale detrás de la respuesta: el video de cómo llegar, por ejemplo. */
  adjunto?: Adjunto;
}

/** «18:00» con citas de 60 min → «17:00». */
function ultimaCita(cierre: string, paso: number): string {
  const [h, m] = cierre.split(':').map(Number);
  const total = h * 60 + m - paso;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export interface Conocimiento {
  nombre: string;
  direccion: string;
  whatsapp: string;
  web: string;
  /** El horario, ya redactado en una línea por día. */
  horario: string[];
  /** Los tratamientos activos (salgan o no en la web): nombre y para qué son. Sin precios. */
  tratamientos: Array<{
    id: string;
    nombre: string;
    resumen: string;
    minutos: number;
    /**
     * Se nombra pero no se agenda: primero va una valoración.
     *
     * Para los tratamientos largos o quirúrgicos —el trasplante ocupa el día
     * entero y el centro solo los hace en fin de semana—. Ver
     * `BOT_TRATAMIENTOS_SOLO_VALORACION`.
     */
    soloValoracion: boolean;
  }>;
  /**
   * Lo que el centro tiene respondido: parqueadero, cómo pagar, qué llevar.
   *
   * Sale de `clinic_faqs` y lo escribe el centro desde el panel. Solo llegan
   * aquí las activas Y con respuesta: una fila a medio escribir no es
   * conocimiento, y dejarla pasar haría que el bot anunciara una pregunta que no
   * sabe contestar.
   */
  preguntas: PreguntaDelCentro[];
  hoy: string;
  /**
   * DE QUIÉN ES ESTE NÚMERO (26/12). Con dos líneas, el bot del doctor habla
   * de la consulta del doctor y el de la doctora de lo capilar. Nulo = un solo
   * número para todo el centro, como antes.
   */
  linea?: {
    /** «Doctora» / «Doctor». */
    etiqueta: string;
    especialidad: string;
    esDeLaDoctora: boolean;
    /** Los otros médicos y por dónde se les escribe, para mandar allá lo que no es de aquí. */
    otros: Array<{ etiqueta: string; especialidad: string; whatsapp: string | null }>;
  } | null;
}

/**
 * Se guarda en memoria cinco minutos.
 *
 * Ni más ni menos por un motivo concreto: esto se consulta en CADA mensaje que
 * entra, y son dos consultas a la base por mensaje. Cinco minutos quitan
 * prácticamente todas sin que un cambio de horario tarde en notarse más de lo
 * que tarda alguien en probarlo. En Vercel cada instancia tiene su propia copia
 * y eso está bien: no es un dato que haya que ver igual en todas a la vez.
 */
const memorias = new Map<string, { dato: Conocimiento; vence: number }>();
const VIDA_MS = 5 * 60_000;

/**
 * Lo que sabe el bot de la línea por la que se habla (26/12).
 *
 * Con UN solo número, todo como antes: un bot para todo el centro, con todos
 * los tratamientos y todas las preguntas. Con DOS, cada bot sabe lo de su
 * médico: sus tratamientos, su horario y las preguntas que son suyas o de los
 * dos; y sabe a qué número mandar lo que es del otro.
 */
export async function conocimiento(): Promise<Conocimiento> {
  const varias = await hayVariasLineas().catch(() => false);
  const linea = varias ? lineaActual() : undefined;
  const clave = linea?.medicoId ?? '';
  const memoria = memorias.get(clave);
  if (memoria && memoria.vence > Date.now()) return memoria.dato;

  const porDefecto = await medicoPorDefecto().catch(() => null);
  const deLaLinea = varias ? (linea?.medicoId ? await medicoPorId(linea.medicoId).catch(() => null) : porDefecto) : null;
  const deSuMedico = deLaLinea ? await dondeServicioDe(deLaLinea.id) : {};

  const [horas, servicios, preguntas] = await Promise.all([
    prisma.businessHour.findMany({
      where: { active: true },
      orderBy: { dayOfWeek: 'asc' },
      select: { dayOfWeek: true, openTime: true, closeTime: true, breakStart: true, breakEnd: true },
    }),
    prisma.service.findMany({
      /*
       * TODOS LOS ACTIVOS, no solo los publicados (1/12, (nombre); lo decidió el
       * dueño). Preguntó si el peeling facial se podía el mismo día de su
       * botox y el bot le dijo que el centro no lo maneja: «Peeling químico
       * acné» y «antiedad» están activos pero no salen en la web, y el bot
       * solo conocía los publicados. «Publicado» decide qué sale en la web;
       * lo que se hace en el centro lo decide «activo».
       */
      where: { active: true, ...deSuMedico },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, shortDesc: true, durationMin: true, category: true },
      /*
       * 40 y no 20: con 20, al publicar el catálogo entero (siete sueroterapias,
       * tres trasplantes…) se quedaban fuera tratamientos de verdad, y el bot
       * agendaba un diagnóstico cuando pedían uno de esos.
       */
      /* 80 (29/12): el doctor solo ya trae más de 50. */
      take: 80,
    }),
    /*
     * El `answer: { not: '' }` va en el WHERE y no en un filtro de JavaScript
     * después, y la diferencia no es de estilo: con el filtro fuera, una lista
     * de veinte borradores y dos respondidas devolvería doce filas de las que
     * diez son borradores, y el bot se quedaría conociendo dos preguntas
     * mientras el panel enseña doce activas. El recorte tiene que hacerlo
     * Postgres sobre las filas que de verdad sirven.
     */
    prisma.clinicFaq.findMany({
      where: {
        active: true,
        answer: { not: '' },
        /* Con dos líneas, las de los dos y las de este médico (26/12). */
        ...(deLaLinea ? { OR: [{ professionalId: null }, { professionalId: deLaLinea.id }] } : {}),
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, question: true, answer: true },
      take: TOPE_PREGUNTAS,
    }),
  ]);
  /* Lo que el centro dejó colgado de cada respuesta (el video de cómo llegar…). */
  const adjuntos = await adjuntosDePreguntas(preguntas.map((p) => p.id)).catch(() => new Map<string, Adjunto>());

  /*
   * El domingo es el día 0 en `Date#getUTCDay` y en la tabla, pero en Colombia
   * la semana se cuenta desde el lunes. Si se listara en el orden de la tabla,
   * el bot diría «domingo, lunes, martes…» y suena a traducción.
   */
  /*
   * EL HORARIO DE LA DOCTORA (23/12). El bot es el de su número, así que dice
   * su horario: citas a la hora en punto, mañana y tarde, sábado hasta las 11.
   * Sin horario propio, el de «Horarios» del panel, como siempre.
   */
  const deLaDoctora = deLaLinea ?? porDefecto;
  /* El del doctor, como se le ofrece al paciente: de 9 a 2, sin la tarde (29/12). */
  const horarioSuyo =
    deLaDoctora?.horario && !deLaDoctora.isDefault ? await horarioDe(deLaDoctora, true) : deLaDoctora?.horario;
  const horasDelBot = horarioSuyo
    ? Object.entries(horarioSuyo)
        .filter(([, h]) => Boolean(h))
        .map(([dia, h]) => ({
          dayOfWeek: Number(dia),
          openTime: h!.open,
          closeTime: h!.close,
          breakStart: h!.breakStart ?? null,
          breakEnd: h!.breakEnd ?? null,
        }))
    : horas;
  const ordenados = [...horasDelBot].sort(
    (a, b) => ((a.dayOfWeek + 6) % 7) - ((b.dayOfWeek + 6) % 7),
  );

  const dato: Conocimiento = {
    nombre: env.CLINIC_NAME,
    direccion: env.CLINIC_ADDRESS,
    /* El número de ESTA línea: si piden «a qué número llamo», el de aquí. */
    whatsapp: (linea && !linea.esDeLaDoctora ? linea.numero : null) || (await leerWhatsappDelCentro()),
    web: env.PUBLIC_WEB_URL,
    horario: ordenados.map((h) => {
      const pausa =
        h.breakStart && h.breakEnd ? ` (se cierra de ${h.breakStart} a ${h.breakEnd})` : '';
      /* El domingo solo se opera: ver `esCirugiaDeTrasplante`. */
      const soloTrasplantes = h.dayOfWeek === 0 && !deLaDoctora?.horario ? ' (solo trasplantes, nada más)' : '';
      /* Con la doctora, una cita por hora en punto: la última empieza una hora antes del cierre. */
      const ultima = deLaDoctora?.horario && deLaDoctora.slotStepMin >= 60 ? ` (última cita a las ${ultimaCita(h.closeTime, deLaDoctora.slotStepMin)})` : '';
      const valoraciones = deLaLinea && !deLaLinea.isDefault ? ` (valoraciones solo hasta las ${DOCTOR_VALORACION_HASTA})` : '';
      return `${DIAS[h.dayOfWeek]}: ${h.openTime} a ${h.closeTime}${pausa}${ultima}${valoraciones}${soloTrasplantes}`;
    }),
    /* La valoración virtual no la agenda el bot: la cuadra la doctora (13/11, ver `lib/valoracionVirtual.ts`). */
    tratamientos: servicios.filter((s) => !esValoracionVirtual(s.name)).map((s) => ({
      id: s.id,
      nombre: s.name,
      resumen: s.shortDesc,
      minutos: s.durationMin,
      /* Las cirugías del doctor no se agendan por el chat: primero, su valoración (29/12). */
      soloValoracion:
        esSoloValoracion(s.name) || Boolean(deLaLinea && !deLaLinea.isDefault && /^cirug/i.test(plano(s.category))),
    })),
    preguntas: preguntas.map((p, indice) => ({
      numero: indice + 1,
      pregunta: p.question.trim(),
      /*
       * La respuesta se recorta aquí aunque la API ya limite la longitud al
       * guardar. No es desconfianza del formulario: las filas que ya estén en
       * la base el día que ese tope cambie no se vuelven a validar, y una
       * respuesta de tres mil caracteres llegando a la herramienta sería un
       * mensaje de WhatsApp imposible y una llamada a Groq cara. El recorte en
       * el sitio donde el dato SE USA es el único que no se puede saltar.
       */
      respuesta: p.answer.trim().slice(0, TOPE_RESPUESTA_PREGUNTA),
      ...(adjuntos.get(p.id) ? { adjunto: adjuntos.get(p.id) } : {}),
    })),
    hoy: hoyEnLaClinica(),
    linea: deLaLinea ? await laLinea(deLaLinea.id).catch(() => null) : null,
  };

  memorias.set(clave, { dato, vence: Date.now() + VIDA_MS });
  return dato;
}

/** De quién es la línea y a dónde se manda lo de los otros médicos. */
async function laLinea(medicoId: string): Promise<NonNullable<Conocimiento['linea']>> {
  const [medicos, todas] = await Promise.all([listarMedicos(), lineas()]);
  const suyo = medicos.find((m) => m.id === medicoId);
  const numeroDe = (id: string) => todas.find((l) => l.medicoId === id)?.numero ?? null;
  return {
    etiqueta: suyo?.label || 'Doctora',
    especialidad: suyo?.specialty || '',
    esDeLaDoctora: Boolean(suyo?.isDefault),
    otros: medicos
      .filter((m) => m.id !== medicoId)
      .map((m) => ({ etiqueta: m.label, especialidad: m.specialty, whatsapp: numeroDe(m.id) })),
  };
}

/**
 * Qué tratamiento es el que la persona nombró.
 *
 * Devuelve null cuando no está claro, y eso es deliberado: el bot entonces
 * agenda la VALORACIÓN, que es lo que de verdad corresponde cuando alguien
 * escribe «quiero hacerme algo para la caída». Adivinar el tratamiento por una
 * palabra suelta acabaría agendando un trasplante de dos horas a quien venía a
 * preguntar.
 */
export function tratamientoQueDijo(
  texto: string,
  lista: Conocimiento['tratamientos'],
): Conocimiento['tratamientos'][number] | null {
  const t = conLosOtrosNombres(
    texto
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase(),
  );

  let mejor: { item: Conocimiento['tratamientos'][number]; largo: number } | null = null;
  for (const item of lista) {
    const nombre = item.nombre
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase();
    /*
     * Se compara el nombre COMPLETO del tratamiento dentro del mensaje, no
     * palabra por palabra. Con palabras sueltas, «capilar» casaba con cuatro
     * tratamientos distintos y ganaba el primero de la lista —que es un orden
     * de presentación de la web, no una preferencia clínica—.
     */
    if (nombre.length >= 4 && t.includes(nombre)) {
      if (!mejor || nombre.length > mejor.largo) mejor = { item, largo: nombre.length };
    }
  }
  if (mejor) return mejor.item;
  return porPalabraPropia(t, lista);
}

/**
 * LOS OTROS NOMBRES con que la gente pide un tratamiento (18/12):
 *  · «PDRN» es el ADN de salmón ((nombre)): el bot le buscó horas de PRP.
 *  · «Control mensual de implante» es el control postrasplante ((nombre)): quedó
 *    agendado como diagnóstico tricológico.
 *  · «Piling», «pilin» o «peelin» es el peeling ((nombre)).
 * Se AÑADE el nombre del catálogo al texto, sin quitar lo que dijo: si el centro
 * no tiene ese tratamiento, no pasa nada.
 */
const OTROS_NOMBRES: Array<[RegExp, string]> = [
  [/\bp\.?\s?d\.?\s?r\.?\s?n\b|\badn\s+(de\s+)?salmon\b|\bsalmon\b/, 'adn de salmon'],
  [/\bcontrol\w*\b[^.?!]{0,25}\b(implante|trasplante|transplante|injerto|cirugia|operacion)\b|\bpost\s*-?\s*(trasplante|transplante|operatorio|implante)\b/, 'control postrasplante'],
  [/\b(piling|pilin|peelin|pelling|peling)\b/, 'peeling'],
];

function conLosOtrosNombres(textoPlano: string): string {
  const extra = OTROS_NOMBRES.filter(([patron]) => patron.test(textoPlano)).map(([, nombre]) => nombre);
  return extra.length ? `${textoPlano} ${extra.join(' ')}` : textoPlano;
}

/**
 * CUANDO LA PALABRA ES DE VARIOS (17/12, (nombre)): pidió «piling facial», el
 * centro tiene dos peelings y ninguno se elegía solo, así que se le agendó un
 * diagnóstico tricológico. Devuelve los tratamientos que puede ser (dos o
 * más) por una palabra que comparten, para preguntarle cuál. Vacío si es uno
 * o ninguno.
 */
export function tratamientosQuePuedenSer(
  texto: string,
  lista: Conocimiento['tratamientos'],
): Conocimiento['tratamientos'] {
  const t = conLosOtrosNombres(plano(texto));
  const escritas = t.split(/[^a-z0-9]+/).filter((w) => w.length >= 5);
  if (!escritas.length) return [];
  const palabras = (nombre: string) =>
    plano(nombre)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 5 && !PALABRAS_COMPARTIDAS.has(w));
  const encaja = (w: string, propia: string) => distancia(w, propia, propia.length >= 8 ? 2 : 1) <= (propia.length >= 8 ? 2 : 1);
  /* La primera palabra que comparten varios: esa es la familia. */
  for (const w of escritas) {
    const familia = lista.filter((item) => palabras(item.nombre).some((p) => encaja(w, p)));
    if (familia.length >= 2 && familia.length <= 8) return familia;
  }
  return [];
}

/**
 * Palabras de los nombres del catálogo que comparten varios tratamientos y
 * por eso no eligen ninguno solas: «capilar» está en cinco.
 */
const PALABRAS_COMPARTIDAS = new Set([
  'capilar', 'capilares', 'facial', 'profunda', 'profundo', 'cuero', 'cabelludo', 'terapia',
  'limpieza', 'control', 'total', 'energia', 'colageno', 'plaquetas', 'rico',
]);

/**
 * EL TRATAMIENTO POR UNA PALABRA PROPIA, con dedazos.
 *
 * Se vio en producción: «¿qué valor tiene la mesoteriapia?» —así, con la i de
 * más— y el bot no se enteró de que hablaban de mesoterapia: buscaba el nombre
 * COMPLETO («mesoterapia capilar») dentro del mensaje. Cuatro mensajes
 * después agendó un diagnóstico tricológico.
 *
 * Ahora, si el nombre entero no está, vale una palabra que sea SOLO de ese
 * tratamiento («mesoterapia», «plasma», «botox», «dermapen»), escrita con un
 * error si tiene hasta siete letras y con dos si es más larga. Si la palabra
 * es de dos tratamientos («trasplante»), no se elige ninguno: eso sigue siendo
 * lo que hay que preguntar.
 */
function porPalabraPropia(
  textoPlano: string,
  lista: Conocimiento['tratamientos'],
): Conocimiento['tratamientos'][number] | null {
  const plano = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const escritas = plano(textoPlano)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 5);
  if (!escritas.length) return null;

  const propiasDe = (nombre: string) =>
    plano(nombre)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 5 && !PALABRAS_COMPARTIDAS.has(w));

  const encajan = lista.filter((item) =>
    propiasDe(item.nombre).some((propia) =>
      escritas.some((w) => distancia(w, propia, propia.length >= 8 ? 2 : 1) <= (propia.length >= 8 ? 2 : 1)),
    ),
  );
  return encajan.length === 1 ? encajan[0] : null;
}

/**
 * El tratamiento con el que se agenda cuando no se sabe cuál es: la valoración.
 *
 * Se busca por nombre y, si no existe ninguno que se llame así, se cae al
 * primero publicado. El respaldo no es un adorno: sin él, una clínica que
 * renombre su valoración dejaría al bot sin poder agendar nada, y el fallo
 * saldría como «no pude agendar» sin decir por qué.
 */
/** Sin tildes y en minúsculas, para comparar nombres escritos a mano. */
function plano(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * ¿Este tratamiento se nombra pero no se agenda por el chat?
 *
 * Se mira por trozos del nombre y no por identificadores a propósito: los
 * identificadores cambian al recrear un servicio, y el día que el centro añada
 * «Trasplante de barba» tiene que quedar cubierto sin que nadie se acuerde de
 * venir a configurarlo.
 */
export function esSoloValoracion(nombre: string): boolean {
  const trozos = (env.BOT_TRATAMIENTOS_SOLO_VALORACION ?? '')
    .split(',')
    .map((t) => plano(t.trim()))
    .filter(Boolean);
  if (!trozos.length) return false;
  const limpio = plano(nombre);
  /*
   * LO QUE NO ES LA CIRUGÍA SÍ SE AGENDA. La regla es para el trasplante en sí
   * —ocupa el día entero—, pero mira trozos del nombre, y «Control de
   * trasplante» también dice «trasplante». Pasó el 13/10: un paciente movía su
   * control y el bot se lo agendó como diagnóstico tricológico. Un control,
   * una revisión o una valoración son citas cortas y normales.
   */
  if (/\b(control(es)?|revision(es)?|seguimiento|valoracion|consulta|diagnostico)\b/.test(limpio)) {
    return false;
  }
  return trozos.some((t) => limpio.includes(t));
}

export function valoracion(lista: Conocimiento['tratamientos']) {
  const porNombre = lista.find((s) => /valoraci|consulta|primera\s+cita|diagn/i.test(s.nombre) && !esValoracionVirtual(s.nombre));
  return porNombre ?? lista[0] ?? null;
}

/* ------------------------------------------------------------------ *
 * Las preguntas frecuentes, de la base al prompt
 * ------------------------------------------------------------------ */

/**
 * Las preguntas numeradas, como entran en el prompt. Solo las preguntas.
 *
 * Devuelve una línea por pregunta y PARA cuando se pasa de
 * `TOPE_INDICE_PREGUNTAS`. Devuelve una lista vacía cuando no hay ninguna, y
 * eso importa: el cerebro se salta el bloque entero, así que un centro que no
 * haya escrito nada tiene exactamente el prompt que tenía antes de todo esto.
 * Un bloque con el título puesto y nada debajo le diría al modelo que existe
 * una lista que puede consultar, y la consultaría para nada.
 */
export function indiceDePreguntas(lista: PreguntaDelCentro[]): string[] {
  const lineas: string[] = [];
  let largo = 0;

  for (const p of lista) {
    const linea = `${p.numero}) ${p.pregunta}`;
    if (largo + linea.length > TOPE_INDICE_PREGUNTAS) break;
    lineas.push(linea);
    largo += linea.length + 1; // +1 por el salto de línea que los une
  }

  return lineas;
}

/**
 * Cuál de las preguntas del centro es la que pidió el modelo.
 *
 * Se acepta el NÚMERO y además el texto, y las dos vías existen por motivos
 * distintos. El número es el camino bueno: está en el prompt, es exacto y no
 * hay nada que adivinar. El texto es la red, porque un modelo al que le das una
 * lista numerada te pide igualmente «parqueadero» una vez de cada diez, y sin
 * la red esa llamada se convierte en «no encontré nada» y el paciente se queda
 * sin la respuesta que el centro sí tenía escrita.
 *
 * Por palabras COMPLETAS y de cuatro letras o más, y exigiendo que coincida al
 * menos la mitad de las de la pregunta guardada. El umbral es lo que separa
 * «¿hay parqueadero?» de «¿hay que pedir cita previa?»: las dos empiezan por
 * «hay», y con una sola palabra en común bastando, cualquier pregunta casaría
 * con la primera de la lista. Contestar la pregunta equivocada es peor que no
 * contestar: el paciente se va creyendo que le dijeron que sí hay parqueadero.
 */
export function preguntaQueDijo(
  numero: unknown,
  texto: unknown,
  lista: PreguntaDelCentro[],
): PreguntaDelCentro | null {
  if (typeof numero === 'number' && Number.isInteger(numero)) {
    const porNumero = lista.find((p) => p.numero === numero);
    if (porNumero) return porNumero;
  }

  if (typeof texto !== 'string' || !texto.trim()) return null;
  const dichas = new Set(enPalabras(texto));
  if (!dichas.size) return null;

  let mejor: { item: PreguntaDelCentro; puntos: number } | null = null;
  for (const item of lista) {
    const suyas = enPalabras(item.pregunta);
    if (!suyas.length) continue;
    const comunes = suyas.filter((p) => dichas.has(p)).length;
    const puntos = comunes / suyas.length;
    if (puntos >= 0.5 && (!mejor || puntos > mejor.puntos)) mejor = { item, puntos };
  }
  return mejor?.item ?? null;
}

/**
 * Las palabras con las que se compara: sin tildes, sin signos y de cuatro
 * letras para arriba.
 *
 * El corte en cuatro letras es lo que quita «hay», «que», «un», «de» y «si» sin
 * tener que mantener una lista de palabras vacías del español. En preguntas tan
 * cortas como estas, una palabra de tres letras es siempre relleno y una de
 * cuatro —«cita», «pelo», «pago», «lavar»— es siempre el tema.
 */
function enPalabras(texto: string): string[] {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((p) => p.length >= 4);
}

/** Vacía la memoria. Lo usan las pruebas y el panel cuando cambia el horario. */
export function olvidar(): void {
  memorias.clear();
}
