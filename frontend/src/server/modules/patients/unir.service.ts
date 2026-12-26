import { Gender } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { HttpError } from '../../lib/httpError';
import { createLogger } from '../../lib/logger';
import { queTieneElPaciente, type EstadoDeBorrado } from './borrado.service';
import { cedulaLimpia, esElMismoNombre, puedeSerSuNombre } from './busqueda.service';

const log = createLogger('unir-fichas');

/**
 * UNIR DOS FICHAS DE LA MISMA PERSONA (13/11, el dueño).
 *
 * Había cinco pacientes con dos fichas —«Jesús Pantoja Ramos» del mostrador y
 * «jesus pantoja ramos» que creó el bot— y la única forma de juntarlas era a
 * mano en la base, nueve consultas por pareja. Ahora se hace desde la ficha:
 * todo lo de la ficha que sobra (citas, planes, fotos, facturas, fichas
 * clínicas y faciales, consentimientos, movimientos de inventario) pasa a la
 * que queda, los datos que le falten a esa se completan con los de la otra, y
 * la que sobra se borra. En una sola transacción: o pasa todo o no pasa nada.
 */

export interface PosibleDuplicado {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
  createdAt: Date;
  active: boolean;
  /** «mismo-celular»: el mismo nombre y el mismo celular. «otro-celular»: el mismo nombre, otro celular. */
  motivo: 'mismo-celular' | 'otro-celular';
  resumen: string[];
}

