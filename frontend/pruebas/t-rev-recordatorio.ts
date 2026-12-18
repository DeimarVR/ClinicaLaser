/**
 * REVISIÓN ADVERSARIAL: la fila del recordatorio en la conversación.
 *
 * ¿Rompe la ventana de 24 h de Meta? ¿Rompe la bandeja? ¿Duplica filas?
 * ¿Qué pasa con WHATSAPP_PHONE_NUMBER_ID vacío?
 */
import { env } from './dobles/env.ts';
import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import { registrarRecordatorio } from '@/server/modules/whatsapp/salidaDelPanel';
import {
  destinoDeConversacion,
  calcularVentana,
  esDelPanel,
  esNuestra,
  CLASE_DEL_RECORDATORIO,
} from '@/lib/conversacionWhatsapp';
import { conversacionDe } from '@/server/modules/bot/whatsapp';
import { enlazarCitaConLaConversacion } from '@/server/modules/whatsapp/citaDeLaConversacion';

let malos = 0;
let total = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : ' FALLA', texto, extra ? `\n        ${extra}` : '');
  if (!cond) {
    malos += 1;
    fallos.push(texto);
  }
}

const servicios = await sembrar();
const WA = '573001112233';

async function citaDeMañana(fono = WA) {
  const inicia = new Date(Date.now() + 22 * 60 * 60_000);
  return prisma.appointment.create({
    data: {
      serviceId: servicios.valoracion.id,
      contactName: 'Dorado Baluna',
      contactPhone: fono,
      startsAt: inicia,
      endsAt: new Date(inicia.getTime() + 30 * 60_000),
      status: 'PENDIENTE',
      manageToken: `tok-${Math.random().toString(36).slice(2, 14)}`,
      source: 'WHATSAPP',
    },
  });
}

/* ================================================================== *
 * 0. `esNuestra` existe… ¿lo usa alguien?
 * ================================================================== */
console.log('\n=== 0. esNuestra() vs esDelPanel() sobre la clase del recordatorio ===');
console.log('    esDelPanel("recordatorio") =', esDelPanel(CLASE_DEL_RECORDATORIO));
console.log('    esNuestra("recordatorio")  =', esNuestra(CLASE_DEL_RECORDATORIO));

/* ================================================================== *
 * 1. LA VENTANA DE 24 h SE REABRE CON NUESTRO PROPIO RECORDATORIO.
 * ================================================================== */
console.log('\n=== 1. la ventana de Meta, calculada desde nuestro recordatorio ===');
await prisma.whatsappMessage.deleteMany({});
await prisma.appointment.deleteMany({});
{
  const haceTresDias = new Date(Date.now() - 3 * 24 * 60 * 60_000);
  // El paciente escribió hace tres días y nadie más. La ventana está CERRADA.
  await prisma.whatsappMessage.create({
    data: {
      wamid: 'wamid.entrante.1',
      fromPhone: WA,
      fromUserId: null,
      toPhoneId: '1234567890',
      kind: 'text',
      body: 'buenas, quiero una cita',
      sentAt: haceTresDias,
      handledAt: haceTresDias,
      needsHuman: false,
      raw: {},
    },
  });

  const filasAntes = await prisma.whatsappMessage.findMany({
    where: { fromPhone: WA },
    select: { kind: true, fromUserId: true, toPhoneId: true, sentAt: true },
  });
  const antes = destinoDeConversacion(WA, filasAntes);
  const ventanaAntes = calcularVentana(antes.ultimoDelPacienteEn as Date);
  console.log('    antes del recordatorio → ventana abierta:', ventanaAntes.abierta);
  ok(!ventanaAntes.abierta, '1a: sin recordatorio, la ventana está cerrada (correcto)');

  // Ahora sale el recordatorio de la cita de mañana y se anota la fila.
  const cita = await citaDeMañana();
  const guardado = await registrarRecordatorio({
    telefono: WA,
    toPhoneId: '1234567890',
    texto: 'Dorado, le recordamos su cita de Valoración capilar mañana a las 3:00 p. m.',
    messageId: 'wamid.recordatorio.1',
    citaId: cita.id,
    ahora: new Date(),
  });
  console.log('    fila del recordatorio guardada:', guardado);

  const filasDespues = await prisma.whatsappMessage.findMany({
    where: { fromPhone: WA },
    select: { kind: true, fromUserId: true, toPhoneId: true, sentAt: true },
  });
  const despues = destinoDeConversacion(WA, filasDespues);
  const ventanaDespues = calcularVentana(despues.ultimoDelPacienteEn as Date);
  console.log('    después del recordatorio:');
  console.log('      ultimoDelPacienteEn =', despues.ultimoDelPacienteEn);
  console.log('      ventana abierta     =', ventanaDespues.abierta);
  console.log('      cierra en           =', ventanaDespues.cierraEn);
  ok(
    !ventanaDespues.abierta,
    '1b: nuestro recordatorio NO reabre la ventana de 24 h de Meta',
    'destinoDeConversacion()/destinoDe() filtran con esDelPanel(), que no conoce la clase ' +
      '«recordatorio»: la fila cuenta como un mensaje DEL PACIENTE y el panel ofrece texto ' +
      'libre que Meta va a rechazar',
  );
}

