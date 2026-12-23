import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib';
import { soloLatin1 } from '../consentimientos/documento';
import { fechaDeFormato, type FormatoClinico } from '@/lib/formatosClinicos';
import membreteFormula from './recursos/membreteFormula';
import logoUnidad from './recursos/logoUnidad';
import pdfApertura from './recursos/pdfApertura';
import pdfTrimestral from './recursos/pdfTrimestral';
import pdfAnestesia from './recursos/pdfAnestesia';
import pdfOdontologia from './recursos/pdfOdontologia';

/**
 * LOS FORMATOS DEL DOCTOR, TAL CUAL (23/12/2026).
 *
 * Cada PDF sale de SU documento: la apertura, la trimestral, la anestesia y la
 * odontológica son sus propias páginas (convertidas de su Word, Excel o PDF)
 * con los datos escritos encima en las casillas; la fórmula va sobre su hoja
 * membreteada. La pre y posconsulta se dibujan con su misma cabecera, sus
 * mismas columnas y sus mismas medidas, porque en su Word las dos tablas se
 * parten a mitad de página y no hay dónde escribir las filas que sobran.
 *
 * Las posiciones están medidas sobre sus páginas (en puntos, desde arriba) y
 * probadas imprimiendo un paciente de prueba encima.
 */

const TINTA = rgb(0.05, 0.16, 0.45);
const NEGRO = rgb(0, 0, 0);
const BLANCO = rgb(1, 1, 1);

type Datos = Record<string, string | undefined>;

const desdeBase64 = (b64: string) => Uint8Array.from(Buffer.from(b64, 'base64'));

interface Lapiz {
  normal: PDFFont;
  negrita: PDFFont;
}

/** Escribe en una casilla: `y` es el CENTRO de la casilla medido desde arriba. */
function escribir(pag: PDFPage, f: PDFFont, texto: string | undefined, x: number, y: number, tam = 8.5, anchoMax?: number) {
  let t = soloLatin1((texto ?? '').replace(/\s+/g, ' ').trim());
  if (!t) return;
  if (anchoMax) while (t.length > 1 && f.widthOfTextAtSize(t, tam) > anchoMax) t = t.slice(0, -1);
  pag.drawText(t, { x, y: pag.getHeight() - y - tam * 0.35, size: tam, font: f, color: TINTA });
}

/** Parte un texto en renglones que caben en `ancho`. */
function renglones(texto: string, f: PDFFont, tam: number, ancho: number): string[] {
  const salida: string[] = [];
  // Se parte por renglones ANTES de limpiar: `soloLatin1` se come los saltos de línea.
  for (const crudo of (texto ?? '').split(/\r?\n/)) {
    const parrafo = soloLatin1(crudo);
    const palabras = parrafo.split(/\s+/).filter(Boolean);
    if (!palabras.length) {
      salida.push('');
      continue;
    }
    let linea = '';
    for (const p of palabras) {
      const prueba = linea ? `${linea} ${p}` : p;
      if (f.widthOfTextAtSize(prueba, tam) <= ancho) linea = prueba;
      else {
        if (linea) salida.push(linea);
        linea = p;
        while (f.widthOfTextAtSize(linea, tam) > ancho && linea.length > 1) {
          let c = linea.length - 1;
          while (c > 1 && f.widthOfTextAtSize(linea.slice(0, c), tam) > ancho) c -= 1;
          salida.push(linea.slice(0, c));
          linea = linea.slice(c);
        }
      }
    }
    if (linea) salida.push(linea);
  }
  return salida;
}

