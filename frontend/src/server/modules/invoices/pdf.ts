import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';
import {
  FILAS_IMPRESAS,
  MEMBRETE,
  membreteDe,
  type MedicoDeLaFactura,
  TITULOS,
  claveFecha,
  numeroFormateado,
  partesFecha,
  pesos,
  telefonoLocal,
} from '@/lib/facturacion';
import { soloLatin1 } from '../consentimientos/documento';
import { LOGO_DEL_MEMBRETE_PNG } from './logoDelMembrete';

/**
 * LA FACTURA EN PDF, para mandarla por correo (5/11; rehecha el 18/11).
 *
 * La primera versión era una hoja genérica («eso tan feo», dijo el dueño al
 * recibirla). Ahora es la MISMA hoja que se ve e imprime en el panel
 * (`components/admin/DocumentoImpreso.tsx`), calcada del talonario: el logo y
 * el NIT, los datos del centro con los servicios en cursiva, la línea verde, la
 * fecha en tres casillas, el recuadro de FACTURA N.º en rojo y la casilla de
 * cotización, el cliente con sus rótulos, el cuadro de conceptos con sus diez
 * filas, la nota legal al lado de abono y saldo, la firma autorizada con el
 * TOTAL y el recuadro de «Aceptada». Si se cambia la del panel, se cambia aquí.
 *
 * El logo va dentro del código (`logoDelMembrete.ts`): `public/` no viaja con
 * la función de Vercel.
 */

/* A4, como la hoja del panel (210 mm). En puntos. */
const ANCHO = 595.28;
const ALTO = 841.89;
const MARGEN = 32;

const VERDE = rgb(0 / 255, 50 / 255, 90 / 255); // azul marino de la guía de Clinilaser
const VERDE_SUAVE = rgb(0.62, 0.72, 0.86);
const TINTA = rgb(24 / 255, 24 / 255, 27 / 255);
const TINTA_SUAVE = rgb(0.32, 0.32, 0.36);
const ROJO = rgb(220 / 255, 38 / 255, 38 / 255);
const BLANCO = rgb(1, 1, 1);

export interface FacturaParaPdf {
  number: number;
  series: string;
  type: 'FACTURA' | 'COTIZACION';
  status: string;
  issueDate: Date | string;
  clientName: string;
  clientDocument: string | null;
  clientPhone: string | null;
  items: Array<{ quantity: number; description: string; unitPrice: number; total: number }>;
  subtotal: number;
  discount: number;
  total: number;
  deposit: number;
  balance: number;
  notes: string | null;
  signature?: string | null;
  signedBy?: string | null;
  professional?: MedicoDeLaFactura | null;
}

interface Fuentes {
  normal: PDFFont;
  negrita: PDFFont;
  cursiva: PDFFont;
}

/* ------------------------------------------------------------------ *
 * Dibujo. Todo en coordenadas «de arriba hacia abajo»: `arriba` es la
 * distancia desde el borde superior de la hoja, como en el panel.
 * ------------------------------------------------------------------ */

const yDe = (arriba: number) => ALTO - arriba;

function texto(p: PDFPage, t: string, x: number, arriba: number, f: PDFFont, tam: number, color: RGB = TINTA) {
  p.drawText(soloLatin1(t), { x, y: yDe(arriba) - tam * 0.8, size: tam, font: f, color });
}

function aLaDerecha(p: PDFPage, t: string, xDer: number, arriba: number, f: PDFFont, tam: number, color: RGB = TINTA) {
  const limpio = soloLatin1(t);
  texto(p, limpio, xDer - f.widthOfTextAtSize(limpio, tam), arriba, f, tam, color);
}

function centrado(p: PDFPage, t: string, x: number, ancho: number, arriba: number, f: PDFFont, tam: number, color: RGB = TINTA) {
  const limpio = soloLatin1(t);
  texto(p, limpio, x + (ancho - f.widthOfTextAtSize(limpio, tam)) / 2, arriba, f, tam, color);
}

/** Recorta un texto para que quepa en `ancho`, con «...» si no cabe. */
function cabe(t: string, f: PDFFont, tam: number, ancho: number): string {
  let limpio = soloLatin1(t);
  if (f.widthOfTextAtSize(limpio, tam) <= ancho) return limpio;
  while (limpio.length > 1 && f.widthOfTextAtSize(`${limpio}...`, tam) > ancho) limpio = limpio.slice(0, -1);
  return `${limpio}...`;
}

