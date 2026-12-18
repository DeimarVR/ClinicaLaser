import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { buscarTratamiento, importarCitasDelCalendario, importarSiSePuede } from '../src/server/services/importarCalendario.ts';
import { NOTA_DEL_CALENDARIO, recienTraida, vinoDelCalendario } from '../src/lib/citaDelCalendario.ts';

/**
 * 22/10, el dueño: «cuando traemos citas del calendario no podemos ver cuáles
 * fueron». El resultado trae TODAS con su id y su día, y en la agenda se
 * reconocen por su nota (las de las últimas 24 h, como nuevas).
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

await sembrar();
const sufijo = Date.now();
// Las 10 de la noche en Pasto ya es otro día en UTC: el día tiene que salir el de Pasto.
const enCuatroDias = new Date(Date.now() + 4 * 86400_000);
const noche = new Date(Date.UTC(enCuatroDias.getUTCFullYear(), enCuatroDias.getUTCMonth(), enCuatroDias.getUTCDate(), 3, 0));
const diaDePasto = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).format(noche);
const tarde = new Date(Date.UTC(enCuatroDias.getUTCFullYear(), enCuatroDias.getUTCMonth(), enCuatroDias.getUTCDate(), 21, 30));
const eventos = [
  { id: `ev-al-${sufijo}`, titulo: 'Cita: Irene López meso', descripcion: null, inicio: tarde, fin: new Date(tarde.getTime() + 3600_000), htmlLink: 'https://calendar.google.com/x' },
  { id: `ev-mf-${sufijo}`, titulo: 'Cita: Zenón Jenaro Ortiz 3001234567 mesoterapia', descripcion: null, inicio: noche, fin: new Date(noche.getTime() + 3600_000), htmlLink: null },
  { id: `ev-otro-${sufijo}`, titulo: 'Reunión de equipo', descripcion: null, inicio: tarde, fin: tarde, htmlLink: null },
];
(globalThis as { __eventosDelCalendario?: unknown[] }).__eventosDelCalendario = eventos;

console.log('\n1) Lo que devuelve «Traer del calendario»');
const r = await importarCitasDelCalendario();
ok(r.creadas.length === 2, 'se traen las dos citas (la reunión no)', String(r.creadas.length));
const ids = r.creadas.map((c) => c.id);
const enLaBase = await prisma.appointment.findMany({ where: { id: { in: ids } } });
ok(enLaBase.length === 2, 'cada una con el id de la cita creada');
const mf = r.creadas.find((c) => c.paciente.startsWith('Zenón'));
ok(mf?.dia === diaDePasto, 'el día va en hora de Pasto, no en UTC', `${mf?.dia} / ${diaDePasto}`);
const al = r.creadas.find((c) => c.paciente.startsWith('Irene'));
ok(Boolean(al && al.avisos.length > 0), 'la de Irene (sin celular) trae sus avisos', JSON.stringify(al?.avisos));
ok(enLaBase.every((c) => c.message?.startsWith(NOTA_DEL_CALENDARIO)), 'la nota empieza como la reconoce la agenda');

console.log('\n2) Cómo las reconoce la agenda');
for (const c of enLaBase) {
  const item = { message: c.message, createdAt: c.createdAt.toISOString() };
  ok(vinoDelCalendario(c.message) && recienTraida(item), `«Nueva del calendario»: ${c.contactName}`);
  ok(!recienTraida(item, c.createdAt.getTime() + 25 * 3600_000), `al día siguiente, solo «Del calendario»: ${c.contactName}`);
}
ok(!vinoDelCalendario('Agendada desde el panel') && !vinoDelCalendario(null), 'las demás citas no llevan la marca');
ok(!recienTraida({ message: 'otra nota', createdAt: new Date().toISOString() }), 'recién creada pero no del calendario: sin marca');

console.log('\n3) Otra vez el botón: nada nuevo');
const r2 = await importarCitasDelCalendario();
ok(r2.creadas.length === 0 && r2.yaEstaban >= 2, 'no se duplican', JSON.stringify({ creadas: r2.creadas.length, yaEstaban: r2.yaEstaban }));

console.log('\n4) Dos pasadas a la vez (cada hora, el cron y el botón pueden cruzarse)');
const nuevo = { id: `ev-par-${sufijo}`, titulo: `Cita: Paciente Doble ${sufijo} 3009876543 mesoterapia`, descripcion: null, inicio: tarde, fin: new Date(tarde.getTime() + 3600_000), htmlLink: null };
(globalThis as { __eventosDelCalendario?: unknown[] }).__eventosDelCalendario = [...eventos, nuevo];
const [p1, p2, p3] = await Promise.all([importarCitasDelCalendario(), importarCitasDelCalendario(), importarCitasDelCalendario()]);
const delDoble = await prisma.appointment.findMany({ where: { googleEventId: nuevo.id } });
ok(delDoble.length === 1, 'queda UNA sola cita del evento', String(delDoble.length));
ok(p1.creadas.length + p2.creadas.length + p3.creadas.length === 1, 'y solo una pasada la cuenta como nueva',
  [p1, p2, p3].map((p) => p.creadas.length).join('/'));
ok(Boolean(delDoble[0]?.patientId), 'la cita que queda conserva su paciente');
const pacientesDobles = await prisma.patient.findMany({ where: { fullName: { contains: `Doble ${sufijo}` } }, select: { id: true } });
ok(pacientesDobles.length === 1, 'sin pacientes repetidos', String(pacientesDobles.length));

console.log('\n5) La pasada automática (cron), con el calendario conectado desde el panel');
// 4/11: el cron decía «sin conectar» porque solo miraba la variable de Vercel, y el permiso está en la base.
const g = globalThis as Record<string, unknown>;
const e = (await import('./dobles/env.ts')).env as Record<string, unknown>;
delete e.GOOGLE_REFRESH_TOKEN;
const otro = { id: `ev-cron-${sufijo}`, titulo: `Cita: Paciente Cron ${sufijo} 3001112244 mesoterapia`, descripcion: null, inicio: tarde, fin: new Date(tarde.getTime() + 3600_000), htmlLink: null };
g.__eventosDelCalendario = [...eventos, nuevo, otro];
g.__googleConectado = false;
ok(/sin conectar/.test(await importarSiSePuede()), 'sin conectar, no importa nada');
g.__googleConectado = true;
const delCron = await importarSiSePuede();
ok(/^1 citas nuevas/.test(delCron), '⚠ conectado desde el panel (sin la variable de Vercel), el cron SÍ trae las citas', delCron);
g.__googleConectado = undefined;
const delOtro = await prisma.appointment.findMany({ where: { googleEventId: otro.id }, select: { id: true, patientId: true } });

console.log('\n6) «Valoración primera vez» es la valoración, sin aviso');
// 5/11: cinco citas del sábado 14 entraron con «no se reconoció el tratamiento» aunque decían valoración.
{
  const catalogo = [
    { id: 'meso', name: 'Mesoterapia capilar', slug: 'mesoterapia-capilar', durationMin: 30 },
    { id: 'dx', name: 'Diagnóstico tricológico', slug: 'diagnostico-tricologico', durationMin: 30 },
    { id: 'prp', name: 'Plasma rico en plaquetas (PRP)', slug: 'plasma-rico-en-plaquetas', durationMin: 45 },
    { id: 'cpt', name: 'Control Postrasplante', slug: 'control-de-trasplante', durationMin: 20 },
  ];
  for (const t of ['valoración primera vez', 'cita valoración por primera vez', 'valoracion por primera vez', 'Valoración', 'dx']) {
    ok(buscarTratamiento(t, catalogo)?.id === 'dx', `«${t}» → Diagnóstico tricológico`, buscarTratamiento(t, catalogo)?.name);
  }
  ok(buscarTratamiento('meso', catalogo)?.id === 'meso' && buscarTratamiento('prp', catalogo)?.id === 'prp', 'lo de siempre sigue igual');
  ok(buscarTratamiento('cita por primera vez', catalogo) === null, '«cita por primera vez» sola no dice el tratamiento: no se adivina');
}

(globalThis as { __eventosDelCalendario?: unknown[] }).__eventosDelCalendario = undefined;
await prisma.appointment.deleteMany({ where: { id: { in: [...ids, ...delDoble.map((d) => d.id), ...delOtro.map((d) => d.id)] } } });
await prisma.patient.deleteMany({ where: { id: { in: delOtro.map((d) => d.patientId).filter((x): x is string => Boolean(x)) } } });
await prisma.patient.deleteMany({ where: { id: { in: pacientesDobles.map((p) => p.id) } } });

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
