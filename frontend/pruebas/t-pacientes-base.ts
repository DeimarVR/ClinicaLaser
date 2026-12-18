/*
 * Búsqueda de pacientes (GET /api/patients) contra la base de VERDAD.
 *
 * Pruebas adversariales: lo que más importa aquí no es que la búsqueda
 * encuentre, sino que NO devuelva a quien no es. En una clínica un falso
 * positivo termina con la cita agendada en la ficha del paciente equivocado;
 * un falso negativo solo obliga a escribir el nombre completo.
 *
 * La suite siembra sus propios pacientes con ids `pac_x…` y los borra al
 * terminar. NUNCA toca los `pac_t…` de otras suites: todas las comprobaciones
 * se hacen sobre ids propios, no sobre el contenido completo de la tabla, para
 * no depender de lo que otros agentes tengan sembrado en paralelo.
 */
import { prisma } from './dobles/prisma.ts';
import { GET as listar } from '../src/app/api/patients/route.ts';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

/*
 * Limitaciones conocidas: se documenta el comportamiento REAL de hoy sin
 * contarlo como fallo. Si alguien arregla los acentos, estas líneas pasan a
 * decir «YA SIRVE» en vez de romper la suite.
 */
let limitaciones = 0;
function limitacion(encontrado: boolean, texto: string, extra = '') {
  if (encontrado) {
    console.log('  YA SIRVE', texto, extra);
  } else {
    console.log('  HOY NO  ', texto, extra);
    limitaciones += 1;
  }
}

const TOKEN = jwt.sign({ sub: 'u1', role: 'ADMIN', email: 'a@a.co' }, 'prueba');

interface Opciones {
  q?: string;
  active?: 'true' | 'false';
  take?: number;
  skip?: number;
  /** `null` = sin encabezado Authorization. */
  token?: string | null;
}

interface Resultado {
  status: number;
  ids: string[];
  nombres: string[];
  total: number;
  take: number;
  skip: number;
  cuerpo: Record<string, unknown>;
}

/** Llama al GET real de la ruta y normaliza la respuesta. */
async function pedir(opciones: Opciones = {}): Promise<Resultado> {
  const params = new URLSearchParams();
  // `q` se escribe incluso cuando viene vacía: así se puede probar `?q=`.
  if (opciones.q !== undefined) params.set('q', opciones.q);
  if (opciones.active !== undefined) params.set('active', opciones.active);
  if (opciones.take !== undefined) params.set('take', String(opciones.take));
  if (opciones.skip !== undefined) params.set('skip', String(opciones.skip));

  const token = opciones.token === undefined ? TOKEN : opciones.token;
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;

  const respuesta = await listar(
    new NextRequest(`http://x/api/patients?${params.toString()}`, { headers }) as never,
    {} as never,
  );
  const cuerpo = (await respuesta.json()) as {
    items?: Array<{ id: string; fullName: string }>;
    total?: number;
    take?: number;
    skip?: number;
  };
  const items = cuerpo.items ?? [];
  return {
    status: respuesta.status,
    ids: items.map((p) => p.id),
    nombres: items.map((p) => p.fullName),
    total: cuerpo.total ?? -1,
    take: cuerpo.take ?? -1,
    skip: cuerpo.skip ?? -1,
    cuerpo: cuerpo as Record<string, unknown>,
  };
}

/** Busca por nombre con el mismo contrato que usa el buscador del panel. */
const buscar = async (q: string) => pedir({ q, active: 'true', take: 50 });

/** Solo los ids sembrados por esta suite, para no mirar lo de otros agentes. */
const mios = (r: Resultado) => r.ids.filter((id) => id.startsWith('pac_x')).sort();

/* --------------------------------------------------------------------------
 * Siembra
 * ----------------------------------------------------------------------- */

