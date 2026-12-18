import { z } from 'zod';
import { AppointmentStatus } from '@prisma/client';
import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { formatLongEs, parseZonedDateTime } from '@/server/lib/datetime';
import { parecido } from '@/lib/parecido';
import { pareceUnSiDeLaPersona } from '../bot/tono';
import { createLogger } from '@/server/lib/logger';
import { fechaDeLaFrase, hoyEnLaClinica } from '../asistente/lenguaje';
import { comoSeDiceLaPromocion, diaEnPalabras, tratamientoNombrado } from '@/lib/promociones';
import { esDiaSoloDeTrasplantes, esCirugiaDeTrasplante, nombreDelDia, soloLaDoctora } from '@/lib/quienAtiende';
import { estaCerradoParaLaDoctora } from '../agenda/cierres';
import {
  PromocionInvalida,
  crearPromocion,
  promocionesDeAquiEnAdelante,
  terminarPromocion,
  validarPromocion,
} from '../promociones/promociones.service';
import { PANTALLAS, herramientasDe, loQueHace } from '../asistente/herramientas';
import { dijoQueSi } from '../bot/herramientas';
import { buscarFichaPorId, buscarFichas } from '../patients/busqueda.service';
import { cancelByToken, confirmByToken, reschedule } from '../appointments/appointments.service';
import { tratamientoQueDijo, valoracion } from '../bot/conocimiento';
import { getAvailability } from '@/server/services/availability';
import { citasProximasDe, comoSeDice, laQueDijo, sinElDestino } from '../bot/citasDelPaciente';
import type { CitaDelPaciente } from '../bot/citasDelPaciente';
import type { Contexto, HerramientaDelBot, Resultado } from '../bot/herramientas';

const log = createLogger('panel-asistente');

/** Hasta dónde se busca hacia delante cuando el día que preguntaron está lleno. */
const DIAS_A_MIRAR_EN_EL_PANEL = 14;
/** Tope de horas que se enumeran de un día. Una agenda vacía tiene veintitantas. */
const CUANTAS_HORAS_COMO_MUCHO = 12;

/**
 * LAS HERRAMIENTAS DEL ASISTENTE DEL PANEL, sobre el mismo motor que el bot.
 *
 * ------------------------------------------------------------------------
 * Qué estaba roto, en una frase
 * ------------------------------------------------------------------------
 *
 * El asistente del panel hacía UNA llamada al modelo, cogía la herramienta que
 * pidiera, la convertía en una orden para la pantalla y contestaba con una
 * frase enlatada. Nunca había una segunda vuelta, así que el modelo jamás veía
 * el resultado de nada: el asistente podía MOVER la pantalla, pero no podía
 * RESPONDER una pregunta.
 *
 * Por eso «¿qué citas tiene (nombre)?» contestaba «Busco a «(nombre) (nombre)».» una y
 * otra vez: lo único que sabía hacer con un nombre era abrir el buscador de
 * pacientes, y como quien preguntaba ya estaba en esa pantalla, por fuera
 * parecía que no pasaba nada. No era un bucle: era un asistente sin forma de
 * contestar.
 *
 * ------------------------------------------------------------------------
 * Cómo quedan ahora
 * ------------------------------------------------------------------------
 *
 * Son de dos clases, y la diferencia es la que importa:
 *
 *   · LAS QUE MUEVEN LA PANTALLA (navegar, abrir una ficha, dejar un
 *     formulario relleno). Devuelven una `accion` que ejecuta el navegador.
 *     Ninguna escribe en la base: lo que hacen es llevar a la persona a la
 *     pantalla correcta con los campos puestos, y guardar lo sigue haciendo
 *     ella con el botón de siempre. Por eso aquí no hace falta ningún flujo
 *     de confirmación en el chat: la confirmación es el formulario.
 *
 *   · LAS QUE RESPONDEN CON DATOS (qué citas tiene alguien, qué hay en la
 *     agenda de un día). Leen de la base y devuelven el dato al modelo para
 *     que lo cuente. Estas son las que no existían, y son la mitad de lo que
 *     se le pide a un asistente.
 *
 * El permiso sigue viniendo del rol, igual que antes: `herramientasDe(rol)`
 * decide qué ve cada quien, y lo que no está en su lista no se le manda al
 * modelo.
 */

