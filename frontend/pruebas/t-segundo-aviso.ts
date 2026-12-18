import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { marcarPorMover, marcasPorMover } from '../src/server/modules/agenda/cierres.ts';
import { citasPorInsistir, mandarSegundosAvisos } from '../src/server/modules/agenda/segundoAviso.ts';
import { runAppointmentReminders } from '../src/server/jobs.ts';

/**
 * 3/11, el dueño: «si la doctora cierra el día y el paciente no contesta para
 * reprogramar, ¿le sigue llegando la confirmación de la cita?». No: la cita
 * queda «por mover» y no lleva recordatorio. Pero nadie insistía. Ahora, a los
 * dos días sin respuesta, se le escribe una segunda y última vez; y el botón de
 * pedir confirmación de la agenda tampoco deja mandarle la de esa cita.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

const e = env as Record<string, unknown>;
e.WHATSAPP_API_VERSION = 'v21.0';
e.WHATSAPP_PHONE_NUMBER_ID = '1344313322100989';
e.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
e.BOT_NUMEROS_DEL_EQUIPO = '';
e.WHATSAPP_TEMPLATE_CITA_POR_MOVER = 'cita_por_reprogramar';
e.WHATSAPP_TEMPLATE_CITA_FESTIVO = 'cita_dia_festivo';
e.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO = 'respuesta_del_centro';
ponerWhatsappConfigurado(true);
await sembrar();

const envios: Array<{ to: string; plantilla: string | null; variables: string[] }> = [];
globalThis.fetch = (async (_u: unknown, op?: RequestInit) => {
  const c = JSON.parse(String(op?.body ?? '{}')) as {
    to?: string;
    template?: { name?: string; components?: Array<{ parameters?: Array<{ text?: string }> }> };
  };
  envios.push({
    to: String(c.to ?? ''),
    plantilla: c.template?.name ?? null,
    variables: (c.template?.components?.[0]?.parameters ?? []).map((p) => String(p.text ?? '')),
  });
  return new Response(JSON.stringify({ messages: [{ id: `wamid.segundo.${envios.length}` }] }), { status: 200 });
}) as typeof fetch;

const HORA = 3600_000;
const DIA = 24 * HORA;
const servicio = await prisma.service.findFirst({ where: { active: true, NOT: { name: { contains: 'rasplante' } } } });
const TELS = ['573004450001', '573004450002', '573004450003', '573004450004', '573004450005'];
async function limpiar() {
  await prisma.appointment.deleteMany({ where: { contactPhone: { in: TELS } } });
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: TELS } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:' } } });
}
await limpiar();

const ahora = new Date();
async function cita(tel: string, nombre: string, enDias: number, status: 'PENDIENTE' | 'CONFIRMADA' | 'CANCELADA' = 'PENDIENTE') {
  const inicio = new Date(ahora.getTime() + enDias * DIA);
  return prisma.appointment.create({
    data: {
      serviceId: servicio!.id,
      contactName: nombre,
      contactPhone: tel,
      startsAt: inicio,
      endsAt: new Date(inicio.getTime() + 30 * 60_000),
      status,
      manageToken: `tok-seg-${tel}-${Date.now()}-${Math.random()}`,
      source: 'PRESENCIAL',
    },
  });
}
/** La marca, como si el primer aviso hubiera salido hace `hace` ms. */
async function marcarHace(id: string, hace: number, avisado = true, motivo?: 'festivo' | 'equipo') {
  await marcarPorMover(id, '2026-11-05', avisado, motivo);
  const clave = `agenda:por-mover:${id}`;
  const fila = await prisma.setting.findUnique({ where: { key: clave } });
  const v = JSON.parse(fila!.value);
  await prisma.setting.update({ where: { key: clave }, data: { value: JSON.stringify({ ...v, creado: ahora.getTime() - hace }) } });
}

