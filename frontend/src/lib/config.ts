/**
 * Configuración del sitio.
 *
 * Los datos de contacto reales llegan desde la API (`/api/public/clinic`);
 * lo de aquí es el respaldo para que la web renderice aunque el backend no
 * esté disponible, más las constantes puramente editoriales.
 */

/**
 * Funciones que se pueden apagar sin quitar el código.
 *
 * APAGAR NO ES BORRAR: esto solo esconde pantallas y enlaces. Los modelos, las
 * rutas y los servicios siguen en el repositorio, listos para volver a
 * encenderse cambiando el valor a `true`.
 *
 * Es a propósito: el centro quiere retomar el seguimiento del paciente más
 * adelante, y tirar el código para reescribirlo dentro de tres meses es peor
 * negocio que dejarlo dormido y anotado.
 */
export const FUNCIONES = {
  /**
   * Portal del paciente: /seguimiento/<token>, su enlace en el panel, la
   * sección de la portada y el enlace del menú.
   *
   * Apagado mientras deciden cómo lo van a usar. Ojo: lo que lo alimentaba era
   * la pantalla de planes y sesiones, que se BORRÓ porque duplicaba el Control
   * de pacientes. Los modelos y el servicio siguen en el repositorio, así que
   * encenderlo hoy mostraría una página vacía: para revivirlo hay que apuntar
   * el portal a la ficha de control.
   */
  seguimientoPaciente: false,
} as const;

/**
 * Identificación legal del centro.
 *
 * Va aparte de `SITE` porque no es lo mismo el nombre comercial que la persona
 * jurídica: «Clinilaser» es la marca, y lo que la ley exige mostrar —y a
 * quien un paciente le reclama— es la razón social con su NIT.
 *
 * PENDIENTE DE LLENAR. Mientras estos campos estén vacíos, el pie del sitio y
 * la política de datos simplemente omiten la línea: se ven bien, pero al
 * centro le falta la identificación que la ley pide mostrar. Llenarlos con lo
 * que figura en el certificado de cámara de comercio.
 */
export const LEGAL = {
  /** Ej.: «Clinilaser S.A.S.» — como figura en la cámara de comercio. */
  razonSocial: '',
  /** Ej.: «901.234.567-8», con dígito de verificación. */
  nit: '',
  /** Correo para ejercer derechos sobre los datos (habeas data). */
  correoDatos: '', // PENDIENTE: correo oficial de la clínica para habeas data.
} as const;

/** `true` cuando ya se pueden mostrar los datos legales. */
export const legalCompleto = Boolean(LEGAL.razonSocial && LEGAL.nit);

/**
 * La versión de la política de tratamiento de datos que acepta quien llena un
 * formulario de la web. Se guarda junto con la fecha como prueba de la
 * autorización (Decreto 1377 de 2013). Cambiar la política = cambiar esta fecha.
 */
export const POLITICA_DATOS_VERSION = '2026-12-23';

