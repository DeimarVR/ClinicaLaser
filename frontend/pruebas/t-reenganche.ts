/**
 * EL AVISO A QUIEN CANCELÓ Y NO VOLVIÓ: a los siete días y UNA sola vez.
 *
 * Lo pidió el centro con esas dos condiciones, y la segunda es la que más hay
 * que vigilar: «nada de andar insistiéndoles más de ahí». Un sistema que
 * escribe dos veces a quien ya dijo que no es peor que uno que no escribe.
 *
 * Se prueba contra la base de verdad y por las piezas de producción: el
 * servicio que decide quién entra, la tarea diaria, y la ruta del panel.
 */
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import {
  marcarAvisadas,
  paraReenganchar,
} from '@/server/modules/appointments/reenganche.service';
import { runWinBack } from '@/server/jobs';
import { cancelByToken, reschedule } from '@/server/modules/appointments/appointments.service';
import { buildWinBackText } from '@/server/services/whatsapp';
import { GET as listar, POST as marcar } from '@/app/api/appointments/reenganche/route.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';

let malos = 0;
let total = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `| ${extra}` : '');
  if (!cond) {
    malos += 1;
    fallos.push(`${texto}${extra ? ` — ${extra}` : ''}`);
  }
}

const servicios = await sembrar();
const UN_DIA = 86_400_000;
const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');

/** Una cita cancelada hace N días, con su tratamiento. */
async function canceladaHace(
  dias: number,
  datos: { nombre: string; telefono: string; servicio?: { id: string; name: string } },
) {
  const servicio = datos.servicio ?? servicios.valoracion;
  const inicia = new Date(Date.now() - (dias + 1) * UN_DIA);
  const cita = await prisma.appointment.create({
    data: {
      serviceId: servicio.id,
      contactName: datos.nombre,
      contactPhone: datos.telefono,
      startsAt: inicia,
      endsAt: new Date(inicia.getTime() + 30 * 60_000),
      status: 'CANCELADA',
      cancelledAt: new Date(Date.now() - dias * UN_DIA),
      manageToken: `tok-re-${Math.random().toString(36).slice(2, 12)}`,
      source: 'WHATSAPP',
    },
  });
  return cita;
}

async function citaViva(datos: { nombre: string; telefono: string }) {
  const inicia = new Date(Date.now() + 3 * UN_DIA);
  return prisma.appointment.create({
    data: {
      serviceId: servicios.valoracion.id,
      contactName: datos.nombre,
      contactPhone: datos.telefono,
      startsAt: inicia,
      endsAt: new Date(inicia.getTime() + 30 * 60_000),
      status: 'PENDIENTE',
      manageToken: `tok-viva-${Math.random().toString(36).slice(2, 12)}`,
      source: 'WHATSAPP',
    },
  });
}

async function limpiar() {
  await prisma.appointment.deleteMany({});
}

/* ════════════════════════════════════════════════════════════════════
 * 1. QUIÉN ENTRA Y QUIÉN NO
 * ════════════════════════════════════════════════════════════════════ */
console.log('\n═══ 1) Quién entra en la lista ═══');
await limpiar();
{
  await canceladaHace(8, { nombre: 'Pilar Dorecia', telefono: '573001110001' });
  await canceladaHace(2, { nombre: 'Celecia Pasto', telefono: '573001110002' });
  const lista = await paraReenganchar();

  ok(lista.length === 1, 'solo entra la de hace más de siete días', `${lista.length}`);
  ok(lista[0]?.nombre === 'Pilar Dorecia', 'y es la que tocaba', String(lista[0]?.nombre));
  ok(
    lista[0]?.tratamiento === 'Valoración capilar',
    'con el tratamiento que tenía, que es de lo que hay que hablarle',
    String(lista[0]?.tratamiento),
  );
}

console.log('\n═══ 2) Quien ya volvió a agendar NO entra ═══');
await limpiar();
{
  await canceladaHace(10, { nombre: 'Pilar Dorecia', telefono: '573001110001' });
  await citaViva({ nombre: 'Pilar Dorecia', telefono: '573001110001' });
  const lista = await paraReenganchar();
  ok(
    lista.length === 0,
    '⚠ GRAVE: canceló y volvió a agendar: no se le pregunta si quiere reagendar lo que ya tiene',
    JSON.stringify(lista.map((l) => l.nombre)),
  );
}

