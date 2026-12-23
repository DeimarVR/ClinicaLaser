import fs from 'node:fs';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { prisma } from './dobles/prisma.ts';
import { env } from './dobles/env.ts';
import { GET as listar, POST as crear } from '../src/app/api/patients/[id]/formatos/route.ts';
import { PUT as corregir, DELETE as borrar } from '../src/app/api/patients/[id]/formatos/[formId]/route.ts';
import { POST as pdfRuta } from '../src/app/api/patients/[id]/formatos/pdf/route.ts';
import { PDFDocument } from 'pdf-lib';
import { FORMATOS_CLINICOS, formatoPorClave, partirNombre, valoresIniciales } from '../src/lib/formatosClinicos.ts';
import { pdfDelFormato } from '../src/server/modules/formatos/pdf.ts';

/**
 * LOS FORMATOS DEL DOCTOR, TAL CUAL (23/12/2026): que cada uno salga como PDF
 * sobre su propio documento, con los datos del paciente puestos solos.
 */
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const paciente = { fullName: 'Laura Gómez Prueba', documentId: '1085111222', phone: '3001112233', birthDate: '1990-05-10', gender: 'FEMENINO', city: 'Pasto' };
const hoy = new Date('2026-12-23T15:30:00Z');
const extra = { quienAtiende: 'Recepción Prueba', medico: 'Dr. Prueba Cirujano', especialidad: 'Cirugía plástica', hoy };
const datosPaciente = { nombre: paciente.fullName, documento: paciente.documentId, tipoDocumento: 'CC' };

ok(JSON.stringify(partirNombre('Laura Gómez Prueba')) === JSON.stringify({ nombres: 'Laura', primerApellido: 'Gómez', segundoApellido: 'Prueba' }), 'nombre de tres palabras');
ok(partirNombre('Ana María López Díaz').nombres === 'Ana María', 'cuatro palabras: dos nombres');

const ap = valoresIniciales(formatoPorClave('apertura')!, paciente, extra);
ok(ap.nombres === paciente.fullName && ap.documento === paciente.documentId && ap.tipoDocumento === 'CC', 'la apertura trae nombre, cédula y tipo');
ok(ap.edad === '36 años' && ap.genero === 'Femenino' && ap.fechaApertura === '2026-12-23', 'y la edad, el género y la fecha', JSON.stringify([ap.edad, ap.genero, ap.fechaApertura]));
const an = valoresIniciales(formatoPorClave('anestesia')!, paciente, extra);
ok(an.sexo === 'F' && an.edad === '36' && an.primerApellido === 'Gómez' && an.cirujanos === extra.medico, 'la anestesia trae sexo, edad, apellidos y cirujano', JSON.stringify([an.sexo, an.edad, an.primerApellido]));
const pre = valoresIniciales(formatoPorClave('preconsulta')!, paciente, extra);
ok(pre.fecha === '2026-12-23' && pre.hora === '10:30', 'la preconsulta trae fecha y hora de Colombia', JSON.stringify([pre.fecha, pre.hora]));

