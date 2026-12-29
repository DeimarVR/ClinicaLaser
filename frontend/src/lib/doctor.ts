/**
 * LO DEL DOCTOR EN LA WEB (29/12/2026).
 *
 * La lista es la que mandó la clínica el 29/12. Va aquí y no sale de los
 * tratamientos del panel: esos están sin publicar porque, publicados, saldrían
 * con duración y botón de agenda en línea, y lo del doctor se pide por su
 * WhatsApp y empieza siempre por la valoración.
 *
 * Sin precios por tratamiento (son personalizados): el único es el de la
 * valoración. No se escribe formación ni registro médico hasta que la clínica
 * los mande.
 */
export const RUTA_DOCTOR = '/medicina-estetica';

export const DOCTOR = {
  nombre: 'Dr. Luis Eduardo Martínez Castillo',
  /** Respaldo. El número real sale de Configuración > Médicos. */
  whatsappFallback: '573248558688',
  mensaje: 'Hola, quiero pedir una valoración con el Dr. Luis Eduardo Martínez.',
  valoracion: '$100.000',
  horario: 'Lunes a sábado, de 9:00 a. m. a 12:00 m.',
} as const;

export const MAS_PEDIDOS = [
  'Liposucción asistida por ultrasonido',
  'Endolifting',
  'FaceTite',
  'Perfilamiento facial',
  'Tratamiento de rosácea y telangiectasias',
  'Cirugías estéticas correctivas',
  'Manejo de fibrosis posquirúrgica',
  'Protocolos personalizados de rejuvenecimiento y cuidado de la piel',
] as const;

export const AREAS_DOCTOR: ReadonlyArray<{ id: string; titulo: string; tratamientos: readonly string[] }> = [
  {
    id: 'cirugia-estetica',
    titulo: 'Cirugía estética y reconstructiva',
    tratamientos: [
      'Liposucción',
      'Lipomarcación abdominal',
      'Lipotransferencia glútea',
      'Lipopapada láser',
      'Bichectomía',
      'Blefaroplastia superior e inferior',
      'Lifting facial',
      'Rinoplastia',
      'Lipoabdominoplastia',
      'Aumento de senos',
      'Reducción de senos',
      'Otoplastia',
      'Mentoplastia',
    ],
  },
  {
    id: 'medicina-estetica-avanzada',
    titulo: 'Medicina estética avanzada',
    tratamientos: [
      'Toxina botulínica (Botox)',
      'Rellenos con ácido hialurónico',
      'Rinomodelación',
      'Plasma rico en plaquetas (PRP)',
      'Hilos tensores PDO',
      'Escleroterapia',
      'Remoción de siringomas, lipomas, lunares y verrugas',
      'Peeling químico',
      'Microdermoabrasión',
      'Limpieza facial',
      'Tratamientos dermatológicos',
    ],
  },
  {
    id: 'tratamientos-laser',
    titulo: 'Tratamientos láser',
    tratamientos: [
      'Rejuvenecimiento facial y corporal',
      'Tratamiento de manchas',
      'Tratamiento de acné y sus secuelas',
      'Tratamiento de cicatrices y queloides',
      'Tratamiento de flacidez',
      'Depilación facial y corporal',
      'Tratamiento de hongos en las uñas',
      'Remoción de tatuajes',
      'Tratamiento de venas várices',
      'Tratamiento de grasa localizada',
    ],
  },
  {
    id: 'estetica-corporal',
    titulo: 'Estética corporal y cabinas',
    tratamientos: [
      'Vacumterapia',
      'Cavitación',
      'Carboxiterapia',
      'Mesoterapia',
      'Radiofrecuencia',
      'Masajes reductores',
      'Masajes moldeadores',
      'Tratamientos preoperatorios y posoperatorios',
      'Micropigmentación facial y de cejas pelo a pelo',
    ],
  },
];

export const TECNOLOGIAS_LASER = [
  'G-Box',
  'Smartlipo DEKA',
  'Cutera XEO',
  'CO₂ fraccionado',
  'Velas One',
  'Fotona',
  'Luz pulsada intensa (IPL)',
] as const;
