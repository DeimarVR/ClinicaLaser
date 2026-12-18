/**
 * El refresco periódico de la pantalla de WhatsApp.
 *
 * Lo que se prueba aquí son los cuatro fallos que tiene un `setInterval` que pide
 * datos y que solo se ven en producción: que se apilan las consultas, que siguen
 * saliendo con la pestaña escondida —y en Vercel Hobby eso son invocaciones de
 * función contadas—, que un corte de red de dos segundos pinta la pantalla de
 * rojo, y que al volver a la pestaña la pantalla se queda muerta quince segundos.
 *
 * Se prueba `arrancarRefresco`, que es el comportamiento entero sin React: el
 * hook es cuatro líneas que lo envuelven. `document` se dobla aquí, porque Node
 * no tiene uno.
 */

let malos = 0;
let total = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) {
    malos += 1;
    fallos.push(texto + (extra ? ` — ${extra}` : ''));
  }
}

/* ── El doble de `document` ──────────────────────────────────────────── */

interface PestanaFalsa {
  visibilityState: 'visible' | 'hidden';
  addEventListener(tipo: string, fn: () => void): void;
  removeEventListener(tipo: string, fn: () => void): void;
  /** Cambia el estado y avisa, como hace el navegador. */
  cambiarA(estado: 'visible' | 'hidden'): void;
  /** Cuántos oyentes quedan enganchados: la fuga se ve aquí. */
  oyentes: number;
}

function pestanaFalsa(): PestanaFalsa {
  const oyentes = new Set<() => void>();
  return {
    visibilityState: 'visible',
    addEventListener(_tipo, fn) {
      oyentes.add(fn);
    },
    removeEventListener(_tipo, fn) {
      oyentes.delete(fn);
    },
    cambiarA(estado) {
      this.visibilityState = estado;
      for (const fn of [...oyentes]) fn();
    },
    get oyentes() {
      return oyentes.size;
    },
  };
}

const pestana = pestanaFalsa();
(globalThis as Record<string, unknown>).document = pestana;

/*
 * El import va DESPUÉS de poner el doble: el módulo lee `document` cuando se
 * llama a la función, no al importarse, pero dejarlo aquí deja claro el orden.
 */
const { arrancarRefresco } = await import(
  '../src/lib/useRefrescoPeriodico.ts'
);

/**
 * Un intervalo corto: la prueba no puede tardar quince segundos por vuelta.
 * 80 ms y no 25: con 25, en una máquina ocupada (como las de GitHub) un
 * disparo se retrasaba lo bastante para contar 3 vueltas donde había 4, y la
 * prueba salía roja sin que nada estuviera mal (21/10).
 */
const CADA = 80;
const esperar = (ms: number) => new Promise((listo) => setTimeout(listo, ms));

/* ════════════════════════════════════════════════════════════════════
 * 1. Pregunta cada tanto, y NO al arrancar
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 1. El reloj ───');
{
  let veces = 0;
  const parar = arrancarRefresco({
    cadaMs: CADA,
    consultar: async () => {
      veces += 1;
    },
  });

  ok(veces === 0, 'al arrancar NO consulta: quien lo usa acaba de cargar los datos', String(veces));
  await esperar(CADA * 3.5);
  ok(veces >= 3, 'después pregunta en cada vuelta', String(veces));

  parar();
  const alParar = veces;
  await esperar(CADA * 3);
  ok(veces === alParar, 'y al parar deja de preguntar', `${alParar} → ${veces}`);
  ok(pestana.oyentes === 0, 'sin dejar el oyente de visibilidad colgado', String(pestana.oyentes));
}

/* ════════════════════════════════════════════════════════════════════
 * 2. No se apilan dos consultas
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 2. Una consulta lenta no deja que se apilen ───');
{
  let empezadas = 0;
  let aLaVez = 0;
  let maximoALaVez = 0;

  const parar = arrancarRefresco({
    cadaMs: CADA,
    consultar: async () => {
      empezadas += 1;
      aLaVez += 1;
      maximoALaVez = Math.max(maximoALaVez, aLaVez);
      // Tarda seis vueltas del reloj: el `setInterval` ingenuo lanzaría seis.
      await esperar(CADA * 6);
      aLaVez -= 1;
    },
  });

  await esperar(CADA * 7);
  parar();

  ok(maximoALaVez === 1, 'nunca hay más de una consulta en vuelo', String(maximoALaVez));
  ok(empezadas <= 2, 'y no se lanzó una por vuelta', String(empezadas));
}

/* ════════════════════════════════════════════════════════════════════
 * 3. Con la pestaña escondida no se gasta nada
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 3. La pestaña escondida ───');
{
  let veces = 0;
  const parar = arrancarRefresco({
    cadaMs: CADA,
    consultar: async () => {
      veces += 1;
    },
  });

  await esperar(CADA * 2.5);
  const antesDeEsconder = veces;
  ok(antesDeEsconder >= 2, 'con la pestaña visible pregunta', String(antesDeEsconder));

  pestana.cambiarA('hidden');
  await esperar(CADA * 5);
  ok(veces === antesDeEsconder, 'escondida NO pregunta ni una vez más', `${antesDeEsconder} → ${veces}`);

  pestana.cambiarA('visible');
  // Sin esperar una vuelta entera: al volver tiene que consultar YA.
  await esperar(5);
  ok(veces === antesDeEsconder + 1, 'al volver pregunta inmediatamente', `${antesDeEsconder} → ${veces}`);

  await esperar(CADA * 2.5);
  ok(veces > antesDeEsconder + 1, 'y el reloj vuelve a andar', String(veces));
  parar();
}

console.log('\n─── 4. Arrancar en una pestaña de fondo ───');
{
  pestana.visibilityState = 'hidden';
  let veces = 0;
  const parar = arrancarRefresco({
    cadaMs: CADA,
    consultar: async () => {
      veces += 1;
    },
  });

  await esperar(CADA * 4);
  ok(veces === 0, 'un enlace abierto en pestaña nueva no gasta consultas', String(veces));

  pestana.cambiarA('visible');
  await esperar(5);
  ok(veces === 1, 'y arranca en cuanto se mira', String(veces));
  parar();
}

/* ════════════════════════════════════════════════════════════════════
 * 5. Los fallos: en silencio hasta que son varios seguidos
 * ════════════════════════════════════════════════════════════════════ */

