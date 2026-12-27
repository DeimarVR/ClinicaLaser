import { parteHumana } from '@/lib/motivoEscalado';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  CLASE_DEL_PANEL,
  CLASE_DEL_RECORDATORIO,
  CLASE_DEL_EQUIPO,
  CLASE_DEL_AVISO_AL_EQUIPO,
  CLASE_IMPORTADA,
  CLASE_IMPORTADA_NUESTRA,
  esNuestra,
  telefonoDeLaConversacion,
} from '@/lib/conversacionWhatsapp';
import { env } from '@/server/config/env';
import { toZonedDateKey } from '@/server/lib/datetime';
import { prisma } from '@/server/lib/prisma';
import { booleanoDeConsulta, query, requireAuth, route } from '@/server/http';
import { avisosDeLasFilas } from '@/server/modules/whatsapp/avisosDeLaConversacion';
import { acusesDeLosMensajes } from '@/server/modules/whatsapp/acuses';
import { filtroDeMedico } from '@/server/modules/medicos/medicos.service';
import { claveConLinea, hayVariasLineas, lineaDelMedico, lineas, phoneIdsDeOtrosMedicos } from '@/server/modules/whatsapp/lineas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Las conversaciones de WhatsApp que atendió el bot, vistas desde el mostrador.
 *
 * La tabla `whatsapp_messages` se escribía y no se consultaba. El bot lleva
 * desde el primer día marcando mensajes con `needsHuman` y escribiendo en
 * `needsHumanReason` una frase redactada PARA RECEPCIÓN —«pregunta por precios
 * y quiere comprar», «dijo que le salió una reacción»— y esa frase no la leía
 * nadie: no existía ninguna pantalla ni ninguna ruta que la devolviera. Así
 * que el bot escalaba al vacío. Esto es el otro extremo del cable.
 *
 * El sujeto aquí es la CONVERSACIÓN, no el mensaje. Una persona que escribe
 * «hola», «cuánto vale» y «y el viernes?» son tres filas en la tabla y un solo
 * asunto que atender; listar mensajes sueltos haría que recepción atendiera
 * tres veces lo mismo y que el mismo número apareciera repartido por la lista.
 * Es el mismo criterio que Por cobrar frente a Facturación: ahí el sujeto es
 * la persona a la que se llama, no el documento.
 */

const consultaSchema = z.object({
  /** `true` deja solo lo que el bot escaló y nadie ha atendido todavía. */
  pendientes: booleanoDeConsulta.optional(),
  /** Un número o un nombre de perfil. NUNCA el texto de los mensajes (ver abajo). */
  q: z.string().trim().min(1).max(80).optional(),
  take: z.coerce.number().int().min(1).max(100).default(30),
  skip: z.coerce.number().int().min(0).default(0),
});

/**
 * Una fila tal como sale del SQL.
 *
 * Se declara a mano porque `$queryRaw` no tiene tipos generados: lo que diga
 * esta interfaz es lo que TypeScript va a creer. Si se toca el SELECT, se toca
 * esto.
 */
interface FilaDeConversacion {
  telefono: string;
  /** '' = la línea de la doctora; si no, el número de Meta del otro médico. */
  linea: string | null;
  nombre: string | null;
  mensajes: number;
  ultimoEn: Date;
  /** El último mensaje QUE MANDÓ LA PERSONA, sin contar lo que escribimos nosotros. */
  ultimoDelPacienteEn: Date | null;
  texto: string | null;
  tipo: string | null;
  respuesta: string | null;
  /** El `kind` de la fila de la que salió `respuesta`: dice quién la escribió. */
  quienRespondio: string | null;
  /** De esa misma fila: para saber si es un aviso de cita y si Meta lo entregó. */
  respuestaId: string | null;
  respuestaWamid: string | null;
  respuestaRaw: unknown;
  respuestaCitaId: string | null;
  /** El BSUID de la conversación, si Meta lo mandó alguna vez. */
  userId: string | null;
  pendiente: boolean | null;
  pendienteDesde: Date | null;
  motivo: string | null;
  citaId: string | null;
  /** La última cita colgada de un mensaje DEL PACIENTE: la que agendó el bot. */
  citaDelBotId: string | null;
}

