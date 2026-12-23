/**
 * LOS FORMATOS DE HISTORIA CLÍNICA DEL DOCTOR, TAL CUAL (23/12/2026).
 *
 * El doctor mandó sus formatos de papel (Word, Excel y PDF). El PDF que sale
 * de aquí es SU documento —su cabecera, su logo, sus casillas— con los datos
 * escritos encima. Lo que define este archivo es qué se pregunta en la pantalla
 * para llenarlos; el navegador y el servidor leen la misma lista.
 *
 * Tres clases:
 *  - REGISTRO: se llena una vez y se puede corregir (apertura de la historia,
 *    posconsulta trimestral, fórmula médica).
 *  - BITÁCORA: cada vez que se atiende se agrega una fila (pre y posconsulta).
 *    El PDF trae todas las filas del paciente.
 *  - IMPRESO: el formato se llena a mano durante la atención (registro de
 *    anestesia, historia odontológica). El sistema lo imprime con los datos del
 *    paciente ya escritos y no guarda nada; lo firmado se sube a la ficha.
 */

export type TipoDeCampo = 'texto' | 'parrafo' | 'fecha' | 'hora' | 'opciones' | 'sino';

/** Qué dato del paciente se puede poner solo. */
export type DatoDelPaciente =
  | 'nombre'
  | 'documento'
  | 'tipoDocumento'
  | 'nacimiento'
  | 'edad'
  | 'genero'
  | 'telefono'
  | 'ciudad'
  | 'hoy'
  | 'ahora'
  | 'quienAtiende'
  | 'primerApellido'
  | 'segundoApellido'
  | 'nombres'
  | 'medico'
  | 'especialidad';

export interface CampoDeFormato {
  clave: string;
  etiqueta: string;
  tipo: TipoDeCampo;
  opciones?: string[];
  /** De dónde se llena solo, si se puede. */
  dato?: DatoDelPaciente;
  /** A todo lo ancho en la pantalla. */
  ancho?: boolean;
}

export interface SeccionDeFormato {
  titulo?: string;
  /** Las secciones que se repiten (los tres meses de la trimestral) llevan prefijo. */
  prefijo?: string;
  campos: CampoDeFormato[];
}

export type ClaseDeFormato = 'registro' | 'bitacora' | 'impreso';

export interface FormatoClinico {
  clave: string;
  nombre: string;
  descripcion: string;
  clase: ClaseDeFormato;
  /** Solo uno por paciente (la apertura de la historia). */
  unoPorPaciente?: boolean;
  secciones: SeccionDeFormato[];
}

const SINO = ['SI', 'NO'];
const TIPOS_DOC = ['CC', 'TI', 'CE', 'PA', 'RC', 'PEP'];

/** Las filas de un mes de la posconsulta trimestral, tal cual su Excel. */
function mesTrimestral(n: number): SeccionDeFormato {
  return {
    titulo: `MES ${n}`,
    prefijo: `m${n}_`,
    campos: [
      { clave: 'fecha', etiqueta: 'Fecha (dd/mm/aa)', tipo: 'fecha', ...(n === 1 ? { dato: 'hoy' as const } : {}) },
      { clave: 'medico', etiqueta: 'Médico tratante', tipo: 'texto', ...(n === 1 ? { dato: 'medico' as const } : {}) },
      { clave: 'diagnostico', etiqueta: 'Diagnóstico', tipo: 'parrafo', ancho: true },
      { clave: 'estilos', etiqueta: 'Estilos de vida saludable', tipo: 'parrafo', ancho: true },
      { clave: 'prevencion', etiqueta: 'Programas de prevención y promoción', tipo: 'parrafo', ancho: true },
      { clave: 'patrones', etiqueta: 'Patrones alimentarios y nutricionales', tipo: 'parrafo', ancho: true },
      { clave: 'alarma', etiqueta: 'Signos de alarma / cuándo asistir', tipo: 'parrafo', ancho: true },
      { clave: 'formula', etiqueta: 'Fórmula médica', tipo: 'sino', opciones: SINO },
      { clave: 'remision', etiqueta: 'Remisión', tipo: 'sino', opciones: SINO },
      { clave: 'paraclinicos', etiqueta: 'Paraclínicos', tipo: 'sino', opciones: SINO },
      { clave: 'remisionPyP', etiqueta: 'Remisión a promoción y prevención', tipo: 'sino', opciones: SINO },
      { clave: 'recomendaciones', etiqueta: 'Recomendaciones generales', tipo: 'parrafo', ancho: true },
      { clave: 'responsable', etiqueta: 'Responsable (nombre y cargo)', tipo: 'texto', ancho: true, ...(n === 1 ? { dato: 'quienAtiende' as const } : {}) },
    ],
  };
}

