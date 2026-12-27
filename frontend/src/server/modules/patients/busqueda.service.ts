import type { Prisma } from '@prisma/client';
import { prisma } from '@/server/lib/prisma';
import { variantesDeAcento } from '@/server/lib/acentos';
import { normalizePhone } from '@/server/lib/phone';

/**
 * BUSCAR UNA FICHA DE PACIENTE. Un solo sitio, y este.
 *
 * ------------------------------------------------------------------------
 * Por qué existe este archivo, que no es «por orden»
 * ------------------------------------------------------------------------
 *
 * La misma búsqueda estaba escrita dos veces y ninguna de las dos sabía de la
 * otra: una dentro del `GET /api/patients` —la que usa el buscador del panel y
 * el selector de paciente del chat— y otra en `invoices.service.ts`
 * (`porNombreDelCliente`), que busca por el nombre escrito en la factura. Las
 * dos aprendieron por separado las dos lecciones que de verdad importan en
 * Pasto, y a destiempo:
 *
 *   · LA BÚSQUEDA VA PALABRA POR PALABRA. La ficha dice «juan david moncayo
 *     muñoz» y quien busca escribe «(nombre) (nombre)», porque así se llama a la
 *     gente. Un `contains` de la cadena entera no encuentra nada y la pantalla
 *     contesta que el paciente no existe.
 *
 *   · Y CON LAS TILDES PUESTAS O QUITADAS. El `ILIKE` de Postgres ignora las
 *     mayúsculas pero NO los acentos, y nadie escribe «(nombre)» con la eñe cuando
 *     va con prisa. Arreglarlo en la base pide instalar `unaccent`; mientras no
 *     esté, se prueban las variantes (`variantesDeAcento`).
 *
 * Esto se escribe aquí porque ahora hay un TERCER consumidor y es el peor sitio
 * posible para una copia: el bot de WhatsApp, que busca la ficha solo y sin que
 * nadie mire el resultado. Si el buscador del bot no supiera de acentos y el
 * del panel sí, el bot registraría otra vez como «primera vez» a un paciente
 * que lleva dos años en la base, y nadie se enteraría hasta ver dos fichas de
 * la misma persona. Así que el `GET /api/patients` pasa a usar ESTO, y lo que
 * queda es una búsqueda, no tres.
 *
 * Lo de las facturas no se toca: busca sobre `Invoice.clientName`, que es otra
 * tabla y otra columna —el nombre copiado en el documento, que puede no ser el
 * de ninguna ficha—, así que no es el mismo `where` ni puede serlo. Lo que
 * comparten son las dos lecciones de arriba, y están escritas en los dos sitios.
 */

/**
 * Los comodines de LIKE se escapan a mano.
 *
 * Prisma pasa el valor como parámetro —no hay inyección de SQL posible— pero
 * arma el patrón como `'%' || $1 || '%'`, así que un `%` que venga DENTRO del
 * texto sigue siendo un comodín: buscar «%» devolvía la clínica entera y
 * «M_ncayo» traía a los (nombre) y a cualquier otra cosa que encajara. De esa
 * lista se elige la ficha a la que se le liga una cita, así que un falso
 * positivo aquí es una cita en la historia de otra persona.
 */
export function escaparComodines(texto: string): string {
  return texto.replace(/[\\%_]/g, (caracter) => `\\${caracter}`);
}

/**
 * El `where` del nombre: TODAS las palabras, cada una en sus variantes de tilde.
 *
 * Se exige que aparezcan todas, así que «juan moncayo» no devuelve a todos los
 * (nombre) del centro, pero sí a cualquier (nombre) …(nombre)…, estén los apellidos
 * donde estén.
 *
 * Cuentan TODAS las palabras, también las de una sola letra. Descartar las
 * cortas salía mal por los dos lados: «j moncayo» se quedaba con una sola
 * palabra útil y no encontraba a nadie, y «juan w moncayo» tiraba la «w» y
 * devolvía a los (nombre) (nombre) como si la letra no se hubiera escrito. La «j»
 * está dentro de «(nombre)»; la «w» no está en ninguna parte.
 */
