import { createHmac } from 'node:crypto';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import {
  GET as verificar,
  POST as entrar,
} from '../src/app/api/whatsapp/webhook/route.ts';
import { conversacion } from '../src/server/modules/whatsapp/webhook.service.ts';
import { NextRequest } from 'next/server';

/**
 * El webhook, a través de la ruta DE VERDAD y contra la base de VERDAD.
 *
 * Nada de esto habla con Meta: se firman las cargas con el mismo secreto que
 * usa la ruta, que es exactamente lo que hace Meta del otro lado.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const SECRETO = 'secreto-de-la-app';

const firmar = (cuerpo: string, secreto = SECRETO) =>
  'sha256=' + createHmac('sha256', secreto).update(cuerpo, 'utf8').digest('hex');

const mandar = async (cuerpo: string, firma: string | null = firmar(cuerpo)) => {
  const r = await entrar(
    new NextRequest('https://clinilaser.vercel.app/api/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(firma ? { 'x-hub-signature-256': firma } : {}),
      },
      body: cuerpo,
    }) as never,
    {} as never,
  );
  return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
};

/** Una carga como las que manda Meta de verdad. */
function carga(mensaje: Record<string, unknown>, nombre = 'Dorado Baluna', de = '573001112233') {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '2058243428028906',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '573009100016', phone_number_id: '1344313322100989' },
              contacts: [{ profile: { name: nombre }, wa_id: de }],
              messages: [{ from: de, timestamp: '1760000000', ...mensaje }],
            },
          },
        ],
      },
    ],
  });
}

const limpiar = () => prisma.whatsappMessage.deleteMany({});
await limpiar();

// ═══ 1. La verificación inicial (GET) ═════════════════════════════════════
console.log('1) Verificación inicial');
{
  const pedir = (qs: string) =>
    verificar(
      new NextRequest(`https://clinilaser.vercel.app/api/whatsapp/webhook?${qs}`) as never,
      {} as never,
    );

  const bien = await pedir(
    'hub.mode=subscribe&hub.verify_token=contrasena-del-webhook&hub.challenge=1234567890',
  );
  ok(bien.status === 200, 'con la contraseña correcta responde 200', String(bien.status));
  const texto = await bien.text();
  ok(texto === '1234567890', 'y devuelve el reto TAL CUAL, sin JSON', `«${texto}»`);
  ok(
    (bien.headers.get('content-type') ?? '').includes('text/plain'),
    'como texto pelado',
    String(bien.headers.get('content-type')),
  );

  const mal = await pedir('hub.mode=subscribe&hub.verify_token=otra&hub.challenge=1234567890');
  ok(mal.status === 403, 'con la contraseña equivocada, 403', String(mal.status));

  const sinModo = await pedir('hub.verify_token=contrasena-del-webhook&hub.challenge=123');
  ok(sinModo.status === 403, 'y sin hub.mode tampoco pasa', String(sinModo.status));
}

