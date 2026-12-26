import { AppointmentStatus } from '@prisma/client';
import { fechaEnPalabras, horaEnPalabras } from '@/lib/mensajesCita';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { toZonedDateKey } from '../lib/datetime';
import * as inventario from '../modules/inventario/inventario.service';
import { dondeCitaDe, medicoDelUsuario } from '../modules/medicos/medicos.service';
import { paraReenganchar } from '../modules/appointments/reenganche.service';

/**
 * Lo que hay que mirar hoy, y qué parte de eso ya se vio.
 *
 * ── Por qué esto no se resuelve con un «leído» y ya ──────────────────────
 *
 * Estos avisos no son mensajes: son ESTADOS. «60 productos están en el mínimo»
 * no pasa una vez, es verdad todos los días hasta que alguien compre. Un
 * contador que nunca baja se vuelve parte del decorado en una semana, y el día
 * que de verdad importe nadie lo va a mirar.
 *
 * Pero marcarlo como leído a secas tampoco sirve: escondería el aviso mientras
 * sigue siendo cierto, y el producto número 61 que caiga al mínimo entraría en
 * silencio.
 *
 * Así que lo que se guarda no es «leí el aviso», es QUÉ se vio: la lista de
 * productos concretos que estaban en cada situación. El contador solo cuenta lo
 * que no está en esa lista. Si mañana cae otro producto, aparece él solo. Si uno
 * se repone y sale de la lista, no se avisa de nada — es una buena noticia y no
 * necesita interrumpir.
 *
 * Se guarda por usuario, en `settings`, porque cada quien mira su campana. No
 * hace falta una tabla para esto: es una lista corta de texto por persona.
 *
 * ── Por qué aquí también viven los avisos de citas ───────────────────────
 *
 * Esto empezó siendo solo del inventario. Las citas se avisaban por otro
 * camino: cada reserva, cada confirmación y cada cancelación mandaba un
 * WhatsApp al número del propio centro. Ese camino no podía funcionar —Meta
 * solo deja mandar texto libre dentro de las 24 h desde que ESE número te
 * escribió, y el del centro casi nunca le escribe al bot— y además fallaba en
 * silencio: el envío iba con `.catch()` y la reserva seguía adelante como si
 * nada. Mientras la Cloud API no estuvo configurada de verdad no se notó;
 * cuando lo estuvo, empezaron a perderse reservas sin que nadie se enterara.
 *
 * Así que la agenda se mira donde ya se miraba todo lo demás: en la campana.
 * Un aviso del panel no depende de ninguna ventana de 24 h, no se lo puede
 * rechazar Meta, y además es un ESTADO —«hay tres citas sin confirmar»— que es
 * exactamente lo que el mecanismo de arriba sabe contar. Un WhatsApp, en
 * cambio, era un evento: si se perdía, se perdía para siempre.
 */

export type Gravedad = 'alta' | 'media';

/**
 * A partir de cuántas horas de margen una cita sin confirmar deja de ser
 * urgente.
 *
 * Son dos avisos y no uno porque no se trabajan igual. Una cita sin confirmar
 * que es mañana hay que perseguirla HOY: si nadie llama, o la silla se queda
 * vacía o aparece alguien que no estaba contado. Una de dentro de tres semanas
 * no necesita a nadie ahora mismo; se confirma cuando toque. Juntarlas en un
 * solo aviso hacía que el número de la campana no dijera nada: «12 sin
 * confirmar» con once de ellas en noviembre se aprende a ignorar, y la de
 * mañana se va enterrada ahí dentro.
 *
 * 48 h y no 24 porque confirmar depende de que el paciente conteste, y entre
 * que se le escribe y responde se pasa un día entero sin esfuerzo. Con 24 h el
 * aviso aparecía justo cuando ya no quedaba margen para hacer nada.
 */
const HORAS_INMINENTE = 48;

/**
 * Cuánto tiempo sigue siendo noticia una cancelación.
 *
 * Una cita cancelada deja un hueco en la agenda, y un hueco solo sirve si
 * alguien se entera mientras todavía se puede llamar a quien está esperando
 * turno. Pasados dos días ya no es un hueco aprovechable: es historia, y
 * dejarla en la campana solo sube un contador que nadie puede bajar haciendo
 * nada.
 */
