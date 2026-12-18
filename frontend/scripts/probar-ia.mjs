#!/usr/bin/env node
/**
 * ¿CONTESTAN DE VERDAD LOS PROVEEDORES DE IA?
 *
 *   node scripts/probar-ia.mjs
 *
 * Lee las claves del `.env` —nunca las imprime, solo cuántos caracteres tienen
 * y por dónde empiezan— y le hace a cada proveedor configurado las cuatro
 * preguntas que el bot le hace de verdad en una conversación. Dice quién
 * contesta, en cuánto tiempo y qué devuelve cuando falla.
 *
 * POR QUÉ ESTE ARCHIVO EXISTE Y NO SE PRUEBA EN PRODUCCIÓN.
 *
 * El bot da hasta tres vueltas al modelo por cada mensaje del paciente, y la
 * tercera es distinta a las otras dos: se le mandan las herramientas con la
 * elección CERRADA (`tool_choice: 'none'`) para obligarle a escribir en vez de
 * pedir otra. Eso es lo que impide que la conversación se quede colgada
 * diciendo «voy a mirar la agenda» sin mirar nada.
 *
 * El problema es que ese detalle no está documentado para el punto de entrada
 * compatible de Gemini. Si Gemini lo rechazara, el relevo funcionaría en las
 * dos primeras vueltas y fallaría justo en la última: el síntoma sería un bot
 * que contesta bien casi siempre y se cae en la conversación que importa, la
 * que acaba en una cita. Eso hay que saberlo ANTES, con una conversación
 * inventada, no con un paciente delante.
 *
 * También sirve el día que algo deje de ir sin que hayamos tocado nada: a los
 * modelos los retiran, las claves caducan y los cupos se agotan. Esto dice en
 * diez segundos si el problema es la clave, el modelo, la red o el cupo.
 *
 * No gasta casi nada: cuatro llamadas cortas por proveedor.
 */

import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const RAIZ = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');

/* ── El .env, leído a mano ─────────────────────────────────────────── */

/*
 * A mano y sin dotenv a propósito: este archivo se ejecuta cuando algo ya está
 * raro, y entonces no se quiere que dependa de que `npm install` haya ido bien.
 */
const rutaEnv = process.argv.find((a) => a.startsWith('--env='))?.slice(6) ?? path.join(RAIZ, '.env');
let crudo = '';
try {
  crudo = fs.readFileSync(rutaEnv, 'utf8');
} catch {
  console.error(`No encontré el .env en ${rutaEnv}`);
  process.exit(1);
}

