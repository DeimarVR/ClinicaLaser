import { env } from '@/server/config/env';
import { HttpError } from '@/server/lib/httpError';
import { createLogger } from '@/server/lib/logger';

const log = createLogger('whatsapp-numeros');

/**
 * LOS NÚMEROS DE LA CUENTA DE WHATSAPP (26/12), para conectar el del doctor
 * desde el panel sin copiar identificadores a mano de Meta.
 *
 * Todo va con el token del sistema (`WHATSAPP_ACCESS_TOKEN`), que nunca sale
 * del servidor: el panel solo ve números, nombres y estados.
 */

const grafo = (ruta: string) => `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${ruta}`;

function token(): string {
  const t = env.WHATSAPP_ACCESS_TOKEN;
  if (!t) throw HttpError.serviceUnavailable('WhatsApp no está configurado en Vercel (falta el token).');
  return t;
}

async function pedir<T>(url: string, init: RequestInit = {}): Promise<T> {
  const respuesta = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  const texto = await respuesta.text();
  if (!respuesta.ok) {
    /* El mensaje de Meta tal cual: es el que dice qué arreglar. Nunca lleva el token. */
    const mensaje = /"message"\s*:\s*"([^"]+)"/.exec(texto)?.[1] ?? texto.slice(0, 200);
    log.warn('Meta rechazó la consulta', { status: respuesta.status, mensaje: mensaje.slice(0, 200) });
    throw new HttpError(502, `Meta respondió: ${mensaje}`, 'meta');
  }
  return JSON.parse(texto) as T;
}

/**
 * La cuenta de WhatsApp de Clinilaser Capilar en Meta, la del 314. No es secreta.
 *
 * El token del centro llega a todas las cuentas de su negocio, y entonces Meta
 * no dice cuáles: al conectar al doctor (29/12) las plantillas no se copiaron
 * por eso. Solo se usa cuando ni la configuración ni el token la dicen.
 */
const CUENTA_DEL_CENTRO = '1176124464827077';

/** Las cuentas de WhatsApp a las que llega el token. */
export async function cuentas(): Promise<string[]> {
  const propias = (env.WHATSAPP_BUSINESS_ACCOUNT_ID ?? '')
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter((x) => /^\d{5,30}$/.test(x));
  if (propias.length) return propias;
  const t = token();
  const datos = await pedir<{
    data?: { granular_scopes?: Array<{ scope: string; target_ids?: string[] }> };
  }>(grafo(`debug_token?input_token=${encodeURIComponent(t)}`));
  const ids = new Set<string>();
  for (const g of datos.data?.granular_scopes ?? []) {
    if (g.scope === 'whatsapp_business_management' || g.scope === 'whatsapp_business_messaging') {
      for (const id of g.target_ids ?? []) ids.add(id);
    }
  }
  return ids.size ? [...ids] : [CUENTA_DEL_CENTRO];
}

export interface NumeroDeMeta {
  /** El «Identificador del número de teléfono». */
  id: string;
  cuenta: string;
  numero: string;
  nombre: string | null;
  /** CONNECTED, PENDING, … tal como lo dice Meta. */
  estado: string | null;
  calidad: string | null;
  verificacion: string | null;
}

/** Todos los números que el token puede usar, de todas sus cuentas. */
export async function numerosDeLaCuenta(): Promise<NumeroDeMeta[]> {
  const salida: NumeroDeMeta[] = [];
  for (const cuenta of await cuentas()) {
    const datos = await pedir<{
      data?: Array<{
        id: string;
        display_phone_number?: string;
        verified_name?: string;
        status?: string;
        quality_rating?: string;
        code_verification_status?: string;
      }>;
    }>(
      grafo(
        `${cuenta}/phone_numbers?fields=id,display_phone_number,verified_name,status,quality_rating,code_verification_status&limit=50`,
      ),
    ).catch((fallo: unknown) => {
      log.warn('no se pudieron leer los números de una cuenta', { detalle: String(fallo).slice(0, 160) });
      return { data: [] };
    });
    for (const n of datos.data ?? []) {
      salida.push({
        id: n.id,
        cuenta,
        numero: n.display_phone_number ?? '',
        nombre: n.verified_name ?? null,
        estado: n.status ?? null,
        calidad: n.quality_rating ?? null,
        verificacion: n.code_verification_status ?? null,
      });
    }
  }
  return salida;
}

/**
 * Deja el número listo para la Cloud API: lo registra con el PIN de dos pasos
 * y suscribe la app a su cuenta para que lleguen sus mensajes al webhook.
 *
 * El PIN lo escribe quien administra, en el panel; no se guarda en ninguna
 * parte. Si el número ya tenía PIN, es ese; si no, queda puesto este.
 */
export async function conectarNumero(phoneId: string, pin: string, cuenta: string | null): Promise<void> {
  if (!/^\d{6}$/.test(pin)) throw HttpError.badRequest('El PIN son 6 números.');
  await pedir(grafo(`${encodeURIComponent(phoneId)}/register`), {
    method: 'POST',
    body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
  });
  if (cuenta && /^\d{5,30}$/.test(cuenta)) {
    await pedir(grafo(`${cuenta}/subscribed_apps`), { method: 'POST' }).catch((fallo: unknown) =>
      log.warn('el número quedó registrado pero no se pudo suscribir la app a su cuenta', {
        detalle: String(fallo).slice(0, 160),
      }),
    );
  }
}

let delCentro: { hasta: number; numero: string } | null = null;

/**
 * Qué número está de verdad detrás de `WHATSAPP_PHONE_NUMBER_ID`, según Meta.
 *
 * El panel mostraba el WhatsApp que se le da a la gente (el 318) como si fuera
 * el conectado, y el conectado era otro, el 314 (28/12). Nulo si Meta no contesta.
 */
export async function numeroDelCentroEnMeta(): Promise<string | null> {
  if (!env.WHATSAPP_PHONE_NUMBER_ID || !env.WHATSAPP_ACCESS_TOKEN) return null;
  if (delCentro && delCentro.hasta > Date.now()) return delCentro.numero;
  try {
    const { display_phone_number } = await pedir<{ display_phone_number?: string }>(
      grafo(`${env.WHATSAPP_PHONE_NUMBER_ID}?fields=display_phone_number`),
    );
    const numero = (display_phone_number ?? '').replace(/\D/g, '');
    if (!numero) return null;
    delCentro = { hasta: Date.now() + 10 * 60_000, numero };
    return numero;
  } catch {
    return null;
  }
}
