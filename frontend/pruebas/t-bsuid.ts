import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { interpretar } from '../src/server/modules/whatsapp/webhook.service.ts';
import { sendText, sendTemplate } from '../src/server/services/whatsapp.ts';
import { ponerWhatsappConfigurado } from './dobles/env.ts';

/**
 * El cambio de Meta: ya no siempre manda el teléfono del paciente.
 *
 * Desde abril de 2026 el remitente puede llegar como `from_user_id` (un BSUID)
 * en vez de `from`. Esto nos dejó el bot mudo medio día, así que lo que se
 * prueba aquí es exactamente lo que falló: que un mensaje SIN teléfono se
 * entienda, se guarde y se le pueda contestar.
 */

let malos = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) {
    malos += 1;
    fallos.push(texto + (extra ? ` — ${extra}` : ''));
  }
}

/* ── Payloads reales ────────────────────────────────────────────────── */

const SOLO_BSUID = {
  object: 'whatsapp_business_account',
  entry: [
    {
      id: '2536676673475416',
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '573009100016', phone_number_id: '1317116364824953' },
            contacts: [{ profile: { name: 'Deimar' }, user_id: 'CO.13491208655302741918' }],
            messages: [
              {
                from_user_id: 'CO.13491208655302741918',
                id: 'wamid.SOLO_BSUID',
                timestamp: '1791401611',
                type: 'text',
                text: { body: 'Hola' },
              },
            ],
          },
        },
      ],
    },
  ],
};

const CON_TELEFONO = {
  entry: [
    {
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { phone_number_id: '1317116364824953' },
            contacts: [
              { profile: { name: 'Pilar' }, wa_id: '573001112233', user_id: 'CO.999888777' },
            ],
            messages: [
              {
                from: '573001112233',
                from_user_id: 'CO.999888777',
                id: 'wamid.CON_TELEFONO',
                timestamp: '1791401612',
                type: 'text',
                text: { body: 'Quiero una cita' },
              },
            ],
          },
        },
      ],
    },
  ],
};

/* ── 1. Interpretar ─────────────────────────────────────────────────── */

console.log('\n─── 1. El payload que nos dejó mudos ───');
{
  const { mensajes } = interpretar(SOLO_BSUID);
  ok(mensajes.length === 1, 'un mensaje SIN «from» ya NO se descarta', String(mensajes.length));
  const m = mensajes[0];
  ok(m?.fromPhone === 'CO.13491208655302741918', 'la conversación se indexa por el BSUID', m?.fromPhone);
  ok(m?.fromUserId === 'CO.13491208655302741918', 'y el BSUID queda aparte', String(m?.fromUserId));
  ok(m?.body === 'Hola', 'el texto se lee igual', String(m?.body));
  ok(m?.profileName === 'Deimar', 'el nombre del perfil se cruza por user_id', String(m?.profileName));
  ok(m?.wamid === 'wamid.SOLO_BSUID', 'el wamid intacto', String(m?.wamid));
}

console.log('\n─── 2. El payload de siempre sigue funcionando ───');
{
  const { mensajes } = interpretar(CON_TELEFONO);
  const m = mensajes[0];
  ok(mensajes.length === 1, 'con «from» entra igual');
  ok(m?.fromPhone === '573001112233', 'manda el TELÉFONO, no el BSUID', m?.fromPhone);
  ok(m?.fromUserId === 'CO.999888777', 'y el BSUID también se guarda', String(m?.fromUserId));
  ok(m?.profileName === 'Pilar', 'el nombre se cruza por wa_id', String(m?.profileName));
}

console.log('\n─── 3. Casos sueltos ───');
{
  // Ni teléfono ni BSUID: eso sí es basura y se descarta.
  const { mensajes } = interpretar({
    entry: [{ changes: [{ field: 'messages', value: { messages: [{ id: 'x', type: 'text' }] } }] }],
  });
  ok(mensajes.length === 0, 'sin from Y sin from_user_id sí se descarta', String(mensajes.length));
}
{
  const { mensajes } = interpretar({
    entry: [{ changes: [{ field: 'messages', value: { messages: [{ from_user_id: 'CO.1', type: 'text' }] } }] }],
  });
  ok(mensajes.length === 0, 'con BSUID pero sin wamid se descarta', String(mensajes.length));
}
{
  const { mensajes, estados } = interpretar({
    entry: [{ changes: [{ field: 'messages', value: { statuses: [{ id: 'a', status: 'sent' }] } }] }],
  });
  ok(mensajes.length === 0 && estados === 1, 'un acuse sigue contándose como estado');
}

/* ── 4. Guardar en la base ──────────────────────────────────────────── */

