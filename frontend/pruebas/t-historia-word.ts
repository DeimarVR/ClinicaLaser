import http from 'node:http';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { GET as listar, POST as guardar } from '../src/app/api/patients/[id]/historias/route.ts';
import { DELETE as borrar, PUT as editar } from '../src/app/api/patients/[id]/historias/[historiaId]/route.ts';
import { POST as pedirSubida } from '../src/app/api/uploads/route.ts';
import { GET as archivo } from '../src/app/api/archivos/[...clave]/route.ts';
import { unirFichas } from '../src/server/modules/patients/unir.service.ts';
import { borrarPaciente } from '../src/server/modules/patients/borrado.service.ts';
import { cruzarPersonas, fichaParaHistoria, pacientesConHistoria } from '../src/server/modules/formatos/historias-lista.service.ts';
import { fechaDelNombre, TIPOS_WORD, tipoDeWord, type HistoriaWord } from '../src/lib/historiaEnWord.ts';

/**
 * 26/12: la historia clínica en Word se guarda en la ficha y se ve ahí. Y lo
 * que cuelga de la ficha (Word y formatos del doctor) no se pierde al unir dos
 * fichas ni deja borrar al paciente.
 */
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const objetos = new Map<string, Buffer>();
const s3 = http.createServer((req, res) => {
  const partes: Buffer[] = [];
  req.on('data', (c) => partes.push(c));
  req.on('end', () => {
    const ruta = decodeURIComponent((req.url ?? '').split('?')[0]);
    if (req.method === 'PUT') objetos.set(ruta, Buffer.concat(partes));
    if (req.method === 'DELETE') objetos.delete(ruta);
    const o = objetos.get(ruta);
    if (req.method === 'GET' && !o) {
      res.writeHead(404, { 'Content-Type': 'application/xml' });
      res.end('<Error><Code>NoSuchKey</Code></Error>');
      return;
    }
    res.writeHead(req.method === 'DELETE' ? 204 : 200, { 'Content-Type': TIPOS_WORD.docx });
    res.end(req.method === 'GET' ? o : undefined);
  });
});
await new Promise<void>((r) => s3.listen(0, '127.0.0.1', () => r()));
process.env.S3_ENDPOINT = `http://127.0.0.1:${(s3.address() as { port: number }).port}`;
process.env.S3_BUCKET = 'cubo';
process.env.S3_ACCESS_KEY_ID = 'x';
process.env.S3_SECRET_ACCESS_KEY = 'y';
env.JWT_SECRET = 'prueba';

const pedido = (role: string | null, metodo = 'GET', cuerpo?: unknown) =>
  new NextRequest('http://localhost/x', {
    method: metodo,
    headers: role ? { authorization: `Bearer ${jwt.sign({ sub: 'u', role, email: 'a@b.co', fullName: 'Recepción' }, 'prueba')}` } : {},
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
  });

const limpiar = () => prisma.patient.deleteMany({ where: { fullName: 'Paciente Word' } });
await limpiar();
const a = await prisma.patient.create({ data: { fullName: 'Paciente Word', phone: '573001230001', publicToken: 'tok-word-a' } });
const b = await prisma.patient.create({ data: { fullName: 'Paciente Word', phone: '573001230001', publicToken: 'tok-word-b' } });
const de = (id: string) => ({ params: { id } });

ok(tipoDeWord('Historia.DOCX') === TIPOS_WORD.docx && tipoDeWord('vieja.doc') === TIPOS_WORD.doc && tipoDeWord('foto.jpg') === null, 'el Word se reconoce por la extensión');
ok((await pedirSubida(pedido('RECEPCION', 'POST', { carpeta: 'historias', contentType: 'image/png', size: 10 }))).status === 422, 'en esa carpeta solo entra Word');
const permiso = (await (await pedirSubida(pedido('RECEPCION', 'POST', { carpeta: 'historias', contentType: TIPOS_WORD.docx, size: 10 }))).json()) as { urlDeSubida: string; ruta: string };
ok(/^\/api\/archivos\/historias\/.+\.docx$/.test(permiso.ruta), 'se sube a la carpeta privada de historias', permiso.ruta);
await fetch(permiso.urlDeSubida, { method: 'PUT', body: 'contenido del word' });
const clave = { params: { clave: permiso.ruta.replace('/api/archivos/', '').split('/') } };
ok((await archivo(pedido(null), clave)).status === 403, 'sin sesión no se abre');
ok((await (await archivo(pedido('RECEPCION'), clave)).text()) === 'contenido del word', 'con sesión sí');

const datos = { nombre: 'Historia de Ana.docx', ruta: permiso.ruta, tamano: 18 };
ok((await guardar(pedido(null, 'POST', datos), de(a.id))).status === 401, 'sin sesión no se guarda');
ok((await guardar(pedido('RECEPCION', 'POST', { ...datos, ruta: '/api/archivos/consentimientos/2026-12/abc.pdf' }), de(a.id))).status === 422, 'no se cuela un archivo de otra carpeta');
const creada = (await (await guardar(pedido('RECEPCION', 'POST', datos), de(a.id))).json()) as { id: string; nombre: string };
ok(creada.nombre === datos.nombre, 'queda en la ficha con su nombre');
ok((await guardar(pedido('RECEPCION', 'POST', datos), de(b.id))).status === 409, 'el mismo archivo no queda en dos fichas');

