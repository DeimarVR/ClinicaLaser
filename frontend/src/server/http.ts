import { NextResponse, type NextRequest } from 'next/server';
import { Prisma, type Role } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { z, ZodError, type ZodIssue, type ZodTypeAny } from 'zod';
import { env, isProd } from './config/env';
import { HttpError } from './lib/httpError';
import { createLogger } from './lib/logger';

const log = createLogger('api');

/* -------------------------------------------------------------------------
 * Sesión
 * ---------------------------------------------------------------------- */

export interface AuthPayload {
  sub: string;
  email: string;
  role: Role;
  fullName: string;
}

export function signToken(payload: AuthPayload): string {
  return jwt.sign(payload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN,
  } as jwt.SignOptions);
}

/**
 * Exige una sesión válida y devuelve quién es.
 *
 * Lanza en vez de devolver null a propósito: así una ruta que se olvide de
 * comprobar el resultado falla cerrada, no abierta.
 */
export function requireAuth(req: NextRequest): AuthPayload {
  const header = req.headers.get('authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) throw HttpError.unauthorized('Falta el token de sesión');

  try {
    return jwt.verify(token, env.JWT_SECRET) as AuthPayload;
  } catch {
    throw HttpError.unauthorized('Sesión inválida o expirada');
  }
}

/**
 * Sesión leída del encabezado O de la cookie, solo para servir archivos.
 *
 * Las etiquetas `<img>` no pueden mandar un encabezado Authorization: el
 * navegador pide la imagen por su cuenta. Por eso el login deja además una
 * cookie httpOnly con el mismo token, y solo esta función la acepta.
 *
 * Deliberadamente NO se acepta la cookie en `requireAuth`: si una cookie
 * bastara para escribir, cualquier página ajena podría disparar peticiones
 * que modifiquen datos con la sesión del usuario. Leer una imagen es
 * inofensivo; crear un paciente no.
 */
export function sesionParaArchivos(req: NextRequest): AuthPayload | null {
  const header = req.headers.get('authorization');
  const token = header?.startsWith('Bearer ')
    ? header.slice(7).trim()
    : req.cookies.get('token')?.value;

  if (!token) return null;

  try {
    return jwt.verify(token, env.JWT_SECRET) as AuthPayload;
  } catch {
    return null;
  }
}

/** Exige sesión y además que el rol esté en la lista. */
export function requireRole(req: NextRequest, ...roles: Role[]): AuthPayload {
  const user = requireAuth(req);
  if (!roles.includes(user.role)) {
    throw HttpError.forbidden('Tu rol no tiene permiso para esta acción');
  }
  return user;
}

/* -------------------------------------------------------------------------
 * Entrada
 * ---------------------------------------------------------------------- */

/** Cuerpo JSON validado. Un JSON roto es 400; uno que no cumple, 422. */
export async function body<S extends ZodTypeAny>(
  req: NextRequest,
  schema: S,
): Promise<z.infer<S>> {
  let crudo: unknown;
  try {
    crudo = await req.json();
  } catch {
    throw HttpError.badRequest('El cuerpo de la petición no es JSON válido');
  }
  return schema.parse(crudo) as z.infer<S>;
}

/** Parámetros de consulta validados. */
export function query<S extends ZodTypeAny>(req: NextRequest, schema: S): z.infer<S> {
  const objeto = Object.fromEntries(req.nextUrl.searchParams.entries());
  return schema.parse(objeto) as z.infer<S>;
}

/**
 * Un sí/no que viene en la dirección: `?handled=false`.
 *
 * NO se puede usar `z.coerce.boolean()` para esto. Coerce hace `Boolean(valor)`,
 * y en JavaScript `Boolean('false')` es `true`: cualquier texto que no esté
 * vacío lo es. Así que `?handled=false` pedía justo lo contrario de lo que
 * dice, en silencio y sin dar ningún error.
 *
 * Aquí solo valen las dos palabras, y cualquier otra cosa se rechaza en vez de
 * adivinar.
 */
export const booleanoDeConsulta = z
  .enum(['true', 'false'])
  .transform((texto) => texto === 'true');

/* -------------------------------------------------------------------------
 * Salida
 * ---------------------------------------------------------------------- */

/**
 * Un código corto para marcar UN fallo concreto.
 *
 * Existe por un 500 que no se pudo diagnosticar. En producción esta función
 * contestaba «Ocurrió un error inesperado. Intenta de nuevo.» y nada más: quien
 * atiende no tenía qué decir al avisar, y en el log de Vercel —que son miles de
 * líneas— no había forma de saber CUÁL de todos los errores era el que acababa
 * de ver. Con este código la respuesta y la línea del log dicen lo mismo, así
 * que buscar el código lleva directo al error, con su pila y todo.
 *
 * Corto, en mayúsculas y sin vocales confundibles a propósito: lo normal es que
 * alguien lo lea en voz alta por teléfono o lo copie a mano en un WhatsApp.
 *
 * NO es un identificador de nada ni se guarda en ningún sitio: solo tiene que
 * ser distinto del de al lado para que la búsqueda en el log encuentre una sola
 * línea. Para eso basta el azar, y así no hace falta ni estado ni base.
 */
function nuevoIncidente(): string {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let codigo = '';
  for (let i = 0; i < 6; i += 1) {
    codigo += letras[Math.floor(Math.random() * letras.length)];
  }
  return codigo;
}

/**
 * El `meta` de Prisma, en algo que quepa en una línea de log.
 *
 * Importa porque Vercel corta las líneas largas: el `meta` de un error de Prisma
 * puede traer el error del driver con su pila entera —cientos de líneas— y si se
 * imprime tal cual se lleva por delante justo los campos por los que se puso
 * todo esto, que son el incidente y el código. Lo útil de `meta` son dos o tres
 * palabras: el modelo, la columna, el constraint. Con 300 caracteres sobra.
 */
function metaEnCorto(meta: unknown): string | undefined {
  if (meta === undefined || meta === null) return undefined;
  try {
    return JSON.stringify(meta).slice(0, 300);
  } catch {
    // Con referencias circulares o un BigInt, `stringify` lanza. Mejor algo que nada.
    return String(meta).slice(0, 300);
  }
}

/**
 * Lo que se le dice al mostrador cuando el que falló fue Prisma.
 *
 * Devuelve `null` cuando el error no es de Prisma, para que quien llama siga
 * con el camino genérico.
 *
 * EL CÓDIGO SÍ VIAJA EN LA RESPUESTA; EL MENSAJE CRUDO NO, NUNCA. Esa es toda
 * la regla, y las dos mitades importan por motivos distintos:
 *
 *  · El código («P2022») es lo único que convierte un 500 mudo en algo
 *    arreglable: dice si falta una migración, si la base está saturada o si la
 *    consulta está mal armada. Son tres arreglos completamente distintos y
 *    antes los tres se veían exactamente igual.
 *
 *  · El mensaje crudo de Prisma lleva, según el caso, el valor que chocó, el
 *    nombre del constraint o un trozo de la consulta. Eso puede ser un teléfono
 *    o el nombre de un paciente, y esta respuesta acaba en la pantalla de un
 *    equipo compartido del mostrador. Al log sí va entero: ese es nuestro y es
 *    el sitio donde hace falta.
 */
function respuestaDePrisma(
  err: unknown,
): { estado: number; codigo: string; texto: string; codigoBase?: string } | null {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    /*
     * P2021 (la tabla no existe) y P2022 (la columna no existe) no son fallos
     * de datos: son un despliegue al que le falta una migración. Se dice así,
     * porque «error inesperado» manda a buscar el problema justo donde no está
     * —en lo que escribió el usuario— cuando lo que hay que hacer es correr la
     * migración que falta.
     */
    if (err.code === 'P2021' || err.code === 'P2022') {
      return {
        estado: 500,
        codigo: 'database_error',
        codigoBase: err.code,
        texto:
          'La base de datos no tiene la estructura que espera esta versión del panel: ' +
          `falta aplicar una migración en el despliegue (código ${err.code}).`,
      };
    }

    /*
     * P2024 es «no quedan conexiones libres», y es el único de la familia que
     * se arregla solo: va como 503 y se invita a reintentar, porque reintentar
     * de verdad funciona. Con un 500 nadie lo intenta otra vez.
     */
    if (err.code === 'P2024') {
      return {
        estado: 503,
        codigo: 'base_saturada',
        codigoBase: err.code,
        texto:
          'La base de datos no tiene conexiones libres en este momento ' +
          `(código ${err.code}). Espera unos segundos y vuelve a intentarlo.`,
      };
    }

    /*
     * Todo lo demás de la familia: P2010, P2000, P2023, los que vengan. No se
     * intenta adivinar qué significa cada uno —son decenas y Prisma añade
     * más—, pero sí se dice el código, que es lo que se busca en la
     * documentación y en el log.
     */
    return {
      estado: 500,
      codigo: 'database_error',
      codigoBase: err.code,
      texto: `No se pudo completar la operación en la base de datos (código ${err.code}).`,
    };
  }

  /*
   * No se pudo ni abrir la conexión: credenciales, red o la base apagada. Es
   * 503 y no 500 porque el panel está bien y lo que está caído es la base;
   * decirlo así evita que alguien se ponga a buscar el fallo en el código.
   */
  if (err instanceof Prisma.PrismaClientInitializationError) {
    const codigoBase = err.errorCode ?? undefined;
    return {
      estado: 503,
      codigo: 'base_no_disponible',
      codigoBase,
      texto:
        'No se pudo conectar con la base de datos' +
        (codigoBase ? ` (código ${codigoBase}).` : '.') +
        ' Si no se arregla en un minuto, revisa el estado de la base en el proveedor.',
    };
  }

  /*
   * Una consulta mal armada: un `select` con un campo que no existe en el
   * modelo, un argumento que falta. Es un error NUESTRO de programación y no
   * hay nada que pueda hacer quien atiende, pero se separa igual porque para
   * quien lo mire en el log la causa es completamente distinta de un 500
   * cualquiera: no es un dato raro, es código.
   */
  if (err instanceof Prisma.PrismaClientValidationError) {
    return {
      estado: 500,
      codigo: 'database_error',
      texto: 'La consulta a la base de datos está mal armada: es un error del panel, no tuyo.',
    };
  }

  if (
    err instanceof Prisma.PrismaClientUnknownRequestError ||
    err instanceof Prisma.PrismaClientRustPanicError
  ) {
    return {
      estado: 500,
      codigo: 'database_error',
      texto: 'La base de datos falló de una forma que no supimos clasificar.',
    };
  }

  return null;
}

