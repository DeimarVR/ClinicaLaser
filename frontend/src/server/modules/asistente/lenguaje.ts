import { env } from '@/server/config/env';
import { getZonedDayOfWeek, toZonedDateKey } from '@/server/lib/datetime';

/**
 * Leer fechas, horas y plata escritas como las escribe la gente.
 *
 * Lo usa el intérprete por reglas, pero también sirve para limpiar lo que
 * devuelve el modelo: si contesta «mañana» donde se le pidió YYYY-MM-DD, aquí
 * se arregla en vez de descartar la acción entera.
 */

/** Sin tildes, sin mayúsculas y sin espacios de más. */
export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export const DIAS = [
  'domingo',
  'lunes',
  'martes',
  'miercoles',
  'jueves',
  'viernes',
  'sabado',
] as const;

const MESES = [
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

/** Hoy en la clínica, no en el servidor. Vercel corre en UTC. */
export function hoyEnLaClinica(ahora = new Date()): string {
  return toZonedDateKey(ahora, env.CLINIC_TIMEZONE);
}

function sumarDias(clave: string, dias: number): string {
  const [a, m, d] = clave.split('-').map(Number);
  const fecha = new Date(Date.UTC(a, m - 1, d + dias));
  return fecha.toISOString().slice(0, 10);
}

/**
 * Cuántos días tiene ese mes (1-12), contando los años bisiestos.
 *
 * Hace falta porque el día del mes se validaba contra 31 a secas, así que «el
 * 30 de febrero» y «el 31» dicho en noviembre devolvían 2027-02-30 y
 * 2026-11-31: fechas que no existen y que viajaban enteras al formulario de la
 * cita. Una fecha imposible es peor que ninguna.
 */
function diasDelMes(anio: number, mes: number): number {
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
}

/**
 * La fecha que menciona una frase, o null si no menciona ninguna.
 *
 * Entiende «hoy», «mañana», «pasado mañana», «el lunes» (el próximo que
 * venga), «el 15», «15/11», «15 de noviembre» y una fecha ya escrita como
 * YYYY-MM-DD.
 *
 * Cuando dicen un día de la semana se toma el PRÓXIMO, incluido hoy si hoy es
 * ese día: en un consultorio «el viernes» dicho un viernes por la mañana es
 * hoy, no dentro de ocho días.
 */
export function fechaDeLaFrase(frase: string, ahora = new Date()): string | null {
  const t = normalizar(frase);
  const hoy = hoyEnLaClinica(ahora);

  const yaEscrita = t.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (yaEscrita) return yaEscrita[1];

  /*
   * «Mañana» es dos palabras distintas en español: el día que viene y la franja
   * del día. «Hoy a las 9 de la mañana» se leía como el día de mañana, y lo
   * mismo «el lunes a las 10 de la mañana» o «la caja de la mañana» — y encima
   * ganaba antes que «hoy», «ayer» y los días de la semana, así que arrastraba
   * media agenda un día. Se quita primero la franja horaria y lo que quede, si
   * queda, sí es el adverbio.
   */
  const sinFranja = t.replace(/\b(de|en|por)\s+la\s+manana\b/g, ' ');

  if (/\bpasado manana\b/.test(sinFranja)) return sumarDias(hoy, 2);
  if (/\bmanana\b/.test(sinFranja)) return sumarDias(hoy, 1);
  if (/\bayer\b/.test(t)) return sumarDias(hoy, -1);
  if (/\bhoy\b/.test(t)) return hoy;

  const diaSemana = DIAS.findIndex((d) => new RegExp(`\\b${d}s?\\b`).test(t));
  if (diaSemana >= 0) {
    const actual = getZonedDayOfWeek(ahora, env.CLINIC_TIMEZONE);
    let faltan = (diaSemana - actual + 7) % 7;
    // «el próximo viernes» dicho un viernes sí significa el de la otra semana.
    if (faltan === 0 && /\b(proximo|siguiente|entrante)\b/.test(t)) faltan = 7;
    return sumarDias(hoy, faltan);
  }

  /*
   * El mes tiene que ser un mes de verdad, con tres letras como mínimo.
   *
   * Antes la expresión aceptaba cualquier palabra —`([a-z]+)`— y luego miraba
   * si algún mes empezaba por sus cuatro primeras letras. La preposición de «el
   * 20 A las 5» entraba como palabra, «abril» empieza por «a», y toda fecha
   * dicha sin mes acababa en abril. El 20 de octubre se agendaba en abril.
   */
  const conMes = t.match(
    /\b(\d{1,2})\s*(?:de\s+)?(ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-z]*\b/,
  );
  if (conMes) {
    // «setiembre» también se escribe así en Colombia: «set» es «sep».
    const mes = MESES.findIndex((m) => m.startsWith(conMes[2].slice(0, 3).replace('set', 'sep')));
    if (mes >= 0) {
      const dia = Number(conMes[1]);
      {
        /*
         * El año es el que viene, no el que va, cuando el día ya pasó. Dicho en
         * diciembre, «el 5 de enero» daba el 5 de enero de ESE año: once meses
         * atrás. Y diciembre es justo cuando se agenda enero.
         */
        let anio = Number(hoy.slice(0, 4));
        const distancia = mes + 1 - Number(hoy.slice(5, 7));
        /*
         * Solo se salta de año cuando el mes queda MUY atrás. «El 20 de
         * septiembre» dicho en octubre es el que acaba de pasar —se consulta la
         * caja de ese día— y adelantarlo un año sería peor. «El 5 de enero»
         * dicho en diciembre, en cambio, nunca es el enero que ya pasó.
         */
        if (distancia <= -6) anio += 1;
        /*
         * Con el mes dicho a la cara no hay nada que corregir: si el día no
         * existe en ese mes —«el 30 de febrero», «el 31 de abril»— la frase no
         * tiene lectura buena y se devuelve null para que la recoja la IA o
         * pregunte la recepcionista. Volver aquí con null, y no seguir
         * probando los patrones de abajo, es a propósito: «el 30 de febrero»
         * casa también con «el 30» y acabaría siendo el 30 de ESTE mes.
         */
        if (dia < 1 || dia > diasDelMes(anio, mes + 1)) return null;
        return `${anio}-${String(mes + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
      }
    }
  }

  const barras = t.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
  if (barras) {
    const dia = Number(barras[1]);
    const mes = Number(barras[2]);
    if (dia >= 1 && mes >= 1 && mes <= 12) {
      let anio = barras[3] ? Number(barras[3]) : Number(hoy.slice(0, 4));
      if (anio < 100) anio += 2000;
      // Igual que arriba: «31/02» no es el 31 de nada. Mejor sin fecha.
      if (dia > diasDelMes(anio, mes)) return null;
      return `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
    }
  }

  /*
   * «El 20», sin mes. Va al final, después de los días de la semana y de las
   * fechas con mes, para no robarles la frase. Pide el artículo a propósito:
   * así «a las 5» no se confunde con el día 5.
   *
   * Si el día ya pasó se entiende el del mes que viene, que es lo que quiere
   * decir alguien que agenda: «el 3» dicho un día 20 no es dentro de diecisiete
   * días hacia atrás.
   */
  /*
   * «El 9» y también «el día 9», que es como se dice de verdad en el mostrador
   * —y era lo que no entendía: el «día» en medio rompía el patrón—.
   */
  const soloDia = t.match(/\bel\s+(?:dia\s+)?(\d{1,2})\b/);
  if (soloDia) {
    const dia = Number(soloDia[1]);
    if (dia >= 1 && dia <= 31) {
      let anio = Number(hoy.slice(0, 4));
      let mes = Number(hoy.slice(5, 7));
      /*
       * Se avanza mes a mes hasta el primero donde ese día EXISTA y no haya
       * pasado. Antes se saltaba al mes siguiente sin mirar el calendario: «el
       * 31» dicho en noviembre daba 2026-11-31 y «el 30» en febrero, 2026-02-30.
       * Ahora el 31 de noviembre es el 31 de diciembre, que es el próximo día
       * 31 de verdad. Sesenta vueltas son cinco años de margen: de sobra para
       * el único día que tarda mucho en volver, el 29 de febrero.
       */
      const dd = String(dia).padStart(2, '0');
      for (let vuelta = 0; vuelta < 60; vuelta += 1) {
        if (dia <= diasDelMes(anio, mes)) {
          const candidata = `${anio}-${String(mes).padStart(2, '0')}-${dd}`;
          if (candidata >= hoy) return candidata;
        }
        mes += 1;
        if (mes > 12) {
          mes = 1;
          anio += 1;
        }
      }
    }
  }

  return null;
}

/**
 * La hora que menciona una frase, en HH:MM de 24 horas.
 *
 * Entiende «a las 3», «3pm», «15:30», «3 y media». Sin «am» ni «pm», una hora
 * entre la 1 y la 6 se toma como de la tarde: en un consultorio que abre por
 * la mañana y atiende hasta la tarde, «a las 3» nunca son las tres de la
 * madrugada.
 */
export function horaDeLaFrase(frase: string): string | null {
  const t = normalizar(frase);

  /*
   * «Mediodía» es la hora que más se dice en el mostrador y no lleva cifra
   * ninguna, así que el patrón de números no la veía y la cita salía sin hora.
   * No tiene ambigüedad: son las 12:00. Se mira antes de buscar cifras, pero
   * solo si no hay un «a las N» explícito, que manda sobre esto.
   */
  if (!/\ba\s+las?\s+\d/.test(t) && /\bmedio\s?dia\b/.test(t)) return '12:00';

  const SUFIJO = 'am|pm|de la manana|de la madrugada|de la tarde|de la noche';
  const PATRON = new RegExp(
    `\\b(?:a\\s+las?\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(?:y\\s+(media|cuarto))?\\s*(${SUFIJO})?`,
  );

  /*
   * Si la frase dice «a las», la hora es ESE número y no el primero que
   * aparezca. El patrón lleva el «a las» como opcional, así que casaba en la
   * primera posición posible: «el 20 a las 3» daba las 20:00, y «el 15 a las 4»
   * las 15:00. Se intenta primero con el «a las» obligatorio y solo si no está
   * se afloja.
   */
  const conALas = t.match(
    new RegExp(
      `\\ba\\s+las?\\s+(\\d{1,2})(?::(\\d{2}))?\\s*(?:y\\s+(media|cuarto))?\\s*(${SUFIJO})?`,
    ),
  );
  const m = conALas ?? t.match(PATRON);
  if (!m) return null;

  let horas = Number(m[1]);
  if (horas > 23) return null;

  let minutos = m[2] ? Number(m[2]) : 0;
  if (m[3] === 'media') minutos = 30;
  if (m[3] === 'cuarto') minutos = 15;
  if (minutos > 59) return null;

  const sufijo = m[4];
  const esTarde = sufijo === 'pm' || sufijo === 'de la tarde' || sufijo === 'de la noche';
  /*
   * «De la madrugada» es de mañana, no de tarde. Sin esto caía en la regla de
   * las cifras sueltas y «a las 4 de la madrugada» daba las 16:00: doce horas
   * de error, el mismo tipo de confusión que «mañana» la franja y «mañana» el
   * día.
   */
  const esManana = sufijo === 'am' || sufijo === 'de la manana' || sufijo === 'de la madrugada';

  // Las 12 de la noche son las cero horas; las 12 del día, las doce.
  if (horas === 12 && (esManana || sufijo === 'de la noche')) horas = 0;
  else if (esTarde && horas < 12) horas += 12;
  else if (!sufijo && horas >= 1 && horas <= 6) horas += 12;

  // Una cifra suelta sin «a las» ni sufijo no es una hora, es un número.
  if (!m[2] && !m[3] && !sufijo && !/a\s+las?\s+\d/.test(t)) return null;

  return `${String(horas).padStart(2, '0')}:${String(minutos).padStart(2, '0')}`;
}

/**
 * La plata que menciona una frase, en pesos enteros.
 *
 * Entiende «50000», «50.000», «$50,000», «50 mil», «1 millón», «50k». Lo que
 * NO hace es adivinar: «50» a secas son cincuenta pesos, no cincuenta mil. Si
 * alguien escribe una cifra rara, mejor que el formulario salga con el número
 * literal y lo corrija de un vistazo, a que el asistente multiplique por mil
 * por su cuenta.
 */
export function plataDeLaFrase(frase: string): number | null {
  const t = normalizar(frase);

  const conPalabra = t.match(/(\d+(?:[.,]\d+)?)\s*(mil|millon(?:es)?|k|m)\b/);
  if (conPalabra) {
    const base = Number(conPalabra[1].replace(',', '.'));
    const factor = /^(mil|k)$/.test(conPalabra[2]) ? 1_000 : 1_000_000;
    const total = Math.round(base * factor);
    return Number.isFinite(total) && total > 0 ? total : null;
  }

  const suelta = t.match(/\$?\s*(\d{1,3}(?:[.,]\d{3})+|\d+)/);
  if (suelta) {
    const limpio = suelta[1].replace(/[.,]/g, '');
    const total = Number(limpio);
    return Number.isFinite(total) && total > 0 ? total : null;
  }

  return null;
}

/**
 * Lo que queda de la frase después de quitarle la orden.
 *
 * Sirve para sacar el nombre de «búscame el paciente juan moncayo» sin que el
 * «búscame el paciente» se cuele en la búsqueda.
 */
/**
 * Quita los signos que la gente pega a las palabras al escribir.
 *
 * «¿quién me debe plata?» acababa filtrando por «plata?» y no encontraba a
 * nadie: el signo viajaba entero hasta la consulta a la base. Se quitan solo
 * los de los extremos, que el interior puede ser parte del nombre («5%»,
 * «de-la-cruz»).
 */
function sinSignos(palabra: string): string {
  return palabra.replace(/^[¿¡"'(«“‘]+/, '').replace(/[?!.,;:"')»”’]+$/, '');
}

export function loQueQueda(frase: string, ...quitar: RegExp[]): string {
  /*
   * Las listas de palabras a quitar están escritas SIN tildes —«cuantos»,
   * «quien», «buscame»— porque así es como queda el texto después de
   * normalizarlo. Si se aplicaran sobre la frase tal cual la escribió la
   * persona, no casarían: «cuántos kapilsan quedan» buscaba un producto
   * llamado «cuántos kapilsan», y «quién me debe» filtraba por «quién».
   *
   * Así que el recorte se hace sobre el texto normalizado, pero lo que se
   * devuelve son las palabras ORIGINALES, con sus tildes. Eso importa: el
   * buscador de la base distingue «maria» de «(nombre)», y devolver el nombre
   * sin tildes sería no encontrarla.
   */
  const originales = frase.split(/\s+/).filter(Boolean).map(sinSignos).filter(Boolean);
  const normalizadas = originales.map((palabra) => normalizar(palabra));

  /*
   * El guion cuenta como frontera de palabra, así que los patrones muerden
   * DENTRO de un token: «de-la-cruz» perdía el «de» y el trozo que quedaba ya
   * no casaba con nada, así que el apellido entero desaparecía. Y «cuántos
   * minoxidil-de-5 quedan» se quedaba sin producto que buscar. Pasarlo a un
   * guion bajo —que sí es carácter de palabra— deja el token de una pieza.
   */
  const enteras = normalizadas.map((palabra) => palabra.replace(/-/g, '_'));

  let resto = enteras.join(' ');
  for (const patron of quitar) resto = resto.replace(patron, ' ');

  const sobreviven = resto.split(/\s+/).filter(Boolean);

  const salida: string[] = [];
  let desde = 0;
  for (const palabra of sobreviven) {
    /*
     * Se busca a partir de donde iba, nunca hacia atrás, para no repetir una
     * palabra que aparezca dos veces. Si no se encuentra es que el patrón
     * partió una palabra por la mitad: ese trozo se descarta en vez de
     * arrastrar el recorrido hasta el final y perder lo que venía detrás.
     */
    const donde = enteras.indexOf(palabra, desde);
    if (donde === -1) continue;
    salida.push(originales[donde]);
    desde = donde + 1;
  }

  return salida.join(' ').trim();
}

/**
 * Quita las frases repetidas de una respuesta del modelo.
 *
 * Esto salió de una conversación real en el panel. A un «agéndame una cita para
 * juan», el asistente contestó:
 *
 *   «¿Para qué día y a qué hora lo quieres?¿Qué día y a qué hora te viene
 *   bien?¿Qué día y a qué hora te viene bien?¿Podrías indicarme el día y la
 *   hora que prefieres?Dime el día y la hora y lo dejo listo.»
 *
 * Cinco veces la misma pregunta, pegadas sin espacios. Los modelos que razonan
 * sueltan a veces sus borradores en la respuesta final, y lo que ve la persona
 * del mostrador es un asistente que tartamudea. Pedirlo en el prompt no basta
 * —ya está pedido—, así que se limpia a la salida.
 *
 * Son DOS reglas, y las dos deliberadamente conservadoras:
 *
 *   1. Fuera las frases repetidas. Idénticas, o casi: se mide el solapamiento
 *      de palabras sobre el total (Jaccard) con el listón MUY alto. Hubo una
 *      versión anterior que medía sobre la frase más corta y con el listón más
 *      bajo, y se comía cosas que no debía: «Te llevo a inventario» y «Te llevo
 *      a caja» comparten tres de cuatro palabras y se fusionaban en una. Perder
 *      media respuesta es peor que repetirla.
 *
 *   2. Una sola pregunta. De la segunda interrogación en adelante, fuera. No es
 *      un parche contra el tartamudeo: el asistente tiene escrito en el prompt
 *      que pregunte una cosa a la vez, porque cuatro preguntas de golpe en el
 *      mostrador no se contestan, se cierran. Esto hace que se cumpla aunque el
 *      modelo no haga caso.
 *
 * Lo que NO hace es fusionar dos formas distintas de decir lo mismo. Se intentó
 * y el remedio salía más caro: cualquier umbral que junte «¿qué día te viene
 * bien?» con «¿podrías indicarme el día?» junta también cosas que no.
 */
export function sinRepetir(texto: string): string {
  const limpio = texto.trim();
  if (!limpio) return limpio;

  // Se corta DESPUÉS del signo de cierre, que es donde acaba la frase. En
  // castellano el «¿» abre, así que partir por él dejaría la pregunta coja.
  const frases = limpio
    .split(/(?<=[.!?…])/)
    .map((f) => f.trim())
    .filter(Boolean);

  if (frases.length < 2) return limpio;

  const vistas: Set<string>[] = [];
  const buenas: string[] = [];
  let yaHayPregunta = false;

  for (const frase of frases) {
    const esPregunta = /[?？]\s*$/.test(frase);
    if (esPregunta && yaHayPregunta) continue;

    const palabras = new Set(
      normalizar(frase)
        .replace(/[^a-z0-9ñ ]/g, '')
        .split(' ')
        .filter(Boolean),
    );

    /*
     * Las frases de una o dos palabras no se comparan. «Listo.», «Claro.» y
     * «Perfecto.» son demasiado cortas para que el parecido signifique nada, y
     * repetir un «claro» no molesta a nadie.
     */
    if (palabras.size > 2 && vistas.some((v) => jaccard(palabras, v) >= 0.85)) continue;

    vistas.push(palabras);
    buenas.push(frase);
    if (esPregunta) yaHayPregunta = true;
  }

  /*
   * Se vuelven a unir con un espacio. El modelo las pegaba sin separación
   * —«...quieres?¿Qué día...»— y eso solo ya se lee como un error.
   */
  return buenas.join(' ').trim();
}

/**
 * Cuánto se parecen dos frases: palabras en común sobre palabras en total.
 *
 * Sobre el TOTAL y no sobre la frase más corta, que es la diferencia que
 * importa: con el mínimo, una frase corta contenida en otra larga daba 1.0 y se
 * descartaba la larga, que era la que llevaba la información.
 */
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let comunes = 0;
  for (const palabra of a) if (b.has(palabra)) comunes += 1;
  return comunes / (a.size + b.size - comunes);
}
