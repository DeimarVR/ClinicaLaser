import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { GET as lista } from '../src/app/api/soporte/calidad/route.ts';
import { GET as uno, PUT as marcar } from '../src/app/api/soporte/calidad/[id]/route.ts';
import { GET as copiar } from '../src/app/api/soporte/calidad/copiar/route.ts';
import { GET as yo } from '../src/app/api/auth/me/route.ts';
import { idDelChat, sinDatos, nombreCorto } from '../src/server/modules/calidad/calidad.service.ts';

/** 20/10: «Calidad del bot», solo para soporte. */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}

const e = env as Record<string, unknown>;
e.JWT_SECRET = 'prueba';
e.SOPORTE_EMAILS = 'Soporte.Calidad@prueba.co, otro@prueba.co';
e.BOT_NUMEROS_DEL_EQUIPO = '573009100013';
e.BOT_NUMERO_DE_LA_DOCTORA = '573009100015';
await sembrar();

const usuario = (email: string, role: 'ADMIN' | 'RECEPCION') =>
  prisma.user.upsert({ where: { email }, update: { active: true, role }, create: { email, passwordHash: 'x', fullName: email, role } });
const soporte = await usuario('soporte.calidad@prueba.co', 'ADMIN');
const clinica = await usuario('admin.clinica.calidad@prueba.co', 'ADMIN');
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

/* ── Conversaciones sembradas ── */
const JORGE = '573009990001';
const MATEO = '573009990002';
const NORMAL = '573009990003';
const CITA = '573009990004';
const FALLA = '573009990005';
const EQUIPO = '573009100013';
const todos = [JORGE, MATEO, NORMAL, CITA, FALLA, EQUIPO, '573009990006', '573009990007', '573009990008'];
await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: todos } } });
await prisma.appointment.deleteMany({ where: { contactPhone: { in: todos } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'calidad:' } } });
let n = 0;
const hace = (min: number) => new Date(Date.now() - min * 60_000);
async function fila(tel: string, min: number, body: string | null, replyText: string | null, extra: Record<string, unknown> = {}) {
  n += 1;
  await prisma.whatsappMessage.create({
    data: { wamid: `wamid.calidad.${n}.${Date.now()}`, toPhoneId: '1', fromPhone: tel, kind: 'text', body, replyText, profileName: 'Jorge Abel', sentAt: hace(min), raw: {} as never, ...extra },
  });
}
await fila(JORGE, 120, 'por cuanto tiempo mas utilizo la crema lubriderm, mi cedula es 1085123456', 'Hola, ¿en qué le puedo ayudar respecto a sus citas?');
await fila(JORGE, 115, '?', 'Hola, ¿en qué le puedo ayudar respecto a sus citas?');
await fila(MATEO, 100, 'quiero hablar con una persona', 'Ya le aviso al equipo.', { profileName: 'Mateo' });
await fila(NORMAL, 90, 'hola, donde quedan?', 'Estamos en la Carrera 35 # 17-68.', { profileName: 'Ana' });
await fila(CITA, 80, 'quiero una cita para el sabado', 'Tenemos el sábado a las 9:00 a. m. ¿Se la dejo?', { profileName: null });
await fila(FALLA, 70, 'buenas', 'Gracias por escribir a Clinilaser. En este momento tuve un problema para responderle; ya se lo pasé al equipo.', { profileName: 'Luz' });
await fila(EQUIPO, 60, 'cierra el sábado', 'Listo.', { profileName: 'Equipo' });
// 20/10 (Julián y Mateo): dos «muchas gracias» no son repetir la pregunta, y
// preguntar por SU cita no es «pidió cita y no agendó».
const MANI = '573009990007';
await fila(MANI, 40, 'Buenos días si dios quiere allí estaré', 'Buenas tardes, ¿en qué le puedo ayudar?', { profileName: 'manihuertas23' });
await fila(MANI, 38, 'preguntarle por cuanto tiempo mas utilizo la crema', 'Buenas tardes, Jorge. ¿En qué puedo ayudarle respecto a citas o información del centro?', { profileName: 'manihuertas23' });
const SALUDA = '573009990008';
await fila(SALUDA, 39, 'hola buenas tardes', 'Buenas tardes, ¿en qué le puedo ayudar?', { profileName: 'Saluda' });
const JULIAN = '573009990006';
await fila(JULIAN, 50, 'ok, muchas gracias', 'Con gusto. Que tenga un buen día.', { profileName: 'Julian' });
await fila(JULIAN, 49, 'ok, muchas gracias', '', { profileName: 'Julian' });
await fila(JULIAN, 48, 'Quiero saber si mi cita de hoy sigue disponible', 'Su cita es hoy a las 5:30 p. m.', { profileName: 'Julian' });

