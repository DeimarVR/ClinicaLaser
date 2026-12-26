import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { HttpError } from '@/server/lib/httpError';
import { avisoDelFiltro } from './politica';
import { whatsappDelCentro } from '../whatsapp/lineas';
import { TOPE_PREGUNTAS, TOPE_RESPUESTA_PREGUNTA, olvidar } from './conocimiento';
import { adjuntosDePreguntas, guardarAdjuntoDePregunta, type Adjunto } from '../whatsapp/adjuntos';
import { claveDesdeRuta, esClaveValida, tipoAdmitido } from '@/server/storage';

/**
 * Las preguntas frecuentes del centro: lo que el bot contesta y quién lo escribe.
 *
 * ------------------------------------------------------------------------
 * Por qué esto es una lista de pares y no un texto largo
 * ------------------------------------------------------------------------
 *
 * La otra forma posible era una sola caja de texto —«escribe aquí todo lo que
 * el bot debe saber»— metida en `Setting`, que ya existe y no habría necesitado
 * ni modelo ni migración. Se descartó por tres cosas, y las tres se notan a los
 * dos meses:
 *
 *   · Con pares, el bot puede REPETIR la respuesta tal cual. Con un texto
 *     corrido hay que mandárselo entero al modelo y pedirle que saque de ahí lo
 *     que aplique, y lo que sale es una paráfrasis. Una paráfrasis de «no
 *     recibimos tarjeta» es exactamente el sitio donde un bot acaba diciendo lo
 *     contrario de lo que dice el centro.
 *
 *   · Con pares se puede desactivar UNA sin borrar nada, y se puede decidir el
 *     orden, que es lo que decide qué cabe en el prompt. En una caja de texto
 *     eso se hace borrando párrafos y pegándolos en otro sitio.
 *
 *   · Con pares, el presupuesto del prompt se puede medir y topar por filas.
 *     Una caja de texto crece sin que nadie lo note hasta que el gasto de IA se
 *     dispara, y entonces hay que recortar a mano lo que alguien escribió.
 *
 * ------------------------------------------------------------------------
 * La respuesta vacía es un estado de verdad, no un descuido
 * ------------------------------------------------------------------------
 *
 * La pantalla siembra las preguntas de siempre SIN respuesta. Inventarlas sería
 * lo peor que se puede hacer aquí: si el sistema dice que reciben tarjeta y no
 * la reciben, el bot miente con el nombre del centro encima y el paciente llega
 * sin efectivo. Así que una fila sin respuesta existe, se ve en el panel como
 * lo que es —una pregunta pendiente de contestar— y no llega al bot ni se puede
 * activar.
 *
 * ------------------------------------------------------------------------
 * Esto no es «del bot de WhatsApp»
 * ------------------------------------------------------------------------
 *
 * Vive en `modules/bot` porque es el conocimiento del bot, y el bot no sabe por
 * qué canal le escribieron: `conocimiento()` lo lee igual para WhatsApp y para
 * el chat de la web cuando se enchufe. Una copia por canal garantizaría que
 * dentro de tres meses uno de los dos diga algo que el centro ya cambió.
 */

/**
 * Tirar la caché del conocimiento del bot después de un cambio.
 *
 * Y AQUÍ VA UNA ADVERTENCIA HONESTA: esto vacía la memoria de ESTA instancia,
 * no de todas. En Vercel hay varias a la vez y cada una tiene su copia, así que
 * después de guardar una respuesta puede haber instancias que sigan sirviendo
 * la anterior hasta que se les venzan sus cinco minutos. O sea que el cambio
 * tarda en notarse del todo lo mismo que tardaba antes: cinco minutos como
 * mucho.
 *
 * Se llama igual, porque no cuesta nada y en el caso que de verdad importa
 * —alguien del centro corrige una respuesta y prueba el bot desde su celular—
 * hay una sola instancia caliente y el cambio se ve al instante. Hacerlo bien
 * de verdad pediría almacenamiento compartido, y eso es un Redis para ahorrar
 * cinco minutos de espera en una pantalla que se toca una vez al mes.
 */
function tirarLaCache(): void {
  olvidar();
}

/** Lo que el centro escribe en el formulario. */
export interface PreguntaEntrada {
  question: string;
  answer: string;
  active?: boolean;
  /** De qué médico es (26/12). Nulo = de los dos; sin decir, no se toca. */
  professionalId?: string | null;
}

