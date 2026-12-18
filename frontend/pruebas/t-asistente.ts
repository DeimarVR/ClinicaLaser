import { prisma } from './dobles/prisma.ts';
import { POST as chat, GET as estado } from '../src/app/api/asistente/route.ts';
import { POST as contenido } from '../src/app/api/asistente/contenido/route.ts';
import { reservar, devolver, comoVaElGasto } from '../src/server/modules/asistente/gasto.ts';
import {
  limpiarTexto,
  normalizarIdeas,
} from '../src/server/modules/asistente/contenido.service.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';

/*
 * ESTA SUITE PRUEBA EL MOTOR VIEJO, a propósito.
 *
 * El asistente del panel pasó a usar el mismo cerebro que el bot; el motor de
 * antes se queda detrás de `ASISTENTE_MOTOR=viejo` como vuelta atrás por si
 * algo no cuadra con gente trabajando. Mientras ese camino exista tiene que
 * seguir funcionando, así que estas comprobaciones lo fijan aquí en vez de
 * borrarse. El motor nuevo tiene su propia suite: `t-panel.ts`.
 *
 * Cuando se borre el motor viejo, se borra esta suite con él.
 */
import { env as entorno } from './dobles/env.ts';
entorno.ASISTENTE_MOTOR = 'viejo';


/**
 * El asistente a través de la ruta DE VERDAD, con la IA apagada.
 *
 * Apagada es el estado en que se va a instalar, así que es el que más importa
 * que funcione: el chat tiene que seguir siendo útil sin clave de Groq. Y es
 * el único estado que se puede probar sin gastar dinero ni mandarle nada a un
 * tercero.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const token = (role: string) => jwt.sign({ sub: 'u1', role, email: 'a@a.co' }, 'prueba');
const pedir = (cuerpo: unknown, role = 'ADMIN') =>
  new NextRequest('http://x/api/asistente', {
    method: 'POST',
    headers: { authorization: `Bearer ${token(role)}`, 'content-type': 'application/json' },
    body: JSON.stringify(cuerpo),
  }) as never;

const hablar = async (message: string, extra: Record<string, unknown> = {}, role = 'ADMIN') => {
  const r = await chat(pedir({ message, history: [], ...extra }, role), {} as never);
  return { estado: r.status, cuerpo: (await r.json()) as Record<string, unknown> };
};

await prisma.setting.deleteMany({ where: { key: { startsWith: 'ia_consumo' } } });

// ═══ 1. Sin sesión no se habla ════════════════════════════════════════════
console.log('1) Sin sesión');
{
  const r = await chat(
    new NextRequest('http://x/api/asistente', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'hola' }),
    }) as never,
    {} as never,
  );
  ok(r.status === 401, 'responde 401', String(r.status));
}

// ═══ 2. Con la IA apagada, las reglas contestan ═══════════════════════════
console.log('\n2) Con la IA apagada');
{
  const r = await estado(
    new NextRequest('http://x/api/asistente', {
      headers: { authorization: `Bearer ${token('ADMIN')}` },
    }) as never,
    {} as never,
  );
  const d = (await r.json()) as { ia: boolean };
  ok(d.ia === false, 'la ruta avisa que la IA está apagada');
}
{
  const { cuerpo } = await hablar('llevame a caja');
  ok((cuerpo.action as Record<string, unknown>)?.type === 'navegar', 'navega igual');
  ok(cuerpo.origen === 'reglas', 'y dice que vino de las reglas', String(cuerpo.origen));
}
{
  const { cuerpo } = await hablar('resumeme la historia clinica de dorado baluna');
  ok(!cuerpo.action, 'lo que no cubre, no lo inventa');
  ok(
    String(cuerpo.reply).length > 20,
    'pero contesta algo útil en vez de callarse',
    String(cuerpo.reply).slice(0, 60),
  );
}

// ═══ 3. Las acciones de escribir piden permiso ════════════════════════════
console.log('\n3) Antes de escribir, pregunta');
{
  const { cuerpo } = await hablar('entraron 5 kapilsan');
  ok(cuerpo.necesitaConfirmar === true, 'pide confirmación');
  ok(typeof cuerpo.resumen === 'string', 'con un resumen de lo que va a pasar', String(cuerpo.resumen));
  ok(
    (cuerpo.action as Record<string, unknown>)?.type === 'movimiento_inventario',
    'y la acción correcta',
  );
}
{
  /*
   * El sí NO vuelve a pasar por el modelo: se valida y se devuelve. Pero tiene
   * que traer el PASE que vino con la propuesta, que es lo que demuestra que
   * esto se le enseñó a alguien antes de tocar la base.
   */
  const propuesta = await hablar('entraron 5 kapilsan');
  const pase = propuesta.cuerpo.pase as string | undefined;
  ok(typeof pase === 'string' && pase.length > 20, 'la propuesta trae un pase firmado');

  const { cuerpo } = await hablar('si', {
    confirmar: {
      type: 'movimiento_inventario',
      params: { producto: 'kapilsan', tipo: 'ENTRADA', cantidad: 5 },
      pase,
    },
  });
  ok((cuerpo.action as Record<string, unknown>)?.confirmada === true, 'al confirmar, viene marcada');
}
{
  // El ataque que esto cierra: confirmar algo que nadie propuso.
  const { estado } = await hablar('si', {
    confirmar: { type: 'movimiento_inventario', params: { producto: 'kapilsan', tipo: 'SALIDA', cantidad: 9999 } },
  });
  ok(estado === 400, 'una confirmación SIN pase se rechaza', String(estado));
}
{
  // Y cambiar la cantidad entre el resumen y el sí invalida el pase: lo que se
  // leyó decía otra cosa.
  const propuesta = await hablar('entraron 5 kapilsan');
  const { estado } = await hablar('si', {
    confirmar: {
      type: 'movimiento_inventario',
      params: { producto: 'kapilsan', tipo: 'ENTRADA', cantidad: 500 },
      pase: propuesta.cuerpo.pase,
    },
  });
  ok(estado === 400, 'un pase de OTRA cantidad no vale', String(estado));
}
{
  const { estado: codigo } = await hablar('si', {
    confirmar: { type: 'movimiento_inventario', params: { producto: 'kapilsan', tipo: 'ENTRADA' } },
  });
  ok(codigo === 400, 'una confirmación sin la cantidad se rechaza', String(codigo));
}
{
  const { estado: codigo } = await hablar('si', {
    confirmar: { type: 'navegar', params: { pantalla: 'caja' } },
  });
  ok(codigo === 400, 'y no se puede «confirmar» algo que no escribe', String(codigo));
}

