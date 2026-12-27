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
  /** AAAA-MM-DD de la atención, si se sabe; si no, vacía y vale la de subida. */
  fecha: string;
  /** Cómo estaba antes de cada cambio, de la más nueva a la más vieja. Nada se borra al editar. */
  versiones: VersionDeHistoria[];
  /** Quién hizo el último cambio en el panel y cuándo. */
  editadoPor: string | null;
  editadoEn: string | null;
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

/** Una versión anterior: el archivo como quedó, quién lo dejó así y cuándo. */
export interface VersionDeHistoria {
  ruta: string;
  tamano: number;
  por: string | null;
  en: string;
}

/** «09-11-2026 2da PRP.doc» → «2026-11-09»: la clínica nombra cada Word con su fecha. */
export function fechaDelNombre(nombre: string): string {
  const m = /(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/. ]\s*(20\d{2})/.exec(nombre);
  if (!m) return '';
  const [dia, mes] = [Number(m[1]), Number(m[2])];
  if (dia < 1 || dia > 31 || mes < 1 || mes > 12) return '';
  return `${m[3]}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

/** El día de la atención; si no se sabe, el día en que se subió. */
export function fechaDeHistoria(h: Pick<HistoriaWord, 'fecha' | 'createdAt'>): string {
  return h.fecha || h.createdAt.slice(0, 10);
}

/** Un paciente en la lista de historias de Control de pacientes. */
export interface PacienteConHistoria {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
  historias: number;
  ultima: string | null;
}

/* ── Traer de una vez las historias que la clínica tenía en su computador ── */

/** Lo que viene en `historias.json` dentro del zip. */
export interface PersonaPorTraer {
  clave: string;
  nombre: string;
  documento: string;
  celular: string;
  nacimiento: string;
  /** Lo que hay que revisar con la clínica («la misma cédula que…»). Queda en las notas del paciente. */
  avisos: string[];
  /**
   * `comunes`: las imágenes repetidas en casi todos los Word (logo y sello) van
   * una sola vez en el zip, y aquí dice cuál va en cada sitio: 188 MB quedan en 4.
   */
  archivos: Array<{ en: string; nombre: string; fecha: string; comunes?: Record<string, string> }>;
}

export interface CandidatoParaHistoria {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
  /** Por qué se propone: «cédula», «celular», «nombre». */
  porque: string[];
}

export interface PersonaCruzada {
  clave: string;
  /** La ficha que es, sin duda. Vacía si hay que escoger o si es alguien nuevo. */
  seguro: string | null;
  /** El celular con que está en el calendario: vale más que el del Word (27/12, juan). */
  celularDeSuCita: string | null;
  candidatos: CandidatoParaHistoria[];
}
