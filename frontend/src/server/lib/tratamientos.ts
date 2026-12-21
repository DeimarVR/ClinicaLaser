import { prisma } from '@/server/lib/prisma';

/**
 * Convierte "Mesoterapia capilar" en "mesoterapia-capilar".
 *
 * Se quitan las tildes con `normalize('NFD')`, que separa la letra de su
 * acento, y luego se borran los acentos sueltos. Sin eso, "armonización"
 * quedaría como "armonizacin".
 */
export function aSlug(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * Añade -2, -3… hasta encontrar uno libre. El slug es único en la base.
 *
 * `excepto` es el tratamiento que se está editando: su propio slug no cuenta
 * como ocupado, para que guardarlo sin cambiar el nombre no lo vuelva
 * «trasplante-capilar-2».
 */
export async function slugLibre(base: string, excepto?: string): Promise<string> {
  const raiz = base || 'tratamiento';
  for (let intento = 0; intento < 50; intento += 1) {
    const candidato = intento === 0 ? raiz : `${raiz}-${intento + 1}`;
    const existe = await prisma.service.findUnique({ where: { slug: candidato }, select: { id: true } });
    if (!existe || existe.id === excepto) return candidato;
  }
  return `${raiz}-${Date.now()}`;
}
