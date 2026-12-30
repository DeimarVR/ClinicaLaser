import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { getAvailability, assertSlotIsFree } from '../src/server/services/availability.ts';
import { olvidarMedicos } from '../src/server/modules/medicos/medicos.service.ts';
import { cancelByToken, createBooking, esValoracionConPago, reschedule } from '../src/server/modules/appointments/appointments.service.ts';
import { GET as citasDelPanel } from '../src/app/api/appointments/route.ts';
import { POST as reservarEnLinea } from '../src/app/api/public/bookings/route.ts';
import { GET as horarioDeLaAgenda } from '../src/app/api/agenda/horario/route.ts';
import { GET as listaDeMedicos } from '../src/app/api/medicos/route.ts';
import { ubicarPorMedico } from '../src/lib/semanaDeCitas.ts';
import { enEnsayo, type CitaDeEnsayo } from '../src/server/modules/bot/ensayo.ts';
import { citasProximasDe } from '../src/server/modules/bot/citasDelPaciente.ts';
import { anunciaSinHacer, horaNegadaQueEstaLibre, pideQueLoLlamen, pideUnaRespuesta, conLoDemasQuePregunto, preguntaPorLoCapilar, preguntaSiEsUnRobot, sinColaCortada, preguntaPrecioConFaltas, respuestaDeCuentas, respuestaEscritaDelDoctor } from '../src/server/modules/bot/cerebro.service.ts';
import { buscarLaFicha, registrarFicha } from '../src/server/modules/bot/ficha.ts';
import { sinMuletillaDeApertura } from '../src/server/modules/bot/tono.ts';
import { pesos } from '../src/server/services/whatsapp.ts';
import { cierreEnLinea, HORARIO_PUBLICO } from '../src/lib/config.ts';
import { horarioDeLaWeb } from '../src/lib/horario.ts';

