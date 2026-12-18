import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { avisosDe, marcarVistos } from '../src/server/services/avisos.ts';
import {
  cancelByToken,
  confirmByToken,
  createBooking,
} from '../src/server/modules/appointments/appointments.service.ts';
import {
  parseZonedDateTime,
  toZonedDateKey,
} from '../src/server/lib/datetime.ts';

/**
 * Las citas en la campana, y los tres WhatsApp al centro que ya no se mandan.
 *
 * Lo que fallaba antes: cada reserva, cada confirmación y cada cancelación
 * intentaba mandar un texto libre al número del propio centro. Meta lo rechaza
 * —solo deja texto libre dentro de las 24 h desde que ESE número te escribió— y
 * el envío iba con `.catch()`, así que no se enteraba nadie. Aquí se comprueba
 * que ese envío ya no sale, que el del PACIENTE sí sigue saliendo, y que lo que
 * lo sustituye (el aviso del panel) cubre de verdad los tres casos.
 *
 * Y lo que más importa: que los avisos del inventario, que ya funcionaban,
 * salgan EXACTAMENTE igual que antes de que existieran los de citas.
 */

let malos = 0;
const fallos: string[] = [];
let total = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) {
    malos += 1;
    fallos.push(texto + (extra ? ` — ${extra}` : ''));
  }
}

const USUARIO = 'u-avisos-citas';
const ZONA = 'America/Bogota';
const HORA = 60 * 60 * 1000;
const DIA = 24 * HORA;

/* ── Limpieza y datos base ──────────────────────────────────────────── */

await prisma.appointment.deleteMany({});
await prisma.setting.deleteMany({ where: { key: `avisos_vistos:${USUARIO}` } });

const servicio = await prisma.service.findFirst({ where: { active: true } });
if (!servicio) {
  console.log('No hay ningún tratamiento activo en la base de prueba.');
  process.exit(1);
}

const ahora = new Date();

/** Fija `updatedAt` a mano: Prisma lo gestiona él y no deja escribirlo. */
async function fecharCambio(id: string, cuando: Date) {
  const sello = cuando.toISOString().slice(0, 23).replace('T', ' ');
  await prisma.$executeRawUnsafe(
    `UPDATE appointments SET "updatedAt" = '${sello}' WHERE id = '${id}'`,
  );
}

let contador = 0;
async function crearCita(datos: {
  nombre: string;
  startsAt: Date;
  status: 'PENDIENTE' | 'CONFIRMADA' | 'CANCELADA' | 'COMPLETADA' | 'NO_ASISTIO';
  source?: 'WEB' | 'WHATSAPP';
  cambiada?: Date;
}) {
  contador += 1;
  const cita = await prisma.appointment.create({
    data: {
      serviceId: servicio.id,
      contactName: datos.nombre,
      contactPhone: '573001112233',
      startsAt: datos.startsAt,
      endsAt: new Date(datos.startsAt.getTime() + servicio.durationMin * 60_000),
      manageToken: `tok-avisos-${contador}`,
      status: datos.status,
      source: datos.source ?? 'WEB',
    },
  });
  if (datos.cambiada) await fecharCambio(cita.id, datos.cambiada);
  return cita;
}

/** La fecha de mañana a las 10:00 de Pasto, sin que la zona del servidor opine. */
function aLas(diasDesdeHoy: number, hora: string) {
  const clave = toZonedDateKey(new Date(ahora.getTime() + diasDesdeHoy * DIA), ZONA);
  return parseZonedDateTime(clave, hora, ZONA);
}

/* ── 1. La base: solo inventario, como antes ────────────────────────── */

console.log('\n─── 1. Antes de tocar nada: la campana del inventario ───');
// Un producto agotado propio: en una base vacía (la de GitHub) no hay inventario.
await prisma.product.upsert({
  where: { id: 'avisos_citas_agotado' },
  update: { active: true, minStock: 5 },
  create: { id: 'avisos_citas_agotado', name: 'PRODUCTO AGOTADO PRUEBA', active: true, minStock: 5, unit: 'unidad' },
});
const base = await avisosDe(USUARIO);
const inventarioBase = base.items.filter((a) => a.id.startsWith('inventario-'));
const retratoInventario = JSON.stringify(inventarioBase);