/* -------------------------------------------------------------------------
 * Mensajes de validación en español, con el campo
 * ---------------------------------------------------------------------- */

/**
 * Cómo se llama cada campo en pantalla. Los mensajes de zod salían en inglés y
 * sin decir dónde: «String must contain at most 400 character(s)» en una ficha
 * de veinte filas no dice cuál hay que acortar.
 */
const NOMBRE_DEL_CAMPO: Record<string, string> = {
  findings: 'Hallazgos',
  treatment: 'Tratamiento',
  controlLabel: 'Control',
  alopeciaType: 'Tipo de alopecia',
  treatedZone: 'Zona tratada',
  oralMedication: 'Medicación oral',
  topicalMedication: 'Medicación tópica',
  shampoo: 'Shampoo',
  weightKg: 'Peso',
  heightCm: 'Talla',
  heartRate: 'Frecuencia cardíaca',
  bloodPressure: 'Presión arterial',
  notes: 'Observaciones',
  warranty: 'Garantía',
  patientName: 'Nombre del paciente',
  patientDocument: 'Documento',
  patientPhone: 'Teléfono',
  patientAge: 'Edad',
  sessionDate: 'Fecha de la sesión',
  nextControl: 'Próximo control',
  nextControlTime: 'Hora del próximo control',
  nextControlServiceId: 'Tratamiento del próximo control',
  professionalSignature: 'Firma del profesional',
  patientSignature: 'Firma del paciente',
  procedureDate: 'Fecha',
  openedAt: 'Fecha',
  totalSessions: 'Total de sesiones',
  follicles: 'Folículos',
  folliclesLost: 'Folículos perdidos',
  technique: 'Técnica',
  homeCare: 'Cuidados en casa',
  lotNumber: 'Lote',
  quantity: 'Cantidad',
  quantityUnit: 'Unidad',
  productName: 'Producto',
  sessionLabel: 'Sesión',
  allergies: 'Alergias',
  contraindications: 'Contraindicaciones',
  skinCondition: 'Estado de la piel',
  title: 'Título',
  caption: 'Descripción',
  fullName: 'Nombre',
  documentId: 'Documento',
  phone: 'Teléfono',
  email: 'Correo',
  birthDate: 'Fecha de nacimiento',
  description: 'Descripción',
  unitPrice: 'Valor unitario',
};

