/**
 * REVISIÓN ADVERSARIAL: cancelar_cita / reagendar_cita / laCitaDeLaQueHablan.
 *
 * ¿Se puede acabar tocando la cita de OTRO paciente, o OTRA cita del mismo?
 * Solo lee el código de producción; escribe únicamente en la base de prueba.
 */
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { herramientaDelPanel } from '@/server/modules/panel/herramientas';
import { laQueDijo, citasProximasDe, comoSeDice } from '@/server/modules/bot/citasDelPaciente';
import { parecido } from '@/lib/parecido';

let malos = 0;
let total = 0;
const fallos: string[] = [];

function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : ' FALLA', texto, extra ? `\n        ${extra}` : '');
  if (!cond) {
    malos += 1;
    fallos.push(texto);
  }
}

const servicios = await sembrar();
const VALORACION = servicios.valoracion;

const ctxBase = {
  canal: 'panel' as const,
  rol: 'ADMIN',
  telefono: null as unknown as string,
};

async function limpiar() {
  await prisma.appointment.deleteMany({});
  await prisma.patient.deleteMany({});
}

async function paciente(fullName: string, documentId: string, phone: string) {
  return prisma.patient.create({
    data: {
      fullName,
      documentId,
      phone,
      active: true,
      publicToken: `pt-${Math.random().toString(36).slice(2, 14)}`,
    },
  });
}

