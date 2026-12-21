/**
 * EL SALUDO A LOS PACIENTES ANTERIORES DE LA DOCTORA (21/12).
 *
 *   A) Leer el Excel con la forma del de la doctora: título arriba, encabezado
 *      en la tercera fila, una pestaña de leyenda que no son pacientes,
 *      celulares como número, con espacios o dos en la misma celda.
 *   B) Ordenar la cola: los «NO RESP» y «NO TRAT.» al final, el resto del más
 *      reciente al más viejo; un mismo celular dos veces queda una vez.
 *   C) Importar: crea las fichas que faltan, reutiliza las que existen, no
 *      duplica al volver a subir el archivo, y queda en pausa.
 *   D) Enviar: nada en pausa ni sin plantilla; el cupo del día se respeta entre
 *      la tarea y el panel; se omite a quien ya escribió; tres fallos seguidos
 *      paran la tanda; el mensaje queda en la conversación para el bot.
 *   E) «No me escriban»: un NO suelto vale solo como primera respuesta al
 *      saludo; las frases claras valen siempre en el primer mes.
 */
import writeXlsxFile from 'write-excel-file/node';
import { prisma } from './dobles/prisma.ts';
import { env, ponerWhatsappConfigurado } from './dobles/env.ts';
import { celularDe, leerBase, nombreBonito, notaDeLaBase, prepararImportacion } from '../src/server/modules/pacientesAnteriores/base.ts';
import {
  atenderNoEscribir,
  cambiarConfig,
  enviarTanda,
  importar,
  leerConfig,
  leerEntrada,
  pideNoMasMensajes,
  resumen,
  textoPara,
} from '../src/server/modules/pacientesAnteriores/campana.service.ts';

let malos = 0;
let total = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `| ${extra}` : '');
  if (!cond) malos += 1;
}

env.WHATSAPP_PHONE_NUMBER_ID = '1317116364824953';
env.WHATSAPP_ACCESS_TOKEN = 'token-de-prueba';
env.WHATSAPP_API_VERSION = 'v26.0';

let enviados: Array<{ a: string; plantilla: string; nombre: string }> = [];
let fallar = false;
let contador = 0;
globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
  const cuerpo = JSON.parse(String(init?.body ?? '{}'));
  if (fallar) {
    return new Response(JSON.stringify({ error: { message: 'Template name does not exist', code: 132001 } }), { status: 400 });
  }
  contador += 1;
  enviados.push({ a: cuerpo.to, plantilla: cuerpo.template?.name, nombre: cuerpo.template?.components?.[0]?.parameters?.[0]?.text });
  return new Response(JSON.stringify({ messages: [{ id: `wamid.PA.${contador}` }] }), { status: 200 });
}) as typeof fetch;
ponerWhatsappConfigurado(true);

/* Celulares de prueba: 31770000xx. */
const TEL = (n: number) => `57317700${String(n).padStart(4, '0')}`;
async function limpiar() {
  await prisma.setting.deleteMany({ where: { key: { startsWith: 'pacientes-anteriores:' } } });
  await prisma.whatsappMessage.deleteMany({ where: { fromPhone: { startsWith: '57317700' } } });
  await prisma.appointment.deleteMany({ where: { contactPhone: { startsWith: '57317700' } } });
  await prisma.patient.deleteMany({ where: { phone: { startsWith: '57317700' } } });
}
await limpiar();

/* ── A) Leer el Excel ─────────────────────────────────────────────── */
console.log('\nA) Leer el Excel');
ok(celularDe(3177000001) === TEL(1), 'celular como número');
ok(celularDe('317 700 0002') === TEL(2), 'celular con espacios');
ok(celularDe('+57 317-700-0003') === TEL(3), 'con indicativo y guiones');
ok(celularDe('3177000004 / 3001112233') === TEL(4), 'dos números: el primero');
ok(celularDe('7331234') === null && celularDe('') === null && celularDe(null) === null, 'fijo, vacío o nada: sin celular');
ok(nombreBonito('  JORGE ENRIQUE  DE LA CRUZ ') === 'Jorge Enrique de la Cruz', 'nombre en mayúsculas → normal');