/** Texto en una caja (de arriba hacia abajo, con margen). Lo que no cabe se corta con «…». */
function enCaja(pag: PDFPage, f: PDFFont, texto: string | undefined, x0: number, top: number, x1: number, bottom: number, tam = 7.5) {
  if (!texto?.trim()) return;
  const alto = tam + 1.8;
  const caben = Math.max(1, Math.floor((bottom - top - 4) / alto));
  let lineas = renglones(texto, f, tam, x1 - x0 - 6);
  if (lineas.length > caben) {
    lineas = lineas.slice(0, caben);
    lineas[caben - 1] = `${lineas[caben - 1].slice(0, -2)}…`;
  }
  // Una sola línea va centrada en la altura, como se escribiría a mano.
  const inicio = lineas.length === 1 ? (top + bottom) / 2 : top + 2 + alto / 2;
  lineas.forEach((l, i) => {
    pag.drawText(soloLatin1(l), { x: x0 + 3, y: pag.getHeight() - (inicio + i * alto) - tam * 0.35, size: tam, font: f, color: TINTA });
  });
}

/** Una X en una casilla de marcar. */
function marcar(pag: PDFPage, f: PDFFont, x0: number, x1: number, top: number, bottom: number) {
  const tam = 9;
  const ancho = f.widthOfTextAtSize('X', tam);
  pag.drawText('X', { x: (x0 + x1) / 2 - ancho / 2, y: pag.getHeight() - (top + bottom) / 2 - tam * 0.35, size: tam, font: f, color: TINTA });
}

/** Tapa un texto de muestra del formato («DD», «MM»…) para escribir encima. */
function tapar(pag: PDFPage, x0: number, top: number, x1: number, bottom: number) {
  pag.drawRectangle({ x: x0, y: pag.getHeight() - bottom, width: x1 - x0, height: bottom - top, color: BLANCO });
}

async function lapiz(pdf: PDFDocument): Promise<Lapiz> {
  return { normal: await pdf.embedFont(StandardFonts.Helvetica), negrita: await pdf.embedFont(StandardFonts.HelveticaBold) };
}

const TIPOS_DOC: Record<string, string> = {
  CC: 'Cédula de ciudadanía',
  TI: 'Tarjeta de identidad',
  CE: 'Cédula de extranjería',
  PA: 'Pasaporte',
  RC: 'Registro civil',
  PEP: 'PEP',
};

/* ── APERTURA DE LA HISTORIA CLÍNICA (su Excel, la copia de arriba) ───────── */

async function apertura(d: Datos): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(desdeBase64(pdfApertura));
  const l = await lapiz(pdf);
  const p = pdf.getPage(0);
  escribir(p, l.normal, fechaDeFormato(d.fechaApertura), 250, 111.5, 9);
  enCaja(p, l.normal, d.nombres, 278, 122, 554, 146, 9);
  escribir(p, l.normal, TIPOS_DOC[d.tipoDocumento ?? ''] ?? d.tipoDocumento, 186, 160, 8.5, 112);
  escribir(p, l.normal, d.documento, 424, 160, 9, 128);
  escribir(p, l.normal, d.estadoCivil, 186, 183.5, 8.5, 112);
  escribir(p, l.normal, fechaDeFormato(d.nacimiento), 424, 183.5, 9);
  escribir(p, l.normal, d.edad, 130, 204.5, 8.5, 50);
  escribir(p, l.normal, d.genero, 244, 204.5, 8.5, 54);
  escribir(p, l.normal, d.ocupacion, 366, 204.5, 8.5, 186);
  enCaja(p, l.normal, d.direccionTelefono, 182, 218, 554, 248, 8.5);
  enCaja(p, l.normal, d.responsable, 64, 268, 554, 302, 8.5);
  escribir(p, l.normal, d.aseguradora, 250, 317, 8.5, 300);
  escribir(p, l.normal, d.quienAbre, 68, 362, 9, 480);
  return pdf.save();
}

/* ── ATENCIÓN EN POSCONSULTA TRIMESTRAL (su Excel, dos hojas) ─────────────── */