/**
 * Los datos del centro que el portero de salida PERDONA al medir.
 *
 * La dirección lleva número de oficina y el teléfono diez cifras: sin
 * perdonarlos, una respuesta que diga «estamos en la Torre B 202» se contaría
 * como un precio y el panel avisaría de algo que no va a pasar. Es la misma
 * lista que usa `revisar()` en el cerebro justo antes de enviar, y tiene que
 * seguir siéndolo: si aquí se perdonara menos, el panel daría una alarma falsa;
 * si se perdonara más, no avisaría de algo que el bot sí va a frenar.
 */
function datosDelCentro(): string[] {
  return [env.CLINIC_ADDRESS, whatsappDelCentro(), env.PUBLIC_WEB_URL, env.CLINIC_NAME];
}

/** Una fila como la ve el panel: con lo guardado y con lo que le va a pasar. */
export interface PreguntaDelPanel {
  id: string;
  question: string;
  answer: string;
  sortOrder: number;
  active: boolean;
  updatedAt: Date;
  updatedByName: string | null;
  /**
   * El aviso del filtro de salida, si lo hay. Null cuando el texto pasaría.
   *
   * Se calcula al LEER y no solo al guardar, a propósito. Si solo se avisara al
   * guardar, el aviso lo vería quien escribió la respuesta y nadie más: la
   * siguiente persona que abra la pantalla vería una respuesta activa, con
   * buena pinta, que el bot nunca dice. Y el aviso cambiaría solo el día que se
   * ajuste un patrón de `politica.ts`, sin que nadie vuelva a tocar la fila.
   */
  avisoDelFiltro: string | null;
  /**
   * El número con el que el bot la conoce, o null si el bot no la usa.
   *
   * Es el dato que contesta la pregunta que de verdad se hace quien edita
   * esto: «¿y el bot ya lo sabe?». Null puede ser por tres motivos distintos
   * —está desactivada, no tiene respuesta, o quedó por debajo del tope— y la
   * pantalla los distingue, porque el arreglo de cada uno es otro.
   */
  numeroParaElBot: number | null;
  /** El archivo que sale detrás de la respuesta (video, imagen, PDF), si hay. */
  adjunto?: Adjunto | null;
  /** De qué médico es (26/12). Nulo = de los dos. */
  professionalId: string | null;
}

/**
 * La lista entera para el panel, en el orden en que el bot las ve.
 *
 * Trae las inactivas y las sin responder también: esta pantalla es donde se
 * escriben, así que esconder las que faltan por contestar sería esconder el
 * trabajo pendiente.
 */
export async function listar(): Promise<{
  items: PreguntaDelPanel[];
  /** Cuántas puede llegar a conocer el bot, para poder explicar el tope. */
  tope: number;
  /**
   * Lo más larga que puede ser una respuesta.
   *
   * Viaja en la respuesta de la API y no se escribe en la pantalla porque la
   * pantalla es código de navegador y estos topes viven en `conocimiento.ts`,
   * que importa Prisma: copiarlos al cliente sería tener el número en dos
   * sitios, y el día que uno cambie el contador de caracteres diría una cosa y
   * el servidor rechazaría otra.
   */
  topeRespuesta: number;
}> {
  const filas = await prisma.clinicFaq.findMany({
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    include: { updatedBy: { select: { fullName: true } } },
  });

  const centro = datosDelCentro();
  const adjuntos = await adjuntosDePreguntas(filas.map((f) => f.id)).catch(() => new Map<string, Adjunto>());

  /*
   * La numeración se calcula aquí con la MISMA regla que `conocimiento()`:
   * activas, con respuesta, en orden, y las primeras `TOPE_PREGUNTAS`. Está
   * duplicada en dos sitios y conviene saberlo: lo alternativo era llamar a
   * `conocimiento()` desde aquí, y eso traería la caché de cinco minutos a una
   * pantalla de edición —el centro guardaría un cambio y vería el número viejo
   * durante cinco minutos, que es justo donde nace la desconfianza en un panel.
   */
  let numero = 0;

  return {
    tope: TOPE_PREGUNTAS,
    topeRespuesta: TOPE_RESPUESTA_PREGUNTA,
    items: filas.map((fila) => {
      const laUsaElBot = fila.active && fila.answer.trim() !== '' && numero < TOPE_PREGUNTAS;
      if (laUsaElBot) numero += 1;

      return {
        id: fila.id,
        question: fila.question,
        answer: fila.answer,
        sortOrder: fila.sortOrder,
        active: fila.active,
        updatedAt: fila.updatedAt,
        updatedByName: fila.updatedBy?.fullName ?? null,
        avisoDelFiltro: fila.answer.trim() ? avisoDelFiltro(fila.answer, centro) : null,
        numeroParaElBot: laUsaElBot ? numero : null,
        adjunto: adjuntos.get(fila.id) ?? null,
        professionalId: fila.professionalId,
      };
    }),
  };
}