export const FORMATOS_CLINICOS: FormatoClinico[] = [
  {
    clave: 'apertura',
    nombre: 'Apertura de la historia clínica',
    descripcion: 'Los datos del paciente al abrir su historia (F5_PR5_P2_MP3).',
    clase: 'registro',
    unoPorPaciente: true,
    secciones: [
      {
        campos: [
          { clave: 'fechaApertura', etiqueta: 'Fecha de apertura', tipo: 'fecha', dato: 'hoy' },
          { clave: 'nombres', etiqueta: 'Nombres y apellidos completos', tipo: 'texto', dato: 'nombre', ancho: true },
          { clave: 'tipoDocumento', etiqueta: 'Tipo de identificación', tipo: 'opciones', opciones: TIPOS_DOC, dato: 'tipoDocumento' },
          { clave: 'documento', etiqueta: 'No de documento', tipo: 'texto', dato: 'documento' },
          { clave: 'estadoCivil', etiqueta: 'Estado civil', tipo: 'opciones', opciones: ['Soltero(a)', 'Casado(a)', 'Unión libre', 'Separado(a)', 'Divorciado(a)', 'Viudo(a)'] },
          { clave: 'nacimiento', etiqueta: 'Fecha de nacimiento', tipo: 'fecha', dato: 'nacimiento' },
          { clave: 'edad', etiqueta: 'Edad', tipo: 'texto', dato: 'edad' },
          { clave: 'genero', etiqueta: 'Género', tipo: 'opciones', opciones: ['Femenino', 'Masculino', 'Otro'], dato: 'genero' },
          { clave: 'ocupacion', etiqueta: 'Ocupación', tipo: 'texto' },
          { clave: 'direccionTelefono', etiqueta: 'Dirección y teléfono', tipo: 'texto', dato: 'telefono', ancho: true },
          { clave: 'responsable', etiqueta: 'Nombre, dirección, teléfono y parentesco del responsable (si aplica)', tipo: 'texto', ancho: true },
          { clave: 'aseguradora', etiqueta: 'Aseguradora y tipo de vinculación', tipo: 'texto', ancho: true },
          { clave: 'quienAbre', etiqueta: 'Nombre de quien hace la apertura', tipo: 'texto', dato: 'quienAtiende', ancho: true },
        ],
      },
    ],
  },
  {
    clave: 'preconsulta',
    nombre: 'Registro de preconsulta',
    descripcion: 'Signos vitales y lo que se hace antes de la consulta. Cada atención es una fila.',
    clase: 'bitacora',
    secciones: [
      {
        campos: [
          { clave: 'fecha', etiqueta: 'Fecha', tipo: 'fecha', dato: 'hoy' },
          { clave: 'hora', etiqueta: 'Hora', tipo: 'hora', dato: 'ahora' },
          { clave: 'ta', etiqueta: 'T.A (tensión arterial)', tipo: 'texto' },
          { clave: 'p', etiqueta: 'P (pulso)', tipo: 'texto' },
          { clave: 'r', etiqueta: 'R (respiración)', tipo: 'texto' },
          { clave: 't', etiqueta: 'T (temperatura)', tipo: 'texto' },
          { clave: 'proceso', etiqueta: 'Proceso de preconsulta', tipo: 'parrafo', ancho: true },
        ],
      },
    ],
  },
  {
    clave: 'posconsulta',
    nombre: 'Registro de posconsulta',
    descripcion: 'Lo que se hace después de la consulta. Cada atención es una fila.',
    clase: 'bitacora',
    secciones: [
      {
        campos: [
          { clave: 'fecha', etiqueta: 'Fecha', tipo: 'fecha', dato: 'hoy' },
          { clave: 'hora', etiqueta: 'Hora', tipo: 'hora', dato: 'ahora' },
          { clave: 'proceso', etiqueta: 'Proceso de posconsulta', tipo: 'parrafo', ancho: true },
        ],
      },
    ],
  },
  {
    clave: 'trimestral',
    nombre: 'Atención en posconsulta (trimestral)',
    descripcion: 'El seguimiento de tres meses (F1_PR3_P1_MP1). Se abre el primer mes y se completa después.',
    clase: 'registro',
    secciones: [mesTrimestral(1), mesTrimestral(2), mesTrimestral(3)],
  },
  {
    clave: 'formula',
    nombre: 'Fórmula médica',
    descripcion: 'En la hoja membreteada del consultorio, lista para imprimir.',
    clase: 'registro',
    secciones: [
      {
        campos: [
          { clave: 'especialidad', etiqueta: 'Especialidad', tipo: 'texto', dato: 'especialidad' },
          { clave: 'fecha', etiqueta: 'Fecha', tipo: 'fecha', dato: 'hoy' },
          { clave: 'nombre', etiqueta: 'Nombre', tipo: 'texto', dato: 'nombre', ancho: true },
          { clave: 'indicaciones', etiqueta: 'R/p.', tipo: 'parrafo', ancho: true },
          { clave: 'medico', etiqueta: 'Médico que formula', tipo: 'texto', dato: 'medico', ancho: true },
        ],
      },
    ],
  },
  {
    clave: 'anestesia',
    nombre: 'Registro de anestesia',
    descripcion: 'Se imprime con los datos del paciente y se llena a mano en la cirugía.',
    clase: 'impreso',
    secciones: [
      {
        campos: [
          { clave: 'fecha', etiqueta: 'Fecha', tipo: 'fecha', dato: 'hoy' },
          { clave: 'hc', etiqueta: 'H.C. No.', tipo: 'texto', dato: 'documento' },
          { clave: 'primerApellido', etiqueta: '1. Apellido', tipo: 'texto', dato: 'primerApellido' },
          { clave: 'segundoApellido', etiqueta: '2. Apellido', tipo: 'texto', dato: 'segundoApellido' },
          { clave: 'nombres', etiqueta: 'Nombres', tipo: 'texto', dato: 'nombres' },
          { clave: 'sexo', etiqueta: 'Sexo', tipo: 'opciones', opciones: ['M', 'F'], dato: 'genero' },
          { clave: 'edad', etiqueta: 'Edad (años)', tipo: 'texto', dato: 'edad' },
          { clave: 'cirujanos', etiqueta: 'Cirujanos', tipo: 'texto', dato: 'medico' },
          { clave: 'anestesiologo', etiqueta: 'Anestesiólogo', tipo: 'texto' },
          { clave: 'diagnosticoPre', etiqueta: 'Diagnóstico pre', tipo: 'texto', ancho: true },
          { clave: 'cirugiaPropuesta', etiqueta: 'Cirugía propuesta', tipo: 'texto', ancho: true },
        ],
      },
    ],
  },
  {
    clave: 'odontologia',
    nombre: 'Historia clínica odontológica',
    descripcion: 'Se imprime con la identificación del paciente y se llena a mano.',
    clase: 'impreso',
    secciones: [
      {
        campos: [
          { clave: 'hc', etiqueta: 'No. historia', tipo: 'texto', dato: 'documento' },
          { clave: 'fecha', etiqueta: 'Fecha', tipo: 'fecha', dato: 'hoy' },
          { clave: 'primerApellido', etiqueta: 'Primer apellido', tipo: 'texto', dato: 'primerApellido' },
          { clave: 'segundoApellido', etiqueta: 'Segundo apellido', tipo: 'texto', dato: 'segundoApellido' },
          { clave: 'nombres', etiqueta: 'Nombres', tipo: 'texto', dato: 'nombres' },
          { clave: 'tipoDocumento', etiqueta: 'Tipo de identificación', tipo: 'opciones', opciones: TIPOS_DOC, dato: 'tipoDocumento' },
          { clave: 'documento', etiqueta: 'No. de identificación', tipo: 'texto', dato: 'documento' },
          { clave: 'nacimiento', etiqueta: 'Fecha de nacimiento', tipo: 'fecha', dato: 'nacimiento' },
          { clave: 'direccion', etiqueta: 'Dirección residencia', tipo: 'texto' },
          { clave: 'telefono', etiqueta: 'Teléfono', tipo: 'texto', dato: 'telefono' },
          { clave: 'sexo', etiqueta: 'Sexo', tipo: 'opciones', opciones: ['M', 'F'], dato: 'genero' },
          { clave: 'edad', etiqueta: 'Edad (años)', tipo: 'texto', dato: 'edad' },
          { clave: 'municipio', etiqueta: 'Municipio', tipo: 'texto', dato: 'ciudad' },
          { clave: 'departamento', etiqueta: 'Departamento', tipo: 'texto' },
          { clave: 'ocupacion', etiqueta: 'Ocupación', tipo: 'texto' },
        ],
      },
    ],
  },
];