function del(nombre) {
  const linea = crudo.match(new RegExp(`^\\s*${nombre}\\s*=(.*)$`, 'm'));
  if (!linea) return '';
  return linea[1].trim().replace(/^["']|["']$/g, '');
}

/** Las claves no se imprimen: solo su huella, que no sirve para usarlas. */
const huella = (clave) => `${clave.length} caracteres, empieza por «${clave.slice(0, 4)}»`;

/* ── Los proveedores, igual que los arma el servidor ───────────────── */

const PROVEEDORES = {
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    clave: () => del('GROQ_API_KEY'),
    modelo: () => del('GROQ_MODEL') || 'openai/gpt-oss-120b',
    inventado: 'modelo-que-no-existe-9.9',
  },
  gemini: {
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    clave: () => del('GEMINI_API_KEY'),
    modelo: () => del('GEMINI_MODEL') || 'gemini-3.8-flash',
    inventado: 'gemini-que-no-existe-9.9',
  },
};

const pedidos = (del('IA_PROVEEDORES') || 'groq,gemini')
  .split(',')
  .map((n) => n.trim().toLowerCase())
  .filter((n) => n in PROVEEDORES);

const cadena = [];
for (const nombre of pedidos) {
  if (cadena.some((p) => p.nombre === nombre)) continue;
  const clave = PROVEEDORES[nombre].clave();
  cadena.push({ nombre, ...PROVEEDORES[nombre], clave, modelo: PROVEEDORES[nombre].modelo() });
}

/* ── Las herramientas, con la forma de las de verdad ───────────────── */

/*
 * Son tres de las siete que lleva el bot, elegidas porque entre ellas usan
 * TODO lo que nuestros esquemas usan: campos opcionales, campos obligatorios y
 * una lista cerrada de valores. Si el proveedor acepta estas tres, acepta las
 * siete. Van copiadas y no importadas del código porque el código es
 * TypeScript y esto tiene que poder ejecutarse sin compilar nada.
 */
const T = (d) => ({ type: 'string', description: d });
const HERRAMIENTAS = [
  {
    type: 'function',
    function: {
      name: 'ver_horarios_libres',
      description:
        'Mira qué horas están libres de verdad en la agenda del centro. Úsala SIEMPRE antes de ' +
        'decirle una hora a la persona: nunca te inventes horarios.',
      parameters: {
        type: 'object',
        properties: {
          fecha: T('El día que pidieron. Preferiblemente YYYY-MM-DD; si no la sabes, como la dijo la persona («mañana»).'),
          tratamiento: T('El tratamiento que nombraron, si nombraron uno. Cambia cuánto dura la cita.'),
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'agendar',
      description: 'Crea la cita en la agenda del centro. Úsala solo cuando tengas día y hora.',
      parameters: {
        type: 'object',
        properties: {
          nombre: T('Nombre y apellido de quien viene a la cita.'),
          fecha: T('El día de la cita.'),
          hora: T('La hora de la cita, en 12 o en 24 horas.'),
          tratamiento: T('El tratamiento, si lo nombraron.'),
          telefono: T('Solo si la persona escribió un teléfono.'),
          cedula: T('La cédula, SOLO si la escribió en el chat.'),
        },
        required: ['nombre', 'fecha', 'hora'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'datos_del_centro',
      description: 'La dirección, el horario o la lista de tratamientos del centro.',
      parameters: {
        type: 'object',
        properties: {
          que: {
            type: 'string',
            enum: ['direccion', 'horario', 'tratamientos'],
            description: 'Qué dato hace falta.',
          },
        },
        required: ['que'],
      },
    },
  },
];

const SISTEMA =
  'Eres quien atiende el WhatsApp de Clinilaser, un centro de tricología en Pasto. ' +
  'Usa las herramientas antes de afirmar horarios. Contesta corto y en español.';

/*
 * Para la pregunta SIN herramientas hay que quitarle también la frase que le
 * manda usarlas, y esto lo enseñó la primera ejecución de verdad: con
 * «usa las herramientas» y la lista vacía, el gpt-oss de Groq intentó llamar a
 * una herramienta suya de serie (`web.run`) y Groq rechazó la petición entera
 * con un 400 «Tool choice is none, but model called a tool».
 *
 * O sea que el fallo era de la prueba, no del servidor: se le pedía una cosa y
 * se le quitaba con qué hacerla. Pero deja una lección que vale para el código:
 * una llamada de solo texto a este modelo puede acabar en 400 si el prompt
 * invita a usar herramientas que no van en la petición.
 */
const SISTEMA_SOLO_TEXTO =
  'Eres quien atiende el WhatsApp de Clinilaser, un centro de tricología en Pasto. ' +
  'Contesta corto y en español, con lo que sepas y sin consultar nada.';

const DE_PACIENTE = (t) => ({ role: 'user', content: `Mensaje del paciente:\n"""\n${t}\n"""` });

/*
 * La conversación de la ÚLTIMA vuelta, armada como la arma el bot: su turno con
 * `content: null` y la llamada dentro, y debajo el resultado de la herramienta.
 * Esta forma es la otra mitad de lo que hay que comprobar: un proveedor puede
 * aceptar `tool_choice: 'none'` y atragantarse con un turno sin texto.
 */
const HISTORIAL = [
  { role: 'system', content: SISTEMA },
  DE_PACIENTE('quiero una cita para mañana en la tarde'),
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_0',
        type: 'function',
        function: { name: 'ver_horarios_libres', arguments: '{"fecha":"mañana"}' },
      },
    ],
  },
  {
    role: 'tool',
    tool_call_id: 'call_0',
    content: 'Libres mañana: 2:00 p. m., 3:00 p. m. y 5:00 p. m. La valoración dura 45 minutos.',
  },
];

/* ── Una llamada ───────────────────────────────────────────────────── */

async function llamar(proveedor, cuerpo, comoAutenticar = 'bearer') {
  const cabeceras = { 'content-type': 'application/json' };
  if (comoAutenticar === 'bearer') cabeceras.authorization = `Bearer ${proveedor.clave}`;
  else cabeceras['x-goog-api-key'] = proveedor.clave;

  const t0 = Date.now();
  let r;
  try {
    r = await fetch(proveedor.url, {
      method: 'POST',
      headers: cabeceras,
      body: JSON.stringify({ model: proveedor.modelo, temperature: 0.2, ...cuerpo }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (e) {
    return { red: `${e?.name ?? 'error'}${e?.cause?.code ? '/' + e.cause.code : ''}`, ms: Date.now() - t0 };
  }

  const texto = await r.text();
  let leido = null;
  try {
    leido = JSON.parse(texto);
  } catch {}
  const mensaje = leido?.choices?.[0]?.message ?? null;
  return {
    estado: r.status,
    ms: Date.now() - t0,
    mensaje,
    llamadas: mensaje?.tool_calls ?? [],
    tokens: leido?.usage?.total_tokens ?? null,
    /*
     * Igual que en el servidor: del error solo el tipo, nunca el cuerpo entero,
     * y mirando dentro del array porque Gemini envuelve así sus 404. Esta línea
     * tiene que decir la verdad: es la que enseña cómo se va a leer el fallo en
     * la bandeja de WhatsApp cuando pase de verdad.
     */
    error: (() => {
      const malo = (Array.isArray(leido) ? leido[0]?.error : leido?.error) ?? null;
      if (!malo) return null;
      const partes = [malo.type, malo.status, typeof malo.code === 'string' ? malo.code : null];
      if (r.status === 404 && typeof malo.message === 'string') {
        partes.push(malo.message.replace(/\s+/g, ' ').slice(0, 140));
      }
      return partes.filter(Boolean).join('/') || 'sin detalle';
    })(),
    recorte: texto.slice(0, 200),
  };
}

/** Lo que el modelo razona no se enseña, pero sí cuánto cupo de salida pide. */
const PRESUPUESTO = { max_completion_tokens: 400 + 1024, reasoning_effort: 'low' };

function contar(r) {
  if (r.red) return `NO HUBO RED (${r.red}) en ${r.ms} ms`;
  if (r.estado !== 200) return `HTTP ${r.estado} ${r.error ?? ''} — ${r.recorte}`;
  const pedidas = r.llamadas.length
    ? r.llamadas.map((l) => l.function?.name).join(', ')
    : 'ninguna';
  const texto = (r.mensaje?.content ?? '').replace(/\s+/g, ' ').slice(0, 70);
  return `HTTP 200 en ${r.ms} ms · herramientas: ${pedidas} · texto: «${texto}» · ${r.tokens ?? '?'} tokens`;
}

/* ── El recorrido ──────────────────────────────────────────────────── */

let malos = 0;
let probados = 0;
const resumen = [];

console.log(`\nLeyendo ${rutaEnv}`);
console.log(`Orden configurado: ${pedidos.join(' → ') || '(ninguno)'}\n`);

for (const proveedor of cadena) {
  console.log('='.repeat(72));
  console.log(`${proveedor.nombre.toUpperCase()} · modelo ${proveedor.modelo}`);
  if (!proveedor.clave) {
    console.log('  · sin clave en el .env: este proveedor no entra en la cadena.\n');
    resumen.push(`${proveedor.nombre}: sin clave`);
    continue;
  }
  console.log(`  clave: ${huella(proveedor.clave)}`);
  probados += 1;

  /*
   * La autenticación se decide con la primera pregunta. Google emite claves de
   * dos formas distintas —las de AI Studio empiezan por «AIza» y las nuevas por
   * «AQ.»— y no está dicho en ninguna parte que las dos se manden igual. Si
   * `Bearer` no vale, se prueba la cabecera propia de Google y se avisa, porque
   * entonces hay que cambiarlo en `groq.ts`.
   */
  let como = 'bearer';
  let primera = await llamar(proveedor, { ...PRESUPUESTO, messages: [{ role: 'system', content: SISTEMA_SOLO_TEXTO }, DE_PACIENTE('hola, ¿a qué hora abren?')] });
  if (!primera.red && (primera.estado === 401 || primera.estado === 403)) {
    const conCabecera = await llamar(
      proveedor,
      { ...PRESUPUESTO, messages: [{ role: 'system', content: SISTEMA_SOLO_TEXTO }, DE_PACIENTE('hola, ¿a qué hora abren?')] },
      'x-goog',
    );
    if (conCabecera.estado === 200) {
      como = 'x-goog';
      primera = conCabecera;
      console.log('  OJO: con «Authorization: Bearer» devolvió ' + primera.estado + ' y con «x-goog-api-key» sí contesta.');
      console.log('       Hay que cambiar la cabecera de este proveedor en src/server/modules/asistente/groq.ts.');
      malos += 1;
    }
  }

  console.log(`\n  1) texto pelado          → ${contar(primera)}`);
  const bien1 = primera.estado === 200 && (primera.mensaje?.content ?? '').trim().length > 0;
  if (!bien1) malos += 1;

  const conAuto = await llamar(proveedor, {
    ...PRESUPUESTO,
    messages: [{ role: 'system', content: SISTEMA }, DE_PACIENTE('quiero una cita para mañana en la tarde')],
    tools: HERRAMIENTAS,
    tool_choice: 'auto',
  }, como);
  console.log(`  2) elige herramienta     → ${contar(conAuto)}`);
  const bien2 = conAuto.estado === 200 && conAuto.llamadas.length > 0;
  if (!bien2) malos += 1;
  if (bien2) {
    const comoVienen = typeof conAuto.llamadas[0].function?.arguments;
    console.log(`     · los argumentos vienen como ${comoVienen}${comoVienen === 'object' ? ' (ya desmenuzados; el servidor lo aguanta)' : ''}`);
    /*
     * El turno crudo, tal cual lo devolvió el proveedor. Esto es lo que hay que
     * mirar cuando un proveedor exige que se le devuelva algo suyo: Gemini 3
     * manda en cada llamada a herramienta una firma de su razonamiento y
     * rechaza la vuelta siguiente si no se la devuelves. Si nuestro código
     * reconstruye el turno a partir del nombre y los argumentos, esa firma se
     * pierde por el camino y la conversación se corta en la segunda vuelta.
     * Aquí se ve si viene y con qué nombre.
     */
    console.log(`     · turno crudo: ${JSON.stringify(conAuto.mensaje).slice(0, 260)}`);
  }

  /*
   * La última vuelta se prueba con el turno DE VERDAD que acabamos de recibir,
   * no con uno escrito a mano. Un historial inventado se parece al real pero no
   * lleva lo que el proveedor metió dentro, y entonces la prueba falla (o pasa)
   * por un motivo que en producción no existe.
   */
  const turnoDelModelo = bien2 ? conAuto.mensaje : HISTORIAL[2];
  const historialReal = [
    HISTORIAL[0],
    HISTORIAL[1],
    turnoDelModelo,
    {
      role: 'tool',
      tool_call_id: turnoDelModelo?.tool_calls?.[0]?.id ?? 'call_0',
      content: HISTORIAL[3].content,
    },
  ];

  const cerrada = await llamar(proveedor, {
    ...PRESUPUESTO,
    messages: historialReal,
    tools: HERRAMIENTAS,
    tool_choice: 'none',
  }, como);
  console.log(`  3) última vuelta («none»)→ ${contar(cerrada)}`);
  const bien3 =
    cerrada.estado === 200 &&
    cerrada.llamadas.length === 0 &&
    (cerrada.mensaje?.content ?? '').trim().length > 0;
  if (!bien3) {
    malos += 1;
    const conAutoFinal = await llamar(proveedor, {
      ...PRESUPUESTO,
      messages: historialReal,
      tools: HERRAMIENTAS,
      tool_choice: 'auto',
    }, como);
    console.log(`     · el MISMO historial con «auto» → ${contar(conAutoFinal)}`);
    /*
     * El diagnóstico solo vale si los dos intentos se diferencian en algo. La
     * primera ejecución de verdad escribió aquí «lo que no le vale es el
     * historial» cuando lo que pasaba era que el modelo estaba retirado y los
     * dos fallaban con el mismo 404: una conclusión inventada sobre un detalle
     * fino tapando la causa de verdad, que estaba a la vista dos líneas arriba.
     */
    if (conAutoFinal.estado === 200) {
      console.log('     · o sea: el historial le vale, lo que no acepta es cerrar la elección.');
    } else if (conAutoFinal.estado === cerrada.estado || conAutoFinal.red) {
      console.log(
        '     · los dos fallan igual, así que esto no dice nada de la elección cerrada:' +
          ' la causa es la de arriba (modelo, clave, cupo o red).',
      );
    } else {
      console.log('     · o sea: lo que no le vale es el historial con la llamada dentro.');
    }
  }

  {
    /*
     * EL HISTORIAL APLANADO. Se prueba SIEMPRE, no solo cuando algo falla.
     *
     * Es el camino que toma el relevo cuando cambia de proveedor a mitad de
     * conversación: lo que Groq devolvió en la primera vuelta nunca va a llevar
     * la firma que Gemini exige en la segunda, así que el turno con la llamada
     * se convierte en una frase normal y el resultado se cuenta como un dato
     * más. Se pierde la forma, no el contenido.
     *
     * Y por eso se prueba siempre: es justo el camino que NO se recorre cuando
     * todo va bien, o sea el que se rompe sin que nadie se entere hasta el día
     * que hace falta.
     *
     * Si al proveedor no le vale el historial con la llamada a herramienta
     * dentro, queda aplanarlo: se le quita el turno con la llamada y el
     * resultado se le cuenta como un dato más. Se pierde la forma, no el
     * contenido — el modelo sigue sabiendo qué horas hay libres—, y es la única
     * salida cuando el relevo cambia de proveedor A MITAD de conversación: lo
     * que Groq devolvió en la primera vuelta nunca va a llevar lo que Gemini
     * pide en la segunda, por mucho que lo guardemos.
     */
    const aplanado = await llamar(proveedor, {
      ...PRESUPUESTO,
      messages: [
        HISTORIAL[0],
        HISTORIAL[1],
        { role: 'assistant', content: 'Déjame mirar la agenda.' },
        {
          role: 'user',
          content:
            'Dato del sistema (no es la persona quien lo escribe, no lo repitas literal): ' +
            HISTORIAL[3].content,
        },
      ],
      tools: HERRAMIENTAS,
      tool_choice: 'none',
    }, como);
    console.log(`  3b) historial aplanado   → ${contar(aplanado)}`);
    const bien3b = aplanado.estado === 200 && (aplanado.mensaje?.content ?? '').trim().length > 0;
    if (!bien3b) {
      malos += 1;
      console.log('     · sin esto, el relevo a mitad de conversación no puede funcionar en este proveedor.');
    } else {
      console.log('     · o sea: el relevo puede cruzar de proveedor a mitad de conversación.');
    }
  }

  /*
   * ¿Y si el modelo manda `null` en un campo opcional?
   *
   * No es un «¿y si?»: pasó en la primera ejecución de verdad. El modelo de
   * Groq contestó `{"fecha":"mañana","tratamiento":null}` y Groq rechazó la
   * petición ENTERA con un 400, porque nuestro esquema dice que ese campo es un
   * texto y `null` no lo es. En el chat eso sale como «en este momento no puedo
   * atenderte»: una caída que no ha ocurrido.
   *
   * El arreglo es admitir el nulo en el esquema. Lo que hay que saber antes de
   * escribirlo es si los DOS proveedores aceptan la forma estándar de decirlo
   * —`type: ['string','null']`—, porque el validador de esquemas de Gemini es
   * más estrecho que el de Groq y podría rechazarla.
   */
  const conNulo = JSON.parse(JSON.stringify(HERRAMIENTAS));
  for (const h of conNulo) {
    for (const [campo, def] of Object.entries(h.function.parameters.properties)) {
      if (!(h.function.parameters.required ?? []).includes(campo) && def.type === 'string') {
        def.type = ['string', 'null'];
      }
    }
  }
  const nulos = await llamar(proveedor, {
    ...PRESUPUESTO,
    messages: [{ role: 'system', content: SISTEMA }, DE_PACIENTE('quiero una cita para mañana en la tarde')],
    tools: conNulo,
    tool_choice: 'auto',
  }, como);
  console.log(`  4) esquema que admite nulo → ${contar(nulos)}`);
  if (nulos.estado !== 200) {
    malos += 1;
    console.log('     · este proveedor NO acepta «type: [string, null]»: hay que decirlo de otra forma para él.');
  } else {
    console.log('     · acepta el esquema que admite nulo, que es como se arregla el 400 de antes.');
  }

  /*
   * Qué modelos acepta ESTA clave, que no es lo mismo que los que salen en la
   * documentación: el `gemini-2.5-flash` que pusimos primero ya estaba retirado
   * para las claves nuevas. Tenerlo a mano aquí ahorra el viaje a la consola de
   * Google el día que retiren el que estemos usando.
   */
  try {
    const lista = await fetch(proveedor.url.replace('/chat/completions', '/models'), {
      headers:
        como === 'bearer'
          ? { authorization: `Bearer ${proveedor.clave}` }
          : { 'x-goog-api-key': proveedor.clave },
      signal: AbortSignal.timeout(20_000),
    });
    const datos = await lista.json();
    const nombres = (datos?.data ?? [])
      .map((m) => String(m.id).replace(/^models\//, ''))
      .filter((n) => /flash|lite|oss|instant/i.test(n) && !/embedding|image|tts|audio|live/i.test(n));
    console.log(`     · modelos que acepta esta clave (los rápidos): ${nombres.slice(0, 8).join(', ') || '(no los pude listar)'}`);
  } catch {
    console.log('     · no pude listar los modelos de esta clave.');
  }

  const inventado = await llamar(proveedor, { ...PRESUPUESTO, model: proveedor.inventado, messages: [{ role: 'user', content: 'hola' }] }, como);
  console.log(`  5) con un modelo falso   → ${contar(inventado)}`);
  console.log(`     · así se leería en la bandeja: «HTTP ${inventado.estado ?? '—'} ${inventado.error ?? 'sin detalle'}»`);

  resumen.push(
    `${proveedor.nombre}: ${[bien1 && 'texto', bien2 && 'herramientas', bien3 && 'última vuelta'].filter(Boolean).join(' + ') || 'NADA'}` +
      (bien1 && bien2 && bien3 ? ` · ~${Math.round((primera.ms + conAuto.ms + cerrada.ms) / 3)} ms de media` : ''),
  );
  console.log('');
}

console.log('='.repeat(72));
console.log('RESUMEN');
for (const r of resumen) console.log('  · ' + r);
/*
 * «Ningún proveedor con clave» NO es un «todo bien»: es que no se probó nada, y
 * confundir las dos cosas es justo lo que haría que esto diera tranquilidad sin
 * haber comprobado una sola llamada.
 */
if (probados === 0) {
  console.log('\nNo había ninguna clave en el .env, así que no se probó NADA.\n');
  process.exit(1);
}
console.log(
  malos === 0
    ? '\nTodo lo que el bot le pide al modelo funciona en los proveedores configurados.\n'
    : `\n${malos} comprobación(es) sin pasar. Mira arriba cuál: hay que arreglarlo antes de confiar el relevo.\n`,
);
process.exit(malos === 0 ? 0 : 1);