console.log('\n1) Solo soporte');
{
  const r = await lista(pedir('/api/soporte/calidad', TC), {} as never);
  ok(r.status === 404, 'el admin de la clínica recibe «no existe»', String(r.status));
  const m = await (await yo(pedir('/api/auth/me', TC), {} as never)).json();
  ok(m.user.soporte === false, 'y /me le dice que no es soporte');
  const s = await (await yo(pedir('/api/auth/me', TS), {} as never)).json();
  ok(s.user.soporte === true, 'a soporte /me le dice que sí (sin importar mayúsculas)');
  await prisma.user.update({ where: { id: soporte.id }, data: { active: false } });
  const inactivo = await lista(pedir('/api/soporte/calidad', TS), {} as never);
  ok(inactivo.status === 404, 'un usuario de soporte desactivado tampoco entra', String(inactivo.status));
  await prisma.user.update({ where: { id: soporte.id }, data: { active: true } });
  const sinSesion = await lista(new NextRequest('https://clinilaser.vercel.app/api/soporte/calidad'), {} as never);
  ok(sinSesion.status === 401, 'sin sesión, 401', String(sinSesion.status));
}

console.log('\n2) Las alarmas');
const datos = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
const de = (tel: string) => datos.items.find((i: { id: string }) => i.id === idDelChat(tel));
ok(Boolean(de(JORGE)?.alarmas.includes('Repitió con «?»')), 'Jorge: «?»', JSON.stringify(de(JORGE)?.alarmas));
ok(Boolean(de(JORGE)?.alarmas.includes('El bot preguntó lo mismo dos veces')), 'Jorge: el bot repitió la pregunta');
ok(Boolean(de(MATEO)?.alarmas.includes('Pidió una persona')), 'Mateo: pidió una persona', JSON.stringify(de(MATEO)?.alarmas));
ok(Boolean(de(CITA)?.alarmas.includes('Pidió cita y no agendó')), 'pidió cita y no agendó', JSON.stringify(de(CITA)?.alarmas));
ok(Boolean(de(FALLA)?.alarmas.includes('Respuesta de respaldo')), 'respuesta de respaldo', JSON.stringify(de(FALLA)?.alarmas));
ok(!de(NORMAL), 'una conversación normal no sale');
ok((await (await uno(pedir(`/api/soporte/calidad/${idDelChat('573009990007')}?dias=1`, TS), { params: { id: idDelChat('573009990007') } })).json()).turnos.filter((t: { alarmas: string[] }) => t.alarmas.includes('Respuesta genérica a algo concreto')).length === 2, 'también «¿En qué puedo ayudarle respecto a citas…?» (Jorge)');
ok(Boolean(de('573009990007')?.alarmas.includes('Respuesta genérica a algo concreto')), 'a «allí estaré» le contestó en genérico: alarma', JSON.stringify(de('573009990007')?.alarmas));
ok(!de('573009990008'), 'a un saludo, contestar «¿en qué le puedo ayudar?» está bien');
ok(!de('573009990006'), 'gracias repetidos y preguntar por su cita no dan alarma', JSON.stringify(de('573009990006')?.alarmas));
ok(!de(EQUIPO), 'lo que escribe el equipo no cuenta como paciente');
ok(datos.sinRevisar >= 4 && datos.conversaciones >= 5, 'contadores', JSON.stringify({ c: datos.conversaciones, s: datos.sinRevisar }));
ok(de(CITA)?.nombre === 'Sin nombre' && de(JORGE)?.nombre === 'Jorge A.', 'nombres recortados', `${de(JORGE)?.nombre} / ${de(CITA)?.nombre}`);
ok(!JSON.stringify(datos).includes(JORGE) && !JSON.stringify(datos).includes('1085123456'), 'sin teléfono ni cédula en la lista');

console.log('\n3) Una cita agendada apaga «sin agendar»');
{
  const s = await prisma.service.findFirst({ where: { active: true } });
  await prisma.appointment.create({
    data: { serviceId: s!.id, contactName: 'x', contactPhone: CITA, startsAt: new Date(Date.now() + 86_400_000), endsAt: new Date(Date.now() + 90_000_000), status: 'PENDIENTE', manageToken: `tok-cal-${Date.now()}`, source: 'WHATSAPP' },
  });
  const d2 = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
  ok(!d2.items.find((i: { id: string }) => i.id === idDelChat(CITA)), 'con la cita creada ya no sale');
}

