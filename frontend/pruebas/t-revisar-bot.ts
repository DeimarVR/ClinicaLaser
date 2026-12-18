import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { GET as lista } from '../src/app/api/soporte/calidad/route.ts';
import { GET as copiar } from '../src/app/api/soporte/calidad/copiar/route.ts';
import { GET as verRevision, PUT as marcarRevision } from '../src/app/api/soporte/calidad/conversacion/[clave]/route.ts';
import { idDelChat } from '../src/server/modules/calidad/calidad.service.ts';

/**
 * 21/10, el dueño: «hay conversaciones que leo y digo "esto está descarriado"
 * y no salen en Calidad del bot». Desde la conversación de WhatsApp, el
 * usuario de soporte la marca, anota qué debió pasar y la copia.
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
e.SOPORTE_EMAILS = 'soporte.revisar@prueba.co';
e.BOT_NUMEROS_DEL_EQUIPO = '573009100013';
e.BOT_NUMERO_DE_LA_DOCTORA = '573009100015';
await sembrar();

const usuario = (email: string) =>
  prisma.user.upsert({ where: { email }, update: { active: true, role: 'ADMIN' }, create: { email, passwordHash: 'x', fullName: email, role: 'ADMIN' } });
const soporte = await usuario('soporte.revisar@prueba.co');
const clinica = await usuario('clinica.revisar@prueba.co');
const token = (u: { id: string; email: string; role: string; fullName: string }) =>
  jwt.sign({ sub: u.id, email: u.email, role: u.role, fullName: u.fullName }, 'prueba', { expiresIn: '1h' });
const TS = token(soporte);
const TC = token(clinica);
const pedir = (ruta: string, tk: string, metodo = 'GET', cuerpo?: unknown) =>
  new NextRequest(`https://clinilaser.vercel.app${ruta}`, {
    method: metodo,
    headers: { authorization: `Bearer ${tk}`, 'content-type': 'application/json' },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
  });
const ruta = (clave: string) => `/api/soporte/calidad/conversacion/${encodeURIComponent(clave)}`;
const conClave = (clave: string) => ({ params: { clave } });

/* Una conversación que «se descarrila» sin que ninguna regla la marque. */
const DESCARRIADA = '573009992001';
const OTRA = '573009992002';
const VIEJA = '573009992003';
const MUCHOS = '573009992999';
const telefonos = [DESCARRIADA, OTRA, VIEJA, MUCHOS];
await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: telefonos } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'calidad:revision:' } } });
let n = 0;
const hace = (min: number) => new Date(Date.now() - min * 60_000);
async function fila(tel: string, min: number, body: string | null, replyText: string | null, perfil = 'Rosa Elena Díaz') {
  n += 1;
  await prisma.whatsappMessage.create({
    data: { wamid: `wamid.revisar.${n}.${Date.now()}`, toPhoneId: '1', fromPhone: tel, kind: 'text', body, replyText, profileName: perfil, sentAt: hace(min), raw: {} as never },
  });
}
await fila(DESCARRIADA, 30, 'hola, cuanto vale la mesoterapia? mi cel es 3001234567', 'La mesoterapia capilar tiene un valor de 250.000 por sesión.');
await fila(DESCARRIADA, 29, 'y la de plasma?', 'El plasma rico en plaquetas se hace en Pasto, en la Carrera 35 # 17-68.');
await fila(DESCARRIADA, 28, 'pero cuanto vale', 'El plasma tiene un valor de 300.000 por sesión.');
await fila(OTRA, 25, 'donde quedan', 'En la Carrera 35 # 17-68.', 'Ana');
await fila(VIEJA, 60 * 24 * 40, 'hola', 'Hola, ¿en qué le puedo ayudar?', 'Vieja');

console.log('\n1) Solo soporte');
{
  const r = await verRevision(pedir(ruta(DESCARRIADA), TC), conClave(DESCARRIADA));
  ok(r.status === 404, 'la clínica recibe «no existe» al leer', String(r.status));
  const p = await marcarRevision(pedir(ruta(DESCARRIADA), TC, 'PUT', { estado: 'error', nota: 'x' }), conClave(DESCARRIADA));
  ok(p.status === 404, 'ni puede marcar', String(p.status));
  const sinSesion = await verRevision(new NextRequest(`https://clinilaser.vercel.app${ruta(DESCARRIADA)}`), conClave(DESCARRIADA));
  ok(sinSesion.status === 401, 'sin sesión, 401', String(sinSesion.status));
  const raro = await verRevision(pedir(ruta('../../x'), TS), conClave('../../x'));
  ok(raro.status === 404, 'una clave rara no pasa', String(raro.status));
  const vieja = await verRevision(pedir(ruta(VIEJA), TS), conClave(VIEJA));
  ok(vieja.status === 404, 'una conversación de hace más de un mes: «no tiene mensajes del último mes»', String(vieja.status));
}

