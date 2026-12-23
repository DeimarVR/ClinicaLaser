import { env } from '@/server/config/env';
import { requireAuth, query, route } from '@/server/http';
import { filtroDeMedico } from '@/server/modules/medicos/medicos.service';
import { toZonedDateKey } from '@/server/lib/datetime';
import * as caja from '@/server/modules/caja/caja.service';
import { armarExcel, respuestaDeDescarga } from '@/server/modules/invoices/excel';
import { hojasDeFacturacion } from '@/server/modules/invoices/exportar.service';
import { fechaDesdeClave, listadoSchema } from '../esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** El «periodo» histórico: un rango tan ancho que no deja nada fuera. */
const HISTORICO = {
  desde: new Date('2000-01-01T00:00:00.000Z'),
  hasta: new Date('2100-01-01T00:00:00.000Z'),
};

const UN_DIA = 86_400_000;

/**
 * Descarga las facturas del periodo en Excel.
 *
 * Acepta exactamente los mismos parámetros que el listado —y los interpreta
 * igual— para que el archivo traiga lo mismo que la persona tiene en pantalla.
 * Un Excel que no cuadra con la tabla que lo generó no sirve para cuadrar nada.
 */
export const GET = route(async (req) => {
  const sesion = requireAuth(req);
  const q = query(req, listadoSchema);
  const medicoId = await filtroDeMedico(req, sesion);

  const fecha = q.fecha ?? toZonedDateKey(new Date(), env.CLINIC_TIMEZONE);
  const rango = q.periodo === 'todo' ? HISTORICO : caja.rangoDelPeriodo(fecha, q.periodo);
  const emision = caja.rangoDeEmision(rango.desde, rango.hasta);
  const porPeriodo = q.periodo !== 'todo';

  const hojas = await hojasDeFacturacion({
    medicoId,
    q: q.q,
    type: q.type,
    status: q.status,
    desde: q.desde ? fechaDesdeClave(q.desde) : porPeriodo ? emision.desde : undefined,
    // El final del rango viene exclusivo; el listado compara con `lte`.
    hasta: q.hasta
      ? fechaDesdeClave(q.hasta)
      : porPeriodo
        ? new Date(emision.hasta.getTime() - UN_DIA)
        : undefined,
  });

  const archivo = await armarExcel(hojas);

  /*
   * El nombre lleva el periodo: quien descargue tres meses seguidos termina con
   * tres archivos en Descargas, y «facturacion (3).xlsx» no le dice a nadie
   * cuál era cuál.
   */
  const etiqueta = q.periodo === 'todo' ? 'historico' : `${q.periodo}-${fecha}`;

  /*
   * El nombre va SIN TILDES, y no es descuido.
   *
   * Chromium descarta el nombre propuesto si lleva un solo carácter fuera de
   * ASCII y guarda el archivo como «download», sin extensión ni pista de qué
   * es. Comprobado con un blob pelado: «Facturacion.xlsx» baja con su nombre y
   * «Facturación.xlsx» baja como «download». Un archivo bien acentuado que
   * nadie puede identificar en su carpeta de Descargas es peor que uno sin
   * tildes.
   */
  return respuestaDeDescarga(archivo, `Facturacion ${etiqueta}.xlsx`);
});
