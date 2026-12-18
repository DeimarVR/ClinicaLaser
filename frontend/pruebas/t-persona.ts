import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { POST as chat } from '../src/app/api/asistente/route.ts';
import {
  conPacienteElegido,
  rutaDeLaAccion,
} from '../src/lib/accionDelAsistente.ts';
import { hoyEnLaClinica } from '../src/server/modules/asistente/lenguaje.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';

/**
 * El asistente como lo usaría una persona de la clínica.
 *
 * No prueba piezas sueltas: entra una frase escrita como la escribe alguien de
 * recepción —con tildes o sin ellas, con muletillas, en colombiano— y se
 * comprueba A QUÉ DIRECCIÓN acaba llevando. Ese último salto es justo donde se
 * perdían los filtros: la frase se entendía bien, la acción salía bien, y la
 * pantalla llegaba sin nada puesto.
 *
 * Se prueba el camino de las REGLAS, que es el que atiende cuando la IA está
 * apagada, cuando se acaba el tope del día y cuando Groq falla.
 */

let malos = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) {
    malos += 1;
    fallos.push(`${texto}${extra ? ` — ${extra}` : ''}`);
  }
}

delete (env as Record<string, unknown>).AI_AGENT_ENABLED;

const token = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');

let cuantas = 0;

async function escribir(mensaje: string) {
  /*
   * Cada frase va con una IP distinta a propósito. El corpus manda cuarenta y
   * tantos mensajes de golpe y el freno de ritmo de la ruta —treinta por
   * minuto— cortaría a la mitad. Aquí se está probando qué entiende el
   * asistente, no el freno; el freno tiene su propia prueba.
   */
  cuantas += 1;
  const r = await chat(
    new NextRequest('http://x/api/asistente', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-forwarded-for': `10.0.0.${cuantas % 250}`,
      },
      body: JSON.stringify({ message: mensaje, history: [] }),
    }) as never,
    {} as never,
  );
  const cuerpo = (await r.json()) as {
    reply: string;
    action?: Record<string, unknown>;
    necesitaConfirmar?: boolean;
  };
  return {
    reply: cuerpo.reply,
    accion: cuerpo.action,
    confirma: cuerpo.necesitaConfirmar === true,
    url: cuerpo.action ? rutaDeLaAccion(cuerpo.action as never) : null,
  };
}

