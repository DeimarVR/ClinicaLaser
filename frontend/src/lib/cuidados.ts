/**
 * LOS CUIDADOS DESPUÉS DE CADA TRATAMIENTO, para la página /cuidados y para
 * el enlace que manda el bot.
 *
 * VACÍO A PROPÓSITO. Salen de las hojas de recomendaciones que la clínica le
 * entrega al paciente después de cada tratamiento: son indicaciones médicas y
 * tienen que ser las de Clinilaser, palabra por palabra. PENDIENTE: pedírselas.
 * Mientras no haya ninguna, la página dice que se pregunten por WhatsApp y el
 * bot no manda el enlace.
 *
 * Cada protocolo ordena la hoja para leerla en el celular: qué es normal, qué
 * hacer en casa y qué evitar, con el plazo de cada cosa resaltado. Lo que va
 * entre **dobles asteriscos** se pinta en negrita (los plazos).
 */

export type TipoDeBloque = 'hacer' | 'evitar' | 'pasos' | 'info';

export interface ItemDeCuidado {
  texto: string;
  /** Una lista dentro del punto («aplica solo estos productos: …»). */
  sub?: string[];
}

export interface BloqueDeCuidado {
  titulo: string;
  tipo: TipoDeBloque;
  /** Cuánto dura lo de este bloque, si no es lo mismo que todo el protocolo. */
  plazo?: string;
  /** Una frase antes de la lista. */
  intro?: string;
  items: Array<string | ItemDeCuidado>;
  /** Una frase después de la lista. */
  nota?: string;
}

export interface ProtocoloDeCuidado {
  /** El ancla: /cuidados#trasplante-capilar */
  id: string;
  nombre: string;
  /** Como lo dice el bot: «los cuidados después de su …». */
  corto: string;
  zona: 'capilar' | 'facial';
  /** El plazo general, en la etiqueta de la tarjeta. */
  plazo?: string;
  /** Lo que el centro escribió en negrita arriba de la hoja. */
  aviso?: string;
  normal: string;
  bloques: BloqueDeCuidado[];
}

export const PROTOCOLOS_DE_CUIDADO: ProtocoloDeCuidado[] = [];

/** ¿Hay hojas de cuidados publicadas? Sin ninguna, no se manda el enlace. */
export function hayCuidadosPublicados(): boolean {
  return PROTOCOLOS_DE_CUIDADO.length > 0;
}

/** «**7 días**» → partes para pintar en negrita. */
export function partesConNegrita(texto: string): Array<{ texto: string; negrita: boolean }> {
  return texto
    .split(/(\*\*[^*]+\*\*)/)
    .filter(Boolean)
    .map((parte) =>
      parte.startsWith('**') && parte.endsWith('**')
        ? { texto: parte.slice(2, -2), negrita: true }
        : { texto: parte, negrita: false },
    );
}

/**
 * EL PROTOCOLO DE UN TRATAMIENTO, por su nombre o por lo que escribió el
 * paciente (el bot manda el enlace a los cuidados de SU tratamiento). Se
 * busca el protocolo cuyo nombre o ancla aparece en el texto. Null si no hay
 * hoja para ese: entonces el enlace va a la página entera.
 */
export function protocoloDeCuidadoPara(texto: string | null | undefined): ProtocoloDeCuidado | null {
  const plano = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const t = plano(String(texto ?? ''));
  if (!t) return null;
  return (
    PROTOCOLOS_DE_CUIDADO.find((p) => {
      const claves = [p.nombre, p.corto, p.id.replace(/-/g, ' ')].map(plano).filter(Boolean);
      return claves.some((clave) => t.includes(clave));
    }) ?? null
  );
}