ok(inventarioBase.length > 0, 'hay avisos de inventario con los que comparar', `(${inventarioBase.length})`);
ok(
  base.items.length === inventarioBase.length,
  'sin citas en la base, la campana solo trae inventario',
  base.items.map((a) => a.id).join(', '),
);
ok(
  inventarioBase.every((a) => a.href === '/admin/inventario'),
  'y todos siguen apuntando a /admin/inventario',
);
ok(base.sinLeer > 0, 'el contador cuenta lo del inventario', String(base.sinLeer));

/* ── 2. Las citas que tienen que aparecer, y las que no ─────────────── */

console.log('\n─── 2. Qué entra en los avisos de citas y qué no ───');

const manana = await crearCita({ nombre: 'Pilar Mañana', startsAt: aLas(1, '10:00'), status: 'PENDIENTE' });
const lejana = await crearCita({
  nombre: 'Berta Lejano',
  startsAt: aLas(20, '10:00'),
  status: 'PENDIENTE',
  source: 'WHATSAPP',
});
const pasada = await crearCita({ nombre: 'Caro Pasada', startsAt: aLas(-1, '10:00'), status: 'PENDIENTE' });
const confirmada = await crearCita({ nombre: 'Abigail Confirmada', startsAt: aLas(1, '11:00'), status: 'CONFIRMADA' });
const completada = await crearCita({ nombre: 'Gertrudis Completada', startsAt: aLas(2, '11:00'), status: 'COMPLETADA' });
const canceladaHoy = await crearCita({
  nombre: 'Petronila Cancelado',
  startsAt: aLas(1, '16:00'),
  status: 'CANCELADA',
  cambiada: new Date(ahora.getTime() - 3 * HORA),
});
const canceladaVieja = await crearCita({
  nombre: 'Bonifacio Vieja',
  startsAt: aLas(-5, '16:00'),
  status: 'CANCELADA',
  cambiada: new Date(ahora.getTime() - 7 * DIA),
});

const conCitas = await avisosDe(USUARIO);
const porId = new Map(conCitas.items.map((a) => [a.id, a]));
const todasLasClaves = conCitas.items.flatMap((a) => a.claves);

const ya = porId.get('citas-sin-confirmar-ya');
const luego = porId.get('citas-sin-confirmar');
const canceladas = porId.get('citas-canceladas');

ok(Boolean(ya), 'aparece el aviso de las citas sin confirmar de las próximas 48 h');
ok(ya?.claves.includes(`cita-ya:${manana.id}`), 'una PENDIENTE de mañana está dentro', JSON.stringify(ya?.claves));
ok(ya?.claves.length === 1, 'y solo esa', String(ya?.claves.length));
ok(ya?.gravedad === 'alta', 'va en ALTA: si nadie llama hoy, mañana se pierde la hora', String(ya?.gravedad));
ok(ya?.detalle.includes('Pilar Mañana') === true, 'el detalle dice de quién es', ya?.detalle);
ok(ya?.detalle.includes('mañana') === true, 'y dice «mañana», no una fecha que haya que comparar', ya?.detalle);
ok(ya?.href === '/admin/citas?estado=PENDIENTE', 'y lleva a la agenda filtrada', ya?.href);

ok(Boolean(luego), 'aparece el aviso de las que están más adelante');
ok(luego?.claves.includes(`cita-pendiente:${lejana.id}`), 'la PENDIENTE de dentro de 20 días está ahí');
ok(luego?.gravedad === 'media', 'esa va en MEDIA: no necesita a nadie hoy', String(luego?.gravedad));
ok(
  luego?.claves.length === 1 && !luego.claves.includes(`cita-pendiente:${manana.id}`),
  'y la de mañana NO se repite en las dos listas',
  JSON.stringify(luego?.claves),
);
ok(
  luego?.detalle.includes('Berta Lejano') === true,
  'una cita que agendó el bot de WhatsApp sale igual que las de la web',
  luego?.detalle,
);

