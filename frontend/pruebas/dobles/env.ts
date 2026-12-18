export const env = {
  CLINIC_TIMEZONE: 'America/Bogota',
  CLINIC_NAME: 'Clinilaser',
  CLINIC_ADDRESS: 'Carrera 35 # 17-68, Pasto',
  CLINIC_WHATSAPP: '573009100015',
  /*
   * Reglas de agenda de EJEMPLO para que las pruebas recorran el código de
   * «quién atiende» y de los trasplantes. No son las de Clinilaser: las reales
   * se ponen en Vercel cuando la clínica las confirme.
   */
  SERVICIOS_DE_AUXILIAR: 'suero,mesoterapia,plasma rico,prp,cuero cabelludo,carboxiterapia,anticaida,anti caida,antiacida,peeling quimico antiedad,peeling antiedad',
  SERVICIOS_DE_ENFERMERIA: 'limpieza facial',
  DIA_SOLO_DE_TRASPLANTES: '0',
  TRASPLANTES_SOLO_FIN_DE_SEMANA: 'true',
  TRASPLANTE_OCUPA_EL_DIA: 'true',
  CONTROL_TRASPLANTE_AUXILIAR_HASTA_DIA: 7 as unknown as string,
  /* El aviso de la primera valoración, de EJEMPLO (el de Clinilaser está por definir). */
  AVISO_VALORACION_PRIMERA_VEZ: '🎁 ¡Tu valoración es gratuita gracias a nuestra promoción especial!\\nSi cancelas o no asistes, el reagendamiento tendrá un costo de $200.000 COP.',
  PUBLIC_WEB_URL: 'https://clinilaser.vercel.app',
  DATABASE_URL: 'postgresql://clinilaser@127.0.0.1:5433/clinilaser',
  JWT_SECRET: 'prueba',
  NODE_ENV: 'test',
  WHATSAPP_APP_SECRET: 'secreto-de-la-app',
  WHATSAPP_VERIFY_TOKEN: 'contrasena-del-webhook',
  /*
   * Corta a propósito: la prueba tiene que recorrer el camino de la espera
   * —si fuera 0 se apagaría y no se probaría nada— sin tardar cinco segundos
   * por cada ráfaga.
   */
  /* El mismo valor por defecto que el esquema real: el doble no lo aplica solo. */
  BOT_TRATAMIENTOS_SOLO_VALORACION: 'trasplante,injerto,implante',
  BOT_ESPERA_ANTES_DE_CONTESTAR_MS: 300 as unknown as string,
  /* El mismo valor por defecto que el esquema real: el doble no lo aplica solo. */
  REENGANCHE_DIAS: 7 as unknown as string,
} as Record<string, string>;
export default env;
export const googleConfigured = false;
export const instagramConfigured = false;
/**
 * Mutable a propósito (era `const false`).
 *
 * Con `const`, esbuild lo incrusta y `sendText` siempre devuelve
 * `{sent:false}` sin tocar la red: sirve para comprobar que el código no se
 * rompe cuando el envío falla, pero no deja probar el camino bueno. Con `let`
 * + `ponerWhatsappConfigurado(true)` el envío de verdad sale hacia
 * `graph.facebook.com`, que es donde el doble de `fetch` lo cuenta.
 */
export let whatsappConfigured = false;
export function ponerWhatsappConfigurado(valor: boolean): void {
  whatsappConfigured = valor;
}
/**
 * Mutable por el mismo motivo que `whatsappConfigured`.
 *
 * `fail()` decide con esto si añade a la respuesta el detalle crudo del error,
 * y lo que hay que poder probar es justo el caso de PRODUCCIÓN: que el código
 * del fallo llegue al mostrador incluso cuando el detalle NO se manda. Con una
 * constante en `false` solo se podía probar el caso de desarrollo, que es el
 * único en el que la pantalla ya decía algo.
 */
export let isProd = false;
export function ponerProduccion(valor: boolean): void {
  isProd = valor;
}
export const isDev = true;