const NOMBRE_DE_LA_LISTA: Record<string, string> = {
  entries: 'Sesión',
  fotos: 'Foto',
  items: 'Línea',
  photos: 'Foto',
};

function dondeEsta(path: Array<string | number>): string {
  const partes: string[] = [];
  for (let i = 0; i < path.length; i += 1) {
    const tramo = path[i];
    const siguiente = path[i + 1];
    if (typeof tramo === 'string' && typeof siguiente === 'number' && NOMBRE_DE_LA_LISTA[tramo]) {
      partes.push(`${NOMBRE_DE_LA_LISTA[tramo]} ${siguiente + 1}`);
      i += 1;
    } else if (typeof tramo === 'string') {
      partes.push(NOMBRE_DEL_CAMPO[tramo] ?? tramo);
    }
  }
  return partes.join(' · ');
}

/** ¿Es el mensaje de serie de zod (en inglés) o uno nuestro? */
const DE_SERIE = /^(String must|Number must|Array must|Expected|Invalid|Required|Too (big|small))/;

export function mensajeDeValidacion(issue: ZodIssue): string {
  const donde = dondeEsta(issue.path);
  const propio = !DE_SERIE.test(issue.message);
  let que: string;
  if (propio) {
    que = issue.message;
  } else if (issue.code === 'too_big') {
    que =
      issue.type === 'string'
        ? `máximo ${issue.maximum} caracteres`
        : issue.type === 'array'
          ? `máximo ${issue.maximum}`
          : `no puede pasar de ${issue.maximum}`;
  } else if (issue.code === 'too_small') {
    que =
      issue.type === 'string'
        ? Number(issue.minimum) <= 1
          ? 'no puede quedar vacío'
          : `mínimo ${issue.minimum} caracteres`
        : issue.type === 'array'
          ? `mínimo ${issue.minimum}`
          : `no puede ser menor que ${issue.minimum}`;
  } else if (issue.code === 'invalid_type') {
    que = issue.received === 'undefined' || issue.received === 'null' ? 'falta este dato' : 'tiene un formato que no se esperaba';
  } else if (issue.code === 'invalid_enum_value') {
    que = 'no es un valor permitido';
  } else if (issue.code === 'invalid_date') {
    que = 'la fecha no es válida';
  } else {
    que = 'no es válido';
  }
  if (!donde) return que.charAt(0).toUpperCase() + que.slice(1);
  // Un mensaje propio que ya nombra el campo («Falta el nombre del paciente») va solo.
  return propio && /\b(falta|elige|ponle|selecciona)\b/i.test(que) ? que : `${donde}: ${que}`;
}