ok(
  !todasLasClaves.some((c) => c.includes(pasada.id)),
  'una PENDIENTE que YA PASÓ no aparece en ningún aviso',
);
ok(
  !todasLasClaves.some((c) => c.includes(confirmada.id)),
  'una CONFIRMADA no aparece: confirmar es justo lo que apaga el aviso',
);
ok(
  !todasLasClaves.some((c) => c.includes(completada.id)),
  'una COMPLETADA tampoco aparece',
);

ok(Boolean(canceladas), 'aparece el aviso de las canceladas');
ok(
  canceladas?.claves.includes(`cita-cancelada:${canceladaHoy.id}`),
  'una cancelada hace 3 h está dentro',
  JSON.stringify(canceladas?.claves),
);
ok(
  !todasLasClaves.includes(`cita-cancelada:${canceladaVieja.id}`),
  'una cancelada hace una semana ya no: el hueco no se puede aprovechar',
);
ok(canceladas?.claves.length === 1, 'y solo esa', String(canceladas?.claves.length));
ok(canceladas?.gravedad === 'media', 'una cancelación es una oportunidad, no un rojo', String(canceladas?.gravedad));
ok(
  canceladas?.href === '/admin/citas?estado=CANCELADA&periodo=todas',
  'y lleva al tramo «todas», porque el hueco puede ser de ayer',
  canceladas?.href,
);
ok(
  canceladas?.detalle.includes('Petronila Cancelado') === true && canceladas?.detalle.includes('era ') === true,
  'el detalle dice quién canceló y qué hora quedó libre',
  canceladas?.detalle,
);

/* ── 3. El inventario, intacto ──────────────────────────────────────── */

console.log('\n─── 3. Lo que ya funcionaba sigue igual ───');
const inventarioAhora = conCitas.items.filter((a) => a.id.startsWith('inventario-'));
ok(
  JSON.stringify(inventarioAhora) === retratoInventario,
  'los avisos de inventario salen idénticos a antes (mismo id, texto, claves y contador)',
);
ok(
  conCitas.total === base.total + 3,
  'el total solo sube con las tres citas que había que avisar',
  `${base.total} → ${conCitas.total}`,
);
ok(
  conCitas.sinLeer === base.sinLeer + 3,
  'y lo mismo el contador de la campana',
  `${base.sinLeer} → ${conCitas.sinLeer}`,
);
const orden = conCitas.items.map((a) => a.id);
ok(
  orden.indexOf('citas-sin-confirmar-ya') < orden.indexOf('inventario-bajos') ||
    !orden.includes('inventario-bajos'),
  'lo urgente de la agenda va antes de lo que se mira sin correr',
  orden.join(' > '),
);

/* ── 4. Marcar como visto ───────────────────────────────────────────── */

console.log('\n─── 4. Marcar visto, y que no vuelva ───');

const soloCitas = conCitas.items
  .filter((a) => a.id.startsWith('citas-'))
  .flatMap((a) => a.claves);
const trasMarcarCitas = await marcarVistos(USUARIO, soloCitas);

ok(
  trasMarcarCitas.items.filter((a) => a.id.startsWith('citas-')).every((a) => a.nuevos === 0),
  'marcando solo las citas, las citas quedan en cero',
);
ok(
  trasMarcarCitas.items.filter((a) => a.id.startsWith('inventario-')).every((a) => a.nuevos > 0),
  'y el inventario sigue sin leer: marcar un aviso no marca los demás',
);
ok(
  trasMarcarCitas.total === conCitas.total,
  'lo que sigue pendiente no desaparece de la lista',
  `${trasMarcarCitas.total}`,
);

const releida = await avisosDe(USUARIO);
ok(
  releida.items.filter((a) => a.id.startsWith('citas-')).every((a) => a.nuevos === 0),
  'y al volver a preguntar siguen vistas: no reaparecen solas',
);