/**
 * Los comodines de LIKE, escapados a mano.
 *
 * Mismo motivo que en la búsqueda de pacientes: el valor viaja como parámetro
 * —no hay inyección posible— pero el patrón se arma como `'%' || $1 || '%'`,
 * así que un `%` escrito en la caja de búsqueda sigue siendo un comodín y
 * devuelve la tabla entera como si no se hubiera buscado nada.
 */
function literal(texto: string): string {
  return texto.replace(/[\\%_]/g, (caracter) => `\\${caracter}`);
}

export const GET = route(async (req) => {
  /*
   * `requireAuth` y no `requireRole`: esta pantalla es de RECEPCIÓN antes que
   * de nadie. Reservarla para ADMIN sería dejar la bandeja cerrada justo para
   * quien está en el mostrador contestando el teléfono, que es la única
   * persona que puede hacer algo con un «quiere agendar y el bot no pudo».
   */
  const sesion = requireAuth(req);
  const q = query(req, consultaSchema);

  const patron = q.q ? `%${literal(q.q)}%` : null;

  /*
   * LAS DOS LÍNEAS (26/12). Con un solo número, nada cambia. Con dos, el chat de
   * un paciente con la doctora y el suyo con el doctor son dos conversaciones:
   * la lista agrupa por número Y línea, y el selector de médico del panel
   * enseña solo las de la línea de ese médico. La línea de una fila es la del
   * doctor si llegó por su número, y la de la doctora en cualquier otro caso
   * (también las filas viejas, de antes de las líneas).
   */
  const otras = await phoneIdsDeOtrosMedicos();
  const varias = otras.length > 0 && (await hayVariasLineas());
  const lineaDe = (alias: string) =>
    varias
      ? Prisma.sql`(CASE WHEN ${Prisma.raw(alias)}."toPhoneId" IN (${Prisma.join(otras)}) THEN ${Prisma.raw(alias)}."toPhoneId" ELSE '' END)`
      : Prisma.sql`''::text`;
  const medicoId = varias ? await filtroDeMedico(req, sesion) : null;
  const lineaElegida = medicoId ? await lineaDelMedico(medicoId) : null;
  const claveElegida = lineaElegida ? (lineaElegida.esDeLaDoctora ? '' : lineaElegida.phoneId) : null;
  const etiquetas = new Map((await lineas()).map((l) => [l.esDeLaDoctora ? '' : l.phoneId, l.etiqueta]));

  /*
   * Los filtros se aplican con `IN (SELECT …)` y NO en el `WHERE` de la
   * consulta que agrupa, que es la diferencia entre filtrar CONVERSACIONES y
   * filtrar MENSAJES. Con el filtro puesto directamente sobre las filas, una
   * conversación de ocho mensajes de la que uno está escalado salía en la
   * lista diciendo «1 mensaje» y con ese mensaje como último: el resumen
   * mentía justo en lo que se mira de un vistazo. Aquí el subconsulta elige a
   * QUIÉN se muestra y el resumen se calcula después sobre TODOS sus mensajes.
   *
   * De paso, el de pendientes usa el índice `[needsHuman, humanHandledAt]`
   * que ya existe en el schema para esto.
   */
  const condiciones: Prisma.Sql[] = [];

  if (q.pendientes) {
    condiciones.push(Prisma.sql`m."fromPhone" IN (
      SELECT p."fromPhone" FROM whatsapp_messages p
       WHERE p."needsHuman" = true AND p."humanHandledAt" IS NULL
    )`);
  }

  if (patron) {
    condiciones.push(Prisma.sql`m."fromPhone" IN (
      SELECT b."fromPhone" FROM whatsapp_messages b
       WHERE b."fromPhone" ILIKE ${patron} OR b."profileName" ILIKE ${patron}
    )`);
  }

  if (claveElegida !== null) {
    condiciones.push(Prisma.sql`${lineaDe('m')} = ${claveElegida}`);
  }

  const donde = condiciones.length
    ? Prisma.sql`WHERE ${Prisma.join(condiciones, ' AND ')}`
    : Prisma.empty;
  /* Postgres no deja agrupar por una constante: la línea entra al GROUP BY solo con dos números. */
  const agrupar = varias ? Prisma.sql`GROUP BY m."fromPhone", ${lineaDe('m')}` : Prisma.sql`GROUP BY m."fromPhone"`;
  const cuantas = varias ? Prisma.sql`COUNT(DISTINCT (m."fromPhone", ${lineaDe('m')}))::int` : Prisma.sql`COUNT(DISTINCT m."fromPhone")::int`;
  const sinAtenderDe = varias ? Prisma.sql`COUNT(DISTINCT (p."fromPhone", ${lineaDe('p')}))::int` : Prisma.sql`COUNT(DISTINCT p."fromPhone")::int`;
  const sinAtenderDonde = claveElegida !== null ? Prisma.sql`AND ${lineaDe('p')} = ${claveElegida}` : Prisma.empty;

  /*
   * Se agrupa en SQL y no en JavaScript a propósito.
   *
   * Agrupar aquí significa traer una fila por conversación y nada más; hacerlo
   * en el servidor obligaría a leer la tabla entera en cada carga de la
   * pantalla para quedarse con treinta filas. Hoy la tabla es pequeña y las
   * dos cosas se ven igual de rápidas, pero esta tabla solo crece: guarda cada
   * mensaje que entra por el número del centro, para siempre.
   *
   * `(array_agg(x ORDER BY "sentAt" DESC) FILTER (WHERE x IS NOT NULL))[1]` es
   * «el último valor de x que no sea nulo». No vale quedarse con el valor de
   * la última fila: el bot escribe `replyText` en el ÚLTIMO mensaje del grupo
   * que contestó, así que cuando la persona vuelve a escribir después, la fila
   * más nueva tiene la respuesta en nulo y la lista se quedaba sin enseñar lo
   * que el bot había contestado. Lo mismo con `profileName`, que Meta no manda
   * en todas las llamadas.
   *
   * `COUNT(*)::int` con el casteo puesto: sin él Postgres devuelve `bigint`,
   * Prisma lo convierte en `BigInt` de JavaScript y `JSON.stringify` revienta
   * con «Do not know how to serialize a BigInt» al responder.
   *
   * Y los `FILTER` de `texto` y `tipo`: desde que se puede contestar desde el
   * panel, la tabla también guarda filas NUESTRAS —ver `esNuestra`—. Esas filas
   * tienen el `body` en nulo porque el paciente no dijo nada, así que sin el
   * filtro la tarjeta se queda con ellas como «lo último que dijo» y acaba
   * enseñando «Mandó algo que no sabemos leer (panel)» justo en las
   * conversaciones que alguien acaba de atender bien.
   *
   * Son DOS clases y no una: el recordatorio automático de la cita de mañana
   * también lo escribimos nosotros. Cuando solo se excluía «panel», el
   * recordatorio movía el «Nuevo» de la conversación —el aviso que existe para
   * que no se pierda un mensaje del paciente avisaba de uno nuestro— y dejaba
   * la tarjeta con el texto en blanco. A la mañana siguiente, todas las
   * conversaciones con cita al día siguiente aparecerían marcadas.
   */
  const [filas, totales] = await Promise.all([
    prisma.$queryRaw<FilaDeConversacion[]>`
      WITH conversaciones AS (
        SELECT
          m."fromPhone"                                            AS telefono,
          MIN(${lineaDe('m')})                                     AS linea,
          COUNT(*)::int                                            AS mensajes,
          MAX(m."sentAt")                                          AS "ultimoEn",
          /*
           * Lo mismo pero SIN nuestras propias filas, y hace falta de verdad.
           *
           * (Ojo al escribir aquí: esto va DENTRO de una plantilla de JavaScript,
           * así que un acento grave en un comentario corta la consulta en dos y el
           * archivo deja de compilar.)
           *
           * La bandeja se refresca sola cada quince segundos y marca con «Nuevo»
           * las conversaciones donde entró algo desde la última vez. Con el máximo
           * de arriba a secas, una respuesta que escribe OTRA persona del mostrador
           * desde el panel crea una fila nueva, mueve ese máximo, y la conversación
           * aparece marcada como si el paciente hubiera escrito: el aviso que
           * existe para que no se pierda un mensaje acabaría avisando de mensajes
           * nuestros. Con este campo, «Nuevo» quiere decir exactamente «la persona
           * escribió», que es lo único que hay que atender.
           *
           * Puede ser NULO: una conversación donde lo único que hay son filas del
           * panel —recepción escribiendo primero, con la ventana abierta por un
           * mensaje que ya se borró— existe y no tiene ningún mensaje entrante.
           */
          MAX(m."sentAt") FILTER (WHERE m.kind NOT IN (${CLASE_DEL_PANEL}, ${CLASE_DEL_RECORDATORIO}, ${CLASE_DEL_EQUIPO}, ${CLASE_DEL_AVISO_AL_EQUIPO}, ${CLASE_IMPORTADA}, ${CLASE_IMPORTADA_NUESTRA}))
                                                                   AS "ultimoDelPacienteEn",
          (array_agg(m."profileName" ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."profileName" IS NOT NULL))[1]        AS nombre,
          (array_agg(m.body ORDER BY m."sentAt" DESC)
             FILTER (WHERE m.kind NOT IN (${CLASE_DEL_PANEL}, ${CLASE_DEL_RECORDATORIO}, ${CLASE_DEL_EQUIPO}, ${CLASE_DEL_AVISO_AL_EQUIPO}, ${CLASE_IMPORTADA_NUESTRA})))[1]  AS texto,
          (array_agg(m.kind ORDER BY m."sentAt" DESC)
             FILTER (WHERE m.kind NOT IN (${CLASE_DEL_PANEL}, ${CLASE_DEL_RECORDATORIO}, ${CLASE_DEL_EQUIPO}, ${CLASE_DEL_AVISO_AL_EQUIPO}, ${CLASE_IMPORTADA_NUESTRA})))[1]  AS tipo,
          (array_agg(m."replyText" ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."replyText" IS NOT NULL))[1]          AS respuesta,
          (array_agg(m.kind ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."replyText" IS NOT NULL))[1]          AS "quienRespondio",
          (array_agg(m.id ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."replyText" IS NOT NULL))[1]          AS "respuestaId",
          (array_agg(m.wamid ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."replyText" IS NOT NULL))[1]          AS "respuestaWamid",
          (array_agg(m.raw ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."replyText" IS NOT NULL))[1]          AS "respuestaRaw",
          (array_agg(m."appointmentId" ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."replyText" IS NOT NULL))[1]          AS "respuestaCitaId",
          (array_agg(m."fromUserId" ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."fromUserId" IS NOT NULL))[1]         AS "userId",
          bool_or(m."needsHuman" AND m."humanHandledAt" IS NULL)   AS pendiente,
          MIN(m."sentAt") FILTER
            (WHERE m."needsHuman" AND m."humanHandledAt" IS NULL)  AS "pendienteDesde",
          (array_agg(m."needsHumanReason" ORDER BY m."sentAt" DESC) FILTER
             (WHERE m."needsHuman" AND m."humanHandledAt" IS NULL
                AND m."needsHumanReason" IS NOT NULL))[1]          AS motivo,
          (array_agg(m."appointmentId" ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."appointmentId" IS NOT NULL))[1]      AS "citaId",
          /*
           * La cita del BOT, aparte. El recordatorio de mañana también lleva la
           * cita colgada, y con solo la de arriba la tarjeta decía «El bot
           * agendó…» en citas que puso recepción y de las que el bot solo mandó
           * el aviso. Solo las filas del paciente cuentan: ahí es donde el bot
           * deja la cita cuando la agenda él.
           */
          (array_agg(m."appointmentId" ORDER BY m."sentAt" DESC)
             FILTER (WHERE m."appointmentId" IS NOT NULL
                AND m.kind NOT IN (${CLASE_DEL_PANEL}, ${CLASE_DEL_RECORDATORIO}, ${CLASE_DEL_EQUIPO}, ${CLASE_DEL_AVISO_AL_EQUIPO}, ${CLASE_IMPORTADA_NUESTRA})
                AND COALESCE(m.raw->>'citaDelPanel', '') <> m."appointmentId"))[1]
                                                                   AS "citaDelBotId"
        FROM whatsapp_messages m
        ${donde}
        ${agrupar}
      )
      SELECT * FROM conversaciones
       /*
        * Lo que necesita una persona va PRIMERO, y solo después lo reciente.
        * Una bandeja se abre para vaciarla: con el orden por fecha a secas, un
        * escalado de ayer queda debajo de cuatro conversaciones que el bot
        * resolvió solo esta mañana, y recepción tendría que buscar su trabajo
        * entre lo que ya está hecho.
        */
       ORDER BY pendiente DESC, "ultimoEn" DESC
       LIMIT ${q.take} OFFSET ${q.skip}
    `,
    /*
     * Dos cuentas en una consulta: cuántas conversaciones hay con el filtro
     * puesto (para la paginación) y cuántas esperan a una persona en TODA la
     * tabla (para el número del menú, que tiene que decir lo mismo esté la
     * pantalla filtrada o no). Mismo criterio que en los mensajes de contacto.
     */
    prisma.$queryRaw<Array<{ total: number; sinAtender: number }>>`
      SELECT
        (SELECT ${cuantas}
           FROM whatsapp_messages m ${donde})                AS total,
        (SELECT ${sinAtenderDe}
           FROM whatsapp_messages p
          WHERE p."needsHuman" = true
            AND p."humanHandledAt" IS NULL
            ${sinAtenderDonde})                              AS "sinAtender"
    `,
  ]);

  /*
   * La cita que agendó el bot, resuelta aparte.
   *
   * `appointmentId` es texto y no una relación —el schema explica por qué: el
   * mensaje es lo que dijo el paciente y no deja de ser cierto porque la cita
   * se cancele—, así que no se puede traer con un `include`. Se piden todas de
   * una vez y no una por fila: treinta conversaciones con cita serían treinta
   * consultas.
   *
   * Y puede no existir: la cita de prueba que alguien borró deja aquí un
   * identificador que no apunta a nada. Eso no es un error, es una cita que ya
   * no está, y la pantalla simplemente no enseña el enlace.
   */
  const citaIds = [...new Set(filas.map((fila) => fila.citaId).filter((id): id is string => !!id))];

  const citas = citaIds.length
    ? await prisma.appointment.findMany({
        where: { id: { in: citaIds } },
        select: {
          id: true,
          startsAt: true,
          status: true,
          contactName: true,
          service: { select: { name: true } },
        },
      })
    : [];

  const porId = new Map(citas.map((cita) => [cita.id, cita]));

  /*
   * Si lo último que se le mandó es un AVISO de cita, la tarjeta lo resume en
   * una línea («Se le envió la confirmación de cita · …») en vez de enseñar la
   * carta entera. Todo de una vez, no por fila.
   */
  const ultimasNuestras = filas
    .filter((fila) => fila.respuestaId && fila.quienRespondio && esNuestra(fila.quienRespondio))
    .map((fila) => ({
      id: fila.respuestaId!,
      kind: fila.quienRespondio!,
      raw: fila.respuestaRaw,
      replyText: fila.respuesta,
      appointmentId: fila.respuestaCitaId ?? fila.citaId,
    }));
  const avisos = await avisosDeLasFilas(ultimasNuestras, null);
  const acuses = await acusesDeLosMensajes(
    filas.map((fila) => fila.respuestaWamid).filter((w): w is string => Boolean(w)),
  );

  return {
    items: filas.map((fila) => {
      const cita = fila.citaId ? porId.get(fila.citaId) : undefined;

      return {
        /** La clave de la conversación: un teléfono o un BSUID. Ver abajo. */
        /* El chat del otro médico lleva su línea pegada (ver `claveConLinea`, 26/12). */
        telefono: claveConLinea(fila.telefono, fila.linea),
        /* Con dos números, de quién es el chat («Doctor»): sale como etiqueta en la lista. */
        linea: varias ? (etiquetas.get(fila.linea ?? '') ?? null) : null,
        /**
         * El teléfono DE VERDAD, o `null` si Meta nunca nos lo dio.
         *
         * Lo decide el servidor y no la pantalla, y aquí está el arreglo del
         * bug: la bandeja pintaba `fila.telefono` con `formatPhone`, que le
         * quita los no-dígitos y le pone un «+» delante, así que un BSUID
         * «CO.1145287538227545» salía como el teléfono «+1145287538227545».
         * Un número que no existe, con su enlace `wa.me` a una página rota, en
         * la tarjeta y en la cabecera del hilo.
         */
        telefonoReal: telefonoDeLaConversacion(fila.telefono, fila.userId),
        nombre: fila.nombre,
        mensajes: fila.mensajes,
        ultimoEn: fila.ultimoEn,
        /**
         * Con qué se decide el aviso de «Nuevo» en la bandeja.
         *
         * Va aparte de `ultimoEn` —que sigue siendo lo que se enseña como «hace 5
         * min», porque ahí lo que interesa es cuándo se movió la conversación— para
         * que el aviso no se dispare con nuestras propias respuestas.
         */
        ultimoDelPacienteEn: fila.ultimoDelPacienteEn,
        texto: fila.texto,
        /*
         * Nulo cuando la persona todavía no ha escrito nada —solo hay el
         * recordatorio o filas del panel—. Antes se rellenaba con «text» y la
         * tarjeta decía «Mandó algo que no sabemos leer (text)» de alguien que
         * no había mandado nada.
         */
        tipo: fila.tipo,
        respuesta: fila.respuesta,
        /** Para no firmar como «contestó el bot» algo que escribió recepción. */
        respuestaDelPanel: fila.quienRespondio === CLASE_DEL_PANEL || fila.quienRespondio === CLASE_IMPORTADA_NUESTRA,
        /** Si lo último nuestro fue un aviso de cita: se enseña en una línea. */
        respuestaAviso: (() => {
          const aviso = fila.respuestaId ? avisos.get(fila.respuestaId) : undefined;
          if (!aviso) return null;
          const acuse = fila.respuestaWamid ? acuses.get(fila.respuestaWamid) : undefined;
          return {
            tipo: aviso.tipo,
            cuando: aviso.cuando,
            servicio: aviso.servicio,
            entrega: acuse?.estado ?? null,
          };
        })(),
        pendiente: Boolean(fila.pendiente),
        pendienteDesde: fila.pendienteDesde,
        /* Solo la frase para el mostrador: el detalle técnico no se pinta. */
        motivo: parteHumana(fila.motivo),
        cita: cita
          ? {
              id: cita.id,
              /*
               * El día va calculado en la zona de la clínica y no como
               * instante: la agenda del panel se abre por día
               * (`/admin/citas?fecha=…`) y, resuelto con la zona del
               * navegador, una cita de las 7 de la mañana en Pasto (UTC-5)
               * manda al día anterior. El enlace llevaría a una agenda donde
               * la cita no está.
               */
              dia: toZonedDateKey(cita.startsAt, env.CLINIC_TIMEZONE),
              cuando: cita.startsAt,
              estado: cita.status,
              paciente: cita.contactName,
              tratamiento: cita.service.name,
              /* Si no, la puso el centro y el bot solo la recordó. */
              agendoElBot: fila.citaDelBotId === cita.id,
            }
          : null,
      };
    }),
    total: totales[0]?.total ?? 0,
    sinAtender: totales[0]?.sinAtender ?? 0,
    take: q.take,
    skip: q.skip,
  };
});