const S = (v: string) => ({ type: String, value: v });
const F = (d: string) => ({ type: Date, value: new Date(`${d}T12:00:00Z`), format: 'dd/mm/yyyy' });
const N = (n: number) => ({ type: Number, value: n });
const encabezado = ['INDICADOR', 'FECHA', 'NOMBRE', 'CELULAR', 'DIAGNOSTICO', 'TRATAMIENTO', 'VALOR', 'OBSERVACIONES'].map(S);
const libro = await writeXlsxFile([
  { sheet: 'INDICADORES', data: [[null, null], [S('COLOR Y SIMBOLO'), S('OBSERVACIONES')], [S('NO RESP'), S('NO LEE MENSAJE')]] },
  {
    sheet: '2025',
    data: [
      [S('BASE DE DATOS PACIENTES 2025')],
      [null],
      encabezado,
      [null, F('2025-03-01'), S('ANA LOPEZ'), N(3177000010), S('AAG'), S('PLASMA X 4'), null, S('Vieja')],
      [S('NO TRAT.'), F('2025-05-01'), S('PEDRO GOMEZ'), N(3177000011), S('EFLUVIO'), S('MESOTERAPIA'), null, null],
    ],
  },
  {
    sheet: '2026',
    data: [
      [S('BASE DE DATOS PACIENTES 2026')],
      [null],
      encabezado,
      [S('IMP. CAP.'), F('2026-04-10'), S('ANA LOPEZ'), S('317 700 0010'), S('AAG-F'), S('IMPLANTE 1500 UF'), S('$4.000.000'), S('Se operó')],
      [S('NO RESP'), F('2026-06-01'), S('LUIS MORA'), N(3177000012), S('AAG-M'), S('FORMULA MAGISTRAL'), null, null],
      [null, F('2026-02-20'), S('MARTA RUIZ'), N(3177000013), S('DERMATITIS'), S('PRP X 6'), S('$972.000'), null],
      [null, F('2026-05-15'), S('CAMILO TORO'), N(3177000014), null, null, null, null],
      [S('PEND'), F('2026-03-01'), S('SIN NUMERO'), null, null, null, null, null],
      [null, null, null, null, null, null, null, null],
    ],
  },
]);
const archivo: Buffer = await (libro as unknown as { toBuffer: () => Promise<Buffer> }).toBuffer();

const lectura = await leerBase(archivo);
ok(lectura.hojas.join(',') === '2025,2026', 'lee 2025 y 2026, salta la leyenda', lectura.hojas.join(','));
ok(lectura.filas.length === 7, '7 filas con nombre o celular', String(lectura.filas.length));
const ana26 = lectura.filas.find((f) => f.hoja === '2026' && f.nombre === 'Ana Lopez');
ok(ana26?.telefono === TEL(10) && ana26.indicador === 'IMP. CAP.' && ana26.fila === 4, 'fila de 2026 bien leída', JSON.stringify(ana26));
ok(ana26?.fecha?.toISOString().slice(0, 10) === '2026-04-10', 'la fecha llega como fecha');

/* ── B) Ordenar la cola ───────────────────────────────────────────── */
console.log('\nB) La cola');
const prep = prepararImportacion(lectura.filas);
ok(prep.sinCelular.length === 1 && prep.sinCelular[0].nombre === 'Sin Numero', 'uno sin celular');
ok(prep.repetidos.length === 1 && prep.repetidos[0].hoja === '2025', 'Ana repetida: se va la de 2025');
const orden = prep.validos.map((f) => f.nombre);
ok(orden.join(',') === 'Camilo Toro,Ana Lopez,Marta Ruiz,Luis Mora,Pedro Gomez', '⚠ los recientes primero, NO RESP y NO TRAT al final', orden.join(','));
ok(/Diagnóstico: AAG-F\. Tratamiento: IMPLANTE 1500 UF\. Valor: \$4\.000\.000\. Observaciones: Se operó\. Estado en la base: IMP\. CAP\./.test(notaDeLaBase(ana26!)), 'la nota para la ficha', notaDeLaBase(ana26!));

