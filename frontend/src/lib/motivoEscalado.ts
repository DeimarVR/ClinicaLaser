/**
 * EL MOTIVO QUE SE GUARDA TIENE DOS LECTORES, Y NO LEEN LO MISMO.
 *
 * En la bandeja, `needsHumanReason` es la instrucción para quien está en el
 * mostrador: «esta conversación la tienes que atender tú, y por esto». Quien
 * la lee está con un paciente delante y necesita saber qué hacer, no qué pasó
 * por dentro.
 *
 * Pero ese mismo campo es lo único que queda escrito cuando algo se rompe. Una
 * conversación marcada con «La IA falló (proveedor).» y nada más esconde
 * debajo tres averías distintas con tres arreglos distintos, y distinguirlas
 * obligaba a tener los logs de Vercel abiertos en el minuto exacto.
 *
 * La solución es que el campo lleve las dos cosas, separadas por una marca:
 * delante la frase para el mostrador, detrás el detalle técnico. Las rutas que
 * pintan la bandeja devuelven solo la parte de delante —recepción nunca ve un
 * «HTTP 429 tokens/rate_limit_exceeded»—, y el detalle sigue guardado en la
 * base para quien vaya a arreglarlo.
 *
 * La marca lleva un salto de línea y unos corchetes raros a propósito: tiene
 * que ser algo que no pueda aparecer por casualidad en una frase escrita en
 * español, porque de eso depende que no se corte texto de verdad.
 */

export const MARCA_TECNICA = '\n⟦téc⟧ ';

/** Pega el detalle técnico detrás de la frase que lee el mostrador. */
export function motivoConDetalle(humano: string, tecnico?: string | null): string {
  const limpio = (tecnico ?? '').trim();
  return limpio ? `${humano}${MARCA_TECNICA}${limpio}` : humano;
}

/** Lo que ve recepción: la frase de delante, sin nada técnico detrás. */
export function parteHumana(motivo: string | null | undefined): string | null {
  if (!motivo) return null;
  const corte = motivo.indexOf(MARCA_TECNICA);
  const humano = (corte === -1 ? motivo : motivo.slice(0, corte)).trim();
  return humano || null;
}

/** Lo que mira quien va a arreglarlo. No se pinta en ninguna pantalla. */
export function parteTecnica(motivo: string | null | undefined): string | null {
  if (!motivo) return null;
  const corte = motivo.indexOf(MARCA_TECNICA);
  if (corte === -1) return null;
  return motivo.slice(corte + MARCA_TECNICA.length).trim() || null;
}

/**
 * Junta varios motivos en uno, cada parte con la suya.
 *
 * Hace falta porque los motivos se acumulan: el bot falla Y además no se pudo
 * entregar la respuesta. Juntándolos a lo bruto, el detalle técnico del primero
 * se quedaría en medio y se llevaría por delante —al recortar— la frase del
 * segundo, que es justo la que tenía que leer recepción.
 */
export function juntarMotivos(...motivos: Array<string | null | undefined>): string | undefined {
  const humanos: string[] = [];
  const tecnicos: string[] = [];

  for (const motivo of motivos) {
    const humano = parteHumana(motivo);
    const tecnico = parteTecnica(motivo);
    if (humano && !humanos.includes(humano)) humanos.push(humano);
    if (tecnico && !tecnicos.includes(tecnico)) tecnicos.push(tecnico);
  }

  if (!humanos.length && !tecnicos.length) return undefined;
  return motivoConDetalle(humanos.join(' · '), tecnicos.join(' · ')) || undefined;
}