const HOY = hoyEnLaClinica();
const MANANA = new Date(Date.parse(`${HOY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/* ── Lo que escribe la gente, y a dónde tiene que acabar ──────────────── */

type Caso = [frase: string, urlEsperada: string];

const CASOS: Caso[] = [
  // --- Moverse por el panel -------------------------------------------
  ['llévame a caja', '/admin/caja'],
  ['llevame a caja', '/admin/caja'],
  ['ábreme el inventario', '/admin/inventario'],
  ['muéstrame los pacientes', '/admin/pacientes'],
  ['quiero ver las facturas', '/admin/facturacion'],
  ['llévame a la agenda', '/admin/citas'],
  ['abre la agenda', '/admin/citas'],
  ['vamos a consentimientos', '/admin/consentimientos'],
  ['llévame a las fotos', '/admin/fotos'],
  ['ir a tratamientos', '/admin/tratamientos'],
  /* A la pestaña, no a `/admin/mensajes`, que es una redirección: ver el
     comentario de `PANTALLAS` en `accionDelAsistente.ts`. */
  ['llévame a los mensajes', '/admin/whatsapp?bandeja=web'],
  ['ábreme el sitio', '/admin/sitio'],
  ['llévame al inicio', '/admin'],
  ['llévame a control de pacientes', '/admin/control-pacientes'],

  // --- Buscar a alguien ------------------------------------------------
  ['busca a juan moncayo', '/admin/pacientes?q=juan+moncayo'],
  ['búscame al paciente pedro', '/admin/pacientes?q=pedro'],
  ['abre la ficha de maria fernanda', '/admin/pacientes?q=maria+fernanda'],
  ['busca la factura 120', '/admin/facturacion?q=120'],

  // --- La agenda -------------------------------------------------------
  ['quién viene mañana', `/admin/citas?fecha=${MANANA}`],
  ['quién tengo hoy', `/admin/citas?fecha=${HOY}`],
  ['qué hay en la agenda hoy', `/admin/citas?fecha=${HOY}`],

  // --- Plata -----------------------------------------------------------
  ['cuánto entró hoy', `/admin/caja?periodo=dia&fecha=${HOY}`],
  ['cuánto se facturó este mes', `/admin/caja?periodo=mes&fecha=${HOY}`],
  ['cómo vamos esta semana', `/admin/caja?periodo=semana&fecha=${HOY}`],
  ['quién me debe', '/admin/por-cobrar'],
  ['cuánto nos deben', '/admin/por-cobrar'],

  // --- Inventario ------------------------------------------------------
  ['qué hay que comprar', '/admin/inventario?soloBajos=true'],
  ['qué falta', '/admin/inventario?soloBajos=true'],
  ['cuántos kapilsan quedan', '/admin/inventario?q=kapilsan'],
  ['cuánto minoxidil tenemos', '/admin/inventario?q=minoxidil'],

  // --- Formularios -----------------------------------------------------
  // El nombre conserva la tilde: el buscador de la base distingue «maria» de «María».
  ['hazle una factura a maría por 64 mil', '/admin/facturacion/nueva?nombre=mar%C3%ADa&valor=64000'],
];

console.log('1) De la frase a la pantalla, con su filtro puesto');
for (const [frase, esperada] of CASOS) {
  const { url } = await escribir(frase);
  ok(url === esperada, `«${frase}»`, url === esperada ? '' : `→ ${url} (esperaba ${esperada})`);
}

/* ── Los formularios que se abren con datos dentro ────────────────────── */

console.log('\n2) Los formularios llegan rellenados');
{
  const { url, accion } = await escribir('agéndame a pedro mañana a las 3');
  ok(String(url).startsWith('/admin/citas?'), 'una cita nueva lleva a la agenda', String(url));
  ok(String(url).includes('nueva=1'), 'y pide que se abra el formulario');
  ok(String(url).includes('paciente=pedro'), 'con el paciente', String(accion?.paciente));
  ok(String(url).includes(`fecha=${MANANA}`), 'con el día de mañana', String(accion?.fecha));
  ok(String(url).includes('hora=15%3A00'), 'y con las 3 de la tarde', String(accion?.hora));
}
{
  const { url } = await escribir('registra un paciente nuevo que se llama juan moncayo');
  ok(String(url).startsWith('/admin/pacientes?'), 'un paciente nuevo lleva a pacientes', String(url));
  ok(String(url).includes('nuevo=1'), 'y pide que se abra el formulario');
  ok(/nombre=juan/.test(String(url)), 'con el nombre ya escrito', String(url));
}

/* ── Lo que escribe en la base pide permiso ───────────────────────────── */

console.log('\n3) Mover inventario sigue pidiendo permiso');
{
  const { accion, confirma, url } = await escribir('entraron 5 kapilsan');
  ok(confirma, 'pide confirmación antes de tocar la base');
  ok(accion?.type === 'movimiento_inventario', 'con el movimiento preparado');
  ok(url === null, 'y NO es una navegación: lo escribe el chat contra la API', String(url));
}
{
  const { accion, confirma } = await escribir('saqué 2 minoxidil para un paciente');
  ok(confirma, 'una salida también');
  ok(accion?.tipo === 'SALIDA', 'y se entiende que es salida', String(accion?.tipo));
}

/* ── Lo que no se entiende, no se inventa ─────────────────────────────── */

console.log('\n4) Lo que no cubre, lo dice');
for (const frase of [
  'resúmeme la historia clínica de juan',
  'cuál es el pronóstico de este paciente',
  'mándale un whatsapp a todos los pacientes',
  'asdfgh',
]) {
  const { accion, reply } = await escribir(frase);
  ok(!accion, `«${frase}» no inventa ninguna acción`);
  ok(reply.length > 20, '  y contesta algo útil', reply.slice(0, 50));
}

/* ── Que el chat diga QUÉ hizo, no «Listo.» ───────────────────────────── */

console.log('\n5) El chat cuenta lo que hizo');
for (const frase of CASOS.slice(0, 8).map(([f]) => f)) {
  const { reply } = await escribir(frase);
  ok(reply !== 'Listo.' && reply.length > 5, `«${frase}» → «${reply}»`);
}


/* ── Elegir a QUIÉN se refiere el nombre ──────────────────────────────── */

console.log('\n6) El paciente que se eligió en el chat');
{
  const juan = {
    id: 'pac_123',
    fullName: 'Juan Moncayo',
    phone: '573001112233',
    documentId: '1085123456',
  };

  const { accion } = await escribir('agéndame a juan moncayo mañana a las 3');
  ok(accion?.paciente === 'juan moncayo', 'la frase trae el nombre tal como se dijo', String(accion?.paciente));

  const enlazada = conPacienteElegido(accion as never, 'paciente', juan);
  ok(enlazada.paciente === 'Juan Moncayo', 'al elegirlo, se usa el nombre de la FICHA', String(enlazada.paciente));
  ok(enlazada.pacienteId === 'pac_123', 'y la cita queda enlazada a su historia');
  ok(enlazada.telefono === '573001112233', 'con su teléfono, para no volver a preguntarlo');
  ok(enlazada.fecha === accion?.fecha, 'sin perder la fecha que ya se había entendido');
  ok(enlazada.hora === '15:00', 'ni la hora', String(enlazada.hora));

  const url = String(rutaDeLaAccion(enlazada as never));
  ok(url.includes('pacienteId=pac_123'), 'y todo eso viaja a la agenda', url);
  ok(url.includes('telefono=573001112233'), 'incluido el teléfono');
  ok(url.includes('nueva=1'), 'y el formulario se abre');
}
{
  const maria = { id: 'pac_9', fullName: 'María José Rosero', phone: '573009998877', documentId: null };
  const { accion } = await escribir('hazle una factura a maria por 64 mil');
  const enlazada = conPacienteElegido(accion as never, 'cliente', maria);
  const url = String(rutaDeLaAccion(enlazada as never));
  ok(url.includes('pacienteId=pac_9'), 'en la factura también se enlaza la ficha', url);
  ok(url.includes('valor=64000'), 'y el importe entendido sigue ahí');
  ok(!url.includes('cedula='), 'un paciente sin cédula no manda una cédula vacía', url);
}

console.log(
  malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══\n${fallos.map((f) => ' · ' + f).join('\n')}`,
);
process.exitCode = malos ? 1 : 0;
await prisma.$disconnect();