/** Lo que el modelo puede hacer leyendo, que antes no podía. */
const DE_CONSULTA: HerramientaDelBot[] = [
  {
    name: 'citas_del_paciente',
    description:
      'Dice qué citas próximas tiene una persona. Úsala cuando pregunten por las citas de ' +
      'alguien («¿qué citas tiene Juan?», «¿cuándo viene María?»). Devuelve los datos para que ' +
      'se los cuentes; no abre ninguna pantalla.',
    parameters: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'El nombre, la cédula o el teléfono, tal como lo dijeron.',
        },
      },
      required: ['q'],
    },
    esquema: z.object({ q: z.string().trim().min(2).max(120) }),
    async ejecutar(args): Promise<Resultado> {
      const q = String(args.q).trim();
      const fichas = await buscarFichas(q);

      if (!fichas.length) {
        return {
          paraElModelo: `No hay ninguna ficha que encaje con «${q}». Dilo y pregunta si lo buscas de otra forma.`,
        };
      }

      /*
       * Con varias fichas NO se elige una. En el panel, equivocarse de paciente
       * no es un error de conversación: es enseñarle a alguien las citas de
       * otra persona. Se enumeran y que elija quien está mirando.
       */
      if (fichas.length > 1) {
        const lista = fichas
          .slice(0, 6)
          .map((f) => f.fullName)
          .join('; ');
        return {
          paraElModelo:
            `Hay ${fichas.length} fichas que encajan con «${q}»: ${lista}. ` +
            'Pregunta a cuál se refiere antes de enseñar nada.',
        };
      }

      const ficha = fichas[0];
      const citas = await citasProximasDe(ficha.id, ficha.phone);

      if (!citas.length) {
        return {
          paraElModelo: `${ficha.fullName} no tiene ninguna cita próxima. Díselo tal cual.`,
        };
      }

      return {
        paraElModelo:
          `Citas próximas de ${ficha.fullName}: ${citas.map(comoSeDice).join('; ')}. ` +
          'Cuéntaselas en una o dos frases, con el día y la hora como están aquí.',
      };
    },
  },

  {
    name: 'agenda_del_dia',
    description:
      'Dice qué citas hay en la agenda de un día concreto, con la hora y el paciente. Úsala ' +
      'cuando pregunten cómo está un día («¿qué hay mañana?», «¿cómo está el viernes?»). ' +
      'Devuelve los datos para que los cuentes; para ABRIR la agenda usa «consultar_agenda».',
    parameters: {
      type: 'object',
      properties: {
        fecha: {
          type: 'string',
          description: 'El día, en YYYY-MM-DD. Si no dijeron ninguno, usa el de hoy.',
        },
      },
      required: ['fecha'],
    },
    esquema: z.object({ fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    async ejecutar(args): Promise<Resultado> {
      const fecha = String(args.fecha);
      /*
       * El día se arma en la zona del centro y no en la del servidor. Vercel
       * corre en UTC: un `new Date('2026-10-09')` empieza a las 7 de la tarde
       * del día anterior en Pasto, y la agenda saldría corrida un día entero.
       */
      const desde = new Date(`${fecha}T00:00:00-05:00`);
      const hasta = new Date(desde.getTime() + 24 * 60 * 60_000);

      const citas = await prisma.appointment.findMany({
        where: {
          startsAt: { gte: desde, lt: hasta },
          status: { in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA] },
        },
        orderBy: { startsAt: 'asc' },
        take: 40,
        select: {
          startsAt: true,
          status: true,
          contactName: true,
          service: { select: { name: true } },
        },
      });

      if (!citas.length) {
        return { paraElModelo: `El ${fecha} no hay ninguna cita en la agenda. Díselo tal cual.` };
      }

      const lista = citas
        .map(
          (c) =>
            `${formatLongEs(c.startsAt, env.CLINIC_TIMEZONE)} · ${c.contactName} · ${c.service.name}` +
            `${c.status === AppointmentStatus.PENDIENTE ? ' (sin confirmar)' : ''}`,
        )
        .join('; ');

      return {
        paraElModelo:
          `El ${fecha} hay ${citas.length} cita(s): ${lista}. ` +
          'Resúmeselo: cuántas son y a qué horas. No repitas la lista entera si son muchas.',
      };
    },
  },

  {
    /*
     * LA QUE FALTABA, y se vio en producción con el dueño delante.
     *
     * El asistente tenía `agenda_del_dia`, que dice qué hay OCUPADO, y ninguna
     * que dijera qué hay LIBRE. Preguntado por los horarios libres del jueves,
     * el modelo hizo lo que hace un modelo sin el dato: se los inventó, con
     * aplomo y en formato de lista. Eso en un mostrador es una cita doble.
     *
     * Es el mismo cálculo que usa la web y el mismo que usa el bot —no hay un
     * tercer cálculo de disponibilidad en el código—, con la única diferencia
     * de `desdeElPanel`: de puertas adentro no rigen la anticipación mínima ni
     * el tope de tres meses, porque esos dos márgenes existen para frenar a un
     * desconocido y aquí quien pregunta es el centro.
     */
    name: 'horarios_libres',
    description:
      'Dice qué horas están LIBRES de verdad en la agenda. Úsala SIEMPRE antes de decir una hora ' +
      'libre: nunca te inventes horarios ni los deduzcas de las citas que ya viste. Para lo ' +
      'contrario —qué hay ocupado ese día— usa «agenda_del_dia».',
    parameters: {
      type: 'object',
      properties: {
        fecha: {
          type: 'string',
          description: 'El día, en YYYY-MM-DD. Si no dijeron ninguno, usa el de hoy.',
        },
        tratamiento: {
          type: 'string',
          description:
            'El tratamiento, si lo nombraron: cambia cuánto dura la cita y por tanto qué cabe. ' +
            'Si no lo nombraron, déjalo vacío y se calcula con la valoración.',
        },
      },
      required: ['fecha'],
    },
    esquema: z.object({
      fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      tratamiento: z.string().max(120).optional(),
    }),
    async ejecutar(args, ctx): Promise<Resultado> {
      const fecha = String(args.fecha);
      const elegido = args.tratamiento
        ? tratamientoQueDijo(String(args.tratamiento), ctx.conocimiento.tratamientos)
        : null;
      const servicio = elegido ?? valoracion(ctx.conocimiento.tratamientos);
      const minutos = servicio?.minutos ?? 60;
      const deQue = `${servicio?.nombre ?? 'valoración'} (${minutos} min)`;

      const agenda = await getAvailability({
        fromDate: fecha,
        days: DIAS_A_MIRAR_EN_EL_PANEL,
        durationMin: minutos,
        desdeElPanel: true,
        servicio: servicio?.nombre,
      });

      const conHuecos = agenda.filter((d) => d.open && d.availableCount > 0);
      const horasDe = (dia: (typeof agenda)[number]) =>
        dia.slots.filter((s) => s.available).map((s) => s.time);

      const elDiaPedido = agenda.find((d) => d.date === fecha);

      if (elDiaPedido && elDiaPedido.open && elDiaPedido.availableCount > 0) {
        const libres = elDiaPedido.slots.filter((s) => s.available);
        /*
         * EL CENTRO ATIENDE A DOS A LA VEZ, y por eso una hora puede estar
         * «libre» con un paciente dentro ya.
         *
         * Decirle solo «08:00 está libre» a quien tiene la agenda delante es
         * media verdad: va a ver una cita a esa hora en la pantalla y va a
         * pensar que el asistente se equivoca. Las horas se reparten en dos
         * grupos y el segundo lleva el aviso, que es un dato que el mostrador
         * usa —si ya hay alguien, la profesional queda justa—.
         */
        const delTodo = libres.filter((s) => (s.cuposLibres ?? 0) > 1).map((s) => s.time);
        const aMedias = libres.filter((s) => (s.cuposLibres ?? 0) === 1).map((s) => s.time);

        /*
         * En el panel van TODAS las horas, no una muestra de tres como al
         * paciente: quien pregunta tiene la agenda delante y está buscando
         * dónde encajar algo, así que esconderle la mitad de los huecos es
         * justo lo contrario de ayudarle. El tope es para que una agenda vacía
         * no devuelva veinte renglones.
         */
        const recortada = (horas: string[]) => {
          const lista = horas.slice(0, CUANTAS_HORAS_COMO_MUCHO).join(', ');
          const resto = horas.length - Math.min(horas.length, CUANTAS_HORAS_COMO_MUCHO);
          return `${lista}${resto > 0 ? ` y ${resto} más` : ''}`;
        };

        return {
          paraElModelo:
            (delTodo.length
              ? `Horas libres el ${fecha} para ${deQue}: ${recortada(delTodo)}. `
              : `El ${fecha} no hay ninguna hora del todo libre para ${deQue}. `) +
            (aMedias.length
              ? `Con un solo cupo libre (ya hay un paciente a esa hora, pero cabe otro): ` +
                `${recortada(aMedias)}. Si ofreces una de estas, dilo. `
              : '') +
            'Esas son las únicas libres: no nombres ninguna que no esté aquí. ' +
            'En el panel las horas se escriben en reloj de 24 horas, como están aquí.',
        };
      }

      if (!conHuecos.length) {
        return {
          paraElModelo:
            `Ni el ${fecha} ni los ${DIAS_A_MIRAR_EN_EL_PANEL} días siguientes tienen una hora ` +
            `libre para ${deQue}. No ofrezcas ninguna hora. Dilo tal cual: puede ser la agenda ` +
            'llena, un bloqueo o el horario de atención, y eso lo mira ella en la pantalla de citas.',
        };
      }

      const siguiente = conHuecos[0];
      const horas = horasDe(siguiente).slice(0, CUANTAS_HORAS_COMO_MUCHO).join(', ');
      const porQue =
        elDiaPedido && !elDiaPedido.open
          ? await porQueNoSeAtiende(fecha, servicio?.nombre)
          : `El ${fecha} no tiene ninguna hora libre para ${deQue}`;
      return {
        paraElModelo:
          `${porQue}. El primer día con huecos es el ${siguiente.date}, a estas horas: ${horas}. ` +
          'Díselo así: que ese día no hay y cuál es el siguiente. No ofrezcas ninguna hora que no ' +
          'esté en esta lista.',
      };
    },
  },
];

