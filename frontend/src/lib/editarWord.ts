import type JSZip from 'jszip';

/**
 * EDITAR UN WORD EN PANTALLA SIN PERDER SU FORMATO (27/12).
 *
 * El Word se sigue guardando como Word: aquí solo se cambia el texto de los
 * párrafos que la persona tocó, dentro del mismo archivo. Los bordes, el logo,
 * la letra y el sello ni se leen. Por eso lo que se ve al editar es la misma
 * hoja que se descarga.
 *
 * Cómo se sabe qué párrafo de la pantalla es cuál del archivo: antes de
 * dibujarlo se le pone a cada uno un marcador con su número.
 */

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DOCUMENTO = 'word/document.xml';
const MARCA = 'parrafo-historia-';

interface Trozo {
  nodo: Element;
  texto: string;
}

const esW = (n: Node, nombre: string): n is Element =>
  n.nodeType === 1 && (n as Element).namespaceURI === W && (n as Element).localName === nombre;

/** Los trozos de texto de un párrafo, en orden. `null`: tiene algo que aquí no se sabe editar. */
function trozosDe(parrafo: Element): Trozo[] | null {
  const trozos: Trozo[] = [];
  for (const run of [...parrafo.childNodes]) {
    if (run.nodeType !== 1 || esW(run, 'pPr') || esW(run, 'bookmarkStart') || esW(run, 'bookmarkEnd') || esW(run, 'proofErr')) continue;
    if (!esW(run, 'r')) return null;
    for (const hijo of [...run.childNodes]) {
      if (hijo.nodeType !== 1 || esW(hijo, 'rPr') || esW(hijo, 'lastRenderedPageBreak')) continue;
      if (esW(hijo, 't')) trozos.push({ nodo: hijo, texto: hijo.textContent ?? '' });
      else if (esW(hijo, 'tab')) trozos.push({ nodo: hijo, texto: '\t' });
      else if (esW(hijo, 'br') && !hijo.getAttributeNS(W, 'type')) trozos.push({ nodo: hijo, texto: '\n' });
      else return null;
    }
  }
  return trozos;
}

const textoDe = (trozos: Trozo[]) => trozos.map((t) => t.texto).join('');

/** Mete un texto (con sus saltos de línea) en un tramo del Word, delante de `antes`. */
function ponerTexto(run: Element, texto: string, antes: Node | null) {
  const doc = run.ownerDocument;
  texto.split(/(\n|\t)/).forEach((parte) => {
    if (!parte) return;
    const nodo = doc.createElementNS(W, parte === '\n' ? 'w:br' : parte === '\t' ? 'w:tab' : 'w:t');
    if (parte !== '\n' && parte !== '\t') {
      nodo.setAttribute('xml:space', 'preserve');
      nodo.textContent = parte;
    }
    run.insertBefore(nodo, antes);
  });
}

/**
 * Cambia el texto de un párrafo tocando solo lo que cambió: lo que estaba en
 * negrilla sigue en negrilla.
 */
export function cambiarTexto(parrafo: Element, nuevo: string): void {
  const trozos = trozosDe(parrafo);
  if (!trozos) throw new Error('Este párrafo no se puede editar');
  const viejo = textoDe(trozos);
  if (viejo === nuevo) return;

  let inicio = 0;
  while (inicio < viejo.length && inicio < nuevo.length && viejo[inicio] === nuevo[inicio]) inicio += 1;
  let fin = 0;
  while (fin < viejo.length - inicio && fin < nuevo.length - inicio && viejo[viejo.length - 1 - fin] === nuevo[nuevo.length - 1 - fin]) fin += 1;
  const agregado = nuevo.slice(inicio, nuevo.length - fin);
  const hasta = viejo.length - fin;
  /* «MOTIVO DE CONSULTA: » en negrilla y el hueco de la respuesta sin ella: lo escrito va en el hueco. */
  let borde = 0;
  const hueco = trozos.find((t) => {
    borde += t.texto.length;
    return !t.texto && borde === inicio;
  });

  let puesto = !agregado;
  let desde = 0;
  let ultimo: Trozo | null = null;
  for (const trozo of trozos) {
    const [a, b] = [desde, desde + trozo.texto.length];
    desde = b;
    const run = trozo.nodo.parentNode as Element;
    /* Lo escrito va en el primer trozo que se borró o, si solo se agregó, al final del que queda justo antes. */
    const aqui = !puesto && (hasta > inicio ? b > inicio : hueco ? trozo === hueco : b >= inicio);
    if (aqui || (b > inicio && a < hasta)) {
      const antes = trozo.texto.slice(0, Math.max(0, inicio - a));
      const despues = trozo.texto.slice(Math.min(trozo.texto.length, Math.max(0, hasta - a)));
      ponerTexto(run, antes + (aqui ? agregado : '') + despues, trozo.nodo);
      run.removeChild(trozo.nodo);
      if (aqui) puesto = true;
    }
    ultimo = trozo;
  }
  if (!puesto) {
    /* Un renglón vacío: el tramo nuevo toma la letra que Word tenía reservada para él. */
    const doc = parrafo.ownerDocument;
    const run = (ultimo?.nodo.parentNode as Element | undefined) ?? doc.createElementNS(W, 'w:r');
    if (!run.parentNode) {
      const pPr = [...parrafo.childNodes].find((n) => esW(n, 'pPr'));
      const letra = pPr && [...pPr.childNodes].find((n) => esW(n, 'rPr'));
      if (letra) run.appendChild(letra.cloneNode(true));
      parrafo.appendChild(run);
    }
    ponerTexto(run, agregado, null);
  }
}

