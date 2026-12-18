/**
 * REVISIÓN ADVERSARIAL: conUnDedazo() + el tope de 5 de buscarFichas().
 *
 * `buscarFichas` trae como mucho 5 fichas, ordenadas por `updatedAt desc`.
 * `conUnDedazo` filtra ESAS CINCO por parecido ≥ 0,9. Si el paciente que se
 * busca no está entre las cinco más recientes y otro homónimo sí, el filtro
 * deja UNA sola ficha — la equivocada — y `laCitaDeLaQueHablan` la da por
 * buena sin preguntar.
 */
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { herramientaDelPanel } from '@/server/modules/panel/herramientas';
import { buscarFichas } from '@/server/modules/patients/busqueda.service';
import { parecido } from '@/lib/parecido';

let malos = 0;
let total = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : ' FALLA', texto, extra ? `\n        ${extra}` : '');
  if (!cond) malos += 1;
}

const servicios = await sembrar();
await prisma.appointment.deleteMany({});
await prisma.patient.deleteMany({});

async function paciente(fullName: string, i: number, cuandoSeTocó: Date) {
  const p = await prisma.patient.create({
    data: {
      fullName,
      documentId: `10859000${i}`,
      phone: `5730099900${i}`,
      active: true,
      publicToken: `pt-${Math.random().toString(36).slice(2, 14)}`,
    },
  });
  // `buscarFichas` ordena por `updatedAt desc`: hay que poder fijarlo.
  await prisma.$executeRaw`UPDATE patients SET "updatedAt" = ${cuandoSeTocó} WHERE id = ${p.id}`;
  return p;
}

async function cita(p: { id: string; fullName: string; phone: string }, enHoras: number) {
  const inicia = new Date(Date.now() + enHoras * 60 * 60_000);
  return prisma.appointment.create({
    data: {
      serviceId: servicios.valoracion.id,
      patientId: p.id,
      contactName: p.fullName,
      contactPhone: p.phone,
      startsAt: inicia,
      endsAt: new Date(inicia.getTime() + 30 * 60_000),
      status: 'PENDIENTE',
      manageToken: `tok-${Math.random().toString(36).slice(2, 14)}`,
      source: 'TELEFONO',
    },
  });
}

const ahora = Date.now();
const haceDias = (n: number) => new Date(ahora - n * 24 * 60 * 60_000);

/*
 * La base de una clínica de Pasto: «Celenio» es un apellido corriente.
 * Cinco fichas tocadas esta semana y la del paciente que llama, que no ha
 * venido en un año.
 */
const relleno = [
  'Fanny Simón Celenio Demetrio',
  'Doruna Elvira Celenio',
  'Macario Celenio Rodrigo',
  'Helosio Celenio Burbano',
  'Eloísa Celenio Ortiz',
];
for (let i = 0; i < relleno.length; i += 1) {
  await paciente(relleno[i], i, haceDias(i + 1));
}
// La homónima tocada hace poco…
const ojeda = await paciente('Ojeda Helira Celenio', 10, haceDias(0.5));
// …y EL PACIENTE QUE LLAMA, que no se toca desde hace un año.
const acosta = await paciente('Acosta Elsa Helira Celenio', 11, haceDias(365));

const suya = await cita(acosta, 30);
const deMarta = await cita(ojeda, 50);

/* Lo que escribe quien atiende, con la a de más al final. */
const ESCRITO = 'helira pantojaa';

console.log('\n=== lo que ve el servidor ===');
const exacta = await buscarFichas(ESCRITO);
console.log(`    buscarFichas("${ESCRITO}") → ${exacta.length} fichas (la base compara letra a letra)`);
const trozo = 'pantoj';
const candidatas = await buscarFichas(trozo);
console.log(`    buscarFichas("${trozo}") → ${candidatas.length} fichas (TOPE = 5):`);
for (const c of candidatas) {
  console.log(`      · ${c.fullName}  parecido=${parecido(ESCRITO, c.fullName).toFixed(2)}`);
}
const enLaBase = await prisma.patient.count({ where: { fullName: { contains: 'Pantoj' } } });
console.log(`    …pero en la base hay ${enLaBase} fichas con «Pantoj».`);
console.log(
  `    el paciente que llama («${acosta.fullName}») parecido=${parecido(ESCRITO, acosta.fullName).toFixed(2)}, y NO está en las cinco.`,
);

console.log('\n=== lo que hace cancelar_cita ===');
const cancelar = herramientaDelPanel('cancelar_cita', 'ADMIN')!;
const r = await cancelar.ejecutar(
  { q: ESCRITO, confirmado: 'si' },
  { canal: 'panel', rol: 'ADMIN' } as never,
);
console.log('    resultado:', JSON.stringify(r.paraElModelo ?? r));
console.log('    accion   :', JSON.stringify(r.accion ?? null));

const deLuis = await prisma.appointment.findUnique({ where: { id: suya.id } });
const deMartaDespues = await prisma.appointment.findUnique({ where: { id: deMarta.id } });
console.log('    cita de Acosta (el que llamó):', deLuis?.status);
console.log('    cita de Ojeda             :', deMartaDespues?.status);

ok(
  deMartaDespues?.status === 'PENDIENTE',
  'A: no se cancela la cita de una homónima que nadie nombró',
  'el tope de 5 de buscarFichas() recorta a los candidatos ANTES del filtro de 0,9: ' +
    'queda una sola ficha, se da por buena sin preguntar, y es la de otra persona',
);
ok(
  !(deMartaDespues?.status === 'CANCELADA' && deLuis?.status === 'PENDIENTE'),
  'B: o se toca la cita del que llamó, o no se toca ninguna',
);

console.log(`\n${'='.repeat(70)}`);
console.log(`total=${total}  fallos=${malos}`);
await prisma.$disconnect();
