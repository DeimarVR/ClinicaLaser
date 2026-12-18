/**
 * De quién es la cita que se agenda desde una conversación de WhatsApp.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * EL FALLO QUE ESTE ARCHIVO VIENE A CERRAR, tal como pasó en producción.
 *
 * Recepción abrió una conversación, pulsó «Escribir la confirmación», eligió
 * tratamiento, día y hora, dejó marcada «Agendar esta cita al enviar» y mandó.
 * El mensaje salió y la cita quedó en la agenda… a nombre de «Deimar», que es
 * el NOMBRE DEL PERFIL DE WHATSAPP, y sin enlace a ninguna ficha: en
 * `/admin/citas` era la única fila sin «Ver ficha», mientras el paciente de
 * verdad —«juan david moncayo muñoz»— ya existía en el sistema desde antes.
 *
 * La causa de raíz no era un campo mal validado: era una confusión de dos cosas
 * distintas. El diálogo de «Completar el mensaje» enseñaba un campo por cada
 * HUECO que tuviera el texto —`[NOMBRE DEL PACIENTE]`, `[TRATAMIENTO]`,
 * `[DÍA Y HORA DE LA CITA]`— y el mensaje de confirmación empieza con
 * «Estimada/o paciente», sin nombre. Sin hueco de nombre no había campo de
 * nombre, y sin campo de nombre no había buscador de pacientes: el
 * `contactName` de la cita se rellenaba solo, en silencio, con el nombre del
 * perfil.
 *
 * LA SEPARACIÓN QUE ARREGLA ESO, y que es la única idea de este archivo:
 *
 *   · los HUECOS son del MENSAJE. Qué texto entra en cada uno lo decide
 *     `rellenoDeHuecos.ts`, y depende solo de lo que diga la plantilla.
 *
 *   · el PACIENTE es de la CITA. Una cita necesita de quién es diga lo que diga
 *     el texto que se va a mandar, porque lo que se crea es una fila en la
 *     agenda de la doctora y esa fila se busca por persona.
 *
 * Así que cuando se va a agendar se pide paciente SIEMPRE, y el nombre del
 * perfil de WhatsApp baja de categoría: de valor por omisión invisible a
 * sugerencia que hay que aceptar de un clic.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * POR QUÉ ESTO ES UN ARCHIVO APARTE Y NO ESTÁ DENTRO DEL DIÁLOGO.
 *
 * Por lo mismo que `rellenoDeHuecos.ts`: aquí vive lo que se puede decidir sin
 * pintar nada —qué nombre va a quedar guardado, qué falta para poder agendar,
 * qué dice la pregunta de antes de crear— y eso es exactamente lo que hay que
 * poder probar. Un diálogo de React no se prueba en el banco de pruebas de este
 * proyecto; estas funciones sí, y son las que deciden qué acaba en la base.
 */

import { formatDateTime, formatPhone, telefonoComoSeGuarda } from '@/lib/format';
import type { DatosDelRelleno } from '@/lib/rellenoDeHuecos';

/** Cuántos dígitos exige el servidor para aceptar un teléfono de cita. */
const MINIMO_DE_DIGITOS = 7;

/**
 * La ficha que devuelve el buscador de pacientes.
 *
 * Es el trozo de `/api/patients` que de verdad se usa aquí, no la ficha entera:
 * el id para enlazar, el nombre para escribir y el teléfono para rellenar. La
 * cédula va porque es lo que distingue dos pacientes que se llaman igual, y en
 * este centro hay varios.
 */
export interface PacienteDeLaFicha {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
}

/** Los datos de la cita, tal como los pide el `POST` de la conversación. */
export interface CitaParaAgendar {
  serviceId: string;
  contactName: string;
  contactPhone: string;
  fecha: string;
  hora: string;
  /** La ficha del paciente, cuando se eligió una del buscador. */
  patientId?: string;
}

/**
 * Lo mismo, pero escrito para que lo lea una persona.
 *
 * Va aparte de `CitaParaAgendar` porque ese objeto viaja TAL CUAL en el cuerpo
 * del `POST` y lo valida un esquema del servidor: meterle el nombre del
 * tratamiento —que el servidor ya sabe por el `serviceId`— sería mandar un dato
 * que nadie lee y que puede contradecir al que manda. Aquí vive solo lo que hay
 * que ENSEÑAR en la pregunta de «¿la agendamos?», que es la única oportunidad de
 * ver qué se va a crear.
 */
