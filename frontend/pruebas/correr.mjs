/**
 * LAS PRUEBAS DEL SISTEMA, todas, contra una base de PRUEBA.
 *
 *   npm run pruebas                 (todas)
 *   npm run pruebas -- t-calidad    (solo las que se nombren)
 *
 * Cada `t-*.ts` se compila con el código real (`armar.mjs`) y se corre sola,
 * una detrás de otra (comparten la base). Una prueba falla si sale con error,
 * si escribe una línea «  MAL » o « FALLA», o si su resumen cuenta fallos.
 * Al final dice cuáles fallaron y sale con código 1: así GitHub la marca en
 * rojo (ver `.github/workflows/pruebas.yml` en la raíz del repositorio).
 *
 * Nació el 20/10: «no quiero que parezca que todo funciona cuando no».
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { armar } from './armar.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const SALIDA = path.join(AQUI, '.salida');
fs.mkdirSync(SALIDA, { recursive: true });

const pedidas = process.argv.slice(2).map((a) => a.replace(/\.ts$/, ''));
const todas = fs
  .readdirSync(AQUI)
  .filter((f) => /^t-.*\.ts$/.test(f))
  .map((f) => f.replace(/\.ts$/, ''))
  .sort();
const lista = pedidas.length ? todas.filter((t) => pedidas.includes(t)) : todas;
if (!lista.length) {
  console.error('No hay pruebas con ese nombre.');
  process.exit(1);
}

/*
 * LOS DOS MÉDICOS (23/12). La migración deja a la doctora con su horario real
 * (una cita por hora en punto). Las pruebas de antes miden el motor general
 * —media hora, dos a la vez—, así que aquí los médicos arrancan SIN horario
 * propio, que es justo cuando se usa ese motor. `t-dos-medicos` pone el horario
 * de verdad y lo prueba; al terminar lo deja como estaba.
 */
{
  const { default: pg } = await import('./node_modules/pg/lib/index.js');
  const url = process.env.PRUEBAS_DATABASE_URL ?? 'postgresql://clinilaser@127.0.0.1:5433/clinilaser';
  const cliente = new pg.Client({ connectionString: url });
  try {
    await cliente.connect();
    await cliente.query(
      'UPDATE "professionals" SET "hours" = NULL, "slotStepMin" = 30, "capacity" = 2, "usesGoogleCalendar" = true',
    );
    /* Y con UN solo número de WhatsApp (26/12): `t-dos-lineas` conecta el del doctor y lo prueba. */
    await cliente.query(
      'UPDATE "professionals" SET "whatsappPhoneId" = NULL, "whatsappNumber" = NULL, "whatsappNotifyPhone" = NULL',
    );
  } catch {
    /* Una base sin la tabla todavía: nada que ajustar. */
  } finally {
    await cliente.end().catch(() => {});
  }
}

const fallidas = [];
const inicio = Date.now();
for (const t of lista) {
  const destino = path.join(SALIDA, `${t}.mjs`);
  try {
    await armar(path.join(AQUI, `${t}.ts`), destino);
  } catch (fallo) {
    console.log(`✗ ${t}: NO COMPILA\n    ${String(fallo).split('\n').slice(0, 4).join('\n    ')}`);
    fallidas.push(t);
    continue;
  }
  const r = spawnSync(process.execPath, ['--import', path.join(AQUI, 'preload.mjs'), destino], {
    cwd: AQUI,
    encoding: 'utf8',
    timeout: 10 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, TZ: process.env.TZ ?? 'UTC' },
  });
  const salida = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const malas = salida.split('\n').filter((l) => /^ {2}MAL |^ FALLA/.test(l));
  const resumenConFallos = /FALLOS:\s*[1-9]|\b[1-9]\d* FALLOS\b|fallos=[1-9]/.test(salida);
  const aserciones = (salida.match(/^ {2}OK /gm) ?? []).length;
  if (r.status !== 0 || malas.length || resumenConFallos) {
    fallidas.push(t);
    const motivo = r.status !== 0 ? `salió con error (${r.status ?? r.signal})` : `${malas.length} aserciones mal`;
    console.log(`✗ ${t}: ${motivo}`);
    const detalle = malas.length ? malas : salida.split('\n').filter((l) => !/^\s+at /.test(l)).slice(-8);
    for (const l of detalle.slice(0, 12)) console.log(`    ${l.trim()}`);
  } else {
    console.log(`✓ ${t} (${aserciones} bien)`);
  }
}

const segundos = Math.round((Date.now() - inicio) / 1000);
console.log(`\n${lista.length - fallidas.length} de ${lista.length} pruebas bien, en ${segundos} s.`);
if (fallidas.length) {
  console.log(`FALLARON: ${fallidas.join(', ')}`);
  process.exit(1);
}