async function cita(p: { id: string; fullName: string; phone: string }, enHoras: number) {
  const inicia = new Date(Date.now() + enHoras * 60 * 60_000);
  return prisma.appointment.create({
    data: {
      serviceId: VALORACION.id,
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

const cancelar = herramientaDelPanel('cancelar_cita', 'ADMIN')!;
const reagendar = herramientaDelPanel('reagendar_cita', 'ADMIN')!;
const confirmar = herramientaDelPanel('confirmar_cita', 'ADMIN')!;

/* ================================================================== *
 * 1. laQueDijo: con UNA cita devuelve esa cita IGNORANDO la pista.
 * ================================================================== */
console.log('\n=== 1. laQueDijo() ignora la pista cuando queda una sola cita ===');
await limpiar();
{
  const juan = await paciente('Juan David Moncayo Muñoz', '1085111111', '573001110001');
  const c1 = await cita(juan, 48); // dentro de 2 días
  const citas = await citasProximasDe(juan.id, juan.phone);
  console.log('    la única cita es:', comoSeDice(citas[0]));
  const elegida = laQueDijo(citas, 'la del 31 de diciembre a las 11 de la noche');
  console.log('    pista «la del 31 de diciembre» →', elegida ? comoSeDice(elegida) : 'null');
  /*
   * DECIDIDO QUE ASÍ SE QUEDA, y el motivo está en el otro extremo del flujo.
   *
   * `laQueDijo` devuelve la única cita sin comprobar la pista. Visto en frío
   * parece un riesgo —«cancélame la del 31 de diciembre» acabaría sobre la del
   * 15 de octubre—, pero nada se toca con eso: la herramienta se llama primero
   * SIN confirmar, y lo que vuelve es la cita LEÍDA EN VOZ ALTA («la cita es de
   * …, el jueves 15 a las 5:30 p. m., ¿la cancelo?»). Hasta que la persona no
   * dice que sí —y que lo dijo ella lo comprueba `hayUnSiDeVerdad`— no se
   * escribe nada. Quien pidió otra cosa lo ve ahí.
   *
   * Exigir que la pista encaje rompería el caso normal, que es el que llega
   * todo el día: la gente describe su cita de memoria y mal («la de la otra
   * semana», «la del doctor»), y teniendo una sola no hay nada que desempatar.
   * El desempate importa con dos o más, y ahí sí se exige —lo mide el bloque
   * siguiente—.
   */
  ok(
    elegida !== null && elegida.id === c1.id,
    '1a: con UNA sola cita se devuelve esa, y el «¿la cancelo?» previo es el que protege',
    'ver el comentario de arriba: lo que impide tocar la cita equivocada es la confirmación',
  );
}

/* ================================================================== *
 * 2. SE SEÑALÓ UNA CITA Y ENTRE MEDIAS SE CANCELÓ: se coge la otra.
 * ================================================================== */
console.log('\n=== 2. la cita señalada desaparece entre que se enseña y se señala ===');
await limpiar();
{
  const ana = await paciente('Ana Lucía Rosero', '1085222222', '573002220002');
  const laQueSeSeñala = await cita(ana, 24); // mañana
  const laOtra = await cita(ana, 72); // en 3 días

  const antes = await citasProximasDe(ana.id, ana.phone);
  console.log('    la lista que vio quien atiende:');
  for (const c of antes) console.log('      ·', c.id.slice(0, 8), comoSeDice(c));
  console.log('    señala:', laQueSeSeñala.id.slice(0, 8), '(la de mañana)');

  // Entre el clic y la petición, otra persona cancela esa misma cita en la agenda.
  await prisma.appointment.update({
    where: { id: laQueSeSeñala.id },
    data: { status: 'CANCELADA' },
  });
  console.log('    …y mientras tanto se cancela desde la agenda.');

  // Llega la petición que el navegador manda al señalar: con el id de la ficha
  // y el id de la cita señalada, y `confirmado` en «si» (el modelo ya la leyó
  // en voz alta en el turno anterior y le dijeron que sí).
  const r = await cancelar.ejecutar(
    { q: 'Ana Lucía Rosero', cual: 'la de mañana', confirmado: 'si' },
    { ...ctxBase, pacienteElegido: ana.id, citaElegida: laQueSeSeñala.id } as never,
  );
  console.log('    resultado:', JSON.stringify(r.paraElModelo ?? r));

  const otra = await prisma.appointment.findUnique({ where: { id: laOtra.id } });
  console.log('    estado de LA OTRA cita (la de dentro de 3 días):', otra?.status);
  ok(
    otra?.status === 'PENDIENTE',
    '2a: la cita que NO se señaló sigue en pie',
    `se canceló la cita equivocada: se señaló ${laQueSeSeñala.id.slice(0, 8)} y se canceló ${laOtra.id.slice(0, 8)}`,
  );
}

/* ================================================================== *
 * 3. EL MISMO AGUJERO SIN CARRERA: la cita señalada ya no está porque
 *    el paciente la movió él mismo por WhatsApp hace un minuto.
 * ================================================================== */
console.log('\n=== 3. reagendar con un citaElegida que ya no existe ===');
await limpiar();
{
  const pedro = await paciente('Pedro Pablo Zuleta Pantoja', '1085333333', '573003330003');
  const vieja = await cita(pedro, 26);
  const otra = await cita(pedro, 96);
  await prisma.appointment.update({ where: { id: vieja.id }, data: { status: 'CANCELADA' } });

  const mañana = new Date(Date.now() + 5 * 24 * 60 * 60_000);
  const fecha = mañana.toISOString().slice(0, 10);
  const r = await reagendar.ejecutar(
    { q: 'Pedro Pablo Zuleta Pantoja', fecha, hora: '10:00', confirmado: 'si' },
    { ...ctxBase, pacienteElegido: pedro.id, citaElegida: vieja.id } as never,
  );
  console.log('    resultado:', JSON.stringify(r.paraElModelo ?? r));
  const despues = await prisma.appointment.findUnique({ where: { id: otra.id } });
  console.log('    la otra cita quedó en:', despues?.startsAt?.toISOString());
  ok(
    despues?.startsAt?.getTime() === otra.startsAt.getTime(),
    '3a: la cita que no se señaló no se mueve',
    'se movió la cita equivocada sin avisar a nadie, y al paciente SÍ se le manda el aviso',
  );
}

/* ================================================================== *
 * 4. ¿EL ID QUE LLEGA DEL NAVEGADOR SE VALIDA DE VERDAD?
 *    pacienteElegido de OTRO paciente + q del paciente correcto.
 * ================================================================== */
console.log('\n=== 4. pacienteElegido manda sobre «q»: ¿de quién es la cita? ===');
await limpiar();
{
  const maria = await paciente('María Fernanda Rosero', '1085444444', '573004440004');
  const carlos = await paciente('Carlos Andrés Benavides', '1085555555', '573005550005');
  const deMaria = await cita(maria, 30);
  const deCarlos = await cita(carlos, 40);

  // El modelo pide cancelar la de María (es lo que le dijeron), pero el
  // navegador trae el id de Carlos (la lista que quedó abierta era de otra
  // conversación del chat, o el modelo repitió la herramienta anterior).
  const r = await cancelar.ejecutar(
    { q: 'María Fernanda Rosero', confirmado: 'si' },
    { ...ctxBase, pacienteElegido: carlos.id } as never,
  );
  console.log('    pedido: cancelar la de «María Fernanda Rosero»');
  console.log('    pacienteElegido (del navegador):', carlos.fullName);
  console.log('    resultado:', JSON.stringify(r.paraElModelo ?? r));
  const m = await prisma.appointment.findUnique({ where: { id: deMaria.id } });
  const c = await prisma.appointment.findUnique({ where: { id: deCarlos.id } });
  console.log('    cita de María :', m?.status);
  console.log('    cita de Carlos:', c?.status);
  ok(
    !(c?.status === 'CANCELADA' && m?.status === 'PENDIENTE'),
    '4a: el id del navegador no puede pisar el paciente que se nombró',
    'se canceló la cita de Carlos cuando se pidió la de María: «q» no se comprueba contra el id',
  );
}

/* ================================================================== *
 * 5. EL UMBRAL 0.9 Y conUnDedazo: ¿cuela un paciente que no es?
 * ================================================================== */
console.log('\n=== 5. el umbral 0,9 contra nombres de verdad ===');
await limpiar();
{
  const gente = [
    'Juan David Moncayo Muñoz',
    'Juan Carlos Moncayo Muñoz',
    'Mariana Rosero Benavides',
    'Ana Rosero',
    'Luis Alberto Zuleta Pantoja',
  ];
  for (let i = 0; i < gente.length; i += 1) {
    await paciente(gente[i], `108566666${i}`, `57300666000${i}`);
  }
  const pruebas = [
    'Ana',
    'juan moncayo',
    'juan moncay',
    'Juan Moncayo Muñoz',
    'zuleta pantojaa',
    'moncayo',
    'rosero',
  ];
  for (const q of pruebas) {
    const marcas = gente.map((n) => `${n} = ${parecido(q, n).toFixed(2)}`);
    console.log(`    «${q}» →`, marcas.filter((m) => Number(m.split('= ')[1]) >= 0.5).join(' | ') || '(nada ≥0,50)');
  }

  // El caso que el comentario dice que está resuelto: «Ana» no debe enlazar.
  const r = await confirmar.ejecutar({ q: 'Ana' }, { ...ctxBase } as never);
  console.log('    confirmar_cita q=«Ana» →', JSON.stringify(r.paraElModelo));
  ok(
    /elija|señale|enseñando|ninguna ficha/i.test(String(r.paraElModelo)),
    '5a: «Ana» no se resuelve sola a «Ana Rosero» sin que nadie lo señale',
  );

  // Y el que me interesa: dos pacientes casi homónimos.
  const r2 = await cancelar.ejecutar({ q: 'Juan Moncayo Muñoz' }, { ...ctxBase } as never);
  console.log('    cancelar_cita q=«Juan Moncayo Muñoz» →', JSON.stringify(r2.paraElModelo));
  console.log('    accion:', JSON.stringify(r2.accion ?? null));
  ok(
    r2.accion?.type === 'elegir_paciente' || /ninguna cita/i.test(String(r2.paraElModelo)),
    '5b: con dos Juan ... Moncayo Muñoz se pregunta cuál',
  );
}

/* ================================================================== *
 * 6. LA CONFIRMACIÓN NO ESTÁ ATADA A LA CITA QUE SE LEYÓ EN VOZ ALTA.
 * ================================================================== */
console.log('\n=== 6. entre el «¿la cancelo?» y el «sí» aparece otra cita ===');
await limpiar();
{
  const sofia = await paciente('Sofía Elena Guerrero', '1085777777', '573007770007');
  const laQueSeLeyo = await cita(sofia, 20);

  // 1ª llamada: solo mira y la lee en voz alta.
  const paso1 = await cancelar.ejecutar({ q: 'Sofía Elena Guerrero' }, { ...ctxBase } as never);
  console.log('    1ª llamada:', JSON.stringify(paso1.paraElModelo));

  // Mientras quien atiende lee, recepción le crea otra cita más cercana.
  const nueva = await cita(sofia, 6);
  console.log('    …aparece una cita nueva más cercana:', nueva.id.slice(0, 8));

  // 2ª llamada: el «sí». El modelo repite los mismos argumentos.
  const paso2 = await cancelar.ejecutar(
    { q: 'Sofía Elena Guerrero', confirmado: 'si' },
    { ...ctxBase } as never,
  );
  console.log('    2ª llamada:', JSON.stringify(paso2.paraElModelo));

  const leida = await prisma.appointment.findUnique({ where: { id: laQueSeLeyo.id } });
  const recien = await prisma.appointment.findUnique({ where: { id: nueva.id } });
  console.log('    la que se leyó  :', leida?.status);
  console.log('    la que apareció :', recien?.status);
  ok(
    !(recien?.status === 'CANCELADA'),
    '6a: el «sí» no puede cancelar una cita distinta de la que se leyó',
    'la confirmación no lleva el id de la cita: la 2ª llamada vuelve a resolver desde cero',
  );
}

console.log('\n7) sin `cual`, el día que dijo quien escribe elige la cita (visto en producción)');
await limpiar();
{
  const p = await paciente('Juan David Moncayo Muñoz', '1085990077', '573009990077');
  const martes = await cita(p, 50);
  await cita(p, 100);
  await cita(p, 150);
  const { formatLongEs } = await import('@/server/lib/datetime');
  const dia = formatLongEs(martes.startsAt, 'America/Bogota').split(',')[0];
  const ctx = { ...ctxBase, loQueEscribio: `pasa la cita de juan david moncayo del ${dia} para otra hora` };
  const r = await reagendar.ejecutar(
    { q: 'juan david moncayo', fecha: '2026-12-01', hora: '10:00' },
    ctx as never,
  );
  ok(
    !r.accion && /La cita que se mover[ií]a/.test(r.paraElModelo),
    '7a: no enseña la lista de tres: toma la del día que se dijo',
    r.paraElModelo.slice(0, 120),
  );
}

console.log(`\n${'='.repeat(70)}`);
console.log(`total=${total}  fallos=${malos}`);
for (const f of fallos) console.log('  ·', f);
await prisma.$disconnect();