export interface ResumenDeLaCita {
  paciente: string;
  tratamiento: string;
  /** El instante que calculó el servidor, para formatearlo donde se enseñe. */
  cuando: string;
  /**
   * Si la cita va a quedar ligada a una ficha de paciente.
   *
   * Se guarda en el resumen y no se deduce de `envio.patientId` porque es lo
   * que hay que DECIR en voz alta: una cita sin ficha es exactamente la que
   * salió mal en producción, y en `/admin/citas` se reconoce porque es la única
   * fila sin «Ver ficha». Dicho antes de crearla, se puede arreglar en el
   * momento; descubierto después, hay que corregir la cita a mano.
   */
  conFicha: boolean;
}

export interface RellenoElegido {
  /** Con qué se sustituye cada hueco del texto. */
  datos: DatosDelRelleno;
  /** La cita que hay que crear al enviar, o `null` si no hay que crear ninguna. */
  cita: { envio: CitaParaAgendar; resumen: ResumenDeLaCita } | null;
}

/** Lo elegido en el diálogo, en el momento de aceptarlo. */
export interface EleccionDelDialogo {
  /** La ficha elegida en el buscador, o `null` si el nombre se escribió a mano. */
  paciente: PacienteDeLaFicha | null;
  /** El nombre tal como va a quedar escrito, venga del buscador o de la mano. */
  nombre: string;
  serviceId: string;
  /** El nombre del tratamiento elegido. Solo para el resumen que se lee. */
  tratamiento: string;
  /** El día, en `YYYY-MM-DD` y en hora de la clínica. */
  fecha: string;
  /** La hora, en `HH:MM` y en hora de la clínica. */
  hora: string;
  telefono: string;
  /**
   * El instante exacto, tal como lo calculó el SERVIDOR al dar los huecos
   * libres. Nunca uno armado en el navegador: ver `CompletarHuecosDialog`.
   */
  startsAt: string;
}

/**
 * ¿Hay que enseñar el selector de paciente?
 *
 * Dos motivos distintos, y conviene no mezclarlos:
 *
 *   · SE VA A AGENDAR (`agendar` marcada, y el texto pide día y hora). Entonces
 *     el paciente es obligatorio, porque lo que se va a crear es una fila de la
 *     agenda y esa fila es de alguien. Es el caso que faltaba.
 *
 *   · EL TEXTO TIENE HUECO DE NOMBRE (el aviso de cita movida lo tiene). Ahí el
 *     nombre hace falta aunque no se agende nada, porque es lo que va a quedar
 *     escrito en el mensaje.
 *
 * Y SI NO SE AGENDA Y EL TEXTO NO LLEVA NOMBRE, NO SALE. Es una decisión, y la
 * razón es que desmarcar «Agendar» significa «esta cita ya está en la agenda,
 * solo quiero avisarle»: no se crea ninguna fila, así que no hay nada que ligar
 * a ninguna ficha y el paciente elegido no se guardaría en ningún sitio. Un
 * campo cuyo valor no va a ninguna parte es peor que no tenerlo: se rellena con
 * cuidado, no sirve de nada, y lo que enseña es que los campos de esta pantalla
 * se pueden ignorar.
 */
export function hayQueElegirPaciente(estado: {
  agendar: boolean;
  pideCita: boolean;
  pideNombre: boolean;
}): boolean {
  return (estado.agendar && estado.pideCita) || estado.pideNombre;
}

/**
 * El teléfono que queda en el campo al elegir un paciente del buscador.
 *
 * RELLENA cuando el campo está vacío y NO PISA lo que ya haya. En una
 * conversación sin número —la mitad de ellas: Meta manda un BSUID— es la forma
 * más frecuente de conseguir uno, y hasta ahora había que copiarlo a mano de la
 * ficha aunque el sistema ya lo tuviera. En una conversación CON número, el de
 * la conversación es el que acabamos de ver escribir, así que manda sobre el de
 * una ficha que puede llevar dos años sin tocarse.
 *
 * Cuando los dos existen y son distintos no se elige en silencio: el diálogo
 * enseña el de la ficha al lado, con un botón para usarlo. Decidir por la
 * persona entre dos números buenos es justo lo que produjo el fallo que todo
 * esto arregla.
 */
