import { z } from 'zod';

/**
 * Todas las variables de entorno del servidor pasan por aquí.
 *
 * Next carga los .env por su cuenta, así que no hace falta dotenv.
 *
 * Las integraciones (Google, WhatsApp, Instagram) son OPCIONALES a propósito:
 * el servidor arranca sin ellas y cada módulo se degrada con elegancia
 * (por ejemplo, sin Google Calendar la cita igual se guarda en la base de
 * datos, solo que no se sincroniza con la agenda).
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL es obligatorio'),

  // Seguridad -------------------------------------------------------------
  JWT_SECRET: z.string().min(16, 'JWT_SECRET debe tener al menos 16 caracteres'),
  JWT_EXPIRES_IN: z.string().default('8h'),

  /** URL pública del frontend, usada para armar enlaces enviados por WhatsApp. */
  PUBLIC_WEB_URL: z.string().url().default('http://localhost:3000'),

  // Clínica ---------------------------------------------------------------
  /** Como firma el centro sus mensajes: con la C mayúscula, como siempre. */
  CLINIC_NAME: z.string().default('Clinilaser'),
  CLINIC_TIMEZONE: z.string().default('America/Bogota'),
  /**
   * La sede COMPLETA, como la dicta el centro por teléfono.
   *
   * Va entera y no «Pasto, Nariño» porque este texto se lee tal cual en el
   * mensaje de confirmación: al paciente hay que decirle a qué puerta llegar.
   */
  /*
   * La dirección SIEMPRE con el piso (23/12): la clínica pidió decir que es el
   * tercer piso. La variable de Vercel se escribió antes sin él, así que si
   * falta se agrega aquí en vez de depender de que alguien la edite.
   */
  CLINIC_ADDRESS: z
    .string()
    .default('Carrera 35 # 17-68, tercer piso, Pasto')
    .transform((d) => (/17-68/.test(d) && !/piso/i.test(d) ? d.replace(/17-68/, '17-68, tercer piso') : d)),
  /** Formato internacional sin "+", ej: 573001112233 */
  CLINIC_WHATSAPP: z.string().default('573189079443'),

  // Asistente de IA -------------------------------------------------------
  /**
   * La clave de Groq. Solo aquí, nunca en el navegador.
   *
   * Es opcional: sin ella el asistente sigue funcionando con el intérprete por
   * reglas, igual que las demás integraciones.
   */
  GROQ_API_KEY: z.string().optional(),
  /**
   * El modelo de Groq.
   *
   * Era `llama-3.3-70b-versatile` y Groq lo retiró: hoy esa llamada devuelve
   * un error de «modelo obsoleto», no una respuesta. El reemplazo que indica
   * Groq es `openai/gpt-oss-120b`, que además acepta herramientas, que es lo
   * que necesita el asistente para hacer algo y no solo hablar.
   *
   * Se deja como variable para que el día que a este también lo retiren se
   * cambie en Vercel sin tocar código ni volver a desplegar a mano.
   */
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
  /**
   * La clave de Gemini: el RELEVO de Groq, no su reemplazo.
   *
   * Groq es gratis y rápido, pero su plan gratuito corta por tokens por minuto
   * para toda la clínica, y cada mensaje del paciente gasta unos 2.000 porque
   * lleva las doce herramientas dentro. Cuando corta, Groq devuelve 429 y el
   * paciente leía «en este momento no puedo atenderte» por algo que no era una
   * avería: era el cupo.
   *
   * Con esta clave puesta, ese 429 deja de ser el final del camino —se repite la
   * pregunta a Gemini, que se paga y por eso no tiene esa pared—. Sin ella, todo
   * se comporta exactamente como antes de que existiera: un solo proveedor.
   *
   * Es de Google AI Studio (o del proyecto de Google Cloud del centro, que es de
   * donde sale la facturada), y se pone en Vercel. Nunca en el repositorio.
   */
  GEMINI_API_KEY: z.string().optional(),
  /**
   * El modelo de Gemini.
   *
   * `gemini-3.8-flash` y no `gemini-2.5-flash`, que es con el que esto se
   * escribió: al probarlo contra la API de verdad, Google contestó 404 con
   * «this model is no longer available to new users, please update your code to
   * use models/gemini-3.8-flash». Una clave nueva ya no puede usar el 2.5
   * aunque la documentación siga nombrándolo.
   *
   * Que esto sea una VARIABLE y no un nombre fijo en el código es justo por
   * esto: pasó una vez antes con Groq —el `llama-3.3-70b-versatile` que
   * usábamos se retiró— y acaba de pasar otra vez aquí. El día que retiren este,
   * se cambia en Vercel y en el `.env`, sin tocar código ni desplegar a mano. El
   * error de la bandeja dice el nombre del reemplazo, que es la mitad del
   * arreglo.
   */
  GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
  /**
   * El orden en que se pregunta, separado por comas.
   *
   * «groq,gemini» —lo de serie— es: lo normal sale gratis por Groq, y solo
   * cuando Groq no puede entra Gemini, que se paga. Dándole la vuelta
   * («gemini,groq») Gemini atiende siempre y Groq queda de respaldo, y con un
   * solo nombre se usa ese y nada más.
   *
   * Un nombre desconocido se ignora, y un proveedor sin clave no entra: una
   * errata al escribir esta variable no debe apagar el modo IA.
   */
  IA_PROVEEDORES: z.string().default('groq,gemini'),
  /**
   * Cuánto espera el bot, en milisegundos, por si la persona sigue escribiendo.
   *
   * La gente escribe por WhatsApp como habla: «hola», «quiero una cita», «para
   * mañana si se puede». Si Meta nos entrega esos tres mensajes en tres
   * llamadas distintas —y no garantiza lo contrario—, el paciente recibía TRES
   * respuestas encima de la otra, cada una contestando medio contexto.
   *
   * Con esta espera, antes de contestar se mira si llegó algo más nuevo de esa
   * misma persona; si llegó, esta entrega se calla y deja que conteste la que
   * trae el mensaje completo. Cinco segundos es lo que tarda alguien en mandar
   * la frase que se le quedó, y es poco bastante como para que la respuesta
   * siga sintiéndose inmediata.
   *
   * En 0 se apaga y se vuelve al comportamiento de antes: contestar a cada
   * entrega en cuanto llega.
   */
  BOT_ESPERA_ANTES_DE_CONTESTAR_MS: z.coerce.number().int().min(0).max(20_000).default(5_000),
  /**
   * Tratamientos que el bot NO agenda: primero va una valoración.
   *
   * Lo dijo el centro al ver una prueba: «el trasplante capilar ocupa todo el
   * día y esas citas las agendan los fines de semana». El sistema no sabe nada
   * de eso —ningún tratamiento tiene días en que se presta— así que el bot
   * podía ofrecer un trasplante un martes a las ocho de la noche, y nadie del
   * centro iba a atenderlo.
   *
   * La salida no es enseñarle el calendario al bot, es la que usan los centros
   * de verdad: a un trasplante no se llega por WhatsApp, se llega por una
   * valoración. Así que estos tratamientos se pueden NOMBRAR —el bot cuenta que
   * existen— pero no agendar: se le agenda la valoración y el centro se entera
   * de que esa persona viene por un trasplante.
   *
   * Son trozos de nombre, no identificadores, y se comparan sin tildes: así el
   * día que añadan «Trasplante de barba» queda cubierto sin tocar nada. Se
   * cambia en Vercel.
   */
  BOT_TRATAMIENTOS_SOLO_VALORACION: z.string().default('trasplante,injerto,implante'),
  /**
   * Qué motor atiende el asistente del panel: el nuevo o el de antes.
   *
   * El asistente del panel pasa a usar el MISMO cerebro que el bot de WhatsApp
   * —un motor, dos listas de herramientas y dos prompts—. El motor viejo no se
   * borra todavía: se queda detrás de esta variable para que, si algo no cuadra
   * con una paciente delante, se vuelva atrás cambiando un valor en Vercel y sin
   * esperar un despliegue.
   *
   * Cualquier valor distinto de «viejo» usa el nuevo, que es el que debe quedar.
   * Esta variable y el motor viejo se borran cuando el centro confirme que el
   * nuevo va fino: dos caminos vivos para lo mismo es justo la deuda de la que
   * venimos.
   */
  ASISTENTE_MOTOR: z.enum(['nuevo', 'viejo']).default('nuevo'),
  /**
   * El interruptor del modo IA. Apagado por defecto A PROPÓSITO: enciende
   * gasto y manda a un tercero lo que la gente escriba en el chat, así que se
   * prende a mano cuando el centro lo decida, no por instalar el código.
   */
  AI_AGENT_ENABLED: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  /** Tope de llamadas al modelo por día, para toda la clínica. 0 = sin tope. */
  AI_TOPE_DIARIO: z.coerce.number().int().min(0).default(300),
  /** Tope de llamadas al modelo por mes, para toda la clínica. 0 = sin tope. */
  AI_TOPE_MENSUAL: z.coerce.number().int().min(0).default(5000),

  // Google Calendar -------------------------------------------------------
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().optional(),
  /** Se obtiene una sola vez con el flujo OAuth de /api/integrations/google. */
  GOOGLE_REFRESH_TOKEN: z.string().optional(),
  GOOGLE_CALENDAR_ID: z.string().default('primary'),

  // WhatsApp Cloud API ----------------------------------------------------
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  /**
   * La cuenta de WhatsApp (WABA) donde están los números (26/12). Opcional: sin
   * ella, el panel la saca del propio token para listar los números.
   */
  WHATSAPP_BUSINESS_ACCOUNT_ID: z.string().optional(),
  /*
   * v26.0, y no la v21.0 que había, por dos motivos que apuntan al mismo sitio.
   *
   * El primero es que los webhooks que Meta nos manda están en v26.0 —se ve en
   * el panel, campo por campo— y hablarle en v21.0 mientras nos habla en v26.0
   * es pedir una incoherencia; Meta lo avisa en su propia pantalla.
   *
   * El segundo es concreto: el campo `recipient`, que es con el que se le
   * contesta a un paciente del que Meta no nos da el teléfono, es nuevo. Una
   * versión de hace dos años es el peor sitio donde probar si existe.
   */
  WHATSAPP_API_VERSION: z.string().default('v26.0'),
  /** Plantilla aprobada en Meta para confirmar la cita. */
  WHATSAPP_TEMPLATE_CONFIRMATION: z.string().optional(),
  WHATSAPP_TEMPLATE_REMINDER: z.string().optional(),
  /*
   * La plantilla del aviso de cita reprogramada.
   *
   * Es la que más falta hace de las tres, aunque parezca la menos importante:
   * una cita se mueve días después de que el paciente escribiera, así que la
   * ventana de 24 horas de Meta nunca está abierta y sin plantilla el aviso no
   * sale. Sin ella el sistema sigue intentando el texto libre, que es lo que
   * hacía antes y lo que fallaba en silencio.
   */
  WHATSAPP_TEMPLATE_RESCHEDULE: z.string().optional(),
  /**
   * La plantilla del «canceló su cita, ¿la reagendamos?», a los siete días.
   *
   * ES LA ÚNICA QUE APAGA SU AVISO CUANDO FALTA, y conviene saber por qué.
   *
   * Las otras tres caen al texto libre cuando no están puestas: a veces el
   * paciente acaba de escribir y la ventana de 24 horas de Meta está abierta,
   * así que el respaldo algo salva. Este mensaje sale SIEMPRE a los siete días
   * de que alguien cancelara, o sea siempre fuera de la ventana: el texto
   * libre lo rechaza Meta el 100 % de las veces y lo único que conseguiría es
   * un error en el registro cada mañana.
   *
   * Así que mientras esta variable esté vacía, el aviso no se manda y esos
   * pacientes salen en el panel, en «cancelaron y no han vuelto», para que
   * recepción los llame. Eso funciona sin depender de que Meta apruebe nada.
   *
   * La plantilla lleva DOS huecos, en este orden: el nombre de pila y el
   * tratamiento que tenía. Nada de fechas: a la semana, la fecha vieja no le
   * dice nada a nadie.
   */
  WHATSAPP_TEMPLATE_REENGANCHE: z.string().optional(),
  /**
   * Los WhatsApp del EQUIPO a los que el bot pide ayuda cuando no sabe qué
   * contestar, cuando algo falla o cuando el caso es grave. Separados por
   * comas, con o sin el 57. El equipo contesta respondiendo al aviso y el bot
   * se lo pasa al paciente (ver `bot/equipo.ts`).
   *
   * OJO: lo que escriban estos números al bot se toma como respuesta del
   * equipo, no como un paciente. Para probar el bot como paciente hay que
   * usar otro número.
   */
  // PENDIENTE: los números del equipo de Clinilaser. Vacío: el bot no avisa a nadie.
  BOT_NUMEROS_DEL_EQUIPO: z.string().default(''),
  /**
   * La plantilla aprobada en Meta para el aviso al equipo. Hace falta porque
   * WhatsApp solo deja escribir texto libre a quien escribió en las últimas
   * 24 horas; fuera de esa ventana, sin plantilla el aviso no sale. Lleva UN
   * hueco: el resumen del caso. Sin plantilla se intenta con texto libre.
   */
  WHATSAPP_TEMPLATE_AVISO_EQUIPO: z.string().optional(),
  /**
   * El WhatsApp de la DOCTORA. Desde ese número puede cerrar su agenda de un
   * día escribiéndole al bot («cierra el sábado 17, voy de viaje»): las citas
   * de ese día que solo hace ella se marcan para mover y a cada paciente se le
   * pide escoger otro día (ver `bot/doctora.ts`). Y cuando uno de esos
   * pacientes se molesta o pide hablar con alguien, el aviso le llega SOLO a
   * ella. Vacío apaga las dos cosas.
   *
   * PENDIENTE: el número del especialista de Clinilaser. Los números de
   * `BOT_NUMEROS_DEL_EQUIPO` también cierran, abren, ven y agendan (ver
   * `puedeManejarLaAgenda` en `bot/equipo.ts`); los avisos que son solo para
   * el especialista le llegan solo a este número.
   */
  BOT_NUMERO_DE_LA_DOCTORA: z.string().default(''),
  /**
   * Desde qué hora atiende el ESPECIALISTA de lunes a viernes: los servicios
   * con médico se agendan desde aquí; lo demás, desde que abre el centro. El
   * sábado, todo el día. PENDIENTE: preguntarle a Clinilaser si tiene una regla
   * así. Vacío apaga la regla.
   */
  /**
   * QUIÉN ATIENDE CADA SERVICIO (ver `lib/quienAtiende.ts`). Trozos del nombre
   * del servicio, separados por comas y sin tildes: «mesoterapia,prp». Lo que
   * no esté en ninguna lista lo atiende el especialista, que es el lado seguro.
   * PENDIENTE: pedírselas a Clinilaser. Vacías: todo lo atiende el especialista.
   */
  SERVICIOS_DE_AUXILIAR: z.string().default(''),
  SERVICIOS_DE_ENFERMERIA: z.string().default(''),
  /**
   * Un día de la semana (0 = domingo … 6 = sábado) en que SOLO se agendan
   * cirugías de trasplante. Vacío: ningún día tiene esa regla.
   */
  DIA_SOLO_DE_TRASPLANTES: z
    .string()
    .regex(/^[0-6]?$/, 'Un número de 0 (domingo) a 6 (sábado), o vacío')
    .default(''),
  /** `true`: el día que hay una cirugía de trasplante no se agenda ninguna otra cita. */
  TRASPLANTE_OCUPA_EL_DIA: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  /** `true`: la cirugía de trasplante solo se agenda sábado o domingo. */
  TRASPLANTES_SOLO_FIN_DE_SEMANA: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * Hasta qué día después del trasplante el control lo hace la auxiliar (y no
   * el especialista). 0: todos los controles los hace el especialista.
   */
  CONTROL_TRASPLANTE_AUXILIAR_HASTA_DIA: z.coerce.number().int().min(0).max(60).default(0),
  AGENDA_DOCTORA_DESDE: z
    .string()
    .regex(/^(\d{2}:\d{2})?$/, 'Formato HH:MM, por ejemplo 17:00')
    .default(''),
  /**
   * Los correos que ven «Calidad del bot» en el panel (`/admin/calidad`):
   * los chats donde algo pudo salir mal, para revisarlos y corregir el bot.
   * Es del dueño del sistema, NO de la clínica: con cualquier otro usuario la
   * entrada no sale en el menú y la página y su API responden «no existe».
   * Separados por comas. Vacío: nadie la ve.
   */
  SOPORTE_EMAILS: z.string().default(''),
  /**
   * La plantilla aprobada en Meta para pedirle al paciente que escoja otro día
   * porque la doctora cerró el suyo. TRES huecos: {{1}} el nombre, {{2}} el
   * tratamiento y {{3}} la fecha de la cita. Sin ella solo se intenta texto
   * libre, que Meta solo entrega si el paciente escribió en las últimas 24 h.
   */
  WHATSAPP_TEMPLATE_CITA_POR_MOVER: z.string().optional(),
  /**
   * La plantilla para avisarle al paciente que su cita cae en día FESTIVO y
   * que escoja otro (31/10). TRES huecos: {{1}} el nombre, {{2}} el
   * tratamiento y {{3}} la fecha. Sin ella solo se le escribe a quien habló en
   * las últimas 24 h, y si la cita es en dos días se le pasa al equipo.
   */
  WHATSAPP_TEMPLATE_CITA_FESTIVO: z.string().optional(),
  /**
   * La plantilla para pasarle al paciente lo que contestó el EQUIPO cuando él
   * no ha escrito en las últimas 24 h (1/11). DOS huecos: {{1}} el nombre y
   * {{2}} el mensaje, en una línea. Sin ella, fuera de esas 24 h no se le
   * puede mandar nada y al equipo se le dice por qué.
   */
  WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO: z.string().optional(),
  /**
   * La plantilla para pedirle al paciente que confirme si viene, para
   * cualquier fecha (el recordatorio dice «tu cita de mañana» y solo sirve el
   * día antes). TRES huecos: {{1}} nombre, {{2}} tratamiento, {{3}} fecha. La
   * usa el botón de WhatsApp de la agenda; sin ella, ese botón manda el
   * recordatorio si la cita es mañana y la confirmación si es otro día.
   */
  WHATSAPP_TEMPLATE_CONFIRMAR_ASISTENCIA: z.string().optional(),
  /**
   * LA VALORACIÓN VIRTUAL (13/11): la plantilla con las instrucciones de las
   * fotos que recibe quien la agenda, en lugar de la confirmación de siempre
   * (que dice «lo esperamos en la sede»). DOS huecos: {{1}} la fecha y {{2}}
   * el WhatsApp de la doctora. Sin ella el texto sale suelto, y Meta solo lo
   * entrega si el paciente escribió en las últimas 24 h.
   */
  WHATSAPP_TEMPLATE_VALORACION_VIRTUAL: z.string().optional(),
  /**
   * LA CITA VIRTUAL POR GOOGLE MEET (23/12). TRES huecos: {{1}} el nombre,
   * {{2}} la fecha y hora y {{3}} el enlace de Meet. Sale al confirmarla y la
   * víspera. En Meta: «cita_virtual».
   */
  WHATSAPP_TEMPLATE_CITA_VIRTUAL: z.string().optional(),
  /**
   * EL PAGO DE LA VALORACIÓN ANTES DE LA CITA (23/12). TRES huecos: {{1}} el
   * nombre, {{2}} la fecha y hora y {{3}} el valor. Pide responder para recibir
   * las cuentas y mandar el comprobante. En Meta: «valoracion_pago».
   */
  WHATSAPP_TEMPLATE_VALORACION_PAGO: z.string().optional(),
  /**
   * EL RECORDATORIO DE SALDO PENDIENTE (23/12), desde «Por cobrar». TRES
   * huecos: {{1}} el nombre, {{2}} el saldo y {{3}} de qué es. En Meta:
   * «saldo_pendiente».
   */
  WHATSAPP_TEMPLATE_SALDO_PENDIENTE: z.string().optional(),
  /**
   * EL CORREO DEL CENTRO, para mandar la factura en PDF (5/11). Se manda con
   * Resend (resend.com): la clave de su API y el remitente, que tiene que ser
   * de un dominio verificado allá («Clinilaser <facturas@dominio-de-la-clinica.com>»).
   * Sin las dos, el botón «Enviar por correo» dice que falta configurarlo y no
   * intenta nada. `CORREO_RESPONDER_A` es a dónde llegan las respuestas del
   * paciente; si no está, al correo del membrete.
   */
  RESEND_API_KEY: z.string().optional(),
  CORREO_REMITENTE: z.string().optional(),
  CORREO_RESPONDER_A: z.string().optional(),
  /**
   * A los cuántos días de la cancelación se avisa. Siete por defecto.
   *
   * Es variable y no una constante porque es la clase de número que el centro
   * cambia de opinión sobre: a los tres días suena encima, a los quince ya se
   * fueron a otro lado. Se cambia en Vercel sin tocar el código.
   */
  /**
   * El mensaje que sale detrás de la confirmación de la PRIMERA valoración de
   * alguien (ver `AVISO_VALORACION_PRIMERA_VEZ` en `bot/herramientas.ts`).
   * «\n» es un salto de línea. Vacío: no sale ningún aviso.
   */
  AVISO_VALORACION_PRIMERA_VEZ: z.string().default(''),
  REENGANCHE_DIAS: z.coerce.number().int().min(1).max(60).default(7),
  /**
   * ¿Las tres plantillas de cita ya tienen el BOTÓN de URL dinámica en Meta?
   *
   * POR QUÉ ESTO ES UNA VARIABLE Y NO UNA DECISIÓN DEL CÓDIGO.
   *
   * El texto libre de respaldo termina con `PUBLIC_WEB_URL/cita/<manageToken>`,
   * que es el único sitio donde el paciente CONFIRMA o CANCELA con un clic y el
   * panel se entera solo. Las plantillas aprobadas no llevaban ese enlace: solo
   * nombre, tratamiento y fecha. Así que en cuanto los avisos empezaron a salir
   * por plantilla, el paciente recibía el aviso y se quedaba sin forma de
   * contestarlo, y el estado de la cita había que ponerlo a mano.
   *
   * El arreglo vive en Meta: a cada plantilla se le añade un botón de URL
   * dinámica con base `https://clinilaser.vercel.app/cita/{{1}}`, y el envío
   * pasa el `manageToken` como ese `{{1}}`. El problema es que las dos mitades
   * del arreglo NO PUEDEN CAMBIAR A LA VEZ, y Meta no perdona el desajuste en
   * ninguno de los dos sentidos: si la plantilla tiene botón y el envío no manda
   * su parámetro, rechaza la llamada por número de parámetros; si el envío manda
   * el parámetro y la plantilla todavía no tiene botón, también la rechaza. Y
   * encima la edición en Meta no se puede ni intentar mientras la plantilla esté
   * «En revisión»: el formulario entero sale de solo lectura.
   *
   * De ahí el interruptor. Apagado —lo de siempre, y el valor por defecto— el
   * envío sale exactamente igual que antes de existir esta variable, byte por
   * byte. Encendido, añade el componente del botón. Así el despliegue del código
   * y la edición de las plantillas en Meta son dos momentos distintos: primero
   * se despliega esto con el interruptor apagado y no cambia nada, después se
   * añaden los botones en Meta cuando los apruebe, y solo entonces se enciende
   * la variable en Vercel.
   *
   * Mismo patrón que `AI_AGENT_ENABLED`: solo la cadena «true» lo enciende,
   * cualquier otra cosa —incluida la variable sin poner— lo deja apagado, que es
   * el lado seguro. Se lee con `Boolean(env.WHATSAPP_TEMPLATES_CON_BOTON)`.
   *
   * OJO: es un interruptor para las TRES plantillas a la vez. Si Meta aprueba
   * una y rechaza otra, encenderlo rompe la que se quedó sin botón; en ese caso
   * hay que esperar a tener las tres con botón antes de encenderlo.
   */
  /** El saludo de la primera vez en la línea de la doctora (ver `bot/bienvenida.ts`). Con «false» no sale. */
  BOT_SALUDO_DE_BIENVENIDA: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  WHATSAPP_TEMPLATES_CON_BOTON: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * La contraseña que se escribe DOS veces: aquí y en el panel de Meta al dar
   * de alta el webhook. Meta la repite en la primera llamada y la ruta solo
   * contesta el reto si coincide. No la elige Meta: la inventamos nosotros.
   */
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  /**
   * El «secreto de la aplicación» del panel de Meta. Con él se comprueba que
   * cada mensaje entrante viene de verdad de Meta y no de alguien que descubrió
   * la URL del webhook —que es pública y no lleva sesión—.
   *
   * Sin esta variable la ruta NO acepta mensajes, a propósito: un webhook
   * abierto deja que cualquiera invente un paciente, y en cuanto el bot
   * conteste se convierte en una forma de hacer que la clínica le mande
   * WhatsApps a números ajenos, con su gasto y su reputación de por medio.
   */
  WHATSAPP_APP_SECRET: z.string().optional(),

  /**
   * LA APP DE SOLVENTRA, para conectar el WhatsApp de un médico SIN quitárselo
   * del celular (coexistencia, 26/12).
   *
   * Meta solo deja hacer esa conexión desde la app de un «proveedor de
   * tecnología», y la de Clinilaser no lo es: lo es «Solventra Panel». Así que
   * el botón de Configuración › Médicos abre el registro de Meta con la app de
   * Solventra, y lo que llega de ese número viene firmado con SU secreto.
   *
   * Las tres hacen falta para que aparezca el botón; sin ellas, todo sigue
   * como antes. El identificador de la app y el de la configuración no son
   * secretos (el navegador los ve); el secreto sí, y nunca sale del servidor.
   */
  WHATSAPP_PROVEEDOR_APP_ID: z.string().optional(),
  WHATSAPP_PROVEEDOR_APP_SECRET: z.string().optional(),
  /** La configuración de «Inicio de sesión con Facebook para empresas» de tipo registro insertado de WhatsApp. */
  WHATSAPP_PROVEEDOR_CONFIG_ID: z.string().optional(),

  // Instagram -------------------------------------------------------------
  INSTAGRAM_APP_ID: z.string().optional(),
  INSTAGRAM_APP_SECRET: z.string().optional(),
  INSTAGRAM_REDIRECT_URI: z.string().optional(),
  /**
   * Token de larga duración inicial. Solo se usa la primera vez: a partir de
   * ahí el valor vigente vive en la tabla `integration_tokens` y se renueva
   * solo mediante el cron de refresco.
   */
  INSTAGRAM_ACCESS_TOKEN: z.string().optional(),
  INSTAGRAM_USERNAME: z.string().default('clinilaser_capilarpasto'),
  INSTAGRAM_API_VERSION: z.string().default('v21.0'),

  // Tareas programadas ----------------------------------------------------
  /** Renueva el token de Instagram. Por defecto: todos los días a las 3:15 am. */

  /** Sincroniza las publicaciones. Por defecto: cada hora. */

  /** Recordatorios de cita por WhatsApp. Por defecto: cada día a las 9:00 am. */
});