console.log('\n4) Ver, marcar y copiar');
{
  const id = idDelChat(JORGE);
  const d = await (await uno(pedir(`/api/soporte/calidad/${id}?dias=1`, TS), { params: { id } })).json();
  ok(d.turnos.length === 4 && d.turnos[0].de === 'paciente' && d.turnos[1].de === 'bot', 'la conversación en orden', JSON.stringify(d.turnos.map((t: { de: string }) => t.de)));
  ok(d.turnos[0].texto.includes('[número]') && !d.turnos[0].texto.includes('1085123456'), 'la cédula tapada', d.turnos[0].texto);
  const noEsSuyo = await uno(pedir(`/api/soporte/calidad/${id}?dias=1`, TC), { params: { id } });
  ok(noEsSuyo.status === 404, 'la clínica no la puede abrir', String(noEsSuyo.status));
  const r = await marcar(pedir(`/api/soporte/calidad/${id}?dias=1`, TS, 'PUT', { estado: 'error', nota: 'Era de cuidados: a Casilda' }), { params: { id } });
  ok(r.status === 200, 'se marca como error');
  const lst = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
  const j = lst.items.find((i: { id: string }) => i.id === id);
  ok(j?.estado === 'error' && j?.nota === 'Era de cuidados: a Casilda' && lst.errores === 1, 'queda como error, con la nota', JSON.stringify(j));
  const c = await (await copiar(pedir('/api/soporte/calidad/copiar?dias=1', TS), {} as never)).json();
  ok(c.cuantos === 1 && /CASO 1 — Jorge A\./.test(c.texto) && /Era de cuidados/.test(c.texto), 'copiar trae el caso con la nota', c.texto.slice(0, 120));
  ok(!c.texto.includes(JORGE) && !c.texto.includes('1085123456'), 'y sin teléfono ni cédula');
  const cc = await copiar(pedir('/api/soporte/calidad/copiar?dias=1', TC), {} as never);
  ok(cc.status === 404, 'la clínica no puede copiar', String(cc.status));

  // Una alarma nueva después de revisarlo lo vuelve a abrir.
  await fila(JORGE, 1, '?', 'Ya se la pasé a la doctora.');
  const otra = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
  ok(otra.items.find((i: { id: string }) => i.id === id)?.estado === 'sin-revisar', 'un «?» nuevo lo vuelve a «sin revisar»');
  await marcar(pedir(`/api/soporte/calidad/${id}?dias=1`, TS, 'PUT', { estado: 'bien', nota: null }), { params: { id } });
  const bien = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
  ok(bien.items.find((i: { id: string }) => i.id === id)?.estado === 'bien', 'y se puede marcar bien');
  const raro = await uno(pedir('/api/soporte/calidad/../../x', TS), { params: { id: '../../x' } });
  ok(raro.status === 404, 'un id raro no pasa', String(raro.status));
}