const HORAS_CANCELACION = 48;

const HORA_EN_MS = 60 * 60 * 1000;

/**
 * «hoy 3:00 pm», «mañana 10:30 am», «mié 22 de octubre 9:00 am».
 *
 * La campana se lee de reojo entre pacientes, así que lo que importa es si es
 * HOY. Con la fecha completa —«miércoles, 8 de octubre de 2026, 3:00 p. m.»—
 * hay que pararse a comparar con el calendario para saber si corre prisa, y
 * tres avisos así no caben en el panel. El día de la semana se conserva para
 * las que están lejos: es como se habla de la agenda («el jueves»).
 *
 * Los días se comparan por su clave en la zona de la clínica, no restando
 * milisegundos: el servidor corre en UTC y a las 8 de la noche de Pasto «hoy»
 * ya es mañana en UTC, así que una cita de esta tarde habría salido anunciada
 * como de mañana.
 */
function cuandoCorto(fecha: Date, ahora: Date): string {
  const zona = env.CLINIC_TIMEZONE;
  const hora = horaEnPalabras(fecha, zona);
  const dia = toZonedDateKey(fecha, zona);

  if (dia === toZonedDateKey(ahora, zona)) return `hoy ${hora}`;
  if (dia === toZonedDateKey(new Date(ahora.getTime() + 24 * HORA_EN_MS), zona)) {
    return `mañana ${hora}`;
  }

  // «mié 22 de octubre a las 9:00 am» → «mié 22 de octubre 9:00 am». El «a las»
  // sobra cuando esto va dentro de una lista separada por comas.
  const [fechaSola] = fechaEnPalabras(fecha, zona).split(' a las ');
  return `${fechaSola} ${hora}`;
}

export interface Aviso {
  id: string;
  gravedad: Gravedad;
  titulo: string;
  detalle: string;
  /** Dónde se arregla. */
  href: string;
  /**
   * Una clave por cosa concreta: `agotado:prod_x`. Es lo que se marca como
   * visto, y lo que permite distinguir «esto ya lo sabía» de «esto es nuevo».
   */
  claves: string[];
  /** Cuántas de esas claves no se habían visto antes. */
  nuevos: number;
}

export interface Avisos {
  items: Aviso[];
  /** El número de la campana: solo lo que no se ha visto. */
  sinLeer: number;
  /** Si hay algo que mirar aunque ya se haya visto. */
  total: number;
}

/** Dónde se guarda lo que vio cada persona. */
const clave = (usuarioId: string) => `avisos_vistos:${usuarioId}`;

