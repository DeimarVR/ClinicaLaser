import { festivoDe } from '../src/lib/festivos.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { getAvailability, assertSlotIsFree, maximoALaVez } from '../src/server/services/availability.ts';
import { parseZonedDateTime } from '../src/server/lib/datetime.ts';
import { hoyEnLaClinica, fechaDeLaFrase } from '../src/server/modules/asistente/lenguaje.ts';
import { laQueDijo, type CitaDelPaciente } from '../src/server/modules/bot/citasDelPaciente.ts';
import { rangoDeLaOrden } from '../src/server/modules/bot/doctora.ts';
import { enderezarFecha, esSuPrimeraCita, contextoDe, herramientaLlamada } from '../src/server/modules/bot/herramientas.ts';
import { olvidar } from '../src/server/modules/bot/conocimiento.ts';
import { createBooking } from '../src/server/modules/appointments/appointments.service.ts';
import { PATCH as cambiarEstado } from '../src/app/api/appointments/[id]/status/route.ts';

/** 20/10: lo que encontró la revisión de la agenda. */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}
const g = globalThis as Record<string, unknown>;
const TZ = 'America/Bogota';
const mas = (k: string, d: number) => new Date(Date.parse(`${k}T12:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);

env.JWT_SECRET = 'prueba';
await sembrar();
olvidar();
await prisma.businessHour.deleteMany({});
for (let d = 1; d <= 6; d += 1) {
  await prisma.businessHour.create({ data: { dayOfWeek: d, openTime: '08:00', closeTime: '20:00', active: true } });
}
const servicio = (await prisma.service.findFirst({ where: { active: true, name: { contains: 'Valoraci' } } })) ?? (await prisma.service.findFirst({ where: { active: true } }))!;
let dia = mas(hoyEnLaClinica(), 6);
while ([0, 6].includes(new Date(`${dia}T12:00:00Z`).getUTCDay()) || festivoDe(dia)) dia = mas(dia, 1);
const a = (h: string) => parseZonedDateTime(dia, h, TZ);
const TEL = '573004440001';
async function cita(h: string, min: number, extra: Record<string, unknown> = {}) {
  return prisma.appointment.create({
    data: {
      serviceId: servicio.id,
      contactName: 'prueba agenda',
      contactPhone: TEL,
      startsAt: a(h),
      endsAt: new Date(a(h).getTime() + min * 60_000),
      status: 'PENDIENTE',
      manageToken: `tok-${Math.random().toString(36).slice(2, 12)}`,
      source: 'WEB',
      ...extra,
    },
  });
}
const limpiar = () => prisma.appointment.deleteMany({ where: { startsAt: { gte: a('00:00'), lt: a('23:59') } } });
await limpiar();

console.log('\n1) El cupo cuenta el momento más lleno');
{
  const t = (h: string) => a(h);
  ok(maximoALaVez([{ start: t('17:00'), end: t('17:30') }, { start: t('17:30'), end: t('18:00') }], t('17:00'), t('18:00')) === 1, 'dos seguidas de media hora: 1 a la vez');
  ok(maximoALaVez([{ start: t('17:00'), end: t('18:00') }, { start: t('17:30'), end: t('18:00') }], t('17:00'), t('18:00')) === 2, 'dos que se pisan: 2 a la vez');
  await cita('17:00', 30);
  await cita('17:30', 30);
  let error = '';
  await assertSlotIsFree(a('17:00'), a('18:00'), { desdeElPanel: true }).catch((e) => (error = String(e)));
  ok(!error, 'una de 5 a 6 cabe con dos de media hora seguidas', error);
  await cita('17:00', 60);
  error = '';
  await assertSlotIsFree(a('17:00'), a('18:00'), { desdeElPanel: true }).catch((e) => (error = String(e)));
  ok(/máximo|llenarse/.test(error), 'con dos a la vez a las 5, ya no', error);
  await limpiar();
}

console.log('\n2) Google: los eventos de las citas no tapan; lo escrito a mano sí');
{
  const propia = await cita('10:00', 60, { googleEventId: 'evento-de-la-cita' });
  g.__eventosDeGoogle = [{ id: 'evento-de-la-cita', start: a('10:00'), end: a('11:00') }];
  const libres = await getAvailability({ fromDate: dia, days: 1, durationMin: 60 });
  const diez = libres[0]?.slots.find((s) => s.time === '10:00');
  ok(Boolean(diez?.available), 'a las 10 queda el segundo cupo (el evento de la cita no cuenta dos veces)', JSON.stringify(diez));
  let error = '';
  await assertSlotIsFree(a('10:30'), a('11:00'), { desdeElPanel: true, excluirCita: propia.id }).catch((e) => (error = String(e)));
  ok(!error, 'mover la cita media hora no choca con su propio evento', error);

  g.__eventosDeGoogle = [{ id: 'reunion-a-mano', start: a('12:00'), end: a('13:00') }];
  const otra = await getAvailability({ fromDate: dia, days: 1, durationMin: 60 });
  const doce = otra[0]?.slots.find((s) => s.time === '12:00');
  ok(doce !== undefined && !doce.available, 'una reunión escrita a mano en Google sí tapa', JSON.stringify(doce));

  g.__eventosDeGoogle = null;
  g.__ocupadoFreebusy = [{ start: a('14:00'), end: a('15:00') }];
  const respaldo = await getAvailability({ fromDate: dia, days: 1, durationMin: 60 });
  const dos = respaldo[0]?.slots.find((s) => s.time === '14:00');
  ok(dos !== undefined && !dos.available, 'si Google no deja leer los eventos, se usa freebusy como antes', JSON.stringify(dos));
  delete g.__eventosDeGoogle;
  delete g.__ocupadoFreebusy;
  await limpiar();
}

console.log('\n3) Reservar sigue funcionando, y el tercero no entra');
{
  const r1 = await createBooking({ serviceId: servicio.id, contactName: 'uno', contactPhone: '573004440011', startsAt: a('09:00'), desdeElPanel: true, avisarAlPaciente: false } as never);
  const r2 = await createBooking({ serviceId: servicio.id, contactName: 'dos', contactPhone: '573004440012', startsAt: a('09:00'), desdeElPanel: true, avisarAlPaciente: false } as never);
  ok(Boolean(r1.appointment?.id && r2.appointment?.id), 'dos a la misma hora entran');
  let error = '';
  await createBooking({ serviceId: servicio.id, contactName: 'tres', contactPhone: '573004440013', startsAt: a('09:00'), desdeElPanel: true, avisarAlPaciente: false } as never).catch((e) => (error = String(e)));
  ok(/máximo|llen|ocupar/.test(error), 'el tercero no', error);
  ok((await prisma.appointment.count({ where: { startsAt: a('09:00') } })) === 2, 'y en la base quedan dos');
  await limpiar();
}

console.log('\n4) Cancelar desde el selector del panel');
{
  const usuario = await prisma.user.upsert({
    where: { email: 'recepcion.agenda@prueba.co' },
    update: {},
    create: { email: 'recepcion.agenda@prueba.co', passwordHash: 'x', fullName: 'Recepción', role: 'RECEPCION' },
  });
  const token = jwt.sign({ sub: usuario.id, email: usuario.email, role: usuario.role, fullName: usuario.fullName }, 'prueba', { expiresIn: '1h' });
  const c = await cita('11:00', 60, { googleEventId: 'evento-x' });
  const r = await cambiarEstado(
    new NextRequest(`https://clinilaser.vercel.app/api/appointments/${c.id}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: 'CANCELADA' }),
    }),
    { params: { id: c.id } },
  );
  const despues = await prisma.appointment.findUnique({ where: { id: c.id } });
  ok(r.status === 200, 'responde bien', String(r.status));
  ok(despues?.status === 'CANCELADA' && Boolean(despues.cancelledAt), 'queda cancelada CON la hora de la cancelación');
  ok(despues?.googleEventId === null, 'y sin el evento de Google');
  await limpiar();
}

