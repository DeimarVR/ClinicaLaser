/**
 * Comprueba que el CLIENTE DE PRISMA GENERADO y el `schema.prisma` del repo
 * digan lo mismo.
 *
 * ESTE SCRIPT EXISTE POR UN 500 EN EL MOSTRADOR. Al contestar desde
 * `/admin/whatsapp`, el `POST` de `api/whatsapp/conversaciones/[telefono]`
 * devolvía «La consulta a la base de datos está mal armada: es un error del
 * panel, no tuyo». La causa no estaba en la base —el dueño ya había corrido los
 * `ALTER TABLE` y las dieciocho columnas estaban ahí— sino en el cliente
 * GENERADO del despliegue, que era de un `schema.prisma` anterior a que
 * `whatsapp_messages` ganara `fromUserId`, `needsHuman` y las otras cuatro
 * columnas de la bandeja. Vercel cachea `node_modules`, así que `npm install` no
 * instalaba nada, `postinstall` —que era el único sitio donde corría
 * `prisma generate`— no se ejecutaba, y el cliente se quedaba con el schema de
 * la última vez que la instalación sí había corrido de verdad.
 *
 * Por qué hace falta una comprobación y no basta con el arreglo: el arreglo es
 * mover `prisma generate` al `build`, que corre siempre. Eso cierra ESTA puerta.
 * Pero el desajuste puede volver por otras —un `output` cambiado, un
 * `generate` que falla y no tumba el build, trabajar en local después de editar
 * el schema sin regenerar— y la forma de enterarse era un 500 en el mostrador.
 * Esto lo convierte en un fallo de `npm run check`, antes de desplegar.
 *
 * Y por qué es justo este desajuste el que hay que vigilar: Prisma arma Y VALIDA
 * la consulta contra el schema CON EL QUE SE GENERÓ EL CLIENTE, no contra la
 * base. O sea que hay dos averías que no se parecen en nada:
 *
 *  · Una columna que le falta A LA BASE llega desde Postgres como P2022, y
 *    `fail()` en `src/server/http.ts` la traduce a «falta aplicar una
 *    migración». De eso se encarga `npm run check:schema` y las migraciones.
 *  · Un campo que le falta AL CLIENTE es un `PrismaClientValidationError` que se
 *    lanza en Node ANTES de abrir la conexión, y se traduce a «la consulta está
 *    mal armada». De eso se encarga este script.
 *
 * Y el desajuste es TRAICIONERO porque no rompe todo por igual: una consulta sin
 * `select` simplemente trae menos columnas y no se queja —así que el `GET` de la
 * conversación seguía respondiendo 200, perdiendo en silencio el motivo del
 * escalado—, y el SQL crudo no pasa por la validación —así que la LISTA de la
 * bandeja se pintaba perfecta—. Solo revientan `select`, `where`, `orderBy`,
 * `include` y `data` que nombren un campo nuevo. Por eso el fallo parecía ser de
 * un botón y era de todo el módulo.
 *
 * CÓMO LO COMPRUEBA, y por qué así: al generar, Prisma deja una COPIA del schema
 * dentro del cliente (`node_modules/.prisma/client/schema.prisma`). Esa copia es
 * la verdad de lo que el cliente sabe. No se comparan los dos archivos byte a
 * byte porque la copia va FORMATEADA —Prisma alinea los tipos en columnas—, y un
 * `diff` crudo fallaría por espacios en blanco y nadie volvería a hacerle caso.
 * Se comparan los nombres: modelos, campos, tipos y valores de enum, que es lo
 * único que decide si una consulta valida o no.
 *
 * NO necesita red ni base de datos, por lo mismo que `verificar-schema.mjs`:
 * `prisma validate` se descarga su motor de binaries.prisma.sh y aquí no hay
 * salida a internet.
 *
 * Uso: npm run check:cliente
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const rutaDelSchema = join(raiz, 'prisma/schema.prisma');
const textoDelSchema = readFileSync(rutaDelSchema, 'utf8');

/**
 * Dónde dejó Prisma la copia del schema.
 *
 * Por defecto el cliente se genera dentro de `node_modules/.prisma/client`, que
 * es donde `@prisma/client` lo va a buscar. Si el `generator` lleva un `output`
 * —que es lo normal en los clientes del banco de pruebas— la copia está allí, y
 * hay que mirar ese sitio y no el de por defecto: comprobar el cliente
 * equivocado sería peor que no comprobar nada.
 */