/** Parte un texto en líneas que quepan en `ancho`. */
function lineas(t: string, f: PDFFont, tam: number, ancho: number): string[] {
  const salida: string[] = [];
  for (const parrafo of soloLatin1(t).split('\n')) {
    let actual = '';
    for (const palabra of parrafo.split(' ')) {
      const prueba = actual ? `${actual} ${palabra}` : palabra;
      if (f.widthOfTextAtSize(prueba, tam) > ancho && actual) {
        salida.push(actual);
        actual = palabra;
      } else actual = prueba;
    }
    salida.push(actual);
  }
  return salida;
}

/**
 * Un rectángulo con esquinas redondeadas. `radios`: [arriba-izq, arriba-der,
 * abajo-der, abajo-izq], para los bloques que solo se redondean de un lado.
 */
function caja(
  p: PDFPage,
  x: number,
  arriba: number,
  ancho: number,
  alto: number,
  opciones: { radio?: number | [number, number, number, number]; borde?: RGB; grosor?: number; relleno?: RGB } = {},
) {
  const r = opciones.radio ?? 0;
  const [a, b, c, d] = (Array.isArray(r) ? r : [r, r, r, r]).map((v) => Math.min(v, ancho / 2, alto / 2));
  const camino =
    `M ${a} 0 H ${ancho - b} Q ${ancho} 0 ${ancho} ${b} V ${alto - c} Q ${ancho} ${alto} ${ancho - c} ${alto} ` +
    `H ${d} Q 0 ${alto} 0 ${alto - d} V ${a} Q 0 0 ${a} 0 Z`;
  p.drawSvgPath(camino, {
    x,
    y: yDe(arriba),
    ...(opciones.relleno ? { color: opciones.relleno } : {}),
    ...(opciones.borde ? { borderColor: opciones.borde, borderWidth: opciones.grosor ?? 0.8 } : {}),
  });
}

function linea(p: PDFPage, x1: number, x2: number, arriba: number, grosor = 0.7, color: RGB = VERDE) {
  p.drawLine({ start: { x: x1, y: yDe(arriba) }, end: { x: x2, y: yDe(arriba) }, thickness: grosor, color });
}

/** La etiqueta redondeada verde del talonario («FECHA», «CLIENTE»…). Devuelve su ancho. */
function pastilla(p: PDFPage, t: string, x: number, arriba: number, f: Fuentes): number {
  const tam = 6.5;
  const ancho = f.negrita.widthOfTextAtSize(soloLatin1(t.toUpperCase()), tam) + 10;
  caja(p, x, arriba, ancho, 11, { radio: 3, borde: VERDE, grosor: 0.8 });
  texto(p, t.toUpperCase(), x + 5, arriba + 2.6, f.negrita, tam, VERDE);
  return ancho;
}

/** Un ícono pequeño: un punto verde, en lugar de los íconos del panel (la fuente del PDF no los trae). */
function vineta(p: PDFPage, x: number, arriba: number) {
  p.drawCircle({ x: x + 2.2, y: yDe(arriba + 4), size: 2, color: VERDE });
}

/* ------------------------------------------------------------------ */

