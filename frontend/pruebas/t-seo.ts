import { prisma } from './dobles/prisma.ts';
import { sembrar } from './dobles/semilla-bot.ts';
import {
  canonica,
  comoScript,
  compartir,
  datosDeLaClinica,
  datosDeLasPreguntas,
  datosDelSitio,
  datosDelTratamiento,
  direccionCompleta,
} from '../src/lib/seo.ts';
import { GET as llms } from '../src/app/llms.txt/route.ts';

/**
 * LO QUE LEEN LOS BUSCADORES (15/10): ChatGPT devolvía otra empresa al pedir
 * «la página de Clinilaser» y Google solo tenía la portada. Se mide que los
 * datos estructurados, el canónico y /llms.txt digan lo correcto.
 */
let malos = 0;
let total = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) malos += 1;
}

const BASE = canonica('/');
const clinicCorta = {
  name: 'Clinilaser', address: 'Carrera 35 # 17-68, Pasto', timezone: 'America/Bogota',
  whatsapp: '573009100015', whatsappLink: 'https://wa.me/573009100015', instagram: '', instagramUser: '',
};
const servicio = {
  id: 's1', slug: 'mesoterapia-capilar', name: 'Mesoterapia capilar', shortDesc: 'Microinyecciones', description: '',
  durationMin: 60, priceCop: 250000, sessionsAdvice: 8, category: 'Capilar', imageUrl: null, icon: 'x', benefits: [],
  featured: false, active: true, published: true,
} as never;

console.log('\n1) Canónico');
ok(canonica('/') === BASE && !BASE.endsWith('/'), 'la portada sin barra final', BASE);
ok(canonica('/contacto') === `${BASE}/contacto`, 'las demás, colgando de la misma base');
ok(canonica('contacto') === `${BASE}/contacto`, 'aunque falte la barra');
const og = compartir('/x', { title: 'T' }) as Record<string, unknown>;
ok(og.siteName === 'Clinilaser' && og.locale === 'es_CO' && og.title === 'T', 'compartir conserva sitio, idioma y título');
ok(Array.isArray(og.images) && (og.images as Array<{ url: string }>)[0].url === '/opengraph-image', 'y lleva la imagen');

console.log('\n2) La clínica');
ok(direccionCompleta(clinicCorta) === 'Carrera 35 # 17-68', 'la del entorno, sin la ciudad', direccionCompleta(clinicCorta));
ok(direccionCompleta({ ...clinicCorta, address: '' }) === 'Carrera 35 # 17-68, tercer piso', 'sin dirección en el entorno, la de respaldo (con el tercer piso, 23/12)');
const horario = {
  1: { open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  6: { open: '08:00', close: '12:00' },
};
const c = datosDeLaClinica(clinicCorta, [servicio], horario, null) as Record<string, any>;
ok(c['@id'] === `${BASE}#clinica` && c.url === BASE, 'con id y url oficiales');
ok(c.telephone === '+573009100015', 'teléfono con prefijo');
ok(c.address.addressLocality === 'Pasto' && /Carrera 35/.test(c.address.streetAddress), 'dirección de la clínica');
const tramos = c.openingHoursSpecification as Array<{ dayOfWeek: string; opens: string; closes: string }>;
ok(tramos.length === 3, 'el lunes con pausa va en dos tramos, el sábado en uno', JSON.stringify(tramos));
ok(tramos[0].dayOfWeek.endsWith('Monday') && tramos[0].closes === '12:00' && tramos[1].opens === '14:00', 'y la pausa queda fuera');
ok(!tramos.some((t) => t.dayOfWeek.endsWith('Sunday')), 'el domingo sin horario no se dice abierto');
ok(datosDeLaClinica(clinicCorta, [], null).openingHoursSpecification === undefined, 'sin horario legible no se inventa uno');
ok(c.availableService[0].url === `${BASE}/servicios/mesoterapia-capilar`, 'cada tratamiento con su página');
ok(c.logo === `${BASE}/logo.png` && c.image === `${BASE}/logo.png`, 'logo e imagen absolutos');
ok(!JSON.stringify(c).includes('250000'), 'sin precios en los datos para Google');

console.log('\n3) Sitio, preguntas, tratamiento');
const sitio = datosDelSitio() as Record<string, any>;
ok(sitio['@type'] === 'WebSite' && sitio.name === 'Clinilaser' && sitio.publisher['@id'] === c['@id'], 'el sitio se liga a la clínica');
const faq = datosDeLasPreguntas() as Record<string, any>;
ok(faq.mainEntity.every((q: any) => q.name && q.acceptedAnswer.text), 'las preguntas van completas (hoy ninguna: están por confirmar con la clínica)');
ok(!JSON.stringify(faq).match(/no un bot/i), 'sin la frase de «no un bot»');
const [trat, migas] = datosDelTratamiento(servicio) as Array<Record<string, any>>;
// El tratamiento queda ligado a la clínica: hoy con `provider`; la revisión de
// la web pendiente (entrega 45) lo quita y lo liga por el @id de su
// `availableService`. Vale cualquiera de los dos, para no romper al subirla.
const ligadoPorProvider = trat.provider?.['@id'] === c['@id'];
const ligadoPorId = !('provider' in trat) && c.availableService.some((s: any) => s['@id'] === trat['@id']);
ok((ligadoPorProvider || ligadoPorId) && trat.url === `${BASE}/servicios/mesoterapia-capilar`, 'el tratamiento lo hace la clínica');
ok(migas.itemListElement.length === 2, 'migas: portada → tratamiento');
ok(!comoScript({ x: '</script><script>alert(1)</script>' }).__html.includes('</script>'), 'un «</script>» del panel no cierra la etiqueta');

console.log('\n4) /llms.txt');
await sembrar();
const r = await llms();
const t = await r.text();
ok(r.headers.get('content-type')?.startsWith('text/plain') === true, 'es texto plano');
ok(t.startsWith('# Clinilaser') && t.includes(`web oficial del centro es ${BASE}`), 'dice cuál es la web oficial');
ok(/Carrera 35 # 17-68, Pasto, Nariño, Colombia/.test(t) && !/Pasto, Pasto/.test(t), 'con la dirección completa y la ciudad una sola vez');
ok(t.includes(`${BASE}/servicios/mesoterapia-capilar`), 'lista los tratamientos publicados con su enlace');
ok(!t.includes('retoque-interno'), 'y no los internos (sin publicar)');
ok(/## Horario/.test(t), 'y el horario de la agenda');
// Sin los teléfonos (el de prueba lleva «…091000…» y no es un precio).
const sinTelefonos = t.replace(/\d{10,12}/g, '').replace(/\d{3} \d{3} \d{4}/g, '');
ok(!/\d{2,3}[.,]?000/.test(sinTelefonos), 'sin precios', sinTelefonos.match(/\d{2,3}[.,]?000/)?.[0]);

console.log(`\n══ ${total} aserciones, ${malos} FALLOS ══`);
await prisma.$disconnect();
process.exit(malos ? 1 : 0);
