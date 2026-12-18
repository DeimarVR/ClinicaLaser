import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../.cliente/client.ts';

/**
 * El cliente de Prisma de las pruebas, contra una base de PRUEBA (nunca la de
 * producción): `PRUEBAS_DATABASE_URL`, o la local de siempre.
 *
 * Es un cliente generado aparte (`generar-cliente.mjs`) con el motor en
 * JavaScript y el adaptador de `pg`: así no hace falta bajar el motor nativo
 * de Prisma para correr las pruebas.
 */
const url = process.env.PRUEBAS_DATABASE_URL ?? 'postgresql://clinilaser@127.0.0.1:5433/clinilaser';
if (/railway|rlwy|amazonaws|neon\.tech|supabase/i.test(url)) {
  throw new Error('PRUEBAS_DATABASE_URL apunta a una base de producción. Las pruebas BORRAN datos: usa una base de prueba.');
}
const adapter = new PrismaPg({ connectionString: url });
export const prisma = new PrismaClient({ adapter });
export default prisma;