export function porNombreDelPaciente(q: string): Prisma.PatientWhereInput {
  const palabras = q.split(/\s+/).filter((palabra) => palabra.length > 0);

  const deUna = (palabra: string): Prisma.PatientWhereInput => ({
    OR: variantesDeAcento(palabra).map((variante) => ({
      fullName: { contains: escaparComodines(variante), mode: 'insensitive' as const },
    })),
  });

  if (palabras.length <= 1) return deUna(q.trim() || q);
  return { AND: palabras.map(deUna) };
}

/**
 * El `where` completo: nombre, teléfono, cédula o correo.
 *
 * El nombre va partido en palabras; el teléfono, la cédula y el correo se
 * comparan con el texto COMPLETO, porque ahí partir por palabras no significa
 * nada.
 */
export function whereDePaciente(q: string): Prisma.PatientWhereInput {
  const literal = escaparComodines(q);
  return {
    OR: [
      porNombreDelPaciente(q),
      { phone: { contains: literal } },
      { documentId: { contains: literal } },
      { email: { contains: literal, mode: 'insensitive' as const } },
    ],
  };
}

/**
 * Los campos de una ficha que salen de aquí. NI UNO MÁS, y por escrito.
 *
 * Este `select` es el que mira el bot público, o sea el que acaba a un paso de
 * un desconocido por WhatsApp. `medicalNotes` son los antecedentes y las
 * alergias; `publicToken` abre la historia entera del paciente en
 * `/seguimiento/<token>` SIN pedir contraseña. Ninguno de los dos tiene por qué
 * estar en memoria cuando lo único que hay que decidir es «¿esta es su ficha?».
 *
 * Y la cédula sale ENTERA a propósito, porque es con lo que se desempata a dos
 * pacientes que se llaman parecido. Lo que nunca sale de este servidor es la
 * cédula entera HACIA LA PERSONA: de eso se encarga quien llama
 * (`terminacionDeLaCedula`), y el filtro de salida del bot lo vuelve a mirar.
 */
const CAMPOS = {
  id: true,
  fullName: true,
  phone: true,
  documentId: true,
  email: true,
  active: true,
} as const;

export interface FichaEncontrada {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
  email: string | null;
  active: boolean;
}

/**
 * Cuántas fichas se traen de la base como mucho.
 *
 * Quien llama solo necesita saber si hay cero, una o varias, y con cinco eso ya
 * se sabe. Traer treinta para contestar «hay varias» es leer datos personales
 * de gente que no tiene nada que ver con la conversación.
 */
const CUANTAS = 5;

/**
 * Las fichas que encajan con lo que se buscó, de la más usada a la menos.
 *
 * Solo las ACTIVAS. Una ficha desactivada es un paciente que el centro dio de
 * baja, y agendarle una cita o confirmarle su identidad sería resucitarla por
 * la puerta de atrás.
 */
export async function buscarFichas(q: string, cuantas = CUANTAS): Promise<FichaEncontrada[]> {
  const texto = q.trim();
  if (texto.length < 2) return [];

  return prisma.patient.findMany({
    where: { AND: [{ active: true }, whereDePaciente(texto)] },
    select: CAMPOS,
    orderBy: { updatedAt: 'desc' },
    take: cuantas,
  });
}

/**
 * La ficha de un id, en una lista de cero o una, o nada si no existe.
 *
 * Devuelve una LISTA y no la ficha suelta para que quien llama trate los tres
 * casos —ninguna, una, varias— con el mismo código que cuando busca por
 * nombre. Ahí es donde se cuelan los fallos: en el camino alternativo que
 * parece más corto.
 *
 * El id viene del navegador —es la ficha que alguien señaló en una lista— así
 * que se comprueba contra la base antes de usarlo, y se exige ACTIVA por lo
 * mismo que en el resto del archivo: una ficha dada de baja no se resucita
 * porque llegue su identificador en una petición.
 */