console.log('\n═══ 3) Las canceladas viejas de antes de la columna no entran ═══');
await limpiar();
{
  /*
   * Una cancelada SIN `cancelledAt`: así están todas las de antes de que esta
   * función existiera. Si entraran, el día que esto se encienda le llegaría el
   * mensaje a medio pueblo por una cancelación de hace seis meses.
   */
  const inicia = new Date(Date.now() - 40 * UN_DIA);
  await prisma.appointment.create({
    data: {
      serviceId: servicios.valoracion.id,
      contactName: 'Paciente De Antes',
      contactPhone: '573001110009',
      startsAt: inicia,
      endsAt: new Date(inicia.getTime() + 30 * 60_000),
      status: 'CANCELADA',
      manageToken: 'tok-vieja-sin-fecha',
      source: 'WEB',
    },
  });
  const lista = await paraReenganchar();
  ok(lista.length === 0, '⚠ GRAVE: sin fecha de cancelación no se cuenta', JSON.stringify(lista));
}

console.log('\n═══ 4) Y las de hace meses tampoco: el mensaje llegaría de un extraño ═══');
await limpiar();
{
  await canceladaHace(80, { nombre: 'Muy Antiguo', telefono: '573001110010' });
  const lista = await paraReenganchar();
  ok(lista.length === 0, 'más de 60 días atrás queda fuera', JSON.stringify(lista.map((l) => l.nombre)));
}

/* ════════════════════════════════════════════════════════════════════
 * 5. UNA PERSONA, UN AVISO
 * ════════════════════════════════════════════════════════════════════ */
console.log('\n═══ 5) Quien canceló tres citas recibe UN mensaje, no tres ═══');
await limpiar();
{
  await canceladaHace(9, { nombre: 'Plan Completo', telefono: '573001110003' });
  await canceladaHace(9, {
    nombre: 'Plan Completo',
    telefono: '573001110003',
    servicio: servicios.mesoterapia,
  });
  await canceladaHace(8, { nombre: 'Plan Completo', telefono: '573001110003' });

  const lista = await paraReenganchar();
  ok(lista.length === 1, '⚠ GRAVE: sale una sola vez', `${lista.length}`);

  /* Y al marcarla, las tres quedan marcadas: mañana no entra la segunda. */
  const hechas = await marcarAvisadas('573001110003', new Date());
  ok(hechas.count === 3, 'y al avisarle se marcan sus TRES citas', `${hechas.count}`);
  ok((await paraReenganchar()).length === 0, 'así que no vuelve a salir nunca');
}

/* ════════════════════════════════════════════════════════════════════
 * 6. LA TAREA DIARIA
 * ════════════════════════════════════════════════════════════════════ */
console.log('\n═══ 6) Sin plantilla aprobada: no se manda nada y NO se marca ═══');
await limpiar();
delete (env as Record<string, unknown>).WHATSAPP_TEMPLATE_REENGANCHE;
{
  await canceladaHace(9, { nombre: 'Pilar Dorecia', telefono: '573001110001' });
  const dicho = await runWinBack();
  ok(/sin plantilla/.test(dicho), 'la tarea lo dice en voz alta', dicho);

  const despues = await paraReenganchar();
  ok(
    despues.length === 1,
    '⚠ GRAVE: y NO se marca, para que siga saliendo en el panel',
    `${despues.length}`,
  );
}