const PACIENTES = [
  // Dos Juan Moncayo: uno con segundo nombre y apellido de madre, otro escueto.
  { id: 'pac_x1', fullName: 'Juan David Moncayo Muñoz', doc: '1098700001', tel: '573009100004' },
  { id: 'pac_x2', fullName: 'Juan Moncayo', doc: '1098700002', tel: '573009100005' },
  { id: 'pac_x3', fullName: 'Ana Lucía Benavides', doc: '1098700003', tel: '573009100006' },
  { id: 'pac_x4', fullName: 'Ana Muñoz', doc: '1098700004', tel: '573009100007' },
  { id: 'pac_x5', fullName: 'María José Rosero', doc: '1098700005', tel: '573009100008' },
  { id: 'pac_x6', fullName: 'Nelly Muñoz Ortíz', doc: '1098700006', tel: '573009100009' },
  // Apellido compuesto sin tildes: el control positivo de «todas las palabras».
  { id: 'pac_x7', fullName: 'José Luis De La Cruz', doc: '1098700007', tel: '573009100010' },
  // Inactiva: comprueba el filtro `active`. Comparte el apellido Moncayo a
  // propósito, para que se vea entrar y salir de los resultados.
  {
    id: 'pac_x8',
    fullName: 'Carmen Moncayo Pérez',
    doc: '1098700008',
    tel: '573009100011',
    active: false,
  },
  // «Mariana» contiene «ana» como subcadena: sirve para medir cuánto de más
  // devuelve un `contains` que no respeta los límites de palabra.
  { id: 'pac_x9', fullName: 'Mariana Rosero Bastidas', doc: '1098700009', tel: '573009100012' },
];

async function sembrar() {
  // Por si una corrida anterior murió a medias. Solo ids propios.
  await prisma.patient.deleteMany({ where: { id: { startsWith: 'pac_x' } } });
  for (const p of PACIENTES) {
    await prisma.patient.create({
      data: {
        id: p.id,
        fullName: p.fullName,
        documentId: p.doc,
        phone: p.tel,
        // Sin guion bajo a propósito: el correo es otro `contains`, y si los
        // correos sembrados llevaran «_» la prueba del comodín «_» encontraría
        // fichas por el camino legítimo y dejaría de medir lo que mide.
        email: `${p.id.replace('_', '')}@correo.co`,
        publicToken: `tok_${p.id}`,
        active: p.active ?? true,
      },
    });
  }
}

async function limpiar() {
  await prisma.patient.deleteMany({ where: { id: { startsWith: 'pac_x' } } });
}

/* --------------------------------------------------------------------------
 * Pruebas
 * ----------------------------------------------------------------------- */

