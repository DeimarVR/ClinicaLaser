import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { CONSENTIMIENTOS_DE_LA_CLINICA } from '../src/lib/consentimientosDeLaClinica.ts';
import { autollenar, camposDe, firmantesDe, rellenar, tieneMarcaDeFirmas } from '../src/lib/consentimientoCampos.ts';
import { armarPdf } from '../src/server/modules/consentimientos/documento.ts';

/**
 * LOS CONSENTIMIENTOS DE LA CLÍNICA, TAL CUAL (23/12).
 *
 * Que el texto sea el de ellos, que los espacios en blanco se llenen solos donde
 * se puede (nombre, cédula, fecha, ciudad), que la revocación NO se llene, y que
 * el PDF salga con las firmas de todos donde el documento lo dice.
 */

let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const doc = (clave: string) => CONSENTIMIENTOS_DE_LA_CLINICA.find((c) => c.clave === clave)!;
const hoy = new Date('2026-12-23T15:00:00Z');
const paciente = { nombre: 'Laura Prueba Gómez', documento: '1085123456', telefono: '3001234567', nacimiento: '1990-05-10', hoy };

/* ── El texto es el de ellos ── */
ok(doc('prp').cuerpo.includes('Plasma Rico en Plaquetas (PRP) es un procedimiento médico mínimamente invasivo'), 'el PRP con su texto');
ok(doc('medico').cuerpo.includes('PARA PROCDIMIENTOS QUIRURGICOS Y TERAPEUTICOS'), 'el del doctor con su errata «PROCDIMIENTOS», tal cual');
ok(doc('medico').cuerpo.includes('REVOCACIÓN CONSENTIMIENTO INFORMADO'), 'el del doctor trae la revocación');
ok(doc('implante').cuerpo.includes('REHABILITRACIÓN'), 'el de implante con su texto como viene');
ok(doc('mesoterapia').cuerpo.includes('LISTA DE CHEQUEO PARA TRATAMIENTO DE MESOTERAPIA'), 'la mesoterapia con su lista de chequeo');
ok(CONSENTIMIENTOS_DE_LA_CLINICA.every((c) => tieneMarcaDeFirmas(c.cuerpo)), 'los cuatro dicen dónde se firma');

/* ── Los espacios en blanco ── */
const prp = camposDe(doc('prp').cuerpo);
const llenos = autollenar(prp, paciente);
ok(prp.length === 6, 'el PRP tiene 6 espacios', String(prp.length));
ok(llenos[0] === paciente.nombre && llenos[1] === paciente.documento, '«Yo, ___» y la cédula se llenan solos', JSON.stringify(llenos.slice(0, 2)));
ok(JSON.stringify(llenos.slice(2)) === JSON.stringify(['23', 'diciembre', '26', 'Pasto']), 'y la fecha y la ciudad de «Firmo a los…»', JSON.stringify(llenos.slice(2)));

const medico = camposDe(doc('medico').cuerpo);
const llenosMedico = autollenar(medico, paciente);
const revocacion = medico.filter((c) => c.deRevocacion);
ok(revocacion.length >= 4, 'la revocación tiene sus espacios', String(revocacion.length));
ok(revocacion.every((c) => !llenosMedico[c.indice]), 'y NO se llenan al firmar');
const deEncabezado = (etiqueta: RegExp) => llenosMedico[medico.find((c) => etiqueta.test(c.etiqueta) && !c.deRevocacion)!.indice];
ok(deEncabezado(/CIUDAD Y FECHA/) === 'Pasto, 23 de diciembre de 2026', 'ciudad y fecha', deEncabezado(/CIUDAD Y FECHA/));
ok(deEncabezado(/EDAD/) === '36 años', 'la edad sale de la fecha de nacimiento', deEncabezado(/EDAD/));
ok(deEncabezado(/HISTORIA/) === paciente.documento, 'la historia es la cédula (así lo dice su manual)');
ok(deEncabezado(/TELÉFONO/) === paciente.telefono, 'el teléfono');

/* ── Quiénes firman ── */
ok(firmantesDe(doc('medico').cuerpo).map((f) => f.rol).join(',') === 'Paciente,Testigo o acudiente,Profesional,Segundo profesional', 'en el del doctor firman paciente, testigo y dos profesionales');
ok(firmantesDe(doc('prp').cuerpo).filter((f) => !f.opcional).map((f) => f.rol).join(',') === 'Paciente,Médico (firma y sello)', 'en el PRP el paciente y el médico son obligatorios');

/* ── El PDF ── */
// Una firma de mentira: un PNG de 1x1 vale para medir el armado.
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
for (const c of CONSENTIMIENTOS_DE_LA_CLINICA) {
  const campos = camposDe(c.cuerpo);
  const cuerpo = rellenar(c.cuerpo, autollenar(campos, paciente));
  const pdf = await armarPdf({
    templateName: c.nombre,
    version: 1,
    body: cuerpo,
    patientName: paciente.nombre,
    patientDocument: paciente.documento,
    professionalName: 'Dra. María Fernanda Eraso',
    signedAt: hoy,
    signaturePng: png,
    notes: null,
    firmas: firmantesDe(c.cuerpo).map((f) => ({ rol: f.rol, nombre: f.esPaciente ? paciente.nombre : `Firma de ${f.rol}`, documento: '12345', png })),
  });
  const leido = await PDFDocument.load(pdf);
  ok(leido.getPageCount() >= 2, `${c.clave}: el PDF sale (${leido.getPageCount()} páginas)`);
  fs.writeFileSync(`/tmp/consentimiento-${c.clave}.pdf`, pdf);
}
ok(rellenar('Yo, _____ y ____', ['Ana', '']) === 'Yo, Ana y ____', 'lo vacío se queda como raya, igual que en el papel');
ok(rellenar('del mes de ____del año 20 ____ en', ['diciembre', '26']) === 'del mes de diciembre del año 2026 en', 'y la fecha se lee bien: «diciembre del año 2026»', rellenar('del mes de ____del año 20 ____ en', ['diciembre', '26']));

console.log(malos ? `\n${malos} FALLOS` : '\nTodo bien.');
if (malos) process.exit(1);
