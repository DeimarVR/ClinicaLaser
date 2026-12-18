import { prisma } from './prisma.ts';

/**
 * Lo mínimo que necesita el bot para funcionar: horario de atención y
 * tratamientos activos. Sin esto, `conocimiento()` devuelve listas vacías y
 * todas las pruebas fallan por el mismo motivo equivocado.
 *
 * Es idempotente: se puede llamar en cada prueba.
 */
export async function sembrar() {
  await prisma.whatsappMessage.deleteMany({});
  /*
   * Las preguntas frecuentes del centro también se borran. Si no, una prueba
   * que deje una escrita cambia el PROMPT de todas las que corran después —el
   * índice de preguntas va dentro— y las aserciones de tamaño y de contenido
   * del prompt de `t-bot-cerebro` empiezan a fallar por algo que no tiene nada
   * que ver con lo que esa prueba mira.
   */
  await prisma.clinicFaq.deleteMany({});
  await prisma.appointment.deleteMany({});
  /*
   * LAS FICHAS TAMBIÉN, y esto costó un rato de perseguir fantasmas.
   *
   * Media docena de suites crean pacientes llamados «Dorado …» y ninguna los
   * borraba al acabar. Las herramientas del bot y del panel CUENTAN cuántas
   * fichas encajan con lo que se escribe —«hay 2 fichas que encajan con dorado
   * baluna»—, así que una ficha de más dejada por la suite anterior cambia el
   * resultado de la siguiente: `t-rep-pegado` pasaba sola y fallaba ocho veces
   * dentro de la tanda, siempre por lo mismo. Va DESPUÉS de las citas porque
   * las citas apuntan a la ficha.
   *
   * Si una prueba necesita fichas, las siembra ella (lo hace
   * `t-buscar-paciente`) y las borra al terminar.
   */
  await prisma.patient.deleteMany({});
  await prisma.blackout.deleteMany({});
  await prisma.businessHour.deleteMany({});
  await prisma.service.deleteMany({});

  // Lunes a viernes 08:00–18:00 con almuerzo de 12:00 a 14:00; sábado 08:00–12:00.
  for (const dia of [1, 2, 3, 4, 5]) {
    await prisma.businessHour.create({
      data: {
        dayOfWeek: dia,
        openTime: '08:00',
        closeTime: '18:00',
        breakStart: '12:00',
        breakEnd: '14:00',
        active: true,
      },
    });
  }
  await prisma.businessHour.create({
    data: { dayOfWeek: 6, openTime: '08:00', closeTime: '12:00', active: true },
  });

  const valoracion = await prisma.service.create({
    data: {
      slug: 'valoracion-capilar',
      name: 'Valoración capilar',
      shortDesc: 'Primera consulta para revisar el cuero cabelludo',
      description: 'Consulta inicial.',
      durationMin: 30,
      priceCop: 80000,
      sessionsAdvice: 1,
      category: 'Capilar',
      active: true,
      published: true,
      sortOrder: 0,
    },
  });

  const mesoterapia = await prisma.service.create({
    data: {
      slug: 'mesoterapia-capilar',
      name: 'Mesoterapia capilar',
      shortDesc: 'Microinyecciones para fortalecer el folículo',
      description: 'Sesión de mesoterapia.',
      durationMin: 60,
      priceCop: 250000,
      sessionsAdvice: 8,
      category: 'Capilar',
      active: true,
      published: true,
      sortOrder: 1,
    },
  });

  /*
   * Uno de los que el centro NO agenda por el chat: ocupa el día entero y solo
   * lo hacen en fin de semana. El bot lo puede nombrar, pero al agendar tiene
   * que convertirlo en valoración.
   */
  const trasplante = await prisma.service.create({
    data: {
      slug: 'trasplante-capilar',
      name: 'Trasplante capilar',
      shortDesc: 'Procedimiento de todo el día.',
      description: 'Lo organiza el centro tras una valoración.',
      durationMin: 60,
      category: 'Capilar',
      active: true,
      published: true,
      sortOrder: 5,
    },
  });

  /*
   * Uno activo pero NO publicado: no sale en la web, pero se hace en el centro
   * y el bot lo conoce y lo agenda (1/12, Yaneth y el peeling).
   */
  const interno = await prisma.service.create({
    data: {
      slug: 'retoque-interno',
      name: 'Retoque interno',
      shortDesc: 'Retoque del tratamiento',
      description: 'No sale en la web.',
      durationMin: 45,
      category: 'Capilar',
      active: true,
      published: false,
      sortOrder: 9,
    },
  });

  // Uno APAGADO (inactivo): ese ya no se hace, y el bot no lo nombra nunca.
  const retirado = await prisma.service.create({
    data: {
      slug: 'tratamiento-retirado',
      name: 'Tratamiento retirado',
      shortDesc: 'Ya no se hace',
      description: 'Apagado en el panel.',
      durationMin: 45,
      category: 'Capilar',
      active: false,
      published: false,
      sortOrder: 10,
    },
  });

  return { valoracion, mesoterapia, trasplante, interno, retirado };
}
