import { env } from '@/server/config/env';
import { createLogger } from '@/server/lib/logger';
import { MEMBRETE } from '@/lib/facturacion';

const log = createLogger('correo');

/**
 * MANDAR UN CORREO, por Resend (5/11). Lo primero que lo usa es la factura en
 * PDF que piden los pacientes.
 *
 * Está listo pero apagado hasta que se configure el correo del dominio: sin
 * `RESEND_API_KEY` y `CORREO_REMITENTE` no se intenta nada y quien llama le
 * dice a la persona que falta configurarlo. Es una llamada HTTP y no una
 * librería de SMTP a propósito: no suma dependencias y funciona igual en
 * Vercel, donde los puertos de correo suelen estar cerrados.
 */

export function correoConfigurado(): boolean {
  return Boolean(env.RESEND_API_KEY && env.CORREO_REMITENTE);
}

export interface Adjunto {
  nombre: string;
  contenido: Uint8Array;
}

export type ResultadoCorreo = { enviado: true; id: string | null } | { enviado: false; motivo: string };

export async function enviarCorreo(datos: {
  para: string;
  asunto: string;
  html: string;
  texto: string;
  adjuntos?: Adjunto[];
}): Promise<ResultadoCorreo> {
  if (!correoConfigurado()) return { enviado: false, motivo: 'el correo del centro no está configurado' };
  try {
    const respuesta = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.CORREO_REMITENTE,
        to: [datos.para],
        reply_to: env.CORREO_RESPONDER_A || MEMBRETE.correo || undefined,
        subject: datos.asunto,
        html: datos.html,
        text: datos.texto,
        attachments: (datos.adjuntos ?? []).map((a) => ({
          filename: a.nombre,
          content: Buffer.from(a.contenido).toString('base64'),
        })),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const cuerpo = (await respuesta.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
    if (!respuesta.ok) {
      /* El cuerpo de error de Resend no lleva datos del paciente: se puede anotar. */
      log.warn('Resend no aceptó el correo', { estado: respuesta.status, detalle: String(cuerpo.message ?? cuerpo.name ?? '').slice(0, 160) });
      return { enviado: false, motivo: motivoLegible(respuesta.status, cuerpo.message) };
    }
    return { enviado: true, id: cuerpo.id ?? null };
  } catch (fallo) {
    log.warn('no se pudo mandar el correo', { detalle: String(fallo).slice(0, 160) });
    return { enviado: false, motivo: 'no hubo conexión con el servicio de correo; intente de nuevo en un momento' };
  }
}

function motivoLegible(estado: number, mensaje?: string): string {
  if (estado === 401 || estado === 403) return 'la clave del correo del centro no es válida o el dominio no está verificado';
  if (estado === 422) return `el servicio de correo rechazó el envío (${String(mensaje ?? 'datos no válidos').slice(0, 100)})`;
  if (estado === 429) return 'se mandaron demasiados correos seguidos; intente de nuevo en un minuto';
  return `el servicio de correo respondió con un error (${estado})`;
}