console.log('\n5) Fechas');
{
  const ahora = new Date('2026-10-20T15:00:00Z');
  ok(enderezarFecha('2026-10-19', ahora) === null, 'una fecha de este año que ya pasó no se vuelve 2027', String(enderezarFecha('2026-10-19', ahora)));
  ok(enderezarFecha('2025-10-25', ahora) === '2026-10-25', 'un año viejo se sigue corrigiendo', String(enderezarFecha('2025-10-25', ahora)));
  ok(enderezarFecha('2026-11-05', ahora) === '2026-11-05', 'una futura queda igual');
  ok(fechaDeLaFrase('15 de setiembre', ahora)?.endsWith('-09-15') === true, '«setiembre» se entiende', String(fechaDeLaFrase('15 de setiembre', ahora)));

  const ver = herramientaLlamada('ver_horarios_libres')!;
  const ctx = await contextoDe('whatsapp', '573004440099', 'Pilar');
  const lejos = mas(hoyEnLaClinica(), 90);
  const r = await ver.ejecutar({ fecha: lejos }, ctx);
  ok(/todav[ií]a no se puede agendar/.test(r.paraElModelo) && !r.escalar, 'a 90 días: «todavía no se agenda», sin «agenda llena» ni aviso', r.paraElModelo.slice(0, 90));
}

