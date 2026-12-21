import { Role } from '@prisma/client';
import { z } from 'zod';
import { body, requireRole, route } from '@/server/http';
import { HttpError } from '@/server/lib/httpError';
import { leerBase } from '@/server/modules/pacientesAnteriores/base';
import { importar, revisarImportacion } from '@/server/modules/pacientesAnteriores/campana.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Sube la base de pacientes anteriores (el Excel de la doctora).
 *
 * Va en dos pasos con el mismo archivo: sin `confirmar` solo dice qué pasaría
 * («284 entran, 9 sin celular»); con `confirmar` y `autorizado` lo hace. El
 * archivo viaja en base64 dentro del JSON: son pocos kilobytes y así no hace
 * falta otra forma de subir archivos solo para esto.
 */
const entrada = z.object({
  archivo: z.string().trim().min(1).max(200),
  contenido: z.string().min(10).max(8_000_000),
  confirmar: z.boolean().optional(),
  autorizado: z.boolean().optional(),
});

export const POST = route(async (req) => {
  const usuario = requireRole(req, Role.ADMIN);
  const datos = await body(req, entrada);
  if (!/\.xlsx$/i.test(datos.archivo)) throw HttpError.badRequest('Sube el archivo en Excel (.xlsx).');

  let lectura;
  try {
    lectura = await leerBase(Buffer.from(datos.contenido, 'base64'));
  } catch {
    throw HttpError.badRequest('No se pudo leer el Excel. Revisa que sea un archivo .xlsx.');
  }
  if (!lectura.hojas.length) {
    throw HttpError.badRequest('No encontré columnas NOMBRE y CELULAR en ninguna hoja del archivo.');
  }

  if (!datos.confirmar) {
    const r = await revisarImportacion(lectura.filas);
    return {
      hojas: lectura.hojas,
      resumen: r.resumen,
      /* Lo justo para que se vea qué se va a hacer, sin devolver la base entera. */
      primeros: r.nuevos.slice(0, 8).map((f) => ({ nombre: f.nombre, indicador: f.indicador, hoja: f.hoja })),
      sinCelular: r.sinCelular.map((f) => ({ nombre: f.nombre, celda: f.telefonoOriginal, hoja: f.hoja, fila: f.fila })),
    };
  }

  if (!datos.autorizado) {
    throw HttpError.badRequest('Confirma que estos pacientes autorizaron recibir mensajes de la clínica.');
  }
  const resultado = await importar(lectura.filas, { id: usuario.sub, nombre: usuario.fullName }, datos.archivo);
  return { importado: true, resumen: resultado };
});