function dondeEstaElCliente() {
  const generador = textoDelSchema.match(/generator\s+\w+\s*\{([\s\S]*?)\}/);
  const salida = generador?.[1].match(/output\s*=\s*"([^"]+)"/)?.[1];
  if (!salida) return join(raiz, 'node_modules/.prisma/client/schema.prisma');
  return join(isAbsolute(salida) ? salida : join(raiz, 'prisma', salida), 'schema.prisma');
}

const rutaDeLaCopia = dondeEstaElCliente();

if (!existsSync(rutaDeLaCopia)) {
  /*
   * Sin cliente generado no hay nada que comparar, y esto NO se deja pasar como
   * «no aplica»: un despliegue sin cliente generado no arranca, y en local
   * significa que falta `npm install`. Decirlo aquí es más barato que descubrirlo
   * en el primer `import`.
   */
  console.error('\n✗ No hay ningún cliente de Prisma generado.\n');
  console.error(`  Se buscaba la copia del schema en:\n    ${rutaDeLaCopia}\n`);
  console.error('  Corre `npx prisma generate` (o `npm install`) y vuelve a intentarlo.\n');
  process.exit(1);
}

const textoDeLaCopia = readFileSync(rutaDeLaCopia, 'utf8');

/**
 * Los modelos de un schema, cada uno con sus campos: `nombre` → `tipo`.
 *
 * El tipo se guarda CON sus modificadores (`String?`, `Invoice[]`) porque un
 * campo que pasa de opcional a obligatorio también cambia lo que el cliente
 * acepta: un `create` sin ese campo deja de validar. Lo que NO se guarda son los
 * atributos (`@default`, `@db.Text`, `@map`): esos cambian el SQL y la
 * migración, no lo que el cliente da por válido, y meterlos aquí llenaría la
 * comprobación de ruido que no dice nada sobre este fallo.
 */
function modelosDe(texto) {
  const modelos = new Map();
  for (const bloque of texto.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const campos = new Map();
    for (const linea of bloque[2].split('\n')) {
      const limpia = linea.trim();
      // Comentarios (`//` y `///`), atributos de bloque (`@@index`) y líneas vacías.
      if (!limpia || limpia.startsWith('//') || limpia.startsWith('@@')) continue;
      const [nombre, tipo] = limpia.split(/\s+/);
      if (nombre.startsWith('/*') || nombre.startsWith('*')) continue;
      if (!nombre || !tipo) continue;
      campos.set(nombre, tipo);
    }
    modelos.set(bloque[1], campos);
  }
  return modelos;
}

/** Los enums, con sus valores: un valor que falta rompe igual un `where`. */
function enumsDe(texto) {
  const enums = new Map();
  for (const bloque of texto.matchAll(/^enum (\w+) \{([\s\S]*?)^\}/gm)) {
    const valores = new Set();
    for (const linea of bloque[2].split('\n')) {
      const limpia = linea.trim();
      if (!limpia || limpia.startsWith('//') || limpia.startsWith('@')) continue;
      valores.add(limpia.split(/\s+/)[0]);
    }
    enums.set(bloque[1], valores);
  }
  return enums;
}

const delRepo = modelosDe(textoDelSchema);
const delCliente = modelosDe(textoDeLaCopia);
const enumsDelRepo = enumsDe(textoDelSchema);
const enumsDelCliente = enumsDe(textoDeLaCopia);

/**
 * Las diferencias, separadas en dos listas por un motivo práctico.
 *
 * `rompe` es lo que el código puede nombrar y el cliente no conoce: ahí está el
 * `PrismaClientValidationError`. `sobra` es lo contrario —el cliente conoce algo
 * que el schema ya no tiene—, que no revienta ninguna consulta de hoy pero
 * significa que el cliente es de otra versión del schema, y entonces lo que diga
 * TypeScript sobre los tipos de Prisma tampoco es de fiar. Las dos se enseñan;
 * solo la primera se explica como la avería del mostrador.
 */
const rompe = [];
const sobra = [];