/**
 * Pone o quita el archivo de una pregunta. Solo archivos de la carpeta
 * `preguntas/` del bucket, subidos desde el panel, y de un tipo que WhatsApp
 * entrega tal cual.
 */
export async function ponerAdjunto(id: string, adjunto: Adjunto | null): Promise<{ ok: true }> {
  const existente = await prisma.clinicFaq.findUnique({ where: { id }, select: { id: true } });
  if (!existente) throw HttpError.notFound('Esa pregunta ya no existe');
  if (adjunto) {
    const clave = claveDesdeRuta(adjunto.ruta);
    if (!clave || !clave.startsWith('preguntas/') || !esClaveValida(clave)) {
      throw HttpError.unprocessable('Ese archivo no se subió desde esta pantalla.');
    }
    if (!tipoAdmitido('preguntas', adjunto.contentType)) {
      throw HttpError.unprocessable('WhatsApp solo manda tal cual imágenes JPG o PNG, videos MP4 y PDF.');
    }
  }
  await guardarAdjuntoDePregunta(id, adjunto);
  tirarLaCache();
  return { ok: true };
}

/**
 * Lo que se devuelve al guardar: la fila y el aviso, si hay que darlo.
 *
 * El aviso viaja en la respuesta del POST y del PUT y no se queda en el log
 * porque el momento de decirlo es ESE: la persona acaba de escribir el texto,
 * lo tiene en la cabeza y lo puede reescribir. Dicho una hora después no sirve
 * de nada.
 */
export interface Guardada {
  item: PreguntaDelPanel;
  aviso: string | null;
}

function paraElPanel(
  fila: {
    id: string;
    question: string;
    answer: string;
    sortOrder: number;
    active: boolean;
    updatedAt: Date;
    professionalId?: string | null;
  },
  nombre: string | null,
): PreguntaDelPanel {
  return {
    id: fila.id,
    question: fila.question,
    answer: fila.answer,
    sortOrder: fila.sortOrder,
    active: fila.active,
    updatedAt: fila.updatedAt,
    updatedByName: nombre,
    avisoDelFiltro: fila.answer.trim() ? avisoDelFiltro(fila.answer, datosDelCentro()) : null,
    professionalId: fila.professionalId ?? null,
    /*
     * Al crear o actualizar no se recalcula la numeración de toda la lista: eso
     * es otra consulta a la base para un dato que la pantalla va a refrescar de
     * todas formas en el `GET` que viene justo después. Queda en null y la
     * lista pone el número bueno.
     */
    numeroParaElBot: null,
  };
}

/**
 * ¿Se puede activar esto?
 *
 * Una pregunta activa sin respuesta sería lo peor de los dos mundos: no llega
 * al bot —`conocimiento()` filtra por respuesta no vacía— pero el panel la
 * enseñaría como puesta, así que el centro creería que el bot ya contesta eso.
 * Se rechaza al guardar en vez de dejarla pasar y filtrarla después.
 */
function exigirRespuestaParaActivar(answer: string, active: boolean): void {
  if (active && !answer.trim()) {
    throw HttpError.unprocessable(
      'Para que el bot use esta pregunta hace falta escribir la respuesta. Déjala desactivada ' +
        'mientras la piensas: así aparece aquí como pendiente y el bot no la nombra.',
    );
  }
}