const todoMarcado = await marcarVistos(USUARIO);
ok(todoMarcado.sinLeer === 0, 'marcándolo todo, la campana se calla del todo', String(todoMarcado.sinLeer));
ok(todoMarcado.total > 0, 'pero lo pendiente sigue ahí para quien vaya a mirar', String(todoMarcado.total));

/* ── 5. Cruzar la frontera de las 48 h vuelve a avisar ──────────────── */

console.log('\n─── 5. Una cita lejana que se vuelve urgente ───');
{
  const antes = await avisosDe(USUARIO);
  const avisoLejano = antes.items.find((a) => a.id === 'citas-sin-confirmar');
  ok(avisoLejano?.nuevos === 0, 'la cita de dentro de 20 días está marcada como vista');

  // Se acerca: pasa a estar dentro de las próximas horas.
  await prisma.appointment.update({
    where: { id: lejana.id },
    data: { startsAt: aLas(1, '09:00'), endsAt: aLas(1, '09:30') },
  });

  const despues = await avisosDe(USUARIO);
  const urgentes = despues.items.find((a) => a.id === 'citas-sin-confirmar-ya');
  ok(
    urgentes?.claves.includes(`cita-ya:${lejana.id}`) === true,
    'al entrar en las 48 h salta al aviso rojo',
    JSON.stringify(urgentes?.claves),
  );
  ok(
    urgentes?.nuevos === 1,
    'y cuenta como NUEVA aunque se hubiera visto antes: ahora sí corre prisa',
    String(urgentes?.nuevos),
  );
  ok(
    !despues.items.some((a) => a.id === 'citas-sin-confirmar'),
    'y ya no está en el aviso de las lejanas',
  );
}

/* ── 6. Los tres WhatsApp al número del centro ──────────────────────── */

console.log('\n─── 6. Nada se le manda al número del centro ───');

env.WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.WHATSAPP_API_VERSION = 'v26.0';
ponerWhatsappConfigurado(true);