/* ------------------------------------------------------------------ *
 * Tocar una cita desde el panel
 * ------------------------------------------------------------------ */

/**
 * Encuentra DE QUÉ CITA se habla, o devuelve qué hay que preguntar.
 *
 * Es el equivalente de lo que hace el bot, menos la mitad: en WhatsApp hay que
 * demostrar que la cita es tuya —escribiendo desde su número o dando la cédula
 * entera— porque del otro lado hay un teléfono y nada más. Aquí del otro lado
 * hay una sesión con un rol, así que la prueba ya está hecha al entrar al panel
 * y pedirla otra vez sería ruido.
 *
 * Lo que NO se relaja es elegir paciente: con varias fichas parecidas no se
 * coge una. Cancelarle la cita a la persona equivocada se arregla mucho peor
 * que preguntar.
 */
/**
 * Cuánto se tiene que parecer el nombre escrito al de la ficha para enlazar sin
 * preguntar. El mismo que usa el chat al crear una cita; ver abajo.
 */
const SE_PARECE_BASTANTE = 0.9;

/**
 * Busca la ficha aguantando un dedazo, igual que el buscador del chat.
 *
 * La base compara letra por letra: «zuleta pantojaa» con una a de más no
 * encuentra a nadie, y el asistente contestaba «no hay ninguna ficha que
 * encaje» a un nombre que está en la base. Quien escribe esto está con un
 * paciente delante o con el teléfono en la oreja.
 *
 * Se vuelve a pedir por el TROZO más largo —las primeras letras de la palabra
 * más larga, normalmente el apellido, que es lo que sobrevive a un dedazo al
 * final— y se filtra aquí por parecido. Es exactamente lo que ya hace
 * `Asistente.tsx` al crear una cita; tenerlo en los dos sitios es lo que evita
 * que crear y cancelar encuentren a personas distintas con lo mismo escrito.
 */
async function conUnDedazo(q: string) {
  const derechas = await buscarFichas(q);
  if (derechas.length) return derechas;

  const palabras = q
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/\s+/)
    .filter((palabra) => palabra.length >= 3);
  if (!palabras.length) return derechas;

  const masLarga = palabras.reduce((a, b) => (b.length > a.length ? b : a));
  const trozo = masLarga.slice(0, Math.max(4, masLarga.length - 2));
  const candidatas = await buscarFichas(trozo);

  /*
   * Se devuelven SOLO las que de verdad se parecen al nombre entero. Sin este
   * filtro, buscar por «zulet» traería a todos los Zuleta y el que escribió un
   * nombre completo acabaría eligiendo de una lista que no pidió.
   */
  return candidatas.filter((f) => parecido(q, f.fullName) >= SE_PARECE_BASTANTE);
}

