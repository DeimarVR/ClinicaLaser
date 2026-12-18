import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { cambiosRespectoA, normalizarSigno, signosDe } from '../src/lib/signosVitales.ts';
import { POST as crearCapilar } from '../src/app/api/clinical-records/route.ts';
import { POST as crearFacial } from '../src/app/api/facial/route.ts';
import { GET as ultimos } from '../src/app/api/patients/[id]/signos-vitales/route.ts';

/**
 * 5/11, la doctora: talla, peso, frecuencia cardíaca y presión arterial en la
 * historia clínica. El dueño: «que se llene una vez y la próxima vez traiga los
 * datos anteriores; si algo cambió, ella lo modifica».
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

const e = env as Record<string, unknown>;
e.JWT_SECRET = 'prueba';
await sembrar();
const usuario = await prisma.user.findFirst();
const TOKEN = jwt.sign({ sub: usuario!.id, role: 'ADMIN', email: usuario!.email, fullName: usuario!.fullName }, 'prueba');
const pedir = (ruta: string, cuerpo?: unknown) =>
  new NextRequest(`http://x${ruta}`, {
    method: cuerpo ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
  });

console.log('\n1) Lo que se acepta');
ok(normalizarSigno('weightKg', '80') === '80' && normalizarSigno('weightKg', '80,5') === '80.5', 'peso: «80» y «80,5» (se guarda con punto)');
ok(normalizarSigno('heightCm', '172') === '172', 'talla en centímetros');
ok(normalizarSigno('heartRate', '72') === '72', 'frecuencia cardíaca');
ok(normalizarSigno('bloodPressure', '120/80') === '120/80' && normalizarSigno('bloodPressure', ' 120 / 80 ') === '120/80', 'presión arterial «120/80», con o sin espacios');
ok(normalizarSigno('weightKg', '') === null && normalizarSigno('bloodPressure', null) === null, 'vacío es vacío');
for (const [c, v] of [['weightKg', '800'], ['weightKg', 'ochenta'], ['heightCm', '1.72'], ['heartRate', '7.5'], ['bloodPressure', '120'], ['bloodPressure', '80/120']] as const) {
  ok(normalizarSigno(c, v) === undefined, `no sirve: ${c} «${v}»`);
}
ok(
  cambiosRespectoA(signosDe({ weightKg: '80', heartRate: '76' }), signosDe({ weightKg: '80', heartRate: '72' })).join() === 'heartRate',
  'se sabe qué cambió respecto a lo copiado',
);

console.log('\n2) Se guardan en la ficha capilar y en la facial');
const paciente = await prisma.patient.create({
  data: { fullName: 'Paciente Signos', phone: '573004445511', publicToken: `pac-sv-${Date.now()}` },
});
const linea = (fecha: string, extra: Record<string, unknown>) => ({
  sessionDate: fecha,
  controlLabel: '1H',
  ...extra,
});
const r1 = await crearCapilar(
  pedir('/api/clinical-records', {
    patientId: paciente.id,
    procedureDate: '2026-10-03',
    patientName: 'Paciente Signos',
    careType: 'TERAPIAS_CAPILARES',
    markedZones: [],
    entries: [linea('2026-10-03', { weightKg: '80,5', heightCm: '172', heartRate: '72', bloodPressure: '120/80' })],
  }) as never,
  {} as never,
);
const ficha = (await r1.json()) as { id: string; entries: Array<Record<string, string | null>> };
ok(r1.status === 201 && ficha.entries[0]?.weightKg === '80.5' && ficha.entries[0]?.bloodPressure === '120/80', '⚠ la sesión capilar guarda los cuatro', JSON.stringify(ficha.entries?.[0] && signosDe(ficha.entries[0])));

const malo = await crearCapilar(
  pedir('/api/clinical-records', {
    patientId: paciente.id,
    procedureDate: '2026-10-04',
    patientName: 'Paciente Signos',
    careType: 'TERAPIAS_CAPILARES',
    markedZones: [],
    entries: [linea('2026-10-04', { weightKg: '800' })],
  }) as never,
  {} as never,
);
const textoMalo = JSON.stringify(await malo.json());
ok(malo.status >= 400 && malo.status < 500 && /peso va en kilos/.test(textoMalo), 'un peso imposible se rechaza diciendo por qué', textoMalo.slice(0, 160));

console.log('\n3) La sesión nueva trae los de la última vez');
let u = (await (await ultimos(pedir(`/api/patients/${paciente.id}/signos-vitales`) as never, { params: { id: paciente.id } } as never)).json()) as { signos: Record<string, string | null> | null };
ok(u.signos?.weightKg === '80.5' && u.signos?.heightCm === '172' && u.signos?.fecha?.startsWith('2026-10-03') === true, '⚠ los últimos del paciente, con la fecha de esa sesión', JSON.stringify(u.signos));

// En la facial, más reciente, solo se tomó peso y pulso: la talla y la presión siguen saliendo de antes.
const rf = await crearFacial(
  pedir('/api/facial', {
    patientId: paciente.id,
    openedAt: '2026-11-05',
    patientName: 'Paciente Signos',
    concerns: [],
    entries: [{ sessionDate: '2026-11-05', zones: [], weightKg: '79', heartRate: '76', heightCm: '', bloodPressure: '' }],
  }) as never,
  {} as never,
);
const facial = (await rf.json()) as { entries?: Array<Record<string, string | null>> };
ok(rf.status === 201 && facial.entries?.[0]?.weightKg === '79', 'la sesión facial también los guarda', JSON.stringify(facial).slice(0, 120));
u = (await (await ultimos(pedir(`/api/patients/${paciente.id}/signos-vitales`) as never, { params: { id: paciente.id } } as never)).json()) as typeof u;
ok(
  u.signos?.weightKg === '79' && u.signos?.heartRate === '76' && u.signos?.heightCm === '172' && u.signos?.bloodPressure === '120/80',
  '⚠ cada dato el más reciente que exista, venga de la ficha que venga',
  JSON.stringify(u.signos),
);
const otro = await prisma.patient.create({ data: { fullName: 'Sin Signos', phone: '573004445512', publicToken: `pac-sv2-${Date.now()}` } });
u = (await (await ultimos(pedir(`/api/patients/${otro.id}/signos-vitales`) as never, { params: { id: otro.id } } as never)).json()) as typeof u;
ok(u.signos === null, 'un paciente sin signos guardados: nada que copiar');

await prisma.clinicalRecord.deleteMany({ where: { patientId: paciente.id } });
await prisma.facialRecord.deleteMany({ where: { patientId: paciente.id } });
await prisma.patient.deleteMany({ where: { id: { in: [paciente.id, otro.id] } } });

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