export function formatoPorClave(clave: string): FormatoClinico | undefined {
  return FORMATOS_CLINICOS.find((f) => f.clave === clave);
}

/** Todos los campos de un formato, con su clave completa (`m2_fecha`). */
export function camposDelFormato(f: FormatoClinico): Array<CampoDeFormato & { claveCompleta: string }> {
  return f.secciones.flatMap((s) => s.campos.map((c) => ({ ...c, claveCompleta: `${s.prefijo ?? ''}${c.clave}` })));
}

export interface PacienteParaFormato {
  fullName: string;
  documentId?: string | null;
  phone?: string | null;
  birthDate?: string | Date | null;
  gender?: string | null;
  city?: string | null;
}

/**
 * Nombre y apellidos a partir del nombre completo, como se escribe en Colombia:
 * «Laura Gómez Prueba» → nombres «Laura», apellidos «Gómez» y «Prueba»; con
 * cuatro palabras, dos nombres y dos apellidos. Se puede corregir antes de
 * imprimir: es una ayuda, no un dato.
 */
export function partirNombre(completo: string): { nombres: string; primerApellido: string; segundoApellido: string } {
  const p = completo.trim().split(/\s+/).filter(Boolean);
  if (p.length <= 1) return { nombres: p[0] ?? '', primerApellido: '', segundoApellido: '' };
  if (p.length === 2) return { nombres: p[0], primerApellido: p[1], segundoApellido: '' };
  if (p.length === 3) return { nombres: p[0], primerApellido: p[1], segundoApellido: p[2] };
  return { nombres: p.slice(0, p.length - 2).join(' '), primerApellido: p[p.length - 2], segundoApellido: p[p.length - 1] };
}

