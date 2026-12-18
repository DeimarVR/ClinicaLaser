import { redirect } from 'next/navigation';

/**
 * Esta pantalla se mudó: ahora es la pestaña «Web» de `/admin/whatsapp`.
 *
 * Lo que había aquí —la bandeja del formulario de contacto de la web— vive en
 * `src/components/admin/BandejaWeb.tsx` y se pinta dentro de la pantalla de
 * WhatsApp. El motivo de la mudanza es el menú lateral: «Mensajes» y «WhatsApp»
 * eran dos ítems distintos para la misma pregunta —«¿alguien escribió y falta
 * contestarle?»— y dos sitios donde mirar es la forma más segura de que uno de
 * los dos se deje de mirar.
 *
 * EL ARCHIVO NO SE BORRA, Y ESO ES EL PUNTO. Borrarlo dejaría un 404 en:
 *
 *  · los marcadores del navegador del mostrador, que es donde recepción guarda
 *    las pantallas que usa todos los días;
 *  · el asistente del panel, que navega a `/admin/mensajes` por su tabla de
 *    rutas (`src/lib/accionDelAsistente.ts` y `herramientas.ts` del servidor);
 *  · cualquier enlace viejo que ande por un chat o un correo.
 *
 * Un 404 en el panel no se lee como «esto se movió», se lee como «el sistema se
 * rompió», y lo que pasa después es una llamada. Con la redirección, quien entre
 * por el camino viejo acaba en la pestaña correcta sin enterarse de que algo
 * cambió.
 *
 * Es un componente de servidor a propósito: `redirect()` de Next contesta con un
 * 307 antes de mandar nada al navegador, así que no se descarga una pantalla para
 * tirarla a la basura ni se ve el parpadeo de una página vacía. Hacerlo con
 * `useRouter` en el cliente sería lo contrario.
 *
 * `?bandeja=web` es lo que deja la pantalla de WhatsApp en la pestaña que esta
 * dirección prometía. Sin ese parámetro la redirección llevaría a la pestaña de
 * WhatsApp y los mensajes de la web volverían a quedar a un clic de distancia que
 * nadie sabe que hay que dar.
 */
/**
 * LO QUE ESTO HACE DE VERDAD, comprobado y no supuesto: no es un 307.
 *
 * `redirect()` en una página de App Router normalmente contesta con un 307 y su
 * cabecera `Location`. Aquí no, y hay un motivo: el layout de `/admin` es un
 * componente de cliente, así que Next empieza a enviar el armazón del panel antes
 * de renderizar esta página. Cuando llega el `redirect()`, la respuesta ya salió
 * con un 200 y lo único que puede hacer Next es meter la orden de redirigir
 * dentro del paquete de React para que la ejecute su enrutador en el navegador.
 *
 * Se probó con `export const dynamic = 'force-dynamic'` para forzar el 307 y NO
 * cambia nada: sigue siendo 200 más redirección en el cliente. Así que la marca
 * se quitó —no servía y costaba una invocación de función por visita— y la página
 * se queda prerenderizada y servida desde caché, que es lo más barato.
 *
 * ¿Basta? Para lo que hay que resolver, sí: el panel entero es una aplicación de
 * JavaScript detrás de un login —sin JavaScript no se ve ni la lista de
 * pacientes—, así que todo el que llegue aquí tiene el enrutador funcionando y
 * acaba en la pestaña correcta. Lo que NO se consigue es una redirección que vean
 * un `curl`, un buscador o un cliente sin JavaScript, y eso aquí no le importa a
 * nadie: es una dirección privada.
 *
 * Si algún día hiciera falta el 307 de verdad, el sitio es `redirects()` en
 * `next.config.mjs`, que actúa antes del enrutado y no cuesta una función.
 */
export default function MensajesPage() {
  redirect('/admin/whatsapp?bandeja=web');
}