// ═══ 2. Un mensaje de texto normal ════════════════════════════════════════
console.log('\n2) Un mensaje normal');
{
  const cuerpo = carga({ id: 'wamid.AAA1', type: 'text', text: { body: 'Hola, quiero una cita' } });
  const { estado, cuerpo: salida } = await mandar(cuerpo);
  ok(estado === 200, 'responde 200', String(estado));
  ok(salida.recibidos === 1, 'y dice que recibió uno', JSON.stringify(salida));

  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.AAA1' } });
  ok(fila?.body === 'Hola, quiero una cita', 'guarda el texto', String(fila?.body));
  ok(fila?.fromPhone === '573001112233', 'y de quién viene', String(fila?.fromPhone));
  ok(fila?.toPhoneId === '1344313322100989', 'y a cuál de nuestros números escribió');
  ok(fila?.profileName === 'Dorado Baluna', 'y el nombre del perfil');
  ok(fila?.kind === 'text', 'y el tipo');
  /*
   * El bot lo atiende EN EL ACTO, dentro del webhook, así que `handledAt` sale
   * sellado: esta aserción pedía lo contrario porque es de antes del bot. Lo
   * que importa ahora —y es lo que se mide— es que si el bot no pudo con el
   * mensaje, quede marcado para una persona. Aquí no hay modelo en el entorno
   * de prueba, así que escala, que es exactamente lo que tiene que hacer.
   */
  ok(fila?.handledAt !== null, 'el bot lo atiende en el acto y lo deja sellado');
  ok(fila?.needsHuman === true, 'y sin modelo escala: queda marcado para una persona');
  ok(
    fila?.humanHandledAt === null,
    'y nadie del centro lo ha tocado todavía: eso es «pendiente» de verdad',
  );
  ok(
    fila?.sentAt.getTime() === 1760000000 * 1000,
    'la hora de Meta (segundos, texto) queda en milisegundos',
    String(fila?.sentAt.toISOString()),
  );
  ok(
    (fila?.raw as Record<string, unknown>)?.id === 'wamid.AAA1',
    'y el JSON crudo queda entero para depurar',
  );
}

// ═══ 3. Lo repetido NO se duplica ═════════════════════════════════════════
console.log('\n3) Meta reenvía: el mismo mensaje dos veces');
{
  // Esto pasa de verdad cada vez que el webhook tarda o responde con error.
  const cuerpo = carga({ id: 'wamid.BBB1', type: 'text', text: { body: 'sí' } });
  const uno = await mandar(cuerpo);
  const dos = await mandar(cuerpo);

  ok(uno.cuerpo.recibidos === 1, 'la primera vez entra');
  ok(dos.estado === 200, 'la segunda también responde 200', String(dos.estado));
  ok(dos.cuerpo.recibidos === 0, 'pero NO entra de nuevo', JSON.stringify(dos.cuerpo));

  const cuantos = await prisma.whatsappMessage.count({ where: { wamid: 'wamid.BBB1' } });
  ok(cuantos === 1, 'y en la base hay UNA fila, no dos', String(cuantos));
}
{
  // Tres mensajes, uno ya visto: entran los dos nuevos y se descarta el viejo.
  const cuerpo = JSON.stringify({
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: '1344313322100989' },
              messages: [
                { id: 'wamid.BBB1', from: '573001112233', timestamp: '1760000000', type: 'text', text: { body: 'sí' } },
                { id: 'wamid.BBB2', from: '573001112233', timestamp: '1760000001', type: 'text', text: { body: 'a las 3' } },
                { id: 'wamid.BBB3', from: '573001112233', timestamp: '1760000002', type: 'text', text: { body: 'gracias' } },
              ],
            },
          },
        ],
      },
    ],
  });
  const { cuerpo: salida } = await mandar(cuerpo);
  ok(salida.recibidos === 2, 'de una tanda con uno repetido, entran los dos nuevos', JSON.stringify(salida));
}

// ═══ 4. La firma ══════════════════════════════════════════════════════════
console.log('\n4) La firma');
{
  const antes = await prisma.whatsappMessage.count();

  const cuerpo = carga({ id: 'wamid.CCC1', type: 'text', text: { body: 'no debería entrar' } });

  const sinFirma = await mandar(cuerpo, null);
  ok(sinFirma.estado === 200, 'sin firma responde 200 (reintentar no lo arregla)', String(sinFirma.estado));

  await mandar(cuerpo, firmar(cuerpo, 'otro-secreto'));
  await mandar(cuerpo, 'sha256=00');
  await mandar(cuerpo, 'esto-no-es-una-firma');
  await mandar(cuerpo, 'sha256=' + 'z'.repeat(64));

  // Mismo contenido, otro orden de claves: la firma es de los BYTES, no del
  // significado. Que esto falle es la prueba de que se firma el texto crudo.
  const reordenado = JSON.stringify({ b: 2, a: 1 });
  await mandar(reordenado, firmar(JSON.stringify({ a: 1, b: 2 })));

  const despues = await prisma.whatsappMessage.count();
  ok(despues === antes, 'ninguna firma inválida guardó nada', `${antes} → ${despues}`);
}
{
  const { estado } = await mandar('{esto no es json}');
  ok(estado === 200, 'un cuerpo que no es JSON se descarta sin reventar', String(estado));
}

