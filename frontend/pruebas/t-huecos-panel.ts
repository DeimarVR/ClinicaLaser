/**
 * LOS HORARIOS LIBRES DEL PANEL.
 *
 * El fallo que esto cierra se vio en producción, con el dueño delante: el
 * asistente del panel tenía `agenda_del_dia` —qué hay OCUPADO— y ninguna
 * herramienta que dijera qué hay LIBRE. Preguntado por los huecos del jueves,
 * el modelo contestó una lista de horas completa, con aplomo, y falsa. En un
 * mostrador eso es una cita doble.
 *
 * Aquí no hay modelo: se llama a la herramienta de verdad contra la base de
 * prueba y se comprueba que lo que devuelve coincide con la agenda, hora por
 * hora. Es la única forma de que la aserción signifique algo: si se comparara
 * contra otra lista calculada aquí, se estaría probando esta prueba.
 */
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { herramientaDelPanel } from '@/server/modules/panel/herramientas';
import { conocimiento, olvidar } from '@/server/modules/bot/conocimiento';
import { getAvailability } from '@/server/services/availability';
import { hoyEnLaClinica } from '@/server/modules/asistente/lenguaje';

let malos = 0;
let total = 0;
const fallos: string[] = [];

function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `| ${extra}` : '');
  if (!cond) {
    malos += 1;
    fallos.push(texto);
  }
}

const servicios = await sembrar();
olvidar();
const saber = await conocimiento();
const ctx = {
  canal: 'panel' as const,
  rol: 'ADMIN',
  conocimiento: saber,
  cedulasVedadas: [] as string[],
};

const huecos = herramientaDelPanel('horarios_libres', 'ADMIN');
ok(Boolean(huecos), 'la herramienta existe y recepción/administración la ven');
if (!huecos) {
  console.log('\n══ 1 FALLOS ══ (sin la herramienta no hay nada más que medir)');
  process.exit(1);
}

/** Un día laborable que no sea hoy: hoy depende de la hora a la que se corra. */
function proximoLaborable(saltos: number): string {
  const base = Date.parse(`${hoyEnLaClinica()}T12:00:00Z`);
  for (let i = 1, vistos = 0; i < 30; i += 1) {
    const d = new Date(base + i * 86_400_000);
    const dia = d.getUTCDay();
    if (dia >= 1 && dia <= 5) {
      vistos += 1;
      if (vistos > saltos) return d.toISOString().slice(0, 10);
    }
  }
  throw new Error('sin laborables');
}

const LAB = proximoLaborable(0);
const OTRO_LAB = proximoLaborable(1);

/* ================================================================== *
 * 1. Lo que dice coincide con la agenda, hora por hora
 * ================================================================== */
console.log('\n═══ 1) Las horas que da son las que están libres de verdad ═══');
await prisma.appointment.deleteMany({});
{
  const r = await huecos.ejecutar({ fecha: LAB }, ctx as never);
  const agenda = await getAvailability({
    fromDate: LAB,
    days: 1,
    durationMin: servicios.valoracion.durationMin,
    desdeElPanel: true,
  });
  const libres = agenda[0].slots.filter((s) => s.available).map((s) => s.time);
  const ocupadas = agenda[0].slots.filter((s) => !s.available).map((s) => s.time);

  ok(r.paraElModelo.includes(LAB), 'nombra el día que se le preguntó', r.paraElModelo.slice(0, 80));
  ok(
    libres.slice(0, 12).every((h) => r.paraElModelo.includes(h)),
    'y están TODAS las libres del día (hasta el tope de doce)',
    `libres: ${libres.length}`,
  );
  ok(
    !ocupadas.some((h) => r.paraElModelo.includes(h)),
    '⚠ GRAVE: y NINGUNA que no lo esté',
    `fuera del horario u ocupadas: ${ocupadas.length}`,
  );
  ok(
    /24 horas/.test(r.paraElModelo),
    'se le dice que en el panel el reloj es de 24 horas, no el de los pacientes',
  );
  ok(r.accion === undefined, 'no mueve la pantalla: contesta un dato', JSON.stringify(r.accion));
  ok(r.escalar === undefined, 'ni escala nada');
}