export function telefonoAlElegirPaciente(actual: string, deLaFicha: string): string {
  return actual.trim() || String(deLaFicha ?? '').trim();
}

/**
 * ¿Hace falta ofrecer el teléfono de la ficha como alternativa?
 *
 * Solo cuando hay dos números distintos de verdad. Se comparan NORMALIZADOS,
 * porque «300 910 0026» y «+573009100026» son el mismo número escrito de dos
 * formas y ofrecer un cambio que no cambia nada es ruido en la pantalla donde
 * el espacio es lo que falta.
 */
export function elDeLaFichaEsOtro(actual: string, deLaFicha: string): boolean {
  const ficha = String(deLaFicha ?? '').trim();
  if (!ficha) return false;
  return telefonoComoSeGuarda(actual) !== telefonoComoSeGuarda(ficha);
}

/**
 * Qué falta para poder agendar, dicho campo por campo, o `null` si no falta
 * nada.
 *
 * Campo por campo y no un «faltan datos» porque el que casi siempre falta es el
 * TELÉFONO —la mitad de estas conversaciones no traen ninguno— y quien lee tiene
 * que saber que lo que hay que hacer es pedírselo al paciente por el chat, no
 * buscar qué casilla se le olvidó.
 *
 * El orden de las comprobaciones es el orden de los campos en la pantalla, para
 * que el aviso señale siempre lo primero que está sin llenar y no se tenga que
 * buscar hacia arriba.
 */
export function queFaltaParaAgendar(eleccion: EleccionDelDialogo): string | null {
  if (eleccion.nombre.trim().length < 2) {
    return (
      'Dinos de quién es la cita: búscala en el buscador de pacientes si ya está ' +
      'registrada, o escribe el nombre a mano si es alguien nuevo.'
    );
  }
  if (!eleccion.serviceId) return 'Elige el tratamiento.';
  if (!eleccion.hora || !eleccion.startsAt) {
    return 'Elige el día y la hora de la cita en la lista de horarios libres.';
  }
  if (eleccion.telefono.replace(/\D/g, '').length < MINIMO_DE_DIGITOS) {
    return (
      'Para agendar hace falta un teléfono al que llamar. Pídeselo por el chat, o ' +
      'desmarca «Agendar» si la cita ya está en la agenda.'
    );
  }
  return null;
}

/**
 * La cita que se va a crear, o `null` si con lo elegido no se puede crear
 * ninguna.
 *
 * Devolver `null` en vez de lanzar es a propósito: quien llama ya ha enseñado
 * lo que falta con `queFaltaParaAgendar`, y este es el cortafuegos de que una
 * cita a medias no pueda salir de aquí ni por un camino que nadie revisó.
 *
 * `patientId` se MANDA JUNTO AL `contactName`, no en su lugar. El servidor
 * acepta los dos (`citaDeLaConversacionSchema`) y hacen falta los dos: el id
 * liga la cita a la ficha —de ahí sale el «Ver ficha» de la agenda— y el nombre
 * es el que se lee en la fila. Y el nombre se toma del campo, que queda
 * editable después de elegir la ficha: la ficha puede tenerlo escrito de otra
 * forma, y lo que se imprime es lo que la persona pidió que se imprimiera.
 */
export function armarCitaParaAgendar(
  eleccion: EleccionDelDialogo,
): { envio: CitaParaAgendar; resumen: ResumenDeLaCita } | null {
  if (queFaltaParaAgendar(eleccion) !== null) return null;

  const nombre = eleccion.nombre.trim();

  return {
    envio: {
      serviceId: eleccion.serviceId,
      contactName: nombre,
      contactPhone: eleccion.telefono.trim(),
      fecha: eleccion.fecha,
      hora: eleccion.hora,
      ...(eleccion.paciente ? { patientId: eleccion.paciente.id } : {}),
    },
    resumen: {
      paciente: nombre,
      tratamiento: eleccion.tratamiento,
      cuando: eleccion.startsAt,
      conFicha: Boolean(eleccion.paciente),
    },
  };
}

/** La conversación a la que va a salir el mensaje. */
export interface DestinoDelMensaje {
  /** Cómo se llama en pantalla: el nombre del perfil, o el número si no hay. */
  quien: string;
  /** El número de la conversación, o `null` si Meta no nos lo da. */
  telefonoReal: string | null;
}