// ═══ 5. Sin el secreto puesto, no se acepta nada ══════════════════════════
console.log('\n5) Sin WHATSAPP_APP_SECRET');
{
  const guardado = env.WHATSAPP_APP_SECRET;
  delete env.WHATSAPP_APP_SECRET;

  const antes = await prisma.whatsappMessage.count();
  const cuerpo = carga({ id: 'wamid.DDD1', type: 'text', text: { body: 'hola' } });
  const { estado } = await mandar(cuerpo, firmar(cuerpo, guardado));

  ok(estado === 503, 'responde 503 para que Meta reintente luego', String(estado));
  ok((await prisma.whatsappMessage.count()) === antes, 'y no guarda nada a ciegas');

  env.WHATSAPP_APP_SECRET = guardado;
}

// ═══ 6. Los acuses de entrega no son mensajes ═════════════════════════════
console.log('\n6) Acuses de entrega');
{
  const antes = await prisma.whatsappMessage.count();
  const cuerpo = JSON.stringify({
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: '1344313322100989' },
              statuses: [
                { id: 'wamid.EEE1', status: 'delivered', timestamp: '1760000000', recipient_id: '573001112233' },
                { id: 'wamid.EEE1', status: 'read', timestamp: '1760000005', recipient_id: '573001112233' },
              ],
            },
          },
        ],
      },
    ],
  });
  const { estado, cuerpo: salida } = await mandar(cuerpo);
  ok(estado === 200, 'responde 200', String(estado));
  ok(salida.recibidos === 0, 'y no cuenta ningún mensaje', JSON.stringify(salida));
  ok(
    (await prisma.whatsappMessage.count()) === antes,
    'los «entregado» y «leído» NO ensucian el buzón',
  );
}

// ═══ 7. El «sí» llega de cuatro formas ════════════════════════════════════
console.log('\n7) El texto, venga por donde venga');
{
  const casos: Array<[string, Record<string, unknown>, string]> = [
    ['botón de plantilla', { type: 'button', button: { text: 'Sí, confirmo', payload: 'ok' } }, 'Sí, confirmo'],
    [
      'botón interactivo',
      { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'Confirmar' } } },
      'Confirmar',
    ],
    [
      'opción de lista',
      { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'l1', title: '10:00 am' } } },
      '10:00 am',
    ],
    ['pie de foto', { type: 'image', image: { id: 'i1', caption: 'mira mi cuero cabelludo' } }, 'mira mi cuero cabelludo'],
  ];

  for (const [nombre, mensaje, esperado] of casos) {
    const wamid = `wamid.F-${nombre.replace(/\W/g, '')}`;
    await mandar(carga({ id: wamid, ...mensaje }));
    const fila = await prisma.whatsappMessage.findUnique({ where: { wamid } });
    ok(fila?.body === esperado, `${nombre} → «${esperado}»`, String(fila?.body));
  }
}
{
  // Un audio o un sticker no traen texto. Se guarda igual: el bot contestará
  // que no lo entiende, pero el mensaje queda y el panel lo puede ver.
  await mandar(carga({ id: 'wamid.GGG1', type: 'audio', audio: { id: 'a1' } }));
  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.GGG1' } });
  ok(fila !== null, 'un audio sin texto se guarda igual');
  ok(fila?.body === null, 'con el texto vacío');
  ok(fila?.kind === 'audio', 'y el tipo anotado, para saber qué llegó');
}
{
  // Un tipo que todavía no existe no puede tumbar la petición ni perderse.
  await mandar(carga({ id: 'wamid.GGG2', type: 'tipo_que_meta_inventara_manana', algo: { raro: true } }));
  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.GGG2' } });
  ok(fila?.kind === 'tipo_que_meta_inventara_manana', 'un tipo desconocido se guarda tal cual');
}