console.log('\n═══ 7) Con plantilla: sale el WhatsApp y se marca ═══');
await limpiar();
{
  (env as Record<string, unknown>).WHATSAPP_TEMPLATE_REENGANCHE = 'reenganche_cita';
  (env as Record<string, unknown>).WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
  (env as Record<string, unknown>).WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
  ponerWhatsappConfigurado(true);

  const aMeta: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, opciones: RequestInit) => {
    aMeta.push(JSON.parse(String(opciones.body)));
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.reeng.1' }] }), { status: 200 });
  }) as typeof fetch;

  await canceladaHace(9, {
    nombre: 'Pilar Valentín Dorecia',
    telefono: '573001110001',
    servicio: servicios.mesoterapia,
  });

  const dicho = await runWinBack();
  globalThis.fetch = original;

  ok(/enviados: 1\/1/.test(dicho), 'la tarea dice que salió uno', dicho);
  ok(aMeta.length === 1, 'y se mandó UN mensaje a Meta', String(aMeta.length));

  const carga = aMeta[0] as { type?: string; template?: { name?: string; components?: unknown[] } };
  ok(carga.type === 'template', 'como PLANTILLA, no como texto libre', String(carga.type));
  ok(carga.template?.name === 'reenganche_cita', 'con el nombre configurado', String(carga.template?.name));

  const huecos = JSON.stringify(carga.template?.components ?? []);
  ok(huecos.includes('Pilar'), 'con el nombre de pila dentro', huecos.slice(0, 90));
  ok(
    huecos.includes('Mesoterapia capilar'),
    '⚠ y con el TRATAMIENTO que tenía: es lo que hace que no parezca publicidad',
    huecos.slice(0, 120),
  );

  ok((await paraReenganchar()).length === 0, 'y queda marcada: no vuelve a salir');

  /* Y la conversación tiene la fila, para que el «sí» de después signifique algo. */
  const filas = await prisma.whatsappMessage.findMany({ where: { fromPhone: '573001110001' } });
  ok(filas.length === 1, 'queda escrito en la conversación', String(filas.length));
  ok(filas[0]?.kind === 'recordatorio', 'como mensaje nuestro, no del paciente', String(filas[0]?.kind));
  ok(
    String(filas[0]?.replyText).includes('Mesoterapia capilar'),
    'con el texto que se le mandó',
    String(filas[0]?.replyText).slice(0, 80),
  );
}

console.log('\n═══ 8) Si Meta lo rechaza, NO se marca: sigue en el panel ═══');
await limpiar();
await prisma.whatsappMessage.deleteMany({});
{
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { message: 'plantilla no aprobada' } }), {
      status: 400,
    })) as typeof fetch;

  await canceladaHace(9, { nombre: 'Pilar Dorecia', telefono: '573001110001' });
  const dicho = await runWinBack();
  globalThis.fetch = original;

  ok(/enviados: 0\/1/.test(dicho), 'la tarea dice que no salió', dicho);
  ok(
    (await paraReenganchar()).length === 1,
    '⚠ GRAVE: y sigue en la lista. Marcarlo lo haría desaparecer de los DOS sitios',
  );
}

/* ════════════════════════════════════════════════════════════════════
 * 9. LA PANTALLA DEL PANEL
 * ════════════════════════════════════════════════════════════════════ */
console.log('\n═══ 9) La lista del panel ═══');
await limpiar();
{
  await canceladaHace(9, {
    nombre: 'Pilar Valentín Dorecia',
    telefono: '573001110001',
    servicio: servicios.mesoterapia,
  });
  /* Y uno del bot, de los que Meta manda sin teléfono. */
  await canceladaHace(9, { nombre: 'Deimar', telefono: 'CO.1349000111222' });

  const r = await listar(
    new NextRequest('http://x/api/appointments/reenganche', {
      headers: { authorization: `Bearer ${TOKEN}` },
    }) as never,
    {} as never,
  );
  const d = (await r.json()) as {
    automatico: boolean;
    dias: number;
    items: Array<{ nombre: string; telefono: string; esNumeroDeVerdad: boolean; mensaje: string }>;
  };

  ok(d.items.length === 2, 'salen los dos', String(d.items.length));
  ok(d.dias === 7, 'y dice a cuántos días se avisa', String(d.dias));

  const pilar = d.items.find((i) => i.nombre.startsWith('Pilar'));
  ok(pilar?.esNumeroDeVerdad === true, 'el teléfono de verdad se marca como tal');
  ok(
    pilar?.mensaje === buildWinBackText({ contactName: 'Pilar Valentín Dorecia', serviceName: 'Mesoterapia capilar' }),
    'y el texto es EL MISMO que mandaría el sistema, no uno escrito en la pantalla',
    String(pilar?.mensaje),
  );

  const deimar = d.items.find((i) => i.nombre === 'Deimar');
  ok(
    deimar?.esNumeroDeVerdad === false,
    '⚠ el identificador de Meta NO se ofrece como teléfono: un wa.me con eso dice que no existe',
    String(deimar?.telefono),
  );
}

