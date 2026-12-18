import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '@/server/config/env';

/**
 * El pase que ata una confirmación a la propuesta que la provocó.
 *
 * El asistente, antes de tocar la base, enseña un resumen y espera un sí. Pero
 * el servidor no recordaba haber propuesto nada: al llegar el sí solo miraba
 * que la herramienta existiera, que fuera de las que escriben y que los
 * parámetros encajaran. Cualquiera con sesión podía mandar directamente una
 * confirmación de algo que nunca se le propuso, y el servidor la daba por
 * aceptada.
 *
 * Hoy eso no es una escalada de privilegios —la escritura real pasa por la
 * misma ruta que esa persona ya podía llamar—, pero rompe dos cosas que sí
 * importan: la garantía de «nada se escribe sin que alguien lo haya visto
 * escrito» la sostenía el navegador y no el servidor, y no quedaba forma de
 * responder «¿quién autorizó esta salida?». Y en cuanto una acción de escribir
 * se ejecute EN el servidor —como pasará el día que exista cambiar el estado
 * de una cita—, ese hueco se convierte en cancelar la cita de cualquier
 * paciente sin que nadie confirme nada.
 *
 * El pase no es un secreto que haya que guardar en ninguna parte: va firmado,
 * así que el servidor puede comprobarlo sin recordar nada. Lleva dentro quién,
 * qué, con qué datos y hasta cuándo.
 */

/**
 * Diez minutos. Es de sobra para leer un resumen y decir que sí, y evita que un
 * pase se quede dando vueltas en una pestaña abierta toda la tarde.
 */
const VIDA_MS = 10 * 60_000;

/**
 * Los parámetros, escritos siempre igual.
 *
 * Con `JSON.stringify` a secas, el mismo objeto con las claves en otro orden da
 * otro texto y por tanto otra firma: el pase dejaría de valer por un detalle
 * que no cambia nada. Se ordenan las claves antes de firmar.
 */
function estable(valor: unknown): string {
  if (valor === null || typeof valor !== 'object') return JSON.stringify(valor) ?? 'null';
  if (Array.isArray(valor)) return `[${valor.map(estable).join(',')}]`;
  const entradas = Object.entries(valor as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([clave, v]) => `${JSON.stringify(clave)}:${estable(v)}`);
  return `{${entradas.join(',')}}`;
}

function firma(cuerpo: string): string {
  return createHmac('sha256', env.JWT_SECRET).update(cuerpo, 'utf8').digest('hex');
}

function cuerpoDe(
  usuario: string,
  type: string,
  params: Record<string, unknown>,
  vence: number,
): string {
  return `${usuario}|${type}|${estable(params)}|${vence}`;
}

/** Firma la propuesta que se le acaba de enseñar a la persona. */
export function firmarPase(
  usuario: string,
  type: string,
  params: Record<string, unknown>,
): string {
  const vence = Date.now() + VIDA_MS;
  return `${vence}.${firma(cuerpoDe(usuario, type, params, vence))}`;
}

/**
 * ¿Este sí corresponde a esa propuesta, de esta persona, y sigue vigente?
 *
 * Los parámetros que se comprueban son los MISMOS que se van a ejecutar: si
 * alguien cambia la cantidad entre el resumen y el sí, el pase deja de cuadrar.
 * Es justo lo que hay que impedir —el resumen que se leyó decía otra cosa—.
 */
export function paseValido(
  pase: string | undefined,
  usuario: string,
  type: string,
  params: Record<string, unknown>,
): boolean {
  if (!pase) return false;

  const corte = pase.indexOf('.');
  if (corte === -1) return false;

  const vence = Number(pase.slice(0, corte));
  if (!Number.isFinite(vence) || vence < Date.now()) return false;

  const recibida = pase.slice(corte + 1);
  const esperada = firma(cuerpoDe(usuario, type, params, vence));
  if (recibida.length !== esperada.length) return false;

  try {
    // En tiempo constante: con un `===`, lo que tarda en fallar va diciendo
    // cuántos caracteres iniciales eran correctos.
    return timingSafeEqual(Buffer.from(recibida, 'hex'), Buffer.from(esperada, 'hex'));
  } catch {
    return false;
  }
}
