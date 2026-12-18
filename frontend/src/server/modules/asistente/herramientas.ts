import { z } from 'zod';
import type { Herramienta } from './tipos';
import { hoyEnLaClinica } from './lenguaje';

/**
 * Lo que el asistente puede hacer en Clinilaser.
 *
 * Una herramienta por acción, con su esquema de parámetros. La lista viaja al
 * modelo tal cual: lo que no está aquí, el asistente no lo puede hacer, y esa
 * es justamente la idea. Añadir una capacidad es añadir una entrada; no hay
 * forma de que el modelo se invente una.
 *
 * Las descripciones están escritas para el modelo, no para la pantalla: dicen
 * CUÁNDO usar cada una, porque elegir mal la herramienta es el error que más
 * se repite cuando hay varias parecidas.
 */

const texto = (descripcion: string) => ({ type: 'string', description: descripcion });

/**
 * Una fecha. Se le PIDE en YYYY-MM-DD, pero NO se le exige con un patrón.
 *
 * Aquí había un `pattern` con la expresión regular, y era un fallo serio: Groq
 * valida los argumentos del modelo contra este esquema y, cuando no encajan,
 * **rechaza la petición entera con un 400 `tool_use_failed`**. No devuelve una
 * llamada mal hecha que podamos arreglar: devuelve un error. Así que un modelo
 * que contestaba «9» en vez de «2026-10-09» tumbaba la respuesta completa y en
 * el chat salía «La IA no está disponible» — pareciendo una caída del
 * proveedor cuando lo único que pasaba era que no acertó el formato.
 *
 * Sin el patrón, esa fecha llega hasta nosotros y `enderezar` la traduce, que
 * es exactamente para lo que existe: entiende «mañana», «el 9», «el viernes».
 * La validación estricta sigue entera del lado nuestro, en el esquema de zod.
 */
const fecha = (descripcion: string) => ({
  type: 'string',
  description: `${descripcion} Preferiblemente en formato YYYY-MM-DD, pero si no lo sabes escríbela como te la dijeron («mañana», «el 9», «el viernes») y el sistema la traduce.`,
});

const claveFecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha debe ir como YYYY-MM-DD');
const hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'La hora debe ir como HH:MM');

/** Las pantallas a las que se puede llevar a alguien. */
export const PANTALLAS = {
  inicio: '/admin',
  citas: '/admin/citas',
  pacientes: '/admin/pacientes',
  'control-pacientes': '/admin/control-pacientes',
  facturacion: '/admin/facturacion',
  'por-cobrar': '/admin/por-cobrar',
  caja: '/admin/caja',
  inventario: '/admin/inventario',
  consentimientos: '/admin/consentimientos',
  fotos: '/admin/fotos',
  tratamientos: '/admin/tratamientos',
  /*
   * «Mensajes» ya no es una pantalla propia: es la pestaña «Web» de WhatsApp. De
   * esta tabla el servidor solo usa las CLAVES —para validar lo que pide el
   * modelo—, pero la dirección se actualiza igual: es la misma lista que la del
   * navegador (`src/lib/accionDelAsistente.ts`), que sí navega con ella, y dos
   * listas que dicen cosas distintas acaban divergiendo de verdad.
   */
  mensajes: '/admin/whatsapp?bandeja=web',
  whatsapp: '/admin/whatsapp',
  sitio: '/admin/sitio',
} as const;

export type Pantalla = keyof typeof PANTALLAS;