/* ================================================================== *
 * 2. La hora que se acaba de ocupar deja de ofrecerse
 * ================================================================== */
console.log('\n═══ 2) Las citas que ya hay se descuentan de la lista ═══');
{
  /*
   * EL CENTRO ATIENDE A DOS A LA VEZ (`PACIENTES_A_LA_VEZ` en
   * `availability.ts`: mientras uno está en el procedimiento el otro está en
   * preparación), así que UNA cita no tapa la hora, la deja a medias. Esta
   * prueba empezó asumiendo que sí la tapaba y acusaba al código de ofrecer una
   * hora ocupada; lo que había que medir es otra cosa y es la que importa en el
   * mostrador: que con un paciente dentro se diga, y que con dos la hora
   * desaparezca.
   */
  const antes = await huecos.ejecutar({ fecha: OTRO_LAB }, ctx as never);
  const agenda = await getAvailability({
    fromDate: OTRO_LAB,
    days: 1,
    durationMin: servicios.valoracion.durationMin,
    desdeElPanel: true,
  });
  const primera = agenda[0].slots.filter((s) => s.available)[0].time;
  ok(antes.paraElModelo.includes(primera), `con la agenda vacía, ${primera} se ofrece`);
  ok(
    !/un solo cupo/.test(antes.paraElModelo),
    'y no se habla de cupos: están las dos sillas libres',
  );

  const inicia = new Date(`${OTRO_LAB}T${primera}:00-05:00`);
  const unaCita = async () =>
    prisma.appointment.create({
      data: {
        serviceId: servicios.valoracion.id,
        contactName: 'Prueba Huecos',
        contactPhone: '573001119999',
        startsAt: inicia,
        endsAt: new Date(inicia.getTime() + servicios.valoracion.durationMin * 60_000),
        status: 'PENDIENTE',
        manageToken: `tok-h-${Math.random().toString(36).slice(2, 12)}`,
        source: 'TELEFONO',
      },
    });

  const c1 = await unaCita();
  const conUna = await huecos.ejecutar({ fecha: OTRO_LAB }, ctx as never);
  const trasElAviso = conUna.paraElModelo.slice(conUna.paraElModelo.indexOf('un solo cupo'));
  ok(
    /un solo cupo/.test(conUna.paraElModelo) && trasElAviso.includes(primera),
    `⚠ GRAVE: con un paciente dentro, ${primera} sale AVISANDO de que queda un cupo`,
    conUna.paraElModelo.slice(0, 160),
  );
  ok(
    !conUna.paraElModelo.slice(0, conUna.paraElModelo.indexOf('un solo cupo')).includes(primera),
    'y NO sale ya en la lista de las que están del todo libres',
  );

  const c2 = await unaCita();
  const conDos = await huecos.ejecutar({ fecha: OTRO_LAB }, ctx as never);
  ok(
    !conDos.paraElModelo.includes(primera),
    `⚠ GRAVE: con las dos sillas ocupadas, ${primera} desaparece de la lista`,
    conDos.paraElModelo.slice(0, 160),
  );
  await prisma.appointment.deleteMany({ where: { id: { in: [c1.id, c2.id] } } });
}

/* ================================================================== *
 * 3. Un domingo no se inventa: se dice que está cerrado y se da el siguiente
 * ================================================================== */
console.log('\n═══ 3) El día que el centro no atiende ═══');
{
  const base = Date.parse(`${LAB}T12:00:00Z`);
  let domingo = '';
  for (let i = 0; i < 14; i += 1) {
    const d = new Date(base + i * 86_400_000);
    if (d.getUTCDay() === 0) {
      domingo = d.toISOString().slice(0, 10);
      break;
    }
  }
  const r = await huecos.ejecutar({ fecha: domingo }, ctx as never);
  ok(/no atiende|no tiene ninguna hora/i.test(r.paraElModelo), `el ${domingo} no se ofrece nada`, r.paraElModelo.slice(0, 90));
  ok(
    /primer día con huecos es el \d{4}-\d{2}-\d{2}/.test(r.paraElModelo),
    'y se le da el primer día que SÍ tiene, para que no lo adivine',
    r.paraElModelo.slice(0, 140),
  );
  ok(!r.paraElModelo.includes(`libres el ${domingo}`), 'sin ninguna hora de ese domingo dentro');
}

