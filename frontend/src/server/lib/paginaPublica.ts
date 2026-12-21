import { revalidatePath } from 'next/cache';

// Va aparte de `tratamientos.ts` para que las pruebas puedan usar el slug sin
// arrastrar el servidor de Next.

/**
 * Que la página pública muestre ya el cambio.
 *
 * La portada se regenera cada 5 minutos y la página de cada tratamiento cada
 * 10. Sin esto, quien acababa de crear un tratamiento abría la página, no lo
 * veía y pensaba que no se había guardado (21/12, primer tratamiento de
 * Clinilaser). Se refresca todo lo que cuelga del layout —portada, pie,
 * reservar y las páginas de cada tratamiento— y el mapa del sitio.
 */
export function refrescarLaPaginaPublica(): void {
  try {
    revalidatePath('/', 'layout');
    revalidatePath('/sitemap.xml');
  } catch {
    /* Fuera de Next (las pruebas) no hay caché que refrescar. */
  }
}