/* ================================================================== *
 * 2. ¿EL BOT SÍ VE EL RECORDATORIO EN EL HISTORIAL? (lo que se buscaba)
 * ================================================================== */
console.log('\n=== 2. el bot lee el recordatorio como turno suyo ===');
{
  const { turnos } = await conversacionDe(WA, new Date(Date.now() + 1000));
  console.log('    turnos:', JSON.stringify(turnos));
  ok(
    turnos.some((t) => t.de === 'bot' && /recordamos su cita/i.test(t.texto)),
    '2a: el recordatorio aparece como turno del bot (esto SÍ funciona)',
  );
}

/* ================================================================== *
 * 3. enlazarCitaConLaConversacion PISA la fila del recordatorio.
 * ================================================================== */
console.log('\n=== 3. una cita nueva reescribe a qué cita apuntaba el recordatorio ===');
{
  const otra = await citaDeMañana();
  const enlazo = await enlazarCitaConLaConversacion(WA, otra.id);
  console.log('    enlazarCitaConLaConversacion →', enlazo);
  const fila = await prisma.whatsappMessage.findFirst({
    where: { fromPhone: WA, kind: CLASE_DEL_RECORDATORIO },
    select: { appointmentId: true, replyText: true },
  });
  console.log('    la fila del recordatorio apunta ahora a:', fila?.appointmentId === otra.id ? 'LA CITA NUEVA' : 'la suya');
  ok(
    fila?.appointmentId !== otra.id,
    '3a: la fila del recordatorio conserva SU cita',
    'se marca «la última fila ENTRANTE» con esDelPanel(), y el recordatorio pasa por entrante: ' +
      'el mensaje que anunció la cita A queda diciendo que anunció la cita B',
  );
}

/* ================================================================== *
 * 4. ¿DUPLICA FILAS? dos pasadas de la tarea, wamid distinto.
 * ================================================================== */
console.log('\n=== 4. duplicados ===');
await prisma.whatsappMessage.deleteMany({});
{
  const cita = await citaDeMañana();
  const a = new Date();
  // Mismo wamid de Meta: la segunda choca y no entra.
  const r1 = await registrarRecordatorio({ telefono: WA, toPhoneId: '1', texto: 'x', messageId: 'wamid.rep', citaId: cita.id, ahora: a });
  const r2 = await registrarRecordatorio({ telefono: WA, toPhoneId: '1', texto: 'x', messageId: 'wamid.rep', citaId: cita.id, ahora: a });
  const n1 = await prisma.whatsappMessage.count({ where: { fromPhone: WA } });
  console.log(`    con el mismo wamid: guardado1=${r1} guardado2=${r2} filas=${n1}`);
  ok(n1 === 1, '4a: el wamid de Meta impide la fila repetida');

  // Sin wamid (Meta no lo devolvió, o el envío se omitió): el respaldo lleva
  // el instante, así que dos pasadas en milisegundos distintos sí duplican.
  await prisma.whatsappMessage.deleteMany({});
  await registrarRecordatorio({ telefono: WA, toPhoneId: '1', texto: 'x', messageId: null, citaId: cita.id, ahora: new Date(Date.now()) });
  await registrarRecordatorio({ telefono: WA, toPhoneId: '1', texto: 'x', messageId: null, citaId: cita.id, ahora: new Date(Date.now() + 1) });
  const n2 = await prisma.whatsappMessage.count({ where: { fromPhone: WA } });
  console.log('    sin wamid, dos instantes distintos → filas =', n2);
  ok(
    n2 === 1,
    '4b: sin wamid tampoco se duplica',
    'el respaldo es `recordatorio.<ms>.<citaId>`: con el milisegundo dentro, dos pasadas de ' +
      'la tarea (Vercel avisa de que puede dispararse dos veces) dejan DOS filas de la misma cita',
  );
}