const ENTRE_SEMANA = { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' };

/**
 * Cuándo abre la clínica (0 = domingo; juan, 30/12): lunes a viernes de 8 a 12
 * y de 2 a 6, sábado de 8 a 12. Domingos y festivos, no. Es el horario de la
 * doctora; el doctor sigue de 9 a 12 (`DOCTOR.horario`). No cambia la agenda.
 */
export const HORARIO_PUBLICO: Record<
  number,
  { open: string; close: string; breakStart?: string; breakEnd?: string }
> = {
  1: ENTRE_SEMANA,
  2: ENTRE_SEMANA,
  3: ENTRE_SEMANA,
  4: ENTRE_SEMANA,
  5: ENTRE_SEMANA,
  6: { open: '08:00', close: '12:00' },
};

/** Desde este día se agenda en línea también por la tarde; antes, solo hasta las 12. */
const TARDES_EN_LINEA_DESDE = '2027-01-08';

/** Hasta qué hora se agenda en línea ese día («2027-01-08», 0 = domingo). */
export function cierreEnLinea(fecha: string, diaDeLaSemana: number): string {
  if (fecha < TARDES_EN_LINEA_DESDE) return '12:00';
  return HORARIO_PUBLICO[diaDeLaSemana]?.close ?? '12:00';
}

/**
 * El cierre que se anuncia con el horario; pasado `hasta`, deja de salir solo.
 * Es solo el aviso: lo que tapa la agenda es el bloqueo (`Blackout`) de la base.
 */
export const CIERRE_ANUNCIADO = {
  hasta: '2027-01-07',
  dias: 'Del 31 de diciembre al 7 de enero',
};

export const SITE = {
  name: 'Clinilaser',
  /**
   * Cómo firma el centro sus mensajes a pacientes. Va aparte de `name` por si
   * la clínica firma distinto por WhatsApp (p. ej. «Clinilaser Capilar»).
   * PENDIENTE: confirmar con la clínica.
   */
  nombreEnMensajes: 'Clinilaser',
  tagline: 'Rehabilitación e implante capilar',
  city: 'Pasto, Nariño',
  description:
    'Rehabilitación, prevención y fortalecimiento del cabello en Pasto. Tecnología láser, terapias avanzadas y resultados reales.',
  // `||`: una variable vacía en el .env daría '' y `new URL('')` lanza.
  url: process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000',
  instagram: 'clinilaser_capilarpasto',
  instagramUrl: 'https://www.instagram.com/clinilaser_capilarpasto/',
  /** Respaldo. El número real viene de CLINIC_WHATSAPP en el backend. */
  whatsappFallback: '573189079443',
  addressFallback: 'Carrera 35 # 17-68, tercer piso, Pasto',
} as const;

/**
 * Redes del centro.
 *
 * Viven aquí y no en la API porque son enlaces de marca, no datos que cambien
 * con la operación. Si algún día hay que editarlos desde el panel, el sitio
 * donde tocarlos es el modelo `Setting` del backend.
 */
export const SOCIAL = [
  {
    id: 'instagram',
    label: 'Instagram',
    handle: '@clinilaser_capilarpasto',
    url: 'https://www.instagram.com/clinilaser_capilarpasto/',
  },
  {
    id: 'facebook',
    label: 'Facebook',
    handle: 'Clinilaser Capilar',
    url: 'https://www.facebook.com/profile.php?id=100065239923290',
  },
] as const;

/**
 * Navegación principal, en el orden de la portada. `soloConCuidados` marca el
 * enlace que se esconde mientras no haya hojas de cuidados publicadas (lo
 * filtra la cabecera, ver `hayCuidadosPublicados`).
 */
export const NAV_LINKS: ReadonlyArray<{
  href: string;
  label: string;
  soloConCuidados?: boolean;
}> = [
  { href: '/#tratamientos', label: 'Tratamientos' },
  { href: '/medicina-estetica', label: 'Medicina estética' },
  { href: '/resultados', label: 'Resultados' },
  { href: '/#como-funciona', label: 'Cómo funciona' },
  { href: '/cuidados', label: 'Cuidados', soloConCuidados: true },
  { href: '/contacto', label: 'Contacto' },
  ...(FUNCIONES.seguimientoPaciente ? [{ href: '/#seguimiento', label: 'Seguimiento' }] : []),
];

/**
 * Las cifras del hero.
 *
 * VACÍO A PROPÓSITO hasta que la clínica dé cifras que pueda sostener (años
 * atendiendo, procedimientos hechos…). Una cifra en la portada es una
 * afirmación pública: sin dato confirmado, no se muestra ninguna.
 */
export const HERO_STATS: ReadonlyArray<{
  value: string;
  label: string;
  tone: 'brand' | 'leaf' | 'accent';
}> = [];

/**
 * Los tres puntos del bloque "Nosotros". No son promesas nuevas: resumen lo
 * que el resto del sitio ya explica (diagnóstico previo obligatorio,
 * tricoscopia digital y registro fotográfico de cada sesión).
 */
/**
 * Quién dirige el centro.
 *
 * PENDIENTE: pedirle a la clínica el nombre, los cargos y la presentación del
 * especialista, escritos por él o ella. Aquí no se inventa una trayectoria:
 * mientras no llegue, la sección no se muestra.
 */
export const ESPECIALISTA: {
  nombre: string;
  cargos: readonly string[];
  presentacion: readonly string[];
} = {
  nombre: '',
  cargos: [],
  presentacion: [],
};

/** La sección del especialista solo sale cuando hay nombre y presentación. */
export const hayEspecialista = Boolean(ESPECIALISTA.nombre && ESPECIALISTA.presentacion.length);

export const DIFFERENTIATORS = [
  { n: '01', tone: 'brand', text: 'Valoración antes de cualquier tratamiento' },
  { n: '02', tone: 'leaf', text: 'Tecnología láser y terapias avanzadas' },
  { n: '03', tone: 'accent', text: 'Seguimiento de cada paciente' },
] as const;

/**
 * Presentación de cada especialidad del catálogo.
 *
 * La clave es el campo `category` de los tratamientos que devuelve la API, así
 * que el contenido sigue viniendo de la base de datos: esto solo decide el
 * color y el texto de cabecera de la tarjeta. Una categoría sin entrada aquí
 * se pinta con el turquesa por defecto en vez de romper.
 */
export const SPECIALTIES: Record<
  string,
  { kicker: string; title: string; description: string; tone: 'brand' | 'accent' | 'leaf' }
> = {
  // PENDIENTE: las categorías reales salen de los tratamientos que confirme la clínica.
  Capilar: {
    kicker: 'Especialidad capilar',
    title: 'Rehabilitación e implante capilar',
    description: 'Prevención, fortalecimiento y recuperación del cabello.',
    tone: 'brand',
  },
};

/**
 * Imágenes de relleno mientras llegan las fotos reales del centro.
 * Están marcadas "Imagen de ejemplo" a propósito. Ver la lista de pendientes.
 */
export const PLACEHOLDERS = {
  hero: '/placeholders/hero.png',
  team: '/placeholders/equipo.png',
} as const;

/**
 * Casos de antes/después que se muestran en el sitio.
 *
 * Van escritos aquí a mano y NO salen de la base de datos. Es deliberado: el
 * módulo de fotos del panel es historia clínica de pacientes en tratamiento,
 * material interno, y no puede ser la misma fuente que alimenta la portada.
 * Que publicar exija editar este archivo es el punto: nadie publica la foto de
 * un paciente por marcar sin querer una casilla.
 *
 * Las imágenes van en `public/resultados/`. Cada caso necesita la autorización
 * firmada del paciente antes de entrar en esta lista.
 *
 * Ejemplo de una entrada:
 *
 *   {
 *     id: 'densidad-frontal-01',
 *     title: 'Recuperación de densidad en zona frontal',
 *     beforeUrl: '/resultados/caso-01-antes.jpg',
 *     afterUrl: '/resultados/caso-01-despues.jpg',
 *     sessionsCount: 8,
 *     durationLabel: '6 meses',
 *     service: { name: 'Nombre del tratamiento', slug: 'nombre-del-tratamiento' },
 *   }
 */
export interface CasoResultado {
  id: string;
  title: string;
  description?: string;
  beforeUrl: string;
  afterUrl: string;
  beforeAlt?: string;
  afterAlt?: string;
  sessionsCount?: number;
  durationLabel?: string;
  /** `slug` decide en qué ficha de tratamiento aparece el caso. */
  service?: { name: string; slug: string };
}

export const RESULTADOS: CasoResultado[] = [];

/**
 * Los pasos de "Cómo funciona". Describen lo que hace el sistema (agenda,
 * confirmación y recordatorio por WhatsApp, seguimiento), así que valen sin
 * esperar datos de la clínica.
 */
export const PROCESS_STEPS = [
  {
    title: 'Agenda en línea o por WhatsApp',
    description: 'Eliges el tratamiento, el día y la hora que te queden bien.',
  },
  {
    title: 'Confirmación y recordatorio',
    description: 'Te llega la confirmación por WhatsApp y un recordatorio antes de tu cita.',
  },
  {
    title: 'Valoración',
    description: 'El especialista revisa tu caso y define tu plan contigo.',
  },
  {
    title: 'Seguimiento',
    description: 'Tus controles y tu evolución quedan registrados.',
  },
] as const;

/**
 * Las tres tarjetas grandes de "Tratamientos" en la portada. Salen de lo que
 * Clinilaser publica de sí misma (rehabilitación, prevención y fortalecimiento
 * del cabello, láser e implante). Los tratamientos concretos, con duración y
 * botón para agendar, vienen del panel y se listan debajo.
 *
 * `imagen`: ruta dentro de `public/` cuando la clínica mande fotos. Sin ella,
 * la tarjeta lleva el recuadro azul de la marca.
 */
export const CATEGORIAS_PORTADA: ReadonlyArray<{
  titulo: string;
  descripcion: string;
  icono: 'sprout' | 'microscope' | 'zap';
  imagen?: string;
}> = [
  {
    titulo: 'Rehabilitación capilar',
    descripcion: 'Prevención y fortalecimiento del cabello, con un plan hecho para ti.',
    icono: 'sprout',
  },
  {
    titulo: 'Implante capilar',
    descripcion: 'El especialista estudia tu caso y te explica si el implante es para ti.',
    icono: 'microscope',
  },
  {
    titulo: 'Tecnología láser',
    descripcion: 'Láser y terapias avanzadas para el cuero cabelludo, con indicación profesional.',
    icono: 'zap',
  },
];

/** Datos que sostienen la sección de confianza. */
export const TRUST_STATS: ReadonlyArray<{ value: string; label: string }> = [];

/**
 * Preguntas frecuentes. VACÍO hasta tener las respuestas reales de la clínica
 * (precios de la valoración, si atienden pacientes de fuera, cuidados…): sin
 * preguntas, la portada no muestra la sección ni publica el FAQ para Google.
 */
export const FAQS: ReadonlyArray<{ question: string; answer: string }> = [];