/* ── C) Importar ──────────────────────────────────────────────────── */
console.log('\nC) Importar');
const yaExistia = await prisma.patient.create({ data: { fullName: 'Marta Ruiz Existente', phone: TEL(13), publicToken: `tok-pa-${Date.now()}` } });
const quien = { id: 'usuario-prueba', nombre: 'Admin Prueba' };
let r = await importar(lectura.filas, quien, 'BASE.xlsx');
ok(r.encolados === 5 && r.creados === 4 && r.yaEranPacientes === 1, 'entran 5: 4 fichas nuevas y 1 que ya existía', JSON.stringify(r));
const marta = await leerEntrada(TEL(13));
ok(marta?.pacienteId === yaExistia.id, 'usa la ficha que ya había');
const camilo = await prisma.patient.findFirst({ where: { phone: TEL(14) } });
ok(camilo?.fullName === 'Camilo Toro' && Boolean(camilo.publicToken), 'crea la ficha nueva');
const ana = await prisma.patient.findFirst({ where: { phone: TEL(10) } });
ok(/IMPLANTE 1500 UF/.test(ana?.medicalNotes ?? ''), 'con lo que sabía la doctora en antecedentes');
let config = await leerConfig();
ok(!config.activa && config.porDia === 25 && config.autorizacion?.porNombre === 'Admin Prueba', '⚠ queda en pausa, 25 por día, autorización anotada');
r = await importar(lectura.filas, quien, 'BASE.xlsx');
ok(r.encolados === 0 && r.yaEnLaCola === 5 && (await prisma.patient.count({ where: { phone: { startsWith: '57317700' } } })) === 5, 'subirlo otra vez no duplica nada');

/* ── D) Enviar ────────────────────────────────────────────────────── */
console.log('\nD) Enviar');
const LUNES = new Date('2026-12-21T14:05:00Z'); // 9:05 a. m. en Pasto
const DOMINGO = new Date('2026-12-27T14:05:00Z');
let t = await enviarTanda('tarea', LUNES);
ok(t.enviados === 0 && t.detalle === 'en pausa', 'en pausa no sale nada');
await cambiarConfig({ activa: true });
t = await enviarTanda('tarea', LUNES);
ok(t.enviados === 0 && /plantilla/.test(t.detalle), 'sin plantilla tampoco');
await cambiarConfig({ plantilla: 'saludo_pacientes_anteriores', porDia: 2 });

/* Camilo (el primero de la cola) escribió hace poco: se omite. */
await prisma.whatsappMessage.create({
  data: { wamid: `wamid.in.${Date.now()}`, fromPhone: TEL(14), toPhoneId: '1317116364824953', kind: 'text', body: 'hola', sentAt: new Date(LUNES.getTime() - 3 * 86_400_000), raw: {} },
});
t = await enviarTanda('tarea', DOMINGO);
ok(t.enviados === 0 && /domingo/.test(t.detalle), 'la tarea no escribe los domingos');
enviados = [];
t = await enviarTanda('tarea', LUNES);
ok(t.enviados === 2 && t.omitidos === 1, '⚠ salen 2 (el cupo) y se omite a quien ya escribió', JSON.stringify(t));
ok(enviados.map((e) => e.a).join(',') === `${TEL(10)},${TEL(13)}` && enviados.every((e) => e.plantilla === 'saludo_pacientes_anteriores'), 'en orden y con la plantilla', JSON.stringify(enviados));
ok(enviados[0].nombre === 'Ana', 'con el primer nombre');
ok((await leerEntrada(TEL(14)))?.estado === 'omitido', 'Camilo queda omitido, con motivo');
const fila = await prisma.whatsappMessage.findFirst({ where: { fromPhone: TEL(10), kind: 'recordatorio' } });
ok(Boolean(fila?.handledAt) && fila?.replyText === textoPara(await leerConfig(), 'Ana Lopez'), '⚠ el saludo queda en la conversación para el bot', fila?.replyText?.slice(0, 60));
t = await enviarTanda('panel', LUNES);
ok(t.enviados === 0 && /ya salieron/.test(t.detalle), 'el panel respeta el cupo que ya gastó la tarea');

