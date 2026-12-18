import { prisma } from './dobles/prisma.ts';
import { GET as horarioDeLaAgenda } from '../src/app/api/agenda/horario/route.ts';
import {
  enLaClinica,
  lunesDe,
  rangoEnPalabras,
  rangoVisible,
  semanaDe,
  tramosCerrados,
  ubicarDelDia,
  type HorarioSemanal,
} from '../src/lib/semanaDeCitas.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';

/**
 * El calendario de Citas (27/10): qué semana, qué horas, dónde cae cada cita,
 * y la ruta que le da el horario y los bloqueos.
 *
 * Las horas van en la zona de la CLÍNICA (Bogotá, UTC-5): 20:00 UTC son las
 * 3 p. m. allá, y una cita de las 7:30 p. m. de un martes es ya miércoles en UTC.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

const HORARIO: HorarioSemanal = {
  0: { open: '07:00', close: '12:00' },
  1: { open: '15:30', close: '20:30' },
  2: { open: '15:30', close: '20:30' },
  3: { open: '15:30', close: '20:30' },
  4: { open: '15:30', close: '20:30' },
  5: { open: '15:30', close: '20:30' },
  6: { open: '08:00', close: '20:00' },
};
/** Una cita a la hora de Bogotá: `cita('2026-10-27', '15:30', 60)`. */
function cita(id: string, dia: string, hora: string, minutos: number) {
  const ini = new Date(`${dia}T${hora}:00-05:00`);
  return { id, startsAt: ini.toISOString(), endsAt: new Date(ini.getTime() + minutos * 60_000).toISOString() };
}

console.log('\n1) La semana');
{
  ok(lunesDe('2026-10-27') === '2026-10-26', 'el martes 27 es de la semana del lunes 26');
  ok(lunesDe('2026-11-01') === '2026-10-26', 'el domingo 1 de noviembre cierra esa misma semana');
  ok(lunesDe('2026-10-26') === '2026-10-26', 'el lunes es su propio lunes');
  const s = semanaDe('2026-10-29');
  ok(s.length === 7 && s[0] === '2026-10-26' && s[6] === '2026-11-01', 'siete días de lunes a domingo', s.join(','));
  ok(rangoEnPalabras('2026-10-26', '2026-11-01') === '26 oct – 1 nov 2026', 'el rango en palabras', rangoEnPalabras('2026-10-26', '2026-11-01'));
  ok(rangoEnPalabras('2026-12-28', '2027-01-03') === '28 dic 2026 – 3 ene 2027', 'cambiando de año dice los dos años');
}

console.log('\n2) La hora de la clínica, no la del navegador');
{
  const c = cita('a', '2026-10-27', '19:30', 60);
  ok(new Date(c.startsAt).toISOString().startsWith('2026-10-28T00:30'), '(la cita de las 7:30 p. m. ya es miércoles en UTC)');
  const p = enLaClinica(c.startsAt);
  ok(p.dia === '2026-10-27' && p.minutos === 19 * 60 + 30, '⚠ se pinta el MARTES a las 7:30 p. m.', JSON.stringify(p));
}

console.log('\n3) Solo las horas que se usan');
{
  const semana = semanaDe('2026-10-27');
  const r = rangoVisible(semana, HORARIO, []);
  ok(r.desde === 7 * 60 && r.hasta === 21 * 60, 'la semana va de 7 a. m. (domingo) a 9 p. m. (cierra 8:30)', JSON.stringify(r));
  const martes = rangoVisible(['2026-10-27'], HORARIO, []);
  ok(martes.desde === 15 * 60 && martes.hasta === 21 * 60, 'un martes solo, de 3 p. m. a 9 p. m.', JSON.stringify(martes));
  const conTemprana = rangoVisible(['2026-10-27'], HORARIO, [cita('x', '2026-10-27', '11:00', 30)]);
  ok(conTemprana.desde === 11 * 60, '⚠ una cita fuera de horario estira el rango: no queda escondida', JSON.stringify(conTemprana));
  const otroDia = rangoVisible(['2026-10-27'], HORARIO, [cita('y', '2026-10-28', '06:00', 30)]);
  ok(otroDia.desde === 15 * 60, 'una cita de OTRO día no lo estira');
  const vacio = rangoVisible(['2026-10-27'], {}, []);
  ok(vacio.desde === 8 * 60 && vacio.hasta === 18 * 60, 'sin horario ni citas, de 8 a 6');
}

