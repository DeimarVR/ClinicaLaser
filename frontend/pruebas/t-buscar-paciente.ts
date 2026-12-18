import { prisma } from './dobles/prisma.ts';
import { GET as listar } from '../src/app/api/patients/route.ts';
import { fechaDeLaFrase, hoyEnLaClinica } from '../src/server/modules/asistente/lenguaje.ts';
import { interpretar } from '../src/server/modules/asistente/reglas.ts';
import { loQueHace } from '../src/server/modules/asistente/herramientas.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');
const buscar = async (q: string) => {
  const r = await listar(
    new NextRequest(`http://x/api/patients?q=${encodeURIComponent(q)}&take=8&active=true`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    }) as never,
    {} as never,
  );
  const d = (await r.json()) as { items: Array<{ fullName: string }> };
  return d.items.map((p) => p.fullName);
};

/*
 * LAS FICHAS SE SIEMBRAN AQUÍ, y esto es el arreglo de un problema de verdad.
 *
 * Esta prueba daba por hechas dos fichas de la base —«Dorado Baluna» y «Dorado
 * Fanny Baluna Dorecia»— y no las creaba. Mientras ninguna otra suite tocara
 * la tabla, funcionaba; en cuanto otra la vacía, esta falla, y falla además
 * según el ORDEN en que se corran, que es la peor clase de prueba: la que
 * acusa al código de algo que hizo la de al lado.
 *
 * Al revés también: estas dos fichas, dejadas ahí, hacían fallar a las suites
 * del bot, que cuentan cuántos «dorado baluna» encajan con lo que se escribe.
 * Por eso se borran al acabar.
 */
const FICHAS = [
  { id: 'bp_1', fullName: 'Dorado Baluna', documentId: '1085123456', phone: '573001112233' },
  {
    id: 'bp_2',
    fullName: 'Dorado Fanny Baluna Dorecia',
    documentId: '1085777888',
    phone: '573009100032',
  },
];
for (const ficha of FICHAS) {
  await prisma.patient.upsert({
    where: { id: ficha.id },
    update: { ...ficha, active: true },
    create: { ...ficha, publicToken: `tok-${ficha.id}`, active: true },
  });
}

console.log('1) Buscar al paciente por como se le dice');
{
  const r = await buscar('Dorado Baluna');
  ok(r.includes('Dorado Baluna'), '«Dorado Baluna» encuentra a Dorado Baluna', JSON.stringify(r));
  ok(
    r.includes('Dorado Fanny Baluna Dorecia'),
    'y TAMBIÉN a «Dorado Fanny Baluna Dorecia» — el segundo nombre ya no lo esconde',
    JSON.stringify(r),
  );
}
{
  const r = await buscar('baluna dorado');
  ok(r.length >= 2, 'el orden de las palabras da igual', JSON.stringify(r));
}
{
  const r = await buscar('baluna');
  ok(r.length >= 2, 'solo el apellido trae a los dos', JSON.stringify(r));
}
{
  const r = await buscar('dorado dorecia');
  ok(
    r.includes('Dorado Fanny Baluna Dorecia') && !r.includes('Dorado Baluna'),
    'exige TODAS las palabras: no devuelve a cualquier Dorado',
    JSON.stringify(r),
  );
}
{
  const r = await buscar('1085123456');
  ok(r.includes('Dorado Baluna'), 'la cédula entera sigue funcionando', JSON.stringify(r));
}
{
  const r = await buscar('573009100032');
  ok(r.includes('Dorado Fanny Baluna Dorecia'), 'y el teléfono', JSON.stringify(r));
}

console.log('\n2) «El día 9» y el año');
{
  const hoy = hoyEnLaClinica();
  const r = interpretar('agendame una cita para dorado baluna el dia 9');
  ok(r?.action?.type === 'nueva_cita', '«el dia 9» ya se entiende', String(r?.action?.type));
  /* El próximo día 9: este mes o el siguiente (el 10/12 es el 9 de enero, del año que viene). */
  const fecha = String(r?.action?.fecha);
  const dias = (Date.parse(`${fecha}T12:00:00Z`) - Date.parse(`${hoy}T12:00:00Z`)) / 86_400_000;
  ok(fecha.endsWith('-09') && dias >= 0 && dias <= 31, '  y es el PRÓXIMO día 9, con su año', fecha);
  ok(String(r?.action?.fecha).endsWith('-09'), '  y el día 9', String(r?.action?.fecha));
  ok(r?.action?.paciente === 'dorado baluna', '  con el paciente', String(r?.action?.paciente));
}
{
  ok(fechaDeLaFrase('el día 9') === fechaDeLaFrase('el 9'), '«el día 9» y «el 9» son lo mismo');
}

console.log('\n3) El chat dice QUÉ día entendió');
{
  const hoy = hoyEnLaClinica();
  const frase = loQueHace('nueva_cita', { fecha: hoy, hora: '18:00' });
  ok(frase.includes('hoy'), 'la frase nombra el día', frase);
  ok(frase.includes('18:00'), 'y la hora', frase);
}
{
  const frase = loQueHace('nueva_cita', { fecha: '2027-03-09', hora: '18:00' });
  ok(frase.includes('9 de marzo'), 'un día lejano se dice en palabras, no en ISO', frase);
}

/* Las fichas sembradas se van: dejarlas ahí rompe las suites del bot. */
await prisma.patient.deleteMany({ where: { id: { in: FICHAS.map((f) => f.id) } } });

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
await prisma.$disconnect();
