import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { env } from '@/server/config/env';

/**
 * CIFRAR UN SECRETO ANTES DE GUARDARLO EN LA BASE (26/12).
 *
 * Nació para el token de un número conectado con coexistencia: Meta lo entrega
 * una sola vez, al terminar la conexión, y con él se manda y se recibe por ese
 * número. Tiene que quedar guardado —no hay de dónde volver a sacarlo—, pero en
 * claro sería que cualquiera con una copia de la base (un respaldo, una consulta
 * de soporte) pudiera escribirle a los pacientes desde el número del médico.
 *
 * AES-256-GCM: además de esconder el texto, detecta si alguien lo tocó. Un
 * valor alterado no se descifra «a otra cosa»: falla.
 *
 * LA LLAVE sale de `JWT_SECRET` con HKDF y una etiqueta propia, así que no es
 * la misma llave de las sesiones aunque nazca del mismo secreto, y no hay una
 * variable más que poner en Vercel. Lo que cuesta: si algún día se cambia
 * `JWT_SECRET`, los tokens guardados dejan de leerse y hay que volver a
 * conectar el número desde Configuración › Médicos. Es el mismo día en que
 * todos vuelven a iniciar sesión, así que no pasa sin que nadie lo note.
 */

const VERSION = 'v1';

function llave(): Buffer {
  const secreto = env.JWT_SECRET;
  if (!secreto) throw new Error('Falta JWT_SECRET: sin él no hay con qué cifrar');
  return Buffer.from(hkdfSync('sha256', secreto, 'clinilaser', 'whatsapp-token-de-linea', 32));
}

/** Cifra un texto. Cada llamada da un resultado distinto aunque el texto sea el mismo. */
export function cifrar(texto: string): string {
  const iv = randomBytes(12);
  const cifrador = createCipheriv('aes-256-gcm', llave(), iv);
  const cuerpo = Buffer.concat([cifrador.update(texto, 'utf8'), cifrador.final()]);
  const sello = cifrador.getAuthTag();
  return [VERSION, iv.toString('base64url'), sello.toString('base64url'), cuerpo.toString('base64url')].join('.');
}

/** Descifra lo que salió de `cifrar`. Null si no se puede: llave cambiada, valor tocado o basura. */
export function descifrar(guardado: string | null | undefined): string | null {
  if (!guardado) return null;
  const partes = guardado.split('.');
  if (partes.length !== 4 || partes[0] !== VERSION) return null;
  try {
    const [, iv, sello, cuerpo] = partes;
    const descifrador = createDecipheriv('aes-256-gcm', llave(), Buffer.from(iv, 'base64url'));
    descifrador.setAuthTag(Buffer.from(sello, 'base64url'));
    return Buffer.concat([descifrador.update(Buffer.from(cuerpo, 'base64url')), descifrador.final()]).toString('utf8');
  } catch {
    return null;
  }
}