console.log('\n4) Lo cerrado se raya');
{
  const r = { desde: 7 * 60, hasta: 21 * 60 };
  const martes = tramosCerrados('2026-10-27', HORARIO, r);
  ok(martes.length === 2 && martes[0].hasta === 15 * 60 + 30 && martes[1].desde === 20 * 60 + 30, 'el martes: antes de 3:30 y después de 8:30', JSON.stringify(martes));
  const conPausa = tramosCerrados('2026-10-31', { 6: { open: '08:00', close: '20:00', breakStart: '12:00', breakEnd: '14:00' } }, r);
  ok(conPausa.some((t) => t.desde === 12 * 60 && t.hasta === 14 * 60), 'la pausa del almuerzo también');
  const cerrado = tramosCerrados('2026-10-27', { 6: HORARIO[6] }, r);
  ok(cerrado.length === 1 && cerrado[0].desde === r.desde && cerrado[0].hasta === r.hasta, 'un día sin horario, cerrado entero');
}

console.log('\n5) Las que se pisan, lado a lado');
{
  const dia = '2026-10-31';
  const citas = [
    cita('a', dia, '09:00', 60),
    cita('b', dia, '09:30', 60),
    cita('c', dia, '10:00', 30),
    cita('d', dia, '12:00', 60),
    cita('otro', '2026-10-30', '09:00', 60),
  ];
  const u = ubicarDelDia(dia, citas);
  const de = (id: string) => u.find((x) => x.cita.id === id)!;
  ok(u.length === 4, 'solo las de ese día', String(u.length));
  ok(de('a').carril === 0 && de('b').carril === 1, 'a y b se pisan: dos carriles');
  ok(de('c').carril === 0, 'c entra en el carril de a, que ya terminó a las 10');
  ok(de('a').carriles === 2 && de('b').carriles === 2 && de('c').carriles === 2, 'el grupo entero mide dos carriles');
  ok(de('d').carril === 0 && de('d').carriles === 1, 'la de las 12, sola: ancho completo');
  ok(de('a').desde === 9 * 60 && de('a').hasta === 10 * 60, 'de 9 a 10, en minutos de la clínica');
}

console.log('\n6) La ruta: horario, bloqueos y días cerrados de la doctora');
{
  const TOKEN = jwt.sign({ sub: 'u1', role: 'RECEPCION', email: 'r@a.co' }, 'prueba');
  const pedir = (url: string, conToken = true) =>
    new NextRequest(url, { headers: conToken ? { authorization: `Bearer ${TOKEN}` } : {} }) as never;

  await prisma.blackout.deleteMany({});
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:cerrado-doctora:' } } });
  await prisma.businessHour.deleteMany({});
  for (const [d, h] of Object.entries(HORARIO)) {
    await prisma.businessHour.create({ data: { dayOfWeek: Number(d), openTime: h.open, closeTime: h.close, active: true } });
  }
  await prisma.blackout.create({
    data: { startsAt: new Date('2026-10-30T13:00:00Z'), endsAt: new Date('2026-10-30T23:00:00Z'), reason: 'Congreso' },
  });
  await prisma.blackout.create({
    data: { startsAt: new Date('2026-12-24T05:00:00Z'), endsAt: new Date('2026-12-26T05:00:00Z'), reason: 'Navidad' },
  });
  await prisma.setting.create({ data: { key: 'agenda:cerrado-doctora:2026-10-29', value: '{"motivo":"viaje"}' } });

  const sinToken = await horarioDeLaAgenda(pedir('http://x/api/agenda/horario?desde=2026-10-26&hasta=2026-11-01', false), {} as never);
  ok(sinToken.status === 401, 'sin sesión no responde', String(sinToken.status));

  const r = await horarioDeLaAgenda(pedir('http://x/api/agenda/horario?desde=2026-10-26&hasta=2026-11-01'), {} as never);
  const datos = (await r.json()) as { horario: HorarioSemanal; bloqueos: Array<{ reason: string }>; cerradosDoctora: string[] };
  ok(r.status === 200, 'responde', String(r.status));
  ok(datos.horario[2]?.open === '15:30' && datos.horario[0]?.open === '07:00', 'el horario de la base', JSON.stringify(datos.horario[2]));
  ok(datos.bloqueos.length === 1 && datos.bloqueos[0].reason === 'Congreso', 'solo el bloqueo que toca la semana', JSON.stringify(datos.bloqueos));
  ok(JSON.stringify(datos.cerradosDoctora) === '["2026-10-29"]', 'y el día que la doctora cerró', JSON.stringify(datos.cerradosDoctora));

  const mal = await horarioDeLaAgenda(pedir('http://x/api/agenda/horario?desde=2026-11-01&hasta=2026-10-26'), {} as never);
  ok(mal.status === 400, 'al revés, error claro', String(mal.status));
  const largo = await horarioDeLaAgenda(pedir('http://x/api/agenda/horario?desde=2026-01-01&hasta=2026-12-31'), {} as never);
  ok(largo.status === 400, 'un año entero, no', String(largo.status));

  await prisma.blackout.deleteMany({});
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:cerrado-doctora:' } } });
}

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