/** Lo que dice un párrafo dibujado, escrito como lo guarda Word. */
function textoEnPantalla(p: HTMLElement): string {
  let texto = '';
  const leer = (n: Node) => {
    if (n.nodeType === 3) texto += n.textContent ?? '';
    else if ((n as Element).tagName === 'BR') texto += '\n';
    else n.childNodes.forEach(leer);
  };
  leer(p);
  /* El navegador agrega un salto al final para que se vea el renglón vacío. */
  return texto.replace(/\u2003/g, '\t').replace(/\u00a0/g, ' ').replace(/\n$/, '');
}

export interface DatosDelPaciente {
  nombre?: string;
  cedula?: string | null;
  celular?: string | null;
  correo?: string | null;
  /** AAAA-MM-DD */
  nacimiento?: string | null;
  edad?: string | null;
  /** DD/MM/AAAA */
  fecha?: string;
  hora?: string;
}

/** Sin tildes ni mayúsculas, para reconocer cada renglón del formato. */
const plano = (t: string) =>
  t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export class WordEditable {
  private constructor(
    private zip: JSZip,
    private xml: Document,
    private parrafos: Element[],
  ) {}

  static async abrir(archivo: Blob | ArrayBuffer): Promise<WordEditable> {
    const { default: Zip } = await import('jszip');
    const zip = await Zip.loadAsync(archivo);
    const crudo = await zip.file(DOCUMENTO)?.async('string');
    if (!crudo) throw new Error('Este archivo no es un Word');
    const xml = new DOMParser().parseFromString(crudo, 'application/xml');
    if (xml.getElementsByTagName('parsererror').length) throw new Error('No pudimos leer este Word');
    return new WordEditable(zip, xml, [...xml.getElementsByTagNameNS(W, 'p')]);
  }

  private async empacar(xml: Document): Promise<Blob> {
    this.zip.file(DOCUMENTO, new XMLSerializer().serializeToString(xml));
    return this.zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  }

  /** El Word, listo para guardar. */
  archivo(): Promise<Blob> {
    return this.empacar(this.xml);
  }

  /** El mismo Word con cada párrafo marcado, para dibujarlo y saber cuál es cuál. */
  paraDibujar(): Promise<Blob> {
    const copia = this.xml.cloneNode(true) as Document;
    [...copia.getElementsByTagNameNS(W, 'p')].forEach((p, i) => {
      const marca = copia.createElementNS(W, 'w:bookmarkStart');
      marca.setAttributeNS(W, 'w:id', String(900000 + i));
      marca.setAttributeNS(W, 'w:name', `${MARCA}${i}`);
      const pPr = [...p.childNodes].find((n) => esW(n, 'pPr'));
      p.insertBefore(marca, pPr ? pPr.nextSibling : p.firstChild);
    });
    return this.empacar(copia);
  }

  /** Deja escribir en los párrafos de la hoja dibujada. `alCambiar` avisa con cada letra. */
  activar(hoja: HTMLElement, alCambiar: () => void): () => void {
    hoja.querySelectorAll<HTMLElement>(`span[id^="${MARCA}"]`).forEach((marca) => {
      const p = marca.closest('p');
      const indice = Number(marca.id.slice(MARCA.length));
      const parrafo = this.parrafos[indice];
      marca.remove();
      const trozos = parrafo && trozosDe(parrafo);
      if (!p || !trozos) return;
      /* Si lo dibujado no es lo mismo que lo guardado, no se deja tocar: se dañaría el Word. */
      if (textoEnPantalla(p) !== textoDe(trozos).replace(/\n$/, '')) return;
      p.dataset.parrafo = String(indice);
      p.setAttribute('contenteditable', 'true');
      p.setAttribute('role', 'textbox');
      p.setAttribute('aria-multiline', 'true');
      p.spellcheck = true;
    });

    const parrafoDe = (e: Event) => (e.target as HTMLElement | null)?.closest?.<HTMLElement>('p[data-parrafo]') ?? null;
    const escribir = (e: Event) => {
      const p = parrafoDe(e);
      if (!p) return;
      cambiarTexto(this.parrafos[Number(p.dataset.parrafo)], textoEnPantalla(p));
      alCambiar();
    };
    /* Entrar baja de renglón dentro del mismo párrafo, y pegar trae solo el texto. */
    const tecla = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.isComposing || !parrafoDe(e)) return;
      e.preventDefault();
      document.execCommand('insertLineBreak');
    };
    const pegar = (e: ClipboardEvent) => {
      if (!parrafoDe(e)) return;
      e.preventDefault();
      const texto = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
      texto.split('\n').forEach((renglon, i) => {
        if (i) document.execCommand('insertLineBreak');
        if (renglon) document.execCommand('insertText', false, renglon);
      });
    };
    const soltar = (e: DragEvent) => e.preventDefault();
    hoja.addEventListener('input', escribir);
    hoja.addEventListener('keydown', tecla);
    hoja.addEventListener('paste', pegar);
    hoja.addEventListener('drop', soltar);
    return () => {
      hoja.removeEventListener('input', escribir);
      hoja.removeEventListener('keydown', tecla);
      hoja.removeEventListener('paste', pegar);
      hoja.removeEventListener('drop', soltar);
    };
  }

  /** Quita el sello del médico: el formato trae el de la doctora. */
  quitarSello(): void {
    [...this.xml.getElementsByTagNameNS(W, 'drawing')].forEach((dibujo) => dibujo.remove());
  }

  /**
   * Llena la identificación con lo que ya se sabe del paciente. Solo escribe
   * los datos que llegan: lo demás queda como estaba.
   */
  rellenar(d: DatosDelPaciente): void {
    const [anio, mes, dia] = (d.nacimiento ?? '').split('-');
    const nuevos: Array<[RegExp, string, string | null | undefined]> = [
      [/^fecha:/, 'Fecha: ', d.fecha],
      [/^hora:/, 'Hora: ', d.hora],
      [/^numero:/, 'Numero: ', d.cedula],
      [/^nro\.? hc:/, 'Nro. HC: ', d.cedula],
      [/^nombre\(s\) y apellido\(s\):/, 'Nombre(s) y Apellido(s): ', d.nombre],
      [/^fecha de nacimiento:/, 'Fecha de Nacimiento: ', dia ? `${dia}/${mes}/${anio}` : null],
      [/^edad:/, 'Edad: ', d.edad],
      [/^celular:/, 'Celular: ', d.celular],
      [/^correo electronico:/, 'Correo Electrónico: ', d.correo],
    ];
    const hechos = new Set<RegExp>();
    for (const p of this.parrafos) {
      const trozos = trozosDe(p);
      if (!trozos) continue;
      const texto = plano(textoDe(trozos));
      /* Un adulto con cédula: la casilla CC, como la marca la clínica. */
      if (texto === 'cc' && d.cedula && parseInt(d.edad ?? '18', 10) >= 18) cambiarTexto(p, 'CC    X');
      for (const [renglon, etiqueta, valor] of nuevos) {
        /* Solo el primero: el segundo «Celular» es el del acompañante. */
        if (hechos.has(renglon) || !renglon.test(texto)) continue;
        hechos.add(renglon);
        if (valor) cambiarTexto(p, etiqueta + valor);
        break;
      }
      if (hechos.size === nuevos.length) break;
    }
  }
}