console.log('\n─── 4. Se guarda de verdad ───');
{
  await prisma.whatsappMessage.deleteMany({});
  const { mensajes } = interpretar(SOLO_BSUID);
  await prisma.whatsappMessage.create({ data: mensajes[0] });
  const fila = await prisma.whatsappMessage.findUnique({ where: { wamid: 'wamid.SOLO_BSUID' } });
  ok(Boolean(fila), 'la fila entra en whatsapp_messages');
  ok(fila?.fromUserId === 'CO.13491208655302741918', 'con su BSUID en la columna nueva', String(fila?.fromUserId));
  ok(fila?.fromPhone === 'CO.13491208655302741918', 'y el BSUID como clave de conversación', String(fila?.fromPhone));
}

/* ── 5. Contestar: el cuerpo que se le manda a Meta ─────────────────── */

console.log('\n─── 5. Cómo se le contesta ───');

env.WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.WHATSAPP_API_VERSION = 'v26.0';
ponerWhatsappConfigurado(true);

const enviados: Array<{ url: string; cuerpo: Record<string, unknown> }> = [];
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  enviados.push({ url: u, cuerpo: JSON.parse(String(init?.body ?? '{}')) });
  return new Response(JSON.stringify({ messages: [{ id: 'wamid.RESPUESTA' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}) as typeof fetch;

{
  enviados.length = 0;
  const r = await sendText({ telefono: null, userId: 'CO.13491208655302741918' }, 'Hola, ¿en qué te ayudo?');
  const c = enviados[0]?.cuerpo ?? {};
  ok(r.sent, 'se envía al BSUID', r.reason);
  ok(c.recipient === 'CO.13491208655302741918', 'el BSUID va en «recipient»', JSON.stringify(c.recipient));
  ok(!('to' in c), 'y NO va en «to» (ponerlo ahí falla en Meta)', JSON.stringify(Object.keys(c)));
  ok(c.recipient_type === 'individual', '«recipient_type» sigue siendo individual', String(c.recipient_type));
  ok(c.messaging_product === 'whatsapp', 'con messaging_product');
  ok(enviados[0]?.url.includes('/v26.0/'), 'contra la versión configurada', enviados[0]?.url);
  ok(enviados[0]?.url.includes('/1317116364824953/messages'), 'y contra nuestro número');
}
{
  enviados.length = 0;
  const r = await sendText({ telefono: '573001112233', userId: 'CO.999888777' }, 'Listo');
  const c = enviados[0]?.cuerpo ?? {};
  ok(r.sent, 'con teléfono también se envía');
  ok(c.to === '573001112233', 'el teléfono manda sobre el BSUID', String(c.to));
  ok(!('recipient' in c), 'y entonces «recipient» no se manda', JSON.stringify(Object.keys(c)));
  ok(r.fallbackLink.includes('wa.me/573001112233'), 'y hay enlace wa.me de respaldo');
}
{
  enviados.length = 0;
  const r = await sendText('573001112233', 'Como siempre');
  ok(r.sent && (enviados[0]?.cuerpo as Record<string, unknown>).to === '573001112233', 'un teléfono suelto sigue funcionando igual');
}
{
  enviados.length = 0;
  const r = await sendText({ telefono: null, userId: null }, 'A nadie');
  ok(!r.sent, 'sin destinatario no se manda nada', r.reason);
  ok(enviados.length === 0, 'y no se llama a Meta');
}
{
  enviados.length = 0;
  const r = await sendText({ userId: 'CO.13491208655302741918' }, 'Sin teléfono');
  ok(r.fallbackLink === '', 'sin teléfono no se inventa un enlace wa.me roto', JSON.stringify(r.fallbackLink));
}

console.log('\n─── 6. Plantillas (lo que usa el bot para escribir primero) ───');
{
  enviados.length = 0;
  const r = await sendTemplate({ telefono: null, userId: 'CO.13491208655302741918' }, 'recordatorio_cita', ['Pilar', 'Valoración', 'mañana 10:00']);
  const c = enviados[0]?.cuerpo ?? {};
  ok(r.sent, 'una plantilla se envía al BSUID', r.reason);
  ok(c.recipient === 'CO.13491208655302741918', 'el BSUID va en «recipient»', String(c.recipient));
  ok(!('to' in c), 'y no en «to»', JSON.stringify(Object.keys(c)));
  ok((c.template as Record<string, unknown>)?.name === 'recordatorio_cita_usted', 'con el nombre de la plantilla');
}
{
  enviados.length = 0;
  const r = await sendTemplate('573001112233', 'recordatorio_cita', ['Pilar']);
  const c = enviados[0]?.cuerpo ?? {};
  ok(r.sent && c.to === '573001112233', 'con teléfono sigue yendo por «to»', String(c.to));
  ok(!('recipient' in c), 'y sin «recipient»');
}
{
  enviados.length = 0;
  const r = await sendTemplate({ telefono: null, userId: null }, 'x', []);
  ok(!r.sent && enviados.length === 0, 'plantilla sin destinatario no se manda', r.reason);
}

ponerWhatsappConfigurado(false);

console.log('\n════════════════════════════════');
if (malos) {
  console.log(`${malos} FALLOS`);
  for (const f of fallos) console.log(' ·', f);
} else {
  console.log('TODO BIEN');
}
process.exit(malos ? 1 : 0);