// ═══ 8. Lo que no se puede usar, se descarta sin perder el resto ══════════
console.log('\n8) Mensajes rotos');
{
  const cuerpo = JSON.stringify({
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: '1344313322100989' },
              messages: [
                { from: '573001112233', timestamp: '1760000000', type: 'text', text: { body: 'sin id' } },
                { id: 'wamid.HHH1', timestamp: '1760000000', type: 'text', text: { body: 'sin remitente' } },
                { id: 'wamid.HHH2', from: '573001112233', timestamp: '1760000000', type: 'text', text: { body: 'este sí' } },
              ],
            },
          },
        ],
      },
    ],
  });
  const { cuerpo: salida } = await mandar(cuerpo);
  ok(salida.recibidos === 1, 'sin id o sin remitente se descartan, el bueno entra', JSON.stringify(salida));
  ok(
    (await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.HHH2' } })) !== null,
    'y el bueno es el que quedó',
  );
}
{
  const { estado } = await mandar(JSON.stringify({ object: 'whatsapp_business_account' }));
  ok(estado === 200, 'una carga sin entry tampoco revienta', String(estado));
  const { estado: e2 } = await mandar(JSON.stringify({ entry: [{ changes: [{}] }] }));
  ok(e2 === 200, 'ni un cambio vacío', String(e2));
}
{
  // Una hora inválida no puede dejar la fila sin fecha: la columna es NOT NULL.
  await mandar(carga({ id: 'wamid.III1', type: 'text', text: { body: 'x' }, timestamp: 'ayer' }));
  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.III1' } });
  ok(fila !== null && fila.sentAt instanceof Date, 'una hora ilegible cae a «ahora» y la fila entra');
}

// ═══ 9. El buzón ══════════════════════════════════════════════════════════
console.log('\n9) El buzón');
{
  /*
   * «PENDIENTE» ES LO QUE EL BOT NO PUDO, no lo que nadie ha mirado.
   *
   * Este bloque llamaba a `sinAtender()`, que preguntaba por `handledAt IS
   * NULL`. Con el bot contestando, eso devuelve cero siempre y la prueba decía
   * que el buzón estaba vacío teniendo dentro una conversación escalada. La
   * función se borró del código —no la usaba ninguna pantalla— y aquí se
   * pregunta como preguntan las pantallas de verdad.
   */
  const pendiente = () =>
    prisma.whatsappMessage.findMany({
      where: { needsHuman: true, humanHandledAt: null },
      orderBy: { sentAt: 'asc' },
      take: 50,
    });

  const pendientes = await pendiente();
  ok(pendientes.length > 0, 'hay mensajes esperando a una persona', String(pendientes.length));
  ok(
    pendientes[0].sentAt <= pendientes[pendientes.length - 1].sentAt,
    'y salen del más viejo al más nuevo: se contesta por orden de llegada',
  );

  /* Lo que hace el panel al contestar desde el mostrador. */
  await prisma.whatsappMessage.update({
    where: { wamid: 'wamid.AAA1' },
    data: { humanHandledAt: new Date(), replyText: 'Claro que sí, ¿para cuándo la quieres?' },
  });
  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.AAA1' } });
  ok(fila?.humanHandledAt !== null, 'al atenderlo desde el panel queda marcado');
  ok(fila?.replyText?.startsWith('Claro que sí'), 'con lo que se le contestó');
  ok(
    !(await pendiente()).some((m) => m.wamid === 'wamid.AAA1'),
    'y ya no aparece entre los pendientes',
  );

  const charla = await conversacion('573001112233');
  ok(charla.length > 1, 'la conversación de un número se puede leer entera', String(charla.length));
  ok(
    charla[0].sentAt >= charla[charla.length - 1].sentAt,
    'del más nuevo al más viejo, como una pantalla de chat',
  );
}

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
await prisma.$disconnect();
