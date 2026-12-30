import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { avisarCitasEnBloqueo } from '../src/server/modules/agenda/citasEnBloqueo.ts';
import { marcasPorMover } from '../src/server/modules/agenda/cierres.ts';
import { citaPorMoverDe } from '../src/server/modules/bot/citasDelPaciente.ts';
import { textoDelSegundoAviso } from '../src/server/modules/agenda/segundoAviso.ts';

/**
 * 30/12: al bloquear la agenda, a quien ya tenía cita esos días se le escribe
 * para que escoja otro día. Una vez, y solo a los que ya estaban.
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
delete e.WHATSAPP_TEMPLATE_CITA_POR_MOVER;
delete e.WHATSAPP_TEMPLATE_RESPUESTA_EQUIPO;
ponerWhatsappConfigurado(true);
await sembrar();

const TELS = ['573004440401', '573004440402', '573004440403', '573004440404'];
const limpiar = async () => {
  await prisma.appointment.deleteMany({ where: { contactPhone: { in: TELS } } });
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: TELS } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'agenda:' } } });
  await prisma.blackout.deleteMany({});
};
await limpiar();

const servicio = (await prisma.service.findFirst({ where: { active: true, NOT: { name: { contains: 'rasplante' } } } }))!;
const en = (dias: number, horas = 0) => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + (dias * 24 + horas) * 3_600_000);
const crear = (tel: string, cuando: Date, status: 'CONFIRMADA' | 'CANCELADA' = 'CONFIRMADA') =>
  prisma.appointment.create({
    data: { serviceId: servicio.id, contactName: 'Paciente Prueba', contactPhone: tel, startsAt: cuando, endsAt: new Date(cuando.getTime() + 3_600_000), status, manageToken: `tok-blq-${tel}-${Date.now()}`, source: 'PRESENCIAL' },
  });

const envios: Array<{ to: string; que: string }> = [];
let falla = true;
globalThis.fetch = (async (_u: unknown, op?: RequestInit) => {
  const c = JSON.parse(String(op?.body ?? '{}')) as { to?: string; text?: { body?: string }; template?: { name?: string } };
  if (falla) return new Response(JSON.stringify({ error: { code: 132001, message: 'no existe' } }), { status: 404 });
  envios.push({ to: String(c.to ?? ''), que: c.template?.name ?? String(c.text?.body ?? '') });
  return new Response(JSON.stringify({ messages: [{ id: `wamid.blq.${Date.now()}.${envios.length}` }] }), { status: 200 });
}) as typeof fetch;

const dentro = await crear(TELS[0], en(5));
const fuera = await crear(TELS[1], en(12));
await crear(TELS[2], en(5, 2), 'CANCELADA');
await prisma.blackout.create({ data: { id: 'blq-prueba', startsAt: en(3), endsAt: en(9), reason: 'prueba' } });

const r1 = await avisarCitasEnBloqueo();
const m1 = (await marcasPorMover([dentro.id])).get(dentro.id);
ok(/1 sin poder avisar/.test(r1) && m1?.avisado === false, 'si Meta no lo entrega queda marcada (sin recordatorio) y se reintenta', r1);

falla = false;
const [a, b] = await Promise.all([avisarCitasEnBloqueo(), avisarCitasEnBloqueo()]);
ok(envios.length === 1 && envios[0].to === TELS[0] && envios[0].que === 'cita_por_reprogramar', 'dos pasadas a la vez: un solo mensaje, con la plantilla', `${a} · ${b} · ${JSON.stringify(envios)}`);
const m2 = (await marcasPorMover([dentro.id, fuera.id]));
ok(m2.get(dentro.id)?.avisado === true && m2.get(dentro.id)?.motivo === 'cierre' && !m2.has(fuera.id), 'queda «por mover»; la de fuera del bloqueo no se toca');
const fila = await prisma.whatsappMessage.findFirst({ where: { fromPhone: TELS[0], appointmentId: dentro.id } });
ok(/debe pasarse a otro día/.test(fila?.replyText ?? ''), 'el mensaje queda en su conversación', fila?.replyText?.slice(0, 90));
const delBot = await citaPorMoverDe(TELS[0], TELS[0]);
ok(delBot?.id === dentro.id && delBot.porCierre === true, 'el bot sabe qué cita hay que mover y por qué');

const despues = await crear(TELS[3], en(6));
const r3 = await avisarCitasEnBloqueo();
ok(envios.length === 1 && !(await marcasPorMover([despues.id])).has(despues.id), 'la que se anota después del bloqueo es a propósito: no se le escribe', r3);

await prisma.whatsappMessage.create({ data: { wamid: `wamid.blq.v.${Date.now()}`, toPhoneId: '1344313322100989', fromPhone: TELS[1], kind: 'text', body: 'hola', sentAt: new Date(), raw: {} as never } });
await prisma.blackout.create({ data: { id: 'blq-prueba-2', startsAt: en(11), endsAt: en(13), reason: 'prueba' } });
await avisarCitasEnBloqueo();
ok(envios.length === 2 && envios[1].to === TELS[1] && /no habrá atención en la clínica/.test(envios[1].que), 'a quien escribió hoy, texto con el motivo', envios[1]?.que.slice(0, 120));
const segundo = textoDelSegundoAviso([{ ...dentro, servicio: servicio.name, marca: { dia: '', creado: 0, motivo: 'cierre' } }]);
ok(/no hay atención en la clínica/.test(segundo.texto), 'el segundo aviso da el mismo motivo');

await limpiar();
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`FALLOS: ${malos}`);
  process.exit(1);
}
process.exit(0);