// ═══ 4. El rol limita lo que se ofrece ════════════════════════════════════
console.log('\n4) Roles');
{
  const r = await contenido(
    new NextRequest('http://x/api/asistente/contenido', {
      method: 'POST',
      headers: { authorization: `Bearer ${token('RECEPCION')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ que: 'ideas', tema: 'caída del cabello' }),
    }) as never,
    {} as never,
  );
  ok(r.status === 403, 'recepción no redacta textos del centro', String(r.status));
}

// ═══ 5. El tope de gasto ══════════════════════════════════════════════════
console.log('\n5) Tope de gasto');
{
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'ia_consumo' } } });
  ok((await comoVaElGasto()).dia.usado === 0, 'arranca en cero');

  ok(await reservar(1), 'se puede reservar');
  ok((await comoVaElGasto()).dia.usado === 1, 'y queda contado');

  await devolver(1);
  ok((await comoVaElGasto()).dia.usado === 0, 'devolver lo baja');

  await devolver(5);
  ok((await comoVaElGasto()).dia.usado === 0, 'devolver de más NO deja el contador en negativo');

  // Veinte a la vez: ninguna se pierde por pisarse con otra.
  await Promise.all(Array.from({ length: 20 }, () => reservar(1)));
  ok(
    (await comoVaElGasto()).dia.usado === 20,
    'veinte reservas a la vez se cuentan las veinte',
    String((await comoVaElGasto()).dia.usado),
  );
}

// ═══ 6. Limpiar lo que devuelve el modelo ═════════════════════════════════
console.log('\n6) Normalizar la salida');
ok(
  limpiarTexto('Aquí tienes el texto:\n\n"Hola, te esperamos."', 500) === 'Hola, te esperamos.',
  'quita el preámbulo y las comillas',
  limpiarTexto('Aquí tienes el texto:\n\n"Hola, te esperamos."', 500),
);
ok(
  limpiarTexto('Un texto.\n\n¿Te sirve así o lo cambio?', 500) === 'Un texto.',
  'y el ofrecimiento del final',
);
{
  const largo = limpiarTexto('Primera frase. Segunda frase que sobra y sigue.', 20);
  ok(largo.length <= 20, 'recorta al largo pedido', `(${largo.length}) «${largo}»`);
  ok(!largo.endsWith('sob'), 'sin partir una palabra por la mitad', `«${largo}»`);
}
{
  const ideas = normalizarIdeas(
    ['- Cuida tu cabello en verano', '2) Cuida tu cabello en verano', '', '- x', '* Tres mitos de la caída'].join('\n'),
    6,
  );
  ok(ideas.length === 2, 'quita repetidas y vacías', JSON.stringify(ideas));
  ok(!ideas.some((i) => i.startsWith('-')), 'y les quita la viñeta');
}

console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
await prisma.$disconnect();