const ZONA = 'America/Bogota';

function partesDeFecha(d: Date) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(d)
    .reduce<Record<string, string>>((a, x) => ({ ...a, [x.type]: x.value }), {});
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}

export function edadEnAnos(nacimiento: string | Date | null | undefined, hoy = new Date()): string {
  if (!nacimiento) return '';
  const n = new Date(nacimiento);
  if (Number.isNaN(n.getTime())) return '';
  let a = hoy.getUTCFullYear() - n.getUTCFullYear();
  const m = hoy.getUTCMonth() - n.getUTCMonth();
  if (m < 0 || (m === 0 && hoy.getUTCDate() < n.getUTCDate())) a -= 1;
  return a > 0 && a < 120 ? String(a) : '';
}

/** Los valores iniciales de un formato nuevo, con lo que ya se sabe del paciente. */
export function valoresIniciales(
  f: FormatoClinico,
  paciente: PacienteParaFormato,
  extra: { quienAtiende?: string; medico?: string; especialidad?: string; hoy?: Date } = {},
): Record<string, string> {
  const hoy = extra.hoy ?? new Date();
  const { fecha, hora } = partesDeFecha(hoy);
  const partes = partirNombre(paciente.fullName);
  const genero = paciente.gender === 'FEMENINO' ? 'Femenino' : paciente.gender === 'MASCULINO' ? 'Masculino' : '';
  const edad = edadEnAnos(paciente.birthDate ?? null, hoy);
  const valores: Record<string, string> = {};
  for (const c of camposDelFormato(f)) {
    let v = '';
    switch (c.dato) {
      case 'nombre': v = paciente.fullName; break;
      case 'documento': v = paciente.documentId ?? ''; break;
      case 'tipoDocumento': v = paciente.documentId ? 'CC' : ''; break;
      case 'nacimiento': v = paciente.birthDate ? new Date(paciente.birthDate).toISOString().slice(0, 10) : ''; break;
      case 'edad': v = c.opciones ? '' : f.clave === 'apertura' ? (edad ? `${edad} años` : '') : edad; break;
      case 'genero': v = c.opciones?.includes('M') ? (genero ? genero[0] : '') : genero; break;
      case 'telefono': v = paciente.phone ?? ''; break;
      case 'ciudad': v = paciente.city ?? 'Pasto'; break;
      case 'hoy': v = fecha; break;
      case 'ahora': v = hora; break;
      case 'quienAtiende': v = extra.quienAtiende ?? ''; break;
      case 'primerApellido': v = partes.primerApellido; break;
      case 'segundoApellido': v = partes.segundoApellido; break;
      case 'nombres': v = partes.nombres; break;
      case 'medico': v = extra.medico ?? ''; break;
      case 'especialidad': v = extra.especialidad ?? ''; break;
      default: v = '';
    }
    valores[c.claveCompleta] = v;
  }
  return valores;
}

/** «2026-12-23» → «23/12/2026» (o «23/12/26» con `corto`). */
export function fechaDeFormato(iso: string | undefined, corto = false): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${corto ? m[1].slice(2) : m[1]}`;
}