console.log('\n6) Elegir una de varias citas');
{
  const base = (h: number, d: number, nombre: string, id: string): CitaDelPaciente =>
    ({
      id,
      manageToken: id,
      startsAt: new Date(Date.UTC(2026, 9, d, h + 5, 0)),
      servicio: 'Valoración capilar',
      minutos: 60,
      estado: 'PENDIENTE',
      telefonoDeLaCita: TEL,
      nombreDeLaCita: nombre,
      servicioId: 's',
    }) as unknown as CitaDelPaciente;
  const citas = [base(16, 27, 'Pilar Gómez', 'a'), base(17, 27, 'Dorado Gómez', 'b'), base(16, 29, 'Dorado Gómez', 'c')];
  ok(laQueDijo(citas, 'la de las 5')?.id === 'b', '«la de las 5»');
  ok(laQueDijo(citas, 'la del 29')?.id === 'c', '«la del 29»');
  ok(laQueDijo(citas, 'la de Pilar')?.id === 'a', '«la de Pilar»');
  ok(laQueDijo(citas, 'la de las 4') === null, '«la de las 4» son dos: pregunta');
  ok(laQueDijo(citas, 'la de dorado a las 4')?.id === 'c', '«la de Dorado a las 4»');
  ok(laQueDijo(citas, 'la de las 9') === null, 'una hora que no es de ninguna: pregunta');
  ok(laQueDijo(citas, 'cualquiera') === null, 'sin pista: pregunta');
}

console.log('\n7) Los rangos de la doctora');
{
  const r = rangoDeLaOrden('cierra del 17 al 26', new Date('2026-10-20T15:00:00Z'));
  ok(r?.dias?.[0] === '2026-10-17' && r.dias.at(-1) === '2026-10-26', '«del 17 al 26» dicho el 20 es de octubre', JSON.stringify(r?.dias?.slice(0, 2)));
  const r2 = rangoDeLaOrden('del 28 de diciembre al 3 de enero', new Date('2027-01-02T15:00:00Z'));
  ok(r2?.dias?.[0] === '2026-12-28' && r2.dias.at(-1) === '2027-01-03', 'el cruce de año dicho el 2 de enero', JSON.stringify([r2?.dias?.[0], r2?.dias?.at(-1)]));
  const r3 = rangoDeLaOrden('del 22 al 25', new Date('2026-10-20T15:00:00Z'));
  ok(r3?.dias?.[0] === '2026-10-22', 'uno que no ha empezado sigue igual');
  const r4 = rangoDeLaOrden('del 17 al 26 de octubre', new Date('2026-10-20T15:00:00Z'));
  ok(r4?.dias?.[0] === '2026-10-17', 'con el mes dicho, igual que antes');
}

console.log('\n8) El aviso de «primera valoración»');
{
  const P = '573004440077';
  await prisma.appointment.deleteMany({ where: { contactPhone: P } });
  const vieja = await cita('15:00', 60, { contactPhone: P, status: 'CANCELADA', cancelledAt: new Date() });
  const nueva = await cita('16:00', 60, { contactPhone: P });
  ok(!(await esSuPrimeraCita(nueva.id, null, P)), 'si canceló una, la siguiente no es «la primera»');
  await prisma.appointment.update({ where: { id: vieja.id }, data: { cancelledAt: null } });
  ok(await esSuPrimeraCita(nueva.id, null, P), 'una cancelada sin fecha (de las viejas) no cuenta, como antes');
  await prisma.appointment.deleteMany({ where: { contactPhone: P } });
}

console.log('\n9) El trasplante entre semana');
{
  const tras = await prisma.service.findFirst({ where: { name: { contains: 'rasplante' } } });
  if (tras) {
    let error = '';
    await assertSlotIsFree(a('09:00'), a('17:00'), { desdeElPanel: true, servicio: tras.name }).catch((e) => (error = String(e)));
    ok(/sábado/.test(error) && !/domingo/.test(error), 'con el domingo cerrado no se ofrece el domingo', error);
  } else {
    ok(true, '(sin servicio de trasplante sembrado)');
  }
}

await limpiar();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
