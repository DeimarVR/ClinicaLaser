import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/server/lib/prisma';
import { leerObjeto, rutaPublica, tipoPorExtension, TIPOS_IMAGEN } from '@/server/storage';
import { fail, sesionParaArchivos } from '@/server/http';
import { FUNCIONES } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Sirve los archivos del bucket, que es privado.
 *
 * Quién puede ver qué, según la carpeta:
 *
 *   sitio/      cualquiera. Son imágenes del sitio público.
 *   galeria/    cualquiera, PERO solo si algún caso publicado y con
 *               consentimiento firmado la referencia. Una imagen subida y aún
 *               no publicada no se ve, aunque se filtre la dirección.
 *   sesiones/   fotos clínicas. Solo el equipo con sesión iniciada, o el
 *               propio paciente con su token de seguimiento, y únicamente si
 *               la foto está marcada como visible para él.
 *
 * El bucket nunca se expone: aquí se leen los bytes y se devuelven. Una URL
 * firmada de descarga seguiría siendo una dirección pública mientras dure, y
 * para una foto clínica eso no alcanza.
 */
/**
 * Lo único que se deja ABRIR en el navegador: imágenes, PDF, video y audio.
 *
 * Lo demás se fuerza a descarga. Un paciente puede mandar por WhatsApp un
 * «comprobante.html» con un script dentro; abierto desde el panel, correría en
 * el dominio de la clínica y se llevaría la sesión de quien lo mire. Descargado
 * es solo un archivo.
 */
const SE_PUEDE_ABRIR = new Set<string>([
  ...TIPOS_IMAGEN,
  'application/pdf',
  'video/mp4',
  'video/3gpp',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'audio/amr',
]);

export async function GET(
  req: NextRequest,
  { params }: { params: { clave: string[] } },
): Promise<NextResponse> {
  try {
    const clave = params.clave.join('/');
    const carpeta = params.clave[0];

    /**
     * `sitio` es la ÚNICA carpeta que se sirve sin sesión.
     *
     * `galeria` lo era hasta que el módulo dejó de ser una vitrina: antes una
     * foto salía sin sesión si algún caso publicado la referenciaba. Ahora ahí
     * dentro hay fotos clínicas de pacientes, así que esa excepción se retiró
     * entera. Los casos que se muestran en el sitio ya no salen de aquí: están
     * escritos a mano en `config.ts`, con sus imágenes en `public/`.
     */
    const publica = carpeta === 'sitio';

    if (!publica) {
      const sesion = sesionParaArchivos(req);

      if (!sesion) {
        // Sin sesión del panel, la única llave válida es el token del paciente.
        /*
         * Y vale lo mismo que el portal: si el portal está apagado, el
         * paciente está archivado o el plan se canceló, el portal no le
         * enseña esa foto, así que la dirección suelta tampoco.
         */
        const token = req.nextUrl.searchParams.get('t');
        const autorizado =
          token && FUNCIONES.seguimientoPaciente
            ? await prisma.sessionPhoto.findFirst({
                where: {
                  url: rutaPublica(clave),
                  visibleToPatient: true,
                  session: {
                    plan: {
                      status: { in: ['ACTIVO', 'FINALIZADO', 'PAUSADO'] },
                      patient: { publicToken: token, active: true },
                    },
                  },
                },
                select: { id: true },
              })
            : null;

        if (!autorizado) {
          return NextResponse.json({ error: 'forbidden' }, { status: 403 });
        }
      }
    }

    const objeto = await leerObjeto(clave);
    /*
     * Si el bucket guardó la foto sin tipo o con uno genérico
     * («binary/octet-stream»), manda la extensión de la clave, que es nuestra
     * y sale de un tipo ya validado. Sin esto, una foto del sitio se servía
     * como descarga y no se veía (22/10). Un .html sigue sin abrirse: su
     * extensión no está en la lista.
     */
    const guardado = (objeto.contentType ?? '').split(';')[0].trim().toLowerCase();
    const tipo = SE_PUEDE_ABRIR.has(guardado) ? guardado : (tipoPorExtension(clave) ?? guardado);
    const seAbre = SE_PUEDE_ABRIR.has(tipo);

    return new NextResponse(objeto.cuerpo, {
      headers: {
        'Content-Type': seAbre ? tipo : 'application/octet-stream',
        ...(seAbre ? {} : { 'Content-Disposition': 'attachment' }),
        'X-Content-Type-Options': 'nosniff',
        ...(objeto.tamano ? { 'Content-Length': String(objeto.tamano) } : {}),
        ...(objeto.etag ? { ETag: objeto.etag } : {}),
        // Las claves llevan un aleatorio y no se reescriben, así que lo
        // público se puede cachear para siempre. Lo clínico, nunca: ni en la
        // CDN ni en el navegador de un consultorio compartido.
        'Cache-Control': publica
          ? 'public, max-age=31536000, immutable'
          : 'private, no-store, max-age=0',
      },
    });
  } catch (error) {
    return fail(error);
  }
}
