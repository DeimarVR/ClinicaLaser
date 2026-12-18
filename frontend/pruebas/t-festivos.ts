import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { festivoDe, festivosDelAnio, festivosEntre } from '../src/lib/festivos.ts';
import { assertSlotIsFree, getAvailability } from '../src/server/services/availability.ts';
import { avisarCitasEnFestivo, citasEnFestivoPorAvisar } from '../src/server/modules/agenda/festivos.ts';
import { citasEnFestivoSinRecordatorio, marcarAgendadaEnFestivo } from '../src/server/modules/agenda/festivosMarcas.ts';
import { marcasPorMover } from '../src/server/modules/agenda/cierres.ts';
import { citaPorMoverDe } from '../src/server/modules/bot/citasDelPaciente.ts';
import { parseZonedDateTime } from '../src/server/lib/datetime.ts';

/**
 * Los festivos de Colombia (31/10): el centro no atiende y nadie los había
 * cargado. Había siete citas el lunes 16 de noviembre y una el lunes 2.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

console.log('\n1) El calendario, contra el oficial');
const fechas = (anio: number) => festivosDelAnio(anio).map((f) => f.fecha.slice(5)).join(' ');
ok(
  fechas(2026) === '01-01 01-12 03-23 04-02 04-03 05-01 05-18 06-08 06-15 06-29 07-20 08-07 08-17 10-12 11-02 11-16 12-08 12-25',
  '2026: los 18 festivos (Ley Emiliani y Semana Santa)',
  fechas(2026),
);
ok(
  fechas(2027) === '01-01 01-11 03-22 03-25 03-26 05-01 05-10 05-31 06-07 07-05 07-12 07-20 08-07 08-16 10-18 11-01 11-15 12-08 12-25',
  '2027: los 19, con la Virgen de Chiquinquirá (Ley 2578 de 2026)',
  fechas(2027),
);
ok(festivoDe('2026-11-16')?.nombre === 'Independencia de Cartagena', 'el 16 de noviembre es la Independencia de Cartagena');
ok(festivoDe('2026-11-02')?.nombre === 'Todos los Santos', 'el 2 de noviembre, Todos los Santos (se pasó del domingo 1)');
ok(!festivoDe('2026-11-11') && !festivoDe('2026-12-24') && !festivoDe('2026-12-31'), 'el 11 de noviembre, el 24 y el 31 de diciembre NO');
ok(festivosEntre('2026-12-20', '2027-01-15').map((f) => f.fecha).join() === '2026-12-25,2027-01-01,2027-01-11', 'entre dos años');

console.log('\n2) La agenda: el bot y la web no lo ofrecen; el panel sí');
const e = env as Record<string, unknown>;
e.WHATSAPP_API_VERSION = 'v21.0';
e.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
e.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
e.BOT_NUMEROS_DEL_EQUIPO = '';
ponerWhatsappConfigurado(true);
await sembrar();

const hoy = new Date().toISOString().slice(0, 10);
const enDias = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
/* El próximo festivo que caiga lunes a sábado (el centro atiende esos días) y que se pueda agendar. */
const festivo = festivosEntre(enDias(4), enDias(55)).find((f) => new Date(`${f.fecha}T12:00:00Z`).getUTCDay() !== 0);
if (!festivo) {
  ok(true, `no hay un festivo entre semana en los próximos 55 días desde ${hoy}: se salta esta parte`);
} else {
  const dias = await getAvailability({ fromDate: festivo.fecha, days: 1, durationMin: 30 });
  ok(dias[0]?.open === false && dias[0].slots.length === 0, `⚠ el ${festivo.fecha} (${festivo.nombre}) no se ofrece por la web ni el bot`, JSON.stringify(dias[0]).slice(0, 80));
  const panel = await getAvailability({ fromDate: festivo.fecha, days: 1, durationMin: 30, desdeElPanel: true });
  ok(panel[0]?.open === true && panel[0].slots.length > 0, 'en el panel sí sale, para quien lo necesite');

  const sabado = new Date(`${festivo.fecha}T12:00:00Z`).getUTCDay() === 6;
  const inicio = parseZonedDateTime(festivo.fecha, sabado ? '09:00' : '16:00', 'America/Bogota');
  const fin = new Date(inicio.getTime() + 30 * 60_000);
  let mensaje = '';
  await assertSlotIsFree(inicio, fin, {}).catch((fallo: Error) => {
    mensaje = fallo.message;
  });
  ok(/festivo/.test(mensaje) && mensaje.includes(festivo.nombre), 'agendar ahí por el bot o la web se frena diciendo que es festivo', mensaje);
  let desdeElPanel = 'pasó';
  await assertSlotIsFree(inicio, fin, { desdeElPanel: true }).catch((fallo: Error) => {
    desdeElPanel = fallo.message;
  });
  ok(desdeElPanel === 'pasó', 'desde el panel no se frena', desdeElPanel);

  console.log('\n3) Las citas que ya estaban: se les escribe, una vez');
  const TEL = '573004440316';
  const servicio = await prisma.service.findFirst({ where: { active: true, NOT: { name: { contains: 'rasplante' } } } });
  await prisma.appointment.deleteMany({ where: { contactPhone: TEL } });
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: TEL } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:' } } });
  const vieja = await prisma.appointment.create({
    data: { serviceId: servicio!.id, contactName: 'Solarte Félix', contactPhone: TEL, startsAt: inicio, endsAt: fin, status: 'PENDIENTE', manageToken: `tok-fest-${Date.now()}`, source: 'PRESENCIAL' },
  });

  const envios: Array<{ to: string; plantilla: string | null }> = [];
  globalThis.fetch = (async (_u: unknown, op?: RequestInit) => {
    const c = JSON.parse(String(op?.body ?? '{}')) as { to?: string; template?: { name?: string } };
    envios.push({ to: String(c.to ?? ''), plantilla: c.template?.name ?? null });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.festivo.${envios.length}` }] }), { status: 200 });
  }) as typeof fetch;

  // Sin plantilla todavía y con la cita lejos: se espera, no se le escribe ni se marca.
  delete e.WHATSAPP_TEMPLATE_CITA_FESTIVO;
  const lejos = new Date(inicio.getTime() - 10 * 86_400_000);
  const r0 = await avisarCitasEnFestivo(lejos);
  ok(/se reintentan en la próxima pasada/.test(r0) && envios.length === 0, 'sin plantilla y con tiempo: se reintenta después', r0);
  ok((await citasEnFestivoPorAvisar(lejos)).some((c) => c.id === vieja.id), 'y sigue en la lista para mañana');

  e.WHATSAPP_TEMPLATE_CITA_FESTIVO = 'cita_dia_festivo';
  const r1 = await avisarCitasEnFestivo();
  ok(/1 paciente\(s\) avisado/.test(r1) && envios.length === 1 && envios[0].plantilla === 'cita_dia_festivo', '⚠ con la plantilla, se le escribe', `${r1} · ${JSON.stringify(envios)}`);
  const marca = (await marcasPorMover([vieja.id])).get(vieja.id);
  ok(marca?.motivo === 'festivo' && marca.avisado === true && marca.dia === festivo.fecha, 'la cita queda «por mover», por festivo', JSON.stringify(marca));
  const fila = await prisma.whatsappMessage.findFirst({ where: { fromPhone: TEL, appointmentId: vieja.id } });
  ok(Boolean(fila) && /festivo/.test(fila?.replyText ?? '') && (fila?.raw as { origen?: string })?.origen === 'festivo', 'y el aviso queda en su conversación', fila?.replyText?.slice(0, 80));
  const nota = (await prisma.appointment.findUnique({ where: { id: vieja.id } }))?.message ?? '';
  ok(/Cae en festivo/.test(nota), 'con una nota en la cita para recepción', nota);

  const r2 = await avisarCitasEnFestivo();
  ok(r2 === 'sin citas en festivo por avisar' && envios.length === 1, 'repetir la tarea no le escribe dos veces', r2);

  const delBot = await citaPorMoverDe(TEL, TEL);
  ok(delBot?.id === vieja.id && delBot.porFestivo === true, 'el bot sabe que esa cita es la que hay que mover, por festivo', JSON.stringify(delBot && { id: delBot.id, porFestivo: delBot.porFestivo }));

  console.log('\n4) La que el equipo agendó a propósito en el festivo no se toca');
  const aProposito = await prisma.appointment.create({
    data: { serviceId: servicio!.id, contactName: 'Paciente Especial', contactPhone: '573004440317', startsAt: inicio, endsAt: fin, status: 'CONFIRMADA', manageToken: `tok-fest2-${Date.now()}`, source: 'PRESENCIAL' },
  });
  await marcarAgendadaEnFestivo(aProposito.id, inicio);
  const r3 = await avisarCitasEnFestivo();
  ok(r3 === 'sin citas en festivo por avisar' && envios.length === 1, 'no se le escribe', r3);
  const sinRecordatorio = await citasEnFestivoSinRecordatorio([vieja, aProposito]);
  ok(sinRecordatorio.has(vieja.id) && !sinRecordatorio.has(aProposito.id), 'y sí le llega su recordatorio; a la otra no');

  await prisma.appointment.deleteMany({ where: { contactPhone: { in: [TEL, '573004440317'] } } });
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: TEL } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:' } } });

  console.log('\n5) Si no se le puede escribir y la cita es ya (1/11, Obando)');
  const EQUIPO = '573009100013';
  e.BOT_NUMEROS_DEL_EQUIPO = EQUIPO;
  e.BOT_NUMERO_DE_LA_DOCTORA = '';
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
  const jeni = await prisma.appointment.create({
    data: { serviceId: servicio!.id, contactName: 'Obando Efraín', contactPhone: TEL, startsAt: inicio, endsAt: fin, status: 'PENDIENTE', manageToken: `tok-fest3-${Date.now()}`, source: 'PRESENCIAL' },
  });
  // Meta rechaza la plantilla (todavía en revisión) y el equipo tiene su ventana abierta.
  await prisma.whatsappMessage.create({ data: { wamid: `wamid.eq.ventana.${Date.now()}`, toPhoneId: '1', fromPhone: EQUIPO, kind: 'text', body: 'hola', sentAt: new Date(), raw: {} as never } });
  const alEquipo: Array<{ to: string; body: string }> = [];
  let plantillaFalla = true;
  globalThis.fetch = (async (_u: unknown, op?: RequestInit) => {
    const c = JSON.parse(String(op?.body ?? '{}')) as { to?: string; text?: { body?: string }; template?: { name?: string } };
    // La del festivo, todavía en revisión: Meta la rechaza.
    if (c.template?.name === 'cita_dia_festivo' && plantillaFalla) {
      return new Response(JSON.stringify({ error: { code: 132001, message: 'Template name does not exist in the translation' } }), { status: 404 });
    }
    alEquipo.push({ to: String(c.to ?? ''), body: String(c.text?.body ?? (c.template ? `PLANTILLA ${c.template.name}` : '')) });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.festivo5.${alEquipo.length}` }] }), { status: 200 });
  }) as typeof fetch;
  delete e.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO;
  const dosDiasAntes = new Date(inicio.getTime() - 30 * 3600_000);
  const r5 = await avisarCitasEnFestivo(dosDiasAntes);
  const aviso = alEquipo.find((x) => x.to === EQUIPO)?.body ?? '';
  ok(/pasado\(s\) al equipo/.test(r5) && /Responda «reagenda»/.test(aviso), '⚠ al equipo le llega el aviso, diciéndole que conteste «reagenda»', aviso.slice(0, 200));
  ok((await marcasPorMover([jeni.id])).get(jeni.id)?.avisado === false, 'la cita queda marcada (sin recordatorio) pero sin avisar');

  const antes = alEquipo.length;
  await avisarCitasEnFestivo(dosDiasAntes);
  ok(alEquipo.filter((x) => x.to === EQUIPO).length === 1 && alEquipo.length === antes, 'la pasada siguiente reintenta la plantilla, sin repetirle el aviso al equipo');

  const { atenderAlEquipo, avisarAlEquipo, esOrdenDeReagendar } = await import('../src/server/modules/bot/equipo.ts');
  for (const t of ['Escribe para reprograr', 'reagenda', 'Reagéndale porfa', 'que escoja otro día', 'muévela']) ok(esOrdenDeReagendar(t), `«${t}» es la orden de reagendar`);
  for (const t of ['Sí, el lunes atendemos normal', 'Puede seguir usando la crema una vez al día']) ok(!esOrdenDeReagendar(t), `«${t}» es un mensaje, no la orden`);

  // El equipo contesta «Escribe para reprograar» (con el dedazo) y aún no hay plantilla que sirva.
  const idAviso = (await prisma.whatsappMessage.findFirst({ where: { fromPhone: EQUIPO, kind: 'aviso-equipo' }, orderBy: { sentAt: 'desc' } }))?.wamid ?? '';
  const responde = (body: string) => ({ wamid: `wamid.eq.resp.${Date.now()}.${Math.random()}`, toPhoneId: '1', fromPhone: EQUIPO, kind: 'text', body, sentAt: new Date(), raw: { context: { id: idAviso } } }) as never;
  const resp1 = responde('Escribe para reprograr');
  await prisma.whatsappMessage.create({ data: resp1 });
  let antes2 = alEquipo.length;
  await atenderAlEquipo(resp1);
  let nuevos = alEquipo.slice(antes2);
  ok(!nuevos.some((x) => x.to === TEL && /Escribe para/.test(x.body)), '⚠ «Escribe para reprogramar» NO se le reenvía tal cual a la paciente', JSON.stringify(nuevos));
  ok(nuevos.some((x) => x.to === EQUIPO && /No le pude escribir/.test(x.body) && /plantilla/.test(x.body)), 'sin plantilla que sirva, al equipo se le dice por qué no salió (no un «Listo» falso)', nuevos.map((x) => x.body).join(' | '));

  // Con la plantilla de respuesta del equipo puesta, la misma orden SÍ le escribe para reagendar.
  e.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO = 'respuesta_del_centro';
  const resp2 = responde('reagenda');
  await prisma.whatsappMessage.create({ data: resp2 });
  antes2 = alEquipo.length;
  await atenderAlEquipo(resp2);
  nuevos = alEquipo.slice(antes2);
  ok(nuevos.some((x) => x.to === TEL && x.body === 'PLANTILLA respuesta_del_centro'), '⚠ «reagenda» → el bot le escribe a la paciente para reagendar (con plantilla, fuera de las 24 h)', JSON.stringify(nuevos));
  ok(nuevos.some((x) => x.to === EQUIPO && /Listo, le escrib[ií] a Obando/.test(x.body)), 'y al equipo se le confirma', nuevos.map((x) => x.body).join(' | '));
  const marcaJeni = (await marcasPorMover([jeni.id])).get(jeni.id);
  ok(marcaJeni?.avisado === true && marcaJeni.motivo === 'festivo', 'su cita queda «por mover», avisada, para que el bot se la reagende cuando conteste', JSON.stringify(marcaJeni));
  const filaJeni = await prisma.whatsappMessage.findFirst({ where: { fromPhone: TEL, appointmentId: jeni.id }, orderBy: { sentAt: 'desc' } });
  ok(/festivo/.test(filaJeni?.replyText ?? '') && /qué día y hora/.test(filaJeni?.replyText ?? ''), 'y el mensaje queda en su conversación', filaJeni?.replyText?.slice(0, 90));

  // Un aviso normal de alguien que escribió hace más de 24 h: su respuesta sale con la plantilla.
  const VIEJO = '573004440318';
  await prisma.whatsappMessage.create({ data: { wamid: `wamid.viejo.${Date.now()}`, toPhoneId: '1', fromPhone: VIEJO, kind: 'text', body: '¿atienden el lunes?', sentAt: new Date(Date.now() - 30 * 3600_000), raw: {} as never } });
  await avisarAlEquipo({ clave: VIEJO, bsuid: null, telefono: VIEJO, nombre: 'Celecia', pregunta: '¿atienden el lunes?', motivo: 'Pregunta que el bot no sabe' });
  const idNormal = (await prisma.whatsappMessage.findFirst({ where: { fromPhone: EQUIPO, kind: 'aviso-equipo' }, orderBy: { sentAt: 'desc' } }))?.wamid ?? '';
  const contesta = { wamid: `wamid.eq.resp2.${Date.now()}`, toPhoneId: '1', fromPhone: EQUIPO, kind: 'text', body: 'Sí, el lunes atendemos normal', sentAt: new Date(), raw: { context: { id: idNormal } } } as never;
  await prisma.whatsappMessage.create({ data: contesta });
  const antes3 = alEquipo.length;
  await atenderAlEquipo(contesta);
  const nuevos3 = alEquipo.slice(antes3);
  ok(nuevos3.some((x) => x.to === VIEJO && x.body === 'PLANTILLA respuesta_del_centro'), '⚠ con más de 24 h sin escribir, la respuesta del equipo le sale con la plantilla', JSON.stringify(nuevos3));
  ok(!nuevos3.some((x) => x.to === VIEJO && x.body.startsWith('Le cuento')), 'y no como texto libre (que no le llegaría)');
  ok(nuevos3.some((x) => x.to === EQUIPO && /Listo, se lo envi/.test(x.body)), 'al equipo: «Listo»', nuevos3.map((x) => x.body).join(' | '));
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: VIEJO } });
  delete e.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO;

  // La marca de fallo que dejó la versión del 31/10 ({ ok: false }) no la saca para siempre (2/11).
  await prisma.appointment.deleteMany({ where: { contactPhone: TEL } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:' } } });
  const vieja2 = await prisma.appointment.create({
    data: { serviceId: servicio!.id, contactName: 'Obando Efraín', contactPhone: TEL, startsAt: inicio, endsAt: fin, status: 'PENDIENTE', manageToken: `tok-fest4-${Date.now()}`, source: 'PRESENCIAL' },
  });
  await prisma.setting.create({ data: { key: `agenda:festivo-avisada:${vieja2.id}`, value: JSON.stringify({ ok: false, porque: 'WhatsApp no entregó la plantilla', creado: Date.now() }) } });
  await prisma.setting.create({ data: { key: `agenda:por-mover:${vieja2.id}`, value: JSON.stringify({ dia: festivo.fecha, creado: Date.now(), avisado: false, motivo: 'festivo' }) } });
  plantillaFalla = false;
  const antes4 = alEquipo.length;
  const r7 = await avisarCitasEnFestivo(dosDiasAntes);
  ok(/1 paciente\(s\) avisado/.test(r7) && alEquipo.slice(antes4).some((x) => x.to === TEL && x.body === 'PLANTILLA cita_dia_festivo'), '⚠ la que falló el 1/11 se reintenta y, con la plantilla aprobada, le llega', `${r7} · ${JSON.stringify(alEquipo.slice(antes4))}`);
  ok(/1 paciente\(s\) avisado|sin citas/.test(await avisarCitasEnFestivo(dosDiasAntes)) && alEquipo.filter((x) => x.to === TEL && x.body === 'PLANTILLA cita_dia_festivo').length === 1, 'y una sola vez');

  await prisma.appointment.deleteMany({ where: { contactPhone: TEL } });
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: [TEL, EQUIPO] } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:' } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'equipo:' } } });
}

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