async function laCitaDeLaQueHablan(
  herramienta: 'confirmar_cita' | 'cancelar_cita' | 'reagendar_cita',
  q: string,
  cual: string | undefined,
  ctx: Contexto,
  /** Al reagendar, a dónde se mueve: «para el jueves» no dice cuál (ver `sinElDestino`). */
  destino?: { fecha?: string | null; hora?: string | null },
): Promise<Resultado | { cita: CitaDelPaciente; paciente: string }> {
  /*
   * SI YA SE SEÑALÓ UNA FICHA EN LA LISTA, se va a esa y no se busca nada.
   *
   * Esto es lo que corta el bucle. Sin ello, al señalar a uno de los tres
   * Juanes el navegador manda «Es (nombre) (nombre) (nombre) (nombre)», el servidor busca
   * ese nombre, vuelve a encontrar a los tres y vuelve a preguntar cuál: la
   * lista salía una y otra vez y no se llegaba nunca a la cita.
   *
   * El id se comprueba contra la base antes de usarlo —viene del navegador—, y
   * si no existe se sigue por el camino de buscar por nombre en vez de reventar.
   */
  /*
   * Y si el id no corresponde a ninguna ficha viva, se busca por nombre como
   * si no hubiera llegado. Pasa de verdad: la lista se quedó abierta en una
   * pestaña, alguien dio de baja esa ficha, y se señala media hora después.
   * Contestar «no hay ninguna ficha» ahí sería mentira —las hay, solo que esa
   * ya no— y dejaría la conversación sin salida.
   */
  /*
   * EL ID SEÑALADO SE COMPRUEBA CONTRA EL NOMBRE, y esto lo encontró una
   * auditoría: antes, con el id puesto, `q` se tiraba en silencio. Una petición
   * que decía «cancela la de (nombre) (nombre) (nombre)» con un id de (nombre)
   * (nombre) pegado cancelaba la de (nombre) y contestaba su nombre.
   *
   * Pasa de verdad porque las listas de botones no caducan: se pulsa una de
   * hace diez mensajes y llega la elección de entonces, con la conversación ya
   * hablando de otra persona. Si no cuadran, manda lo que se escribió AHORA y
   * el id se ignora, que es el lado seguro: como mucho se vuelve a preguntar.
   */
  const señalada = ctx.pacienteElegido ? await buscarFichaPorId(ctx.pacienteElegido) : [];
  const porId = señalada.filter((f) => !q || parecido(q, f.fullName) >= SE_PARECE_BASTANTE);
  if (señalada.length && !porId.length) {
    log.warn('la ficha señalada no cuadra con el nombre pedido; se ignora el id', {
      pedido: q.slice(0, 40),
    });
  }
  const fichas = porId.length ? porId : await conUnDedazo(q);

  if (!fichas.length) {
    return { paraElModelo: `No hay ninguna ficha que encaje con «${q}». Dilo y pregunta de quién es.` };
  }

  if (fichas.length > 1) {
    /*
     * CON VARIAS NO SE ELIGE: se devuelve una acción para que el chat las
     * pinte como botones y quien atiende señale.
     *
     * Antes aquí se enumeraban por texto y había que teclear el nombre otra
     * vez, que es justo el paso donde se escoge mal: dos fichas que se llaman
     * igual se distinguen por la cédula, no por el nombre. El mismo mecanismo
     * que ya usa «nueva_cita», y por eso el tipo de acción dice PARA QUÉ se
     * está eligiendo: al señalar, el chat vuelve a preguntar con el id puesto y
     * la herramienta sigue por donde iba.
     */
    return {
      paraElModelo:
        `Hay ${fichas.length} fichas que encajan con «${q}». Ya le estoy enseñando la lista para ` +
        'que señale cuál. Dile en UNA frase corta que elija de la lista y no preguntes nada más.',
      accion: { type: 'elegir_paciente', para: herramienta, paciente: q },
    };
  }

  const ficha = fichas[0];

  /*
   * UNA SOLA FICHA NO BASTA PARA DARLA POR BUENA, si el nombre no se parece.
   *
   * La base devuelve un único resultado con una facilidad enorme: «(nombre)»
   * encuentra a «(nombre) (nombre)» ella sola, porque «ana» está dentro de
   * «(nombre)». Al crear una cita esto ya estaba resuelto —el chat enseña el
   * botón y alguien señala— y aquí faltaba, así que con una coincidencia floja
   * se iba derecho a leer, y a cancelar, la cita de otra persona.
   *
   * El nombre completo va en la frase de confirmación, es verdad, y ahí se
   * vería. Pero «sí» se contesta rápido y cancelar no se deshace como se
   * corrige un formulario antes de guardarlo.
   *
   * El número es el MISMO que usa el chat al crear la cita (`Asistente.tsx`):
   * dos umbrales distintos para la misma pregunta serían dos comportamientos
   * que nadie podría explicar. Y la comparación es por palabras, no letra a
   * letra: «juan moncayo» contra «juan david moncayo muñoz» da 1, un dedazo
   * como «juan moncay» da 0,9, y «ana» contra «mariana rosero» da 0.
   *
   * Si la ficha vino SEÑALADA de la lista no se comprueba nada: ahí ya hubo
   * una persona mirando, que es más de lo que cualquier umbral puede dar.
   */
  if (!porId.length && parecido(q, ficha.fullName) < SE_PARECE_BASTANTE) {
    return {
      paraElModelo:
        `Encontré una ficha parecida a «${q}», pero no lo bastante para darla por buena. Ya le ` +
        'estoy enseñando el botón para que la señale. Dile en UNA frase que confirme cuál es.',
      accion: { type: 'elegir_paciente', para: herramienta, paciente: q },
    };
  }

  const citas = await citasProximasDe(ficha.id, ficha.phone);

  if (!citas.length) {
    return { paraElModelo: `${ficha.fullName} no tiene ninguna cita próxima. Díselo tal cual.` };
  }

  /*
   * CUÁL DE SUS CITAS: primero la señalada, si se señaló.
   *
   * El id gana a la pista escrita por lo mismo que con la ficha: «la del
   * martes» no sirve cuando hay dos ese martes, y lo que pasa entonces no es
   * que falle, es que se elige una de las dos.
   */
  const laSeñalada = ctx.citaElegida ? citas.find((c) => c.id === ctx.citaElegida) : undefined;

  /*
   * Si venía una cita señalada y YA NO ESTÁ en su lista, no se coge otra.
   *
   * Antes se caía a `laQueDijo`, que con una sola cita viva devuelve esa sin
   * mirar nada: entre que se enseñó la lista y se pulsó el botón, alguien
   * cancelaba una desde la agenda y el «sí» acababa cayendo sobre la otra. Con
   * reagendar era peor, porque al paciente se le manda el aviso del cambio.
   */
  if (ctx.citaElegida && !laSeñalada) {
    return {
      paraElModelo:
        `La cita que se había señalado ya no está entre las de ${ficha.fullName} —la habrán ` +
        'cancelado o movido mientras tanto—. No toques ninguna otra: dilo y vuelve a preguntar ' +
        'cuál es.',
    };
  }

  /*
   * Sin `cual` del modelo, lo que escribió quien pregunta. Se vio en
   * producción: «pasa la cita de juan del martes 13 a las 4 pm para las 4:30»
   * y el asistente enseñó la lista de sus tres citas para que se eligiera,
   * cuando solo una es del martes. El texto ya lo decía.
   */
  const elegida =
    laSeñalada ??
    laQueDijo(citas, cual) ??
    (cual?.trim() ? null : laQueDijo(citas, ctx.loQueEscribio ? sinElDestino(ctx.loQueEscribio, destino) : undefined));

  if (!elegida) {
    /*
     * Varias citas y ninguna clara: se devuelven COMO OPCIONES para que el chat
     * las pinte igual que las fichas, y se señale la que es.
     *
     * Las opciones viajan aquí dentro y no se vuelven a buscar en el navegador
     * —al revés que con los pacientes, que sí se rebuscan—: las citas de
     * alguien no están en ninguna ruta pública del panel, y sacarlas otra vez
     * sería abrir una por la puerta de atrás para enseñar lo que el servidor ya
     * tiene en la mano.
     */
    return {
      paraElModelo:
        `${ficha.fullName} tiene ${citas.length} citas próximas y no sé cuál es. Ya le estoy ` +
        'enseñando la lista para que señale una. Dile en UNA frase corta que elija, sin recitarlas.',
      accion: {
        type: 'elegir_cita',
        para: herramienta,
        paciente: ficha.fullName,
        pacienteId: ficha.id,
        opciones: citas.map((c) => ({ id: c.id, texto: comoSeDice(c) })),
      },
    };
  }

  return { cita: elegida, paciente: ficha.fullName };
}

/**
 * Lo que el panel puede CAMBIAR de una cita que ya existe.
 *
 * Estas dos sí escriben en la base, y son las únicas del panel que lo hacen.
 * Las demás dejan un formulario puesto y quien decide le da a guardar; aquí no
 * hay formulario que valga de confirmación —cancelar no abre ninguno—, así que
 * la confirmación se hace en el chat: la primera llamada solo mira y lee en voz
 * alta qué cita es, y hasta que no llega un «sí» no se toca nada.
 *
 * Existen porque el asistente contestaba «no tengo una herramienta para
 * cancelar citas; deberás hacerlo directamente en la agenda», que era verdad y
 * era justo lo que se le estaba pidiendo.
 */
/**
 * ¿Hay un sí de verdad para tocar esta cita?
 *
 * Hacen falta DOS cosas y no una: que el modelo mande `confirmado`, y que lo
 * último que escribió la persona sea un sí. El argumento solo dice que el
 * modelo cree que se confirmó —y el modelo se lo inventa: en una conversación
 * real contestó «indícame cuál de las dos citas quieres mover» y movió una en
 * el mismo turno—. Lo que tecleó quien atiende no se puede fabricar.
 *
 * El `pase` firmado que protege las demás acciones de escritura del panel no
 * cubre estas tres, porque no pasan por el registro viejo. Esto es lo que las
 * cubre mientras tanto.
 */
function hayUnSiDeVerdad(args: Record<string, unknown>, ctx: Contexto): boolean {
  return dijoQueSi(args.confirmado) && pareceUnSiDeLaPersona(ctx.loQueEscribio);
}

/** Lo que se le dice al modelo cuando dijo que estaba confirmado y no lo estaba. */
const FALTA_EL_SI =
  'NO lo he hecho: el «confirmado» lo pusiste tú y la persona todavía no ha dicho que sí. ' +
  'Léele la cita y pregúntale si lo hace; cuando TE CONTESTE que sí, vuelve a llamarme.';