async function pruebas() {
  console.log('1) Nombre y apellido, en cualquier orden');
  {
    const r = await buscar('Juan Moncayo');
    ok(
      r.ids.includes('pac_x2'),
      '«Juan Moncayo» encuentra a Juan Moncayo',
      JSON.stringify(r.nombres),
    );
    ok(
      r.ids.includes('pac_x1'),
      '  y también a «Juan David Moncayo Muñoz»: el segundo nombre ya no lo esconde',
      JSON.stringify(r.nombres),
    );
  }
  {
    const r = await buscar('moncayo juan');
    ok(
      r.ids.includes('pac_x1') && r.ids.includes('pac_x2'),
      'el orden de las palabras da igual: «moncayo juan» trae a los dos',
      JSON.stringify(r.nombres),
    );
  }
  {
    // Solo el apellido. La inactiva (pac_x8) no debe salir porque se pide
    // active=true, no porque la búsqueda no la encuentre.
    const r = await buscar('moncayo');
    ok(
      r.ids.includes('pac_x1') && r.ids.includes('pac_x2'),
      'solo el apellido trae a todos los Moncayo activos',
      JSON.stringify(mios(r)),
    );
  }
  {
    const r = await buscar('benavides');
    ok(
      mios(r).join() === 'pac_x3',
      'un apellido poco común trae exactamente a una',
      JSON.stringify(mios(r)),
    );
  }
  {
    const r = await buscar('juan');
    ok(
      r.ids.includes('pac_x1') && r.ids.includes('pac_x2'),
      'solo el nombre de pila trae a los Juan',
      JSON.stringify(mios(r)),
    );
    ok(
      !r.ids.includes('pac_x3'),
      '  y no arrastra a quien no se llama Juan',
      JSON.stringify(mios(r)),
    );
  }

  console.log('\n2) Exigir TODAS las palabras (lo que evita el falso positivo)');
  {
    // Esto es el corazón del cambio: «juan rosero» son dos personas distintas
    // mezcladas. Devolver a un Juan Moncayo aquí es exactamente el error que
    // acaba con la cita en la ficha equivocada.
    const r = await buscar('juan rosero');
    ok(
      !r.ids.includes('pac_x1') && !r.ids.includes('pac_x2'),
      '«juan rosero» NO devuelve a ningún Juan Moncayo',
      JSON.stringify(mios(r)),
    );
    ok(
      !r.ids.includes('pac_x5'),
      '  ni a María José Rosero, que no es Juan',
      JSON.stringify(mios(r)),
    );
    ok(
      mios(r).length === 0,
      '  no hay ningún Juan Rosero sembrado: cero resultados',
      JSON.stringify(mios(r)),
    );
  }
  {
    const r = await buscar('ana benavides');
    ok(
      mios(r).join() === 'pac_x3',
      '«ana benavides» solo trae a Ana Lucía Benavides',
      JSON.stringify(mios(r)),
    );
    ok(
      !r.ids.includes('pac_x4'),
      '  y no a Ana Muñoz, que comparte el nombre',
      JSON.stringify(mios(r)),
    );
  }
  {
    // Tres palabras, todas obligatorias.
    const r = await buscar('juan david moncayo');
    ok(
      mios(r).join() === 'pac_x1',
      'tres palabras siguen siendo todas obligatorias',
      JSON.stringify(mios(r)),
    );
  }
  {
    // Consecuencia conocida de `contains` sin límites de palabra: «ana» cae
    // dentro de «Mariana». No es un fallo del cambio nuevo —el `contains` ya
    // era así— y el panel muestra el nombre completo, así que la recepcionista
    // distingue. Se deja escrito para que no sorprenda.
    const r = await buscar('ana rosero');
    ok(
      r.ids.includes('pac_x9'),
      '«ana rosero» trae a «Mariana Rosero»: `contains` no respeta límites de palabra',
      JSON.stringify(mios(r)),
    );
    ok(
      !r.ids.includes('pac_x5'),
      '  pero no a María José Rosero, que no tiene «ana»',
      JSON.stringify(mios(r)),
    );
  }

  console.log('\n3) Mayúsculas y minúsculas mezcladas');
  {
    const a = await buscar('JUAN MONCAYO');
    const b = await buscar('juan moncayo');
    const c = await buscar('jUaN mOnCaYo');
    ok(
      mios(a).join() === mios(b).join(),
      'TODO EN MAYÚSCULAS da lo mismo que en minúsculas',
      JSON.stringify(mios(a)),
    );
    ok(mios(c).join() === mios(b).join(), 'y mezclado también', JSON.stringify(mios(c)));
  }
  {
    const r = await buscar('BENAVIDES');
    ok(mios(r).join() === 'pac_x3', 'un apellido en mayúsculas encuentra la ficha en minúsculas');
  }

  console.log('\n4) Tildes y eñe — LIMITACIÓN CONOCIDA');
  /*
   * Postgres compara los acentos como caracteres distintos: `ILIKE '%munoz%'`
   * no encuentra «Muñoz». La ruta usa `contains` + `mode: 'insensitive'`, que
   * Prisma traduce a ILIKE, así que solo arregla las mayúsculas, no los
   * acentos. En Colombia nadie teclea las tildes al buscar, así que esto es un
   * FALSO NEGATIVO real y frecuente —no peligroso, pero molesto—.
   * Se documenta el comportamiento de hoy en vez de fingir que funciona.
   */
  {
    const conTilde = await buscar('muñoz');
    ok(
      conTilde.ids.includes('pac_x4') && conTilde.ids.includes('pac_x6'),
      'control positivo: CON eñe sí encuentra a las Muñoz',
      JSON.stringify(mios(conTilde)),
    );
    const sinTilde = await buscar('munoz');
    limitacion(
      sinTilde.ids.includes('pac_x4'),
      '«munoz» (sin eñe) encuentra a «Ana Muñoz»',
      JSON.stringify(mios(sinTilde)),
    );
    // Lo importante para la seguridad del paciente: falle o no, nunca trae a
    // alguien que no sea un Muñoz.
    ok(
      sinTilde.ids.every((id) => ['pac_x1', 'pac_x4', 'pac_x6'].includes(id)),
      '  y en todo caso no devuelve a quien no es Muñoz (falso negativo, no positivo)',
      JSON.stringify(mios(sinTilde)),
    );
  }
  {
    const r = await buscar('maria jose');
    limitacion(
      r.ids.includes('pac_x5'),
      '«maria jose» (sin tildes) encuentra a «María José Rosero»',
      JSON.stringify(mios(r)),
    );
    const conTildes = await buscar('maría josé');
    ok(
      conTildes.ids.includes('pac_x5'),
      '  con tildes sí la encuentra',
      JSON.stringify(mios(conTildes)),
    );
  }
  {
    const r = await buscar('ortiz');
    limitacion(
      r.ids.includes('pac_x6'),
      '«ortiz» (sin tilde) encuentra a «Nelly Muñoz Ortíz»',
      JSON.stringify(mios(r)),
    );
  }
  {
    const r = await buscar('lucia benavides');
    limitacion(
      r.ids.includes('pac_x3'),
      '«lucia benavides» encuentra a «Ana Lucía Benavides»',
      JSON.stringify(mios(r)),
    );
  }
  {
    // Este apellido compuesto NO lleva tildes, así que sirve de control: lo que
    // falla arriba son los acentos, no las palabras sueltas ni las preposiciones.
    const r = await buscar('de la cruz');
    ok(
      mios(r).join() === 'pac_x7',
      '«de la cruz» (cuatro palabras, sin tildes) sí funciona',
      JSON.stringify(mios(r)),
    );
  }
  {
    const r = await buscar('cruz jose');
    limitacion(
      r.ids.includes('pac_x7'),
      '«cruz jose» encuentra a «José Luis De La Cruz»',
      JSON.stringify(mios(r)),
    );
    const conTilde = await buscar('cruz josé');
    ok(
      conTilde.ids.includes('pac_x7'),
      '  «cruz josé» con tilde sí lo encuentra',
      JSON.stringify(mios(conTilde)),
    );
  }

  console.log('\n5) Cédula y teléfono');
  {
    const r = await buscar('1098700003');
    ok(
      mios(r).join() === 'pac_x3',
      'la cédula completa trae a una sola persona',
      JSON.stringify(mios(r)),
    );
  }
  {
    // Fragmento que solo aparece en una cédula: la recepcionista suele teclear
    // los últimos dígitos de la que le dictan.
    const r = await buscar('700007');
    ok(mios(r).join() === 'pac_x7', 'un trozo de cédula también busca', JSON.stringify(mios(r)));
  }
  {
    const r = await buscar('09870000');
    ok(
      mios(r).length >= 8,
      'un prefijo común de cédula trae a varios, no a cero',
      JSON.stringify(mios(r)),
    );
  }
  {
    const r = await buscar('573009100008');
    ok(
      mios(r).join() === 'pac_x5',
      'el teléfono completo trae a una sola persona',
      JSON.stringify(mios(r)),
    );
  }
  {
    const r = await buscar('0007');
    ok(
      r.ids.includes('pac_x7'),
      'los últimos dígitos del teléfono también buscan',
      JSON.stringify(mios(r)),
    );
  }
  {
    // El correo se compara con el texto entero y sin mirar mayúsculas.
    const r = await buscar('PACX6@CORREO.CO');
    ok(
      mios(r).join() === 'pac_x6',
      'el correo busca en mayúsculas o minúsculas',
      JSON.stringify(mios(r)),
    );
  }
  {
    // Un número que no es de nadie no debe devolver a nadie: el peor error
    // posible aquí sería caer en «devuelvo lo que haya».
    const r = await buscar('9999999999');
    ok(
      mios(r).length === 0,
      'una cédula que no existe devuelve cero, no «lo más parecido»',
      JSON.stringify(mios(r)),
    );
  }

  console.log('\n6) Filtro active');
  {
    const activos = await pedir({ q: 'moncayo', active: 'true', take: 50 });
    ok(
      !activos.ids.includes('pac_x8'),
      'active=true esconde a la paciente inactiva',
      JSON.stringify(mios(activos)),
    );
    ok(
      activos.ids.includes('pac_x1'),
      '  y sigue trayendo a los activos',
      JSON.stringify(mios(activos)),
    );

    const inactivos = await pedir({ q: 'moncayo', active: 'false', take: 50 });
    ok(
      mios(inactivos).join() === 'pac_x8',
      'active=false trae SOLO a la inactiva',
      JSON.stringify(mios(inactivos)),
    );

    const todos = await pedir({ q: 'moncayo', take: 50 });
    ok(
      todos.ids.includes('pac_x8') && todos.ids.includes('pac_x1'),
      'sin el parámetro vienen activos e inactivos',
      JSON.stringify(mios(todos)),
    );
  }
  {
    // `active` solo entiende las dos palabras: no se adivina nada.
    const r = await pedir({ q: 'moncayo', active: 'si' as 'true', take: 50 });
    ok(r.status === 422, 'un active=si se rechaza con 422 en vez de adivinar', String(r.status));
  }

  console.log('\n7) take, skip y búsquedas demasiado anchas');
  {
    const r = await pedir({ q: 'a', active: 'true', take: 3 });
    ok(r.ids.length === 3, 'take=3 devuelve 3 fichas y no más', String(r.ids.length));
    ok(r.take === 3, '  y la respuesta repite el take que se pidió', String(r.take));
    ok(
      r.total >= r.ids.length,
      '  el total cuenta todo lo que hay, aunque la página sea corta',
      String(r.total),
    );
  }
  {
    // Una sola letra NO es una búsqueda útil: `contains 'a'` cae dentro de casi
    // cualquier nombre. Lo único que impide volcar el censo es `take`, y por eso
    // el buscador del panel (BuscadorPaciente.tsx) exige 2 caracteres antes de
    // salir a pedir. Se comprueba el tope, que es la defensa real.
    const r = await pedir({ q: 'a', active: 'true' });
    ok(
      r.ids.length <= 30,
      'una q de una sola letra no vuelca el censo: tope por defecto de 30',
      String(r.ids.length),
    );
    ok(r.take === 30, '  el take por defecto son 30', String(r.take));
  }
  {
    const take5 = await pedir({ q: 'moncayo', take: 5 });
    const salto = await pedir({ q: 'moncayo', take: 5, skip: 2 });
    // Se compara contra el total de la propia respuesta: así no importa cuántos
    // Moncayo tengan sembrados otros agentes en paralelo.
    const esperados = Math.max(0, Math.min(5, salto.total - 2));
    ok(
      salto.ids.length === esperados,
      'skip=2 salta las dos primeras fichas',
      `${salto.ids.length} vs ${esperados}`,
    );
    ok(
      salto.total === take5.total,
      '  y el total no cambia al paginar',
      `${salto.total} vs ${take5.total}`,
    );
  }
  {
    const r = await pedir({ q: 'moncayo', take: 201 });
    ok(
      r.status === 422,
      'un take de 201 se rechaza: nadie pide la tabla entera de golpe',
      String(r.status),
    );
    const cero = await pedir({ q: 'moncayo', take: 0 });
    ok(cero.status === 422, 'y un take de 0 también', String(cero.status));
  }
  {
    const r = await pedir({ take: 50 });
    ok(
      r.ids.length >= 9,
      'sin q se listan los pacientes (los 9 sembrados caben)',
      String(r.ids.length),
    );
    ok(r.status === 200, '  y responde 200', String(r.status));
  }

  console.log('\n8) Seguridad');
  {
    const r = await pedir({ q: 'moncayo', token: null });
    ok(r.status === 401, 'sin token devuelve 401', String(r.status));
    ok(r.ids.length === 0, '  y no se escapa ninguna ficha en el cuerpo', JSON.stringify(r.cuerpo));
  }
  {
    const falso = jwt.sign({ sub: 'u1', role: 'ADMIN' }, 'otra-clave');
    const r = await pedir({ q: 'moncayo', token: falso });
    ok(r.status === 401, 'un token firmado con otra clave devuelve 401', String(r.status));
  }
  {
    const r = await pedir({ q: 'moncayo', token: 'esto-no-es-un-jwt' });
    ok(r.status === 401, 'un token que no es un JWT devuelve 401', String(r.status));
  }
  {
    /*
     * Inyección y comodines. Prisma parametriza y escapa el `contains`, así que
     * `%` y `_` tienen que viajar como caracteres literales. La prueba está
     * escrita porque la consecuencia de equivocarse sería un falso positivo
     * masivo: `%` como comodín devolvería la clínica entera.
     */
    const comodin = await pedir({ q: '%', take: 50 });
    ok(
      mios(comodin).length === 0,
      'un «%» no es comodín: no devuelve a ninguno de los 9 sembrados',
      JSON.stringify(mios(comodin)),
    );
    const guion = await pedir({ q: '_', take: 50 });
    ok(mios(guion).length === 0, 'un «_» tampoco es comodín', JSON.stringify(mios(guion)));
    const ambos = await pedir({ q: '%_%', take: 50 });
    ok(mios(ambos).length === 0, 'ni «%_%» juntos', JSON.stringify(mios(ambos)));
    // Un comodín en medio de una palabra es el caso peligroso de verdad: parece
    // una búsqueda normal y, si colara, devolvería fichas que no se buscaron.
    const medio = await pedir({ q: 'm_ncayo', active: 'true', take: 50 });
    ok(
      mios(medio).length === 0,
      'un «_» en medio de un apellido no comodinea',
      JSON.stringify(mios(medio)),
    );
    const medioPct = await pedir({ q: 'm%ncayo', active: 'true', take: 50 });
    ok(mios(medioPct).length === 0, 'ni un «%» en medio', JSON.stringify(mios(medioPct)));
    // Y el teléfono y la cédula se escapan igual: son otro `contains`.
    const telComodin = await pedir({ q: '5731110000_1', take: 50 });
    ok(
      mios(telComodin).length === 0,
      'el comodín tampoco cuela por el teléfono',
      JSON.stringify(mios(telComodin)),
    );
  }
  {
    const r = await pedir({ q: "Moncayo'; drop table patients; --", take: 50 });
    ok(r.status === 200, "un «'; drop table» no rompe la petición: responde 200", String(r.status));
    ok(mios(r).length === 0, '  y no devuelve a nadie de más', JSON.stringify(mios(r)));
    // Lo que de verdad hay que comprobar: la tabla sigue en pie.
    const siguen = await prisma.patient.count({ where: { id: { startsWith: 'pac_x' } } });
    ok(siguen === PACIENTES.length, '  y los 9 pacientes siguen en la base', String(siguen));
  }
  {
    const r = await pedir({ q: "' OR '1'='1", take: 50 });
    ok(mios(r).length === 0, "un «' OR '1'='1» no abre la tabla", JSON.stringify(mios(r)));
  }
  {
    const r = await pedir({ q: 'Juan "Moncayo"', take: 50 });
    ok(r.status === 200, 'comillas dobles dentro del nombre no rompen nada', String(r.status));
    // Las comillas son parte de una palabra: «"Moncayo"» con comillas no está
    // en ninguna ficha, así que lo correcto es no encontrar a nadie.
    ok(
      mios(r).length === 0,
      '  y al ser parte de la palabra, no encuentran a nadie',
      JSON.stringify(mios(r)),
    );
  }
  {
    const r = await pedir({ q: 'moncayo\\', take: 50 });
    ok(r.status === 200, 'una barra invertida suelta no rompe el LIKE', String(r.status));
  }

  console.log('\n9) Casos límite');
  {
    // El buscador del panel nunca manda `q` vacía (exige 2 caracteres), pero la
    // ruta es pública para cualquier cliente, así que se deja anotado: `?q=` se
    // rechaza con 422 en vez de listar a todo el mundo.
    const r = await pedir({ q: '', take: 50 });
    ok(r.status === 422, 'una q vacía se rechaza con 422', String(r.status));
  }
  {
    const r = await pedir({ q: '    ', take: 50 });
    ok(
      r.status === 422,
      'una q de solo espacios también: se recorta y queda vacía',
      String(r.status),
    );
  }
  {
    const r = await pedir({ q: 'a'.repeat(300), take: 50 });
    ok(r.status === 200, '300 caracteres no revientan la consulta', String(r.status));
    ok(mios(r).length === 0, '  y no encuentran a nadie', JSON.stringify(mios(r)));
  }
  {
    // Espacios de sobra entre palabras: pasa con el copiar y pegar.
    const r = await buscar('juan     moncayo');
    ok(
      r.ids.includes('pac_x1') && r.ids.includes('pac_x2'),
      'varios espacios entre palabras dan el mismo resultado',
      JSON.stringify(mios(r)),
    );
  }
  {
    const r = await buscar('  moncayo juan  ');
    ok(
      r.ids.includes('pac_x1') && r.ids.includes('pac_x2'),
      'los espacios de los extremos se recortan',
      JSON.stringify(mios(r)),
    );
  }
  {
    /*
     * Iniciales mezcladas con apellidos: «j moncayo» es como se teclea cuando
     * uno tiene prisa. La ficha dice «Juan Moncayo», así que debe encontrarla.
     * Si la inicial se tratara como una palabra más del AND seguiría siendo
     * seguro (la «j» está en «Juan»), y además deja fuera a «Carmen Moncayo».
     */
    const r = await buscar('j moncayo');
    ok(
      r.ids.includes('pac_x1') && r.ids.includes('pac_x2'),
      '«j moncayo» encuentra a los Juan Moncayo',
      JSON.stringify(mios(r)),
    );
    ok(
      !r.ids.includes('pac_x9'),
      '  y no a «Mariana Rosero», que no es Moncayo',
      JSON.stringify(mios(r)),
    );
  }
  {
    // Y la inicial tiene que SEGUIR filtrando: si se ignorara, esta búsqueda
    // devolvería también a los Juan, y «a benavides» no es ningún Juan.
    const r = await buscar('a benavides');
    ok(
      mios(r).join() === 'pac_x3',
      '«a benavides» encuentra a Ana Lucía Benavides',
      JSON.stringify(mios(r)),
    );
  }
  {
    // Inicial del segundo nombre: la ficha pone «David», la recepcionista «d».
    const r = await buscar('juan d moncayo');
    ok(
      r.ids.includes('pac_x1'),
      '«juan d moncayo» encuentra a «Juan David Moncayo Muñoz»',
      JSON.stringify(mios(r)),
    );
    ok(
      !r.ids.includes('pac_x2'),
      '  y deja fuera a «Juan Moncayo», que no lleva ninguna «d»',
      JSON.stringify(mios(r)),
    );
  }
  {
    /*
     * Una inicial que no está en el nombre NO debe inventar coincidencias: si se
     * ignorara, esto devolvería a los Juan Moncayo como si la letra no se
     * hubiera tecleado. Se usa «w» y no «z» porque la «z» sí aparece de verdad
     * dentro de «Muñoz» —el `contains` mira subcadenas, no iniciales— y ahí
     * encontrar a pac_x1 sería lo correcto.
     */
    const r = await buscar('juan w moncayo');
    ok(
      mios(r).length === 0,
      '«juan w moncayo» no se saca una «w» de la manga',
      JSON.stringify(mios(r)),
    );
    const conZ = await buscar('juan z moncayo');
    ok(
      mios(conZ).join() === 'pac_x1',
      '  y «juan z moncayo» solo trae a «…Moncayo Muñoz», donde la «z» existe',
      JSON.stringify(mios(conZ)),
    );
  }
  {
    const r = await buscar('x y z');
    ok(
      mios(r).length === 0,
      'tres letras que no son de nadie devuelven cero',
      JSON.stringify(mios(r)),
    );
  }
  {
    // Palabra que existe pegada a otra que no: el AND tiene que cortar.
    const r = await buscar('moncayo benavides');
    ok(
      mios(r).length === 0,
      'dos apellidos de personas distintas devuelven cero',
      JSON.stringify(mios(r)),
    );
  }
}

/* --------------------------------------------------------------------------
 * Arranque
 * ----------------------------------------------------------------------- */

try {
  await sembrar();
  await pruebas();
} finally {
  // La limpieza va en `finally`: si una prueba revienta, los `pac_x` no se
  // quedan sucios para la siguiente corrida ni para los demás.
  await limpiar();
  await prisma.$disconnect();
}

console.log(
  limitaciones === 0
    ? '\n(sin limitaciones pendientes)'
    : `\n(${limitaciones} limitaciones conocidas documentadas: acentos y eñes)`,
);
console.log(malos === 0 ? '\n══ TODO BIEN ══' : `\n══ ${malos} FALLOS ══`);
process.exitCode = malos ? 1 : 0;
