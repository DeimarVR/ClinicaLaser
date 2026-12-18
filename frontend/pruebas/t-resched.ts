import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { sendAppointmentReschedule, buildRescheduleText } from '../src/server/services/whatsapp.ts';

let malos = 0;
function ok(c: boolean, t: string, e = '') { console.log(c ? '  OK  ' : '  MAL ', t, e); if (!c) malos += 1; }

env.WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
env.WHATSAPP_ACCESS_TOKEN = 'token';
env.WHATSAPP_API_VERSION = 'v26.0';
ponerWhatsappConfigurado(true);

const vistos: Array<Record<string, unknown>> = [];
globalThis.fetch = (async (_u: string | URL, i?: RequestInit) => {
  vistos.push(JSON.parse(String(i?.body ?? '{}')));
  return new Response(JSON.stringify({ messages: [{ id: 'wamid.X' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const datos = {
  contactName: 'Zenón Cándida Dorecia',
  contactPhone: '573001112233',
  serviceName: 'Valoración capilar',
  startsAt: new Date('2026-10-12T15:00:00Z'),
  manageToken: 'tok123',
};

{
  delete (env as Record<string, unknown>).WHATSAPP_TEMPLATE_RESCHEDULE;
  vistos.length = 0;
  const r = await sendAppointmentReschedule(datos);
  ok(r.sent, 'sin plantilla configurada se manda igual (texto libre)', r.reason);
  ok(vistos[0]?.type === 'text', '  y va como texto', String(vistos[0]?.type));
}
{
  env.WHATSAPP_TEMPLATE_RESCHEDULE = 'cita_reprogramada';
  vistos.length = 0;
  const r = await sendAppointmentReschedule(datos);
  const c = vistos[0] ?? {};
  const t = c.template as Record<string, unknown>;
  ok(r.sent, 'con plantilla configurada se manda por plantilla', r.reason);
  ok(c.type === 'template', '  el tipo es template', String(c.type));
  ok(t?.name === 'cita_reprogramada', '  con el nombre correcto', String(t?.name));
  ok((t?.language as Record<string, string>)?.code === 'es', '  en español', JSON.stringify(t?.language));
  const params = (t?.components as Array<Record<string, unknown>>)?.[0]?.parameters as Array<{ text: string }>;
  ok(params?.length === 3, '  con tres variables', String(params?.length));
  ok(params?.[0]?.text === 'Zenón', '  1 = solo el nombre de pila', String(params?.[0]?.text));
  ok(params?.[1]?.text === 'Valoración capilar', '  2 = el tratamiento', String(params?.[1]?.text));
  ok(/octubre/.test(params?.[2]?.text ?? ''), '  3 = la fecha en palabras', String(params?.[2]?.text));
  ok(c.to === '573001112233', '  al teléfono del paciente', String(c.to));
}
{
  const texto = buildRescheduleText(datos);
  ok(texto.includes('Zenón'), 'el texto de respaldo saluda por el nombre');
  ok(texto.includes('tok123'), '  y lleva el enlace de gestión');
  ok(!/\d{5,}/.test(texto.replace(/tok123/g, '')), '  y no mete cifras que parezcan precios');
}
ponerWhatsappConfigurado(false);
console.log(malos ? `\n${malos} FALLOS` : '\nTODO BIEN');
process.exit(malos ? 1 : 0);
