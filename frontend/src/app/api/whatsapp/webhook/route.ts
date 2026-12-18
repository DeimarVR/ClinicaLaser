import { NextResponse, type NextRequest } from 'next/server';
import { createLogger } from '@/server/lib/logger';
import { recibir, retoDeVerificacion } from '@/server/modules/whatsapp/webhook.service';
import { atenderEntrantes, atenderPendientes } from '@/server/modules/bot/whatsapp';

const log = createLogger('whatsapp-webhook');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Hasta un minuto para esta ruta.
 *
 * Contestar lleva una o dos llamadas a Groq, y cada una puede tardar hasta
 * veinte segundos. Con el límite por defecto, la función se cortaba en mitad de
 * la respuesta: el mensaje quedaba guardado pero el paciente no recibía nada y
 * en los logs no había ni un error, solo el corte.
 *
 * Se contesta DENTRO de la petición, sin trabajo en segundo plano, porque en
 * Vercel una función que ya respondió se puede congelar en cualquier momento y
 * lo que quede a medias no se termina. Que Meta espere unos segundos es
 * preferible a que el paciente espere para siempre, y si Meta reintenta por
 * tardanza el `wamid` único impide que se conteste dos veces.
 */
export const maxDuration = 60;

/**
 * El webhook de WhatsApp: `/api/whatsapp/webhook`.
 *
 * Es la única ruta del proyecto que atiende a un desconocido sin sesión: la
 * llama Meta desde sus servidores, no el navegador de nadie. El candado no es
 * un token de usuario sino la firma del cuerpo (ver `webhook.service.ts`).
 *
 * En Meta se da de alta así:
 *   URL      https://clinilaser.vercel.app/api/whatsapp/webhook
 *   Token    el mismo valor que WHATSAPP_VERIFY_TOKEN
 *   Campos   messages
 */

/**
 * El saludo inicial. Meta lo manda UNA vez, al pulsar «Verificar y guardar».
 *
 * La respuesta va en TEXTO PELADO y nada más. Devolver `{"challenge": "..."}`
 * —que es lo que hacen todas las demás rutas del proyecto— hace que Meta
 * rechace el webhook sin decir por qué: compara su reto con el cuerpo entero,
 * y las comillas y las llaves ya no lo dejan cuadrar.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const reto = retoDeVerificacion(req.nextUrl.searchParams);

  if (reto === null) {
    log.warn('verificación rechazada', {
      modo: req.nextUrl.searchParams.get('hub.mode'),
      // El token que llegó NO se escribe en el log: si alguien está probando
      // contraseñas, el log acabaría siendo la lista de intentos.
    });
    return new NextResponse('no', { status: 403 });
  }

  log.info('webhook verificado por Meta');
  return new NextResponse(reto, {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

/**
 * Los mensajes que entran.
 *
 * El código de estado aquí no es decorativo, porque Meta REINTENTA todo lo que
 * no sea 200:
 *
 *   · 200 cuando el mensaje quedó guardado, y también cuando la firma no
 *     cuadra o el cuerpo no es JSON. Esos dos casos no se arreglan
 *     reintentando: reintentar sería que Meta insista con lo mismo durante
 *     horas. Se descarta y se anota en el log.
 *
 *   · 500 cuando falla la base de datos. Aquí sí interesa el reintento —es la
 *     única forma de no perder lo que escribió el paciente—, y es seguro
 *     precisamente porque el `wamid` es único: el reintento que llegue después
 *     de un guardado a medias no duplica nada.
 *
 *   · 503 cuando falta WHATSAPP_APP_SECRET. Sin el secreto no se puede
 *     distinguir a Meta de cualquiera que descubra esta URL, y aceptar a
 *     ciegas convertiría el bot en una forma de hacer que la clínica le mande
 *     WhatsApps a números ajenos. Se contesta 503 y no 200 para que, cuando la
 *     variable se ponga, los reintentos de Meta entreguen lo que haya quedado
 *     pendiente en vez de haberlo tirado en silencio.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const inicio = Date.now();
  /*
   * `text()` y no `json()`: la firma se comprueba sobre los bytes exactos que
   * mandó Meta. Parsear y volver a serializar cambia el texto lo justo para que
   * la firma no cuadre nunca.
   */
  const cuerpo = await req.text();
  const firma = req.headers.get('x-hub-signature-256');

  let salida: Awaited<ReturnType<typeof recibir>>;
  try {
    salida = await recibir(cuerpo, firma);
  } catch (fallo) {
    log.error('no se pudo guardar lo que entró', { detalle: String(fallo).slice(0, 300) });
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  if (salida.resultado === 'sin-configurar') {
    log.error('llegó un mensaje y falta WHATSAPP_APP_SECRET: no se acepta');
    return NextResponse.json({ ok: false }, { status: 503 });
  }

  if (salida.resultado === 'firma-invalida') {
    log.warn('firma inválida, descartado');
    return NextResponse.json({ ok: true }, { status: 200 });
  }

  if (salida.resultado === 'json-invalido') {
    log.warn('cuerpo que no es JSON, descartado');
    return NextResponse.json({ ok: true }, { status: 200 });
  }

  if (salida.nuevos.length || salida.repetidos) {
    log.info('mensajes recibidos', {
      nuevos: salida.nuevos.length,
      repetidos: salida.repetidos,
      estados: salida.estados,
    });
  }

  /*
   * Y ahora el bot. Solo con `salida.nuevos`: los repetidos ya se contestaron
   * la primera vez, y es justo lo que evita que un reintento de Meta se
   * convierta en una segunda respuesta al paciente.
   *
   * El try/catch no sobra. Si el bot falla —Groq caído, sin cupo, un fallo
   * nuestro— el mensaje YA está guardado, y eso es lo que de verdad importa:
   * se puede contestar tarde. Devolver 500 aquí haría que Meta reintentara la
   * entrega, y el reintento no arreglaría nada porque el mensaje ya está; lo
   * único que conseguiría es ensuciar los logs y, si el fallo es intermitente,
   * contestar dos veces.
   */
  if (salida.nuevos.length) {
    try {
      const atencion = await atenderEntrantes(salida.nuevos);
      log.info('bot', atencion);
    } catch (fallo) {
      log.error('el bot no pudo atender', { detalle: String(fallo).slice(0, 300) });
    }
  }

  /*
   * Y lo que se quedó sin contestar de antes, de cualquier número (ver
   * `atenderPendientes`). Solo si queda tiempo dentro de los 60 segundos: con
   * tres conversaciones recién atendidas puede no quedar, y entonces lo hará
   * la siguiente entrega —la de los estados de esas mismas respuestas llega
   * a los pocos segundos—.
   */
  if (Date.now() - inicio < 20_000) {
    try {
      const pendientes = await atenderPendientes();
      if (pendientes) log.info('bot (pendientes)', pendientes);
    } catch (fallo) {
      log.error('no se pudieron atender los pendientes', { detalle: String(fallo).slice(0, 300) });
    }
  }

  return NextResponse.json({ ok: true, recibidos: salida.nuevos.length }, { status: 200 });
}