export async function crear(datos: PreguntaEntrada, usuarioId?: string): Promise<Guardada> {
  const answer = datos.answer.trim();
  const active = datos.active ?? false;
  exigirRespuestaParaActivar(answer, active);

  /*
   * La nueva va AL FINAL y no al principio. El orden decide qué cabe en el
   * prompt, así que si una pregunta recién creada se colara arriba, crear una
   * décimotercera echaría del bot a una que el centro ya tenía puesta, en
   * silencio y sin que nadie lo hubiera pedido.
   */
  const ultima = await prisma.clinicFaq.aggregate({ _max: { sortOrder: true } });

  const fila = await prisma.clinicFaq.create({
    data: {
      question: datos.question.trim(),
      answer,
      active,
      sortOrder: (ultima._max.sortOrder ?? 0) + 1,
      updatedById: usuarioId ?? null,
      professionalId: await medicoValido(datos.professionalId),
    },
    include: { updatedBy: { select: { fullName: true } } },
  });

  tirarLaCache();
  const item = paraElPanel(fila, fila.updatedBy?.fullName ?? null);
  return { item, aviso: active ? item.avisoDelFiltro : null };
}

export async function actualizar(
  id: string,
  datos: PreguntaEntrada,
  usuarioId?: string,
): Promise<Guardada> {
  const existente = await prisma.clinicFaq.findUnique({ where: { id }, select: { id: true } });
  if (!existente) throw HttpError.notFound('Esa pregunta ya no existe');

  const answer = datos.answer.trim();
  const active = datos.active ?? false;
  exigirRespuestaParaActivar(answer, active);

  const fila = await prisma.clinicFaq.update({
    where: { id },
    data: {
      question: datos.question.trim(),
      answer,
      active,
      updatedById: usuarioId ?? null,
      ...(datos.professionalId !== undefined ? { professionalId: await medicoValido(datos.professionalId) } : {}),
    },
    include: { updatedBy: { select: { fullName: true } } },
  });

  tirarLaCache();
  const item = paraElPanel(fila, fila.updatedBy?.fullName ?? null);
  return { item, aviso: active ? item.avisoDelFiltro : null };
}

/** Un médico que existe, o nulo (de los dos). */
async function medicoValido(id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const medico = await prisma.professional.findUnique({ where: { id }, select: { id: true } });
  if (!medico) throw HttpError.badRequest('Ese médico no existe');
  return medico.id;
}

export async function eliminar(id: string): Promise<{ ok: true }> {
  const existente = await prisma.clinicFaq.findUnique({ where: { id }, select: { id: true } });
  if (!existente) throw HttpError.notFound('Esa pregunta ya no existe');

  await prisma.clinicFaq.delete({ where: { id } });
  await guardarAdjuntoDePregunta(id, null).catch(() => {});
  tirarLaCache();
  return { ok: true };
}

/**
 * Reordena la lista entera de una vez.
 *
 * En una transacción y con los ids que manda la pantalla, no con un «sube uno»
 * por fila. Dos razones:
 *
 *   · Subir una fila son dos escrituras —la que sube y la que baja—, y si la
 *     segunda falla la lista queda con dos filas en la misma posición. El orden
 *     decide qué cabe en el prompt, así que un empate ahí es el bot perdiendo
 *     una respuesta sin que nadie sepa por qué.
 *
 *   · Reescribir el orden completo deja los `sortOrder` consecutivos desde 1.
 *     Con incrementos sueltos, borrar y crear filas durante meses acaba
 *     dejando huecos y repetidos, y el desempate pasa a decidirlo el
 *     `createdAt`, que no es lo que el centro ve en la pantalla.
 *
 * Los ids que no existan se ignoran y las filas que no vengan en la lista se
 * quedan donde estaban: la pantalla manda la lista que tenía cargada, y entre
 * que la cargó y que arrastró una fila otra persona pudo borrar una.
 */
export async function reordenar(ids: string[]): Promise<{ ok: true }> {
  const vivas = await prisma.clinicFaq.findMany({
    where: { id: { in: ids } },
    select: { id: true },
  });
  const existen = new Set(vivas.map((f) => f.id));
  const enOrden = ids.filter((id) => existen.has(id));

  await prisma.$transaction(
    enOrden.map((id, indice) =>
      prisma.clinicFaq.update({ where: { id }, data: { sortOrder: indice + 1 } }),
    ),
  );

  tirarLaCache();
  return { ok: true };
}
