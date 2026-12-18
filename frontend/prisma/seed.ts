import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { Prisma, PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

/**
 * Datos iniciales: usuario administrador, horario de atención, catálogo de
 * tratamientos y contenido de ejemplo para que la landing se vea completa
 * desde el primer arranque.
 *
 * Es idempotente: se puede volver a ejecutar sin duplicar nada.
 */

/**
 * Catálogo de tratamientos: VACÍO A PROPÓSITO.
 *
 * Los tratamientos, sus precios, duraciones y descripciones los tiene que dar
 * Clinilaser. No se copian los de otro centro. Se crean desde el panel, en
 * Tratamientos, o se ponen aquí cuando la clínica los confirme.
 */
const SERVICES: Prisma.ServiceCreateInput[] = [];

/** Testimonios: ninguno hasta tener reseñas reales y autorizadas por los pacientes. */
const TESTIMONIALS: Prisma.TestimonialCreateManyInput[] = [];

/**
 * Horario de atención. 0 es domingo.
 *
 * PENDIENTE: es un horario de relleno para que la agenda funcione. Se cambia
 * desde el panel (Horarios) con el horario real de Clinilaser.
 */
const BUSINESS_HOURS = [
  { dayOfWeek: 1, openTime: '08:00', closeTime: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  { dayOfWeek: 2, openTime: '08:00', closeTime: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  { dayOfWeek: 3, openTime: '08:00', closeTime: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  { dayOfWeek: 4, openTime: '08:00', closeTime: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  { dayOfWeek: 5, openTime: '08:00', closeTime: '18:00', breakStart: '12:00', breakEnd: '14:00' },
  { dayOfWeek: 6, openTime: '08:00', closeTime: '12:00', breakStart: null, breakEnd: null },
];

async function main(): Promise<void> {
  // `||` y no `??`: una variable declarada pero vacía en el .env —que es el
  // estado normal de una plantilla sin llenar— es `''`, y `??` solo sustituye
  // null o undefined. Con `??`, un SEED_ADMIN_PASSWORD= vacío creaba el
  // usuario administrador con contraseña vacía y la imprimía en blanco.
  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@clinilaser.co';

  // Sin contraseña en el entorno se genera una aleatoria y se imprime una sola
  // vez. Nunca se deja una por defecto en el código: sería pública en el
  // repositorio y quedaría igual en todos los despliegues.
  const generated = !process.env.SEED_ADMIN_PASSWORD;
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || generatePassword();

  const existing = await prisma.user.findUnique({ where: { email: adminEmail } });

  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    // Si el usuario ya existe no se le toca la contraseña: volver a correr el
    // seed no debe echar abajo la que el equipo ya cambió.
    update: {},
    create: {
      email: adminEmail,
      passwordHash: await bcrypt.hash(adminPassword, 10),
      fullName: 'Administración Clinilaser',
      role: Role.ADMIN,
    },
  });

  console.log(`✅ Usuario administrador: ${admin.email}`);
  if (existing) {
    console.log('   (ya existía; se conserva su contraseña actual)');
  }

  for (const hours of BUSINESS_HOURS) {
    await prisma.businessHour.upsert({
      where: { dayOfWeek: hours.dayOfWeek },
      update: hours,
      create: hours,
    });
  }
  console.log(`✅ Horario de atención: ${BUSINESS_HOURS.length} días`);

  /**
   * Se CREA lo que falte y no se toca lo que ya existe.
   *
   * Antes hacía `update: service`, y eso significaba que volver a sembrar
   * borraba de un plumazo cualquier precio, descripción o duración que el
   * centro hubiera ajustado desde Tratamientos. El seed sirve para poblar una
   * base vacía, no para mandar sobre el trabajo de quien usa el sistema.
   */
  let creados = 0;
  for (const service of SERVICES) {
    const existe = await prisma.service.findUnique({
      where: { slug: service.slug },
      select: { id: true },
    });
    if (existe) continue;
    await prisma.service.create({ data: service });
    creados += 1;
  }
  console.log(
    `✅ Tratamientos: ${creados} nuevo(s); ${SERVICES.length - creados} ya existían y se dejaron como estaban.`,
  );

  const existingTestimonials = await prisma.testimonial.count();
  if (existingTestimonials === 0 && TESTIMONIALS.length) {
    await prisma.testimonial.createMany({ data: TESTIMONIALS });
    console.log(`✅ Testimonios: ${TESTIMONIALS.length}`);
  }

  if (!existing) {
    console.log('\n👤 Accede al panel con:');
    console.log(`   Correo:     ${adminEmail}`);
    console.log(`   Contraseña: ${adminPassword}`);
    if (generated) {
      console.log('   ⚠️  Esta contraseña se generó al azar y NO se vuelve a mostrar.');
      console.log('       Guárdala ahora y cámbiala desde el panel al entrar.\n');
    } else {
      console.log('   ⚠️  Cámbiala en cuanto entres por primera vez.\n');
    }
  }
}

/** Contraseña aleatoria legible, con entropía criptográfica. */
function generatePassword(length = 20): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789#$%&*+';
  const bytes = randomBytes(length);
  let result = '';
  for (let index = 0; index < length; index += 1) {
    result += alphabet[bytes[index] % alphabet.length];
  }
  return result;
}

main()
  .catch((error) => {
    console.error('❌ Falló el seed:', error);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
