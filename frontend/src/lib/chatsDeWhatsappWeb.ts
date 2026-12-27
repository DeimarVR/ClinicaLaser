/**
 * TODOS LOS CHATS DE UN NÚMERO, EN UN SOLO ARCHIVO (26/12).
 *
 * Exportar del celular va de a un chat, y el número de la doctora tiene
 * muchos. Este archivo .json los trae todos de una vez, sacados de WhatsApp Web
 * antes de pasar el número al sistema. Se sube en la misma ventana de «Importar
 * un chat» y cada conversación queda como historial anterior de su paciente.
 *
 * Trae solo texto: de una foto o un audio queda dicho que lo hubo («(Foto)»).
 */

export const FORMATO_DE_CHATS = 'clinilaser-chats';

export interface MensajeDeWeb {
  /** El identificador del mensaje en WhatsApp: con él, subirlo dos veces no lo duplica. */
  id: string;
  de: 'paciente' | 'centro';
  en: string;
  texto: string;
}

export interface ChatDeWeb {
  /** Nulo si el contacto usa nombre de usuario y WhatsApp no muestra su número. */
  telefono: string | null;
  nombre: string | null;
  mensajes: MensajeDeWeb[];
}

export interface ChatsDeWeb {
  /** De qué número son los chats, solo dígitos. */
  numero: string;
  chats: ChatDeWeb[];
  mensajes: number;
  desde: string | null;
  hasta: string | null;
}

const digitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');

/** Lee el archivo. Lanza con una frase para la pantalla si no es de estos. */
export function leerChatsDeWeb(crudo: string): ChatsDeWeb {
  let datos: { formato?: unknown; numero?: unknown; chats?: unknown; omitidos?: unknown };
  try {
    datos = JSON.parse(crudo) as typeof datos;
  } catch {
    throw new Error('Ese archivo está incompleto o no es de chats.');
  }
  if (datos?.formato !== FORMATO_DE_CHATS || !Array.isArray(datos.chats)) {
    throw new Error('Ese archivo no es el de los chats de WhatsApp.');
  }

  const chats: ChatDeWeb[] = [];
  /* En `omitidos` van los que no muestran su número: se guardan con su nombre de usuario. */
  const sinNumero = Array.isArray(datos.omitidos) ? datos.omitidos : [];
  const todos = [...datos.chats.map((c) => ({ c, conNumero: true })), ...sinNumero.map((c) => ({ c, conNumero: false }))];
  for (const { c, conNumero } of todos as Array<{ c: Record<string, unknown>; conNumero: boolean }>) {
    const telefono = conNumero ? digitos(c?.telefono) : null;
    const nombre = String(c?.nombre ?? '').trim().slice(0, 120) || null;
    if (!Array.isArray(c?.mensajes)) continue;
    if (telefono === null ? !nombre : telefono.length < 10 || telefono.length > 15) continue;
    const mensajes: MensajeDeWeb[] = [];
    for (const m of c.mensajes as Array<Record<string, unknown>>) {
      const en = new Date(String(m?.en ?? ''));
      const id = String(m?.id ?? '');
      const texto = String(m?.texto ?? '').trim().slice(0, 4000);
      if (!id || !texto || Number.isNaN(en.getTime()) || (m.de !== 'paciente' && m.de !== 'centro')) continue;
      mensajes.push({ id: id.slice(0, 120), de: m.de, en: en.toISOString(), texto });
    }
    if (!mensajes.length) continue;
    mensajes.sort((a, b) => a.en.localeCompare(b.en));
    chats.push({ telefono, nombre, mensajes });
  }
  if (!chats.length) throw new Error('Ese archivo no trae ninguna conversación.');

  /* El más reciente primero, como se ven en WhatsApp. */
  const ultimo = (c: ChatDeWeb) => c.mensajes[c.mensajes.length - 1].en;
  chats.sort((a, b) => ultimo(b).localeCompare(ultimo(a)));
  return {
    numero: digitos(datos.numero),
    chats,
    mensajes: chats.reduce((n, c) => n + c.mensajes.length, 0),
    desde: chats.map((c) => c.mensajes[0].en).sort()[0],
    hasta: ultimo(chats[0]),
  };
}