/**
 * Traduce cualquier error a una respuesta.
 *
 * Es el mismo criterio que tenía el manejador de errores de Express: los
 * errores de Prisma que representan un conflicto real de datos se responden
 * como 409 o 404, no como 500, porque no son fallos del servidor sino del
 * estado de la base.
 *
 * Y a partir del 500 de «Enviar por WhatsApp», una regla más: NINGÚN error sale
 * de aquí sin algo con lo que buscarlo. Aquello fue un 500 que decía «Ocurrió un
 * error inesperado» en pantalla y no dejaba en el log ni el tipo de error ni la
 * pila ni nada que atara una cosa con la otra; la causa hubo que deducirla
 * leyendo el código. Ahora cada fallo sin traducir lleva un código de incidente
 * que va a la vez en la respuesta y en la línea del log, y si fue Prisma lleva
 * además su código, que es lo que dice si falta una migración o es otra cosa.
 */
export function fail(err: unknown, metodo?: string): NextResponse {
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: 'validation_error',
        message: 'Los datos enviados no son válidos',
        details: err.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: mensajeDeValidacion(issue),
        })),
      },
      { status: 422 },
    );
  }

  if (err instanceof HttpError) {
    return NextResponse.json(
      {
        error: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
      { status: err.status },
    );
  }

  /*
   * Los tres códigos que SÍ son estado de los datos y no un fallo. Siguen
   * saliendo exactamente igual que siempre —sin código de incidente y sin
   * anotar nada en el log— porque no hay nada que diagnosticar: «ya existe un
   * paciente con ese documento» es una respuesta, no una avería.
   */
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      const target = (err.meta?.target as string[] | undefined)?.join(', ') ?? 'campo';
      return NextResponse.json(
        { error: 'conflict', message: `Ya existe un registro con ese ${target}` },
        { status: 409 },
      );
    }
    if (err.code === 'P2025') {
      return NextResponse.json(
        {
          error: 'not_found',
          message:
            metodo && metodo !== 'GET' && metodo !== 'DELETE'
              ? 'Algo de lo que se está guardando ya no existe (quizá lo borraron desde otro equipo). Recarga la página e inténtalo de nuevo.'
              : 'Registro no encontrado',
        },
        { status: 404 },
      );
    }
    if (err.code === 'P2003') {
      /*
       * Al BORRAR quiere decir «hay cosas que dependen de esto». Al CREAR o
       * EDITAR quiere decir lo contrario: se eligió algo que ya no existe —un
       * paciente, un tratamiento o un producto borrado mientras el formulario
       * estaba abierto—, y el mensaje de antes mandaba a buscar justo donde no.
       */
      return NextResponse.json(
        {
          error: 'conflict',
          message:
            metodo === 'DELETE'
              ? 'No se puede completar: hay registros relacionados'
              : 'Uno de los datos elegidos ya no existe (paciente, tratamiento o producto). Recarga la página y vuelve a elegirlo.',
        },
        { status: metodo === 'DELETE' ? 409 : 422 },
      );
    }
  }

  const incidente = nuevoIncidente();
  const dePrisma = respuestaDePrisma(err);

  /*
   * La línea del log, que es la otra mitad del arreglo.
   *
   * Antes era `log.error('Error no controlado', err)` y el objeto de error se
   * imprimía como lo quisiera imprimir la consola; en Vercel eso se queda a
   * veces en un «[object Object]» sin pila. Aquí se desarma a mano y campo por
   * campo para que lo que quede escrito sirva para algo:
   *
   *  · `incidente` es lo que se busca: es el código que tiene el mostrador.
   *  · `tipo` y `codigoPrisma` dicen de qué familia es sin leer el mensaje.
   *  · `mensaje` va ENTERO, con lo que Prisma diga, porque el log es interno.
   *  · `pila` recortada: las primeras líneas son las que señalan el archivo;
   *    el resto son las tripas de Prisma o de Next y solo ocupan sitio.
   *  · `causa` porque un fallo de red llega envuelto y el motivo real está ahí
   *    dentro («ECONNREFUSED» vive en la causa, no en el mensaje).
   */
  log.error(`Error no controlado [${incidente}]`, {
    incidente,
    tipo: err instanceof Error ? err.constructor.name : typeof err,
    codigoPrisma: dePrisma?.codigoBase ?? null,
    mensaje: err instanceof Error ? err.message.slice(0, 600) : String(err).slice(0, 600),
    meta: err instanceof Prisma.PrismaClientKnownRequestError ? metaEnCorto(err.meta) : undefined,
    causa:
      err instanceof Error && err.cause !== undefined ? String(err.cause).slice(0, 300) : undefined,
    pila: err instanceof Error ? err.stack?.split('\n').slice(1, 6).join(' | ') : undefined,
  });

  /*
   * El código va DENTRO del mensaje y no solo en un campo aparte. Es feo y es
   * deliberado: la pantalla pinta `message` y nada más (ver `apiClient.ts`), así
   * que un `incidente` suelto en el JSON no lo vería nadie. El campo se manda
   * igual para quien quiera leerlo sin tener que recortar texto.
   */
  const comoAvisar = ` Si vuelve a pasar, avisa con este código: ${incidente}.`;

  if (dePrisma) {
    return NextResponse.json(
      {
        error: dePrisma.codigo,
        message: dePrisma.texto + comoAvisar,
        incidente,
        ...(dePrisma.codigoBase ? { codigoBase: dePrisma.codigoBase } : {}),
        ...(isProd ? {} : { detail: err instanceof Error ? err.message : String(err) }),
      },
      { status: dePrisma.estado },
    );
  }

  return NextResponse.json(
    {
      error: 'internal_error',
      message: 'Ocurrió un error inesperado. Intenta de nuevo.' + comoAvisar,
      incidente,
      ...(isProd ? {} : { detail: err instanceof Error ? err.message : String(err) }),
    },
    { status: 500 },
  );
}