await prisma.clinicalForm.create({ data: { patientId: a.id, kind: 'formula', data: {} } });
const negado = await borrarPaciente(a.id).then(() => '', (e: Error) => e.message);
ok(/2 documentos de historia clínica/.test(negado), 'un paciente con historia no se borra', negado);
await unirFichas(b.id, a.id);
const lista = (await (await listar(pedido('RECEPCION'), de(b.id))).json()) as { items: Array<{ id: string }> };
ok(lista.items.length === 1 && lista.items[0].id === creada.id, 'al unir fichas el Word pasa a la que queda');
ok((await prisma.clinicalForm.count({ where: { patientId: b.id, kind: 'formula' } })) === 1, 'y los formatos del doctor también');

const cual = { params: { id: b.id, historiaId: creada.id } };

/* 27/12: se edita en pantalla y lo de antes queda, con quién y cuándo. */
const otro = (await (await pedirSubida(pedido('RECEPCION', 'POST', { carpeta: 'historias', contentType: TIPOS_WORD.docx, size: 10 }))).json()) as { urlDeSubida: string; ruta: string };
await fetch(otro.urlDeSubida, { method: 'PUT', body: 'cambiado' });
const editada = (await (await editar(pedido('RECEPCION', 'PUT', { ruta: otro.ruta, tamano: 8, sobre: permiso.ruta }), cual)).json()) as HistoriaWord;
ok(editada.ruta === otro.ruta && editada.editadoPor === 'Recepción' && editada.versiones[0]?.ruta === permiso.ruta, 'al editar, lo anterior queda como versión');
ok(objetos.size === 2, 'el archivo de antes no se borra');
const tercero = (await (await pedirSubida(pedido('RECEPCION', 'POST', { carpeta: 'historias', contentType: TIPOS_WORD.docx, size: 10 }))).json()) as { ruta: string };
ok((await editar(pedido('RECEPCION', 'PUT', { ruta: tercero.ruta, tamano: 8, sobre: permiso.ruta }), cual)).status === 409, 'si otra persona guardó antes, no se pisa');
ok((await guardar(pedido('RECEPCION', 'POST', datos), de(b.id))).status === 409, 'una versión anterior tampoco se reusa en otra ficha');

ok(fechaDelNombre('09-11-2026 2da PRP.doc') === '2026-11-09' && fechaDelNombre('02-10- 2026.doc') === '2026-10-02' && fechaDelNombre('1 control.doc') === '', 'la fecha sale del nombre del archivo');
const enLista = await pacientesConHistoria('Paciente Word');
ok(enLista.items[0]?.id === b.id && enLista.items[0].historias === 1, 'en la lista van primero los que tienen historia');

const cruzar = async (nombre: string, documento: string, celular: string) => (await cruzarPersonas([{ clave: 'x', nombre, documento, celular }]))[0];
ok((await cruzar('Paciente Word', '', '3001230001')).seguro === b.id, 'mismo nombre y mismo celular: es esa ficha');
const soloCelular = await cruzar('Otra Persona', '', '3001230001');
ok(soloCelular.seguro === null && soloCelular.candidatos.length > 0, 'el mismo celular con otro nombre no decide: se escoge');
ok((await cruzar('Pasiente Marcela Word', '', '3007777777')).candidatos[0]?.id === b.id, 'con una letra distinta en el nombre, se propone y no se decide');
const completa = await fichaParaHistoria({ patientId: b.id, nombre: 'Paciente Word', documento: '99.000.111', celular: '3009999999', nacimiento: '1990-01-02', avisos: ['Por confirmar: algo'] });
const quedo = await prisma.patient.findUniqueOrThrow({ where: { id: b.id } });
ok(completa.yaTiene.length === 1 && quedo.documentId === '99000111' && quedo.birthDate?.toISOString().slice(0, 10) === '1990-01-02' && quedo.phone === '573001230001', 'completa lo vacío y no toca el celular que ya estaba');
ok(/99000111|cédula/.test(await fichaParaHistoria({ patientId: null, nombre: 'Paciente Word', documento: '99000111', celular: '', nacimiento: '', avisos: [] }).then(() => '', (e: Error) => e.message)), 'una cédula que ya es de otra ficha no crea otro paciente');

ok((await borrar(pedido('RECEPCION', 'DELETE'), cual)).status === 403, 'recepción no borra una historia');
ok((await borrar(pedido('ADMIN', 'DELETE'), cual)).status === 200 && objetos.size === 0, 'administración sí, y se borra el archivo');

await limpiar();
s3.close();
await prisma.$disconnect();
console.log(malos ? `FALLOS: ${malos}` : 'TODO BIEN');
process.exit(malos ? 1 : 0);