async function loQueYaVio(usuarioId: string): Promise<Set<string>> {
  const fila = await prisma.setting.findUnique({ where: { key: clave(usuarioId) } });
  if (!fila?.value) return new Set();
  try {
    const lista = JSON.parse(fila.value) as unknown;
    return new Set(Array.isArray(lista) ? lista.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    // Un valor corrupto no puede tumbar la campana: se trata como «no vio nada».
    return new Set();
  }
}

/**
 * «Minoxidil, Shampoo y 3 más». Sin el corte, un aviso con sesenta productos
 * ocupa la campana entera y no se lee ninguno.
 */
function nombres(lista: string[], tope = 3): string {
  if (lista.length <= tope) return lista.join(', ');
  return `${lista.slice(0, tope).join(', ')} y ${lista.length - tope} más`;
}

export async function avisosDe(usuarioId: string): Promise<Avisos> {
  const ahora = new Date();
  const limiteInminente = new Date(ahora.getTime() + HORAS_INMINENTE * HORA_EN_MS);
  const desdeCancelacion = new Date(ahora.getTime() - HORAS_CANCELACION * HORA_EN_MS);

  /* El usuario que es un médico solo recibe avisos de sus citas. */
  const suyas = await dondeCitaDe(await medicoDelUsuario(usuarioId));

  const [productos, lotes, sinConfirmar, canceladas, porReenganchar, vistos] = await Promise.all([
    inventario.listarInventario(),
    inventario.lotesPorVencer(),
    /*
     * Solo las que están POR VENIR.
     *
     * Una cita pendiente que ya pasó no se puede confirmar: o vino la persona y
     * alguien tiene que cerrarla en el panel, o no vino y es una falta. Las dos
     * cosas se arreglan en la pantalla de citas, no desde la campana, y
     * meterlas aquí era garantizar que el contador subiera para siempre —las
     * pendientes viejas no se van solas— hasta volver la campana muda.
     *
     * Entran todas las fuentes a propósito, también las del bot de WhatsApp:
     * esas nacen siempre PENDIENTE y son justo las que nadie del centro ha
     * visto todavía.
     *
     * El tope de 50 es el mismo que usan los lotes por vencer, y por la misma
     * razón: esto se consulta cada cinco minutos desde todas las pantallas del
     * panel. Si alguna vez hubiera más de cincuenta citas sin confirmar, el
     * problema ya no lo arregla un número en una campana.
     */
    prisma.appointment.findMany({
      where: { ...suyas, status: AppointmentStatus.PENDIENTE, startsAt: { gte: ahora } },
      select: { id: true, contactName: true, startsAt: true },
      orderBy: { startsAt: 'asc' },
      take: 50,
    }),
    /*
     * Canceladas por `updatedAt` y no por `createdAt`: lo que es noticia no es
     * cuándo se reservó la cita, es cuándo se cayó. Una reservada hace dos
     * meses y cancelada esta mañana es exactamente el hueco que hay que
     * aprovechar hoy.
     */
    prisma.appointment.findMany({
      where: { ...suyas, status: AppointmentStatus.CANCELADA, updatedAt: { gte: desdeCancelacion } },
      select: { id: true, contactName: true, startsAt: true },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    }),
    /*
     * La MISMA consulta que usa la tarea que manda el WhatsApp y la misma que
     * usa la pantalla. Tres sitios preguntando lo mismo por su cuenta es como
     * se llega a una campana que dice «3» y una lista con 5 dentro.
     */
    paraReenganchar(ahora, suyas),
    loQueYaVio(usuarioId),
  ]);

  const items: Aviso[] = [];

  /**
   * Arma un aviso a partir de una lista de cosas, o no lo arma si está vacía.
   *
   * `href` es un parámetro desde que hay avisos que no son del inventario: antes
   * estaba escrito dentro y un aviso de citas habría llevado al almacén.
   */
  function agregar(
    id: string,
    gravedad: Gravedad,
    prefijo: string,
    titulo: (cuantos: number) => string,
    cosas: Array<{ id: string; texto: string }>,
    href: string,
    tope = 3,
  ) {
    if (cosas.length === 0) return;
    const claves = cosas.map((c) => `${prefijo}:${c.id}`);
    items.push({
      id,
      gravedad,
      titulo: titulo(cosas.length),
      detalle: nombres(cosas.map((c) => c.texto), tope),
      href,
      claves,
      nuevos: claves.filter((c) => !vistos.has(c)).length,
    });
  }

  /**
   * El orden es el de la urgencia real, no el de la tabla. Lo que ya no está es
   * lo primero: es lo único que frena una atención hoy.
   */
  agregar(
    'inventario-agotados',
    'alta',
    'agotado',
    (n) => (n === 1 ? 'Un producto se agotó' : `${n} productos se agotaron`),
    productos.filter((p) => p.stock === 0).map((p) => ({ id: p.id, texto: p.name })),
    '/admin/inventario',
  );

  agregar(
    'inventario-vencidos',
    'alta',
    'vencido',
    (n) => (n === 1 ? 'Un producto está vencido' : `${n} productos están vencidos`),
    productos.filter((p) => p.vencido).map((p) => ({ id: p.id, texto: p.name })),
    '/admin/inventario',
  );

  /**
   * Las citas van aquí, entre las dos urgencias del inventario y lo que se mira
   * sin correr.
   *
   * ── La gravedad ───────────────────────────────────────────────────────────
   *
   * `alta` (roja) solo para las de las próximas 48 h. El criterio de la campana
   * es «¿esto frena o rompe una atención de hoy?», y una cita sin confirmar que
   * es mañana lo rompe de las dos maneras posibles: si el paciente no venía, se
   * pierde la hora; si venía y nadie lo contó, se le junta con otro.
   *
   * `media` (ámbar) para las que están más lejos y para las cancelaciones. Las
   * lejanas se confirman cuando toque. Una cancelación es una OPORTUNIDAD, no
   * un problema: deja un hueco que se puede ofrecer a quien está esperando
   * turno. Ponerla en rojo sería mentir sobre lo que hay que hacer, y el rojo
   * solo sirve mientras signifique siempre lo mismo.
   *
   * ── Las dos claves distintas ──────────────────────────────────────────────
   *
   * `cita-ya:` y `cita-pendiente:` son prefijos DISTINTOS para la misma cita a
   * propósito. Con un único prefijo, una cita vista hace tres semanas en el
   * aviso tranquilo seguía contando como vista cuando se metía en las 48 h, y
   * la campana no volvía a decir nada justo el día que había que llamar. Al
   * cambiar de prefijo, el cruce de la frontera genera una clave nueva y cuenta
   * como aviso nuevo, que es lo que uno espera: lo que cambió no es la cita, es
   * que ahora corre prisa.
   *
   * El tope de la lista baja a 2 porque cada línea lleva nombre y fecha; con
   * tres, el detalle ocupa el panel entero y no se lee ninguno.
   */
  agregar(
    'citas-sin-confirmar-ya',
    'alta',
    'cita-ya',
    (n) =>
      n === 1
        ? 'Una cita de las próximas 48 h sigue sin confirmar'
        : `${n} citas de las próximas 48 h siguen sin confirmar`,
    sinConfirmar
      .filter((c) => c.startsAt <= limiteInminente)
      .map((c) => ({ id: c.id, texto: `${c.contactName} · ${cuandoCorto(c.startsAt, ahora)}` })),
    '/admin/citas?estado=PENDIENTE',
    2,
  );

  agregar(
    'citas-sin-confirmar',
    'media',
    'cita-pendiente',
    (n) => (n === 1 ? 'Una cita más adelante sin confirmar' : `${n} citas más adelante sin confirmar`),
    sinConfirmar
      .filter((c) => c.startsAt > limiteInminente)
      .map((c) => ({ id: c.id, texto: `${c.contactName} · ${cuandoCorto(c.startsAt, ahora)}` })),
    '/admin/citas?estado=PENDIENTE',
    2,
  );

  /*
   * El enlace de las canceladas lleva `periodo=todas`: la pantalla de citas
   * arranca en «Próximas» y una cita que se canceló esta mañana podía ser de
   * ayer, así que con el tramo por defecto el aviso llevaba a una lista donde
   * no estaba lo que decía el aviso.
   */
  agregar(
    'citas-canceladas',
    'media',
    'cita-cancelada',
    (n) =>
      n === 1
        ? 'Una cita se canceló: hay un hueco en la agenda'
        : `${n} citas se cancelaron: hay huecos en la agenda`,
    canceladas.map((c) => ({
      id: c.id,
      texto: `${c.contactName} · era ${cuandoCorto(c.startsAt, ahora)}`,
    })),
    '/admin/citas?estado=CANCELADA&periodo=todas',
    2,
  );

  /*
   * LOS QUE CANCELARON Y NO HAN VUELTO, que es el aviso de arriba una semana
   * después y visto al revés.
   *
   * La cancelación de esta mañana es un hueco que llenar hoy —eso es el aviso
   * anterior—. Esta es la otra mitad y la que nadie miraba: a la semana, quien
   * canceló y no volvió a agendar es un paciente perdido, con su tratamiento
   * apuntado en una fila que ya no sale en ninguna pantalla.
   *
   * En ámbar y no en rojo por lo mismo que las cancelaciones: no frena ninguna
   * atención de hoy. Y va aquí abajo, después de las citas y antes del
   * inventario, porque es trabajo de llamar por teléfono, no de apagar fuegos.
   *
   * Cuando la plantilla de Meta esté aprobada esto se vaciará casi siempre
   * solo, porque el mensaje habrá salido sin que nadie haga nada. Sigue
   * valiendo: lo que quede es a quien no se le pudo mandar.
   */
  agregar(
    'citas-reenganche',
    'media',
    'reenganche',
    (n) =>
      n === 1
        ? 'Un paciente canceló y no ha vuelto a agendar'
        : `${n} pacientes cancelaron y no han vuelto a agendar`,
    porReenganchar.map((c) => ({
      id: c.citaId,
      texto: `${c.nombre} · ${c.tratamiento}`,
    })),
    '/admin/citas/reenganche',
    2,
  );

  agregar(
    'inventario-bajos',
    'media',
    'bajo',
    (n) => (n === 1 ? 'Un producto está en el mínimo' : `${n} productos están en el mínimo`),
    productos
      .filter((p) => p.bajo && p.stock > 0)
      .map((p) => ({ id: p.id, texto: `${p.name} (${p.stock})` })),
    '/admin/inventario',
  );

  agregar(
    'inventario-por-vencer',
    'media',
    'porvencer',
    (n) => (n === 1 ? 'Un lote vence pronto' : `${n} lotes vencen pronto`),
    lotes.map((l) => ({ id: l.id, texto: l.product.name })),
    '/admin/inventario',
  );

  agregar(
    'inventario-negativos',
    'media',
    'negativo',
    (n) =>
      n === 1 ? 'Un producto quedó en negativo' : `${n} productos quedaron en negativo`,
    productos.filter((p) => p.stock < 0).map((p) => ({ id: p.id, texto: `${p.name} (${p.stock})` })),
    '/admin/inventario',
  );

  /**
   * Se olvida lo que ya no está pasando.
   *
   * Sin esto, un producto que se agota, se repone y se vuelve a agotar NO
   * avisaba la segunda vez: su clave seguía guardada de la primera. Y era el
   * caso normal —los productos se acaban y se compran todo el tiempo—, así que
   * la campana se iba quedando muda sola.
   *
   * Al limpiar, cuando el producto vuelve a caer su clave ya no está en la
   * lista y cuenta como nuevo, que es lo que uno espera. Solo se escribe si de
   * verdad sobraba algo: esto se consulta cada cinco minutos y no tiene sentido
   * tocar la base para guardar lo mismo.
   */
  const presentes = new Set(items.flatMap((aviso) => aviso.claves));
  if ([...vistos].some((c) => !presentes.has(c))) {
    const limpio = [...vistos].filter((c) => presentes.has(c));
    await prisma.setting.upsert({
      where: { key: clave(usuarioId) },
      create: { key: clave(usuarioId), value: JSON.stringify(limpio) },
      update: { value: JSON.stringify(limpio) },
    });
  }

  return {
    items,
    sinLeer: items.reduce((suma, aviso) => suma + aviso.nuevos, 0),
    total: items.reduce((suma, aviso) => suma + aviso.claves.length, 0),
  };
}

/**
 * Marca como visto. Sin `claves`, marca todo lo que hay ahora mismo.
 *
 * Lo que se guarda es EXACTAMENTE lo que está pasando hoy, no lo de antes más
 * lo de hoy: así la lista no crece para siempre y un producto que se agotó,
 * se repuso y se vuelve a agotar avisa otra vez, que es lo correcto.
 */
export async function marcarVistos(usuarioId: string, claves?: string[]): Promise<Avisos> {
  const actuales = await avisosDe(usuarioId);
  const todas = actuales.items.flatMap((aviso) => aviso.claves);

  const aGuardar = claves?.length
    ? // Marcar solo un aviso: se conserva lo que ya estaba visto de los demás,
      // limitado a lo que sigue existiendo hoy.
      [...new Set([...(await loQueYaVio(usuarioId)), ...claves])].filter((c) => todas.includes(c))
    : todas;

  await prisma.setting.upsert({
    where: { key: clave(usuarioId) },
    create: { key: clave(usuarioId), value: JSON.stringify(aGuardar) },
    update: { value: JSON.stringify(aGuardar) },
  });

  return avisosDe(usuarioId);
}