const MESES_X: Array<[number, number]> = [
  [93.3, 306.0],
  [306.0, 518.7],
  [518.7, 734.4],
];
const FILAS_TEXTO: Array<[string, number, number]> = [
  ['medico', 154.5, 180.7],
  ['diagnostico', 180.7, 207.0],
  ['estilos', 207.0, 270.7],
  ['prevencion', 270.7, 334.4],
  ['patrones', 334.4, 396.7],
  ['alarma', 396.7, 462.6],
];
const FILAS_SINO: Array<[string, number, number]> = [
  ['formula', 462.6, 485.9],
  ['remision', 485.9, 504.6],
  ['paraclinicos', 504.6, 523.4],
  ['remisionPyP', 523.4, 568.3],
];
/** Las casillas de SI y de NO de cada mes. */
const CASILLAS: Array<{ si: [number, number]; no: [number, number] }> = [
  { si: [107.5, 121.6], no: [140.1, 154.3] },
  { si: [320.1, 334.3], no: [352.8, 367.0] },
  { si: [532.8, 547.0], no: [565.5, 582.7] },
];

async function trimestral(d: Datos, paciente: { nombre: string; documento: string }): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(desdeBase64(pdfTrimestral));
  const l = await lapiz(pdf);
  const p1 = pdf.getPage(0);
  const p2 = pdf.getPageCount() > 1 ? pdf.getPage(1) : null;
  escribir(p1, l.normal, paciente.nombre, 97, 99, 9.5, 420);
  enCaja(p1, l.normal, paciente.documento, 582.7, 82.5, 734.4, 115.5, 9);
  MESES_X.forEach(([x0, x1], i) => {
    const m = (k: string) => d[`m${i + 1}_${k}`];
    enCaja(p1, l.normal, fechaDeFormato(m('fecha'), true), x0, 128.2, x1, 154.5, 8.5);
    for (const [k, top, bottom] of FILAS_TEXTO) enCaja(p1, l.normal, m(k), x0, top, x1, bottom, 7.5);
    for (const [k, top, bottom] of FILAS_SINO) {
      const v = (m(k) ?? '').toUpperCase();
      if (v === 'SI') marcar(p1, l.negrita, CASILLAS[i].si[0], CASILLAS[i].si[1], top, bottom);
      if (v === 'NO') marcar(p1, l.negrita, CASILLAS[i].no[0], CASILLAS[i].no[1], top, bottom);
    }
    if (p2) {
      enCaja(p2, l.normal, m('recomendaciones'), x0, 11.3, x1, 57.8, 7.5);
      enCaja(p2, l.normal, m('responsable'), x0, 57.8, x1, 84.8, 7.5);
    }
  });
  return pdf.save();
}

/* ── FÓRMULA MÉDICA (su hoja membreteada) ─────────────────────────────────── */

async function formula(d: Datos, firmaPng?: Uint8Array | null): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const l = await lapiz(pdf);
  const fondo = await pdf.embedJpg(desdeBase64(membreteFormula));
  const firma = firmaPng ? await pdf.embedPng(firmaPng).catch(() => null) : null;
  const ANCHO = 792;
  const ALTO = 612;
  // La hoja cabe a lo alto; a los lados quedan 5,5 puntos de margen.
  const anchoFondo = (fondo.width / fondo.height) * ALTO;
  const x0 = (ANCHO - anchoFondo) / 2;
  const escala = ALTO / 626; // medido sobre la vista de 800 x 626

  const lineas = renglones(d.indicaciones ?? '', l.normal, 11, 430);
  const POR_HOJA = 17;
  const hojas = Math.max(1, Math.ceil(lineas.length / POR_HOJA));
  for (let h = 0; h < hojas; h += 1) {
    const p = pdf.addPage([ANCHO, ALTO]);
    p.drawImage(fondo, { x: x0, y: 0, width: anchoFondo, height: ALTO });
    const base = (yVista: number) => ALTO - yVista * escala;
    const txt = (t: string | undefined, x: number, yVista: number, tam = 10.5) => {
      const s = soloLatin1((t ?? '').trim());
      if (s) p.drawText(s, { x: x0 + x * escala, y: base(yVista), size: tam, font: l.normal, color: TINTA });
    };
    txt(d.especialidad, 252, 93.5);
    txt(fechaDeFormato(d.fecha), 222, 122.5);
    txt(d.nombre, 236, 153.5);
    lineas.slice(h * POR_HOJA, (h + 1) * POR_HOJA).forEach((linea, i) => {
      p.drawText(linea, { x: x0 + 80 * escala, y: base(250) - i * 15.5, size: 11, font: l.normal, color: TINTA });
    });
    if (h === hojas - 1) {
      // La firma del médico, abajo a la izquierda (donde no la tapa el dibujo).
      const yLinea = base(560);
      if (firma) {
        const alto = 38;
        const ancho = Math.min(150, (firma.width / firma.height) * alto);
        p.drawImage(firma, { x: x0 + 80 * escala, y: yLinea + 3, width: ancho, height: alto });
      }
      p.drawLine({ start: { x: x0 + 80 * escala, y: yLinea }, end: { x: x0 + 80 * escala + 190, y: yLinea }, thickness: 0.7, color: rgb(0.45, 0.45, 0.45) });
      const medico = soloLatin1((d.medico ?? '').trim());
      if (medico) p.drawText(medico, { x: x0 + 80 * escala, y: yLinea - 12, size: 9.5, font: l.negrita, color: TINTA });
    }
    if (hojas > 1) {
      p.drawText(`Hoja ${h + 1} de ${hojas}`, { x: x0 + 80 * escala, y: 18, size: 8, font: l.normal, color: rgb(0.45, 0.45, 0.45) });
    }
  }
  pdf.setTitle(soloLatin1(`Formula medica - ${d.nombre ?? ''}`));
  return pdf.save();
}