const DE_LA_AGENDA: HerramientaDelBot[] = [
  {
    name: 'confirmar_cita',
    description:
      'Deja CONFIRMADA una cita que estaba pendiente. Úsala cuando te digan que el paciente ya ' +
      'confirmó —llamó, contestó el WhatsApp, lo dijo en el mostrador—. No abre ninguna ' +
      'pantalla: lo deja hecho.',
    parameters: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'El paciente: nombre, cédula o teléfono, tal como lo dijeron.',
        },
        cual: {
          type: 'string',
          description: 'Si tiene varias citas, lo que dijeron para distinguirlas.',
        },
      },
      required: ['q'],
    },
    esquema: z.object({
      q: z.string().trim().min(2).max(120),
      cual: z.string().trim().max(120).optional(),
    }),
    async ejecutar(args, ctx): Promise<Resultado> {
      const hallazgo = await laCitaDeLaQueHablan(
        'confirmar_cita',
        String(args.q).trim(),
        args.cual as string | undefined,
        ctx,
      );
      if ('paraElModelo' in hallazgo) return hallazgo;
      const { cita, paciente } = hallazgo;

      /*
       * Confirmar NO pide un sí en el chat, al revés que cancelar y mover.
       *
       * No es dejadez: es que equivocarse pesa distinto. Cancelar borra una
       * cita y mover cambia el día al que alguien va a venir; confirmar deja
       * la cita donde estaba y solo dice que el paciente ya avisó. Si se
       * confirma la de otro, se corrige poniéndola otra vez en pendiente y no
       * se pierde nada. Pedir confirmación para todo acaba en que nadie lee lo
       * que confirma.
       */
      if (cita.estado === 'CONFIRMADA') {
        return {
          paraElModelo: `La cita de ${paciente} YA estaba confirmada. Díselo y no hagas nada más.`,
        };
      }

      try {
        await confirmByToken(cita.manageToken);
      } catch (fallo) {
        log.error('no se pudo confirmar la cita desde el panel', {
          cita: cita.id,
          detalle: String(fallo).slice(0, 150),
        });
        return {
          paraElModelo:
            'No se pudo confirmar: hubo un problema del sistema. NO digas que quedó confirmada.',
        };
      }

      log.info('cita confirmada desde el panel', { cita: cita.id, rol: ctx.rol });
      return {
        paraElModelo:
          `LISTO: la cita de ${paciente} quedó confirmada (${comoSeDice(cita)}). Dilo en una frase corta.`,
      };
    },
  },

  {
    name: 'cancelar_cita',
    description:
      'Cancela una cita que ya existe. Llámala PRIMERO con «confirmado» vacío: así solo mira y ' +
      'te dice cuál es la cita, para que la leas y preguntes si se cancela. Solo cuando te ' +
      'digan que sí, vuelve a llamarla con «confirmado» en «si». No abre ninguna pantalla: lo ' +
      'deja hecho.',
    parameters: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'El paciente: nombre, cédula o teléfono, tal como lo dijeron.',
        },
        cual: {
          type: 'string',
          description:
            'Si tiene varias citas, lo que dijeron para distinguirlas («la del martes», «la de las 4»).',
        },
        confirmado: {
          type: 'string',
          description: 'Escribe «si» SOLO cuando ya te confirmaron que se cancela.',
        },
      },
      required: ['q'],
    },
    esquema: z.object({
      q: z.string().trim().min(2).max(120),
      cual: z.string().trim().max(120).optional(),
      confirmado: z.string().trim().max(10).optional(),
    }),
    async ejecutar(args, ctx): Promise<Resultado> {
      const hallazgo = await laCitaDeLaQueHablan(
        'cancelar_cita',
        String(args.q).trim(),
        args.cual as string | undefined,
        ctx,
      );
      if ('paraElModelo' in hallazgo) return hallazgo;
      const { cita, paciente } = hallazgo;

      if (!hayUnSiDeVerdad(args, ctx)) {
        if (dijoQueSi(args.confirmado)) {
          return { paraElModelo: `${FALTA_EL_SI} La cita es: ${comoSeDice(cita)}.` };
        }
        return {
          paraElModelo:
            `La cita de ${paciente} es: ${comoSeDice(cita)}. Pregunta SOLO si se cancela. ` +
            'Todavía no está cancelada. Cuando te digan que sí, llámame otra vez con los mismos ' +
            'datos y confirmado en «si».',
        };
      }

      try {
        await cancelByToken(
          cita.manageToken,
          `Cancelada desde el asistente del panel (${ctx.rol ?? 'RECEPCION'}).`,
        );
      } catch (fallo) {
        log.error('no se pudo cancelar la cita desde el panel', {
          cita: cita.id,
          detalle: String(fallo).slice(0, 150),
        });
        return {
          paraElModelo:
            'No se pudo cancelar: hubo un problema del sistema. NO digas que quedó cancelada; ' +
            'dile que lo haga desde la agenda.',
        };
      }

      log.info('cita cancelada desde el panel', { cita: cita.id, rol: ctx.rol });
      return {
        paraElModelo: `LISTO: la cita de ${paciente} quedó cancelada. Dilo en una frase corta.`,
      };
    },
  },

  {
    name: 'reagendar_cita',
    description:
      'Mueve una cita que ya existe a otro día y hora. Llámala PRIMERO con «confirmado» vacío ' +
      'para ver cuál es y confirmarla; cuando te digan que sí, otra vez con «confirmado» en ' +
      '«si». No abre ninguna pantalla: lo deja hecho.',
    parameters: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'El paciente: nombre, cédula o teléfono, tal como lo dijeron.',
        },
        cual: {
          type: 'string',
          description: 'Si tiene varias citas, lo que dijeron para distinguirlas.',
        },
        fecha: { type: 'string', description: 'El día NUEVO, en YYYY-MM-DD. Conviértelo tú.' },
        hora: { type: 'string', description: 'La hora NUEVA, en HH:MM de 24 horas.' },
        confirmado: {
          type: 'string',
          description: 'Escribe «si» SOLO cuando ya te confirmaron el cambio.',
        },
      },
      required: ['q', 'fecha', 'hora'],
    },
    esquema: z.object({
      q: z.string().trim().min(2).max(120),
      cual: z.string().trim().max(120).optional(),
      fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      hora: z.string().regex(/^\d{1,2}:\d{2}$/),
      confirmado: z.string().trim().max(10).optional(),
    }),
    async ejecutar(args, ctx): Promise<Resultado> {
      const hallazgo = await laCitaDeLaQueHablan(
        'reagendar_cita',
        String(args.q).trim(),
        args.cual as string | undefined,
        ctx,
        { fecha: String(args.fecha), hora: String(args.hora) },
      );
      if ('paraElModelo' in hallazgo) return hallazgo;
      const { cita, paciente } = hallazgo;

      const cuando = parseZonedDateTime(String(args.fecha), String(args.hora), env.CLINIC_TIMEZONE);

      if (!hayUnSiDeVerdad(args, ctx)) {
        if (dijoQueSi(args.confirmado)) {
          return {
            paraElModelo:
              `${FALTA_EL_SI} Se movería la de ${comoSeDice(cita)} al ` +
              `${formatLongEs(cuando, env.CLINIC_TIMEZONE)}.`,
          };
        }
        return {
          paraElModelo:
            `La cita que se movería es la de ${paciente}: ${comoSeDice(cita)}. Se pasaría al ` +
            `${formatLongEs(cuando, env.CLINIC_TIMEZONE)}. Pregunta si lo confirman. Todavía no ` +
            'está movida.',
        };
      }

      try {
        /*
         * `desdeElPanel: true` y aviso al paciente: aquí quien mueve la cita es
         * el centro, así que valen los márgenes del mostrador —se puede mover
         * una cita de dentro de una hora, cosa que el formulario público no
         * deja— y al paciente SÍ hay que avisarle, porque él no está en esta
         * conversación y se enteraría al llegar a la hora vieja. Es justo al
         * revés que cuando lo pide él por WhatsApp.
         */
        await reschedule(cita.id, cuando, { desdeElPanel: true, avisarAlPaciente: true });
      } catch (fallo) {
        log.warn('no se pudo reagendar desde el panel', {
          cita: cita.id,
          detalle: String(fallo).slice(0, 150),
        });
        return {
          paraElModelo:
            'No se pudo mover: esa hora no está libre o el cambio no se permite. NO digas que ' +
            'quedó movida; di que esa hora no se puede y pregunta por otra.',
        };
      }

      log.info('cita reagendada desde el panel', { cita: cita.id, rol: ctx.rol });
      return {
        paraElModelo:
          `LISTO: la cita de ${paciente} quedó movida al ${formatLongEs(cuando, env.CLINIC_TIMEZONE)}, ` +
          'y al paciente se le avisa. Dilo en una frase corta.',
      };
    },
  },
];

