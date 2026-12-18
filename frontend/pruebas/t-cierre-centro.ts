import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { cierresDelCentro, cierreQueContiene } from '../src/server/modules/agenda/cierresDelCentro.ts';
import { avisoDelCierre, contextoDe, herramientaLlamada } from '../src/server/modules/bot/herramientas.ts';
import { hoyEnLaClinica } from '../src/server/modules/asistente/lenguaje.ts';
import { addDays, parseZonedDateTime, toZonedDateKey } from '../src/server/lib/datetime.ts';

/**
 * 18/12: el centro cierra del 31/12 al 7/1, doctora y auxiliar. El bloqueo ya
 * tapaba la agenda, pero el bot no sabía decir que el centro está cerrado: al
 * que pedía uno de esos días le decía «ese día no hay» como si estuviera llena.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

await sembrar();
const ZONA = env.CLINIC_TIMEZONE as string;
const hoy = hoyEnLaClinica();
const dia = (n: number) => toZonedDateKey(addDays(parseZonedDateTime(hoy, '12:00', ZONA), n), ZONA);

/* Un cierre de 8 días que empieza en 10, y un bloqueo de MEDIO día en 25. */
const D = dia(10);
const finDelCierre = dia(17);
await prisma.blackout.deleteMany({});
await prisma.blackout.create({
  data: { id: 'prueba-cierre', startsAt: parseZonedDateTime(D, '00:00', ZONA), endsAt: parseZonedDateTime(dia(18), '00:00', ZONA), reason: 'vacaciones de prueba' },
});
const PARCIAL = dia(25);
await prisma.blackout.create({
  data: { id: 'prueba-parcial', startsAt: parseZonedDateTime(PARCIAL, '07:00', ZONA), endsAt: parseZonedDateTime(PARCIAL, '12:00', ZONA), reason: 'procedimiento' },
});

console.log('\n1) Qué días cierra el centro');
let c = await cierresDelCentro(dia(12), dia(12));
ok(c.length === 1 && c[0].desde === D && c[0].hasta === finDelCierre, 'pedir un día de en medio trae el cierre ENTERO', JSON.stringify(c));
ok(Boolean(cierreQueContiene(c, dia(12))) && !cierreQueContiene(c, dia(18)), 'el día 18 ya no está cerrado');
c = await cierresDelCentro(PARCIAL, PARCIAL);
ok(c.length === 0, 'un bloqueo de medio día NO cuenta como día cerrado', JSON.stringify(c));
c = await cierresDelCentro(dia(1), dia(5));
ok(c.length === 0, 'fuera del cierre no sale nada');
ok(avisoDelCierre([], null) === '', 'sin cierres, sin aviso');

console.log('\n2) El bot, cuando piden un día cerrado');
const ctx = await contextoDe('whatsapp', '573004461218', 'Pilar');
const ver = herramientaLlamada('ver_horarios_libres')!;
let r = await ver.ejecutar({ fecha: dia(12), tratamiento: 'Mesoterapia capilar' }, ctx);
ok(/centro est[aá] CERRADO/.test(r.paraElModelo), '⚠ le dice al modelo que el centro está cerrado', r.paraElModelo.slice(0, 200));
ok(!/vacaciones de prueba/.test(r.paraElModelo), 'no le pasa el motivo interno');
const ofrecido = /\((\d{4}-\d{2}-\d{2})\)/.exec(r.paraElModelo)?.[1] ?? '';
ok(ofrecido > finDelCierre, 'lo que ofrece es después del cierre', ofrecido);

console.log('\n3) Un día abierto no lleva el aviso');
r = await ver.ejecutar({ fecha: dia(19), tratamiento: 'Mesoterapia capilar' }, ctx);
ok(!/CERRADO/.test(r.paraElModelo), 'pidiendo después del cierre, sin aviso', r.paraElModelo.slice(0, 160));

console.log('\n4) El horario del centro avisa los cierres');
const datos = herramientaLlamada('datos_del_centro')!;
r = await datos.ejecutar({ que: 'horario' }, ctx);
ok(/SIN ATENCI[OÓ]N/.test(r.paraElModelo), '⚠ el horario dice qué días no hay atención', r.paraElModelo.slice(-200));

await prisma.blackout.deleteMany({});
r = await datos.ejecutar({ que: 'horario' }, ctx);
ok(!/SIN ATENCI[OÓ]N/.test(r.paraElModelo), 'sin bloqueos, el horario sale como siempre');

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
