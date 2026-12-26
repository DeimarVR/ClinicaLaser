/**
 * LA HISTORIA CLÍNICA EN WORD (26/12): los Word que la clínica ya tiene de cada
 * paciente, guardados en su ficha. Se guardan junto a los formatos clínicos
 * (`ClinicalForm`) con esta clave, y el archivo va en el almacenamiento privado.
 */
export const CLAVE_WORD = 'word';

export const TIPOS_WORD = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
} as const;

export interface HistoriaWord {
  id: string;
  nombre: string;
  ruta: string;
  tamano: number;
  subidoPor: string | null;
  createdAt: string;
}

/**
 * El tipo sale de la extensión: en un computador sin Office el navegador no
 * reconoce el Word y lo manda sin tipo.
 */
export function tipoDeWord(nombre: string): string | null {
  const ext = nombre.toLowerCase().split('.').pop();
  return ext === 'docx' || ext === 'doc' ? TIPOS_WORD[ext] : null;
}

/** El .doc de antes de 2007 no se puede mostrar en el navegador: solo se descarga. */
export function seVeEnPantalla(nombre: string): boolean {
  return /\.docx$/i.test(nombre);
}