function plano(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Las otras fichas que parecen de la misma persona. Nunca lanza: sin esto no sale el aviso. */
export async function posiblesDuplicados(id: string): Promise<PosibleDuplicado[]> {
  try {
    const esta = await prisma.patient.findUnique({ where: { id }, select: { fullName: true, phone: true } });
    if (!esta) return [];
    const primera = plano(esta.fullName).split(' ')[0] ?? '';
    const candidatas = await prisma.patient.findMany({
      where: {
        id: { not: id },
        OR: [
          ...(esta.phone ? [{ phone: esta.phone }] : []),
          ...(primera.length >= 2 ? [{ fullName: { contains: primera, mode: 'insensitive' as const } }] : []),
        ],
      },
      select: { id: true, fullName: true, phone: true, documentId: true, createdAt: true, active: true },
      take: 200,
    });
    const iguales = candidatas
      .map((c) => {
        if (esta.phone && c.phone === esta.phone && esElMismoNombre(c.fullName, esta.fullName)) {
          return { ...c, motivo: 'mismo-celular' as const };
        }
        if (plano(c.fullName) === plano(esta.fullName) && plano(esta.fullName).includes(' ')) {
          return { ...c, motivo: 'otro-celular' as const };
        }
        return null;
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .slice(0, 5);
    const conResumen: PosibleDuplicado[] = [];
    for (const c of iguales) {
      const estado = await queTieneElPaciente(c.id).catch(() => null);
      conResumen.push({ ...c, resumen: estado?.resumen ?? [] });
    }
    return conResumen;
  } catch {
    return [];
  }
}

function juntarNotas(a: string | null, b: string | null): string | null {
  const una = a?.trim() ?? '';
  const otra = b?.trim() ?? '';
  if (!otra || una.includes(otra)) return una || null;
  if (!una) return otra;
  return `${una}\n\n${otra}`;
}

/**
 * Pasa todo de `sobraId` a `quedaId` y borra `sobraId`. Devuelve lo que se
 * movió, en palabras, para decirlo en el panel.
 */
export async function unirFichas(
  quedaId: string,
  sobraId: string,
  /** `automatica`: la unió `unirLasRepetidas`, no una persona. Queda escrito en la ficha. */
  opciones: { automatica?: boolean } = {},
): Promise<{ id: string; nombre: string; movido: string[] }> {
  if (!sobraId || quedaId === sobraId) throw HttpError.badRequest('Escoge otra ficha para unir');
  const antes: EstadoDeBorrado = await queTieneElPaciente(sobraId);

  const resultado = await prisma.$transaction(async (tx) => {
    const filas = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM patients WHERE id IN (${quedaId}, ${sobraId}) FOR UPDATE
    `;
    if (filas.length !== 2) throw HttpError.notFound('Una de las dos fichas ya no existe');

    const [queda, sobra] = await Promise.all([
      tx.patient.findUniqueOrThrow({ where: { id: quedaId } }),
      tx.patient.findUniqueOrThrow({ where: { id: sobraId } }),
    ]);

    /* La cédula es única: si la que queda no tiene, se le pasa la de la otra (quitándosela antes). */
    const cedulaQuePasa = !queda.documentId && sobra.documentId ? sobra.documentId : null;
    const otraCedula =
      queda.documentId && sobra.documentId && cedulaLimpia(queda.documentId) !== cedulaLimpia(sobra.documentId)
        ? sobra.documentId
        : null;
    if (cedulaQuePasa) await tx.patient.update({ where: { id: sobraId }, data: { documentId: null } });

    const donde = { patientId: sobraId };
    const hacia = { patientId: quedaId };
    await tx.appointment.updateMany({ where: donde, data: hacia });
    await tx.treatmentPlan.updateMany({ where: donde, data: hacia });
    await tx.photoRecord.updateMany({ where: donde, data: hacia });
    await tx.invoice.updateMany({ where: donde, data: hacia });
    await tx.facialRecord.updateMany({ where: donde, data: hacia });
    await tx.signedConsent.updateMany({ where: donde, data: hacia });
    await tx.stockMove.updateMany({ where: donde, data: hacia });
    await tx.clinicalRecord.updateMany({ where: donde, data: hacia });
    /* Los formatos del doctor y las historias en Word: sin esto se iban con la ficha borrada (26/12). */
    await tx.clinicalForm.updateMany({ where: donde, data: hacia });

    /*
     * SIN PERDER NADA (24/11, el dueño): lo que la otra ficha tenía DISTINTO
     * —otro correo, otra fecha de nacimiento, otra ciudad, el nombre escrito de
     * otra forma— no se tira: queda escrito en la ficha que queda.
     */
    const plano = (t: string | null | undefined) => (t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
    const dia = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');
    const distinto = [
      plano(sobra.fullName) !== plano(queda.fullName) ? `nombre «${sobra.fullName}»` : '',
      queda.email && sobra.email && plano(queda.email) !== plano(sobra.email) ? `correo ${sobra.email}` : '',
      queda.birthDate && sobra.birthDate && dia(queda.birthDate) !== dia(sobra.birthDate) ? `nacimiento ${dia(sobra.birthDate)}` : '',
      queda.city && sobra.city && plano(queda.city) !== plano(sobra.city) ? `ciudad ${sobra.city}` : '',
      queda.phone && sobra.phone && queda.phone !== sobra.phone ? `celular ${sobra.phone}` : '',
    ].filter(Boolean);
    const notas = juntarNotas(
      queda.medicalNotes,
      [
        sobra.medicalNotes?.trim(),
        otraCedula ? `Otra cédula registrada en la ficha unida: ${otraCedula}.` : '',
        opciones.automatica || distinto.length
          ? `${opciones.automatica ? 'Unida automáticamente' : 'Unida'} con la ficha «${sobra.fullName}» (creada el ${dia(sobra.createdAt)})` +
            `${distinto.length ? `, que tenía: ${distinto.join(', ')}` : ''}.`
          : '',
      ]
        .filter(Boolean)
        .join('\n') || null,
    );
    const actualizada = await tx.patient.update({
      where: { id: quedaId },
      data: {
        ...(cedulaQuePasa ? { documentId: cedulaQuePasa } : {}),
        email: queda.email ?? sobra.email,
        phone: queda.phone || sobra.phone,
        birthDate: queda.birthDate ?? sobra.birthDate,
        city: queda.city ?? sobra.city,
        gender: queda.gender === Gender.NO_DECLARA ? sobra.gender : queda.gender,
        medicalNotes: notas,
        photoConsent: queda.photoConsent || sobra.photoConsent,
        active: queda.active || sobra.active,
      },
      select: { id: true, fullName: true },
    });
    await tx.patient.delete({ where: { id: sobraId } });
    return actualizada;
  });

  log.info('fichas unidas', { queda: quedaId, sobra: sobraId, movido: antes.resumen });
  return { id: resultado.id, nombre: resultado.fullName, movido: antes.resumen };
}

/* ------------------------------------------------------------------ *
 * Unir solas las fichas repetidas
 * ------------------------------------------------------------------ */

/**
 * LAS REPETIDAS SE UNEN SOLAS (24/11, el dueño): «no quiero tener que darle en
 * unir fichas siempre; si tienen el mismo número porque se duplicaron, unir
 * todo eso sin perder ningún dato».
 *
 * Solo las que son la misma persona sin duda:
 *   · el MISMO celular y el mismo nombre escrito de otra forma («ricardo mora»
 *     y «(nombre) Mora Córdoba»; ver `esElMismoNombre`). La mamá que saca las
 *     citas de sus hijos con su celular no entra: los nombres son otros;
 *   · y nada que diga que son dos: dos cédulas distintas, o dos fechas de
 *     nacimiento distintas, y no se unen (se quedan para unirlas a mano).
 *
 * Queda la ficha más completa: con cédula, activa, con más historia (citas,
 * planes, facturas, fichas clínicas), con el nombre más largo y bien escrito, y
 * si empatan, la más vieja. Todo lo de la otra pasa a esa (`unirFichas`), y lo
 * que tenía distinto queda escrito en sus notas. Lo llama la pasada de cada
 * hora (ver `api/cron/calendario`) y la tarea diaria.
 */
const CON_HISTORIA = {
  id: true,
  fullName: true,
  documentId: true,
  birthDate: true,
  active: true,
  createdAt: true,
  _count: { select: { appointments: true, plans: true, invoices: true, records: true, facialRecords: true, photoRecords: true, clinicalForms: true } },
} as const;
type ParaUnir = { id: string; fullName: string; documentId: string | null; birthDate: Date | null; active: boolean; createdAt: Date; _count: Record<string, number> };

/** La más completa primero: con cédula, activa, con más historia, con el nombre más largo y bien escrito, la más vieja. */
function laMasCompletaPrimero(fichas: ParaUnir[]): ParaUnir[] {
  const puntos = (f: ParaUnir) =>
    (f.documentId ? 1000 : 0) +
    (f.active ? 200 : 0) +
    Object.values(f._count).reduce((a, b) => a + b, 0) * 10 +
    f.fullName.trim().split(/\s+/).length * 3 +
    (/[A-ZÁÉÍÓÚÑ]/.test(f.fullName) ? 2 : 0);
  return [...fichas].sort((a, b) => puntos(b) - puntos(a) || a.createdAt.getTime() - b.createdAt.getTime());
}

const dia = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

/**
 * Une en el grupo las que `sonLaMisma` dice que son la misma persona, cada una
 * en la más completa. Devuelve lo que unió, en palabras.
 */
async function unirElGrupo(
  fichas: ParaUnir[],
  sonLaMisma: (queda: ParaUnir, otra: ParaUnir) => boolean,
  cuantasFaltan: number,
): Promise<string[]> {
  const hechas: string[] = [];
  const quedan: ParaUnir[] = [];
  for (const f of laMasCompletaPrimero(fichas)) {
    const igual = hechas.length < cuantasFaltan ? quedan.find((q) => sonLaMisma(q, f)) : undefined;
    if (!igual) {
      quedan.push(f);
      continue;
    }
    try {
      await unirFichas(igual.id, f.id, { automatica: true });
      igual.documentId = igual.documentId ?? f.documentId;
      igual.birthDate = igual.birthDate ?? f.birthDate;
      hechas.push(`«${f.fullName}» → «${igual.fullName}»`);
    } catch (fallo) {
      log.warn('no se pudo unir una ficha repetida', { queda: igual.id, sobra: f.id, detalle: String(fallo).slice(0, 150) });
      quedan.push(f);
    }
  }
  return hechas;
}

export async function unirLasRepetidas(tope = 30): Promise<{ unidas: number; detalle: string[]; cedulasLimpias: number }> {
  const detalle: string[] = [];

  /*
   * 1. LA MISMA CÉDULA escrita de otra forma («1.085.123.456» y «1085123456»,
   * 24/11): es la misma persona aunque cambie el celular, si el nombre puede
   * ser el suyo (el mismo escrito de otra forma, o un diminutivo o un dedazo
   * en el nombre de pila). Si el nombre es otro —la cédula de la mamá puesta en
   * la ficha del hijo— no se une: eso lo arregla una persona.
   * Y las cédulas con puntos que no chocan con nadie se dejan solo con números.
   */
  const conSignos = await prisma.$queryRaw<Array<{ id: string; documentId: string }>>`
    SELECT id, "documentId" FROM patients
    WHERE "documentId" IS NOT NULL AND "documentId" ~ '[[:space:].,/_-]|[a-z]'
    LIMIT 500
  `;
  let cedulasLimpias = 0;
  for (const { id, documentId } of conSignos) {
    if (detalle.length >= tope) break;
    const limpia = cedulaLimpia(documentId);
    if (!limpia) continue;
    const iguales = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM patients
      WHERE upper(regexp_replace("documentId", '[[:space:].,/_-]', '', 'g')) = ${limpia}
    `;
    const ids = [...new Set([id, ...iguales.map((x) => x.id)])];
    if (ids.length > 1) {
      const fichas = (await prisma.patient.findMany({ where: { id: { in: ids } }, select: CON_HISTORIA })) as ParaUnir[];
      detalle.push(
        ...(await unirElGrupo(
          fichas,
          (q, f) => esElMismoNombre(q.fullName, f.fullName) || puedeSerSuNombre(f.fullName, q.fullName),
          tope - detalle.length,
        )),
      );
    }
    /* La que quedó (o la sola), con su cédula limpia si nadie más la tiene así. */
    const sigue = await prisma.patient.findMany({ where: { id: { in: ids } }, select: { id: true, documentId: true } });
    for (const f of sigue) {
      if (!f.documentId || f.documentId === cedulaLimpia(f.documentId)) continue;
      const ocupada = await prisma.patient.findUnique({ where: { documentId: cedulaLimpia(f.documentId) }, select: { id: true } });
      if (ocupada) continue;
      await prisma.patient.update({ where: { id: f.id }, data: { documentId: cedulaLimpia(f.documentId) } }).catch(() => null);
      cedulasLimpias += 1;
    }
  }

  /* 2. EL MISMO CELULAR y el mismo nombre escrito de otra forma. */
  const telefonos = await prisma.patient.groupBy({
    by: ['phone'],
    where: { phone: { not: '' } },
    _count: { _all: true },
    having: { phone: { _count: { gt: 1 } } },
  });
  for (const { phone } of telefonos) {
    if (detalle.length >= tope) break;
    if (!/^\d{10,15}$/.test(phone)) continue;
    const fichas = (await prisma.patient.findMany({ where: { phone }, select: CON_HISTORIA })) as ParaUnir[];
    detalle.push(
      ...(await unirElGrupo(
        fichas,
        (q, f) =>
          esElMismoNombre(q.fullName, f.fullName) &&
          !(q.documentId && f.documentId && cedulaLimpia(q.documentId) !== cedulaLimpia(f.documentId)) &&
          !(q.birthDate && f.birthDate && dia(q.birthDate) !== dia(f.birthDate)),
        tope - detalle.length,
      )),
    );
  }

  if (detalle.length || cedulasLimpias) log.info('fichas repetidas unidas solas', { unidas: detalle.length, cedulasLimpias });
  return { unidas: detalle.length, detalle, cedulasLimpias };
}