export async function buscarFichaPorId(id: string): Promise<FichaEncontrada[]> {
  const limpio = String(id ?? '').trim();
  if (!limpio) return [];

  const ficha = await prisma.patient.findFirst({
    where: { id: limpio, active: true },
    select: CAMPOS,
  });
  return ficha ? [ficha] : [];
}

/**
 * La ficha de una cédula, o nada. Exacta, no «contiene».
 *
 * `whereDePaciente` busca la cédula con `contains` porque en el buscador del
 * panel eso es lo cómodo —se teclean los últimos cuatro dígitos y aparece—,
 * pero para DESEMPATAR a dos pacientes eso no vale: «2187» puede estar dentro
 * de dos cédulas distintas y entonces el desempate no desempata. Aquí la
 * comparación es por el número entero y solo por los dígitos, porque la gente
 * escribe la cédula con puntos.
 */
/**
 * ¿Lo que escribió es la cédula ENTERA o solo su terminación?
 *
 * Las cédulas colombianas tienen entre siete y diez dígitos. Cuatro o cinco no
 * son una cédula: son los últimos dígitos, que es justo lo que el bot pide para
 * confirmar una ficha —«¿eres (nombre) (nombre), con cédula terminada en 2187?»— y por
 * tanto lo que la gente contesta.
 *
 * Esta distinción no es teórica, es el fallo que costó una conversación entera
 * en producción: el paciente escribió «2187», el código lo comparó como si
 * fuera la cédula completa contra «1089992187», no cuadró, y el bot descartó la
 * única ficha que el nombre SÍ había encontrado. Resultado: le dijo «como es tu
 * primera vez con nosotros» a alguien que lleva años en la base, y se quedó
 * dando vueltas pidiéndole datos para crearle una ficha repetida.
 */
export function pareceTerminacion(cedula: string): boolean {
  const digitos = soloDigitos(cedula);
  return digitos.length >= 4 && digitos.length <= 5;
}

/**
 * ¿La cédula de la ficha encaja con lo que escribió la persona?
 *
 * Con la cédula entera, iguales. Con una terminación, que la ficha ACABE así.
 * Una terminación nunca identifica por sí sola —eso se decide arriba—: aquí
 * solo sirve para descartar, que es lo que se le pide.
 */
export function cedulaEncaja(deLaFicha: string | null | undefined, dijo: string): boolean {
  const suya = soloDigitos(deLaFicha ?? '');
  const escrita = soloDigitos(dijo);
  if (!suya || escrita.length < 4) return true;
  return pareceTerminacion(escrita) ? suya.endsWith(escrita) : suya === escrita;
}

export async function fichaPorCedula(cedula: string): Promise<FichaEncontrada | null> {
  const digitos = soloDigitos(cedula);
  /*
   * Con seis dígitos o menos NO se busca, y es a propósito. Una terminación
   * encaja con muchas fichas, y devolver «la única que acaba en 2187» a quien
   * escribió cuatro números sueltos es contarle el nombre de un paciente a
   * quien acertó un número de cuatro cifras. La terminación sirve para
   * confirmar o descartar una ficha que ya se encontró por el nombre o por el
   * teléfono, nunca para encontrarla.
   */
  if (digitos.length < 6) return null;

  const fichas = await prisma.patient.findMany({
    where: { active: true, documentId: { contains: escaparComodines(digitos) } },
    select: CAMPOS,
    take: CUANTAS,
  });

  const exactas = fichas.filter((f) => soloDigitos(f.documentId ?? '') === digitos);
  return exactas.length === 1 ? exactas[0] : null;
}

/**
 * La ficha de un teléfono, o nada.
 *
 * El número se normaliza primero —«300 910 0026» y «+573009100026» son el mismo
 * número escrito de dos formas, y en la base está guardado de UNA— y si no se
 * puede normalizar no se busca: `normalizePhone` lanza con lo que no es un
 * teléfono, y aquí eso es un dato mal escrito, no una avería.
 *
 * Devuelve nada cuando hay más de una ficha con ese número, que pasa de verdad:
 * el teléfono de la casa, o el de la hija que trae a la mamá. Un teléfono
 * compartido NO desempata, y elegir una de las dos en silencio sería meter la
 * cita en la historia de quien no vino.
 */