/**
 * LOS DOS MÉDICOS EN UN SOLO SISTEMA (23/12).
 *
 * Lo que pidió la clínica y que tiene que seguir siendo cierto:
 *  - la doctora: citas cada hora EN PUNTO, una persona por hora, lunes a
 *    viernes 8-12 y 2-6 (última a las 5), sábado 8-12 (última a las 11);
 *  - lo del doctor no ocupa la agenda de la doctora, ni al revés;
 *  - el selector del panel (encabezado X-Medico) filtra las citas;
 *  - la valoración de la doctora se paga antes y vale $80.000.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

env.JWT_SECRET = 'prueba';
env.JWT_EXPIRES_IN = '7d';

const HORARIO_DOCTORA = {
  '1': { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  '2': { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  '3': { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  '4': { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  '5': { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  '6': { open: '08:00', close: '12:00' },
};
const HORARIO_DOCTOR = {
  '1': { open: '08:00', close: '18:00', webUntil: '14:00' },
  '2': { open: '08:00', close: '18:00', webUntil: '14:00' },
  '3': { open: '08:00', close: '18:00', webUntil: '14:00' },
  '4': { open: '08:00', close: '18:00', webUntil: '14:00' },
  '5': { open: '08:00', close: '18:00', webUntil: '14:00' },
  '6': { open: '08:00', close: '14:00' },
};

/** El próximo día de la semana pedido (0 domingo … 6 sábado), a más de 3 días. */
function proximo(diaSemana: number): string {
  const d = new Date(Date.now() + 4 * 86_400_000);
  while (d.getUTCDay() !== diaSemana) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
/** Un día que no sea festivo en Colombia: se corre una semana si hace falta. */
const FESTIVOS_CERCANOS = new Set(['2026-12-25', '2027-01-01', '2027-01-11', '2027-03-22']);
function habil(diaSemana: number): string {
  let f = proximo(diaSemana);
  while (FESTIVOS_CERCANOS.has(f)) {
    const d = new Date(`${f}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 7);
    f = d.toISOString().slice(0, 10);
  }
  return f;
}
const enBogota = (fecha: string, hora: string) => new Date(`${fecha}T${hora}:00-05:00`);

function pedido(url: string, token: string, medico?: string) {
  return new NextRequest(new URL(url, 'http://localhost'), {
    headers: { authorization: `Bearer ${token}`, ...(medico ? { 'x-medico': medico } : {}) },
  });
}

async function main() {
  /* ── Preparar: los dos médicos con su horario real y un servicio de cada uno ── */
  const antes = await prisma.professional.findMany();
  await prisma.whatsappMessage.deleteMany({});
  await prisma.appointment.deleteMany({});
  await prisma.professional.update({
    where: { id: 'prof_doctora' },
    data: { hours: HORARIO_DOCTORA, slotStepMin: 60, capacity: 1, usesGoogleCalendar: true },
  });
  await prisma.professional.update({
    where: { id: 'prof_doctor' },
    data: { hours: HORARIO_DOCTOR, slotStepMin: 30, capacity: 1, usesGoogleCalendar: false },
  });
  olvidarMedicos();

  const valoracion = await prisma.service.upsert({
    where: { slug: 'prueba-valoracion-capilar' },
    update: { professionalId: 'prof_doctora', priceCop: 80000, durationMin: 60, active: true },
    create: {
      slug: 'prueba-valoracion-capilar',
      name: 'Prueba valoración capilar',
      shortDesc: 'Valoración',
      description: 'Valoración',
      durationMin: 60,
      priceCop: 80000,
      professionalId: 'prof_doctora',
    },
  });
  const botox = await prisma.service.upsert({
    where: { slug: 'prueba-botox' },
    update: { professionalId: 'prof_doctor', durationMin: 60, active: true },
    create: {
      slug: 'prueba-botox',
      name: 'Prueba botox',
      shortDesc: 'Botox',
      description: 'Botox',
      durationMin: 60,
      priceCop: 1200000,
      professionalId: 'prof_doctor',
    },
  });

  /* ── La doctora: cada hora en punto, mañana y tarde ── */
  const martes = habil(2);
  const [diaMartes] = await getAvailability({ fromDate: martes, days: 1, durationMin: 60, desdeElPanel: true, servicio: valoracion.name });
  const horas = diaMartes.slots.filter((s) => s.motivo !== 'pausa').map((s) => s.time);
  ok(
    JSON.stringify(horas) === JSON.stringify(['08:00', '09:00', '10:00', '11:00', '14:00', '15:00', '16:00', '17:00']),
    'entre semana la doctora tiene 8, 9, 10, 11 y 2, 3, 4, 5',
    horas.join(' '),
  );
  ok(diaMartes.slots.every((s) => s.cupos === 1), 'un paciente por hora');

  const sabado = habil(6);
  const [diaSabado] = await getAvailability({ fromDate: sabado, days: 1, durationMin: 60, desdeElPanel: true, servicio: valoracion.name });
  ok(diaSabado.slots.filter((s) => s.motivo !== 'pausa').at(-1)?.time === '11:00', 'el sábado la última es a las 11', diaSabado.slots.map((s) => s.time).join(' '));

  const domingo = proximo(0);
  const [diaDomingo] = await getAvailability({ fromDate: domingo, days: 1, durationMin: 60, desdeElPanel: true, servicio: valoracion.name });
  ok(!diaDomingo.open || diaDomingo.slots.length === 0, 'el domingo no se atiende');

  /* ── Una cita de la doctora llena su hora, pero no la del doctor ── */
  const cita = await createBooking({
    serviceId: valoracion.id,
    contactName: 'Paciente Prueba',
    contactPhone: '3001112233',
    startsAt: enBogota(martes, '09:00'),
    desdeElPanel: true,
    avisarAlPaciente: false,
  });
  ok(Boolean(cita.appointment.id), 'se agenda la valoración de las 9');

  let rechazada = '';
  try {
    await assertSlotIsFree(enBogota(martes, '09:00'), enBogota(martes, '10:00'), { desdeElPanel: true, servicio: valoracion.name });
  } catch (fallo) {
    rechazada = String((fallo as Error).message);
  }
  ok(/ya hay un paciente/i.test(rechazada), 'a las 9 la doctora ya no tiene cupo', rechazada);

  let delDoctor = 'libre';
  try {
    await assertSlotIsFree(enBogota(martes, '09:00'), enBogota(martes, '10:00'), { desdeElPanel: true, servicio: botox.name });
  } catch (fallo) {
    delDoctor = String((fallo as Error).message);
  }
  ok(delDoctor === 'libre', 'a las 9 el doctor sigue libre: son agendas aparte', delDoctor);

  const [webDoctor] = await getAvailability({ fromDate: martes, days: 1, durationMin: 60, servicio: botox.name });
  ok(
    webDoctor.slots.every((s) => s.time < '12:00'),
    'en la web el doctor solo ofrece hasta las 12, también servicios (después, con pago previo)',
    webDoctor.slots.map((s) => s.time).join(' '),
  );

  /* ── La agenda en línea de la doctora (29/12): desde el 8/1/2027, también en la tarde ── */
  const [ellaWeb] = await getAvailability({ fromDate: martes, days: 1, durationMin: 60, servicio: valoracion.name, enLaWeb: true });
  const [ellaBot] = await getAvailability({ fromDate: martes, days: 1, durationMin: 60, servicio: valoracion.name });
  const conTardes = martes >= '2027-01-08';
  ok(ellaWeb.slots.length > 0 && ellaWeb.slots.some((s) => s.time >= '14:00') === conTardes, 'en línea, la doctora tiene tardes desde el 8 de enero', ellaWeb.slots.map((s) => s.time).join(' '));
  ok(cierreEnLinea('2027-01-07', 4) === '12:00' && cierreEnLinea('2027-01-08', 5) === '18:00' && cierreEnLinea('2027-01-09', 6) === '12:00', 'el 7 hasta las 12, el 8 hasta las 6, el sábado hasta las 12');
  const lineas = horarioDeLaWeb(HORARIO_PUBLICO, new Date('2027-01-08T15:00:00Z')).map((l) => `${l.dias}: ${l.horas}`);
  ok(lineas[0] === 'Lunes a viernes: 8:00 a. m. a 12:00 m. y 2:00 p. m. a 6:00 p. m.' && /^Con el doctor: lunes a sábado, de 9/.test(lineas.at(-1)!), 'el horario de la web, con el del doctor aparte', lineas.join(' | '));
  ok(/31 de diciembre/.test(horarioDeLaWeb(HORARIO_PUBLICO, new Date('2027-01-08T04:00:00Z'))[0].dias), 'el cierre se anuncia hasta el 7 de enero');
  ok(ellaBot.slots.some((s) => s.time >= '14:00'), 'fuera de la web la doctora sigue con sus tardes');
  const citasAntes = await prisma.appointment.count();
  const intento = await reservarEnLinea(
    new Request('http://localhost/api/public/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ serviceId: valoracion.id, contactName: 'Paciente De Prueba', contactPhone: '3001234567', startsAt: enBogota(martes, '18:00').toISOString(), acceptsPolicy: true }),
    }) as never,
    {} as never,
  );
  ok(intento.status === 409 && (await prisma.appointment.count()) === citasAntes, 'una reserva en línea a las 6 se rechaza', String(intento.status));

  /* ── Las horas del doctor (29/12): todo de 9 a 12 ── */
  ok(webDoctor.slots[0]?.time === '09:00', 'el doctor llega a las 9', webDoctor.slots[0]?.time);
  const valDoctor = await prisma.service.upsert({
    where: { slug: 'prueba-valoracion-doctor' },
    update: { professionalId: 'prof_doctor', durationMin: 30, active: true },
    create: { slug: 'prueba-valoracion-doctor', name: 'Valoración con el doctor de prueba', shortDesc: 'x', description: 'x', durationMin: 30, priceCop: 100000, professionalId: 'prof_doctor' },
  });
  const [valWeb] = await getAvailability({ fromDate: martes, days: 1, durationMin: 30, servicio: valDoctor.name });
  ok(valWeb.slots[0]?.time === '09:00' && valWeb.slots.at(-1)?.time === '11:30', 'su valoración va de 9:00 a 11:30 (termina a las 12)', valWeb.slots.map((s) => s.time).join(' '));
  await prisma.setting.create({ data: { key: `agenda:cerrado-doctora:${martes}`, value: JSON.stringify({ motivo: 'prueba', creado: 1 }) } });
  const [cerradoElla] = await getAvailability({ fromDate: martes, days: 1, durationMin: 60, servicio: valoracion.name });
  const [abiertoEl] = await getAvailability({ fromDate: martes, days: 1, durationMin: 30, servicio: valDoctor.name });
  await prisma.setting.delete({ where: { key: `agenda:cerrado-doctora:${martes}` } });
  ok(!cerradoElla.open && abiertoEl.open, 'un día que cierra la doctora no le cierra la agenda al doctor');
  let aLaUna = '';
  await assertSlotIsFree(enBogota(martes, '13:00'), enBogota(martes, '13:30'), { servicio: valDoctor.name }).catch((e: Error) => { aLaUna = e.message; });
  ok(aLaUna !== '', 'el paciente no puede agendar una valoración a la 1', aLaUna);
  let porElPanel = 'libre';
  await assertSlotIsFree(enBogota(martes, '16:00'), enBogota(martes, '16:30'), { desdeElPanel: true, servicio: valDoctor.name }).catch((e: Error) => { porElPanel = e.message; });
  ok(porElPanel === 'libre', 'el equipo sí puede agendar la excepción de la tarde', porElPanel);

  /* ── La lipo y los láseres del doctor, con el texto de la clínica (29/12) ── */
  const escritas = [
    { pregunta: '¿Hacen liposucción?', respuesta: 'Sí, manejamos liposucción asistida por ultrasonido. ¿Sería su primera?' },
    { pregunta: 'Lipo: sería mi primera vez', respuesta: 'PRIMERA' },
    { pregunta: 'Lipo: ya me operé antes', respuesta: 'SEGUNDA' },
    { pregunta: '¿Qué láser tienen para la piel?', respuesta: 'LASERES' },
  ];
  const trasPreguntar = [{ de: 'bot' as const, texto: escritas[0].respuesta }];
  const casos: Array<[string, typeof trasPreguntar, string | null]> = [
    ['Hola, hacen lipo?', [], escritas[0].respuesta],
    ['quiero hacerme otra lipo, ya me operé hace 3 años', [], 'SEGUNDA'],
    ['me interesa una liposucción, nunca me he operado', [], 'PRIMERA'],
    ['sería la primera vez', trasPreguntar, 'PRIMERA'],
    ['No, ninguna', trasPreguntar, 'PRIMERA'],
    ['ya me hice una hace años', trasPreguntar, 'SEGUNDA'],
    ['sí, tuve una cesárea', trasPreguntar, 'SEGUNDA'],
    ['¿qué láser tienen para manchas?', [], 'LASERES'],
    ['quiero cancelar mi cita de lipo', [], null],
    ['quiero botox', [], null],
    ['el doctor me dejo mal la lipo quiero que me devuelvan la plata', [], null],
    ['¿cuánto dura la recuperación de una lipo?', [], null],
    ['valoración para lipo el lunes a las 10', [], null],
  ];
  for (const [dicho, antes, debe] of casos) {
    const sale = respuestaEscritaDelDoctor(dicho, antes, escritas);
    ok(sale === debe, `lipo y láser: «${dicho}»`, String(sale));
  }

  /* ── Cómo se paga (29/12). Números inventados. ── */
  const pagos = [{ pregunta: '¿A qué cuentas se paga la valoración?', respuesta: 'Bancolombia 11122233344 y Nequi 3000000000' }];
  for (const dicho of ['cómo pago?', 'a dónde consigno', 'buenas a que cuenta le mando la plata', 'tienen nequi?', 'como puedo pagar', 'medios de pago', 'me regala el numero de cuenta', 'a nombre de quien esta la cuenta', 'listo, donde le consigno?']) {
    const sale = respuestaDeCuentas(dicho, [], pagos) ?? '';
    ok(sale.startsWith('Bancolombia 11122233344 y Nequi 3000000000, a nombre del doctor Luis Eduardo Martínez.'), `da las cuentas: «${dicho}»`, sale);
  }
  ok(['ya pagué, a dónde mando el comprobante', 'cuanto pago por la lipo', 'puedo pagar en cuotas', 'a nombre de quien quedo la cita', 'como pago si voy por la tarde', 'devuelvanme la plata'].every((d) => respuestaDeCuentas(d, [], pagos) === null), 'y no las da cuando no es eso');
  ok(respuestaDeCuentas('cómo pago?', [], [{ pregunta: '¿A qué cuentas se paga la valoración?', respuesta: 'AQUÍ EL NÚMERO' }]) === null, 'sin números escritos no inventa cuentas');
  ok(respuestaDeCuentas('cómo pago?', [{ de: 'bot', texto: '¿A qué hora le sirve?' }], pagos) === null, 'si espera un dato, sigue el modelo');

  ok(['hacen implante de cabello?', 'se me cae mucho el pelo', 'valoración capilar'].every(preguntaPorLoCapilar), 'reconoce lo capilar, que es de la doctora');
  ok(!['depilación láser', 'quiero botox', 'hacen lipo?'].some(preguntaPorLoCapilar), 'y no confunde lo del doctor');

  const conFaltas = ['kiero saver cuanto bale la balorasion', 'bnas tardes cuanto es q cobran x una lipo', 'q presio tiene el botox', 'me regala los precios'];
  ok(conFaltas.every(preguntaPrecioConFaltas), 'el precio con faltas también es una pregunta de precio');
  ok(!['cuanto dura la lipo', 'que horario tienen', 'vale gracias', 'que dias atienden', 'Vale, el lunes'].some(preguntaPrecioConFaltas), 'y no toma por precio lo que no es');
  ok(['eres un robot?', 'estoy hablando con una maquina o con una persona?', 'esto es un bot'].every(preguntaSiEsUnRobot) && !['no quiero hablar con un bot', 'es una mancha'].some(preguntaSiEsUnRobot), 'a «¿eres un robot?» se le dice la verdad');
  const libres = { fecha: '2027-01-08', horas: ['09:00', '10:00', '11:00'] };
  ok(horaNegadaQueEstaLibre('Don Pablo, ya quedó registrado. No tenemos disponibilidad a las 10:00 a. m. ¿Otra hora?', libres) === '10:00 a. m.', 'no se niega una hora que está libre');
  ok(horaNegadaQueEstaLibre('A las 9:30 a. m. no hay, pero a las 10:00 a. m. sí.', libres) === null && horaNegadaQueEstaLibre('A las 10:00 a. m. está libre.', libres) === null, 'y no salta cuando la negada sí está ocupada');
  ok(['quiero que me llame el doctor', 'me pueden llamar?', 'llámeme por favor'].every(pideQueLoLlamen) && !pideQueLoLlamen('me llamo Ana'), 'a quien pide que lo llamen se le pasa al equipo');
  ok(sinColaCortada('Con gusto le ayudo a agendar su cita. Y por favor,') === 'Con gusto le ayudo a agendar su cita.' && sinColaCortada('Listo, Ana.') === 'Listo, Ana.', 'no sale una frase a medias');
  ok(pideUnaRespuesta('Antes de agendársela, por favor confírmeme si usted es el paciente Carlos.') && !pideUnaRespuesta('Su cita quedó agendada. Con gusto, le esperamos.'), 'un «confírmeme» espera respuesta: su «sí» no es una despedida');
  ok(sinMuletillaDeApertura('Perfecto, doña Lina. Las citas duran 30 minutos.') === 'Doña Lina, las citas duran 30 minutos.', 'el nombre no queda suelto', sinMuletillaDeApertura('Perfecto, doña Lina. Las citas duran 30 minutos.'));
  ok(anunciaSinHacer('Déjame consultarlo en el sistema del centro.'), '«déjame consultarlo» y nada más no puede ser la última palabra');
  const tres = conLoDemasQuePregunto('Vale tanto. ¿La agendo?', 'cuanto cuesta y donde quedan y que horario tienen?', { direccion: 'la Carrera 35' });
  ok(tres === 'Vale tanto. Estamos en la Carrera 35. El doctor atiende de lunes a sábado de 9:00 a. m. a 12:00 p. m. ¿La agendo?', 'a tres preguntas, tres respuestas', tres);

  /* ── El ensayo del bot (29/12): agenda, mueve y cancela sin dejar nada en la base ── */
  const antesDelEnsayo = await prisma.appointment.count();
  const fichasAntes = await prisma.patient.count();
  const deEnsayo: CitaDeEnsayo[] = [];
  await enEnsayo(deEnsayo, async () => {
    const r = await createBooking({ serviceId: valDoctor.id, contactName: 'Ana Ensayo', contactPhone: '573000000000', startsAt: enBogota(martes, '10:00') });
    await registrarFicha({ nombre: 'Rosa Ensayo Gil', telefono: '573000000000' });
    const rosa = await buscarLaFicha({ nombre: 'Rosa Ensayo' }, '573000000000');
    ok(rosa.tipo === 'una' && rosa.ficha.fullName === 'Rosa Ensayo Gil', 'a quien se registra en el ensayo lo recuerda', rosa);
    const suyas = await citasProximasDe(null, '573000000000');
    ok(suyas.length === 1 && suyas[0].id === r.appointment.id, 'en el ensayo ve la cita que acaba de agendar');
    await reschedule(suyas[0].id, enBogota(martes, '11:00'));
    ok((await citasProximasDe(null, '573000000000'))[0]?.startsAt.getTime() === enBogota(martes, '11:00').getTime(), 'la mueve');
    let tarde = '';
    await reschedule(suyas[0].id, enBogota(martes, '13:00')).catch((e: Error) => { tarde = e.message; });
    ok(tarde !== '', 'pero no a la 1: las reglas de la agenda son las de verdad', tarde);
    await cancelByToken(suyas[0].manageToken);
    ok((await citasProximasDe(null, '573000000000')).length === 0, 'y la cancela');
    const real = await prisma.appointment.findFirst({ where: { status: { in: ['PENDIENTE', 'CONFIRMADA'] } } });
    let ajena = '';
    if (real) await cancelByToken(real.manageToken).catch((e: Error) => { ajena = e.message; });
    ok(Boolean(real) && ajena !== '', 'en el ensayo no se puede cancelar la cita de un paciente');
    await registrarFicha({ nombre: 'Ana Ensayo', telefono: '573000000000' });
  });
  ok((await prisma.appointment.count()) === antesDelEnsayo && (await prisma.patient.count()) === fichasAntes, 'el ensayo no dejó ni citas ni fichas');
  await prisma.service.delete({ where: { id: valDoctor.id } });

  /* ── El selector del panel: el encabezado X-Medico filtra ── */
  const recepcion = await prisma.user.upsert({
    where: { email: 'recepcion-prueba@clinilaser.test' },
    update: { professionalId: null },
    create: { email: 'recepcion-prueba@clinilaser.test', fullName: 'Recepción', passwordHash: 'x', role: 'ADMIN' },
  });
  const token = jwt.sign({ sub: recepcion.id, email: recepcion.email, role: recepcion.role, fullName: 'Recepción' }, 'prueba');
  await createBooking({
    serviceId: botox.id,
    contactName: 'Otro Paciente',
    contactPhone: '3004445566',
    startsAt: enBogota(martes, '09:00'),
    desdeElPanel: true,
    avisarAlPaciente: false,
  });
  const desde = `${martes}T00:00:00.000Z`;
  const hasta = `${martes}T23:59:00.000Z`;
  const todas = (await (await citasDelPanel(pedido(`/api/appointments?from=${desde}&to=${hasta}`, token), {} as never)).json()) as { items: Array<{ service: { professional?: { slug: string } } }> };
  const deLaDoctora = (await (await citasDelPanel(pedido(`/api/appointments?from=${desde}&to=${hasta}`, token, 'doctora'), {} as never)).json()) as typeof todas;
  const delDoctorLista = (await (await citasDelPanel(pedido(`/api/appointments?from=${desde}&to=${hasta}`, token, 'doctor'), {} as never)).json()) as typeof todas;
  ok(todas.items.length === 2, 'con «Todos» salen las dos citas', String(todas.items.length));
  ok(deLaDoctora.items.length === 1 && deLaDoctora.items[0].service.professional?.slug === 'doctora', 'con «Doctora» sale solo la suya');
  ok(delDoctorLista.items.length === 1 && delDoctorLista.items[0].service.professional?.slug === 'doctor', 'con «Doctor» sale solo la suya');

  const medicos = (await (await listaDeMedicos(pedido('/api/medicos', token), {} as never)).json()) as { items: Array<{ slug: string; color: string }>; propio: string | null };
  ok(medicos.items.map((m) => m.slug).join(',') === 'doctora,doctor', 'el selector tiene a la doctora primero y al doctor', medicos.items.map((m) => m.slug).join(','));
  ok(medicos.propio === null, 'la recepción no es médico: le sale el selector');

  const horarioDoctor = (await (await horarioDeLaAgenda(pedido(`/api/agenda/horario?desde=${martes}&hasta=${martes}`, token, 'doctor'), {} as never)).json()) as { horario: Record<string, { open: string; close: string; breakStart?: string }> };
  const diaSem = new Date(`${martes}T12:00:00Z`).getUTCDay();
  ok(!horarioDoctor.horario[diaSem]?.breakStart, 'la agenda del doctor no raya el mediodía');
  const horarioTodos = (await (await horarioDeLaAgenda(pedido(`/api/agenda/horario?desde=${martes}&hasta=${martes}`, token), {} as never)).json()) as typeof horarioDoctor;
  ok(horarioTodos.horario[diaSem]?.open === '08:00' && horarioTodos.horario[diaSem]?.close === '18:00' && !horarioTodos.horario[diaSem]?.breakStart, 'con «Todos» la agenda va de 8 a 6 sin rayar el mediodía');

  /* ── Carriles en la agenda: uno por médico ── */
  const ubicadas = ubicarPorMedico(
    martes,
    [
      { id: 'a', startsAt: enBogota(martes, '09:00').toISOString(), endsAt: enBogota(martes, '10:00').toISOString(), medico: 0 },
      { id: 'b', startsAt: enBogota(martes, '09:00').toISOString(), endsAt: enBogota(martes, '10:00').toISOString(), medico: 1 },
    ],
    2,
    (c) => c.medico,
  );
  ok(ubicadas[0].izquierda === 0 && ubicadas[0].ancho === 0.5 && ubicadas[1].izquierda === 0.5, 'la doctora a la izquierda y el doctor a la derecha');

  /* ── La valoración se paga antes ── */
  ok(esValoracionConPago(valoracion, { isDefault: true }), 'la valoración de la doctora se paga antes');
  ok(!esValoracionConPago(botox, { isDefault: false }), 'el botox del doctor no');
  ok(pesos(80000) === '$80.000', 'el valor se escribe $80.000', pesos(80000));

  /* ── Dejar todo como estaba ── */
  await prisma.appointment.deleteMany({});
  await prisma.service.deleteMany({ where: { slug: { in: ['prueba-valoracion-capilar', 'prueba-botox'] } } });
  for (const m of antes) {
    await prisma.professional.update({
      where: { id: m.id },
      data: { hours: m.hours ?? undefined, slotStepMin: m.slotStepMin, capacity: m.capacity, usesGoogleCalendar: m.usesGoogleCalendar },
    });
  }
  if (antes.some((m) => m.hours === null)) {
    await prisma.$executeRawUnsafe('UPDATE "professionals" SET "hours" = NULL WHERE "id" = ANY($1)', antes.filter((m) => m.hours === null).map((m) => m.id));
  }
  await prisma.$disconnect();
  console.log(malos ? `\n${malos} FALLOS` : '\nTodo bien.');
  if (malos) process.exit(1);
}

main().catch(async (fallo) => {
  console.error(' FALLA', fallo);
  await prisma.$disconnect();
  process.exit(1);
});
