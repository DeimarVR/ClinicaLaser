import { env } from '@/server/config/env';
import { prisma } from '@/server/lib/prisma';
import { esLineaDeOtroMedico, filtroDeLinea } from '../whatsapp/lineas';

/**
 * EL SALUDO DE BIENVENIDA (26/12), con las palabras de la clínica. Es el único
 * mensaje del bot con emojis. Lo recibe quien le escribe por primera vez a la
 * doctora; en la línea del doctor no sale, porque habla de salud capilar.
 */
export const BIENVENIDA = [
  '👋 ¡Hola! Bienvenido(a) a Cliniláser Capilar 💙✨',
  '🧑🏻‍⚕️ Somos especialistas en salud capilar y tratamientos contra la caída del cabello.',
  '💬 Cuéntenos, ¿en qué podemos ayudarle? ¿Desea información o agendar su valoración? 📅',
].join('\n\n');

/**
 * ¿Le toca el saludo? Solo si en este chat no hay NADA de antes: ni un mensaje
 * suyo, ni un recordatorio, ni algo que le escribió recepción.
 */
export async function leTocaLaBienvenida(clave: string, bsuid: string | null, deAhora: string[]): Promise<boolean> {
  if (!env.BOT_SALUDO_DE_BIENVENIDA || esLineaDeOtroMedico()) return false;
  const deAntes = await prisma.whatsappMessage.findFirst({
    where: {
      ...(await filtroDeLinea()),
      wamid: { notIn: deAhora },
      OR: [{ fromPhone: clave }, ...(bsuid ? [{ fromUserId: bsuid }] : [])],
    },
    select: { id: true },
  });
  return !deAntes;
}

const PALABRAS_DE_SALUDO =
  /^(h?ola+s?|holi+s?|buen|buen[oa]s?|bnas?|bnos?|bns|wenas|dias?|tardes?|noches?|saludos|cordial|que|tal|como|estan?|muy|doctora|dra|senorita|clinilaser|capilar)$/;

/** «Hola», «Buenas tardes doctora 👋»: saludó y nada más, así que el saludo ya le contesta. */
export function soloSaludo(texto: string): boolean {
  const palabras = texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (!palabras.length) return true;
  return palabras.length <= 7 && palabras.every((p) => PALABRAS_DE_SALUDO.test(p));
}