console.log('\n6) Cruzar el chat con la agenda y los avisos');
{
  const s = await prisma.service.findFirst({ where: { active: true } });
  const telefonos = ['573009991001', '573009991002', '573009991003', '573009991004', '573009991005', '573009991006', '573009991007', '573009991008', '573009991009'];
  const [R1, R2, H1, H2, H3, P1, P2, A1, R3] = telefonos;
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: telefonos } } });
  await prisma.appointment.deleteMany({ where: { contactPhone: { in: telefonos } } });
  const nuevaCita = (tel: string, extra: Record<string, unknown> = {}) =>
    prisma.appointment.create({
      data: { serviceId: s!.id, contactName: 'x', contactPhone: tel, startsAt: new Date(Date.now() + 30 * 3600_000), endsAt: new Date(Date.now() + 31 * 3600_000), status: 'PENDIENTE', manageToken: `tok-cr-${tel}-${Date.now()}`, source: 'WEB', ...extra },
    });
  // El recordatorio contestado: una sigue PENDIENTE (alarma) y la otra quedó CONFIRMADA (bien).
  const c1 = await nuevaCita(R1);
  const c2 = await nuevaCita(R2, { status: 'CONFIRMADA' });
  for (const [tel, cita] of [[R1, c1.id], [R2, c2.id]] as const) {
    await fila(tel, 120, null, 'Recordatorio de su cita', { kind: 'recordatorio', appointmentId: cita });
    await fila(tel, 60, 'Buenos días si dios quiere allí estaré', 'Buenas tardes, ¿en qué le puedo ayudar?');
  }
  // El aviso de que hay que MOVERLA (cierre de la doctora) no pide confirmar (3/11, Marcelo).
  const c3 = await nuevaCita(R3);
  await fila(R3, 120, null, 'Hola Marcelo, le saludamos de Clinilaser. Por un ajuste imprevisto en la agenda de la doctora, su cita de Control de trasplante del lunes 9 de noviembre a las 5:00 pm debe pasarse a otro día.', { kind: 'recordatorio', appointmentId: c3.id });
  await fila(R3, 60, 'No se puede el día lunes?', 'Entiendo, Marcelo. El lunes ya no está disponible.');
  // Dijo «queda programada»: sin cita (alarma) y con la cita creada en ese momento (bien).
  await fila(H1, 50, 'mañana a las 4:30 está bien', 'Mateo, la cita queda programada para mañana a las 4:30 p. m.');
  await fila(H2, 50, 'mañana a las 4:30 está bien', 'Listo, la cita quedó agendada para mañana a las 4:30 p. m.');
  await nuevaCita(H2, { createdAt: hace(50) });
  await fila(H3, 50, 'cancélela por favor', 'Listo, su cita quedó cancelada.');
  await nuevaCita(H3, { status: 'CANCELADA', cancelledAt: hace(49) });
  // Pidió una persona: sin avisar (alarma) y avisando (bien).
  await fila(P1, 45, 'quiero hablar con una persona', 'Le ayudo yo por aquí.');
  await fila(P2, 45, 'quiero hablar con una persona', 'Ya le aviso al equipo.', { needsHuman: true });
  // El aviso no salió.
  await fila(A1, 44, 'me salieron ampollas', 'Lamento mucho lo que me cuenta.', { needsHuman: true, needsHumanReason: 'Contó un problema de salud ⟦aviso al equipo NO salió⟧' });

  const d = await (await lista(pedir('/api/soporte/calidad?dias=1', TS), {} as never)).json();
  const al = (tel: string) => (d.items.find((i: { id: string }) => i.id === idDelChat(tel))?.alarmas ?? []) as string[];
  ok(al(R1).includes('Contestó el recordatorio y la cita sigue sin confirmar'), 'recordatorio contestado y sin confirmar', JSON.stringify(al(R1)));
  ok(!al(R2).includes('Contestó el recordatorio y la cita sigue sin confirmar'), 'si quedó confirmada, no', JSON.stringify(al(R2)));
  ok(!al(R3).includes('Contestó el recordatorio y la cita sigue sin confirmar'), 'el aviso de «hay que moverla» no cuenta como recordatorio', JSON.stringify(al(R3)));
  ok(al(H1).includes('Dijo que hizo un cambio en la cita y en la agenda no está'), '«queda programada» sin cita en la agenda', JSON.stringify(al(H1)));
  ok(!al(H2).includes('Dijo que hizo un cambio en la cita y en la agenda no está'), 'con la cita creada a esa hora, no', JSON.stringify(al(H2)));
  ok(!al(H3).includes('Dijo que hizo un cambio en la cita y en la agenda no está'), 'una cancelación que sí está, no', JSON.stringify(al(H3)));
  ok(al(P1).includes('Pidió una persona y no se avisó a nadie'), 'pidió una persona y no se avisó', JSON.stringify(al(P1)));
  ok(!al(P2).includes('Pidió una persona y no se avisó a nadie'), 'si se avisó, no', JSON.stringify(al(P2)));
  ok(al(A1).includes('El aviso al equipo no salió'), 'el aviso que no salió', JSON.stringify(al(A1)));
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: telefonos } } });
  await prisma.appointment.deleteMany({ where: { contactPhone: { in: telefonos } } });
}

console.log('\n5) Sin datos personales');
ok(sinDatos('mi numero es 300 910 0015 y cedula 1.085.123.456, correo a@b.co') === 'mi numero es [número] y cedula [número], correo [correo]', 'tapa números y correos', sinDatos('mi numero es 300 910 0015 y cedula 1.085.123.456, correo a@b.co'));
ok(sinDatos('a las 3:30 p. m. del 27') === 'a las 3:30 p. m. del 27', 'las horas y fechas se dejan');
ok(nombreCorto('  ') === 'Sin nombre' && nombreCorto('Ana') === 'Ana', 'nombres');
ok(!/\d{6}/.test(idDelChat(JORGE)) || !idDelChat(JORGE).includes('3009990001'), 'el id no es el número');

await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { in: todos } } });
await prisma.appointment.deleteMany({ where: { contactPhone: { in: todos } } });
await prisma.setting.deleteMany({ where: { key: { startsWith: 'calidad:' } } });
console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