/* ── REGISTRO DE ANESTESIA (su Word; se llena a mano en la cirugía) ───────── */

async function anestesia(d: Datos): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(desdeBase64(pdfAnestesia));
  const l = await lapiz(pdf);
  const p = pdf.getPage(0);
  const [anio, mes, dia] = (d.fecha ?? '').split('-');
  if (dia) {
    tapar(p, 103.5, 113.5, 118, 122.5);
    tapar(p, 127.5, 113.5, 142, 122.5);
    tapar(p, 155.5, 113.5, 177, 122.5);
    escribir(p, l.normal, dia, 106, 119, 8);
    escribir(p, l.normal, mes, 130, 119, 8);
    escribir(p, l.normal, anio, 158, 119, 8);
  }
  escribir(p, l.normal, d.hc, 455, 119, 8, 110);
  escribir(p, l.normal, (d.primerApellido ?? '').toUpperCase(), 103, 128, 8, 110);
  escribir(p, l.normal, (d.segundoApellido ?? '').toUpperCase(), 247, 128, 8, 125);
  escribir(p, l.normal, (d.nombres ?? '').toUpperCase(), 382, 128, 8, 95);
  const sexo = (d.sexo ?? '').toUpperCase().slice(0, 1);
  if (sexo === 'M' || sexo === 'F') {
    const cx = sexo === 'M' ? 539 : 560.5;
    p.drawEllipse({ x: cx, y: p.getHeight() - 127, xScale: 6.5, yScale: 5, borderColor: TINTA, borderWidth: 1 });
  }
  if (d.edad) {
    tapar(p, 104, 140, 112, 149);
    escribir(p, l.normal, `${d.edad}a`, 102.5, 145, 8);
  }
  escribir(p, l.normal, d.anestesiologo, 117, 176.5, 8, 150);
  escribir(p, l.normal, d.cirujanos, 268, 176.5, 8, 160);
  escribir(p, l.normal, d.diagnosticoPre, 130, 186.5, 8, 262);
  escribir(p, l.normal, d.cirugiaPropuesta, 130, 196.5, 8, 262);
  return pdf.save();
}

/* ── HISTORIA CLÍNICA ODONTOLÓGICA (su PDF; se llena a mano) ──────────────── */