export async function fichaPorTelefono(telefono: string): Promise<FichaEncontrada | null> {
  const normalizado = telefonoONada(telefono);
  if (!normalizado) return null;

  const fichas = await prisma.patient.findMany({
    where: { active: true, phone: normalizado },
    select: CAMPOS,
    take: CUANTAS,
  });

  return fichas.length === 1 ? fichas[0] : null;
}

/** Normaliza un teléfono sin lanzar: o sale el número, o sale nada. */
export function telefonoONada(telefono: string | undefined | null): string | null {
  const crudo = String(telefono ?? '').trim();
  if (!crudo) return null;
  try {
    return normalizePhone(crudo);
  } catch {
    return null;
  }
}

export function soloDigitos(texto: string): string {
  return String(texto ?? '').replace(/\D/g, '');
}

/**
 * LOS CUATRO ÚLTIMOS DÍGITOS DE LA CÉDULA, o nada. La pieza más delicada del
 * archivo.
 *
 * Con esto el bot pregunta «¿eres (nombre) (nombre), con cédula terminada en 2187?» en
 * vez de soltar el número entero. La diferencia no es de estilo: quien escribe
 * por WhatsApp puede ser cualquiera —el teléfono de la casa, un hijo, alguien
 * que se equivocó de número—, así que decirle la cédula completa de un paciente
 * es entregarle el dato personal de un tercero a quien solo acertó un nombre.
 * Cuatro dígitos no se lo dicen a nadie que no los sepa ya, y al que SÍ es
 * (nombre) (nombre) le bastan para reconocerse.
 *
 * Devuelve nada cuando la cédula tiene menos de SEIS dígitos, y esa condición es
 * el detalle que hace que esto no sea teatro: de un documento de cinco cifras,
 * cuatro son casi el documento. En ese caso quien llama se queda sin terminación
 * y tiene que confirmar de otra forma —preguntar la cédula—, que es lo correcto.
 * Pasa con las cédulas viejas de Nariño y con los documentos de menores.
 */
const MINIMO_PARA_TAPAR = 6;

export function terminacionDeLaCedula(documentId: string | null | undefined): string | null {
  const digitos = soloDigitos(documentId ?? '');
  if (digitos.length < MINIMO_PARA_TAPAR) return null;
  return digitos.slice(-4);
}

/**
 * ¿El nombre que dijo la persona está DENTRO del de esta ficha?
 *
 * Es lo que separa «(nombre)» de «juan david moncayo muñoz» —el mismo paciente
 * llamándose como se llama a sí mismo— de «(nombre) (nombre)», que es otro. Se exige
 * que todas las palabras de lo que dijo aparezcan en el nombre de la ficha, sin
 * tildes y sin mayúsculas; el orden da igual, porque media Pasto dice el
 * apellido primero.
 *
 * No vale al revés: que la ficha quepa dentro de lo que dijo la persona
 * significaría que dijo MÁS nombre del que hay guardado, y eso es otra persona
 * con un nombre parecido.
 */
export function elNombreEncaja(dicho: string, deLaFicha: string): boolean {
  const planas = (texto: string) =>
    texto
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9ñ\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);

  const palabrasDichas = planas(dicho);
  if (!palabrasDichas.length) return false;
  const palabrasDeLaFicha = new Set(planas(deLaFicha));
  return palabrasDichas.every((palabra) => palabrasDeLaFicha.has(palabra));
}

/* ------------------------------------------------------------------ *
 * La misma persona con otra ficha
 * ------------------------------------------------------------------ */

function palabrasDelNombre(nombre: string): string[] {
  return nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((p) => p.length >= 2);
}