const ejemplos: Record<string, Record<string, string>> = {
  apertura: { ...ap, estadoCivil: 'Soltero(a)', ocupacion: 'Docente', direccionTelefono: 'Calle 18 # 25-30, Pasto · 300 111 2233', responsable: 'Ana Prueba, madre, Calle 1, 300 000 0000', aseguradora: 'Particular' },
  trimestral: { ...valoresIniciales(formatoPorClave('trimestral')!, paciente, extra), m1_diagnostico: 'Lipodistrofia abdominal', m1_estilos: 'Caminar 30 minutos al día, hidratación, dormir 8 horas.', m1_prevencion: 'Control de tensión arterial cada mes.', m1_patrones: 'Dieta baja en sal y azúcares.', m1_alarma: 'Fiebre, dolor fuerte, enrojecimiento o secreción en la herida: venir de inmediato.', m1_formula: 'SI', m1_remision: 'NO', m1_paraclinicos: 'SI', m1_remisionPyP: 'NO', m1_recomendaciones: 'Usar la faja 6 semanas. Drenajes linfáticos 10 sesiones.', m2_fecha: '2027-01-23', m2_medico: 'Dr. Prueba Cirujano', m2_formula: 'NO' },
  formula: { ...valoresIniciales(formatoPorClave('formula')!, paciente, extra), indicaciones: '1. Acetaminofén 500 mg: tomar 1 tableta cada 8 horas por 5 días.\n2. Cefalexina 500 mg: tomar 1 cápsula cada 6 horas por 7 días.\n3. Faja de compresión: usar día y noche por 6 semanas.\n\nControl en 8 días.' },
  anestesia: { ...an, anestesiologo: 'Dr. Anestesia Prueba', diagnosticoPre: 'Lipodistrofia abdominal', cirugiaPropuesta: 'Liposucción abdominal' },
  odontologia: { ...valoresIniciales(formatoPorClave('odontologia')!, paciente, extra), direccion: 'Calle 18 # 25-30', departamento: 'Nariño', ocupacion: 'Docente' },
};

for (const f of FORMATOS_CLINICOS) {
  const filas = f.clase === 'bitacora'
    ? Array.from({ length: f.clave === 'preconsulta' ? 3 : 2 }, (_, n) => ({
        data: { ...valoresIniciales(f, paciente, extra), fecha: `2026-12-${20 + n}`, hora: `0${8 + n}:00`, ta: '120/80', p: '72', r: '16', t: '36,5', proceso: n === 1 ? 'Se toman signos vitales, se revisa la historia clínica y los exámenes de laboratorio. La paciente refiere dolor leve en la zona tratada desde hace dos días, sin fiebre. Se explica el procedimiento y se resuelven dudas.' : 'Signos vitales normales. Paciente lista para la consulta.' },
        firma: 'Auxiliar Prueba',
      }))
    : undefined;
  const pdf = await pdfDelFormato(f, { data: ejemplos[f.clave], filas }, datosPaciente);
  const leido = await PDFDocument.load(pdf);
  ok(leido.getPageCount() >= 1, `${f.clave}: sale el PDF (${leido.getPageCount()} páginas)`);
  fs.writeFileSync(`/tmp/formato-${f.clave}.pdf`, pdf);
}

/* Muchas atenciones: la pre y posconsulta pasan a otra hoja con su cabecera. */
const muchas = Array.from({ length: 60 }, (_, n) => ({ data: { fecha: '2026-12-01', hora: `${String(8 + (n % 10)).padStart(2, '0')}:00`, proceso: `Atención ${n + 1}` }, firma: 'Auxiliar' }));
const largo = await PDFDocument.load(await pdfDelFormato(formatoPorClave('posconsulta')!, { filas: muchas }, datosPaciente));
ok(largo.getPageCount() >= 2, 'con 60 atenciones la posconsulta sigue en otra hoja', String(largo.getPageCount()));

/* ── Por la API, contra la base ── */
env.JWT_SECRET = 'prueba';
env.JWT_EXPIRES_IN = '7d';
const ficha = await prisma.patient.upsert({
  where: { publicToken: 'pt-formatos' },
  update: {},
  create: { fullName: 'Laura Gómez Prueba', documentId: '1085999111', phone: '573001112299', publicToken: 'pt-formatos', gender: 'FEMENINO' },
});
await prisma.clinicalForm.deleteMany({ where: { patientId: ficha.id } });
const firmar = (role: string, nombre: string) => jwt.sign({ sub: `u-${role}`, email: `${role}@prueba.co`, role, fullName: nombre }, 'prueba');
const pedir = (metodo: string, url: string, token: string, cuerpo?: unknown) =>
  new NextRequest(new URL(url, 'http://localhost'), {
    method: metodo,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
  });
const recepcion = firmar('RECEPCION', 'Auxiliar Prueba');
const admin = firmar('ADMIN', 'Admin Prueba');
const ctx = { params: { id: ficha.id } };