async function odontologia(d: Datos): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(desdeBase64(pdfOdontologia));
  const l = await lapiz(pdf);
  const p = pdf.getPage(0);
  escribir(p, l.normal, d.hc, 342, 137, 9, 90);
  const [anio, mes, dia] = (d.fecha ?? '').split('-');
  escribir(p, l.normal, dia, 470, 134, 9);
  escribir(p, l.normal, mes, 506, 134, 9);
  escribir(p, l.normal, anio, 538, 134, 9);
  escribir(p, l.normal, (d.primerApellido ?? '').toUpperCase(), 39, 175, 9, 130);
  escribir(p, l.normal, (d.segundoApellido ?? '').toUpperCase(), 176, 175, 9, 128);
  escribir(p, l.normal, (d.nombres ?? '').toUpperCase(), 311, 175, 9, 130);
  escribir(p, l.normal, d.tipoDocumento, 448, 175, 8.5, 18);
  escribir(p, l.normal, d.documento, 470, 175, 9, 102);
  const [na, nm, nd] = (d.nacimiento ?? '').split('-');
  escribir(p, l.normal, nd, 70, 205.5, 8);
  escribir(p, l.normal, nm, 98, 205.5, 8);
  escribir(p, l.normal, na, 125, 205.5, 8);
  escribir(p, l.normal, d.direccion, 262, 192, 8, 180);
  escribir(p, l.normal, d.telefono, 490, 192, 8, 85);
  escribir(p, l.normal, (d.sexo ?? '').toUpperCase().slice(0, 1), 50, 236, 8);
  escribir(p, l.normal, d.edad, 84, 236, 8, 30);
  escribir(p, l.normal, d.municipio, 178, 236, 8, 56);
  escribir(p, l.normal, d.departamento, 238, 236, 8, 58);
  escribir(p, l.normal, d.ocupacion, 348, 221, 8, 140);
  return pdf.save();
}

/* ── PRE Y POSCONSULTA (su Word, dibujado con sus medidas) ────────────────── */

export interface FilaDeBitacora {
  data: Datos;
  firma: string;
}

const COL = { x0: 79.7, fecha: 130.3, hora: 186.3, firma: 443.8, x1: 565.2 };
const ALTO_FILA = 13.4;
const SUELO = 752;

function cabecera(p: PDFPage, l: Lapiz, logo: Awaited<ReturnType<PDFDocument['embedJpg']>>, folio: number) {
  const H = p.getHeight();
  const linea = (x0: number, y0: number, x1: number, y1: number, ancho = 0.75) =>
    p.drawLine({ start: { x: x0, y: H - y0 }, end: { x: x1, y: H - y1 }, thickness: ancho, color: NEGRO });
  // El recuadro de la cabecera, con sus divisiones, tal cual su Word.
  linea(42, 35.6, 570, 35.6);
  linea(42, 87.8, 570, 87.8);
  linea(42, 35.6, 42, 87.8);
  linea(570, 35.6, 570, 87.8);
  linea(182, 35.6, 182, 87.8);
  linea(406.7, 35.6, 406.7, 87.8);
  linea(182, 56.1, 570, 56.1);
  linea(406.7, 46.0, 570, 46.0);
  linea(406.7, 76.1, 570, 76.1);
  const ancho = 129;
  const alto = (logo.height / logo.width) * ancho;
  p.drawImage(logo, { x: 46, y: H - 40 - Math.min(alto, 46), width: ancho, height: Math.min(alto, 46) });
  const centro = (t: string, y: number, x0 = 182, x1 = 406.7, f = l.negrita, tam = 6.5) => {
    const s = soloLatin1(t);
    p.drawText(s, { x: (x0 + x1) / 2 - f.widthOfTextAtSize(s, tam) / 2, y: H - y - tam * 0.35, size: tam, font: f, color: NEGRO });
  };
  centro('MACROPROCESO DE ATENCION CLIENTE ASISTENCIAL –', 42);
  centro('PROCESO DE GESTION DE ASISTENCIAL', 50.5);
  centro('PROCEDIMIENTO DE POSCONSULTA', 72);
  const der = (t: string, y: number, f = l.normal, tam = 6.5) =>
    p.drawText(soloLatin1(t), { x: 410, y: H - y - tam * 0.35, size: tam, font: f, color: NEGRO });
  der('Versión: 1', 41);
  der('Fecha: 1 de Junio de 2017', 51);
  der('Referencia: Formato de historia clínica', 62);
  der('F4_PR2_P1_MP1', 70.5);
  der(`FOLIO No: ${folio}`, 82);
}