const aMeta: Array<{ url: string; cuerpo: Record<string, unknown> }> = [];
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  if (u.includes('graph.facebook.com')) {
    aMeta.push({ url: u, cuerpo: JSON.parse(String(init?.body ?? '{}')) });
  }
  return new Response(JSON.stringify({ messages: [{ id: 'wamid.PRUEBA' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}) as typeof fetch;

/** Un hueco libre en horario de atención: día de semana, 10:00 de Pasto. */
function huecoLaborable(desplazamiento: number, hora: string) {
  for (let salto = 2; salto < 12; salto += 1) {
    const clave = toZonedDateKey(new Date(ahora.getTime() + (salto + desplazamiento) * DIA), ZONA);
    const dia = new Date(`${clave}T12:00:00Z`).getUTCDay();
    if (dia >= 1 && dia <= 5) return parseZonedDateTime(clave, hora, ZONA);
  }
  throw new Error('sin día laborable');
}

const destinoDelCentro = env.CLINIC_WHATSAPP;

// ── 6.a createBooking ──
aMeta.length = 0;
const reserva = await createBooking({
  serviceId: servicio.id,
  contactName: 'Portilla Nueva',
  contactPhone: '573009998877',
  startsAt: huecoLaborable(0, '10:00'),
  desdeElPanel: true,
  // Lo sigue mandando el bot y ya no hace nada: no puede resucitar el envío.
  origenTexto: 'el bot de WhatsApp',
});

const aPaciente = aMeta.filter((e) => e.cuerpo.to === '573009998877');
ok(aMeta.length === 1, 'createBooking hace UNA sola llamada a Meta', String(aMeta.length));
ok(aPaciente.length === 1, 'y es la del PACIENTE: eso no se toca', JSON.stringify(aMeta.map((e) => e.cuerpo.to)));
ok(
  !aMeta.some((e) => e.cuerpo.to === destinoDelCentro),
  'ninguna va al número del centro',
  destinoDelCentro,
);
ok(reserva.whatsappSent, 'y el paciente queda avisado de verdad');
ok(reserva.appointment.status === 'PENDIENTE', 'la reserva entra PENDIENTE', reserva.appointment.status);

const trasReservar = await avisosDe(USUARIO);
const avisoNuevo = trasReservar.items.find(
  (a) => a.id === 'citas-sin-confirmar' || a.id === 'citas-sin-confirmar-ya',
);
ok(
  trasReservar.items.some((a) => a.claves.some((c) => c.endsWith(reserva.appointment.id))),
  'y en vez del WhatsApp al centro, la reserva sale en la campana',
  avisoNuevo?.titulo,
);
ok(
  trasReservar.sinLeer >= 1,
  'con el contador subido, que es lo que ve recepción',
  String(trasReservar.sinLeer),
);

// ── 6.b confirmByToken ──
aMeta.length = 0;
const confirmadaToken = await confirmByToken(reserva.appointment.manageToken);
ok(aMeta.length === 0, 'confirmByToken NO llama a Meta ni una vez', String(aMeta.length));
ok(confirmadaToken.status === 'CONFIRMADA', 'pero la cita sí queda confirmada', confirmadaToken.status);

const trasConfirmar = await avisosDe(USUARIO);
ok(
  !trasConfirmar.items.some((a) => a.claves.some((c) => c.endsWith(reserva.appointment.id))),
  'y el aviso se apaga solo al confirmar',
);

// ── 6.c cancelByToken ──
aMeta.length = 0;
const segunda = await createBooking({
  serviceId: servicio.id,
  contactName: 'Pía Cancela',
  contactPhone: '573007776655',
  startsAt: huecoLaborable(1, '10:00'),
  desdeElPanel: true,
});
const llamadasDeLaSegunda = aMeta.length;
aMeta.length = 0;

const anulada = await cancelByToken(segunda.appointment.manageToken, 'Le salió un viaje');
ok(llamadasDeLaSegunda === 1, 'la segunda reserva también avisa solo al paciente', String(llamadasDeLaSegunda));
ok(aMeta.length === 0, 'cancelByToken NO llama a Meta ni una vez', String(aMeta.length));
ok(anulada.status === 'CANCELADA', 'la cita queda cancelada', anulada.status);
ok(
  anulada.message?.includes('Le salió un viaje') === true,
  'y el motivo no se pierde: queda escrito en la nota de la cita',
  String(anulada.message),
);

const trasCancelar = await avisosDe(USUARIO);
const avisoCancel = trasCancelar.items.find((a) => a.id === 'citas-canceladas');
ok(
  avisoCancel?.claves.includes(`cita-cancelada:${anulada.id}`) === true,
  'la cancelación aparece en la campana, que es lo que sustituye al WhatsApp',
  JSON.stringify(avisoCancel?.claves),
);
ok(avisoCancel?.nuevos === 1, 'y cuenta como nueva', String(avisoCancel?.nuevos));

// ── 6.d El inventario, otra vez ──
console.log('\n─── 7. Y el inventario, después de todo esto ───');
const inventarioFinal = trasCancelar.items.filter((a) => a.id.startsWith('inventario-'));
ok(
  inventarioFinal.map((a) => a.id).join(',') === inventarioBase.map((a) => a.id).join(','),
  'los mismos avisos de inventario, en el mismo orden',
  inventarioFinal.map((a) => a.id).join(','),
);
ok(
  inventarioFinal.every(
    (a, i) =>
      a.titulo === inventarioBase[i]?.titulo &&
      a.detalle === inventarioBase[i]?.detalle &&
      a.gravedad === inventarioBase[i]?.gravedad &&
      JSON.stringify(a.claves) === JSON.stringify(inventarioBase[i]?.claves),
  ),
  'con el mismo título, el mismo detalle, la misma gravedad y las mismas claves',
);

ponerWhatsappConfigurado(false);

console.log('\n════════════════════════════════');
console.log(`${total - malos}/${total} aserciones`);
if (malos) {
  console.log(`${malos} FALLOS`);
  for (const f of fallos) console.log(' ·', f);
} else {
  console.log('TODO BIEN');
}
await prisma.$disconnect();
process.exit(malos ? 1 : 0);