/* ================================================================== *
 * 5. WHATSAPP_PHONE_NUMBER_ID VACÍO.
 * ================================================================== */
console.log('\n=== 5. toPhoneId vacío (WHATSAPP_PHONE_NUMBER_ID sin poner) ===');
/*
 * ARREGLADO: `registrarRecordatorio` cae al de la configuración cuando quien
 * llama manda uno vacío, así que la conversación nunca se queda sin un número
 * por el que contestar. Aquí se pone el de la configuración a mano, que es lo
 * que hay en producción, para que el respaldo tenga de dónde tirar.
 */
(env as Record<string, unknown>).WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
await prisma.whatsappMessage.deleteMany({});
{
  const cita = await citaDeMañana();
  const guardado = await registrarRecordatorio({
    telefono: WA,
    toPhoneId: '', // env.WHATSAPP_PHONE_NUMBER_ID ?? ''
    texto: 'Dorado, le recordamos su cita de mañana.',
    messageId: 'wamid.sin.id',
    citaId: cita.id,
    ahora: new Date(),
  });
  console.log('    guardado:', guardado);
  const filas = await prisma.whatsappMessage.findMany({
    where: { fromPhone: WA },
    select: { kind: true, fromUserId: true, toPhoneId: true, sentAt: true },
  });
  console.log('    toPhoneId guardado:', JSON.stringify(filas.map((f) => f.toPhoneId)));
  const destino = destinoDeConversacion(WA, filas);
  console.log('    destinoDeConversacion().toPhoneId =', JSON.stringify(destino.toPhoneId));
  ok(
    guardado,
    '5a: con el id vacío la fila entra igual (no revienta la tarea)',
  );
  ok(
    destino.toPhoneId !== '',
    '5b: la conversación conserva un toPhoneId con el que contestar',
    'si la ÚNICA fila de la conversación es el recordatorio y el id estaba vacío, el panel ' +
      'firma la salida con toPhoneId="" y no hay por dónde contestar',
  );
}

/* ================================================================== *
 * 6. UNA CONVERSACIÓN QUE SOLO EXISTE PORQUE MANDAMOS EL RECORDATORIO.
 *    (el paciente dio el teléfono en la web y nunca escribió por WhatsApp)
 * ================================================================== */
console.log('\n=== 6. el recordatorio crea una conversación de la nada ===');
await prisma.whatsappMessage.deleteMany({});
{
  const OTRO = '573009998877';
  const cita = await citaDeMañana(OTRO);
  await registrarRecordatorio({
    telefono: OTRO,
    toPhoneId: '1234567890',
    texto: 'Le recordamos su cita de mañana.',
    messageId: 'wamid.nueva.conv',
    citaId: cita.id,
    ahora: new Date(),
  });
  const filas = await prisma.whatsappMessage.findMany({
    where: { fromPhone: OTRO },
    select: { kind: true, fromUserId: true, toPhoneId: true, sentAt: true },
  });
  const d = destinoDeConversacion(OTRO, filas);
  const v = calcularVentana(d.ultimoDelPacienteEn as Date);
  console.log('    filas:', filas.length, '| ultimoDelPacienteEn:', d.ultimoDelPacienteEn);
  console.log('    ventana abierta:', v.abierta, '→ el panel ofrecerá texto libre');
  ok(
    !v.abierta,
    '6a: una conversación que nació de nuestro recordatorio NO tiene ventana abierta',
    'el paciente JAMÁS escribió por WhatsApp y el panel dice que se puede escribir texto libre ' +
      'durante 24 h: Meta lo rechaza y recepción solo ve «no se envió»',
  );
}

console.log(`\n${'='.repeat(70)}`);
console.log(`total=${total}  fallos=${malos}`);
for (const f of fallos) console.log('  ·', f);
await prisma.$disconnect();
