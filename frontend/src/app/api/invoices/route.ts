import { NextResponse } from 'next/server';
import { requireAuth, body, query, route } from '@/server/http';
import { env } from '@/server/config/env';
import { toZonedDateKey } from '@/server/lib/datetime';
import * as caja from '@/server/modules/caja/caja.service';
import { crear, listar } from '@/server/modules/invoices/invoices.service';
import { documentoSchema, fechaDesdeClave, listadoSchema } from './esquema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** El «periodo» histórico: un rango tan ancho que no deja nada fuera. */
const HISTORICO = {
  desde: new Date('2000-01-01T00:00:00.000Z'),
  hasta: new Date('2100-01-01T00:00:00.000Z'),
};

const UN_DIA = 86_400_000;

export const GET = route(async (req) => {
  requireAuth(req);
  const q = query(req, listadoSchema);

  /**
   * El resumen acompaña siempre al listado para no obligar al panel a hacer dos
   * peticiones cada vez que se abre la pantalla, y lo calcula CAJA.
   *
   * Antes lo calculaba una función propia de facturación que sumaba lo suyo por
   * su cuenta. Dos sitios calculando «lo facturado» es como se llega a dos
   * pantallas del mismo panel mostrando cifras distintas del mismo mes sin que
   * ninguna esté mal a la vista. Ahora las dos leen exactamente lo mismo.
   */
  const fecha = q.fecha ?? toZonedDateKey(new Date(), env.CLINIC_TIMEZONE);
  const rango = q.periodo === 'todo' ? HISTORICO : caja.rangoDelPeriodo(fecha, q.periodo);

  /**
   * Las facturas se filtran por su fecha SIN HORA, que no es la misma frontera
   * que la de los pagos. Ver `rangoDeEmision`.
   *
   * `listar` compara con `lte`, así que el final —que viene exclusivo— se pasa
   * al día anterior para no arrastrar el primer documento del periodo siguiente.
   */
  const emision = caja.rangoDeEmision(rango.desde, rango.hasta);
  const ultimoDia = new Date(emision.hasta.getTime() - UN_DIA);
  const porPeriodo = q.periodo !== 'todo';

  /*
   * Y los abonos del periodo que pertenecen a facturas de otra fecha.
   *
   * Van con el listado y no en una llamada aparte por el mismo motivo que el
   * resumen: es la pieza que hace que el COBRADO de arriba cuadre con lo que
   * se ve abajo, y pedirla por separado dejaría medio segundo de pantalla con
   * el total diciendo una cosa y la lista otra. Ver `abonosDeOtrosDias`.
   *
   * Con «todo» no hay nada fuera del rango y la consulta devuelve vacío sola.
   */
  const [listado, totales, abonosDeOtroDia] = await Promise.all([
    listar({
      q: q.q,
      type: q.type,
      status: q.status,
      // Un `desde`/`hasta` explícito manda sobre el periodo: quien pide un rango
      // concreto sabe mejor que el selector qué quiere ver.
      desde: q.desde ? fechaDesdeClave(q.desde) : porPeriodo ? emision.desde : undefined,
      hasta: q.hasta ? fechaDesdeClave(q.hasta) : porPeriodo ? ultimoDia : undefined,
      take: q.take,
      skip: q.skip,
    }),
    caja.resumenCaja(rango.desde, rango.hasta),
    caja.abonosDeOtrosDias(rango.desde, rango.hasta),
  ]);

  return { ...listado, periodo: q.periodo, fecha, resumen: totales, abonosDeOtroDia };
});

export const POST = route(async (req) => {
  const usuario = requireAuth(req);
  const datos = await body(req, documentoSchema);

  const documento = await crear(
    { ...datos, issueDate: fechaDesdeClave(datos.issueDate) },
    usuario.sub,
  );

  return NextResponse.json(documento, { status: 201 });
});