const r1 = await crear(pedir('POST', `/api/patients/${ficha.id}/formatos`, recepcion, { clave: 'preconsulta', data: { fecha: '2026-12-23', hora: '09:00', ta: '120/80', proceso: 'Signos tomados', inventado: 'no entra' } }), ctx);
const fila = (await r1.json()) as { id: string; data: Record<string, string>; createdByName: string };
ok(r1.status === 201 && fila.createdByName === 'Auxiliar Prueba', 'se agrega una atención de preconsulta firmada por quien la hizo');
ok(!('inventado' in fila.data), 'lo que no es del formato no entra a la historia');
const malFecha = await crear(pedir('POST', `/api/patients/${ficha.id}/formatos`, recepcion, { clave: 'preconsulta', data: { fecha: '23/12/2026' } }), ctx);
ok(malFecha.status === 422, 'una fecha mal escrita se rechaza', String(malFecha.status));
const imp = await crear(pedir('POST', `/api/patients/${ficha.id}/formatos`, recepcion, { clave: 'anestesia', data: {} }), ctx);
ok(imp.status === 400, 'la anestesia no se guarda: se imprime', String(imp.status));

const a1 = await crear(pedir('POST', `/api/patients/${ficha.id}/formatos`, recepcion, { clave: 'apertura', data: { nombres: 'Laura Gómez Prueba', fechaApertura: '2026-12-23' } }), ctx);
const a2 = await crear(pedir('POST', `/api/patients/${ficha.id}/formatos`, recepcion, { clave: 'apertura', data: { nombres: 'Otra' } }), ctx);
ok(a1.status === 201 && a2.status === 409, 'la apertura es una sola por paciente', `${a1.status} ${a2.status}`);
const apertura = (await a1.json()) as { id: string };
const c1 = await corregir(pedir('PUT', '/x', recepcion, { data: { nombres: 'Laura Gómez Prueba', ocupacion: 'Docente' } }), { params: { id: ficha.id, formId: apertura.id } });
ok(c1.status === 200 && ((await c1.json()) as { data: Record<string, string> }).data.ocupacion === 'Docente', 'y se puede corregir');

const lista = (await (await listar(pedir('GET', '/x', recepcion), ctx)).json()) as { items: unknown[] };
ok(lista.items.length === 2, 'la ficha muestra lo guardado', String(lista.items.length));

const pdfBitacora = await pdfRuta(pedir('POST', '/x', recepcion, { clave: 'preconsulta' }), ctx);
ok(pdfBitacora.status === 200 && pdfBitacora.headers.get('content-type') === 'application/pdf', 'el PDF de la preconsulta sale');
const pdfApertura = await pdfRuta(pedir('POST', '/x', recepcion, { clave: 'apertura', id: apertura.id }), ctx);
ok(pdfApertura.status === 200 && (await PDFDocument.load(await pdfApertura.arrayBuffer())).getPageCount() === 1, 'y el de la apertura, en su hoja');
const pdfImpreso = await pdfRuta(pedir('POST', '/x', recepcion, { clave: 'odontologia', data: { nombres: 'Laura' } }), ctx);
ok(pdfImpreso.status === 200 && (await PDFDocument.load(await pdfImpreso.arrayBuffer())).getPageCount() === 4, 'la odontológica sale con sus 4 páginas');

const b1 = await borrar(pedir('DELETE', '/x', recepcion), { params: { id: ficha.id, formId: fila.id } });
const b2 = await borrar(pedir('DELETE', '/x', admin), { params: { id: ficha.id, formId: fila.id } });
ok(b1.status === 403 && b2.status === 200, 'borrar de la historia: solo la administración', `${b1.status} ${b2.status}`);

await prisma.clinicalForm.deleteMany({ where: { patientId: ficha.id } });
await prisma.$disconnect();

console.log(malos ? `\n${malos} FALLOS` : '\nTodo bien.');
if (malos) process.exit(1);