/**
 * El texto de la pregunta de antes de agendar.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * POR QUÉ ES UNA FUNCIÓN Y NO UNA PLANTILLA ESCRITA EN LA PANTALLA.
 *
 * Porque este texto es el único momento en el que una persona ve qué se va a
 * crear antes de que exista, y ya tuvo dos fallos propios:
 *
 *   1. ENSEÑABA EL TELÉFONO SIN INDICATIVO. Decía «+3009100026» porque pasaba
 *      el número por `formatPhone` ANTES de normalizarlo, y `formatPhone` solo
 *      sabe agrupar un número que ya trae el 57. En la agenda quedaba bien, así
 *      que lo único roto era este texto — y es el peor sitio donde tener algo
 *      con pinta de roto. Ahora el número pasa por `telefonoComoSeGuarda`, que
 *      es la misma regla que aplica el servidor al guardarlo: lo que se lee aquí
 *      es carácter por carácter lo que va a quedar en la cita.
 *
 *   2. NO DECÍA A QUIÉN SE LE MANDA EL MENSAJE. Mientras el paciente de la cita
 *      era siempre el nombre del perfil de WhatsApp, «paciente» y
 *      «destinatario» eran la misma persona y no había nada que aclarar. Desde
 *      que se elige el paciente de una ficha pueden ser dos: la cita es de
 *      «juan david moncayo muñoz» y el mensaje sale a la conversación de
 *      «Deimar», que puede ser su hijo, su esposa o el teléfono de la casa. Eso
 *      es correcto y es lo que recepción quiere; lo que no puede pasar es que
 *      no se vea. Así que el destinatario sale SIEMPRE que no coincida con el
 *      paciente, y con el número por el que va a salir.
 *
 * Se devuelve una cadena y no se pinta un diálogo porque esto va en un
 * `window.confirm`, que es lo que ya usan los botones de plantilla de esa misma
 * pantalla —el otro gesto que no se puede deshacer— y no ocupa ni un píxel del
 * bloque de contestar, que es el recurso escaso de ahí.
 */
export function textoDeLaPreguntaDeAgendar(
  cita: { envio: CitaParaAgendar; resumen: ResumenDeLaCita },
  destino: DestinoDelMensaje,
): string {
  const { envio, resumen } = cita;

  const telefonoDeLaCita = formatPhone(telefonoComoSeGuarda(envio.contactPhone));

  const lineas = [
    'Antes de mandar el mensaje se va a AGENDAR esta cita:',
    '',
    /*
     * Si la cita queda sin ficha se dice AQUÍ y con la consecuencia escrita, no
     * con un «(sin ficha)» que no significa nada para quien no conoce la base:
     * lo que se pierde es poder abrirla desde la agenda y que quede en el
     * historial del paciente.
     */
    `Paciente: ${resumen.paciente}${
      resumen.conFicha
        ? ' (ligada a su ficha)'
        : ' — SIN FICHA: la cita no va a quedar ligada a ningún paciente'
    }`,
    `Tratamiento: ${resumen.tratamiento}`,
    `Cuándo: ${formatDateTime(resumen.cuando)}`,
    `Teléfono de la cita: ${telefonoDeLaCita}`,
  ];

  /*
   * El destinatario, cuando no es evidente que sea el mismo.
   *
   * Se compara con el nombre del paciente porque es lo que se ve en las dos
   * líneas: si dicen lo mismo, repetirlo solo alarga una pregunta que hay que
   * leer entera. Y se dice el número de la conversación, que puede no ser el de
   * la cita: el mensaje sale por el chat, no por el teléfono que se guardó.
   */
  const mismaPersona = destino.quien.trim().toLowerCase() === resumen.paciente.trim().toLowerCase();
  if (!mismaPersona) {
    lineas.push(
      '',
      `El mensaje NO se manda a ese teléfono: sale por este chat, el de ${destino.quien}` +
        `${destino.telefonoReal ? ` (${formatPhone(destino.telefonoReal)})` : ' (sin teléfono)'}.`,
    );
  }

  lineas.push(
    '',
    'Queda en la agenda de la doctora. Si no se puede agendar, no se manda nada.',
    '',
    '¿La agendamos y mandamos el mensaje?',
  );

  return lineas.join('\n');
}
