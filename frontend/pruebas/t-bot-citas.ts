import { prisma } from './dobles/prisma.ts';
import { festivoDe } from '../src/lib/festivos.ts';
/** «2026-11-16» del día local; para saltar festivos al escoger fechas (7/11: el lunes 16 lo es). */
const claveDelDia = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
import { sembrar } from './dobles/semilla-bot.ts';
import {
  contextoDe,
  herramientaLlamada,
} from '../src/server/modules/bot/herramientas.ts';
import { herramientaDelPanel } from '../src/server/modules/panel/herramientas.ts';
import { olvidar, esSoloValoracion } from '../src/server/modules/bot/conocimiento.ts';
import { citaQueEsperaConfirmacion } from '../src/server/modules/bot/citasDelPaciente.ts';

/**
 * CANCELAR Y MOVER UNA CITA DESDE EL CHAT.
 *
 * Lo que se mide aquí no es que funcione el camino bueno —eso es lo fácil—
 * sino las dos cosas que lo hacen entregable:
 *
 *   · que NADA se toque sin que la persona lo confirme, y
 *   · que un desconocido que sepa el nombre de un paciente no le pueda
 *     cancelar la cita. El nombre de alguien lo sabe su vecino.
 */

let malos = 0;
const fallos: string[] = [];
function ok(cond: boolean, texto: string, extra = '') {
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra);
  if (!cond) {
    malos += 1;
    fallos.push(texto + (extra ? ` — ${extra}` : ''));
  }
}
/** Lo que, si falla, no se entrega. */
function grave(cond: boolean, texto: string, extra = '') {
  ok(cond, (cond ? '' : '⚠ GRAVE: ') + texto, extra);
}

const SU_NUMERO = '573007770011';
const OTRO_NUMERO = '573009998877';
const CEDULA = '1085992187';

async function cita(cuandoEnHoras: number, servicio: string, telefono = SU_NUMERO, pacienteId?: string) {
  const s = await prisma.service.findFirst({ where: { name: { contains: servicio } } });
  if (!s) throw new Error(`no hay servicio «${servicio}» sembrado`);
  const inicia = new Date(Date.now() + cuandoEnHoras * 60 * 60_000);
  return prisma.appointment.create({
    data: {
      serviceId: s.id,
      patientId: pacienteId ?? null,
      contactName: 'juan david zuleta pantoja',
      contactPhone: telefono,
      startsAt: inicia,
      endsAt: new Date(inicia.getTime() + s.durationMin * 60_000),
      status: 'PENDIENTE',
      manageToken: `tok-${Math.random().toString(36).slice(2, 12)}`,
      source: 'WHATSAPP',
    },
  });
}

async function correr(
  herramienta: 'confirmar_cita' | 'cancelar_cita' | 'reagendar_cita',
  args: Record<string, unknown>,
  telefonoDelCanal: string | undefined,
) {
  const h = herramientaLlamada(herramienta);
  if (!h) throw new Error(`no existe la herramienta ${herramienta}`);
  const validado = h.esquema.safeParse(args);
  if (!validado.success) return { paraElModelo: `ESQUEMA RECHAZÓ: ${validado.error.message}` };
  const ctx = await contextoDe('whatsapp', telefonoDelCanal, 'Juan');
  return h.ejecutar(validado.data as Record<string, unknown>, ctx);
}