console.log('\n─── 5. Un fallo suelto no se dice ───');
{
  let avisos = 0;
  let recuperaciones = 0;
  let veces = 0;

  const parar = arrancarRefresco({
    cadaMs: CADA,
    consultar: async () => {
      veces += 1;
      // Falla solo la primera y la tercera: nunca dos seguidas.
      if (veces === 1 || veces === 3) throw new Error('red mala');
    },
    alFallarVariasVeces: () => {
      avisos += 1;
    },
    alVolverAFuncionar: () => {
      recuperaciones += 1;
    },
  });

  await esperar(CADA * 5.5);
  parar();

  ok(veces >= 4, 'se sigue intentando después de un fallo', String(veces));
  ok(avisos === 0, 'y no se avisa de nada: dos cortes sueltos no son una noticia', String(avisos));
  ok(recuperaciones === 0, 'ni se dice que «volvió», porque nunca se dijo que se había ido', String(recuperaciones));
}

console.log('\n─── 6. Tres fallos seguidos sí se dicen, y una vez ───');
{
  let avisos = 0;
  let ultimoSeguidos = 0;
  let recuperaciones = 0;
  let veces = 0;
  let caido = true;

  const parar = arrancarRefresco({
    cadaMs: CADA,
    consultar: async () => {
      veces += 1;
      if (caido) throw new Error('sin conexión');
    },
    alFallarVariasVeces: (seguidos) => {
      avisos += 1;
      ultimoSeguidos = seguidos;
    },
    alVolverAFuncionar: () => {
      recuperaciones += 1;
    },
  });

  await esperar(CADA * 2.5);
  ok(avisos === 0, 'con dos fallos todavía no se dice nada', `${avisos} avisos tras ${veces} intentos`);

  await esperar(CADA * 1.5);
  ok(avisos >= 1, 'al tercero sí', `${avisos} avisos tras ${veces} intentos`);
  ok(ultimoSeguidos >= 3, 'y dice cuántos van seguidos', String(ultimoSeguidos));
  ok(recuperaciones === 0, 'sin recuperación todavía');

  caido = false;
  await esperar(CADA * 2);
  ok(recuperaciones === 1, 'cuando vuelve la red se avisa UNA vez', String(recuperaciones));

  const avisosAntes = avisos;
  await esperar(CADA * 3);
  ok(avisos === avisosAntes, 'y no se vuelve a avisar de nada mientras funcione', `${avisosAntes} → ${avisos}`);
  parar();
}

console.log('\n─── 7. Un aborto no es un fallo de red ───');
{
  let avisos = 0;
  const parar = arrancarRefresco({
    cadaMs: CADA,
    consultar: async () => {
      const error = new Error('abortado');
      error.name = 'AbortError';
      throw error;
    },
    alFallarVariasVeces: () => {
      avisos += 1;
    },
  });

  await esperar(CADA * 6);
  parar();
  ok(avisos === 0, 'cinco abortos seguidos no sacan ningún aviso', String(avisos));
}

console.log('\n─── 8. Al parar, la consulta en vuelo se aborta ───');
{
  let abortada = false;
  const parar = arrancarRefresco({
    cadaMs: CADA,
    consultar: async (signal) => {
      await esperar(CADA * 4);
      abortada = signal.aborted;
    },
  });

  await esperar(CADA * 1.5);
  parar();
  await esperar(CADA * 5);
  ok(abortada, 'la señal llega abortada: una respuesta tardía no escribe en una pantalla cerrada');
  ok(pestana.oyentes === 0, 'y no queda ningún oyente', String(pestana.oyentes));
}

console.log('\n════════════════════════════════');
console.log(`${total - malos} / ${total} aserciones`);
if (malos) {
  console.log(`${malos} FALLOS`);
  for (const f of fallos) console.log(' ·', f);
} else {
  console.log('TODO BIEN');
}
process.exit(malos ? 1 : 0);