console.log('\n1) Quién recibe el segundo aviso');
const acosta = await cita(TELS[0], 'Acosta Estela', 5);
await marcarHace(acosta.id, 2 * DIA + HORA);
const contesto = await cita(TELS[1], 'Obdulio Doromo', 5);
await marcarHace(contesto.id, 3 * DIA);
// Contestó después del primer aviso: ya hay conversación, no se le insiste.
await prisma.whatsappMessage.create({
  data: { wamid: `wamid.resp.${Date.now()}`, toPhoneId: '1', fromPhone: TELS[1], kind: 'text', body: 'ok gracias', sentAt: new Date(ahora.getTime() - DIA), raw: {} as never },
});
const reciente = await cita(TELS[2], 'Florez Octavio', 6);
await marcarHace(reciente.id, 20 * HORA);
const sinAviso = await cita(TELS[3], 'Acosta Wilfrida Baluna', 5);
await marcarHace(sinAviso.id, 3 * DIA, false);
const vieja = await cita(TELS[4], 'Paciente Vieja', 5);
await marcarHace(vieja.id, 12 * DIA);

const lista = (await citasPorInsistir(ahora)).map((c) => c.id);
ok(lista.includes(acosta.id), '⚠ dos días sin contestar: le toca el segundo aviso');
ok(!lista.includes(contesto.id), 'si escribió algo después del primero, no se le insiste');
ok(!lista.includes(reciente.id), 'si el primero salió hace menos de dos días, todavía no');
ok(!lista.includes(sinAviso.id), 'si el primero NO le llegó, esto no lo toca (lo reintenta su tarea)');
ok(!lista.includes(vieja.id), 'las marcas de hace más de diez días no reciben un aviso de golpe');

console.log('\n2) El envío');
const r1 = await mandarSegundosAvisos(ahora);
const aLuis = envios.filter((x) => x.to === TELS[0]);
ok(/1 enviados/.test(r1) && envios.length === 1 && aLuis.length === 1, 'sale uno solo, a Acosta', `${r1} · ${JSON.stringify(envios)}`);
ok(aLuis[0]?.plantilla === 'cita_por_reprogramar', 'fuera de las 24 h, con la plantilla del mismo motivo que el primero', aLuis[0]?.plantilla ?? '');
const marca = (await marcasPorMover([acosta.id])).get(acosta.id);
ok(Boolean(marca?.segundoAviso) && marca!.creado === ahora.getTime() - 2 * DIA - HORA, 'queda anotado en la marca, sin tocar la fecha del primero', JSON.stringify(marca));
const fila = await prisma.whatsappMessage.findFirst({ where: { fromPhone: TELS[0], appointmentId: acosta.id } });
ok((fila?.raw as { origen?: string })?.origen === 'segundo-aviso' && /de nuevo/.test(fila?.replyText ?? ''), 'queda en su conversación', fila?.replyText?.slice(0, 120));
const nota = (await prisma.appointment.findUnique({ where: { id: acosta.id } }))?.message ?? '';
ok(/segunda vez/.test(nota), 'con una nota en la cita para recepción', nota);

const r2 = await mandarSegundosAvisos(new Date(ahora.getTime() + 3 * DIA));
ok(envios.filter((x) => x.to === TELS[0]).length === 1, 'nunca un tercero', r2);