const MARTES = new Date('2026-12-22T14:05:00Z');
fallar = true;
await prisma.setting.deleteMany({ where: { key: { startsWith: 'pacientes-anteriores:p:' + TEL(15) } } });
t = await enviarTanda('tarea', MARTES);
const luis = await leerEntrada(TEL(12));
ok(t.fallidos === 2 && luis?.estado === 'pendiente' && luis.intentos === 1, 'si Meta rechaza, se queda en la cola con un intento', JSON.stringify(t));
config = await leerConfig();
ok(Boolean(config.ultimaTanda) && config.ultimaTanda!.enviados === 0, 'la tanda queda anotada');
fallar = false;

/* ── E) «No me escriban» ──────────────────────────────────────────── */
console.log('\nE) No me escriban');
ok(pideNoMasMensajes('NO', true) && pideNoMasMensajes('No gracias.', true), 'un NO suelto, como primera respuesta');
ok(!pideNoMasMensajes('no', false), 'un no suelto más adelante no cuenta');
ok(pideNoMasMensajes('Por favor no me vuelvan a escribir', false) && pideNoMasMensajes('no me interesa', false), 'las frases claras sí');
ok(pideNoMasMensajes('borren mi número', false) && pideNoMasMensajes('no deseo recibir mensajes', false), 'borrar el número, no deseo recibir');
ok(!pideNoMasMensajes('no puedo ir el lunes', true) && !pideNoMasMensajes('sí quiero agendar', true), 'otras cosas con «no» no');

const despues = new Date(LUNES.getTime() + 3_600_000);
ok(await atenderNoEscribir(TEL(10), 'NO', despues), '⚠ Ana contesta NO al saludo: se marca');
ok((await leerEntrada(TEL(10)))?.estado === 'no-escribir', 'y queda en «no escribir»');
/* Marta habló con el bot después del saludo: su «no» es a otra cosa. */
await prisma.whatsappMessage.create({
  data: { wamid: `wamid.in2.${Date.now()}`, fromPhone: TEL(13), toPhoneId: '1317116364824953', kind: 'text', body: 'quiero una cita', replyText: '¿Para qué día?', handledAt: despues, sentAt: despues, raw: {} },
});
ok(!(await atenderNoEscribir(TEL(13), 'no', new Date(despues.getTime() + 60_000))), '⚠ Marta ya habló con el bot: su «no» no la saca');
ok(await atenderNoEscribir(TEL(13), 'mejor no me escriban más', new Date(despues.getTime() + 120_000)), 'pero «no me escriban más» sí');
ok(!(await atenderNoEscribir(TEL(12), 'NO', despues)), 'a quien no se le mandó nada no se le marca');

const res = await resumen(despues);
ok(res.conteo.total === 5 && res.conteo.noEscribir === 2 && res.conteo.omitidos === 1 && res.conteo.respondieron === 1, 'el resumen cuenta bien', JSON.stringify(res.conteo));

await limpiar();
console.log(`\n${'='.repeat(70)}`);
console.log(malos === 0 ? `══ ${total} aserciones, 0 FALLOS ══` : `══ ${total} aserciones, ${malos} FALLOS ══`);
await prisma.$disconnect();
process.exitCode = malos ? 1 : 0;
