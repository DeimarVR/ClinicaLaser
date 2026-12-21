/**
 * Compila una prueba con el código REAL del servidor. Solo cambia cuatro
 * puertas: el cliente de Prisma (el de las pruebas), la configuración (los
 * valores de prueba), Google Calendar (un doble) y la base (la de prueba).
 */
import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..');
const DOBLES = path.join(AQUI, 'dobles');

const dobles = {
  name: 'dobles',
  setup(pb) {
    pb.onResolve({ filter: /^@prisma\/client$/ }, () => ({ path: path.join(AQUI, '.cliente', 'client.ts') }));
    pb.onResolve({ filter: /(^|\/)lib\/prisma$/ }, () => ({ path: path.join(DOBLES, 'prisma.ts') }));
    pb.onResolve({ filter: /(^|\/)config\/env$/ }, () => ({ path: path.join(DOBLES, 'env.ts') }));
    pb.onResolve({ filter: /(^|\/)services\/googleCalendar$/ }, () => ({ path: path.join(DOBLES, 'googleCalendar.ts') }));
    // La disponibilidad y la importación del calendario lo importan en
    // relativo: también al doble (solo ellas).
    pb.onResolve({ filter: /^\.\/googleCalendar$/ }, (args) =>
      args.importer.endsWith('availability.ts') || args.importer.endsWith('importarCalendario.ts')
        ? { path: path.join(DOBLES, 'googleCalendar.ts') }
        : undefined,
    );
    // `@/x` → src/x, probando extensiones.
    pb.onResolve({ filter: /^@\// }, (args) => {
      const base = path.join(RAIZ, 'src', args.path.slice(2));
      for (const fin of ['', '.ts', '.tsx', '.js', '/index.ts', '/index.tsx']) {
        if (fs.existsSync(base + fin) && fs.statSync(base + fin).isFile()) return { path: base + fin, namespace: 'file' };
      }
      return { path: base, namespace: 'file' };
    });
  },
};

export async function armar(entrada, salida) {
  await build({
    entryPoints: [entrada],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    banner: { js: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);" },
    outfile: salida,
    plugins: [dobles],
    external: ['@prisma/adapter-pg', 'pg', 'write-excel-file', 'read-excel-file'],
    resolveExtensions: ['.ts', '.tsx', '.mjs', '.js'],
    logLevel: 'error',
  });
}

// Solo si se llama directo (`node armar.mjs entrada salida`), no al importarlo.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]) && process.argv[3]) {
  await armar(process.argv[2], process.argv[3]);
}