async function bitacora(clase: 'preconsulta' | 'posconsulta', filas: FilaDeBitacora[], paciente: { nombre: string; documento: string; tipo: string }) {
  const pdf = await PDFDocument.create();
  const l = await lapiz(pdf);
  const logo = await pdf.embedJpg(desdeBase64(logoUnidad));
  const conSignos = clase === 'preconsulta';
  const titulo = conSignos ? 'REGISTRO DE PRECONSULTA' : 'REGISTRO DE POSCONSULTA';
  const columna = conSignos ? 'PROCESO DE PRECONSULTA' : 'PROCESO DE POSCONSULTA';

  /* Las filas de texto: una atención puede ocupar varios renglones. */
  type Renglon = { fecha?: string; hora?: string; texto: string; firma?: string };
  const todos: Renglon[] = [];
  const ordenadas = [...filas].sort((a, b) => `${a.data.fecha}${a.data.hora}`.localeCompare(`${b.data.fecha}${b.data.hora}`));
  for (const f of ordenadas) {
    const signos = conSignos
      ? [['T.A', f.data.ta], ['P', f.data.p], ['R', f.data.r], ['T', f.data.t]].filter(([, v]) => v?.trim()).map(([k, v]) => `${k} ${v}`).join(' · ')
      : '';
    const texto = [signos, f.data.proceso?.trim()].filter(Boolean).join(' — ');
    const partes = renglones(texto || ' ', l.normal, 7, COL.firma - COL.hora - 6);
    partes.forEach((t, i) => todos.push(i === 0 ? { fecha: fechaDeFormato(f.data.fecha), hora: f.data.hora, texto: t, firma: f.firma } : { texto: t }));
  }
  const ultima = ordenadas[ordenadas.length - 1]?.data ?? {};

  let i = 0;
  let folio = 1;
  do {
    const p = pdf.addPage([612, 792]);
    const H = p.getHeight();
    const linea = (x0: number, y0: number, x1: number, y1: number) =>
      p.drawLine({ start: { x: x0, y: H - y0 }, end: { x: x1, y: H - y1 }, thickness: 0.6, color: NEGRO });
    const texto = (t: string, x: number, y: number, f = l.negrita, tam = 8.5, color = NEGRO) =>
      p.drawText(soloLatin1(t), { x, y: H - y - tam * 0.35, size: tam, font: f, color });
    const centrado = (t: string, x0: number, x1: number, y: number, f = l.negrita, tam = 8.5) => {
      const s = soloLatin1(t);
      texto(s, (x0 + x1) / 2 - f.widthOfTextAtSize(s, tam) / 2, y, f, tam);
    };
    cabecera(p, l, logo, folio);
    centrado(titulo, 42, 570, 106, l.negrita, 10.5);

    // Identificación del paciente.
    let y = 129.2;
    const fila = (alto: number) => {
      linea(COL.x0, y, COL.x1, y);
      y += alto;
    };
    fila(0);
    centrado('IDENTIFICACION DEL PACIENTE', COL.x0, COL.x1, y + 7.2, l.negrita, 9);
    fila(14.3);
    texto('Nº Historia Clínica:', COL.x0 + 4, y + 7.2);
    texto(paciente.documento, 215, y + 7.2, l.normal, 8.5, TINTA);
    fila(14.4);
    texto('Nombres y Apellidos:', COL.x0 + 4, y + 7.1);
    linea(322.4, y, 322.4, y + 14.2);
    texto(paciente.nombre, 326, y + 7.1, l.normal, 8.5, TINTA);
    fila(14.2);
    texto('Documento de Identificación:', COL.x0 + 4, y + 7.2);
    texto(paciente.tipo, 245, y + 7.2, l.normal, 8.5, TINTA);
    linea(322.4, y, 322.4, y + 14.4);
    texto('Nº:', 325, y + 7.2);
    texto(paciente.documento, 342, y + 7.2, l.normal, 8.5, TINTA);
    fila(14.4);
    if (conSignos) {
      centrado('SIGNOS VITALES', COL.x0, COL.x1, y + 7.1, l.negrita, 9);
      fila(14.3);
      const celdas: Array<[string, string | undefined, number, number]> = [
        ['T.A:', ultima.ta, COL.x0, 201.0],
        ['P:', ultima.p, 201.0, 322.4],
        ['R:', ultima.r, 322.4, 443.8],
        ['T:', ultima.t, 443.8, COL.x1],
      ];
      for (const [k, v, x0, x1] of celdas) {
        if (x0 > COL.x0) linea(x0, y, x0, y + 14.2);
        texto(k, x0 + 4, y + 7.1);
        if (v) texto(v, x0 + 26, y + 7.1, l.normal, 8.5, TINTA);
        void x1;
      }
      fila(14.2);
    }
    // Encabezado de columnas.
    const yCol = y;
    centrado('FECHA', COL.x0, COL.fecha, y + 6.5, l.negrita, 7);
    centrado('HORA', COL.fecha, COL.hora, y + 6.5, l.negrita, 7);
    centrado(columna, COL.hora, COL.firma, y + 6.5, l.negrita, 7);
    centrado('FIRMA', COL.firma, COL.x1, y + 6.5, l.negrita, 7);
    fila(13);
    // Las filas.
    while (y + ALTO_FILA <= SUELO) {
      const r = todos[i];
      if (r) {
        if (r.fecha) texto(r.fecha, COL.x0 + 3, y + ALTO_FILA / 2, l.normal, 7, TINTA);
        if (r.hora) texto(r.hora, COL.fecha + 3, y + ALTO_FILA / 2, l.normal, 7, TINTA);
        texto(r.texto, COL.hora + 3, y + ALTO_FILA / 2, l.normal, 7, TINTA);
        if (r.firma) {
          let firma = soloLatin1(r.firma);
          while (firma.length > 1 && l.normal.widthOfTextAtSize(firma, 6.5) > COL.x1 - COL.firma - 6) firma = firma.slice(0, -1);
          texto(firma, COL.firma + 3, y + ALTO_FILA / 2, l.normal, 6.5, TINTA);
        }
        i += 1;
      }
      fila(ALTO_FILA);
    }
    linea(COL.x0, y, COL.x1, y);
    // Las verticales de la tabla.
    linea(COL.x0, 129.2, COL.x0, y);
    linea(COL.x1, 129.2, COL.x1, y);
    for (const x of [COL.fecha, COL.hora, COL.firma]) linea(x, yCol, x, y);
    folio += 1;
  } while (i < todos.length);

  return pdf.save();
}

/* ── El que corresponde ──────────────────────────────────────────────────── */

export interface PacienteDelFormato {
  nombre: string;
  documento: string;
  tipoDocumento: string;
}

export async function pdfDelFormato(
  formato: FormatoClinico,
  entrada: { data?: Datos; filas?: FilaDeBitacora[]; firmaPng?: Uint8Array | null },
  paciente: PacienteDelFormato,
): Promise<Uint8Array> {
  const d = entrada.data ?? {};
  switch (formato.clave) {
    case 'apertura':
      return apertura(d);
    case 'trimestral':
      return trimestral(d, { nombre: paciente.nombre, documento: [paciente.tipoDocumento, paciente.documento].filter(Boolean).join(' ') });
    case 'formula':
      return formula(d, entrada.firmaPng);
    case 'anestesia':
      return anestesia(d);
    case 'odontologia':
      return odontologia(d);
    case 'preconsulta':
    case 'posconsulta':
      return bitacora(formato.clave, entrada.filas ?? [], { nombre: paciente.nombre, documento: paciente.documento, tipo: paciente.tipoDocumento });
    default:
      throw new Error(`No hay PDF para el formato ${formato.clave}`);
  }
}