console.log('\n3) Cita pronto, festivo y «reagenda» del equipo');
await limpiar();
envios.length = 0;
const manana = await cita(TELS[0], 'Pilar Pronto', 1);
await marcarHace(manana.id, 21 * HORA);
const fest = await cita(TELS[1], 'Solarte Festivo', 8);
await marcarHace(fest.id, 2 * DIA + HORA, true, 'festivo');
const equipo = await cita(TELS[2], 'Celecia Equipo', 8);
await marcarHace(equipo.id, 2 * DIA + HORA, true, 'equipo');
const cancelada = await cita(TELS[3], 'Ya Cancelada', 8, 'CANCELADA');
await marcarHace(cancelada.id, 3 * DIA);
await mandarSegundosAvisos(ahora);
ok(envios.some((x) => x.to === TELS[0]), 'si la cita es mañana, basta con esperar un día');
ok(envios.find((x) => x.to === TELS[1])?.plantilla === 'cita_dia_festivo', 'la de festivo, con la plantilla del festivo');
const alEquipo = envios.find((x) => x.to === TELS[2]);
ok(alEquipo?.plantilla === 'respuesta_del_centro' && /Todavía no la hemos reagendado/.test(alEquipo.variables[1] ?? ''), 'la del «reagenda», con la de respuesta del centro y el texto del segundo aviso', JSON.stringify(alEquipo));
ok(!(alEquipo?.variables ?? []).some((v) => /\n/.test(v)), 'las variables van en una sola línea (Meta rechaza los saltos)');
ok(!envios.some((x) => x.to === TELS[3]), 'a una cita ya cancelada no se le escribe');

console.log('\n4) Ni recordatorio automático ni el botón de pedir confirmación');
await limpiar();
envios.length = 0;
const mananaPorMover = await cita(TELS[0], 'Acosta Mañana', 1);
// La cita es MAÑANA en la clínica: se fuerza a las 10 a. m. de mañana en Bogotá.
const hoyBogota = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(ahora);
const mananaBogota = new Date(`${hoyBogota}T15:00:00Z`).getTime() + DIA;
await prisma.appointment.update({ where: { id: mananaPorMover.id }, data: { startsAt: new Date(mananaBogota), endsAt: new Date(mananaBogota + 30 * 60_000) } });
await marcarHace(mananaPorMover.id, HORA);
await runAppointmentReminders();
ok(!envios.some((x) => x.to === TELS[0]), 'el recordatorio de mañana no le sale a una cita por reprogramar', JSON.stringify(envios));

const { POST } = await import('../src/app/api/appointments/[id]/recordatorio/route.ts');
e.JWT_SECRET = 'prueba';
const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');
const res = (await POST(
  new NextRequest(`http://x/api/appointments/${mananaPorMover.id}/recordatorio`, {
    method: 'POST',
    body: '{}',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
  }) as never,
  { params: { id: mananaPorMover.id } } as never,
)) as Response;
const cuerpo = JSON.stringify(await res.json().catch(() => ({}))).slice(0, 200);
ok(res.status === 409 && /por reprogramar/.test(cuerpo), '⚠ el botón «pedir confirmación» de la agenda dice que está por reprogramar', `${res.status} ${cuerpo}`);
ok(!envios.some((x) => x.to === TELS[0]), 'y no le manda nada');

console.log('\n5) La agenda la marca «Por reprogramar»');
const { GET: listar } = await import('../src/app/api/appointments/route.ts');
const lista5 = (await (
  (await listar(
    new NextRequest(`http://x/api/appointments?q=${TELS[0]}&take=20`, { headers: { authorization: `Bearer ${TOKEN}` } }) as never,
    {} as never,
  )) as Response
).json()) as { items: Array<{ id: string; porReprogramar: { motivo: string; avisado: boolean; segundoAviso: string | null } | null }> };
const enLista = lista5.items.find((c) => c.id === mananaPorMover.id);
ok(enLista?.porReprogramar?.motivo === 'doctora' && enLista.porReprogramar.avisado === true, 'la lista de citas trae la marca, con el motivo', JSON.stringify(enLista?.porReprogramar));
await prisma.setting.deleteMany({ where: { key: `agenda:por-mover:${mananaPorMover.id}` } });
const lista6 = (await (
  (await listar(
    new NextRequest(`http://x/api/appointments?q=${TELS[0]}&take=20`, { headers: { authorization: `Bearer ${TOKEN}` } }) as never,
    {} as never,
  )) as Response
).json()) as typeof lista5;
ok(lista6.items.find((c) => c.id === mananaPorMover.id)?.porReprogramar === null, 'y cuando se mueve (se quita la marca), deja de salir');

await limpiar();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