/** Cuántas letras hay que cambiar para pasar de una palabra a la otra. */
function distancia(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1)
    for (let j = 1; j <= b.length; j += 1)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/**
 * LA CÉDULA SOLO CON SUS NÚMEROS (24/11): en el panel se guardaba como la
 * escribían, y «1.085.123.456» y «1085123456» eran dos cédulas distintas para
 * la base: la misma persona podía quedar en dos fichas. Se quitan puntos,
 * espacios, comas, guiones y barras; las letras (pasaporte, extranjería) se
 * dejan, en mayúscula.
 */
export function cedulaLimpia(cedula: string): string {
  return cedula.replace(/[\s.,\-_/]/g, '').toUpperCase();
}

/**
 * ¿El nombre de pila que dijo puede ser uno de los de la ficha? Por diminutivo
 * («(nombre)» por «(nombre)») o por un dedazo («Angla» por «(nombre)»). «(nombre)» por
 * «(nombre) Maria» no: es otra persona de la familia (23/11, (nombre)).
 */
export function puedeSerSuNombre(dicho: string, deLaFicha: string): boolean {
  const [primero] = palabrasDelNombre(dicho);
  if (!primero) return true;
  return palabrasDelNombre(deLaFicha).some(
    (p) =>
      (primero.length >= 3 && p.length >= 3 && (p.startsWith(primero.slice(0, 4)) || primero.startsWith(p.slice(0, 4)))) ||
      (primero.length >= 4 && distancia(primero, p) <= 2),
  );
}

/**
 * ¿Son el mismo nombre, escrito de otra forma? «jesus pantoja ramos» y
 * «Jesús Pantoja Ramos» sí; «Jesús Pantoja» y «Jesús Pantoja Ramos» también
 * (uno trae todas las palabras del otro, y por lo menos dos). «(nombre) Pantoja»
 * y «Jesús Pantoja» no: en un mismo celular puede haber media familia.
 */
export function esElMismoNombre(a: string, b: string): boolean {
  const pa = palabrasDelNombre(a);
  const pb = palabrasDelNombre(b);
  if (!pa.length || !pb.length) return false;
  if (pa.join(' ') === pb.join(' ')) return true;
  const [corto, largo] = pa.length <= pb.length ? [pa, pb] : [pb, pa];
  return corto.length >= 2 && corto.every((p) => largo.includes(p));
}

/**
 * Como `esElMismoNombre`, pero perdona una letra por palabra: «David Yandar» y
 * «David Orlando Yandal Rodríguez». Sirve para proponer, no para decidir solo.
 */
export function esNombreParecido(a: string, b: string): boolean {
  const pa = palabrasDelNombre(a);
  const pb = palabrasDelNombre(b);
  const [corto, largo] = pa.length <= pb.length ? [pa, pb] : [pb, pa];
  return corto.length >= 2 && corto.every((p) => largo.some((q) => p === q || (p.length >= 4 && distancia(p, q) <= 1)));
}

/**
 * LA FICHA QUE YA TIENE ESTA PERSONA: mismo celular y el mismo nombre escrito
 * de otra forma (13/11). Cinco pacientes tenían dos fichas así —«Jesús Pantoja
 * Ramos» del mostrador y «jesus pantoja ramos» que creó el bot al pedirle la
 * cédula—. Antes de crear una ficha se mira esto; si está, se usa esa.
 * La más vieja, si hubiera varias. Nunca lanza: sin esto, se crea como antes.
 */
export async function fichaQueYaTiene(
  nombre: string,
  telefono: string | null | undefined,
): Promise<FichaEncontrada | null> {
  const numero = telefonoONada(telefono);
  if (!numero || !nombre.trim()) return null;
  try {
    const mismas = await prisma.patient.findMany({
      where: { phone: numero },
      select: CAMPOS,
      orderBy: { createdAt: 'asc' },
      take: 10,
    });
    return mismas.find((f) => esElMismoNombre(f.fullName, nombre)) ?? null;
  } catch {
    return null;
  }
}
