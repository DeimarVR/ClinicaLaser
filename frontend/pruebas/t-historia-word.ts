import http from 'node:http';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { GET as listar, POST as guardar } from '../src/app/api/patients/[id]/historias/route.ts';
import { DELETE as borrar } from '../src/app/api/patients/[id]/historias/[historiaId]/route.ts';
import { POST as pedirSubida } from '../src/app/api/uploads/route.ts';
import { GET as archivo } from '../src/app/api/archivos/[...clave]/route.ts';
import { unirFichas } from '../src/server/modules/patients/unir.service.ts';
import { borrarPaciente } from '../src/server/modules/patients/borrado.service.ts';
import { TIPOS_WORD, tipoDeWord } from '../src/lib/historiaEnWord.ts';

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
ok((await borrar(pedido('RECEPCION', 'DELETE'), cual)).status === 403, 'recepción no borra una historia');
ok((await borrar(pedido('ADMIN', 'DELETE'), cual)).status === 200 && objetos.size === 0, 'administración sí, y se borra el archivo');

await limpiar();
s3.close();
await prisma.$disconnect();
console.log(malos ? `FALLOS: ${malos}` : 'TODO BIEN');
process.exit(malos ? 1 : 0);
