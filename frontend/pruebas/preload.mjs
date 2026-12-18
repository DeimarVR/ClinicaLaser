// El cliente de Prisma de las pruebas busca sus archivos con `__dirname`.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
globalThis.__dirname = path.dirname(fileURLToPath(import.meta.url));
