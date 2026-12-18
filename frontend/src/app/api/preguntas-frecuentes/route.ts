import { NextResponse } from 'next/server';
import * as preguntas from '@/server/modules/bot/preguntas.service';
import { body, requireAuth, route } from '@/server/http';
import { ordenSchema, preguntaSchema } from './esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Las preguntas frecuentes del centro: las que contesta el bot.
 *
 * Quién puede tocarlas: CUALQUIERA con sesión, igual que las plantillas de
 * consentimiento. No es descuido. Quien sabe si hay parqueadero y si se puede
 * pagar con tarjeta es quien atiende el mostrador, no el administrador; dejarlo
 * solo para ADMIN significaría que la respuesta la escribe quien no la sabe, o
 * que no se escribe. El borrado sí es de ADMIN, en `[id]/route.ts`, porque es lo
 * único que no tiene vuelta —desactivar está a un clic y no pierde el texto—.
 *
 * Lo que NO se expone aquí es nada público: esta ruta es del panel. El día que
 * se enchufe el chat de la web, el chat no leerá esto, leerá `conocimiento()`
 * como ya hace el bot de WhatsApp: una sola fuente, no una copia por canal.
 */
export const GET = route(async (req) => {
  requireAuth(req);
  return preguntas.listar();
});

export const POST = route(async (req) => {
  const sesion = requireAuth(req);
  const datos = await body(req, preguntaSchema);
  return NextResponse.json(await preguntas.crear(datos, sesion.sub), { status: 201 });
});

/**
 * Reordenar: el PUT de la colección, con los ids de arriba abajo.
 *
 * Va aquí y no en una ruta aparte porque reordenar es cambiar LA LISTA, no una
 * fila: mandar «sube esta» obligaría a dos escrituras desde el navegador, y si
 * la segunda falla quedan dos filas en la misma posición. El orden decide qué
 * cabe en el prompt del bot, así que un empate ahí es el bot perdiendo una
 * respuesta sin que nadie sepa por qué.
 */
export const PUT = route(async (req) => {
  requireAuth(req);
  const { ids } = await body(req, ordenSchema);
  return preguntas.reordenar(ids);
});