console.log('\n═══ 10) «Ya le escribí» lo saca de la lista y del envío automático ═══');
{
  const r = await marcar(
    new NextRequest('http://x/api/appointments/reenganche', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ telefono: '573001110001' }),
    }) as never,
    {} as never,
  );
  ok(r.status === 200, 'la ruta contesta bien', String(r.status));

  const quedan = await paraReenganchar();
  ok(quedan.length === 1 && quedan[0].nombre === 'Deimar', 'se fue de la lista', JSON.stringify(quedan.map((q) => q.nombre)));

  /*
   * Y LA MISMA MARCA que usa el envío automático. Si fueran distintas, a quien
   * recepción acaba de llamar le llegaría además el WhatsApp del sistema.
   */
  (env as Record<string, unknown>).WHATSAPP_TEMPLATE_REENGANCHE = 'reenganche_cita';
  const original = globalThis.fetch;
  let mandados = 0;
  globalThis.fetch = (async () => {
    mandados += 1;
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.x' }] }), { status: 200 });
  }) as typeof fetch;
  await runWinBack();
  globalThis.fetch = original;
  ok(
    mandados === 1,
    '⚠ GRAVE: la tarea solo le escribe al que queda, no al que ya llamaron',
    `mandados: ${mandados}`,
  );
}

/* ════════════════════════════════════════════════════════════════════
 * 11. CANCELAR Y REAGENDAR ESCRIBEN LA FECHA BIEN
 * ════════════════════════════════════════════════════════════════════ */
console.log('\n═══ 11) La fecha de cancelación la escribe quien cancela ═══');
await limpiar();
{
  const futura = new Date(Date.now() + 5 * UN_DIA);
  const cita = await prisma.appointment.create({
    data: {
      serviceId: servicios.valoracion.id,
      contactName: 'Quien Cancela',
      contactPhone: '573001110007',
      startsAt: futura,
      endsAt: new Date(futura.getTime() + 30 * 60_000),
      status: 'PENDIENTE',
      manageToken: 'tok-cancelar-ahora',
      source: 'WEB',
    },
  });
  ok(cita.cancelledAt === null, 'una cita viva no tiene fecha de cancelación');

  await cancelByToken('tok-cancelar-ahora', 'ya no puedo');
  const cancelada = await prisma.appointment.findUnique({ where: { id: cita.id } });
  ok(cancelada?.cancelledAt !== null, 'al cancelarla se apunta cuándo fue');
  ok(
    Math.abs((cancelada?.cancelledAt?.getTime() ?? 0) - Date.now()) < 60_000,
    'y es AHORA, no el `updatedAt` de cualquier cambio posterior',
  );

  /*
   * Y moverla la devuelve a la vida: la fecha de cancelación deja de valer. El
   * día se busca —un laborable a las diez— en vez de ponerle «dentro de nueve
   * días»: nueve días cae en domingo una vez por semana y la prueba fallaba
   * sola ese día por el horario del centro, que no es lo que mide.
   */
  const unLaborableALasDiez = (() => {
    for (let i = 1; i < 14; i += 1) {
      const d = new Date(Date.now() + i * UN_DIA);
      const diaSemana = Number(
        new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', weekday: 'short' })
          .format(d)
          .replace(/Mon|Tue|Wed|Thu|Fri/, '1')
          .replace(/Sat|Sun/, '0'),
      );
      if (diaSemana === 1) {
        const clave = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(d);
        return new Date(`${clave}T10:00:00-05:00`);
      }
    }
    throw new Error('sin laborables');
  })();
  await reschedule(cita.id, unLaborableALasDiez, { desdeElPanel: true });
  const movida = await prisma.appointment.findUnique({ where: { id: cita.id } });
  ok(
    movida?.cancelledAt === null,
    '⚠ GRAVE: al reagendarla se borra, o se le preguntaría si quiere reagendar lo que acaba de reagendar',
    String(movida?.cancelledAt),
  );
}

await limpiar();
await prisma.whatsappMessage.deleteMany({});
console.log(`\n${'='.repeat(70)}`);
console.log(malos === 0 ? `══ ${total} aserciones, 0 FALLOS ══` : `══ ${total} aserciones, ${malos} FALLOS ══`);
for (const f of fallos) console.log('  ·', f);
await prisma.$disconnect();
process.exitCode = malos ? 1 : 0;