for (const [modelo, campos] of delRepo) {
  const enElCliente = delCliente.get(modelo);
  if (!enElCliente) {
    rompe.push(`el modelo \`${modelo}\` está en el schema y NO en el cliente generado`);
    continue;
  }
  for (const [campo, tipo] of campos) {
    const tipoEnCliente = enElCliente.get(campo);
    if (tipoEnCliente === undefined) {
      rompe.push(`\`${modelo}.${campo}\` (${tipo}) está en el schema y NO en el cliente`);
    } else if (tipoEnCliente !== tipo) {
      rompe.push(
        `\`${modelo}.${campo}\` es \`${tipo}\` en el schema y \`${tipoEnCliente}\` en el cliente`,
      );
    }
  }
}

for (const [modelo, campos] of delCliente) {
  const enElRepo = delRepo.get(modelo);
  if (!enElRepo) {
    sobra.push(`el cliente conoce un modelo \`${modelo}\` que el schema ya no tiene`);
    continue;
  }
  for (const campo of campos.keys()) {
    if (!enElRepo.has(campo)) {
      sobra.push(`el cliente conoce \`${modelo}.${campo}\`, que el schema ya no tiene`);
    }
  }
}

for (const [nombre, valores] of enumsDelRepo) {
  const enElCliente = enumsDelCliente.get(nombre);
  if (!enElCliente) {
    rompe.push(`el enum \`${nombre}\` está en el schema y NO en el cliente generado`);
    continue;
  }
  for (const valor of valores) {
    if (!enElCliente.has(valor)) {
      rompe.push(`\`${nombre}.${valor}\` está en el schema y NO en el cliente`);
    }
  }
}

for (const [nombre, valores] of enumsDelCliente) {
  const enElRepo = enumsDelRepo.get(nombre);
  if (!enElRepo) {
    sobra.push(`el cliente conoce un enum \`${nombre}\` que el schema ya no tiene`);
    continue;
  }
  for (const valor of valores) {
    if (!enElRepo.has(valor)) sobra.push(`el cliente conoce \`${nombre}.${valor}\`, que ya no está`);
  }
}

/** Para que un schema con cien modelos no imprima cien líneas iguales. */
const TOPE = 25;
function enseñar(lista) {
  for (const linea of lista.slice(0, TOPE)) console.error(`  · ${linea}`);
  if (lista.length > TOPE) console.error(`  · … y ${lista.length - TOPE} más.`);
}

if (rompe.length > 0 || sobra.length > 0) {
  console.error('\n✗ El cliente de Prisma generado NO coincide con prisma/schema.prisma.\n');

  if (rompe.length > 0) {
    console.error(`  ${rompe.length} cosa(s) que el código puede nombrar y el cliente no conoce:`);
    enseñar(rompe);
    console.error(
      '\n  Cada una de estas es un `PrismaClientValidationError` esperando: cualquier\n' +
        '  `select`, `where`, `orderBy`, `include` o `data` que la nombre falla en Node,\n' +
        '  ANTES de tocar la base, y la ruta contesta 500 con «la consulta a la base de\n' +
        '  datos está mal armada». Las consultas sin `select` y el SQL crudo siguen\n' +
        '  funcionando, así que la pantalla parece medio bien y el fallo sale solo en\n' +
        '  algunos botones.\n',
    );
  }

  if (sobra.length > 0) {
    console.error(`  ${sobra.length} cosa(s) que el cliente conoce y el schema ya no tiene:`);
    enseñar(sobra);
    console.error(
      '\n  Esto no rompe ninguna consulta de hoy, pero dice que el cliente se generó\n' +
        '  desde otra versión del schema: los tipos que ve TypeScript no son los buenos.\n',
    );
  }

  console.error(`  Schema:  ${rutaDelSchema}`);
  console.error(`  Cliente: ${rutaDeLaCopia}\n`);
  console.error('  Arreglo: `npx prisma generate`.\n');
  console.error(
    '  Si esto aparece en un DESPLIEGUE, es la caché de `node_modules` de Vercel:\n' +
      '  con las dependencias cacheadas `npm install` no instala nada y `postinstall`\n' +
      '  no corre, así que el cliente se queda con el schema de la última instalación\n' +
      '  de verdad. Por eso `build` es `prisma generate && next build` y no solo\n' +
      '  `next build`: el `build` corre siempre, pase lo que pase con la caché.\n',
  );
  process.exit(1);
}

console.log(
  `✓ El cliente generado coincide con el schema: ${delRepo.size} modelos, ` +
    `${enumsDelRepo.size} enums.`,
);