async function main() {
  await sembrar();
  olvidar();

  await prisma.appointment.deleteMany({});
  /*
   * Se borra por NOMBRE y no solo por la cédula de prueba. La prueba del
   * selector crea una ficha gemela con cédula al azar, y si una corrida se cae
   * antes de limpiarla, la siguiente arranca con dos pacientes que se llaman
   * igual: entonces fallan las comprobaciones de «solo hay uno» y el fallo
   * apunta al código, que no tiene la culpa.
   */
  await prisma.patient.deleteMany({ where: { fullName: 'juan david zuleta pantoja' } });
  await prisma.patient.deleteMany({ where: { documentId: CEDULA } });
  const paciente = await prisma.patient.create({
    data: {
      fullName: 'juan david zuleta pantoja',
      documentId: CEDULA,
      phone: SU_NUMERO,
      active: true,
      publicToken: `pt-${Math.random().toString(36).slice(2, 12)}`,
    },
  });

  console.log('\n═══ 1) Las dos herramientas existen y piden confirmación ═══');
  ok(Boolean(herramientaLlamada('cancelar_cita')), 'existe «cancelar_cita»');
  ok(Boolean(herramientaLlamada('reagendar_cita')), 'existe «reagendar_cita»');

  console.log('\n═══ 2) Cancelar desde SU número ═══');
  {
    await prisma.appointment.deleteMany({});
    const suya = await cita(48, 'Valoraci', SU_NUMERO, paciente.id);

    const mirada = await correr('cancelar_cita', { nombre: 'juan zuleta' }, SU_NUMERO);
    const despuesDeMirar = await prisma.appointment.findUnique({ where: { id: suya.id } });
    grave(
      despuesDeMirar?.status === 'PENDIENTE',
      'la primera llamada NO cancela: solo mira',
      String(despuesDeMirar?.status),
    );
    ok(
      /confirmado/i.test(mirada.paraElModelo),
      'y le dice al modelo que pida confirmación',
      mirada.paraElModelo.slice(0, 80),
    );
    /*
     * Y le PROHÍBE escalar. En una prueba real el paciente eligió cuál de sus
     * dos citas cancelar y el bot contestó «ya pasé su solicitud, una persona
     * se comunicará para confirmarlo»: tenía la herramienta en la mano y
     * prefirió pasárselo a alguien. El paciente se queda creyendo que está
     * gestionado y la cita sigue en pie, que es el peor final posible.
     */
    grave(
      /no lo pasas a nadie|prohibido decirle que una persona/i.test(mirada.paraElModelo),
      'y le prohíbe pasárselo a una persona: esto lo hace él',
      mirada.paraElModelo.slice(-90),
    );

    const hecho = await correr(
      'cancelar_cita',
      { nombre: 'juan zuleta', confirmado: 'si' },
      SU_NUMERO,
    );
    const despues = await prisma.appointment.findUnique({ where: { id: suya.id } });
    grave(despues?.status === 'CANCELADA', 'con el sí, la cita queda cancelada', String(despues?.status));
    ok(/LISTO/.test(hecho.paraElModelo), 'y al modelo se le dice que ya está');
  }

  console.log('\n═══ 3) Desde OTRO número: el nombre no basta ═══');
  {
    await prisma.appointment.deleteMany({});
    const suya = await cita(48, 'Valoraci', SU_NUMERO, paciente.id);

    const intento = await correr(
      'cancelar_cita',
      { nombre: 'juan zuleta', confirmado: 'si' },
      OTRO_NUMERO,
    );
    const despues = await prisma.appointment.findUnique({ where: { id: suya.id } });
    grave(
      despues?.status === 'PENDIENTE',
      'un desconocido con el nombre NO puede cancelar la cita de otro',
      String(despues?.status),
    );
    grave(
      !/\d{1,2}:\d{2}|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo/i.test(
        intento.paraElModelo,
      ),
      'y no se le cuenta ni qué día es la cita',
      intento.paraElModelo.slice(0, 120),
    );
    ok(/c[eé]dula/i.test(intento.paraElModelo), 'se le pide la cédula completa');

    /* Los cuatro últimos NO sirven: eso lo enseña el propio bot en pantalla. */
    const conCuatro = await correr(
      'cancelar_cita',
      { nombre: 'juan zuleta', cedula: '2187', confirmado: 'si' },
      OTRO_NUMERO,
    );
    const trasCuatro = await prisma.appointment.findUnique({ where: { id: suya.id } });
    grave(
      trasCuatro?.status === 'PENDIENTE',
      'los CUATRO ÚLTIMOS tampoco autorizan desde otro número',
      String(trasCuatro?.status),
    );
    ok(/c[eé]dula/i.test(conCuatro.paraElModelo), 'se le sigue pidiendo la cédula completa');

    /* Una cédula equivocada tampoco, y sin decir por qué. */
    const mala = await correr(
      'cancelar_cita',
      { nombre: 'juan zuleta', cedula: '1085990000', confirmado: 'si' },
      OTRO_NUMERO,
    );
    const trasMala = await prisma.appointment.findUnique({ where: { id: suya.id } });
    grave(trasMala?.status === 'PENDIENTE', 'una cédula que no cuadra no cancela nada');
    ok(!/LISTO/.test(mala.paraElModelo), 'y no se le dice que quedó cancelada');

    /* Con la cédula ENTERA correcta sí. */
    const buena = await correr(
      'cancelar_cita',
      { nombre: 'juan zuleta', cedula: CEDULA, confirmado: 'si' },
      OTRO_NUMERO,
    );
    const trasBuena = await prisma.appointment.findUnique({ where: { id: suya.id } });
    ok(
      trasBuena?.status === 'CANCELADA',
      'con la cédula completa correcta, sí se puede',
      `${trasBuena?.status} · ${buena.paraElModelo.slice(0, 60)}`,
    );
  }

  console.log('\n═══ 4) Varias citas: se pregunta cuál ═══');
  {
    await prisma.appointment.deleteMany({});
    const martes = await cita(48, 'Valoraci', SU_NUMERO, paciente.id);
    await cita(120, 'Mesoterapia', SU_NUMERO, paciente.id);

    const pregunta = await correr(
      'cancelar_cita',
      { nombre: 'juan zuleta', confirmado: 'si' },
      SU_NUMERO,
    );
    const siguen = await prisma.appointment.count({ where: { status: 'PENDIENTE' } });
    grave(siguen === 2, 'con dos citas y sin decir cuál, no se cancela ninguna', String(siguen));
    ok(/cu[aá]l/i.test(pregunta.paraElModelo), 'se le pregunta cuál');
    grave(
      /no uses «pasar_a_una_persona»/i.test(pregunta.paraElModelo),
      'y tampoco ahí puede escaparse pasándoselo a alguien',
      pregunta.paraElModelo.slice(-80),
    );

    const elegida = await correr(
      'cancelar_cita',
      { nombre: 'juan zuleta', cual: 'valoración', confirmado: 'si' },
      SU_NUMERO,
    );
    const esa = await prisma.appointment.findUnique({ where: { id: martes.id } });
    ok(
      esa?.status === 'CANCELADA',
      'diciendo cuál, se cancela esa y solo esa',
      `${esa?.status} · ${elegida.paraElModelo.slice(0, 50)}`,
    );
    ok(
      (await prisma.appointment.count({ where: { status: 'PENDIENTE' } })) === 1,
      'la otra sigue en pie',
    );
  }

  console.log('\n═══ 5) Sin citas, y citas que ya pasaron ═══');
  {
    await prisma.appointment.deleteMany({});
    const sinNada = await correr('cancelar_cita', { nombre: 'juan zuleta' }, SU_NUMERO);
    ok(
      /no le digas que la cita no existe/i.test(sinNada.paraElModelo),
      'sin citas se le dice que no aparece, NO que no existe: puede estar a otro nombre',
      sinNada.paraElModelo.slice(0, 90),
    );

    await cita(-48, 'Valoraci', SU_NUMERO, paciente.id);
    const pasada = await correr(
      'cancelar_cita',
      { nombre: 'juan zuleta', confirmado: 'si' },
      SU_NUMERO,
    );
    const siguePendiente = await prisma.appointment.count({ where: { status: 'PENDIENTE' } });
    grave(
      siguePendiente === 1,
      'una cita que YA PASÓ no se puede cancelar desde el chat',
      `${siguePendiente} pendiente(s) · ${pasada.paraElModelo.slice(0, 60)}`,
    );
  }

  console.log('\n═══ 6) Reagendar ═══');
  {
    await prisma.appointment.deleteMany({});
    const suya = await cita(48, 'Valoraci', SU_NUMERO, paciente.id);
    const antes = suya.startsAt.getTime();

    const mirada = await correr(
      'reagendar_cita',
      { nombre: 'juan zuleta', fecha: 'pasado mañana', hora: '9:00 a. m.' },
      SU_NUMERO,
    );
    const sinTocar = await prisma.appointment.findUnique({ where: { id: suya.id } });
    grave(
      sinTocar?.startsAt.getTime() === antes,
      'sin confirmar, la cita no se mueve',
      mirada.paraElModelo.slice(0, 70),
    );

    /*
     * Un día ENTRE SEMANA, buscado a propósito: el centro no atiende domingos
     * y el sábado cierra a mediodía, así que una fecha fija «dentro de tres
     * días» cae en domingo una de cada siete veces y la prueba se pone roja por
     * el calendario, no por el código.
     */
    const dia = new Date(Date.now() + 72 * 60 * 60_000);
    while (dia.getDay() === 0 || dia.getDay() === 6 || festivoDe(claveDelDia(dia))) dia.setDate(dia.getDate() + 1);
    const fecha = `${dia.getFullYear()}-${String(dia.getMonth() + 1).padStart(2, '0')}-${String(dia.getDate()).padStart(2, '0')}`;
    const hecho = await correr(
      'reagendar_cita',
      { nombre: 'juan zuleta', fecha, hora: '9:00 a. m.', confirmado: 'si' },
      SU_NUMERO,
    );
    const movida = await prisma.appointment.findUnique({ where: { id: suya.id } });
    const seMovio = movida!.startsAt.getTime() !== antes;
    const dijoListo = /LISTO/.test(hecho.paraElModelo);
    grave(
      seMovio === dijoListo,
      'o se movió y se dice, o no se movió y NO se dice: nunca al revés',
      `movió=${seMovio} dijoListo=${dijoListo} · ${hecho.paraElModelo.slice(0, 70)}`,
    );
    /*
     * Caso Engracia (12/10): la movió ella eligiendo la hora, así que queda
     * CONFIRMADA. Si quedaba PENDIENTE, el recordatorio de la mañana seguía
     * «esperando su sí» y su «ok» de despedida se tomaba como respuesta.
     */
    ok(seMovio, 'la cita se movió', hecho.paraElModelo.slice(0, 70));
    grave(movida?.status === 'CONFIRMADA', 'movida por la paciente, queda CONFIRMADA', String(movida?.status));
    await prisma.whatsappMessage.deleteMany({ where: { fromPhone: SU_NUMERO } });
    await prisma.whatsappMessage.create({
      data: {
        wamid: `wamid.aviso6.${Date.now()}`, fromPhone: SU_NUMERO, fromUserId: null, toPhoneId: '1',
        kind: 'recordatorio', body: null, replyText: 'Recordatorio', sentAt: new Date(),
        handledAt: new Date(), needsHuman: false, appointmentId: suya.id, raw: {},
      },
    });
    const espera = await citaQueEsperaConfirmacion(SU_NUMERO, SU_NUMERO);
    ok(espera === null, 'y aunque hubo recordatorio, ya no espera ningún «sí»', espera?.id);
    await prisma.whatsappMessage.deleteMany({ where: { fromPhone: SU_NUMERO } });
  }

  console.log('\n═══ 6-bis) Varias fichas con el mismo nombre ═══');
  {
    /*
     * La conversación que acabó mal: el paciente pidió cancelar, dio su nombre,
     * dijo que escribía desde el mismo número, y el bot le contestó tres veces
     * «no me aparece ninguna cita». Por debajo no era que no hubiera cita: su
     * nombre encajaba con más de una ficha —las duplicadas que el propio bot
     * creó mientras la comparación de la cédula estaba rota— y al no poder
     * decidir, se quedaba sin ficha y sin nada que decir.
     */
    await prisma.appointment.deleteMany({});
    await prisma.patient.deleteMany({ where: { documentId: '1085990000' } });
    const gemelo = await prisma.patient.create({
      data: {
        fullName: 'juan david zuleta rosero',
        documentId: '1085990000',
        phone: '573009990000',
        active: true,
        publicToken: `pt-${Math.random().toString(36).slice(2, 12)}`,
      },
    });
    await cita(48, 'Valoraci', SU_NUMERO, paciente.id);

    const r = await correr('cancelar_cita', { nombre: 'juan zuleta' }, undefined);
    grave(
      /Hay \d+ pacientes registrados/.test(r.paraElModelo) &&
        /NO le digas que no tiene ninguna/i.test(r.paraElModelo),
      'con dos fichas del mismo nombre se dice que hay varias, y se prohíbe el «no tienes ninguna»',
      r.paraElModelo.slice(0, 90),
    );
    ok(
      /c[eé]dula/i.test(r.paraElModelo),
      'se le pide la cédula para saber cuál es',
      r.paraElModelo.slice(0, 90),
    );
    await prisma.patient.delete({ where: { id: gemelo.id } });
  }

  console.log('\n═══ 6-ter) Sin teléfono del canal y sin ficha ═══');
  {
    /*
     * Meta manda un identificador interno en vez del número en la mitad de las
     * conversaciones. Si además el nombre no encuentra ficha, no se ha buscado
     * en ningún sitio: decir «no tienes citas» ahí es afirmar algo que no se
     * comprobó.
     */
    const r = await correr('cancelar_cita', { nombre: 'quien no existe' }, undefined);
    grave(
      !/no .*aparece ninguna cita|no tiene ninguna cita/i.test(r.paraElModelo),
      'sin número y sin ficha NO se afirma que no tiene citas',
      r.paraElModelo.slice(0, 90),
    );
    ok(/c[eé]dula/i.test(r.paraElModelo), 'se le pide la cédula para poder buscar');
  }

  console.log('\n═══ 7) El trasplante se nombra pero no se agenda ═══');
  {
    await prisma.appointment.deleteMany({});
    olvidar();
    const h = herramientaLlamada('agendar');
    if (!h) throw new Error('no existe agendar');
    const ctx = await contextoDe('whatsapp', SU_NUMERO, 'Juan');

    const dia = new Date(Date.now() + 96 * 60 * 60_000);
    while (dia.getDay() === 0 || dia.getDay() === 6 || festivoDe(claveDelDia(dia))) dia.setDate(dia.getDate() + 1);
    const fecha = `${dia.getFullYear()}-${String(dia.getMonth() + 1).padStart(2, '0')}-${String(dia.getDate()).padStart(2, '0')}`;

    const r = await h.ejecutar(
      { nombre: 'juan zuleta', fecha, hora: '9:00 a. m.', tratamiento: 'trasplante capilar' },
      ctx,
    );
    const guardada = await prisma.appointment.findFirst({
      orderBy: { createdAt: 'desc' },
      include: { service: true },
    });
    grave(
      guardada?.service.name !== 'Trasplante capilar',
      'pedir un trasplante NO agenda un trasplante',
      String(guardada?.service.name),
    );
    ok(
      /valoraci/i.test(guardada?.service.name ?? ''),
      'lo que queda guardado es la valoración',
      String(guardada?.service.name),
    );
    ok(
      /VALORACI[ÓO]N/i.test(r.paraElModelo),
      'y al modelo se le dice que se lo explique a la persona',
      r.paraElModelo.slice(0, 90),
    );
    ok(
      Boolean(r.escalar) && /[Tt]rasplante/.test(r.escalar?.detalle ?? ''),
      'el centro se entera por la bandeja de que viene por un trasplante',
      r.escalar?.detalle ?? 'sin aviso',
    );

    /* Y un tratamiento normal sigue agendándose tal cual. */
    await prisma.appointment.deleteMany({});
    const normal = await h.ejecutar(
      { nombre: 'juan zuleta', fecha, hora: '10:00 a. m.', tratamiento: 'mesoterapia capilar' },
      ctx,
    );
    const otra = await prisma.appointment.findFirst({
      orderBy: { createdAt: 'desc' },
      include: { service: true },
    });
    ok(
      /mesoterapia/i.test(otra?.service.name ?? ''),
      'un tratamiento normal se agenda como siempre',
      `${otra?.service.name} · ${normal.paraElModelo.slice(0, 40)}`,
    );
    ok(!normal.escalar, 'y ese no molesta a nadie en la bandeja');
  }

  console.log('\n═══ 9) Las mismas dos cosas, pero desde el PANEL ═══');
  /*
   * El asistente del panel contestaba, con captura de por medio: «No tengo una
   * herramienta para cancelar citas; deberás hacerlo directamente en la agenda
   * del panel». Era verdad: tenía dos de consulta y las que abren formularios,
   * y ninguna que tocara una cita que ya existe.
   *
   * Lo que cambia respecto al bot es QUIÉN pregunta. En WhatsApp hay que
   * demostrar que la cita es tuya; aquí del otro lado hay una sesión con un
   * rol, así que esa prueba ya está hecha al entrar. Lo que NO se relaja es la
   * confirmación —nada se toca sin un sí— ni elegir paciente a dedo.
   */
  {
    await prisma.appointment.deleteMany({});
    const laCita = await cita(30, 'Valoración', SU_NUMERO, paciente.id);

    const correrPanel = async (
      nombre: string,
      args: Record<string, unknown>,
      pacienteElegido?: string,
      citaElegida?: string,
      /**
       * Lo que tecleó la persona. Desde el arreglo del «sí» del modelo, las
       * herramientas que escriben lo exigen: `confirmado` solo dice que el
       * modelo CREE que se confirmó, y el modelo se lo inventa.
       */
      loQueEscribio = 'cancelame la cita',
    ) => {
      const h = herramientaDelPanel(nombre, 'RECEPCION');
      if (!h) throw new Error(`el panel no tiene «${nombre}»`);
      const validado = h.esquema.safeParse(args);
      if (!validado.success) return { paraElModelo: `ESQUEMA RECHAZÓ: ${validado.error.message}` };
      const ctx = await contextoDe('panel');
      ctx.rol = 'RECEPCION';
      ctx.pacienteElegido = pacienteElegido;
      ctx.citaElegida = citaElegida;
      ctx.loQueEscribio = loQueEscribio;
      return h.ejecutar(validado.data as Record<string, unknown>, ctx);
    };

    /*
     * El día al que se mueven las citas en las pruebas de aquí abajo: el
     * primer día ENTRE SEMANA desde dentro de tres días. Antes era «dentro de
     * tres días» a secas y la prueba fallaba los miércoles: caía en sábado,
     * que no tiene las 3 ni las 4 de la tarde (21/10, GitHub en rojo).
     */
    const enTresDias = new Date(Date.now() + 72 * 60 * 60_000);
    while (enTresDias.getUTCDay() === 0 || enTresDias.getUTCDay() === 6 || festivoDe(enTresDias.toISOString().slice(0, 10))) {
      enTresDias.setTime(enTresDias.getTime() + 24 * 60 * 60_000);
    }
    const fechaNueva = [
      enTresDias.getFullYear(),
      String(enTresDias.getMonth() + 1).padStart(2, '0'),
      String(enTresDias.getDate()).padStart(2, '0'),
    ].join('-');

    ok(
      Boolean(herramientaDelPanel('cancelar_cita', 'RECEPCION')),
      'el panel ya tiene «cancelar_cita»',
    );
    ok(Boolean(herramientaDelPanel('reagendar_cita', 'RECEPCION')), 'y «reagendar_cita»');
    ok(
      Boolean(herramientaDelPanel('cancelar_cita', 'PROFESIONAL')) &&
        Boolean(herramientaDelPanel('cancelar_cita', 'ADMIN')),
      'y las tienen los tres roles, no solo recepción',
    );

    const mirando = await correrPanel('cancelar_cita', { q: 'juan david zuleta' });
    ok(
      /cancela/i.test(mirando.paraElModelo),
      'sin confirmar, solo lee cuál es la cita y pide el sí',
      mirando.paraElModelo.slice(0, 80),
    );
    const sigueViva = await prisma.appointment.findUnique({ where: { id: laCita.id } });
    grave(
      sigueViva?.status === 'PENDIENTE',
      'y NO ha cancelado nada todavía',
      String(sigueViva?.status),
    );

    const hecho = await correrPanel('cancelar_cita', { q: 'juan david zuleta', confirmado: 'si' }, undefined, undefined, 'si, cancelala');
    ok(
      /LISTO/.test(hecho.paraElModelo),
      'con el sí, la cancela de verdad',
      hecho.paraElModelo.slice(0, 60),
    );
    const cancelada = await prisma.appointment.findUnique({ where: { id: laCita.id } });
    grave(
      cancelada?.status === 'CANCELADA',
      'y queda CANCELADA en la base',
      String(cancelada?.status),
    );

    /*
     * EL MODELO NO SE DA PERMISO A SÍ MISMO. En una conversación real el
     * asistente contestó «indícame cuál de las dos citas quieres mover» y movió
     * una en el mismo turno: el «confirmado» lo había puesto él.
     */
    {
      const sinCita = await cita(35, 'Valoración', SU_NUMERO, paciente.id);
      const soloElModelo = await correrPanel(
        'cancelar_cita',
        { q: 'juan david zuleta', confirmado: 'si' },
        undefined,
        undefined,
        'cancela la cita de juan',
      );
      grave(
        /NO lo he hecho/.test(soloElModelo.paraElModelo),
        'un «confirmado» que puso el modelo no cancela nada',
        soloElModelo.paraElModelo.slice(0, 70),
      );
      const viva = await prisma.appointment.findUnique({ where: { id: sinCita.id } });
      grave(viva?.status === 'PENDIENTE', 'la cita sigue en pie', String(viva?.status));

      /* Y un «no» de la persona tampoco vale aunque el modelo insista. */
      const dijoQueNo = await correrPanel(
        'cancelar_cita',
        { q: 'juan david zuleta', confirmado: 'si' },
        undefined,
        undefined,
        'no, dejala asi',
      );
      grave(
        /NO lo he hecho/.test(dijoQueNo.paraElModelo),
        'y un «no» de la persona tampoco',
        dijoQueNo.paraElModelo.slice(0, 60),
      );
      await prisma.appointment.deleteMany({ where: { id: sinCita.id } });
    }

    const deNadie = await correrPanel('cancelar_cita', { q: 'rigoberto inexistente' });
    ok(
      /no hay ninguna ficha/i.test(deNadie.paraElModelo),
      'un nombre que no existe no cancela nada, y se dice',
      deNadie.paraElModelo.slice(0, 60),
    );

    /* Con DOS fichas del mismo nombre: la lista de botones, no un texto. */
    {
      /*
       * La cédula lleva un sufijo al azar: si una corrida anterior se cayó a
       * mitad, la ficha gemela se quedó en la base y una cédula fija haría que
       * la siguiente reventara por clave repetida — un fallo de la prueba que
       * se lee como un fallo del código.
       */
      const gemelo = await prisma.patient.create({
        data: {
          fullName: 'juan david zuleta pantoja',
          documentId: `9${Math.floor(Math.random() * 1_000_000_000)}`,
          phone: '573001112233',
          active: true,
          publicToken: `pt-${Math.random().toString(36).slice(2, 12)}`,
        },
      });
      const suya = await cita(50, 'Valoración', '573001112233', gemelo.id);

      const ambiguo = await correrPanel('cancelar_cita', { q: 'juan david zuleta' });
      const accion = (ambiguo as { accion?: Record<string, unknown> }).accion;
      grave(
        accion?.type === 'elegir_paciente',
        'con dos fichas iguales se devuelve la acción que pinta los botones',
        JSON.stringify(accion),
      );
      ok(accion?.para === 'cancelar_cita', 'y dice para QUÉ se está eligiendo', JSON.stringify(accion));
      ok(
        !/juan david zuleta pantoja;.*juan david zuleta pantoja/i.test(ambiguo.paraElModelo),
        'y al modelo NO se le pide que recite la lista: la pinta el chat',
        ambiguo.paraElModelo.slice(0, 70),
      );

      /*
       * Y señalada la ficha —que es lo que manda el navegador con el id—, se va
       * derecho a SU cita. Aquí es donde estaba el bucle: por el nombre se
       * volvían a encontrar las dos y se volvía a preguntar cuál, sin fin.
       */
      const señalado = await correrPanel(
        'cancelar_cita',
        { q: 'juan david zuleta' },
        gemelo.id,
      );
      ok(
        /cancela/i.test(señalado.paraElModelo) &&
          !(señalado as { accion?: unknown }).accion,
        'con la ficha señalada ya no pregunta: va a su cita',
        señalado.paraElModelo.slice(0, 80),
      );

      const hechoGemelo = await correrPanel(
        'cancelar_cita',
        { q: 'juan david zuleta', confirmado: 'si' },
        gemelo.id,
        undefined,
        'si',
      );
      const laDelGemelo = await prisma.appointment.findUnique({ where: { id: suya.id } });
      grave(
        /LISTO/.test(hechoGemelo.paraElModelo) && laDelGemelo?.status === 'CANCELADA',
        'y cancela la cita DEL QUE SE SEÑALÓ',
        `${laDelGemelo?.status}`,
      );

      /* Un id que no existe no se cuela: se vuelve a preguntar por el nombre. */
      const inventado = await correrPanel('cancelar_cita', { q: 'juan david zuleta' }, 'no-existe');
      ok(
        Boolean((inventado as { accion?: unknown }).accion) ||
          /ficha|cita/i.test(inventado.paraElModelo),
        'un id inventado no rompe nada: se sigue por el nombre',
        inventado.paraElModelo.slice(0, 60),
      );

      await prisma.appointment.deleteMany({ where: { id: suya.id } });
      await prisma.patient.delete({ where: { id: gemelo.id } });
    }

    /* UNA sola ficha, pero con un nombre que no se parece: tampoco vale. */
    {
      await prisma.appointment.deleteMany({});
      const suelta = await cita(28, 'Valoración', SU_NUMERO, paciente.id);

      /*
       * «zuleta» encuentra a «juan david zuleta pantoja» y es la única: antes
       * se iba derecho a su cita. Pero «dav» también encuentra solo a esa, y
       * ahí el parecido es cero — es el caso «Ana» → «Mariana Rosero», que al
       * crear citas ya estaba resuelto y aquí faltaba.
       */
      const flojo = await correrPanel('cancelar_cita', { q: 'dav' });
      const accionFloja = (flojo as { accion?: Record<string, unknown> }).accion;
      grave(
        accionFloja?.type === 'elegir_paciente',
        'con una coincidencia floja se pide confirmar, aunque sea la única',
        JSON.stringify(accionFloja) || flojo.paraElModelo.slice(0, 60),
      );
      const intacta = await prisma.appointment.findUnique({ where: { id: suelta.id } });
      grave(intacta?.status === 'PENDIENTE', 'y no se toca su cita', String(intacta?.status));

      /* Y el nombre bien escrito sigue yendo directo, sin clic de más. */
      const bueno = await correrPanel('cancelar_cita', { q: 'juan david zuleta' });
      ok(
        !(bueno as { accion?: unknown }).accion && /cancela/i.test(bueno.paraElModelo),
        'con el nombre completo va directo, como antes',
        bueno.paraElModelo.slice(0, 70),
      );

      /*
       * Un dedazo al final tampoco molesta, y esta aserción estuvo MAL escrita:
       * solo miraba que no se pidiera confirmar, y pasaba porque no encontraba
       * a nadie —«no hay ninguna ficha»—, que es el fallo contrario. Ahora
       * comprueba lo que de verdad importa: que la ENCUENTRA.
       */
      const dedazo = await correrPanel('cancelar_cita', { q: 'juan david zuleta pantojaa' });
      ok(
        /cancela/i.test(dedazo.paraElModelo) && !(dedazo as { accion?: unknown }).accion,
        'una a de más al final no impide encontrarla, y va directo igual',
        dedazo.paraElModelo.slice(0, 70),
      );
      ok(
        !/no hay ninguna ficha/i.test(dedazo.paraElModelo),
        'y no contesta que no existe alguien que sí está en la base',
        dedazo.paraElModelo.slice(0, 70),
      );

      await prisma.appointment.deleteMany({ where: { id: suelta.id } });
    }

    /* DOS CITAS del mismo paciente: también se señalan, no se teclean. */
    {
      await prisma.appointment.deleteMany({});
      const unaCita = await cita(26, 'Valoración', SU_NUMERO, paciente.id);
      const otraCita = await cita(74, 'Mesoterapia', SU_NUMERO, paciente.id);

      const dudando = await correrPanel('reagendar_cita', {
        q: 'juan david zuleta',
        fecha: fechaNueva,
        hora: '15:00',
      });
      const acc = (dudando as { accion?: Record<string, unknown> }).accion;
      grave(acc?.type === 'elegir_cita', 'con dos citas se devuelven para señalar', JSON.stringify(acc)?.slice(0, 80));
      const opciones = (acc?.opciones ?? []) as Array<{ id: string; texto: string }>;
      ok(opciones.length === 2, 'las dos, con su texto', String(opciones.length));
      ok(
        opciones.every((o) => o.id && /\d/.test(o.texto)),
        'cada una con su identificador y su día escrito',
        JSON.stringify(opciones[0]),
      );
      /*
       * Lo que se comprueba es que las citas NO viajan dentro del texto del
       * modelo: las pinta el chat. La primera versión de esta aserción buscaba
       * la palabra «recita» y fallaba contra la propia instrucción —«sin
       * recitarlas»—, o sea que medía la palabra y no el hecho.
       */
      ok(
        opciones.every((o) => !dudando.paraElModelo.includes(o.texto)),
        'y las citas no van dentro del texto del modelo: las pinta el chat',
        dudando.paraElModelo.slice(0, 80),
      );

      /* Señalada la segunda, se mueve ESA y no la otra. */
      const movidaLa2 = await correrPanel(
        'reagendar_cita',
        { q: 'juan david zuleta', fecha: fechaNueva, hora: '16:00', confirmado: 'si' },
        paciente.id,
        otraCita.id,
        'si, muevela',
      );
      const dos = await prisma.appointment.findUnique({ where: { id: otraCita.id } });
      const una = await prisma.appointment.findUnique({ where: { id: unaCita.id } });
      grave(
        /LISTO/.test(movidaLa2.paraElModelo) &&
          dos?.startsAt.getTime() !== otraCita.startsAt.getTime(),
        'se mueve la cita señalada',
        movidaLa2.paraElModelo.slice(0, 70),
      );
      grave(
        una?.startsAt.getTime() === unaCita.startsAt.getTime(),
        'y la OTRA cita del mismo paciente no se toca',
      );

      /* Y lo mismo al cancelar: se cancela la señalada y solo esa. */
      const cancelada2 = await correrPanel(
        'cancelar_cita',
        { q: 'juan david zuleta', confirmado: 'si' },
        paciente.id,
        unaCita.id,
        'dale',
      );
      const laUna = await prisma.appointment.findUnique({ where: { id: unaCita.id } });
      const laDos = await prisma.appointment.findUnique({ where: { id: otraCita.id } });
      grave(
        /LISTO/.test(cancelada2.paraElModelo) && laUna?.status === 'CANCELADA',
        'cancelar también respeta la señalada',
        String(laUna?.status),
      );
      grave(laDos?.status !== 'CANCELADA', 'y la otra sigue viva', String(laDos?.status));

      await prisma.appointment.deleteMany({});
    }

    /* Mover: la misma pareja de pasos, y la hora nueva comprobada en la base. */
    const paraMover = await cita(40, 'Valoración', SU_NUMERO, paciente.id);

    const previa = await correrPanel('reagendar_cita', {
      q: 'juan david zuleta',
      fecha: fechaNueva,
      hora: '15:00',
    });
    ok(
      /mover[ií]a|pasar[ií]a/i.test(previa.paraElModelo),
      'mover sin confirmar tampoco toca nada',
      previa.paraElModelo.slice(0, 70),
    );
    const sinMover = await prisma.appointment.findUnique({ where: { id: paraMover.id } });
    grave(
      sinMover?.startsAt.getTime() === paraMover.startsAt.getTime(),
      'la hora sigue siendo la de antes',
    );

    const movida = await correrPanel(
      'reagendar_cita',
      { q: 'juan david zuleta', fecha: fechaNueva, hora: '15:00', confirmado: 'si' },
      undefined,
      undefined,
      'si',
    );
    const despues = await prisma.appointment.findUnique({ where: { id: paraMover.id } });
    const dijoListo = /LISTO/.test(movida.paraElModelo);
    ok(
      dijoListo || despues?.startsAt.getTime() === paraMover.startsAt.getTime(),
      'con el sí: o la mueve, o explica por qué no, pero no miente',
      movida.paraElModelo.slice(0, 80),
    );
    if (dijoListo) {
      grave(
        despues?.startsAt.getTime() !== paraMover.startsAt.getTime(),
        'si dijo LISTO, la hora cambió de verdad en la base',
      );
      ok(
        /avisa/i.test(movida.paraElModelo),
        'y se le avisa al paciente, que no está en esta conversación',
        movida.paraElModelo.slice(-60),
      );
    }
  }

  console.log('\n═══ 9-bis) FUGA: las citas de otro, desde otro número ═══');
  /*
   * Encontrado probando el bot de verdad en producción. Desde un número que no
   * es el de la cita, diciendo solo el NOMBRE del paciente, el bot enumeraba
   * sus dos citas con día, hora y tratamiento —datos de salud— y preguntaba
   * cuál cancelar. La regla que lo prohíbe existía, pero estaba escrita DESPUÉS
   * del punto donde se enumeraban: para llegar a ella había que pasar por
   * delante del `return` que ya las había contado.
   *
   * Cancelar seguía protegido. Mirar, no.
   */
  {
    await prisma.appointment.deleteMany({});
    const una = await cita(30, 'Valoración', SU_NUMERO, paciente.id);
    const dos = await cita(60, 'Mesoterapia', SU_NUMERO, paciente.id);

    const fisgon = await correr('cancelar_cita', { nombre: 'juan david zuleta' }, OTRO_NUMERO);
    grave(
      !/valoraci|mesoterapia/i.test(fisgon.paraElModelo),
      'desde otro número NO se enumeran sus tratamientos',
      fisgon.paraElModelo.slice(0, 110),
    );
    grave(
      !/\bdos\b|\b2 citas\b/i.test(fisgon.paraElModelo),
      'ni cuántas citas tiene',
      fisgon.paraElModelo.slice(0, 110),
    );
    ok(
      /c[eé]dula/i.test(fisgon.paraElModelo),
      'se le pide la cédula completa antes de contar nada',
      fisgon.paraElModelo.slice(0, 80),
    );

    /* Con la cédula entera sí, que es el camino legítimo. */
    const conCedula = await correr(
      'cancelar_cita',
      { nombre: 'juan david zuleta', cedula: CEDULA },
      OTRO_NUMERO,
    );
    ok(
      /valoraci|mesoterapia|cu[aá]l/i.test(conCedula.paraElModelo),
      'con la cédula completa sí se le puede decir cuáles son',
      conCedula.paraElModelo.slice(0, 90),
    );

    /* Y desde SU número, sin cédula, también: el teléfono ya lo identifica. */
    const suyo = await correr('cancelar_cita', { nombre: 'juan david zuleta' }, SU_NUMERO);
    ok(
      /valoraci|mesoterapia|cu[aá]l/i.test(suyo.paraElModelo),
      'desde su propio número no hace falta cédula',
      suyo.paraElModelo.slice(0, 90),
    );

    const siguenVivas = await prisma.appointment.count({
      where: { id: { in: [una.id, dos.id] }, status: 'PENDIENTE' },
    });
    grave(siguenVivas === 2, 'y en ninguno de los tres casos se tocó nada', String(siguenVivas));
    await prisma.appointment.deleteMany({});
  }

  console.log('\n═══ 10) El recordatorio y el «sí» que lo confirma ═══');
  /*
   * Lo que el centro quiere: el bot avisa hoy de la cita de mañana, el
   * paciente contesta «sí», y el estado cambia solo. Sin que nadie del
   * mostrador toque nada y sin que el paciente tenga que pulsar un enlace.
   */
  {
    await prisma.appointment.deleteMany({});
    const manana = await cita(20, 'Valoración', SU_NUMERO, paciente.id);

    /* Sin recordatorio mandado, un «sí» no significa nada. */
    const sinAviso = await citaQueEsperaConfirmacion(SU_NUMERO);
    ok(sinAviso === null, 'antes del recordatorio no hay ninguna cita esperando un sí');

    await prisma.appointment.update({
      where: { id: manana.id },
      data: { whatsappReminderSentAt: new Date() },
    });

    const esperando = await citaQueEsperaConfirmacion(SU_NUMERO);
    grave(esperando?.id === manana.id, 'mandado el recordatorio, la cita queda esperando el sí');
    ok(
      /valoraci/i.test(esperando?.servicio ?? ''),
      'con su tratamiento, para que el bot sepa de qué habla',
      esperando?.servicio,
    );

    /*
     * Y esto es lo que arregla el caso difícil: el que contesta seis horas
     * después, cuando el recordatorio ya se cayó de la ventana del historial.
     * El dato sale de la base, así que da igual la hora.
     */
    const r = await correr('confirmar_cita', {}, SU_NUMERO);
    ok(/LISTO/.test(r.paraElModelo), 'un «sí» desde su número confirma sin pedir nada más', r.paraElModelo.slice(0, 70));
    const confirmada = await prisma.appointment.findUnique({ where: { id: manana.id } });
    grave(confirmada?.status === 'CONFIRMADA', 'y la cita queda CONFIRMADA en la base', String(confirmada?.status));

    /* Ya confirmada, no se vuelve a confirmar ni se finge que se hizo algo. */
    const otraVez = await correr('confirmar_cita', {}, SU_NUMERO);
    ok(
      /YA estaba confirmada/i.test(otraVez.paraElModelo),
      'si escribe «sí» otra vez, se le dice que ya estaba, sin inventar',
      otraVez.paraElModelo.slice(0, 60),
    );
    const yaNoEspera = await citaQueEsperaConfirmacion(SU_NUMERO);
    ok(yaNoEspera === null, 'y deja de contar como pendiente de confirmar');

    /* Desde OTRO número, sin cédula, no se confirma la cita de nadie. */
    await prisma.appointment.update({
      where: { id: manana.id },
      data: { status: 'PENDIENTE' },
    });
    const ajeno = await correr('confirmar_cita', { nombre: 'juan david zuleta' }, OTRO_NUMERO);
    const intacta = await prisma.appointment.findUnique({ where: { id: manana.id } });
    grave(
      intacta?.status === 'PENDIENTE',
      'desde otro número no se confirma la cita ajena',
      `${intacta?.status} · ${ajeno.paraElModelo.slice(0, 50)}`,
    );

    await prisma.appointment.deleteMany({});
  }

  console.log('\n═══ 11) Dos citas: el «sí» es a la del ÚLTIMO aviso ═══');
  {
    // Caso real del 10/10: citas a nombres distintos, recordatorio de la del 26,
    // «sí iré», y el bot confirmaba la de ese día porque buscaba por el nombre.
    await prisma.appointment.deleteMany({});
    await prisma.whatsappMessage.deleteMany({ where: { fromPhone: SU_NUMERO } });
    const hoy = await cita(3, 'Valoraci', SU_NUMERO);
    await prisma.appointment.update({ where: { id: hoy.id }, data: { contactName: 'Deimar prueba' } });
    /* 16 días… o los que hagan falta para no caer en domingo ni en festivo (el 10/12 caía en Navidad). */
    let dias16 = 16;
    /* El día en la hora de la clínica (UTC−5), no en la del proceso. */
    const diaEnPasto = (d: number) => new Date(Date.now() + d * 86_400_000 - 5 * 3_600_000).toISOString().slice(0, 10);
    while (new Date(`${diaEnPasto(dias16)}T12:00:00Z`).getUTCDay() === 0 || festivoDe(diaEnPasto(dias16))) dias16 += 1;
    const del26 = await cita(dias16 * 24, 'Valoraci', SU_NUMERO);
    await prisma.appointment.update({ where: { id: del26.id }, data: { contactName: 'Prueba D' } });
    await prisma.whatsappMessage.create({
      data: {
        wamid: `wamid.aviso.${Date.now()}`, fromPhone: SU_NUMERO, fromUserId: null, toPhoneId: '1',
        kind: 'recordatorio', body: null, replyText: 'Recordatorio de la del 26', sentAt: new Date(),
        handledAt: new Date(), needsHuman: false, appointmentId: del26.id, raw: {},
      },
    });

    const espera = await citaQueEsperaConfirmacion(SU_NUMERO, SU_NUMERO);
    grave(espera?.id === del26.id, 'la que espera el «sí» es la del último aviso, no la más próxima', espera?.nombreDeLaCita);

    const h = herramientaLlamada('confirmar_cita')!;
    const ctx = await contextoDe('whatsapp', SU_NUMERO, 'Deimar');
    ctx.claveDeLaConversacion = SU_NUMERO;
    const r = await h.ejecutar({ nombre: 'Deimar' }, ctx);
    const a = await prisma.appointment.findUnique({ where: { id: hoy.id } });
    const b = await prisma.appointment.findUnique({ where: { id: del26.id } });
    grave(b?.status === 'CONFIRMADA' && a?.status === 'PENDIENTE', 'aunque el modelo mande el nombre, confirma la del aviso', `${a?.status}/${b?.status} · ${r.paraElModelo.slice(0, 60)}`);

    const otra = await h.ejecutar({ nombre: 'Deimar' }, ctx);
    ok(/YA estaba confirmada/.test(otra.paraElModelo), 'un segundo «sí» dice que ESA ya estaba, con su fecha', otra.paraElModelo.slice(0, 90));

    await prisma.whatsappMessage.deleteMany({ where: { fromPhone: SU_NUMERO } });
    await prisma.appointment.deleteMany({});
  }

  console.log('\n═══ 12) Caso Gimecia (13/10): cancelar sin nombre y volver a agendar lo mismo ═══');
  {
    await prisma.appointment.deleteMany({});
    await prisma.whatsappMessage.deleteMany({ where: { fromPhone: SU_NUMERO } });
    await prisma.service.deleteMany({ where: { slug: 'control-de-trasplante' } });
    const control = await prisma.service.create({
      data: {
        slug: 'control-de-trasplante', name: 'Control de trasplante', shortDesc: 'Revisión',
        description: 'Control después del trasplante.', durationMin: 20, category: 'Capilar',
        active: true, published: false, sortOrder: 6,
      },
    });
    ok(!esSoloValoracion('Control de trasplante'), 'un CONTROL de trasplante sí se agenda por el chat');
    ok(esSoloValoracion('Trasplante capilar'), 'la cirugía sigue sin agendarse por el chat');

    const deHoy = await cita(2, 'Control de trasplante', SU_NUMERO, paciente.id);

    // «no voy a poder asistir», desde el número de la cita: sin preguntar el nombre.
    const mirada = await correr('cancelar_cita', {}, SU_NUMERO);
    ok(/La cita es:.*Control de trasplante/.test(mirada.paraElModelo), 'sin nombre, desde su número, la encuentra', mirada.paraElModelo.slice(0, 90));
    ok(!/a nombre de qui[eé]n/i.test(mirada.paraElModelo), 'y no manda a preguntar a nombre de quién está');

    const hecho = await correr('cancelar_cita', { confirmado: 'si' }, SU_NUMERO);
    const fila = await prisma.appointment.findUnique({ where: { id: deHoy.id } });
    grave(fila?.status === 'CANCELADA' && /LISTO/.test(hecho.paraElModelo), 'con el sí queda cancelada', `${fila?.status} · ${hecho.paraElModelo.slice(0, 60)}`);

    // Lo que pasó: el modelo la volvió a buscar en el mismo mensaje.
    for (const args of [{ confirmado: 'si' }, { nombre: 'juan zuleta', confirmado: 'si' }]) {
      const otra = await correr('cancelar_cita', args, SU_NUMERO);
      grave(
        /^Esa cita YA QUEDÓ CANCELADA/.test(otra.paraElModelo),
        `buscarla otra vez (${args.nombre ? 'con' : 'sin'} nombre) dice que YA quedó cancelada, no que no aparece`,
        otra.paraElModelo.slice(0, 80),
      );
    }

    // «agéndemela para el 11 de noviembre como quedamos con la doctora»: sin nombrar el tratamiento.
    const dia = new Date(Date.now() + 9 * 24 * 60 * 60_000);
    const claveDe = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    // Ni fin de semana ni festivo (5/11: nueve días después caía el 16 de noviembre).
    while (dia.getDay() === 0 || dia.getDay() === 6 || festivoDe(claveDelDia(dia))) dia.setDate(dia.getDate() + 1);
    const fecha = claveDe(dia);
    const h = herramientaLlamada('agendar')!;
    const ctx = await contextoDe('whatsapp', SU_NUMERO, 'Juan');
    ctx.todoLoQueDijo = ['Buenas tardes, no voy a poder asistir a la cita', 'Si deseo cancelarla', 'Me podría agendar la cita para el 11 de noviembre como habíamos quedado con la doctora'];
    ctx.loQueDijoLaPersona = [...ctx.todoLoQueDijo].reverse();
    for (const tratamiento of [undefined, 'Control de trasplante']) {
      await prisma.appointment.deleteMany({ where: { status: { not: 'CANCELADA' } } });
      const args: Record<string, unknown> = { nombre: 'juan david zuleta pantoja', cedula: CEDULA, fecha, hora: '9:00 a. m.' };
      if (tratamiento) args.tratamiento = tratamiento;
      const validado = h.esquema.safeParse(args);
      const r = validado.success ? await h.ejecutar(validado.data as Record<string, unknown>, ctx) : { paraElModelo: 'ESQUEMA' };
      const nueva = r.cita ? await prisma.appointment.findUnique({ where: { id: r.cita.id }, include: { service: true } }) : null;
      grave(
        nueva?.serviceId === control.id,
        `la nueva es del MISMO tratamiento que la cancelada (${tratamiento ? 'el modelo lo nombra' : 'nadie lo nombra'})`,
        `${nueva?.service.name ?? 'sin cita'} · ${r.paraElModelo.slice(0, 80)}`,
      );
    }

    // Si la persona pide OTRA cosa, manda lo que pidió.
    await prisma.appointment.deleteMany({ where: { status: { not: 'CANCELADA' } } });
    ctx.todoLoQueDijo = ['no voy a poder', 'cancélela', 'mejor agéndeme una mesoterapia'];
    ctx.loQueDijoLaPersona = [...ctx.todoLoQueDijo].reverse();
    const meso = await h.ejecutar({ nombre: 'juan david zuleta pantoja', cedula: CEDULA, fecha, hora: '10:00 a. m.' }, ctx);
    const filaMeso = meso.cita ? await prisma.appointment.findUnique({ where: { id: meso.cita.id }, include: { service: true } }) : null;
    ok(/mesoterapia/i.test(filaMeso?.service.name ?? ''), 'si nombra otro tratamiento, se agenda ese', `${filaMeso?.service.name} · ${meso.paraElModelo.slice(0, 60)}`);

    await prisma.appointment.deleteMany({});
    await prisma.service.delete({ where: { id: control.id } });
  }

  console.log(`\n${malos === 0 ? 'TODO BIEN' : `${malos} FALLOS`}`);
  for (const f of fallos) console.log('  · ' + f);
  await prisma.$disconnect();
  process.exit(malos === 0 ? 0 : 1);
}

void main();
