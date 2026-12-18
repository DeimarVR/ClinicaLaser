/**
 * Genera el cliente de Prisma de las pruebas a partir del esquema REAL
 * (`../prisma/schema.prisma`): el mismo modelo de datos, con el motor en
 * JavaScript (`engineType = "client"`) para no depender del motor nativo.
 * Se corre solo, antes de las pruebas (`npm run pruebas`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const esquema = fs.readFileSync(path.join(AQUI, '..', 'prisma', 'schema.prisma'), 'utf8');
const generador = `generator client {
  provider     = "prisma-client"
  output       = "${path.join(AQUI, '.cliente').replace(/\\/g, '/')}"
  moduleFormat = "esm"
  runtime      = "nodejs"
  engineType   = "client"
}`;
const nuevo = esquema.replace(/generator\s+client\s*\{[^}]*\}/, generador);
if (nuevo === esquema) throw new Error('No encontré el bloque «generator client» en schema.prisma');
fs.writeFileSync(path.join(AQUI, '.schema.prisma'), nuevo);
execFileSync(process.execPath, [path.join(AQUI, '..', 'node_modules', 'prisma', 'build', 'index.js'), 'generate', '--schema', path.join(AQUI, '.schema.prisma')], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: process.env.PRUEBAS_DATABASE_URL ?? 'postgresql://clinilaser@127.0.0.1:5433/clinilaser', PRISMA_HIDE_UPDATE_MESSAGE: '1' },
});
