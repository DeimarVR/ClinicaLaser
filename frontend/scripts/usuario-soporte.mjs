#!/usr/bin/env node
/**
 * Crea el SQL de un usuario de SOPORTE (el que ve «Calidad del bot»).
 *
 *   node scripts/usuario-soporte.mjs
 *
 * Pide correo, nombre y contraseña AQUÍ, en tu terminal (la contraseña no se
 * ve al escribirla), y muestra el INSERT con la contraseña ya cifrada. Ese SQL
 * lo corres tú en la base, como siempre. No se conecta a ninguna base ni
 * guarda nada: la contraseña no sale de este computador.
 *
 * El usuario queda como ADMIN (ve todo el panel) y con tu propio correo, aparte
 * del de la clínica. Para que vea «Calidad del bot», ese mismo correo va en la
 * variable SOPORTE_EMAILS de Vercel.
 */
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';

// Una sola interfaz para todas las preguntas: con varias, lo que ya estaba
// escrito en la entrada se perdía entre una y otra.
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
let silencio = false;
const escribir = rl._writeToOutput?.bind(rl);
if (escribir) {
  // Con `silencio`, no se repite en pantalla lo que se escribe (la contraseña).
  rl._writeToOutput = (s) => {
    if (!silencio || s.includes('\n')) escribir(s);
  };
}
const lineas = rl[Symbol.asyncIterator]();

async function preguntar(texto, { oculto = false } = {}) {
  process.stdout.write(texto);
  silencio = oculto;
  const { value } = await lineas.next();
  silencio = false;
  if (oculto && !process.stdin.isTTY) process.stdout.write('\n');
  return String(value ?? '').trim();
}

const sql = (s) => `'${String(s).replace(/'/g, "''")}'`;

const correo = (await preguntar('Correo: ')).toLowerCase();
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo)) {
  console.error('Ese correo no parece válido.');
  process.exit(1);
}
const nombre = await preguntar('Nombre completo: ');
if (nombre.length < 3) {
  console.error('El nombre debe tener al menos 3 letras.');
  process.exit(1);
}
const clave = await preguntar('Contraseña (mínimo 10, no se ve al escribir): ', { oculto: true });
const otraVez = await preguntar('Repítela: ', { oculto: true });
if (clave.length < 10) {
  console.error('La contraseña debe tener al menos 10 caracteres.');
  process.exit(1);
}
if (clave !== otraVez) {
  console.error('Las dos contraseñas no coinciden.');
  process.exit(1);
}

rl.close();
const hash = await bcrypt.hash(clave, 12);
const id = `soporte${randomBytes(10).toString('hex')}`;

console.log('\n-- Corre esto en la base. Si el correo ya existe, actualiza su contraseña y lo deja activo como ADMIN.');
console.log(
  `INSERT INTO users (id, email, "passwordHash", "fullName", role, active, "createdAt", "updatedAt")\n` +
    `VALUES (${sql(id)}, ${sql(correo)}, ${sql(hash)}, ${sql(nombre)}, 'ADMIN', true, now(), now())\n` +
    `ON CONFLICT (email) DO UPDATE SET "passwordHash" = EXCLUDED."passwordHash", role = 'ADMIN', active = true, "updatedAt" = now();`,
);
console.log(`\n-- Y en Vercel: SOPORTE_EMAILS=${correo}`);