console.log('\n2) Una conversación sin alarmas no salía en Calidad del bot');
{
  const antes = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
  ok(!antes.items.some((i: { id: string }) => i.id === idDelChat(DESCARRIADA)), 'sin marcar, no sale (las reglas no la ven)');
  const r = await (await verRevision(pedir(ruta(DESCARRIADA), TS), conClave(DESCARRIADA))).json();
  ok(r.estado === 'sin-revisar' && r.id === idDelChat(DESCARRIADA) && r.alarmas.length === 0, 'desde la bandeja se ve: sin revisar, sin alarmas', JSON.stringify({ e: r.estado, a: r.alarmas }));
  ok(/^Conversación del bot para revisar/.test(r.texto) && r.texto.includes('[Paciente') && r.texto.includes('[Bot'), 'el texto para copiar trae quién dijo qué', r.texto.slice(0, 100));
  ok(!r.texto.includes('3001234567') && !r.texto.includes(DESCARRIADA) && r.texto.includes('Rosa E.'), 'sin teléfono y con el nombre recortado');
  ok(r.texto.includes('cuanto vale la mesoterapia') && r.texto.includes('pero cuanto vale'), 'la conversación completa');
}

console.log('\n3) Marcarla desde la bandeja');
{
  const nota = 'Preguntó el precio del plasma y le contestó la dirección; tuvo que insistir.';
  const p = await marcarRevision(pedir(ruta(DESCARRIADA), TS, 'PUT', { estado: 'error', nota }), conClave(DESCARRIADA));
  ok(p.status === 200, 'se marca como error', String(p.status));
  const r = await (await verRevision(pedir(ruta(DESCARRIADA), TS), conClave(DESCARRIADA))).json();
  ok(r.estado === 'error' && r.nota === nota && r.texto.includes(`Qué debió pasar: ${nota}`), 'queda como error y la nota va en el texto');
  const l = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
  const item = l.items.find((i: { id: string }) => i.id === idDelChat(DESCARRIADA));
  ok(item?.estado === 'error' && item?.alarmas.includes('Marcado a mano') && item?.nota === nota, 'y AHORA sale en Calidad del bot, «Marcado a mano»', JSON.stringify(item));
  ok(l.total === l.items.length && l.total >= l.conAlarma + 1, 'el total cuenta los marcados a mano', JSON.stringify({ t: l.total, c: l.conAlarma }));
  ok(!l.items.some((i: { id: string }) => i.id === idDelChat(OTRA)), 'la que no se marcó sigue sin salir');
  const c = await (await copiar(pedir('/api/soporte/calidad/copiar?dias=1', TS), {} as never)).json();
  ok(c.texto.includes('Rosa E.') && c.texto.includes(nota) && !c.texto.includes('3001234567'), 'y entra en «Copiar casos»', c.texto.slice(0, 160));

  // Seguir hablando NO la reabre si no hay alarma nueva.
  await fila(DESCARRIADA, 2, 'gracias', 'Con gusto.');
  const r2 = await (await verRevision(pedir(ruta(DESCARRIADA), TS), conClave(DESCARRIADA))).json();
  ok(r2.estado === 'error' && r2.texto.includes('[Paciente') && /gracias/.test(r2.texto), 'un mensaje más: sigue en error y el texto ya lo incluye');

  await marcarRevision(pedir(ruta(DESCARRIADA), TS, 'PUT', { estado: 'sin-revisar', nota: null }), conClave(DESCARRIADA));
  const l2 = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
  ok(!l2.items.some((i: { id: string }) => i.id === idDelChat(DESCARRIADA)), 'quitar la marca: vuelve a no salir');

  await marcarRevision(pedir(ruta(OTRA), TS, 'PUT', { estado: 'bien', nota: null }), conClave(OTRA));
  const l3 = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
  ok(l3.items.find((i: { id: string }) => i.id === idDelChat(OTRA))?.estado === 'bien', 'marcada como bien también queda en la lista');
}

console.log('\n4) Con muchos mensajes, no se pierden los de hoy');
{
  // Antes: `asc` + `take: 8000` → con más de 8000 mensajes se quedaban los VIEJOS.
  const base = Date.now() - 6 * 86_400_000;
  await prisma.whatsappMessage.createMany({
    data: Array.from({ length: 8050 }, (_, i) => ({
      wamid: `wamid.muchos.${i}.${base}`,
      toPhoneId: '1',
      fromPhone: MUCHOS,
      kind: 'text',
      body: 'hola',
      replyText: 'Hola.',
      profileName: 'Muchos',
      sentAt: new Date(base + i * 1000),
      raw: {} as never,
    })),
  });
  await marcarRevision(pedir(ruta(DESCARRIADA), TS, 'PUT', { estado: 'error', nota: 'de nuevo' }), conClave(DESCARRIADA));
  const l = await (await lista(pedir('/api/soporte/calidad?dias=7', TS), {} as never)).json();
  ok(l.items.some((i: { id: string }) => i.id === idDelChat(DESCARRIADA)), 'la conversación de hoy sigue saliendo con 8050 mensajes viejos encima');
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: MUCHOS } });
}

await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: telefonos } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'calidad:revision:' } } });

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