type Env = z.infer<typeof schema>;

let comprobadas: Env | null = null;

/**
 * Lee y valida el entorno la PRIMERA vez que alguien pide una variable.
 *
 * Antes esto se ejecutaba al importar el módulo, y eso rompía el build: al
 * compilar, Next importa cada ruta para inspeccionarla, sin ejecutar ningún
 * manejador. Con la validación en la importación, compilar exigía tener las
 * credenciales de producción a mano —y un despliegue de vista previa sin
 * variables ni siquiera llegaba a construirse.
 *
 * Aplazándola, compilar no necesita secretos y atender una petición sí. Que
 * es como debe ser: son dos momentos distintos.
 */
function cargar(): Env {
  if (comprobadas) return comprobadas;

  const parsed = schema.safeParse(process.env);

  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `  · ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    // Nada de process.exit: aquí corremos dentro de una función de Vercel y
    // matar el proceso deja al cliente sin respuesta. Un throw sube al
    // manejador de errores, que responde 500 con el detalle en desarrollo.
    throw new Error(`Variables de entorno inválidas:\n${detail}`);
  }

  comprobadas = parsed.data;
  return comprobadas;
}

/**
 * Se usa igual que antes —`env.DATABASE_URL`—, pero detrás hay un proxy que
 * dispara la comprobación en el primer acceso. Así ningún archivo tuvo que
 * cambiar su forma de leer el entorno.
 */
export const env = new Proxy({} as Env, {
  get: (_objetivo, propiedad: string) => cargar()[propiedad as keyof Env],
  has: (_objetivo, propiedad: string) => propiedad in cargar(),
  ownKeys: () => Reflect.ownKeys(cargar()),
  getOwnPropertyDescriptor: (_objetivo, propiedad: string) => ({
    value: cargar()[propiedad as keyof Env],
    enumerable: true,
    configurable: true,
  }),
});

/**
 * Estas tres se leen de `process.env` directo y no del esquema, a propósito:
 * si pasaran por `env` se evaluarían al importar el módulo y volveríamos a
 * exigir el entorno completo en tiempo de compilación, que es justo lo que
 * este archivo acaba de dejar de hacer.
 */
export const isProd = process.env.NODE_ENV === 'production';

/** ¿Están completas las credenciales de Google Calendar? */
export const googleConfigured = Boolean(
  process.env.GOOGLE_CLIENT_ID &&
  process.env.GOOGLE_CLIENT_SECRET &&
  process.env.GOOGLE_REDIRECT_URI,
);

/** ¿Está configurada la WhatsApp Cloud API para envíos automáticos? */
export const whatsappConfigured = Boolean(
  process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_ACCESS_TOKEN,
);

/** ¿Hay credenciales de Instagram para sincronizar el feed? */
export const instagramConfigured = Boolean(
  process.env.INSTAGRAM_APP_ID && process.env.INSTAGRAM_APP_SECRET,
);