export async function pdfDeLaFactura(doc: FacturaParaPdf): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${TITULOS[doc.type]} ${numeroFormateado(doc)}`);
  const membrete = membreteDe(doc.professional);
  pdf.setAuthor(membrete.titular || membrete.nombre);
  const f: Fuentes = {
    normal: await pdf.embedFont(StandardFonts.Helvetica),
    negrita: await pdf.embedFont(StandardFonts.HelveticaBold),
    cursiva: await pdf.embedFont(StandardFonts.HelveticaOblique),
  };
  const p = pdf.addPage([ANCHO, ALTO]);
  const izq = MARGEN;
  const der = ANCHO - MARGEN;
  const esCotizacion = doc.type === 'COTIZACION';

  /* ---- Membrete ------------------------------------------------------ */
  let alturaLogo = 0;
  try {
    const logo = await pdf.embedPng(Buffer.from(LOGO_DEL_MEMBRETE_PNG, 'base64'));
    const anchoLogo = 150;
    alturaLogo = (logo.height / logo.width) * anchoLogo;
    p.drawImage(logo, { x: izq, y: yDe(MARGEN + alturaLogo), width: anchoLogo, height: alturaLogo });
  } catch {
    /* Sin logo la factura sale igual: mejor eso que un correo que no sale. */
    texto(p, membrete.nombre, izq, MARGEN + 10, f.negrita, 20, VERDE);
    alturaLogo = 34;
  }
  if (membrete.titular) {
    texto(p, cabe(membrete.titular, f.negrita, 9, 180), izq, MARGEN + alturaLogo + 5, f.negrita, 9);
    alturaLogo += 11;
  }
  texto(p, membrete.nit, izq, MARGEN + alturaLogo + 5, f.negrita, 9);

  const xDatos = izq + 190;
  let arriba = MARGEN + 2;
  // Un dato vacío (p. ej. el correo aún sin definir) no deja una viñeta suelta.
  for (const dato of [
    membrete.direccion,
    membrete.correo,
    membrete.telefono,
    membrete.redes && `Facebook e Instagram: ${membrete.redes}`,
  ].filter(Boolean)) {
    vineta(p, xDatos, arriba);
    texto(p, dato, xDatos + 9, arriba, f.normal, 8.5);
    arriba += 12.5;
  }
  arriba += 3;
  for (const servicio of membrete.servicios) {
    texto(p, servicio, xDatos, arriba, f.cursiva, 7.5, TINTA_SUAVE);
    arriba += 10;
  }

  /* ---- Línea verde, fecha y número ------------------------------------ */
  let y = Math.max(MARGEN + alturaLogo + 22, arriba + 6);
  linea(p, izq, der, y, 1.6);
  y += 12;

  pastilla(p, 'Fecha', izq, y, f);
  const { dia, mes, anio } = partesFecha(claveFecha(typeof doc.issueDate === 'string' ? doc.issueDate : doc.issueDate.toISOString()));
  const casilla = 32;
  const yCasillas = y + 15;
  caja(p, izq, yCasillas, casilla * 3, 22, { radio: 4, borde: VERDE, grosor: 0.8 });
  p.drawLine({ start: { x: izq + casilla, y: yDe(yCasillas) }, end: { x: izq + casilla, y: yDe(yCasillas + 22) }, thickness: 0.8, color: VERDE });
  p.drawLine({ start: { x: izq + casilla * 2, y: yDe(yCasillas) }, end: { x: izq + casilla * 2, y: yDe(yCasillas + 22) }, thickness: 0.8, color: VERDE });
  [dia, mes, anio.slice(2)].forEach((parte, i) => centrado(p, parte, izq + casilla * i, casilla, yCasillas + 6.5, f.normal, 11));

  /* El recuadro de FACTURA N.º y la casilla de COTIZACIÓN. */
  const numero = `${doc.series}-${String(doc.number).padStart(4, '0')}`;
  const anchoRecuadro = 205;
  const xRecuadro = der - anchoRecuadro;
  caja(p, xRecuadro, y, anchoRecuadro, 44, { radio: 6, borde: VERDE, grosor: 1.6 });
  texto(p, TITULOS.FACTURA, xRecuadro + 12, y + 8, f.negrita, 12, VERDE);
  const xNo = xRecuadro + 12 + f.negrita.widthOfTextAtSize(TITULOS.FACTURA, 12) + 10;
  texto(p, 'N.º', xNo, y + 9.5, f.negrita, 9, VERDE);
  texto(p, numero, xNo + 18, y + 6, f.negrita, 17, ROJO);
  texto(p, TITULOS.COTIZACION, xRecuadro + 12, y + 27, f.negrita, 10, VERDE);
  const xCheck = xRecuadro + 12 + f.negrita.widthOfTextAtSize(TITULOS.COTIZACION, 10) + 8;
  caja(p, xCheck, y + 26, 10, 10, { borde: VERDE, grosor: 0.8 });
  if (esCotizacion) centrado(p, '×', xCheck, 10, y + 26.5, f.negrita, 10, ROJO);

  /* ANULADA, cruzada en grande como en el panel. */
  if (doc.status === 'ANULADA') {
    p.drawText('ANULADA', { x: 130, y: 380, size: 86, font: f.negrita, color: rgb(0.95, 0.75, 0.75), opacity: 0.6 });
  }

  /* ---- Cliente --------------------------------------------------------- */
  y = Math.max(yCasillas + 22, y + 44) + 16;
  let ancho = pastilla(p, 'Cliente', izq, y, f);
  texto(p, cabe(doc.clientName, f.normal, 11, der - izq - ancho - 10), izq + ancho + 6, y - 0.5, f.normal, 11);
  linea(p, izq + ancho + 4, der, y + 12);
  y += 20;
  ancho = pastilla(p, 'C.C. o NIT', izq, y, f);
  texto(p, doc.clientDocument ?? '', izq + ancho + 6, y - 0.5, f.normal, 11);
  const anchoTel = 140;
  const xTel = der - anchoTel;
  const anchoPastillaTel = f.negrita.widthOfTextAtSize('TELÉFONO', 6.5) + 10;
  linea(p, izq + ancho + 4, xTel - anchoPastillaTel - 8, y + 12);
  pastilla(p, 'Teléfono', xTel - anchoPastillaTel - 4, y, f);
  texto(p, telefonoLocal(doc.clientPhone), xTel + 2, y - 0.5, f.normal, 11);
  linea(p, xTel, der, y + 12);

  /* ---- Conceptos ------------------------------------------------------- */
  y += 26;
  const col = { cant: 42, unit: 92, total: 92 };
  const xDesc = izq + col.cant;
  const xUnit = der - col.unit - col.total;
  const xTotal = der - col.total;
  const altoFila = 19;
  caja(p, izq, y, der - izq, 18, { radio: [4, 4, 0, 0], relleno: VERDE });
  const enCabecera = (t: string, x: number, w: number, alinear: 'c' | 'i' | 'd') => {
    const tam = 7.5;
    if (alinear === 'c') centrado(p, t.toUpperCase(), x, w, y + 5.5, f.negrita, tam, BLANCO);
    else if (alinear === 'i') texto(p, t.toUpperCase(), x + 6, y + 5.5, f.negrita, tam, BLANCO);
    else aLaDerecha(p, t.toUpperCase(), x + w - 6, y + 5.5, f.negrita, tam, BLANCO);
  };
  enCabecera('Cant.', izq, col.cant, 'c');
  enCabecera('Detalle / Servicio', xDesc, xUnit - xDesc, 'i');
  enCabecera('V. unitario', xUnit, col.unit, 'd');
  enCabecera('V. total', xTotal, col.total, 'd');
  y += 18;
  const filas = Math.max(FILAS_IMPRESAS, doc.items.length);
  const inicioFilas = y;
  for (let i = 0; i < filas; i += 1) {
    const item = doc.items[i];
    if (item) {
      centrado(p, String(item.quantity), izq, col.cant, y + 5.5, f.normal, 10);
      texto(p, cabe(item.description, f.normal, 10, xUnit - xDesc - 12), xDesc + 6, y + 5.5, f.normal, 10);
      aLaDerecha(p, pesos(item.unitPrice), xUnit + col.unit - 6, y + 5.5, f.normal, 10);
      aLaDerecha(p, pesos(item.total), xTotal + col.total - 6, y + 5.5, f.normal, 10);
    }
    y += altoFila;
    linea(p, izq, der, y, 0.5, VERDE_SUAVE);
  }
  /* Los bordes de las columnas, de arriba abajo. */
  for (const x of [izq, xDesc, xUnit, xTotal, der]) {
    p.drawLine({ start: { x, y: yDe(inicioFilas) }, end: { x, y: yDe(y) }, thickness: 0.5, color: VERDE_SUAVE });
  }

  /* ---- Pie: nota legal + descuento / abono / saldo --------------------- */
  y += 6;
  const anchoTotales = 184;
  const xTotales = der - anchoTotales;
  const rotulo = 70;
  const filasTotales: Array<[string, string]> = [
    ...(doc.discount > 0 ? ([['Descuento', `- ${pesos(doc.discount)}`]] as Array<[string, string]>) : []),
    ['Abono', doc.deposit > 0 ? pesos(doc.deposit) : ''],
    ['Saldo', pesos(doc.balance)],
  ];
  const altoTotales = filasTotales.length * 17;
  caja(p, izq, y, xTotales - izq, altoTotales, { borde: VERDE_SUAVE, grosor: 0.7 });
  const nota = esCotizacion ? 'DOCUMENTO SIN VALOR COMO FACTURA DE VENTA. PRECIOS SUJETOS A CAMBIO.' : MEMBRETE.notaLegal;
  const lineasNota = lineas(nota, f.normal, 6, xTotales - izq - 12);
  const inicioNota = y + (altoTotales - lineasNota.length * 7.5) / 2;
  lineasNota.forEach((l, i) => centrado(p, l, izq, xTotales - izq, inicioNota + i * 7.5, f.normal, 6, TINTA_SUAVE));
  filasTotales.forEach(([r, v], i) => {
    const arribaFila = y + i * 17;
    caja(p, xTotales, arribaFila, rotulo, 17, { borde: VERDE, grosor: 0.8 });
    caja(p, xTotales + rotulo, arribaFila, anchoTotales - rotulo, 17, { borde: VERDE, grosor: 0.8 });
    texto(p, r.toUpperCase(), xTotales + 6, arribaFila + 5, f.negrita, 9.5, VERDE);
    aLaDerecha(p, v, der - 6, arribaFila + 5, f.normal, 10);
  });
  y += altoTotales + 6;

  /* ---- Firma autorizada + TOTAL --------------------------------------- */
  const altoFirma = 56;
  caja(p, izq, y, xTotales - izq - 8, altoFirma, { radio: 12, borde: VERDE, grosor: 1.2 });
  texto(p, 'FIRMA AUTORIZADA:', izq + 10, y + 5, f.negrita, 8, VERDE);
  if (doc.signature?.startsWith('data:image/png;base64,')) {
    try {
      const firma = await pdf.embedPng(Buffer.from(doc.signature.split(',')[1], 'base64'));
      const alto = 32;
      const anchoFirma = Math.min((firma.width / firma.height) * alto, 160);
      p.drawImage(firma, { x: izq + 22, y: yDe(y + altoFirma - 6), width: anchoFirma, height: alto });
    } catch {
      /* Una firma ilegible no impide mandar la factura. */
    }
  }
  if (doc.signedBy) aLaDerecha(p, doc.signedBy, xTotales - 20, y + altoFirma - 11, f.normal, 6.5, TINTA_SUAVE);

  caja(p, xTotales, y, rotulo, 28, { radio: [7, 0, 0, 7], relleno: VERDE });
  caja(p, xTotales + rotulo, y, anchoTotales - rotulo, 28, { radio: [0, 7, 7, 0], borde: VERDE, grosor: 1.2 });
  texto(p, `$ ${pesos(doc.total)}`, xTotales + rotulo + 7, y + 8.5, f.negrita, 12);
  aLaDerecha(p, 'TOTAL', der - 7, y + 9.5, f.negrita, 10, VERDE);
  y += altoFirma + 6;

  /* ---- Aceptada: donde firma el cliente -------------------------------- */
  const anchoAceptada = (der - izq) * 0.62;
  caja(p, der - anchoAceptada, y, anchoAceptada, 46, { radio: 12, borde: VERDE, grosor: 1.2 });
  texto(p, 'ACEPTADA', der - anchoAceptada + 10, y + 5, f.negrita, 8, VERDE);
  y += 54;

  /* ---- Observaciones ---------------------------------------------------- */
  if (doc.notes?.trim()) {
    const lineasObs = lineas(doc.notes.trim(), f.normal, 8.5, der - izq - 16).slice(0, 8);
    const alto = 18 + lineasObs.length * 10.5;
    caja(p, izq, y, der - izq, alto, { radio: 4, borde: VERDE_SUAVE, grosor: 0.7 });
    texto(p, 'OBSERVACIONES', izq + 8, y + 5, f.negrita, 6.5, VERDE);
    lineasObs.forEach((l, i) => texto(p, l, izq + 8, y + 15 + i * 10.5, f.normal, 8.5));
  }

  return pdf.save();
}