type Contexto = { params: Record<string, string> };

/**
 * Envuelve un manejador de ruta.
 *
 * Devolver un objeto plano basta: se serializa a JSON. Lo que importa es que
 * ningún error se escape sin traducir, que es lo que hacía el middleware de
 * errores y aquí no existe.
 */
export function route<C extends Contexto = Contexto>(
  fn: (req: NextRequest, ctx: C) => Promise<unknown>,
) {
  return async (req: NextRequest, ctx: C): Promise<NextResponse> => {
    try {
      const salida = await fn(req, ctx);
      if (salida instanceof NextResponse) return salida;
      return NextResponse.json(salida ?? {});
    } catch (err) {
      return fail(err, req.method);
    }
  };
}

/* -------------------------------------------------------------------------
 * Límite de peticiones
 * ---------------------------------------------------------------------- */

const contadores = new Map<string, { hasta: number; usos: number }>();

/**
 * Freno de fuerza bruta, best effort.
 *
 * ADVERTENCIA HONESTA: el contador vive en memoria de la instancia. En
 * serverless hay varias instancias a la vez y se reciclan, así que un atacante
 * decidido puede saltárselo repartiendo intentos. Frena lo que frenaba el
 * limitador de Express en el 90% de los casos —el script tonto que prueba
 * contraseñas en bucle— y no pretende más.
 *
 * Un límite de verdad necesita almacenamiento compartido (Vercel KV, Upstash).
 * Está anotado como pendiente en DESPLIEGUE.md.
 */