export const HERRAMIENTAS: Herramienta[] = [
  /* ---------------------------------------------------------------- *
   * Moverse y buscar. Nada de esto cambia un dato.
   * ---------------------------------------------------------------- */
  {
    name: 'navegar',
    description:
      'Lleva a la persona a una pantalla del panel. Úsala cuando pida ver una sección completa ' +
      '(«llévame a caja», «abre inventario», «quiero ver las citas»). Si pide algo concreto de ' +
      'esa sección, prefiere una herramienta de búsqueda.',
    riesgo: 'navegar',
    parameters: {
      type: 'object',
      properties: {
        pantalla: {
          type: 'string',
          enum: Object.keys(PANTALLAS),
          description: 'La sección del panel.',
        },
      },
      required: ['pantalla'],
    },
    esquema: z.object({
      pantalla: z.enum(Object.keys(PANTALLAS) as [Pantalla, ...Pantalla[]]),
    }),
  },
  {
    name: 'buscar_paciente',
    description:
      'Busca un paciente por nombre, documento o teléfono y abre su ficha. Úsala siempre que ' +
      'mencionen a una persona por su nombre y quieran verla, antes de cualquier otra acción ' +
      'sobre ese paciente.',
    riesgo: 'navegar',
    parameters: {
      type: 'object',
      properties: { q: texto('El nombre, documento o teléfono tal como lo dijo la persona.') },
      required: ['q'],
    },
    esquema: z.object({ q: z.string().trim().min(2).max(120) }),
  },
  {
    name: 'buscar_factura',
    description:
      'Busca una factura por número de documento o por el nombre del cliente y la abre. ' +
      'Úsala para «abre la factura de ivonne» o «busca la CL-0042».',
    riesgo: 'navegar',
    parameters: {
      type: 'object',
      properties: { q: texto('El número de factura o el nombre del cliente.') },
      required: ['q'],
    },
    esquema: z.object({ q: z.string().trim().min(2).max(120) }),
  },
  {
    name: 'consultar_agenda',
    description:
      'Muestra las citas de un día. Úsala para «qué hay mañana», «cómo está la agenda del ' +
      'viernes». Si no dicen qué día, usa el de hoy.',
    riesgo: 'navegar',
    parameters: {
      type: 'object',
      properties: { fecha: fecha('El día que quieren ver.') },
      required: ['fecha'],
    },
    esquema: z.object({ fecha: claveFecha }),
  },
  {
    name: 'consultar_caja',
    description:
      'Muestra el resumen de caja de un periodo: cuánto se facturó, cuánto se cobró y por qué ' +
      'medio de pago. Úsala para «cuánto entró hoy», «cómo vamos este mes».',
    riesgo: 'navegar',
    parameters: {
      type: 'object',
      properties: {
        periodo: {
          type: 'string',
          enum: ['dia', 'semana', 'mes'],
          description: 'El tramo de tiempo.',
        },
        fecha: fecha('Un día dentro del periodo. Si no lo dicen, usa el de hoy.'),
      },
      required: ['periodo', 'fecha'],
    },
    esquema: z.object({
      periodo: z.enum(['dia', 'semana', 'mes']),
      fecha: claveFecha,
    }),
  },
  {
    name: 'consultar_por_cobrar',
    description:
      'Muestra quién debe y cuánto. Úsala para «quién me debe», «cuánto falta por cobrar», o ' +
      'con un nombre para mirar la deuda de alguien en concreto.',
    riesgo: 'navegar',
    parameters: {
      type: 'object',
      properties: { q: texto('Opcional: el nombre de un cliente, si preguntan por uno solo.') },
    },
    esquema: z.object({ q: z.string().trim().min(2).max(120).optional() }),
  },
  {
    name: 'consultar_inventario',
    description:
      'Consulta el inventario. Sin filtros muestra todo; con `soloBajos` muestra lo que hay que ' +
      'pedir; con `q` busca un producto concreto. Úsala para «qué hay que comprar», «cuántos ' +
      'kapilsan quedan».',
    riesgo: 'navegar',
    parameters: {
      type: 'object',
      properties: {
        q: texto('Opcional: el nombre del producto.'),
        soloBajos: {
          type: 'boolean',
          description: 'true para ver solo lo que está por debajo del mínimo.',
        },
      },
    },
    esquema: z.object({
      q: z.string().trim().min(2).max(120).optional(),
      soloBajos: z.boolean().optional(),
    }),
  },

  /* ---------------------------------------------------------------- *
   * Rellenar un formulario. El asistente redacta, la persona guarda.
   * ---------------------------------------------------------------- */
  {
    name: 'nueva_factura',
    description:
      'Abre el formulario de factura nueva con los datos que ya se sepan. NO la emite: la ' +
      'persona revisa y guarda. Úsala para «hazle una factura a maría por una limpieza facial ' +
      'de 64 mil».',
    riesgo: 'rellenar',
    roles: ['ADMIN', 'PROFESIONAL', 'RECEPCION'],
    parameters: {
      type: 'object',
      properties: {
        cliente: texto('Nombre del paciente o cliente, si lo dijeron.'),
        concepto: texto('Qué se le está cobrando, en pocas palabras.'),
        valor: { type: 'number', description: 'El valor en pesos, sin puntos ni símbolos.' },
      },
    },
    esquema: z.object({
      cliente: z.string().trim().max(160).optional(),
      concepto: z.string().trim().max(200).optional(),
      valor: z.number().int().min(0).max(100_000_000).optional(),
    }),
  },
  {
    name: 'nueva_cita',
    description:
      'Abre el formulario de cita nueva con lo que se sepa. NO la agenda: la persona confirma ' +
      'el horario disponible y guarda. Úsala para «agéndame a juan el martes a las 10». ' +
      'IMPORTANTE: llámala EN CUANTO sepas de quién es la cita, aunque todavía no te hayan ' +
      'dicho el día ni la hora. NO preguntes primero por la fecha. Al llamarla, el sistema ' +
      'busca a esa persona entre los pacientes del centro y, si hay varias que se llaman ' +
      'parecido, le enseña la lista para que elijan a cuál; eso tiene que pasar ANTES de ' +
      'hablar de horarios, porque la fecha se cambia en un segundo y el paciente equivocado no.',
    riesgo: 'rellenar',
    parameters: {
      type: 'object',
      properties: {
        paciente: texto('Nombre del paciente.'),
        fecha: fecha('El día de la cita.'),
        hora: { type: 'string', description: 'La hora en formato HH:MM, 24 horas.' },
        motivo: texto('El motivo o el tratamiento, si lo dijeron.'),
      },
    },
    esquema: z.object({
      paciente: z.string().trim().max(160).optional(),
      fecha: claveFecha.optional(),
      hora: hora.optional(),
      motivo: z.string().trim().max(200).optional(),
    }),
  },
  {
    name: 'nuevo_paciente',
    description:
      'Abre el formulario de paciente nuevo con los datos que hayan dicho. NO lo crea.',
    riesgo: 'rellenar',
    parameters: {
      type: 'object',
      properties: {
        nombre: texto('Nombre completo.'),
        documento: texto('Número de documento.'),
        telefono: texto('Teléfono de contacto.'),
      },
    },
    esquema: z.object({
      nombre: z.string().trim().max(160).optional(),
      documento: z.string().trim().max(40).optional(),
      telefono: z.string().trim().max(40).optional(),
    }),
  },
  {
    name: 'registrar_abono',
    description:
      'Abre el formulario de abono sobre una factura, con el valor puesto. NO lo registra: lo ' +
      'confirma la persona, que es quien tiene la plata en la mano.',
    riesgo: 'rellenar',
    roles: ['ADMIN', 'PROFESIONAL', 'RECEPCION'],
    parameters: {
      type: 'object',
      properties: {
        factura: texto('El número de factura o el nombre del cliente.'),
        valor: { type: 'number', description: 'Cuánto abona, en pesos.' },
        metodo: {
          type: 'string',
          enum: ['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'OTRO'],
          description: 'Con qué paga, si lo dijeron.',
        },
      },
      required: ['factura'],
    },
    esquema: z.object({
      factura: z.string().trim().min(1).max(120),
      valor: z.number().int().min(0).max(100_000_000).optional(),
      metodo: z.enum(['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'OTRO']).optional(),
    }),
  },

  /* ---------------------------------------------------------------- *
   * Escribir de verdad. Siempre con confirmación.
   * ---------------------------------------------------------------- */
  {
    name: 'movimiento_inventario',
    description:
      'Registra una entrada o una salida de un producto. Úsala para «entraron 5 kapilsan», ' +
      '«saqué 2 minoxidil para un paciente». La cantidad va siempre positiva; el sentido lo ' +
      'da el tipo.',
    riesgo: 'escribir',
    parameters: {
      type: 'object',
      properties: {
        producto: texto('El nombre del producto tal como lo dijeron.'),
        tipo: { type: 'string', enum: ['ENTRADA', 'SALIDA'], description: 'Si entra o sale.' },
        cantidad: { type: 'integer', description: 'Cuántas unidades, siempre en positivo.' },
        motivo: {
          type: 'string',
          /*
           * `USO_EN_PACIENTE` NO está, aunque exista en el inventario: ese
           * motivo exige decir a QUÉ paciente se le aplicó, y el asistente no
           * lo pregunta. Ofrecerlo era garantizar el rechazo justo en el caso
           * más común —«saqué 2 minoxidil para un paciente»—, que es el ejemplo
           * de esta misma herramienta. Desde el chat la salida queda como
           * «OTRO»; quien necesite dejar escrito el paciente lo hace desde
           * inventario, que sí lo pide.
           */
          enum: ['COMPRA', 'DEVOLUCION', 'VENCIMIENTO', 'DANO', 'OTRO'],
          description: 'Por qué se mueve.',
        },
      },
      required: ['producto', 'tipo', 'cantidad'],
    },
    esquema: z.object({
      producto: z.string().trim().min(2).max(160),
      tipo: z.enum(['ENTRADA', 'SALIDA']),
      cantidad: z.number().int().min(1).max(10_000),
      motivo: z.enum(['COMPRA', 'DEVOLUCION', 'VENCIMIENTO', 'DANO', 'OTRO']).optional(),
    }),
    confirmacion: (p) =>
      `${p.tipo === 'SALIDA' ? 'Sacar' : 'Ingresar'} ${p.cantidad} de «${p.producto}».`,
  },
  /*
   * Aquí iría `cambiar_estado_cita` —confirmar, marcar atendida, cancelar— y
   * NO está a propósito.
   *
   * Para ejecutarla hay que resolver primero de qué cita habla la frase, y con
   * dos pacientes que se llaman parecido o dos citas el mismo día eso se
   * equivoca. Una cita cancelada por error es un paciente que llega a una
   * puerta cerrada. Mientras no exista una forma de que la persona elija la
   * cita exacta antes de confirmar, el asistente la lleva a la agenda y la
   * cambia ella, que son dos clics.
   *
   * Una herramienta que el modelo puede pedir pero nada sabe ejecutar es peor
   * que no tenerla: el chat promete y no cumple.
   */
];

/** Para buscar una herramienta por su nombre sin recorrer la lista cada vez. */
export const POR_NOMBRE = new Map(HERRAMIENTAS.map((h) => [h.name, h]));

/**
 * Las herramientas que puede usar un rol.
 *
 * Esto NO es la seguridad: la seguridad son los `requireRole` de cada ruta,
 * que siguen ahí. Esto evita que el modelo le proponga a recepción una acción
 * que le va a rebotar, que para quien la pide se ve como que el asistente no
 * sirve.
 */
export function herramientasDe(rol: string): Herramienta[] {
  return HERRAMIENTAS.filter((h) => !h.roles || h.roles.includes(rol as never));
}

/**
 * Qué decirle a la persona cuando el modelo no dijo nada.
 *
 * Pasa a menudo: el modelo devuelve la acción y deja el texto vacío, y entonces
 * el chat contestaba «Listo.» —lo mismo para las doce acciones—. La persona ve
 * que la pantalla cambió detrás del chat y no sabe a qué ni con qué filtro.
 *
 * Las frases son las mismas que ya decía el intérprete por reglas, para que el
 * chat suene igual lo atienda quien lo atienda.
 */
export function loQueHace(nombre: string, params: Record<string, unknown>): string {
  const dia = (valor: unknown): string => {
    const texto = String(valor ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return '';
    const hoy = hoyEnLaClinica();
    if (texto === hoy) return ' de hoy';
    // Un día de diferencia, contado sobre la fecha sin horas: no hay husos de
    // por medio porque las dos cadenas ya vienen en la zona de la clínica.
    const dias = (Date.parse(`${texto}T00:00:00Z`) - Date.parse(`${hoy}T00:00:00Z`)) / 86_400_000;
    if (dias === 1) return ' de mañana';
    if (dias === -1) return ' de ayer';
    // En palabras, no el ISO crudo: «del 2026-11-15» no lo dice nadie.
    const [anio, mes, dia] = texto.split('-');
    const MESES_LARGOS = [
      'enero',
      'febrero',
      'marzo',
      'abril',
      'mayo',
      'junio',
      'julio',
      'agosto',
      'septiembre',
      'octubre',
      'noviembre',
      'diciembre',
    ];
    const nombre = MESES_LARGOS[Number(mes) - 1];
    if (!nombre) return ` del ${texto}`;
    return ` del ${Number(dia)} de ${nombre}${anio === hoy.slice(0, 4) ? '' : ` de ${anio}`}`;
  };

  switch (nombre) {
    case 'navegar':
      return `Te llevo a ${String(params.pantalla ?? '').replace('-', ' ')}.`;
    case 'buscar_paciente':
      return `Busco a «${String(params.q ?? '')}».`;
    case 'buscar_factura':
      return `Busco la factura de «${String(params.q ?? '')}».`;
    case 'consultar_agenda':
      return `Te muestro la agenda${dia(params.fecha)}.`;
    case 'consultar_caja':
      return `Te muestro el resumen de caja${dia(params.fecha)}.`;
    case 'consultar_por_cobrar':
      return params.q
        ? `Miro lo que debe «${String(params.q)}».`
        : 'Aquí está lo que falta por cobrar.';
    case 'consultar_inventario':
      if (params.soloBajos) return 'Esto es lo que está por debajo del mínimo.';
      return params.q ? `Busco «${String(params.q)}» en el inventario.` : 'Aquí está el inventario.';
    case 'nueva_factura':
      return 'Te dejo lista la factura. Revísala antes de guardar.';
    case 'nueva_cita': {
      /*
       * Dice el día y la hora que entendió, en palabras.
       *
       * Antes solo decía «te abro la cita con lo que entendí», y lo que había
       * entendido solo se veía dentro de una casilla de fecha del formulario,
       * donde la vista pasa de largo. Una cita abierta con el día equivocado se
       * guarda sin que nadie lo note. Si lo dice el chat, se lee.
       */
      // `dia()` ya devuelve « de mañana» / « del 9 de octubre», con su espacio.
      const cuando = `${dia(params.fecha)}${params.hora ? ` a las ${String(params.hora)}` : ''}`;
      if (!cuando) return 'Te abro la cita con lo que entendí. Confirma el horario antes de guardar.';
      return `Te abro la cita${cuando}. Revisa que el día y la hora estén bien antes de guardar.`;
    }
    case 'nuevo_paciente':
      return 'Te abro el formulario de paciente nuevo.';
    case 'registrar_abono':
      return 'Te llevo a la factura para registrar el abono.';
    default:
      return 'Listo.';
  }
}

/** La lista en el formato que espera la API de Groq. */
export function paraElModelo(herramientas: Herramienta[]) {
  return herramientas.map((h) => ({
    type: 'function' as const,
    function: { name: h.name, description: h.description, parameters: h.parameters },
  }));
}