/* ================================================================== *
 * 4. El tratamiento cambia la duración, y la duración cambia qué cabe
 * ================================================================== */
console.log('\n═══ 4) Cuánto dura la cita cambia los huecos ═══');
{
  const corta = await huecos.ejecutar({ fecha: LAB }, ctx as never);
  /*
   * El nombre COMPLETO: `tratamientoQueDijo` exige el nombre entero dentro del
   * texto a propósito —con palabras sueltas, «capilar» casaba con cuatro
   * tratamientos y ganaba el primero de la lista—. Y el modelo lo tiene
   * completo delante: va en el prompt, con su duración.
   */
  const larga = await huecos.ejecutar(
    { fecha: LAB, tratamiento: 'Mesoterapia capilar' },
    ctx as never,
  );
  ok(
    corta.paraElModelo.includes(`${servicios.valoracion.durationMin} min`),
    'sin tratamiento se calcula con la valoración, y se dice cuánto dura',
    corta.paraElModelo.slice(0, 70),
  );
  ok(
    /Mesoterapia capilar \(\d+ min\)/.test(larga.paraElModelo),
    'con el tratamiento nombrado se usa SU duración',
    larga.paraElModelo.slice(0, 70),
  );
  ok(
    corta.paraElModelo !== larga.paraElModelo,
    'y la lista de horas no es la misma para una cita de media hora que para una de una hora',
  );
}

/* ================================================================== *
 * 5. Agenda tapada entera: no se ofrece nada y se dice por qué
 * ================================================================== */
console.log('\n═══ 5) Con la agenda tapada no se inventa un hueco ═══');
{
  const bloqueo = await prisma.blackout.create({
    data: {
      startsAt: new Date(`${LAB}T00:00:00-05:00`),
      endsAt: new Date(Date.parse(`${LAB}T00:00:00-05:00`) + 40 * 86_400_000),
      reason: 'prueba',
    },
  });
  const r = await huecos.ejecutar({ fecha: LAB }, ctx as never);
  ok(
    /No ofrezcas ninguna hora/i.test(r.paraElModelo),
    '⚠ GRAVE: se le prohíbe ofrecer una hora cuando no hay ninguna',
    r.paraElModelo.slice(0, 120),
  );
  ok(
    !/\b([01]?\d|2[0-3]):[0-5]\d\b/.test(r.paraElModelo),
    'y en el texto no viaja NINGUNA hora que pueda copiar',
    r.paraElModelo,
  );
  await prisma.blackout.delete({ where: { id: bloqueo.id } });
}

/* ================================================================== *
 * 6. Lo que el prompt le dice, que es la otra mitad del arreglo
 * ================================================================== */
console.log('\n═══ 6) El prompt del panel nombra la herramienta ═══');
{
  const { instruccionesDelPanel } = await import('@/server/modules/panel/herramientas');
  const prompt = instruccionesDelPanel(ctx as never, 'citas');
  ok(prompt.includes('horarios_libres'), 'el prompt la nombra');
  ok(
    /NUNCA las deduzcas/.test(prompt),
    'y le prohíbe deducir las horas libres de las citas que ya vio',
  );
  ok(
    prompt.includes('HORARIO DE ATENCIÓN'),
    'el horario de atención va en el prompt: sin él ofrecía domingos',
  );
  ok(
    /Valoración capilar \(\d+ min\)/.test(prompt),
    'y los tratamientos con su duración, que es lo que decide si un hueco cabe',
  );
}

console.log(`\n${'='.repeat(70)}`);
console.log(malos === 0 ? `══ ${total} aserciones, 0 FALLOS ══` : `══ ${total} aserciones, ${malos} FALLOS ══`);
for (const f of fallos) console.log('  ·', f);
await prisma.$disconnect();
process.exitCode = malos ? 1 : 0;