/**
 * Las de siempre, ahora con cuerpo.
 *
 * Se reusan TAL CUAL las definiciones que ya existían —nombre, descripción,
 * parámetros y esquema— y lo único que se añade es qué pasa al ejecutarlas.
 * Copiarlas habría sido empezar a tener dos listas que dicen cosas parecidas,
 * que es exactamente el problema del que venimos.
 */
function conCuerpo(rol: string): HerramientaDelBot[] {
  return herramientasDe(rol).map((h) => ({
    name: h.name,
    description: h.description,
    parameters: h.parameters,
    esquema: h.esquema,
    async ejecutar(args): Promise<Resultado> {
      const params = args as Record<string, unknown>;
      return {
        /*
         * Al modelo se le dice QUÉ va a ver la persona, no «listo». Con un
         * «listo» a secas el modelo escribe «hecho» y quien lee no sabe si se
         * abrió el formulario, si se guardó algo o si no pasó nada.
         */
        paraElModelo:
          `Hecho: ${loQueHace(h.name, params)} La pantalla se abre sola con eso puesto. ` +
          'Cuéntaselo en UNA frase corta, sin repetir los datos uno por uno.' +
          /*
           * El aviso va en TODO lo que no es navegar —`rellenar` y `escribir`—,
           * y la distinción importa: «rellenar» es la de verdad frecuente, la
           * que deja el formulario de la cita o la factura con los campos
           * puestos. Si el modelo cree que eso ya quedó guardado, le dice a
           * quien pregunta «listo, cita creada» y nadie le da a guardar.
           */
          (h.riesgo !== 'navegar'
            ? ' OJO: el formulario queda relleno pero NADA se ha guardado todavía; dile que lo revise y le dé a guardar.'
            : ''),
        accion: { type: h.name, ...params },
      };
    },
  }));
}

/** Por qué un día sale cerrado, dicho con la causa de verdad. */
async function porQueNoSeAtiende(fecha: string, servicio: string | undefined): Promise<string> {
  const diaDeLaSemana = new Date(`${fecha}T12:00:00Z`).getUTCDay();
  const abre = await prisma.businessHour.findFirst({ where: { dayOfWeek: diaDeLaSemana, active: true } });
  if (!abre) return `El ${fecha} el centro no atiende`;
  const soloTrasplantes = esDiaSoloDeTrasplantes(diaDeLaSemana);
  if (soloTrasplantes && servicio && !esCirugiaDeTrasplante(servicio)) {
    return `El ${fecha} es ${nombreDelDia(diaDeLaSemana, false)}, y los ${nombreDelDia(diaDeLaSemana)} solo se atienden trasplantes`;
  }
  if (servicio && soloLaDoctora(servicio) && (await estaCerradoParaLaDoctora(fecha))) {
    return `El ${fecha} la doctora cerró su agenda`;
  }
  return `El ${fecha} el centro no atiende`;
}

/* ------------------------------------------------------------------ *
 * Promociones (descuentos por un tiempo)
 * ------------------------------------------------------------------ */

const MESES_DE_LA_PROMO = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/**
 * La fecha de una promoción. El modelo casi siempre la manda en YYYY-MM-DD,
 * pero a veces deja las palabras: «fin de mes», «fin del mes que viene»,
 * «fin de noviembre», «fin de año». `base` es el día desde el que se cuenta
 * (el inicio de la promoción): «fin de mes» es el del mes en que empieza.
 */
