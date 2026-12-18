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
  addressFallback: 'Carrera 35 # 17-68, Pasto',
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
 * Navegación principal. El color del `hover` rota entre los tres de la marca,
 * como en la maqueta; `tone` dice cuál le toca a cada enlace.
 */
const TODOS_LOS_ENLACES = [
  { href: '/#tratamientos', label: 'Tratamientos', tone: 'brand' },
  { href: '/#nosotros', label: 'Nosotros', tone: 'leaf' },
  { href: '/resultados', label: 'Resultados', tone: 'accent' },
  { href: '/cuidados', label: 'Cuidados', tone: 'brand' },
  { href: '/#seguimiento', label: 'Seguimiento', tone: 'brand' },
  { href: '/contacto', label: 'Contacto', tone: 'leaf' },
] as const;

/**
 * El enlace de Seguimiento se cae solo si la función está apagada: llevaría a
 * una sección que ya no se pinta.
 */
export const NAV_LINKS = TODOS_LOS_ENLACES.filter(
  (enlace) => FUNCIONES.seguimientoPaciente || enlace.href !== '/#seguimiento',
);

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
 * mientras no llegue, la sección muestra este texto de relleno.
 */
export const ESPECIALISTA: {
  nombre: string;
  cargos: readonly string[];
  presentacion: readonly string[];
} = {
  nombre: 'Nombre del especialista (por confirmar)',
  cargos: ['Cargo por confirmar'],
  presentacion: [
    'Aquí va la presentación de quien dirige la clínica: formación, experiencia y forma de trabajar. Pendiente de que Clinilaser la envíe.',
  ],
};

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

/** Etapas del método que se muestran en la sección "Cómo trabajamos". */
export const PROCESS_STEPS = [
  // PENDIENTE: confirmar con la clínica cómo es su proceso y cuánto dura cada paso.
  {
    number: '01',
    title: 'Valoración',
    description: 'Revisamos tu caso y te explicamos qué opciones tienes.',
    duration: 'Por confirmar',
  },
  {
    number: '02',
    title: 'Plan de tratamiento',
    description: 'Definimos el tratamiento, las sesiones y cada cuánto.',
    duration: 'Por confirmar',
  },
  {
    number: '03',
    title: 'Sesiones',
    description: 'Hacemos las sesiones y dejamos registro de cada una.',
    duration: 'Por confirmar',
  },
  {
    number: '04',
    title: 'Seguimiento',
    description: 'Revisamos el avance y ajustamos lo que haga falta.',
    duration: 'Por confirmar',
  },
] as const;

/** Datos que sostienen la sección de confianza. */
export const TRUST_STATS: ReadonlyArray<{ value: string; label: string }> = [];

/**
 * Preguntas frecuentes. VACÍO hasta tener las respuestas reales de la clínica
 * (precios de la valoración, si atienden pacientes de fuera, cuidados…): sin
 * preguntas, la portada no muestra la sección ni publica el FAQ para Google.
 */
export const FAQS: ReadonlyArray<{ question: string; answer: string }> = [];