export function limitar(
  req: NextRequest,
  clave: string,
  { usos, ventanaMs, mensaje }: { usos: number; ventanaMs: number; mensaje: string },
): void {
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    req.headers.get('x-real-ip') ??
    'desconocida';
  const id = `${clave}:${ip}`;
  const ahora = Date.now();

  const actual = contadores.get(id);
  if (!actual || actual.hasta < ahora) {
    contadores.set(id, { hasta: ahora + ventanaMs, usos: 1 });
  } else {
    actual.usos += 1;
    if (actual.usos > usos) throw new HttpError(429, mensaje, 'rate_limited');
  }

  // Limpieza perezosa: sin esto el mapa crecería sin límite mientras viva la
  // instancia, que es un goteo de memoria lento pero real.
  if (contadores.size > 5_000) {
    for (const [k, v] of contadores) if (v.hasta < ahora) contadores.delete(k);
  }
}

export const LIMITES = {
  login: { usos: 10, ventanaMs: 15 * 60_000, mensaje: 'Demasiados intentos de acceso. Intenta de nuevo en 15 minutos.' },
  formulario: { usos: 8, ventanaMs: 10 * 60_000, mensaje: 'Recibimos varias solicitudes desde este dispositivo. Escríbenos por WhatsApp si es urgente.' },
  /*
   * El chat del asistente. Cada mensaje le cuesta dinero al centro, y el tope
   * diario no frena un bucle: lo agota en segundos y deja el asistente muerto
   * para todo el mundo el resto del día. Treinta por minuto es muchísimo más
   * de lo que escribe una persona —uno cada dos segundos, sin parar— y a la
   * vez corta en seco una pestaña que se quedó repitiendo.
   */
  asistente: {
    usos: 30,
    ventanaMs: 60_000,
    mensaje: 'Vas muy rápido para el asistente. Espera un momento y vuelve a intentarlo.',
  },
  /** Redactar textos es más caro y más lento; se pide de uno en uno. */
  asistenteContenido: {
    usos: 10,
    ventanaMs: 60_000,
    mensaje: 'Espera un momento antes de pedir otro texto.',
  },
} as const;