function fechaDeLaPromo(dicho: unknown, base: string): string | null {
  const t = String(dicho ?? '').trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const n = t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let [anio, mes] = base.split('-').map(Number);
  if (/\b(fin|final|finales|ultimo dia)\s+de(l)?\s+ano\b/.test(n)) return `${anio}-12-31`;
  if (/\b(fin|final|finales|ultimo dia)\b/.test(n) && /\bmes\b|\b(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/.test(n)) {
    const nombrado = MESES_DE_LA_PROMO.findIndex((m) => new RegExp(`\\b${m}\\b`).test(n));
    if (nombrado >= 0) {
      if (nombrado + 1 < mes) anio += 1;
      mes = nombrado + 1;
    } else if (/\b(que viene|proximo|siguiente|entrante)\b/.test(n)) {
      mes += 1;
      if (mes > 12) {
        mes = 1;
        anio += 1;
      }
    }
    return new Date(Date.UTC(anio, mes, 0)).toISOString().slice(0, 10);
  }
  return fechaDeLaFrase(t);
}

/** «Todos» solo cuando la frase ENTERA es eso: «todo el PRP» es el PRP. */
const PARA_TODOS =
  /^(en |para )?(todo|todos|todas|todo el centro|todos los tratamientos|todos los servicios|todos los procedimientos|cualquier tratamiento)$/;

async function elTratamientoDeLaPromo(
  dicho: string,
): Promise<{ id: string; nombre: string; publicado: boolean } | 'todos' | null> {
  const t = dicho.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (PARA_TODOS.test(t)) return 'todos';
  const servicios = await prisma.service.findMany({
    where: { active: true },
    select: { id: true, name: true, published: true },
  });
  const elegido = tratamientoNombrado(
    dicho,
    servicios.map((s) => ({ id: s.id, nombre: s.name, publicado: s.published })),
  );
  return elegido ? { id: elegido.id, nombre: elegido.nombre, publicado: elegido.publicado } : null;
}

/**
 * Crear, ver y terminar promociones. Crear y terminar son de ADMIN —tocan lo
 * que se cobra—; verlas, de todos, porque recepción es quien las cuenta por
 * teléfono.
 */
function dePromociones(rol: string): HerramientaDelBot[] {
  const ver: HerramientaDelBot = {
    name: 'ver_descuentos',
    description:
      'Dice qué promociones (descuentos) hay vigentes o programadas. Úsala cuando pregunten qué ' +
      'descuentos hay, o antes de terminar uno para saber cuál es.',
    parameters: { type: 'object', properties: {} },
    esquema: z.object({}).passthrough(),
    async ejecutar(): Promise<Resultado> {
      const hoy = hoyEnLaClinica();
      const lista = await promocionesDeAquiEnAdelante(hoy);
      if (!lista.length) return { paraElModelo: 'No hay ninguna promoción vigente ni programada. Dilo.' };
      return {
        paraElModelo:
          'Promociones: ' + lista.map((p) => comoSeDiceLaPromocion(p, hoy)).join('; ') + '. Cuéntalas en pocas palabras.',
      };
    },
  };
  if (rol !== 'ADMIN') return [ver];

  const crear: HerramientaDelBot = {
    name: 'crear_descuento',
    description:
      'Crea una promoción: un porcentaje de descuento en un tratamiento (o en todos) entre dos ' +
      'fechas. Se aplica sola en las facturas de esos días y el bot de WhatsApp se la cuenta a los ' +
      'pacientes. Llámala PRIMERO con «confirmado» vacío: te dice qué se va a crear para que lo ' +
      'leas y preguntes. Solo cuando te digan que sí, vuelve a llamarla igual con «confirmado» en «si».',
    parameters: {
      type: 'object',
      properties: {
        tratamiento: {
          type: 'string',
          description: 'El tratamiento como lo dijeron («PRP», «mesoterapia»), o «todos».',
        },
        porcentaje: { type: 'number', description: 'El porcentaje, solo el número (20 para 20 %).' },
        desde: {
          type: 'string',
          description: 'Desde qué día (YYYY-MM-DD). Si no lo dicen, déjalo vacío: empieza hoy.',
        },
        hasta: {
          type: 'string',
          description: 'Hasta qué día, incluido (YYYY-MM-DD). Conviértelo tú: «fin de mes», «el 31».',
        },
        confirmado: {
          type: 'string',
          description: 'Escribe «si» SOLO cuando ya te confirmaron que se crea.',
        },
      },
      required: ['tratamiento', 'porcentaje', 'hasta'],
    },
    esquema: z.object({
      tratamiento: z.string().trim().min(2).max(120),
      porcentaje: z.coerce.number(),
      desde: z.string().trim().max(40).optional(),
      hasta: z.string().trim().min(2).max(40),
      confirmado: z.string().trim().max(10).optional(),
    }),
    async ejecutar(args, ctx): Promise<Resultado> {
      const hoy = hoyEnLaClinica();
      const que = await elTratamientoDeLaPromo(String(args.tratamiento));
      if (!que) {
        return {
          paraElModelo: `No encuentro ningún tratamiento que se llame «${String(args.tratamiento)}». Pregunta cuál es.`,
        };
      }
      const dichoDesde = String(args.desde ?? '').trim();
      const leidoDesde = dichoDesde ? fechaDeLaPromo(dichoDesde, hoy) : hoy;
      if (!leidoDesde) return { paraElModelo: 'No entendí desde qué día empieza. Pregúntalo.' };
      const desde = leidoDesde < hoy ? hoy : leidoDesde;
      const hasta = fechaDeLaPromo(args.hasta, desde);
      if (!hasta) return { paraElModelo: 'No entendí hasta qué día va. Pregúntalo.' };
      /* Sin redondear: un 12,5 % se pregunta, no se convierte en 13 % a escondidas. */
      const porcentaje = Number(args.porcentaje);
      const problema = validarPromocion({ porcentaje, desde, hasta, hoy });
      if (problema) return { paraElModelo: `${problema} Díselo y pregunta lo que falte.` };

      const servicio = que === 'todos' ? null : que.nombre;
      const resumen =
        `${porcentaje} % de descuento ${servicio ? `en ${servicio}` : 'en todos los tratamientos'}, ` +
        `del ${diaEnPalabras(desde)} al ${diaEnPalabras(hasta)}`;

      if (!hayUnSiDeVerdad(args, ctx)) {
        if (dijoQueSi(args.confirmado)) return { paraElModelo: `${FALTA_EL_SI} Lo que se crearía: ${resumen}.` };
        return {
          paraElModelo:
            `Se crearía: ${resumen}. Se aplica solo en las facturas de esos días` +
            (que !== 'todos' && !que.publicado
              ? '; OJO: ese tratamiento no está publicado en la web, así que el bot NO lo va a anunciar. '
              : ' y el bot de WhatsApp lo cuenta a los pacientes (sin precios). ') +
            'Léeselo y pregunta SOLO si se crea. Todavía no está creada.',
        };
      }

      try {
        await crearPromocion({
          servicioId: que === 'todos' ? null : que.id,
          servicio,
          porcentaje,
          desde,
          hasta,
          creadoPor: ctx.rol ?? null,
        });
      } catch (fallo) {
        if (fallo instanceof PromocionInvalida) return { paraElModelo: `${fallo.message} Díselo.` };
        log.error('no se pudo crear la promoción', { detalle: String(fallo).slice(0, 150) });
        return { paraElModelo: 'No se pudo crear por un problema del sistema. NO digas que quedó creada.' };
      }
      return { paraElModelo: `LISTO: quedó creada la promoción: ${resumen}. Dilo en una frase corta.` };
    },
  };

  const terminar: HerramientaDelBot = {
    name: 'terminar_descuento',
    description:
      'Termina (quita) una promoción antes de tiempo. Llámala PRIMERO sin confirmar: te dice cuál ' +
      'es. Cuando te digan que sí, otra vez con «confirmado» en «si».',
    parameters: {
      type: 'object',
      properties: {
        tratamiento: { type: 'string', description: 'El tratamiento de la promoción, o «todos».' },
        confirmado: { type: 'string', description: 'Escribe «si» SOLO cuando ya te confirmaron.' },
      },
      required: ['tratamiento'],
    },
    esquema: z.object({
      tratamiento: z.string().trim().min(2).max(120),
      confirmado: z.string().trim().max(10).optional(),
    }),
    async ejecutar(args, ctx): Promise<Resultado> {
      const hoy = hoyEnLaClinica();
      const que = await elTratamientoDeLaPromo(String(args.tratamiento));
      const lista = (await promocionesDeAquiEnAdelante(hoy)).filter((p) =>
        que === 'todos' ? p.servicioId === null : que ? p.servicioId === que.id : false,
      );
      if (!lista.length) {
        return { paraElModelo: `No hay ninguna promoción de «${String(args.tratamiento)}». Usa «ver_descuentos» si hace falta.` };
      }
      const cuales = lista.map((p) => comoSeDiceLaPromocion(p, hoy)).join('; ');
      if (!hayUnSiDeVerdad(args, ctx)) {
        if (dijoQueSi(args.confirmado)) return { paraElModelo: `${FALTA_EL_SI} Se quitaría: ${cuales}.` };
        return { paraElModelo: `Se quitaría: ${cuales}. Pregunta SOLO si se quita. Todavía sigue.` };
      }
      for (const p of lista) await terminarPromocion(p.id);
      return { paraElModelo: `LISTO: se quitó ${cuales}. Dilo en una frase corta.` };
    },
  };

  return [ver, crear, terminar];
}

/** Todo lo que puede hacer quien tiene este rol. */
export function herramientasDelPanel(rol: string): HerramientaDelBot[] {
  /*
   * Las de la agenda van para los tres roles, igual que «nueva_cita», que es la
   * que ya tenían todos. Cancelar y mover no son más delicadas que crear: las
   * tres tocan la agenda del mismo modo, y recepción —que es quien contesta el
   * teléfono cuando alguien dice que no puede venir— sería justo la que se
   * quedaría sin poder hacerlo.
   */
  return [...conCuerpo(rol), ...DE_CONSULTA, ...DE_LA_AGENDA, ...dePromociones(rol)];
}

export function definicionesDelPanel(rol: string) {
  return herramientasDelPanel(rol).map((h) => ({
    type: 'function' as const,
    function: { name: h.name, description: h.description, parameters: h.parameters },
  }));
}

export function herramientaDelPanel(nombre: string, rol: string): HerramientaDelBot | undefined {
  return herramientasDelPanel(rol).find((h) => h.name === nombre);
}

/**
 * Lo que se le dice al modelo cuando quien escribe es del centro.
 *
 * Es el prompt que ya tenía el asistente, que estaba bien: lo que fallaba no
 * era lo que se le pedía al modelo, era que no se le dejaba contestar. Se le
 * añaden dos cosas nuevas: que ahora puede consultar datos, y que no está
 * hablando con un paciente —el portero que impide decir precios o diagnósticos
 * no corre en este canal, porque aquí preguntar el precio es el trabajo—.
 */
export function instruccionesDelPanel(ctx: Contexto, pantalla?: string): string {
  const rol = ctx.rol ?? 'RECEPCION';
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
    '- Si te preguntan un DATO (qué citas tiene alguien, cómo está la agenda de un día), consúltalo con la herramienta que corresponda y CONTESTA con el dato. No te limites a abrir una pantalla.',
    '- Si te piden ir a algún sitio o crear algo, usa la herramienta que lo abre con los campos puestos.',
    '- CANCELAR y MOVER citas las haces tú, con «cancelar_cita» y «reagendar_cita». Llámalas primero sin confirmar —eso solo mira y te dice qué cita es—, léela, pregunta si se hace, y solo entonces vuelve a llamarlas con confirmado en «si». Nunca digas que eso hay que hacerlo a mano en la agenda.',
    '- Si falta un dato para la herramienta, pregunta por ese dato y no uses la herramienta todavía.',
    rol === 'ADMIN'
      ? '- DESCUENTOS (promociones por un tiempo): «crear_descuento», «ver_descuentos» y «terminar_descuento». Crear y quitar van igual que cancelar: primero sin confirmar, lees lo que se hará, preguntas, y con el sí otra vez con confirmado en «si».'
      : '- DESCUENTOS: «ver_descuentos» dice cuáles hay. Crearlos o quitarlos es solo de la administradora: si te lo piden, díselo.',
    /*
     * LA EXCEPCIÓN, y no es un capricho: sin ella se pierde el paso que evita
     * agendarle la cita al paciente equivocado.
     *
     * Cuando «nueva_cita» se llama con el nombre, el navegador busca en las
     * fichas y, si hay varias que se llaman parecido, las ENSEÑA para que quien
     * atiende señale cuál —y recién entonces abre el formulario relleno—. Eso
     * es lo que la regla de arriba apagaba: el modelo, obediente, pedía primero
     * el día, la hora y el motivo, no llamaba a la herramienta, y la lista de
     * pacientes no aparecía nunca. En una captura real contestó cinco preguntas
     * seguidas sin llamar a nada.
     *
     * El orden importa por lo que cuesta equivocarse en cada mitad: la fecha se
     * cambia en un segundo, el paciente equivocado no se nota hasta que alguien
     * llega a una cita que no era suya.
     */
    '- EXCEPCIÓN: «nueva_cita» se llama EN CUANTO sepas de quién es la cita, aunque no sepas todavía el día ni la hora ni el motivo. El sistema busca al paciente y deja elegir cuál es antes de seguir; si preguntas primero la fecha, ese paso no ocurre. Después ya preguntas lo que falte.',
    '- Pregunta como habla la gente. NUNCA pidas una fecha en formato YYYY-MM-DD: pregunta «¿qué día?» y conviértelo tú.',
    '- El año no lo inventas. Si no dicen el año, es el de hoy, o el que viene si ese día ya pasó.',
    '- Un día suelto («el 9», «el día 9») es de ESTE mes; si ese día ya pasó, del mes que viene. NUNCA preguntes de qué mes es.',
    '- Una hora suelta entre la 1 y las 6 es de la tarde. No preguntes si es am o pm.',
    '- Pregunta como mucho UNA cosa, y solo si sin ella no se puede hacer nada.',
    '- Si piden algo que ninguna herramienta cubre, dilo en una frase. No lo inventes.',
    /*
     * La línea de los horarios libres va aparte y en mayúsculas porque es el
     * fallo que se vio en producción: preguntado por los huecos del jueves, el
     * modelo contestó una lista de horas completa y falsa. Tener la herramienta
     * no basta —no la tenía, y ahora sí—, pero sin nombrarla aquí el modelo
     * sigue creyendo que puede deducir los huecos de las citas que ya vio.
     */
    '- Las horas LIBRES solo salen de «horarios_libres». NUNCA las deduzcas de la agenda del día ni las supongas a partir del horario de atención: lo que no está en el resultado de esa herramienta, no lo sabes.',
    '',
    'QUÉ NO HACES',
    '- No das consejo médico, ni diagnósticos, ni dosis, ni pronósticos. Eso lo decide la profesional.',
    '- No te inventas precios, saldos, existencias ni fechas. Si no lo consultaste con una herramienta, no lo sabes.',
    '- No prometes resultados de ningún tratamiento.',
    '',
    `Hoy es ${hoyEnLaClinica()}. La zona horaria del centro es ${env.CLINIC_TIMEZONE}.`,
    `Quien te escribe tiene el rol ${rol}.`,
    /*
     * El horario y las duraciones van en el prompt y no en una herramienta, por
     * lo que cuesta cada cosa: son dos datos cortos que casi toda conversación
     * de agenda necesita, y gastar una vuelta al modelo para preguntarlos es
     * media respuesta de retraso. Al bot de pacientes ya se le dan así.
     *
     * Y hacen falta aquí porque sin ellos el modelo elegía el día por su cuenta
     * —ofrecía domingos— y no sabía cuánto ocupa nada, que es justo lo que
     * decide si un hueco cabe.
     */
    ctx.conocimiento.horario.length
      ? `HORARIO DE ATENCIÓN (los días que no salgan aquí, cerrado): ${ctx.conocimiento.horario.join(' | ')}.`
      : '',
    ctx.conocimiento.tratamientos.length
      ? 'TRATAMIENTOS Y CUÁNTO DURA CADA CITA: ' +
        ctx.conocimiento.tratamientos.map((t) => `${t.nombre} (${t.minutos} min)`).join(', ') +
        '.'
      : '',
    /*
     * La pantalla se comprueba contra la lista de verdad antes de entrar en las
     * instrucciones: viene del navegador, y un dato del cliente no se interpola
     * en el mensaje de sistema sin mirarlo.
     */
    pantalla && Object.hasOwn(PANTALLAS, pantalla)
      ? `Ahora mismo está en la pantalla «${pantalla}».`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export { log as logDelPanel };
