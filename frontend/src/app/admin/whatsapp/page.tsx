'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  Bot,
  CalendarCheck,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  MessageCircle,
  MessagesSquare,
  PenLine,
  PhoneOff,
  Search,
  Send,
  Undo2,
  User,
  WifiOff,
  X,
} from 'lucide-react';
import { ApiError, api } from '@/lib/apiClient';
import { BandejaWeb } from '@/components/admin/BandejaWeb';
import { ImportarChat } from '@/components/admin/ImportarChat';
import { CampoQueCrece } from '@/components/ui/CampoQueCrece';
import { CompletarHuecosDialog } from '@/components/admin/CompletarHuecosDialog';
import { RecordatoriosDeManana } from '@/components/admin/RecordatoriosDeManana';
import {
  SIN_TELEFONO,
  comoSeLlamaElEstado,
  esCitaVigente,
  type Ventana,
} from '@/lib/conversacionWhatsapp';
import { buildWhatsAppLink, formatDateTime, formatPhone, formatRelative } from '@/lib/format';
import {
  textoDeLaPreguntaDeAgendar,
  type RellenoElegido,
} from '@/lib/pacienteDeLaCita';
import {
  BOTONES_DE_TEXTO,
  huecosQueFaltan,
  textoParaElPanel,
  type CitaDeLaConversacion,
  type HuecoDeLaPlantilla,
} from '@/lib/mensajesDelPanel';
import { rellenarHuecos } from '@/lib/rellenoDeHuecos';
import { siDice, useParametrosDeLaUrl } from '@/lib/parametrosDeLaUrl';
import { PLANTILLAS, PLANTILLAS_EN_ORDEN, type ClaveDePlantilla } from '@/lib/plantillasWhatsapp';
import { useRefrescoPeriodico } from '@/lib/useRefrescoPeriodico';
import { confirmar } from '@/components/admin/Dialogo';
import type { TipoDeAviso } from '@/lib/avisosDeCita';
import { ResumenDelAviso, TarjetaDeAviso } from '@/components/admin/AvisosDeCita';
import { BotonRevisarBot, PanelRevisionDelBot, useEsDeSoporte } from '@/components/admin/RevisionDelBot';

/**
 * Lo que atendió el bot de WhatsApp, para que lo lea una persona.
 *
 * Esta pantalla cierra un circuito que estaba abierto por el otro extremo. El
 * bot marca con `needsHuman` lo que no pudo, no supo o no debía resolver, y
 * escribe en `needsHumanReason` una frase redactada para el mostrador —«quiere
 * agendar y no hay huecos esta semana», «dijo que le salió una reacción»—. Esa
 * frase existía desde el primer día y no la leía NADIE: la tabla se escribía y
 * no se consultaba. El bot escalaba al vacío, y una paciente que preguntaba
 * algo que el bot no sabe se quedaba sin respuesta sin que el centro supiera
 * que había preguntado.
 *
 * Tres decisiones gobiernan todo lo que se ve aquí:
 *
 * 1. El sujeto es la CONVERSACIÓN, no el mensaje. Quien escribe «hola»,
 *    «cuánto vale» y «y el viernes?» es un solo asunto que atender, aunque en
 *    la tabla sean tres filas.
 *
 * 2. El MOTIVO del escalado se lee antes que nada. No es una etiqueta de
 *    estado: es la instrucción de qué hacer, y es lo único que convierte «hay
 *    algo pendiente» en «llama a este número y ofrécele el jueves».
 *
 * 3. Se contesta DESDE AQUÍ, por la Cloud API. Esto era lo contrario antes: la
 *    única salida era un enlace `wa.me` que abría la conversación en el celular
 *    de quien atendía. Eso tenía dos problemas, y el segundo es grave. El
 *    primero es que el paciente recibía el mensaje del número personal de la
 *    recepcionista y no del centro, y la respuesta no quedaba en ninguna parte.
 *    El segundo es que `wa.me` NECESITA UN TELÉFONO, y desde el cambio de Meta
 *    de abril de 2026 hay pacientes de los que no tenemos ninguno: la pantalla
 *    les armaba el enlace con el BSUID («wa.me/CO.1145…») y llevaba a una
 *    página de error. Para esos pacientes el botón de contestar no contestaba.
 *
 *    El enlace `wa.me` sigue existiendo, pero como lo que es: un respaldo, y
 *    solo cuando de verdad hay un número al que apuntar.
 *
 * 3bis. NO SE ENSEÑA UN TELÉFONO QUE NO TENEMOS. La columna con la que se
 *    agrupa la conversación guarda el teléfono si Meta lo dio y un BSUID si no
 *    (lo explica `fromPhone` en el schema), y esta pantalla la pasaba por
 *    `formatPhone`, que quita lo que no sea dígito y pone un «+» delante: un
 *    BSUID «CO.1145287538227545» salía en pantalla como el teléfono
 *    «+1145287538227545». Un número inventado, en la tarjeta de la lista y en
 *    la cabecera del hilo, que recepción podía copiar y marcar. Ahora el
 *    servidor dice si hay número o no (`telefonoReal`) y cuando no lo hay se
 *    dice eso mismo.
 *
 * Y una que gobierna lo que NO se ve: el texto de los mensajes no entra en la
 * barra de direcciones. Un WhatsApp al centro trae datos de salud, y una
 * dirección se queda en el historial del navegador del mostrador —un equipo
 * compartido que después autocompleta a cualquiera—. En este proyecto ya pasó
 * con el motivo de una cita y se corrigió; aquí se evita desde el principio:
 * la conversación se abre en un panel encima de la lista, sin cambiar de
 * dirección.
 *
 * ───────────────────────────────────────────────────────────────────────────
 * Y CUATRO COSAS MÁS, que son la mitad de este archivo:
 *
 * 4. BOTONES QUE ESCRIBEN EL MENSAJE. Contestar «su cita quedó confirmada» son
 *    doce renglones con la sede, el día y el teléfono del centro, y escribirlos
 *    a mano quince veces al día garantiza que se escriban distinto cada vez. Los
 *    tres botones rellenan la caja con el texto ya hecho —el MISMO que manda el
 *    sistema solo, sacado de `mensajesCita.ts`— y recepción revisa y envía.
 *    Rellenar NO envía: el texto se puede leer, corregir y borrar.
 *
 * 5. CON LA VENTANA CERRADA, PLANTILLAS. Meta solo acepta texto libre durante
 *    las 24 horas siguientes al último mensaje del paciente. Pasado eso, un
 *    botón que rellena la caja es una trampa: el envío va a fallar siempre. Lo
 *    que sí deja Meta es una plantilla aprobada, y los tres avisos de cita del
 *    centro lo están. Así que fuera de la ventana no hay caja de texto: hay tres
 *    botones de plantilla con la explicación de por qué solo se puede mandar
 *    eso, dicha sin usar la palabra «ventana» ni hablar de 24 horas como si
 *    fuera un concepto conocido en el mostrador.
 *
 * 6. SE ACTUALIZA SOLA. Cada quince segundos se vuelve a preguntar por la lista
 *    y, si hay una conversación abierta, por su hilo. Sin recargar, sin tocar lo
 *    que se está escribiendo y sin mover el scroll de debajo de los dedos. El
 *    porqué de una consulta repetida y no una conexión abierta, y los cuatro
 *    problemas que tiene el `setInterval` ingenuo, están en
 *    `src/lib/useRefrescoPeriodico.ts`.
 *
 * 7. DOS BANDEJAS Y LOS RECORDATORIOS, en pestañas. `/admin/mensajes` —los
 *    mensajes del formulario de la web— se mudó aquí dentro para que el menú
 *    lateral no tenga dos sitios donde mirar si queda algo por contestar. Lo
 *    explica `Pestanas`, incluido por qué acabaron siendo tres y no dos.
 */

interface CitaDelBot {
  id: string;
  /** El día en la zona de la clínica, para abrir la agenda por ese día. */
  dia: string;
  cuando: string;
  estado: string;
  paciente: string;
  tratamiento: string;
  /** Si la agendó el bot. Si no, la puso el centro y el bot solo la recordó. */
  agendoElBot?: boolean;
}

interface Conversacion {
  /** La clave con la que se agrupa: un teléfono O un BSUID. No se enseña. */
  telefono: string;
  /** El teléfono de verdad, o `null` si Meta no nos lo dio. Este sí se enseña. */
  telefonoReal: string | null;
  /** Con dos números (26/12), de qué médico es el chat: «Doctora» / «Doctor». */
  linea?: string | null;
  nombre: string | null;
  mensajes: number;
  ultimoEn: string;
  /**
   * El último mensaje QUE MANDÓ LA PERSONA, sin contar lo que escribimos nosotros.
   *
   * Es con lo que se decide el aviso de «Nuevo», y no con `ultimoEn`: una
   * respuesta que escribe otra persona del mostrador también mueve `ultimoEn`, y
   * entonces el aviso que existe para no perder un mensaje del paciente acabaría
   * avisando de mensajes nuestros. Puede ser nulo en una conversación donde solo
   * hay filas del panel.
   */
  ultimoDelPacienteEn: string | null;
  texto: string | null;
  /** Nulo si la persona todavía no ha escrito nada. */
  tipo: string | null;
  respuesta: string | null;
  /** Si la última respuesta la escribió recepción en vez del bot. */
  respuestaDelPanel: boolean;
  /** Si lo último nuestro fue un aviso de cita: se resume en una línea. */
  respuestaAviso?: {
    tipo: TipoDeAviso;
    cuando: string | null;
    servicio: string | null;
    entrega: 'sent' | 'delivered' | 'read' | 'failed' | null;
  } | null;
  pendiente: boolean;
  pendienteDesde: string | null;
  motivo: string | null;
  cita: CitaDelBot | null;
}

interface MensajeDelHilo {
  id: string;
  tipo: string;
  /** Una fila que escribió el centro desde el panel, no un mensaje entrante. */
  delPanel: boolean;
  /**
   * Una fila NUESTRA, sea del panel o del recordatorio automático.
   *
   * Es la que decide si se pinta la burbuja del paciente. `delPanel` decide
   * otra cosa —quién firma la respuesta— y confundirlas pintaba «Mandó algo
   * que no sabemos leer (recordatorio)» encima de nuestro propio recordatorio.
   */
  esNuestra: boolean;
  /** Si la mandó la tarea diaria y no una persona. */
  esRecordatorio: boolean;
  /** La respuesta del equipo que el bot le pasó al paciente. */
  esDelEquipo?: boolean;
  /** Del historial anterior, copiado del celular: lo contestó una persona, no el bot. */
  esHistorial?: boolean;
  /** El aviso que el bot le mandó a esta persona del equipo. */
  esAvisoAlEquipo?: boolean;
  texto: string | null;
  /** La foto, el documento o la nota de voz que mandó, guardada en el panel. */
  archivo?: { ruta: string; contentType: string; tipo: string; nombre: string } | null;
  respuesta: string | null;
  enviadoEn: string;
  necesitaPersona: boolean;
  motivo: string | null;
  atendidoEn: string | null;
  atendidoPor: string | null;
  /** Si la fila es un aviso de cita (confirmación, recordatorio…): va como tarjeta. */
  aviso?: {
    tipo: TipoDeAviso;
    titulo: string;
    servicio: string | null;
    cuando: string | null;
    texto: string;
    quien: 'panel' | 'automatico';
  } | null;
  /** Lo que dijo Meta de lo que mandamos: entregado, leído o falló (con motivo). */
  entrega?: { estado: 'sent' | 'delivered' | 'read' | 'failed'; en: string; motivo: string | null } | null;
}

interface Hilo {
  telefono: string;
  telefonoReal: string | null;
  /** Con dos números (26/12), de qué médico es el chat. */
  linea?: string | null;
  esBsuid: boolean;
  nombre: string | null;
  pendiente: boolean;
  motivo: string | null;
  ventana: Ventana;
  mensajes: MensajeDelHilo[];
  cita: CitaDelBot | null;
}

/** Cuántas conversaciones trae la primera carga. */
const DE_ENTRADA = 30;

/** Las tres pestañas de la pantalla. El porqué de que sean tres está en `Pestanas`. */
type Bandeja = 'whatsapp' | 'web' | 'recordatorios';

/**
 * Cómo llamar a un mensaje que no es texto.
 *
 * Importa más de lo que parece: un audio o una foto llegan SIN texto, y una
 * fila vacía en la lista parece un error del panel. Decir «mandó una nota de
 * voz» explica a la vez por qué el bot no pudo con él.
 */
const SIN_TEXTO: Record<string, string> = {
  audio: 'Mandó una nota de voz',
  image: 'Mandó una foto',
  video: 'Mandó un video',
  document: 'Mandó un archivo',
  sticker: 'Mandó un sticker',
  location: 'Mandó su ubicación',
  contacts: 'Mandó un contacto',
  revoke: 'Borró un mensaje',
  edit: 'Editó un mensaje',
};

/**
 * Cómo se titula una conversación.
 *
 * El nombre del perfil de WhatsApp pasa a ser lo PRINCIPAL y no un adorno. Es
 * lo único que tenemos de los pacientes sin teléfono, y aunque no sea un dato
 * verificado —es como se llama la persona a sí misma— es con lo que recepción
 * reconoce de quién se trata. Cuando no hay ni nombre ni número se dice que no
 * hay número, en vez de pintar la clave de la conversación: eso es lo que
 * producía el «+1145287538227545».
 */
function comoSeLlama(conversacion: { nombre: string | null; telefonoReal: string | null }): string {
  const nombre = conversacion.nombre?.trim();
  if (nombre) return nombre;
  return conversacion.telefonoReal ? formatPhone(conversacion.telefonoReal) : SIN_TELEFONO;
}

/**
 * La línea del número, debajo del nombre.
 *
 * Nunca pasa la clave de la conversación por `formatPhone`: ese ayudante
 * convierte cualquier cosa con dígitos en un teléfono de aspecto creíble, y es
 * exactamente lo que hacía daño. Sin número se dice que no hay, con la misma
 * frase que usa el servidor.
 */
function comoSeVeElNumero(telefonoReal: string | null): string {
  return telefonoReal ? formatPhone(telefonoReal) : `Sin teléfono · ${SIN_TELEFONO}`;
}

/**
 * Lo que mandó el paciente que no es texto: el comprobante de pago, una foto,
 * un documento o una nota de voz. Antes salía solo «Mandó una foto» y nadie
 * podía verla (17/10). Las rutas son del bucket privado: solo se abren con la
 * sesión del panel.
 */
function ArchivoDelMensaje({ archivo }: { archivo: NonNullable<MensajeDelHilo['archivo']> }) {
  if (archivo.tipo === 'image' || archivo.tipo === 'sticker') {
    return (
      <a href={archivo.ruta} target="_blank" rel="noopener noreferrer" className="block">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={archivo.ruta}
          alt="Imagen que mandó el paciente"
          className="max-h-72 w-auto rounded-xl border border-line object-contain"
        />
      </a>
    );
  }
  if (archivo.tipo === 'video') {
    return <video src={archivo.ruta} controls className="max-h-72 w-full rounded-xl border border-line" />;
  }
  if (archivo.tipo === 'audio') {
    return <audio src={archivo.ruta} controls className="w-64 max-w-full" />;
  }
  return (
    <a
      href={archivo.ruta}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-2 rounded-xl border border-line bg-cream px-3 py-2 text-sm font-medium text-brand-700 hover:bg-brand-50"
    >
      <FileText className="h-4 w-4" strokeWidth={1.8} aria-hidden />
      {archivo.nombre}
    </a>
  );
}

function loQueDijo(mensaje: { texto: string | null; tipo: string }): string {
  /* Una reacción con emoji sobre un mensaje. El bot no la contesta. */
  if (mensaje.tipo === 'reaction') {
    return mensaje.texto?.trim() ? `Reaccionó ${mensaje.texto.trim()} a un mensaje` : 'Quitó su reacción';
  }
  if (mensaje.texto?.trim()) return mensaje.texto;
  return SIN_TEXTO[mensaje.tipo] ?? `Mandó algo que no sabemos leer (${mensaje.tipo})`;
}

/**
 * Cuánto queda de la ventana de 24 h, dicho en una frase.
 *
 * Se recalcula contra el reloj del navegador en cada render en vez de confiar
 * solo en el `abierta` que mandó el servidor, porque el panel se queda abierto
 * horas en el mostrador: una conversación que al cargar tenía diez minutos de
 * margen se cierra sin que la pantalla se recargue, y el botón de enviar
 * seguiría activo prometiendo algo que Meta va a rechazar. El servidor lo
 * comprueba otra vez de todos modos; esto es para no mentir en pantalla.
 */
function ventanaAbierta(ventana: Ventana | undefined): boolean {
  if (!ventana?.cierraEn) return false;
  return new Date(ventana.cierraEn).getTime() > Date.now();
}

/**
 * El saludo del enlace `wa.me`, deliberadamente SIN citar lo que escribió la
 * persona.
 *
 * La pantalla de mensajes de contacto sí cita la consulta, y ahí está bien: es
 * un formulario público donde la gente pregunta por tratamientos. Aquí no: lo
 * que escribe una paciente por WhatsApp puede ser un síntoma, y el texto
 * prellenado viaja DENTRO de la dirección de wa.me —a la vista en la barra del
 * navegador y en el historial—. Quien va a contestar acaba de leer la
 * conversación completa dos centímetros más arriba; no necesita que se la
 * repitan en la URL.
 */
function saludo(nombre: string | null): string {
  const quien = nombre?.trim().split(/\s+/)[0];
  return quien
    ? `Hola ${quien}, le escribimos de Clinilaser sobre su mensaje.`
    : 'Hola, le escribimos de Clinilaser sobre su mensaje.';
}

/**
 * La cita del hilo, en la forma que entienden los armadores de texto.
 *
 * Devuelve `null` también cuando la cita existe pero YA NO ESTÁ VIGENTE
 * —cancelada, no asistió, o ya atendida—. Entonces el mensaje sale con sus
 * huecos, que es exactamente lo que tiene que pasar: obliga a elegir una hora
 * de verdad en vez de redactar «le confirmamos su cita» con los datos de una
 * cita que ya no existe. El porqué completo está en `esCitaVigente`.
 */
function citaParaElTexto(cita: CitaDelBot | null): CitaDeLaConversacion | null {
  return cita && esCitaVigente(cita.estado)
    ? { paciente: cita.paciente, tratamiento: cita.tratamiento, cuando: cita.cuando }
    : null;
}

/**
 * Los tres botones que ESCRIBEN el mensaje en la caja.
 *
 * Al nivel del módulo y no dentro del hilo, como todo componente de este
 * archivo: definido dentro, React lo trataría como un componente distinto en
 * cada render y lo remontaría — y un botón que se remonta no responde al clic.
 *
 * Están activos SIEMPRE, también sin cita, y eso es una decisión tomada mirando
 * el mostrador: la mayoría de las citas de este centro no las agenda el bot, las
 * agenda la recepcionista por teléfono, así que apagarlos cuando la conversación
 * no tiene cita los apagaría justo en el caso más frecuente. Sin cita rellenan la
 * misma plantilla con los datos en huecos de mayúsculas. Lo que sostiene la
 * decisión es que el envío está bloqueado mientras quede un hueco dentro: está en
 * `enviar()`, y el razonamiento completo en `mensajesDelPanel.ts`.
 */
function BotonesDeTextoRapido({
  ocupado,
  onElegir,
}: {
  ocupado: boolean;
  onElegir: (clave: ClaveDePlantilla) => void;
}) {
  return (
    <div className="space-y-1.5">
      {/*
        En UNA fila que se desplaza de lado, no envueltos en tres.

        En el celular los tres no caben a lo ancho, y envueltos ocupaban tres
        renglones justo encima de la caja: con eso, el bloque de contestar se
        comía la mitad de la pantalla y había que desplazarlo por dentro para
        ver lo que uno mismo estaba escribiendo. Medido: tres renglones de
        botones son unos 80 px de los 350 que puede ocupar este bloque en un
        móvil. Es el mismo recurso que usan las pestañas de arriba.
      */}
      <div className="flex gap-1.5 overflow-x-auto pb-0.5">
        {PLANTILLAS_EN_ORDEN.map(([clave]) => (
          <button
            key={clave}
            type="button"
            onClick={() => onElegir(clave)}
            disabled={ocupado}
            className="btn-outline shrink-0 px-3 py-1.5 text-xs"
            title="Escribe el mensaje en la caja de abajo. No lo manda: lo puedes corregir antes de enviar."
          >
            <PenLine className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
            {BOTONES_DE_TEXTO[clave]}
          </button>
        ))}
      </div>
      {/*
        La frase que quita el miedo a pulsar. Una recepcionista que no sabe si un
        botón manda algo no lo pulsa, y entonces el botón no sirve de nada.

        UNA línea, no cinco. La versión larga explicaba además lo de los huecos
        aunque todavía no hubiera ninguno, y esos cuatro renglones permanentes
        eran parte de lo que dejaba el hilo sin sitio. Lo de los huecos se dice
        ahora abajo, junto al botón apagado, y solo cuando el texto escrito
        tiene uno: ahí significa algo y ahí se puede arreglar. Lo demás —que se
        puede corregir antes de mandar— sigue en el `title` de cada botón.
      */}
      <p className="text-xs leading-relaxed text-muted">
        Solo <strong>escriben</strong> el mensaje; no sale nada hasta que le des a «Enviar».
      </p>
    </div>
  );
}

/**
 * Los tres botones de PLANTILLA, para cuando ya no se puede escribir a mano.
 *
 * La diferencia con los de arriba es la que importa, y por eso se dice en voz
 * alta: estos MANDAN el mensaje al pulsarlos. Una plantilla de Meta no se puede
 * leer antes de enviarla ni corregir después —el texto lo aprueba Meta y nosotros
 * solo rellenamos tres huecos—, así que no hay ninguna caja intermedia donde
 * revisarla. Lo único que se puede hacer es decir exactamente qué va a salir y
 * preguntar antes; las dos cosas se hacen.
 *
 * Sin cita los tres están APAGADOS, al contrario que los de texto libre. Aquí no
 * hay forma de completar un hueco a mano: lo que se manda es lo que le llega al
 * paciente, y un «[DÍA Y HORA DE LA CITA]» en un WhatsApp del centro no se puede
 * retirar.
 */
function BotonesDePlantilla({
  cita,
  enviando,
  onEnviar,
}: {
  cita: CitaDelBot | null;
  enviando: ClaveDePlantilla | null;
  onEnviar: (clave: ClaveDePlantilla) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {PLANTILLAS_EN_ORDEN.map(([clave, plantilla]) => (
          <button
            key={clave}
            type="button"
            onClick={() => onEnviar(clave)}
            disabled={!cita || enviando !== null}
            className="btn-primary px-3 py-2 text-xs"
            title={plantilla.explicacion}
          >
            {enviando === clave ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Send className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
            )}
            {plantilla.etiqueta}
          </button>
        ))}
      </div>

      {cita ? (
        <p className="text-xs leading-relaxed text-muted">
          Se envían al pulsarlos (se pregunta antes), con los datos de la cita del{' '}
          {formatDateTime(cita.cuando)}.
        </p>
      ) : (
        <p className="text-xs leading-relaxed text-muted">
          Apagados: esta conversación no tiene una cita asociada. Agéndala primero, o envía el
          aviso desde la agenda.
        </p>
      )}
    </div>
  );
}

/**
 * El hilo completo de un número, encima de la lista.
 *
 * Va en un componente aparte y al nivel del módulo —no dentro de la pantalla—
 * porque si no React lo trataría como un componente nuevo en cada render del
 * listado y lo volvería a montar: el hilo se recargaría solo mientras alguien
 * lo está leyendo.
 */
function HiloDeConversacion({
  telefono,
  onCerrar,
  onCambio,
}: {
  telefono: string;
  onCerrar: () => void;
  onCambio: () => void;
}) {
  const [hilo, setHilo] = useState<Hilo | null>(null);
  const [cargando, setCargando] = useState(true);
  /** «Revisar bot»: solo para el usuario de soporte (ver `RevisionDelBot.tsx`). */
  const esDeSoporte = useEsDeSoporte();
  const [revisando, setRevisando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  /** Varios fallos seguidos del refresco. Ver el `useRefrescoPeriodico` de abajo. */
  const [sinConexion, setSinConexion] = useState(false);
  const [trabajando, setTrabajando] = useState(false);
  /*
   * El texto que se está escribiendo, su envío y su error, separados del
   * `error` general del panel. Un «Meta rechazó el mensaje» tiene que salir
   * PEGADO a la caja de texto y sin borrar lo escrito: si el error aparece
   * arriba y el texto se pierde, quien atiende no sabe si salió o no y acaba
   * escribiéndolo otra vez.
   */
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [enviandoPlantilla, setEnviandoPlantilla] = useState<ClaveDePlantilla | null>(null);
  const [errorDeEnvio, setErrorDeEnvio] = useState<string | null>(null);
  /** Si está abierto el diálogo que rellena los huecos con selectores. */
  const [completando, setCompletando] = useState(false);
  /**
   * La cita que se va a CREAR al enviar, si recepción eligió una hora.
   *
   * Vive aquí y no dentro del diálogo porque el diálogo se cierra y esto tiene
   * que sobrevivir hasta el envío: el orden es «primero la cita, después el
   * mensaje», y el envío lo decide el botón de abajo, que es donde se lee lo que
   * de verdad se va a mandar.
   *
   * NO se borra cuando recepción corrige el texto a mano, y hay que saberlo: si
   * alguien rellena la hora con el selector y después reescribe la fecha dentro
   * del mensaje, lo que se agenda es la hora del selector, no la que quedó
   * escrita. Lo que lo sostiene es la pregunta de antes de crear, que enseña
   * día y hora de la cita que se va a crear: ahí se ve la discrepancia. Borrarlo
   * al primer tecleo sería peor —se pierde la cita elegida por corregir una
   * tilde— y adivinar una fecha leyendo el texto escrito es justo lo que este
   * cambio viene a dejar de hacer.
   */
  const [citaPorAgendar, setCitaPorAgendar] = useState<RellenoElegido['cita']>(null);
  const botonCerrar = useRef<HTMLButtonElement>(null);
  const fondoDelHilo = useRef<HTMLDivElement>(null);
  /*
   * `onCerrar` y «¿está abierto el diálogo?» en referencias, para que el efecto
   * del teclado de más abajo pueda montarse UNA SOLA VEZ. El porqué está escrito
   * entero ahí, y no es un detalle de estilo: con estas dos cosas en las
   * dependencias, ese efecto volvía a poner el foco en el botón de cerrar cada
   * quince segundos y el siguiente Enter cerraba la conversación entera.
   */
  const alCerrar = useRef(onCerrar);
  useEffect(() => {
    alCerrar.current = onCerrar;
  }, [onCerrar]);
  const completandoRef = useRef(completando);
  useEffect(() => {
    completandoRef.current = completando;
  }, [completando]);

  /**
   * Trae el hilo. `silencioso` es para el refresco automático.
   *
   * La diferencia no es cosmética: en silencioso no se enciende el «Cargando la
   * conversación…». Sin eso, cada quince segundos la conversación que alguien está
   * leyendo parpadearía con un mensaje de carga, que es exactamente lo que se
   * intentaba quitar al no recargar la página.
   *
   * Y en silencioso el fallo SE VUELVE A LANZAR en vez de pintarse: quien decide
   * si un fallo merece un aviso es el refresco, que es el único que sabe si es el
   * primero o el tercero seguido.
   */
  const cargar = useCallback(
    async (signal?: AbortSignal, silencioso = false) => {
      if (!silencioso) setCargando(true);
      try {
        const datos = await api.get<Hilo>(
          `/api/whatsapp/conversaciones/${encodeURIComponent(telefono)}`,
          { signal },
        );
        setHilo(datos);
        setError(null);
      } catch (caught) {
        if (signal?.aborted || (caught as Error)?.name === 'AbortError') return;
        if (silencioso) throw caught;
        setError(caught instanceof Error ? caught.message : 'No pudimos cargar la conversación');
      } finally {
        if (!silencioso) setCargando(false);
      }
    },
    [telefono],
  );

  useEffect(() => {
    void cargar();
  }, [cargar]);

  /*
   * El hilo abierto también se refresca solo: es el caso que pidió el dueño —ver
   * llegar un mensaje mientras se está leyendo la conversación—. Lo que escribe
   * recepción no se toca nunca: el borrador vive en `texto` y esto no lo mira.
   */
  useRefrescoPeriodico({
    consultar: (signal) => cargar(signal, true),
    /*
     * El aviso de conexión va en su PROPIO estado y no en `aviso`. Si compartieran
     * sitio, un corte de red borraría el «ya la había atendido Ivonne» o el «se
     * envió pero no quedó registrado», que son los dos avisos de esta pantalla que
     * no se pueden perder: el primero evita una segunda llamada al paciente y el
     * segundo pide anotar algo a mano.
     */
    alFallarVariasVeces: () => setSinConexion(true),
    alVolverAFuncionar: () => setSinConexion(false),
  });

  /**
   * El panel tapa la pantalla: Escape lo cierra y el foco entra en él, igual
   * que en los demás diálogos del panel.
   *
   * ──────────────────────────────────────────────────────────────────────────
   * ESTE EFECTO TENÍA EL FALLO QUE PERDÍA MENSAJES ENTEROS, y vale la pena
   * contarlo porque no se ve leyéndolo.
   *
   * Antes dependía de `[onCerrar]`, y la pantalla de la lista pasa un
   * `() => setAbierta(null)` escrito en el sitio: una función nueva en cada
   * render. La lista se refresca sola cada quince segundos, así que el efecto se
   * desmontaba y se volvía a montar cada quince segundos — y con él esta línea:
   * `botonCerrar.current?.focus()`.
   *
   * Lo que eso significaba en el mostrador: recepción abría «Completar el
   * mensaje», empezaba a elegir el tratamiento con el teclado, y a mitad de
   * camino el foco se le iba sin que nada se viera moverse, del campo del
   * diálogo al botón de cerrar DE ESTE PANEL, que está detrás. El siguiente
   * Enter activaba ese botón: el panel se cerraba, el diálogo se iba con él y lo
   * escrito en la caja se perdía, porque vive en el estado de este componente.
   * Parecía «Enter cierra todo»; era el foco saliéndose solo.
   *
   * Dos cosas lo cierran de raíz:
   *
   *   · LA LISTA DE DEPENDENCIAS ESTÁ VACÍA. El foco se pone UNA VEZ, al abrir
   *     la conversación, que es lo único que este efecto quiso decir nunca. Lo
   *     que necesita de fuera lo lee de referencias.
   *
   *   · ESCAPE NO HACE NADA SI EL DIÁLOGO DE LOS HUECOS ESTÁ ABIERTO. Los dos
   *     escuchan en `window`, así que antes un Escape cerraba los dos a la vez
   *     —el diálogo y el panel— y ahí también se perdía lo escrito. Cierra el de
   *     encima, que es el que la persona está mirando; el segundo Escape cierra
   *     este.
   */
  useEffect(() => {
    function alPulsar(evento: KeyboardEvent) {
      if (evento.key !== 'Escape') return;
      if (completandoRef.current) return;
      alCerrar.current();
    }
    window.addEventListener('keydown', alPulsar);
    botonCerrar.current?.focus();

    const previo = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', alPulsar);
      document.body.style.overflow = previo;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function marcar(atendida: boolean) {
    setTrabajando(true);
    setAviso(null);
    try {
      const salida = await api.patch<{
        yaEstaba: boolean;
        atendidaPor: string | null;
        atendidaEn: string | null;
      }>(`/api/whatsapp/conversaciones/${encodeURIComponent(telefono)}`, { atendida });

      /*
       * Dos personas en el mostrador tocan el mismo botón un sábado. El
       * servidor no pisa la firma de quien llegó primero y contesta quién fue;
       * decirlo aquí es lo que evita la segunda llamada al mismo paciente.
       */
      if (salida.yaEstaba) {
        setAviso(
          salida.atendidaPor
            ? `Ya la había atendido ${salida.atendidaPor}${
                salida.atendidaEn ? ` ${formatRelative(salida.atendidaEn)}` : ''
              }.`
            : 'Esta conversación ya estaba atendida.',
        );
      }

      await cargar();
      onCambio();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'No pudimos actualizar la conversación',
      );
    } finally {
      setTrabajando(false);
    }
  }

  /**
   * Rellena la caja con uno de los tres mensajes ya escritos.
   *
   * NO envía nada, y por eso no pide confirmación… salvo si ya hay algo escrito.
   * Ese caso sí pregunta: lo que hay en la caja puede ser una respuesta a medias
   * que alguien estaba redactando, y pisarla sin avisar es perder trabajo sin
   * ninguna forma de recuperarlo.
   */
  async function rellenar(clave: ClaveDePlantilla) {
    if (texto.trim()) {
      const seguir = await confirmar({
        titulo: 'Reemplazar lo escrito',
        mensaje: 'Ya hay algo escrito en la caja. Se cambia por el mensaje ya hecho.',
        aceptar: 'Reemplazar',
      });
      if (!seguir) return;
    }
    setTexto(textoParaElPanel(clave, citaParaElTexto(hilo?.cita ?? null)));
    setErrorDeEnvio(null);
    /*
     * La cita elegida antes se SUELTA al escribir otra plantilla. El texto que
     * acaba de caer en la caja trae sus huecos otra vez, así que lo que había
     * elegido recepción ya no está puesto en ninguna parte; dejarla pendiente
     * agendaría una cita que no se nombra en el mensaje que se va a mandar.
     */
    setCitaPorAgendar(null);
  }

  /**
   * Lo que eligió el diálogo de los huecos: se escribe en el texto y, si hay
   * hora, queda una cita pendiente de crear.
   *
   * La sustitución la hace `rellenarHuecos` sobre el texto que hay EN ESE
   * MOMENTO, no sobre el que había al abrir el diálogo: mientras estaba abierto
   * nadie pudo escribir en la caja, pero el refresco automático sigue corriendo
   * y la regla de esta pantalla es que lo único que es verdad es lo que está
   * escrito.
   */
  function completar(elegido: RellenoElegido) {
    setTexto((actual) => rellenarHuecos(actual, elegido.datos));
    setCitaPorAgendar(elegido.cita);
    setCompletando(false);
    setErrorDeEnvio(null);
  }

  /**
   * Manda una de las tres plantillas aprobadas, con la ventana ya cerrada.
   *
   * Esto SÍ envía al pulsar, así que pregunta antes y la pregunta dice los datos
   * exactos que van a salir. No es un trámite: es la única oportunidad de ver qué
   * se manda, porque una plantilla no pasa por la caja de texto. Y la cita que
   * nombra la pregunta es la misma que el servidor va a usar para rellenar las
   * tres variables —las dos salen del `GET` de esta conversación—, así que lo que
   * se lee en la pregunta es literalmente lo que va a recibir el paciente.
   */
  async function enviarPlantilla(clave: ClaveDePlantilla) {
    const cita = hilo?.cita;
    if (!hilo || !cita || enviandoPlantilla) return;

    const seguro = await confirmar({
      titulo: PLANTILLAS[clave].etiqueta,
      mensaje:
        `Se le manda ahora mismo a ${comoSeLlama(hilo)}, por su cita de ${cita.tratamiento} ` +
        `del ${formatDateTime(cita.cuando)}.\n\n` +
        'El mensaje no se puede cambiar ni retirar después.',
      aceptar: 'Enviar',
    });
    if (!seguro) return;

    setEnviandoPlantilla(clave);
    setErrorDeEnvio(null);
    setAviso(null);
    try {
      const salida = await api.post<{ aviso: string | null }>(
        `/api/whatsapp/conversaciones/${encodeURIComponent(telefono)}/plantilla`,
        { plantilla: clave },
      );

      /*
       * Se confirma en voz alta. Con una plantilla no hay caja que se vacíe ni
       * texto que desaparezca, así que sin esta frase no habría NINGUNA señal de
       * que el aviso salió — y lo que hace alguien que no ve señal es volver a
       * pulsar. El `aviso` del servidor, si viene, dice qué quedó a medias.
       */
      setAviso(
        [`Listo: le llegó el aviso de «${PLANTILLAS[clave].etiqueta.toLowerCase()}».`, salida.aviso]
          .filter(Boolean)
          .join(' '),
      );

      await cargar();
      onCambio();
    } catch (caught) {
      setErrorDeEnvio(caught instanceof Error ? caught.message : 'No pudimos mandar el aviso');
    } finally {
      setEnviandoPlantilla(null);
    }
  }

  /**
   * Manda lo escrito por la Cloud API.
   *
   * Lo escrito NO se borra hasta que el servidor confirma que salió. Un error
   * de Meta con la caja vacía es lo peor que podía pasar aquí: el mensaje no
   * llegó, el texto se perdió, y recepción no tiene forma de saber cuál de las
   * dos cosas ocurrió.
   */
  async function enviar() {
    const limpio = texto.trim();
    if (!limpio || enviando) return;
    /*
     * CON EL DIÁLOGO DE LOS HUECOS ABIERTO NO SE MANDA NADA.
     *
     * Es el último cerrojo del fallo del teclado. El diálogo ya se queda el foco
     * y atiende su propio Enter, y la caja de texto de detrás está desactivada
     * mientras está abierto, así que esto no debería poder pasar; está escrito
     * igual porque lo que se juega es un WhatsApp que no se puede retirar, y
     * porque la persona que está eligiendo una hora en el diálogo no ha pedido
     * mandar nada todavía.
     */
    if (completando) return;

    /*
     * El cortafuegos de los huecos, y lo que permite que los botones rápidos
     * rellenen una plantilla incompleta cuando la conversación no tiene cita: un
     * «[DÍA Y HORA DE LA CITA]» nunca sale al paciente, se convierte en este
     * aviso. Va aquí y no solo en el `disabled` del botón porque Enter también
     * envía, y porque el texto se puede pegar desde cualquier sitio.
     */
    const faltan = huecosQueFaltan(limpio);
    if (faltan.length > 0) {
      setErrorDeEnvio(
        `Falta completar ${faltan.join(' y ')} en el mensaje. Reemplaza eso por los datos de la ` +
          'cita antes de enviarlo.',
      );
      return;
    }

    /*
     * LA PREGUNTA DE ANTES DE CREAR LA CITA.
     *
     * Crear una cita cambia la agenda de la doctora, y a diferencia del mensaje
     * —que se puede leer entero en la caja antes de mandarlo— la cita no se ve
     * en ninguna parte hasta que existe. Así que se enseña el resumen de lo que
     * se va a crear: paciente, tratamiento, día y hora. Es además el único sitio
     * donde se nota si el texto del mensaje y la cita elegida no coinciden,
     * porque la fecha que se lee aquí es la de la CITA, no la del texto.
     *
     * Va con el mismo diálogo que los botones de plantilla de esta pantalla
     * —el otro gesto que no se puede deshacer— y no ocupa ni un píxel del
     * bloque de abajo, que es el recurso escaso de aquí.
     */
    if (citaPorAgendar) {
      /*
       * El texto se arma en `pacienteDeLaCita.ts` y no aquí, y eso viene de dos
       * fallos que tuvo escrito a mano: enseñaba el teléfono SIN el indicativo
       * —«+3009100026», porque formateaba antes de normalizar— y no decía a
       * quién se le manda el mensaje, que desde que el paciente se elige de una
       * ficha puede ser otra persona distinta. Los dos están explicados allí, y
       * allí se pueden probar: este texto es el único sitio donde alguien ve qué
       * se va a crear antes de que exista.
       */
      const seguro = await confirmar({
        titulo: 'Agendar la cita y enviar',
        mensaje: textoDeLaPreguntaDeAgendar(citaPorAgendar, {
          quien: hilo ? comoSeLlama(hilo) : telefono,
          telefonoReal: hilo?.telefonoReal ?? null,
        }),
        aceptar: 'Agendar y enviar',
      });
      if (!seguro) return;
    }

    setEnviando(true);
    setErrorDeEnvio(null);
    setAviso(null);
    try {
      const salida = await api.post<{
        guardado: boolean;
        atendida: boolean;
        aviso: string | null;
        cita: { id: string; cuando: string } | null;
      }>(`/api/whatsapp/conversaciones/${encodeURIComponent(telefono)}`, {
        texto: limpio,
        /*
         * La cita va en la MISMA petición que el texto. El orden —primero
         * agendar, después enviar— lo impone el servidor, y eso es a propósito:
         * encadenado aquí con dos llamadas, un `await` mal puesto o un refresco
         * a medias podría mandar el mensaje antes de que la cita existiera, y lo
         * que queda prometido por WhatsApp no se puede retirar. El razonamiento
         * completo está en `citaDeLaConversacion.ts`.
         */
        ...(citaPorAgendar ? { cita: citaPorAgendar.envio } : {}),
      });

      setTexto('');
      /* La cita ya está creada: no puede volver a agendarse con el envío siguiente. */
      setCitaPorAgendar(null);
      /*
       * El caso raro pero real: Meta aceptó el mensaje y la base no pudo con lo
       * que venía después —registrar la fila del hilo, o sacar la conversación
       * de la bandeja—. No es un error, porque el paciente lo recibió, pero
       * tampoco se puede callar: en el primer caso el hilo queda incompleto y en
       * el segundo la conversación va a seguir apareciendo como pendiente, y
       * quien la vuelva a abrir la contestaría otra vez.
       *
       * Se enseña el aviso SIEMPRE que venga, sin mirar `guardado`. Antes se
       * condicionaba a que el guardado hubiera fallado, y eso dejaba muda la
       * otra mitad: el servidor avisaba de que no se pudo marcar y la pantalla
       * no lo pintaba.
       */
      /*
       * Se confirma la cita EN VOZ ALTA cuando se agendó una.
       *
       * Sin esto la única señal de que la cita existe sería que la banda verde
       * «agendó…» apareciera sola al refrescarse el hilo, y eso tarda hasta
       * quince segundos: en ese rato, lo que hace quien no ve ninguna señal es
       * volver a agendarla. Se junta con el aviso del servidor —si vino— porque
       * los dos hablan de lo mismo: qué quedó hecho.
       */
      setAviso(
        [
          salida.cita ? 'Listo: la cita quedó agendada y el mensaje salió.' : null,
          salida.aviso,
        ]
          .filter(Boolean)
          .join(' ') || null,
      );

      await cargar();
      onCambio();
    } catch (caught) {
      /*
       * EL CASO QUE NO SE PUEDE CONFUNDIR: la cita se creó y el mensaje no
       * salió.
       *
       * El servidor lo dice en el detalle del error (`citaCreada`) y lo
       * importante aquí es SOLTAR la cita pendiente. Si se quedara puesta, el
       * reintento más natural del mundo —volver a darle a «Enviar»— crearía una
       * segunda cita a la misma hora, y eso es un paciente duplicado en la
       * agenda por culpa de un fallo de Meta. El texto del error ya explica que
       * la cita está hecha y que no hay que repetirla; esto lo hace imposible.
       *
       * El texto escrito NO se borra, aquí tampoco: el mensaje no salió y es lo
       * único que queda por hacer.
       */
      if (caught instanceof ApiError) {
        const detalle = caught.details as unknown as { citaCreada?: boolean } | undefined;
        if (detalle?.citaCreada) setCitaPorAgendar(null);
      }

      setErrorDeEnvio(
        caught instanceof Error ? caught.message : 'No pudimos enviar el mensaje',
      );
    } finally {
      setEnviando(false);
    }
  }

  /*
   * Al fondo del hilo cuando cambia el número de mensajes, PERO SOLO SI YA
   * ESTABA ABAJO.
   *
   * Una conversación se lee por el final, y después de contestar lo que interesa
   * ver es la respuesta que acaba de salir y no el «hola» de hace dos días: de ahí
   * el salto al fondo, que estaba bien cuando el hilo solo cambiaba porque alguien
   * acababa de contestar.
   *
   * Ahora el hilo se refresca solo cada quince segundos, y bajar al fondo sin
   * preguntar significa que a quien esté leyendo hacia arriba —buscando qué dijo
   * el paciente hace dos días, que es justo para lo que se abre esta pantalla— se
   * le va el texto de debajo de los dedos cada vez que entra un mensaje. Así que
   * solo se baja si ya estaba abajo, que es cuando bajar es lo que la persona
   * quiere.
   *
   * El margen de 60 px es porque «abajo del todo» no es un número exacto: un
   * scroll con inercia en el celular se para a unos pocos píxeles del final.
   */
  const estabaAbajo = useRef(true);
  const cuantosMensajes = hilo?.mensajes.length ?? 0;
  useEffect(() => {
    const caja = fondoDelHilo.current;
    if (caja && estabaAbajo.current) caja.scrollTop = caja.scrollHeight;
  }, [cuantosMensajes]);

  const quien = hilo ? comoSeLlama(hilo) : 'la conversación';
  const sePuedeEscribir = ventanaAbierta(hilo?.ventana);
  const huecosPendientes = huecosQueFaltan(texto);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Conversación con ${quien}`}
      /*
       * En el celular ocupa la pantalla entera y en escritorio es una ficha
       * centrada. Recepción mira esto desde el móvil: un diálogo con márgenes
       * en una pantalla de 360 px deja el hilo en una columna de texto
       * inservible.
       */
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-brand-900/50 backdrop-blur-sm sm:items-center sm:p-5"
    >
      {/*
        ALTO DEFINIDO, y aquí está la causa de verdad de que el hilo se viera
        en una franja de dos renglones. Antes era `sm:h-auto sm:max-h-[90vh]`:
        en escritorio el alto del diálogo lo ponía su contenido. Y el hilo es
        `flex-1`, que en Tailwind es `flex: 1 1 0%` —base CERO—, así que en un
        contenedor de alto automático no hay «espacio sobrante» que repartirle:
        el hilo se quedaba en su mínimo y el alto de la ficha lo decidían la
        cabecera y el bloque de contestar. Por eso crecía el de abajo y el de
        arriba no: no es que le robara sitio, es que el hilo nunca tuvo ninguno.

        Está medido en un navegador de verdad, con el CSS de este proyecto: con
        `h-auto` el hilo salía a 108 px pasara lo que pasara; con el alto fijo,
        a 341 px con la caja vacía y 335 con un mensaje largo escrito.

        El 92 % de la ventana, sin pasar de 52rem. En el móvil ya era `h-full`,
        que es lo mismo dicho de otra forma, y por eso allí se veía algo mejor.

        DE `min(90vh,46rem)` A `min(92vh,52rem)`, y el segundo número es el que
        cambia las cosas. El tope de 46rem —736 px— estaba puesto «para que en
        un monitor grande no quede una columna larguísima», y el efecto medido
        en el monitor de la clínica era el contrario: la ventana se quedaba en
        736 px dentro de una pantalla de 1080 y el hilo, que es lo último que
        reparte, acababa con 247 px. Una conversación no es una columna de
        texto que se lea de lejos: es un chat, y de un chat se quiere ver lo
        más posible.

        Medido con el CSS compilado del proyecto, en 1920×1080: el hilo pasa de
        247 px —dos burbujas— a 653 px —siete—. En un portátil de 800 px manda
        el 92vh y pasa de 231 a 373. El banco de medida y los números están en
        `/var/tmp/shots/chat2.html`.
      */}
      <div className="flex h-full w-full max-w-2xl flex-col overflow-hidden bg-surface sm:h-[min(92vh,52rem)] sm:rounded-3xl">
        {/* ---- Cabecera: quién es y qué hay que hacer ------------------- */}
        <div className="shrink-0 border-b border-line px-4 py-3 sm:px-6 sm:py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate font-display text-lg leading-tight">{quien}</h2>
              {/*
                El número, o la verdad de que no hay número. Mientras carga no
                se escribe nada: antes aquí salía `formatPhone(telefono)`, que
                con un BSUID pintaba un teléfono falso incluso antes de que
                llegara la respuesta del servidor.
              */}
              {hilo && (
                <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
                  {hilo.esBsuid && <PhoneOff className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />}
                  {comoSeVeElNumero(hilo.telefonoReal)}
                  {hilo.linea && (
                    <span className="text-xs">
                      · {hilo.linea.toLowerCase() === 'doctora' ? 'WhatsApp de la doctora' : `WhatsApp del ${hilo.linea.toLowerCase()}`}
                    </span>
                  )}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {esDeSoporte && <BotonRevisarBot abierto={revisando} onClick={() => setRevisando((v) => !v)} />}
              <button
                ref={botonCerrar}
                type="button"
                onClick={onCerrar}
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-brand-50"
              >
                {/* La flecha en móvil, la X en escritorio: en el celular esto es
                    una pantalla a la que se «vuelve», no una ventana que se cierra. */}
                <ArrowLeft className="h-5 w-5 sm:hidden" strokeWidth={1.8} aria-hidden />
                <X className="hidden h-5 w-5 sm:block" strokeWidth={1.8} aria-hidden />
                <span className="sr-only">Cerrar la conversación</span>
              </button>
            </div>
          </div>

          {esDeSoporte && revisando && <PanelRevisionDelBot clave={telefono} />}

          {hilo?.pendiente && hilo.motivo && (
            <p className="mt-3 flex items-start gap-2 rounded-2xl bg-accent-100/60 px-4 py-3 text-sm leading-relaxed text-accent-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
              <span className="font-medium">{hilo.motivo}</span>
            </p>
          )}
        </div>

        {/* ---- El hilo --------------------------------------------------- */}
        <div
          ref={fondoDelHilo}
          /* Se recuerda si está abajo del todo para no robarle el scroll a nadie
             cuando el refresco automático traiga un mensaje nuevo. */
          onScroll={(evento) => {
            const caja = evento.currentTarget;
            estabaAbajo.current = caja.scrollHeight - caja.scrollTop - caja.clientHeight < 60;
          }}
          className="min-h-0 flex-1 overflow-y-auto bg-cream/40 px-4 py-4 sm:px-6"
        >
          {cargando && (
            <p className="flex items-center gap-2 py-10 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Cargando la conversación…
            </p>
          )}

          {error && (
            <p className="rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
          )}

          <ul className="space-y-4">
            {hilo?.mensajes.map((mensaje) => (
              <li key={mensaje.id} className="space-y-2">
                {/*
                  Lo que dijo la persona, a la izquierda. Las filas del panel
                  NO llevan burbuja izquierda: no son un mensaje del paciente,
                  son un turno nuestro, y pasarlas por `loQueDijo` pintaría un
                  «Mandó algo que no sabemos leer (panel)» encima de nuestra
                  propia respuesta.
                */}
                {!mensaje.esNuestra && (
                  <div className="flex justify-start">
                    <div className="max-w-[85%] rounded-2xl rounded-bl-sm bg-surface px-4 py-3 shadow-sm">
                      {mensaje.archivo && (
                        <div className="mb-2">
                          <ArchivoDelMensaje archivo={mensaje.archivo} />
                        </div>
                      )}
                      {(!mensaje.archivo || mensaje.texto?.trim()) && (
                        <p className="whitespace-pre-line text-sm leading-relaxed text-ink/85">
                          {loQueDijo(mensaje)}
                        </p>
                      )}
                      <p className="mt-1.5 flex items-center gap-1.5 text-[0.7rem] text-muted">
                        <User className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                        {formatDateTime(mensaje.enviadoEn)}
                        {mensaje.necesitaPersona && (
                          <span className="ml-1 rounded-full bg-accent-100 px-2 py-0.5 font-medium text-accent-700">
                            {mensaje.atendidoEn ? 'escalado · atendido' : 'escalado'}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                )}

                {/* Lo que se contestó a ESE mensaje, a la derecha. Puede no
                    haber nada: una foto que el bot no supo leer, o un fallo de
                    Groq. Y puede haberlo escrito una persona desde el panel,
                    que es lo que distingue la firma de abajo: decir «contestó
                    el bot» debajo de algo que escribió Ivonne a mano haría que
                    nadie se fiara de ninguna de las dos firmas. */}
                {mensaje.aviso ? (
                  <div className="flex justify-end">
                    <TarjetaDeAviso
                      aviso={mensaje.aviso}
                      enviadoEn={mensaje.enviadoEn}
                      atendidoPor={mensaje.atendidoPor}
                      entrega={mensaje.entrega}
                    />
                  </div>
                ) : mensaje.respuesta && (
                  <div className="flex justify-end">
                    <div
                      className={`max-w-[85%] rounded-2xl rounded-br-sm px-4 py-3 text-white ${
                        mensaje.delPanel ? 'bg-leaf-700' : 'bg-brand-700'
                      }`}
                    >
                      <p className="whitespace-pre-line text-sm leading-relaxed">
                        {mensaje.respuesta}
                      </p>
                      <p className="mt-1.5 flex items-center gap-1.5 text-[0.7rem] text-white/70">
                        {mensaje.esRecordatorio ? (
                          <>
                            <Bell className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                            Aviso automático · {formatDateTime(mensaje.enviadoEn)}
                          </>
                        ) : mensaje.esAvisoAlEquipo ? (
                          <>
                            <Bot className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                            Aviso del bot · {formatDateTime(mensaje.enviadoEn)}
                          </>
                        ) : mensaje.esDelEquipo ? (
                          <>
                            <User className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                            Respuesta del equipo, enviada por el bot · {formatDateTime(mensaje.enviadoEn)}
                          </>
                        ) : mensaje.esHistorial ? (
                          <>
                            <User className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                            Contestó el centro · {formatDateTime(mensaje.enviadoEn)}
                          </>
                        ) : mensaje.delPanel ? (
                          <>
                            <User className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                            Contestó {mensaje.atendidoPor ?? 'alguien del centro'} ·{' '}
                            {formatDateTime(mensaje.enviadoEn)}
                          </>
                        ) : (
                          <>
                            <Bot className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                            Contestó el bot
                          </>
                        )}
                        {mensaje.esNuestra && !mensaje.esHistorial && <EstadoDeEntrega entrega={mensaje.entrega} />}
                      </p>
                      {mensaje.entrega?.estado === 'failed' && (
                        <p className="mt-2 rounded-lg bg-white/90 px-2.5 py-1.5 text-[0.75rem] font-medium text-red-700">
                          No le llegó: {mensaje.entrega.motivo}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {!mensaje.delPanel && mensaje.necesitaPersona && mensaje.atendidoEn && (
                  <p className="text-center text-[0.7rem] text-muted">
                    Atendido por {mensaje.atendidoPor ?? 'alguien del centro'} ·{' '}
                    {formatDateTime(mensaje.atendidoEn)}
                  </p>
                )}
              </li>
            ))}
          </ul>

          {!cargando && hilo?.mensajes.length === 0 && (
            <p className="py-10 text-center text-sm text-muted">
              Esta conversación no tiene mensajes guardados.
            </p>
          )}

          {/*
            LA CITA DE ESTA CONVERSACIÓN, DENTRO DEL HILO.

            Vivía abajo, en el bloque de contestar, fija y quitándole dos o tres
            renglones a la conversación en todas las conversaciones que tienen
            cita —que son casi todas—. Y el dueño mandó la captura: se veía un
            mensaje y medio.

            Aquí abajo del todo tiene además más sentido del que tenía allí: es
            algo que PASÓ en esta conversación, al final, como el último turno.
            Se lee en orden con lo demás, se va con el scroll como se va todo lo
            de arriba, y el sitio que ocupaba se lo queda el hilo.
          */}
          {hilo?.cita && (
            <Link
              href={`/admin/citas?fecha=${hilo.cita.dia}`}
              className={`mt-4 flex items-center gap-2 rounded-2xl border px-4 py-3 text-sm transition-colors ${
                esCitaVigente(hilo.cita.estado)
                  ? 'border-leaf-300 bg-leaf-100/50 text-ink hover:bg-leaf-100'
                  : 'border-accent-300 bg-accent-100/60 text-accent-700 hover:bg-accent-100'
              }`}
            >
              <CalendarCheck
                className={`h-4 w-4 shrink-0 ${
                  esCitaVigente(hilo.cita.estado) ? 'text-leaf-700' : 'text-accent-700'
                }`}
                strokeWidth={1.8}
                aria-hidden
              />
              <span className="min-w-0">
                {hilo.cita.agendoElBot ? 'El bot agendó' : 'Cita de'}{' '}
                <strong className="font-medium">{hilo.cita.tratamiento}</strong> el{' '}
                {formatDateTime(hilo.cita.cuando)}
                {esCitaVigente(hilo.cita.estado) ? (
                  <> — ver en la agenda</>
                ) : (
                  <>
                    , pero esa cita está{' '}
                    <strong className="font-medium">{comoSeLlamaElEstado(hilo.cita.estado)}</strong>:
                    los botones de abajo ya no la usan — ver en la agenda
                  </>
                )}
              </span>
            </Link>
          )}
        </div>

        {/* ---- Qué se puede hacer con ella -------------------------------

            `max-h-[50vh]` con su propia barra, y no `shrink-0` a secas. Es el
            segundo cerrojo del mismo problema: con el alto de la ficha ya
            definido, el hilo tiene su sitio garantizado mientras lo de aquí
            abajo no se desborde, y esto es lo que impide que se desborde
            cuando se juntan varias cosas —el aviso de que no hay conexión, el
            enlace a la cita, el aviso de que el mensaje salió pero no quedó
            guardado— encima de los botones y la caja.

            En vh y no en porcentaje: un porcentaje dentro de un contenedor
            flexible no siempre resuelve, y lo que se quiere decir aquí es
            «nunca más de tanto de pantalla», que es literalmente una medida de
            la ventana.

            DE 50vh A 38vh, y el porqué está en la captura del dueño: con el
            tope en la mitad, este bloque podía quedarse con la mitad de la
            ventana y encima tener barra propia, así que se veían DOS zonas
            desplazables pegadas —eso es el «al scrolear se ve raro»—. Con la
            banda de la cita fuera y la caja de escribir en un renglón, lo de
            aquí abajo cabe de sobra en 38vh y su barra deja de aparecer salvo
            cuando se juntan de verdad tres avisos, que es para lo que está.
        */}
        <div className="max-h-[38vh] shrink-0 space-y-3 overflow-y-auto border-t border-line px-4 py-3 sm:px-6 sm:py-4">
          {aviso && (
            <p className="rounded-2xl bg-brand-50 px-4 py-3 text-sm text-brand-800">{aviso}</p>
          )}

          {/*
            La pantalla dejó de actualizarse sola. No va en rojo: no hay nada roto
            ni nada que arreglar aquí. Lo que dice es «esto puede estar viejo», que
            es lo único que hace falta saber para no dar por contestada una
            conversación que acaba de recibir otro mensaje.
          */}
          {sinConexion && (
            <p className="flex items-start gap-2 rounded-2xl bg-accent-100/60 px-4 py-3 text-sm leading-relaxed text-accent-700">
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
              <span>
                No estamos pudiendo comprobar si entraron mensajes nuevos. Lo que ves puede estar
                desactualizado; se sigue intentando solo.
              </span>
            </p>
          )}

          {/*
            La banda de la cita ESTABA AQUÍ y se movió al final del hilo. Dos
            motivos, y el segundo es el que la movió:

              · Ocupaba dos o tres renglones FIJOS en casi todas las
                conversaciones, y este bloque es el que le quita sitio al hilo.
                Con la captura del dueño delante, la conversación se veía en
                franja de un mensaje y medio.
              · Es algo que PASÓ en la conversación, no algo que se pueda hacer
                con ella. Dentro del hilo se lee en su orden y se va con el
                scroll; aquí abajo era un rótulo permanente.

            Sigue diciendo en voz alta cuándo la cita ya no está vigente, que es
            lo que se arregló cuando se pintaba siempre en verde.
          */}

          {/* ---- Contestar -------------------------------------------------
              Aquí está el cambio de fondo de esta pantalla: el mensaje sale
              por la Cloud API, desde el número del centro, y queda guardado.
              Lo que se puede hacer depende de la ventana de 24 h de Meta, y
              los dos lados se dicen en voz alta porque la diferencia no es
              evidente para quien atiende: no es que el panel no quiera
              mandarlo, es que Meta lo rechaza.
          */}
          {hilo && sePuedeEscribir && (
            <form
              onSubmit={(evento) => {
                /*
                 * `preventDefault` SIEMPRE, lo primero y sin condiciones: lo que
                 * no se puede permitir nunca es que el navegador recargue la
                 * página con el mensaje a medio escribir, que es lo que hace un
                 * formulario que se envía de verdad.
                 */
                evento.preventDefault();
                void enviar();
              }}
              className="space-y-2"
            >
              <label htmlFor="wa-respuesta" className="field-label">
                Contestar desde el panel
              </label>

              {/* Los botones van ENCIMA de la caja: se eligen antes de escribir, y
                  debajo del botón de enviar nadie los vería. */}
              <BotonesDeTextoRapido ocupado={enviando} onElegir={rellenar} />

              <CampoQueCrece
                id="wa-respuesta"
                /*
                 * La caja CRECE con lo que se escribe, en vez de ocupar ocho
                 * renglones siempre.
                 *
                 * Ocho fijos era el intento anterior de lo mismo —que se pueda
                 * revisar un mensaje largo antes de mandarlo— y estaba mal
                 * medido: ocho renglones VACÍOS, mientras nadie escribe, son
                 * ocho renglones quitados a la conversación, que es lo que hay
                 * que leer para decidir qué contestar.
                 *
                 * UNO en reposo y hasta CUATRO según se escribe.
                 *
                 * Venía de dos y seis, que ya era mejor que los ocho fijos de
                 * antes, y seguía siendo demasiado: el dueño mandó la captura
                 * de la ventana y se veía un mensaje y medio de conversación.
                 * Un renglón vacío es el de cualquier chat del mundo y dice
                 * igual de bien «aquí se escribe»; los otros tres aparecen en
                 * cuanto hacen falta, que es lo que se quería conservar.
                 *
                 * Pasado el tope la caja para de crecer y hace scroll ella, así
                 * que una respuesta larga sigue sin empujar nada fuera de la
                 * pantalla. Y el mensaje de los botones de arriba —el más largo
                 * que se escribe aquí— se revisa igual: se lee desplazándolo
                 * dentro de la caja en vez de desplazando medio diálogo.
                 */
                minimoRenglones={1}
                maximoRenglones={4}
                maxLength={4096}
                value={texto}
                onChange={(evento) => setTexto(evento.target.value)}
                /*
                 * Enter manda y Mayús+Enter hace salto de línea, como en
                 * cualquier chat. Sin esto, quien atiende pulsa Enter esperando
                 * enviar y lo que consigue es un renglón nuevo.
                 */
                onKeyDown={(evento) => {
                  if (evento.key === 'Enter' && !evento.shiftKey) {
                    evento.preventDefault();
                    void enviar();
                  }
                }}
                /*
                 * DESACTIVADA MIENTRAS EL DIÁLOGO DE LOS HUECOS ESTÁ ABIERTO.
                 *
                 * Esta caja manda al pulsar Enter, y está DETRÁS del diálogo. Con
                 * el diálogo abierto no se la ve y nadie quiere escribir en ella,
                 * así que una tecla que acabara aquí solo podría hacer daño: un
                 * Enter mandaría el mensaje a medio completar, con los huecos
                 * dentro, mientras la persona cree que está rellenando un
                 * formulario. Desactivada no recibe ni el foco ni las teclas.
                 */
                disabled={enviando || completando}
                /*
                 * `leading-relaxed` no es estética: `CampoQueCrece` mide el alto
                 * de un renglón con `getComputedStyle().lineHeight`, y `.field`
                 * no fija ninguno, así que el navegador devuelve «normal» —que
                 * no es un número— y el cálculo caería en su valor de reserva.
                 * Con una altura de línea declarada, los topes de 2 y 6
                 * renglones son los que dicen ser.
                 */
                className="field leading-relaxed"
                placeholder="Escribe la respuesta…"
                aria-describedby="wa-ventana"
              />

              {/*
                LA BANDA DE ABAJO: por qué no se puede enviar, el botón, y
                cuánto queda de plazo. Va PEGADA al borde inferior del bloque.

                Sin esto, en cuanto el mensaje es largo —que es justo lo que
                hacen los tres botones de arriba— este bloque llega a su tope,
                empieza a desplazarse por dentro, y lo primero que sale de la
                vista es el botón de enviar. Quien atiende se queda con el
                mensaje escrito y ninguna forma visible de mandarlo: habría que
                descubrir que ESE trozo de la pantalla también se mueve.

                Los dos avisos van DENTRO de la banda, no encima, por lo mismo:
                son la explicación de por qué el botón está apagado, y un motivo
                escondido mientras el botón apagado se ve es peor que ninguno.

                Los márgenes negativos hacen que la banda llegue a los bordes,
                para que el texto que pasa por detrás no asome por los lados ni
                por debajo.
              */}
              <div className="sticky bottom-0 z-10 -mx-4 -mb-3 space-y-2 bg-surface px-4 pb-3 pt-2 sm:-mx-6 sm:-mb-4 sm:px-6 sm:pb-4">
                {/*
                  El aviso de los huecos, solo cuando los hay. Antes vivía
                  arriba, en la explicación de los botones, y estaba siempre a
                  la vista: una advertencia permanente sobre algo que todavía no
                  había pasado, en la pantalla donde el espacio es lo que falta.
                  Dicho cuando el texto de verdad tiene un hueco ocupa dos
                  renglones, y además se entiende, porque se ve el hueco encima.
                */}
                {/*
                  EL AVISO DE LOS HUECOS, QUE AHORA ES UN BOTÓN.

                  Antes decía «complétalos a mano» y había que seleccionar los
                  corchetes con el ratón, borrarlos y escribir encima: cuatro
                  borrados por mensaje y una fecha escrita de una forma distinta
                  cada vez. Ahora el mismo aviso abre el diálogo que los rellena
                  con selectores —el buscador de pacientes, la lista de
                  tratamientos y la grilla de horas libres— y pone el texto con
                  el formato exacto del mensaje automático.

                  Es un BOTÓN y no un bloque nuevo, y eso es la clave de que esto
                  no haya vuelto a dejar el hilo sin sitio: el aviso ya existía y
                  ya ocupaba estos dos renglones. Los selectores salen encima, en
                  su propia ventana, así que el bloque de abajo no gana ni un
                  píxel. El porqué, con las medidas, está en
                  `CompletarHuecosDialog.tsx`.
                */}
                {huecosPendientes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCompletando(true)}
                    className="flex w-full items-start gap-2 rounded-2xl bg-accent-100/60 px-4 py-2.5 text-left text-xs leading-relaxed text-accent-700 transition-colors hover:bg-accent-100"
                  >
                    <PenLine className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                    <span>
                      {huecosPendientes.length === 1 ? 'Falta el dato' : 'Faltan los datos'} de{' '}
                      <strong className="font-medium">{huecosPendientes.join(', ')}</strong>.{' '}
                      <span className="underline underline-offset-2">Toca aquí para elegirlos</span>{' '}
                      y se escriben solos.
                    </span>
                  </button>
                )}

                {/*
                  Lo que se va a AGENDAR al enviar, dicho antes de pulsar.

                  Sale en el sitio donde estaba el aviso de huecos y solo cuando
                  ya no hay huecos, así que las dos cosas nunca se ven a la vez y
                  el alto del bloque no cambia. Y tiene que estar: el botón de
                  abajo pasa a hacer DOS cosas —crear una cita y mandar un
                  mensaje— y un botón que hace algo que no anuncia es un botón que
                  no se pulsa. El «quitar» es para el caso de haberse equivocado
                  de hora sin querer volver a abrir el diálogo entero.
                */}
                {citaPorAgendar && (
                  <p className="flex items-start gap-2 rounded-2xl border border-leaf-300 bg-leaf-100/50 px-4 py-2.5 text-xs leading-relaxed text-ink">
                    <CalendarCheck
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-leaf-700"
                      strokeWidth={1.8}
                      aria-hidden
                    />
                    <span className="min-w-0">
                      Al enviar se <strong className="font-medium">agenda la cita</strong>:{' '}
                      {citaPorAgendar.resumen.tratamiento}, {formatDateTime(citaPorAgendar.resumen.cuando)}
                      .{' '}
                      <button
                        type="button"
                        onClick={() => setCitaPorAgendar(null)}
                        className="underline underline-offset-2"
                      >
                        No agendar
                      </button>
                    </span>
                  </p>
                )}

                {errorDeEnvio && (
                  <p className="field-error mt-0" role="alert">
                    {errorDeEnvio}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    /* También apagado mientras queden huecos sin rellenar. El aviso
                       de `enviar()` cubre el Enter; esto es para que el botón no
                       invite a pulsar algo que va a salir mal.

                       Y apagado con el diálogo de los huecos abierto: un botón
                       desactivado no recibe el foco, así que ni el tabulador ni
                       un Enter perdido pueden activarlo desde detrás del
                       diálogo. */
                    disabled={
                      enviando || completando || !texto.trim() || huecosPendientes.length > 0
                    }
                    className="btn-primary px-4 py-2 text-sm"
                  >
                    {enviando ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    ) : (
                      <Send className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                    )}
                    {/*
                      El botón DICE que va a agendar cuando va a agendar. Un
                      «Enviar por WhatsApp» que además crea una cita en la agenda
                      de la doctora es un botón que hace más de lo que promete, y
                      eso es lo que hace que la gente deje de fiarse de los
                      botones. La frase larga solo sale cuando hay cita
                      pendiente, así que no roba sitio el resto del tiempo.
                    */}
                    {citaPorAgendar ? 'Agendar y enviar' : 'Enviar por WhatsApp'}
                  </button>

                  {/*
                    Cuánto queda de ventana, al lado del botón. No es un dato
                    curioso: con dos horas de margen una respuesta puede esperar
                    a que vuelva la doctora, con diez minutos no.
                  */}
                  <p id="wa-ventana" className="flex items-center gap-1.5 text-xs text-muted">
                    <Clock className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                    {/*
                      «Se puede escribir dentro de 24 horas más» decía justo lo
                      contrario de lo que pasa. En español, «dentro de 24 horas»
                      es «cuando pasen 24 horas», así que la frase se leía como
                      «hasta mañana no puedes escribir» —y quien la leía acababa
                      de mandar un mensaje sin problema—. Lo que de verdad dice
                      el dato es cuánto le QUEDA abierta la ventana.
                    */}
                    {hilo.ventana.cierraEn
                      ? `Puedes escribirle hasta ${formatDateTime(hilo.ventana.cierraEn)} (quedan ${formatRelative(hilo.ventana.cierraEn).replace(/^dentro de /, '')})`
                      : 'Ventana de 24 horas abierta'}
                  </p>
                </div>
              </div>
            </form>
          )}

          {hilo && !sePuedeEscribir && (
            /*
              COMPACTO Y EN GRIS, no en naranja. Era un bloque grande del color
              de los avisos, con tres párrafos, y tapaba media conversación: se
              leía como si algo estuviera roto, cuando es una regla normal de
              WhatsApp. Ahora es una franja corta con los botones a la vista; la
              explicación larga queda plegada en «¿Por qué?» para quien la quiera.
            */
            <div className="rounded-2xl border border-ink/10 bg-surface px-4 py-3 text-sm text-ink/80">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-2">
                  <Clock className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} aria-hidden />
                  {hilo.ventana.ultimoDelPacienteEn
                    ? 'Pasó más de un día sin que escriba: solo se le pueden enviar avisos de cita.'
                    : 'Todavía no ha escrito: solo se le pueden enviar avisos de cita.'}
                </p>
              </div>

              <div className="mt-2.5">
                {/*
                  Con la cita no vigente van APAGADOS, igual que sin cita. Una
                  plantilla no se puede revisar antes de que salga: si se
                  mandara con los datos de una cita cancelada, el paciente
                  recibiría la confirmación de algo que ya no existe y no habría
                  forma de retirarlo.
                */}
                <BotonesDePlantilla
                  cita={esCitaVigente(hilo.cita?.estado) ? hilo.cita : null}
                  enviando={enviandoPlantilla}
                  onEnviar={enviarPlantilla}
                />
              </div>

              {/* El error del envío de la plantilla, pegado a los botones que lo
                  produjeron: con la caja de texto escondida, este es el único
                  sitio donde quien pulsó va a mirar. */}
              {errorDeEnvio && (
                <p
                  className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700"
                  role="alert"
                >
                  {errorDeEnvio}
                </p>
              )}

              <details className="mt-2 text-xs text-muted">
                <summary className="cursor-pointer select-none hover:text-ink">¿Por qué?</summary>
                <p className="mt-1.5 leading-relaxed">
                  {hilo.ventana.ultimoDelPacienteEn
                    ? `Escribió por última vez ${formatRelative(hilo.ventana.ultimoDelPacienteEn)}. `
                    : ''}
                  Cuando pasa más de un día desde el último mensaje de la persona, WhatsApp no
                  deja enviar mensajes escritos a mano, solo los avisos de cita que aprobó. Es una
                  regla de WhatsApp, no del panel. Cuando la persona vuelva a escribir, se le
                  puede contestar normal.{' '}
                  {hilo.telefonoReal
                    ? 'Para otra cosa, escríbele desde el WhatsApp del mostrador o llámala.'
                    : `De esta persona no tenemos teléfono (${SIN_TELEFONO}): para decirle algo distinto hay que esperar a que vuelva a escribir.`}
                </p>
              </details>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {/*
              El enlace `wa.me`, de respaldo y SOLO si hay teléfono.
              `wa.me/CO.1145…` no existe: lleva a una página de error de
              WhatsApp, y era lo que veía recepción cada vez que pulsaba
              «Contestar» en una conversación sin número. Ya no se construye
              cuando no hay nada que poner.
            */}
            {hilo?.telefonoReal && (
              <a
                href={buildWhatsAppLink(hilo.telefonoReal, saludo(hilo.nombre))}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-outline px-4 py-2 text-sm"
              >
                <MessageCircle className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Abrir en mi WhatsApp
              </a>
            )}

            {hilo?.pendiente ? (
              <button
                type="button"
                onClick={() => void marcar(true)}
                disabled={trabajando}
                className="btn-outline px-4 py-2 text-sm sm:ml-auto"
              >
                {trabajando ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <Check className="h-4 w-4" strokeWidth={2} aria-hidden />
                )}
                Marcar como atendida
              </button>
            ) : (
              /* Solo si alguna vez estuvo escalada: devolver a pendientes una
                 conversación que el bot resolvió solo no significa nada. */
              hilo?.mensajes.some((mensaje) => mensaje.necesitaPersona) && (
                <button
                  type="button"
                  onClick={() => void marcar(false)}
                  disabled={trabajando}
                  className="btn-outline px-4 py-2 text-sm sm:ml-auto"
                >
                  {trabajando ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Undo2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                  )}
                  Devolver a pendientes
                </button>
              )
            )}
          </div>
        </div>
      </div>

      {/*
        EL DIÁLOGO DE LOS HUECOS, FUERA DE LA FICHA.

        Va aquí, al final y como hermano del panel, y no dentro del bloque de
        contestar. Dentro habría heredado el `max-h-[50vh]` y el
        `overflow-y-auto` de ese bloque, y una grilla de horarios dentro de una
        caja de media pantalla con su propia barra de desplazamiento es
        exactamente la pantalla que no se puede usar. Fuera es una ventana propia
        encima de todo, con su alto y su barra, y el hilo de debajo no se mueve.

        Se monta solo cuando está abierto: así el buscador de pacientes y la
        grilla de horas no consultan nada —ni una petición— mientras nadie los
        haya pedido.
      */}
      {completando && hilo && (
        <CompletarHuecosDialog
          huecos={huecosPendientes}
          texto={texto}
          telefonoReal={hilo.telefonoReal}
          nombreDelPerfil={hilo.nombre}
          onCerrar={() => setCompletando(false)}
          onAceptar={completar}
        />
      )}
    </div>
  );
}

/**
 * Las pestañas de la pantalla.
 *
 * POR QUÉ HAY TRES Y NO DOS. Lo pedido eran dos —WhatsApp y Web— porque
 * `/admin/mensajes` se entendía como «la bandeja del formulario de la web». Pero
 * esa pantalla tenía DOS pestañas dentro: la bandeja de la web y los
 * recordatorios de mañana, que es desde donde recepción avisa una por una a las
 * personas que tienen cita al día siguiente. Con dos pestañas aquí, los
 * recordatorios se quedaban sin ningún sitio en el panel: una pantalla que se usa
 * todos los días, borrada de rebote al mudar la de al lado.
 *
 * Las otras dos salidas eran peores. Meter los recordatorios DENTRO de la pestaña
 * «Web» habría dejado pestañas dentro de pestañas, que para quien no es de
 * tecnología es un laberinto. Y dejar `/admin/mensajes` viva solo por los
 * recordatorios habría dejado en el menú el ítem que esto venía a quitar.
 *
 * Así que tres pestañas planas, cada una con una cosa y con su propio número de
 * pendientes — el número es la mitad del asunto: es lo que hace que una pestaña
 * que no se ha abierto diga que hay trabajo dentro.
 *
 * Al nivel del módulo, como el resto: definida dentro de la pantalla, React la
 * remontaría en cada render.
 */
const ETIQUETAS: Array<{ valor: Bandeja; etiqueta: string }> = [
  { valor: 'whatsapp', etiqueta: 'WhatsApp' },
  { valor: 'web', etiqueta: 'Web' },
  { valor: 'recordatorios', etiqueta: 'Recordatorios' },
];

function Pestanas({
  bandeja,
  pendientes,
  onElegir,
}: {
  bandeja: Bandeja;
  pendientes: Record<Bandeja, number>;
  onElegir: (valor: Bandeja) => void;
}) {
  return (
    /* `overflow-x-auto`: tres pestañas con sus números no caben en 360 px de
       ancho, y sin esto la tercera se sale de la pantalla en el celular. */
    <div className="mt-6 flex gap-1 overflow-x-auto border-b border-line">
      {ETIQUETAS.map(({ valor, etiqueta }) => (
        <button
          key={valor}
          type="button"
          onClick={() => onElegir(valor)}
          aria-current={bandeja === valor ? 'page' : undefined}
          className={`-mb-px flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
            bandeja === valor
              ? 'border-brand-700 text-brand-800'
              : 'border-transparent text-ink/60 hover:text-brand-800'
          }`}
        >
          {etiqueta}
          {pendientes[valor] > 0 && (
            <span className="rounded-full bg-red-500 px-2 py-0.5 text-xs font-semibold text-white">
              {pendientes[valor]}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export default function WhatsappPage() {
  const [items, setItems] = useState<Conversacion[]>([]);
  const [total, setTotal] = useState(0);
  const [sinAtender, setSinAtender] = useState(0);
  const [soloPendientes, setSoloPendientes] = useState(false);
  const [busqueda, setBusqueda] = useState('');
  /* Importar un chat exportado del celular (26/12). */
  const [importando, setImportando] = useState(false);
  const [cuantas, setCuantas] = useState(DE_ENTRADA);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /*
   * «Ya la había atendido Ivonne» no es un error y no puede salir en rojo: no
   * hay nada que arreglar, es información que evita la segunda llamada al
   * mismo paciente. Va en su propio aviso.
   */
  const [aviso, setAviso] = useState<string | null>(null);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [marcando, setMarcando] = useState<string | null>(null);
  /*
   * Misma tranca que en Por cobrar: hasta que no se ha mirado la dirección no
   * se pide nada, para no gastar una consulta sin filtro que haya que abortar
   * un render después.
   */
  const [direccionLeida, setDireccionLeida] = useState(false);

  /** Qué pestaña se ve. Puede venir en la dirección: ver más abajo. */
  const [bandeja, setBandeja] = useState<Bandeja>('whatsapp');
  const [pendientesWeb, setPendientesWeb] = useState(0);
  const [pendientesRecordatorio, setPendientesRecordatorio] = useState(0);

  /**
   * Las conversaciones donde entró algo nuevo desde la última vez que se miró.
   *
   * Es lo que resuelve el caso que pidió el dueño: estar leyendo una conversación
   * —o la lista— y que entre un mensaje de OTRA persona. Sin esto, el refresco
   * automático cambiaría el orden de la lista en silencio y la novedad se vería
   * solo si a alguien le llama la atención que las tarjetas se movieron.
   */
  const [conNovedad, setConNovedad] = useState<Set<string>>(new Set());
  /**
   * Lo último que se vio de cada conversación, para poder saber qué es nuevo.
   *
   * En una referencia y no en el estado: cambia en cada carga y no se pinta, así
   * que ponerlo en el estado sería un render de más cada quince segundos.
   */
  const ultimoVisto = useRef(new Map<string, number>());
  /*
   * La conversación abierta, en una referencia ADEMÁS del estado. `cargar` no
   * puede depender de ella —cambiaría de identidad al abrir el hilo y dispararía
   * una consulta— y a la vez necesita saberla para no marcar como «nuevo» lo que
   * la propia recepcionista acaba de escribir en la conversación que tiene
   * delante.
   */
  const abiertaRef = useRef<string | null>(null);
  abiertaRef.current = abierta;

  /** Varios fallos seguidos del refresco. Ver el `useRefrescoPeriodico` de abajo. */
  const [sinConexion, setSinConexion] = useState(false);

  /*
   * De la dirección se lee `pendientes` y `bandeja`, y NADA MÁS. En concreto no se
   * lee la búsqueda: aquí se busca por número de teléfono y por nombre de perfil,
   * y eso son datos de una paciente que acabarían en el historial del navegador
   * del mostrador. Nadie navega hasta aquí con una búsqueda hecha —el asistente
   * solo sabe traer a la pantalla—, así que no se pierde nada.
   *
   * `bandeja` es lo que hace que la redirección de `/admin/mensajes` funcione: esa
   * dirección vieja manda a `/admin/whatsapp?bandeja=web`, y sin leer el parámetro
   * aterrizaría en la pestaña de WhatsApp, con los mensajes de la web a un clic de
   * distancia que nadie sabe que hay que dar. Sirve además para enlazar la pestaña
   * desde cualquier otro sitio.
   *
   * Se asigna siempre, también con la dirección vacía, porque un aviso del
   * asistente sin parámetros es «llévame a whatsapp» y tiene que soltar el
   * filtro que quedó puesto de antes. Al montar con la dirección vacía el hook
   * no llama aquí, así que entrar por el menú no pisa nada.
   */
  useParametrosDeLaUrl((parametros) => {
    setSoloPendientes(siDice(parametros, 'pendientes'));
    setBusqueda('');

    const pedida = parametros.get('bandeja');
    setBandeja(pedida === 'web' || pedida === 'recordatorios' ? pedida : 'whatsapp');

    /* `?chat=<número>` abre esa conversación: es el enlace del aviso al equipo. */
    const chat = parametros.get('chat');
    if (chat) setAbierta(chat);
  });

  useEffect(() => setDireccionLeida(true), []);

  /** El número de la pestaña «Recordatorios», que no se monta hasta que se abre. */
  const contarRecordatorios = useCallback(async () => {
    try {
      const r = await api.get<{ pendientes: number }>('/api/appointments/recordatorios');
      setPendientesRecordatorio(r.pendientes ?? 0);
    } catch {
      // Un contador que no carga no puede romper la pantalla.
    }
  }, []);

  /**
   * Los números de las otras dos pestañas, al entrar.
   *
   * Hacen falta aquí y no solo dentro de cada pestaña: una pestaña que no se ha
   * abierto no ha cargado nada, y entonces su número sería un 0 — justo el número
   * que hace que nadie la abra. El de la web se pide con `take=1` porque de esa
   * lista solo interesa el contador, y mandar cien mensajes de pacientes al
   * navegador para pintar un número sería traerse datos para nada.
   */
  useEffect(() => {
    void contarRecordatorios();
    void api
      .get<{ sinAtender: number }>('/api/contact-messages?handled=false&take=1')
      .then((r) => setPendientesWeb(r.sinAtender ?? 0))
      .catch(() => {});
  }, [contarRecordatorios]);

  /**
   * Trae la lista. `silencioso` distingue el refresco automático de un cambio de
   * filtro.
   *
   * En silencioso no se enciende el «Cargando…» —cada quince segundos la pantalla
   * parpadearía— y el fallo se vuelve a lanzar en vez de pintarse en rojo: quien
   * decide si un fallo merece un aviso es el refresco, que es el único que sabe si
   * es el primero o el tercero seguido.
   */
  const cargar = useCallback(
    async (signal?: AbortSignal, silencioso = false) => {
      if (!silencioso) setCargando(true);
      try {
        const parametros = new URLSearchParams({ take: String(cuantas) });
        if (soloPendientes) parametros.set('pendientes', 'true');
        if (busqueda.trim()) parametros.set('q', busqueda.trim());

        const datos = await api.get<{
          items: Conversacion[];
          total: number;
          sinAtender: number;
        }>(`/api/whatsapp/conversaciones?${parametros}`, { signal });

        const lista = datos?.items ?? [];
        setItems(lista);
        setTotal(datos?.total ?? 0);
        setSinAtender(datos?.sinAtender ?? 0);
        setError(null);

        /*
         * Qué entró desde la última vez, para el aviso de «Nuevo».
         *
         * Se compara el instante del último mensaje DE LA PERSONA con el que se vio
         * antes. Se usa `ultimoDelPacienteEn` y no `ultimoEn` porque lo segundo se
         * mueve también con nuestras propias respuestas: con `ultimoEn`, una
         * compañera contestando desde el otro mostrador marcaría la conversación
         * como si el paciente hubiera escrito. El campo se añadió al endpoint de la
         * lista justo para esto.
         *
         * SOLO SE MARCA EN LOS REFRESCOS SILENCIOSOS, y esa es la regla que quita
         * todos los falsos avisos de golpe. Una carga que pidió la persona —entrar a
         * la pantalla, cambiar el filtro, buscar, volver de contestar— es una carga
         * que está mirando: ahí no hay nada que señalarle, lo tiene delante. Y marcar
         * en esas haría daño de dos maneras: al entrar saldría la lista entera
         * marcada, y al soltar el filtro de pendientes saldrían marcadas todas las
         * que el filtro escondía, que no son nuevas: son las que no se estaban
         * viendo.
         *
         * Y la conversación ABIERTA no se marca aunque entre algo: ahí se está
         * leyendo, y el mensaje aparece solo en el hilo.
         *
         * La memoria se ACTUALIZA, no se reemplaza. Una conversación que se cae de
         * la lista por un filtro o por el tope de treinta sigue recordada, así que
         * cuando vuelva no se confunda con una nueva. Crece con el número de
         * conversaciones distintas que se han visto en esta visita a la pantalla, que
         * son decenas.
         */
        const vistos = ultimoVisto.current;
        const nuevas: string[] = [];

        for (const conversacion of lista) {
          // Sin ningún mensaje entrante no hay nada que pueda ser nuevo todavía.
          if (!conversacion.ultimoDelPacienteEn) continue;

          const cuando = new Date(conversacion.ultimoDelPacienteEn).getTime();
          const visto = vistos.get(conversacion.telefono);
          vistos.set(conversacion.telefono, cuando);

          if (!silencioso) continue;
          if (conversacion.telefono === abiertaRef.current) continue;
          if (visto !== undefined && cuando <= visto) continue;

          nuevas.push(conversacion.telefono);
        }

        if (nuevas.length > 0) {
          setConNovedad((previas) => {
            const juntas = new Set(previas);
            for (const clave of nuevas) juntas.add(clave);
            return juntas;
          });
        }
      } catch (caught) {
        if (signal?.aborted || (caught as Error)?.name === 'AbortError') return;
        if (silencioso) throw caught;
        setError(
          caught instanceof Error ? caught.message : 'No pudimos cargar las conversaciones',
        );
      } finally {
        if (!silencioso && !signal?.aborted) setCargando(false);
      }
    },
    [busqueda, cuantas, soloPendientes],
  );

  useEffect(() => {
    if (!direccionLeida) return;
    const control = new AbortController();
    // Con la búsqueda escribiéndose se espera un momento; al abrir, no.
    const temporizador = setTimeout(() => void cargar(control.signal), busqueda ? 350 : 0);
    return () => {
      clearTimeout(temporizador);
      control.abort();
    };
  }, [cargar, busqueda, direccionLeida]);

  /*
   * El refresco automático de la LISTA.
   *
   * Solo con la pestaña de WhatsApp a la vista: estando en la bandeja de la web o
   * en los recordatorios, preguntar por conversaciones es gastar una invocación de
   * función de Vercel cada quince segundos para actualizar algo que nadie está
   * mirando. Y solo cuando ya se leyó la dirección, por lo mismo que la primera
   * carga: con un filtro a medio aplicar, lo que se pediría es una lista que se va
   * a volver a pedir un render después.
   */
  useRefrescoPeriodico({
    consultar: (signal) => cargar(signal, true),
    activo: direccionLeida && bandeja === 'whatsapp',
    alFallarVariasVeces: () => setSinConexion(true),
    alVolverAFuncionar: () => setSinConexion(false),
  });

  /** Abrir una conversación es haberla visto: se le quita el aviso de nueva. */
  function abrir(clave: string) {
    setAbierta(clave);
    setConNovedad((previas) => {
      if (!previas.has(clave)) return previas;
      const quedan = new Set(previas);
      quedan.delete(clave);
      return quedan;
    });
  }

  /** Marcar desde la lista, sin abrir el hilo: es el gesto de todos los días. */
  async function marcarAtendida(conversacion: Conversacion) {
    setMarcando(conversacion.telefono);
    setError(null);
    setAviso(null);
    try {
      const salida = await api.patch<{ yaEstaba: boolean; atendidaPor: string | null }>(
        `/api/whatsapp/conversaciones/${encodeURIComponent(conversacion.telefono)}`,
        { atendida: true },
      );
      if (salida.yaEstaba) {
        setAviso(
          salida.atendidaPor
            ? `${comoSeLlama(conversacion)}: ya la había atendido ${salida.atendidaPor}.`
            : `${comoSeLlama(conversacion)}: ya estaba atendida.`,
        );
      }
      await cargar();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'No pudimos marcar la conversación',
      );
    } finally {
      setMarcando(null);
    }
  }

  return (
    <div className="mx-auto max-w-4xl">
      {/*
        El título pasa a ser «Mensajes» y no «WhatsApp».

        Es lo honesto desde que aquí dentro hay además los mensajes de la web y los
        recordatorios: una pantalla titulada «WhatsApp» con una pestaña que no es de
        WhatsApp hace dudar de si uno está donde cree. Y «Mensajes» es la palabra
        que ya usaba el ítem del menú que esto absorbe, así que quien venía de
        `/admin/mensajes` reconoce dónde aterrizó.
      */}
      <h1 className="text-3xl">Mensajes</h1>
      <p className="mt-2 max-w-2xl text-muted">
        {bandeja === 'whatsapp'
          ? 'Lo que la gente le escribe al número del centro y lo que le contestó el bot. Arriba va siempre lo que necesita a una persona.'
          : bandeja === 'web'
            ? 'Lo que escribe la gente desde el formulario de contacto de la web.'
            : 'Avisarle hoy a quien tiene cita mañana.'}
      </p>

      <Pestanas
        bandeja={bandeja}
        pendientes={{
          whatsapp: sinAtender,
          web: pendientesWeb,
          recordatorios: pendientesRecordatorio,
        }}
        onElegir={setBandeja}
      />

      {bandeja === 'web' && (
        <div className="mt-6">
          <BandejaWeb onPendientes={setPendientesWeb} />
        </div>
      )}

      {bandeja === 'recordatorios' && (
        <div className="mt-6">
          <RecordatoriosDeManana onCambio={contarRecordatorios} />
        </div>
      )}

      {bandeja === 'whatsapp' && (
        <>
      {/* ---- El número que importa --------------------------------------- */}
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <div
          className={`rounded-2xl border px-5 py-4 ${
            sinAtender > 0 ? 'border-accent-300 bg-accent-100/50' : 'border-line bg-surface'
          }`}
        >
          <p
            className={`text-xs uppercase tracking-wide ${
              sinAtender > 0 ? 'text-accent-700' : 'text-muted'
            }`}
          >
            Esperan a una persona
          </p>
          <p
            className={`mt-1 font-display text-3xl tabular-nums ${
              sinAtender > 0 ? 'text-accent-700' : ''
            }`}
          >
            {sinAtender}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-surface px-5 py-4">
          <p className="text-xs uppercase tracking-wide text-muted">
            {soloPendientes || busqueda ? 'Conversaciones en la lista' : 'Conversaciones en total'}
          </p>
          <p className="mt-1 font-display text-3xl tabular-nums">{total}</p>
        </div>
      </div>

      {/* ---- Filtros ----------------------------------------------------- */}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex min-w-[240px] flex-1 items-center gap-2 rounded-xl border border-line bg-white px-3 py-2">
          <Search className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} aria-hidden />
          <input
            value={busqueda}
            onChange={(evento) => setBusqueda(evento.target.value)}
            placeholder="Teléfono o nombre de WhatsApp…"
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted"
            aria-label="Buscar una conversación por teléfono o nombre"
          />
        </div>

        <div className="flex rounded-xl border border-line p-1">
          {(
            [
              [true, 'Necesitan a alguien'],
              [false, 'Todas'],
            ] as const
          ).map(([valor, etiqueta]) => (
            <button
              key={etiqueta}
              type="button"
              onClick={() => setSoloPendientes(valor)}
              aria-pressed={soloPendientes === valor}
              className={`flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                soloPendientes === valor
                  ? 'bg-brand-700 text-white'
                  : 'text-ink/70 hover:bg-brand-50'
              }`}
            >
              {etiqueta}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setImportando(true)}
          className="btn-outline whitespace-nowrap px-3 py-2 text-sm"
          title="Subir un chat exportado del WhatsApp del celular"
        >
          Importar chat
        </button>
      </div>

      {importando && (
        <ImportarChat
          onCerrar={() => setImportando(false)}
          onListo={(conversacion) => {
            setImportando(false);
            setSoloPendientes(false);
            abrir(conversacion);
            void cargar(undefined, true);
          }}
        />
      )}

      {/*
        El aviso de que la pantalla dejó de actualizarse sola.

        No va en rojo de error: no hay nada roto en el panel ni nada que arreglar
        aquí. Lo que dice es «lo que estás viendo puede estar viejo», que es lo
        único que recepción necesita saber para no dar por vacía una bandeja que no
        lo está. Y solo sale después de varios fallos seguidos: un corte de dos
        segundos no se menciona, porque un aviso que aparece cada rato es un aviso
        que se deja de leer.
      */}
      {sinConexion && (
        <p className="mt-6 flex items-start gap-2 rounded-2xl bg-accent-100/60 px-5 py-4 text-sm leading-relaxed text-accent-700">
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
          <span>
            No estamos pudiendo comprobar si entraron mensajes nuevos. Lo que ves puede estar
            desactualizado; se sigue intentando solo y este aviso desaparece cuando vuelva.
          </span>
        </p>
      )}

      {error && (
        <p className="mt-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
      )}

      {aviso && (
        <p className="mt-6 rounded-2xl bg-brand-50 px-5 py-4 text-sm text-brand-800">{aviso}</p>
      )}

      {cargando && items.length === 0 && (
        <p className="mt-8 flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Cargando…
        </p>
      )}

      {!cargando && items.length === 0 && (
        <div className="mt-8 rounded-3xl border border-dashed border-line bg-surface px-8 py-16 text-center">
          {soloPendientes ? (
            <CheckCircle2 className="mx-auto h-8 w-8 text-brand-400" strokeWidth={1.5} aria-hidden />
          ) : (
            <MessagesSquare className="mx-auto h-8 w-8 text-brand-300" strokeWidth={1.5} aria-hidden />
          )}
          <p className="mt-4 font-display text-lg">
            {busqueda
              ? 'Ninguna conversación con ese dato'
              : soloPendientes
                ? 'No queda nada por atender'
                : 'Todavía no ha escrito nadie'}
          </p>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
            {busqueda
              ? 'Prueba con el número completo o con el nombre que la persona tiene en WhatsApp.'
              : soloPendientes
                ? 'El bot resolvió solo todo lo que entró. Las conversaciones siguen guardadas: míralas en «Todas».'
                : 'Cuando alguien escriba al número del centro, la conversación aparecerá aquí con lo que le contestó el bot.'}
          </p>
        </div>
      )}

      <ul className="mt-6 space-y-3">
        {items.map((conversacion) => (
          <li
            key={conversacion.telefono}
            className={`rounded-3xl border p-5 ${
              conversacion.pendiente ? 'border-accent-300 bg-surface' : 'border-line bg-surface/60'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="flex min-w-0 items-center gap-2 font-display text-lg leading-tight">
                  <span className="truncate">{comoSeLlama(conversacion)}</span>
                  {/* Con dos números, de quién es el chat (26/12). */}
                  {conversacion.linea && (
                    <span className="shrink-0 rounded-full border border-line px-2 py-0.5 font-sans text-[0.65rem] font-semibold text-muted">
                      {conversacion.linea}
                    </span>
                  )}
                </h2>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted">
                  {/*
                    El número de verdad o la verdad de que no hay número. Con
                    `formatPhone(conversacion.telefono)` —que es lo que había—
                    un BSUID salía aquí como «+1145287538227545».
                  */}
                  <span className="flex items-center gap-1">
                    {!conversacion.telefonoReal && (
                      <PhoneOff className="h-3 w-3 shrink-0" strokeWidth={1.8} aria-hidden />
                    )}
                    {comoSeVeElNumero(conversacion.telefonoReal)}
                  </span>
                  <span>
                    {conversacion.mensajes}{' '}
                    {conversacion.mensajes === 1 ? 'mensaje' : 'mensajes'}
                  </span>
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {/*
                  «Nuevo» en verde, NO en el color de lo pendiente.

                  Son dos cosas distintas y mezclarlas haría daño: lo pendiente es
                  lo que el BOT no pudo resolver y hay que atender, y esto es
                  simplemente que entró algo mientras la pantalla estaba abierta
                  —puede ser un «gracias» que no necesita nada—. Con el mismo color
                  serían indistinguibles justo en el número que esta pantalla usa
                  para decir cuánto trabajo queda.
                */}
                {conNovedad.has(conversacion.telefono) && (
                  <span className="rounded-full bg-leaf-700 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide text-white">
                    Nuevo
                  </span>
                )}
                <span className="text-xs text-muted">
                  {formatRelative(conversacion.ultimoEn)}
                </span>
              </div>
            </div>

            {/*
              El motivo, lo primero y lo más visible de la tarjeta.

              Es lo que le dice a recepción qué hacer, así que no va como una
              etiqueta pequeña de estado: va en un bloque con su color, su
              icono y la frase entera sin recortar. Recortarla con puntos
              suspensivos obligaría a abrir la conversación para saber si hay
              que llamar o no, que es exactamente el trabajo que esta pantalla
              viene a quitar.
            */}
            {conversacion.pendiente && conversacion.motivo && (
              <p className="mt-3 flex items-start gap-2 rounded-2xl bg-accent-100/60 px-4 py-3 text-sm font-medium leading-relaxed text-accent-700">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
                {conversacion.motivo}
              </p>
            )}

            {conversacion.pendiente && conversacion.pendienteDesde && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-muted">
                <Clock className="h-3 w-3" strokeWidth={1.8} aria-hidden />
                Esperando desde {formatRelative(conversacion.pendienteDesde)}
              </p>
            )}

            {/* El último mensaje y la respuesta del bot: lo justo para saber de
                qué va sin abrir nada. Recortados con `line-clamp`, que corta
                por renglones y no por letras. */}
            {conversacion.tipo ? (
              <p className="mt-3 line-clamp-2 text-sm leading-relaxed text-ink/85">
                {loQueDijo({ texto: conversacion.texto, tipo: conversacion.tipo })}
              </p>
            ) : (
              /* Solo hay lo que le mandamos nosotros, casi siempre el
                 recordatorio de la cita de mañana. */
              <p className="mt-3 text-sm italic text-muted">Todavía no ha escrito.</p>
            )}

            {conversacion.respuestaAviso ? (
              <ResumenDelAviso aviso={conversacion.respuestaAviso} />
            ) : conversacion.respuesta && (
              <p className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-muted">
                {/* El icono dice quién contestó. Un mensaje que escribió una
                    persona del mostrador con el muñeco del bot al lado hace
                    creer que la conversación ya la resolvió el bot sola. */}
                {conversacion.respuestaDelPanel ? (
                  <User className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                ) : (
                  <Bot className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                )}
                <span className="line-clamp-2">{conversacion.respuesta}</span>
              </p>
            )}

            {conversacion.cita && (
              <Link
                href={`/admin/citas?fecha=${conversacion.cita.dia}`}
                className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-leaf-700 hover:underline"
              >
                <CalendarCheck className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
                {conversacion.cita.agendoElBot ? 'El bot agendó' : 'Cita de'}{' '}
                {conversacion.cita.tratamiento} el{' '}
                {formatDateTime(conversacion.cita.cuando)}
              </Link>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => abrir(conversacion.telefono)}
                className="btn-primary px-4 py-2 text-sm"
              >
                <MessagesSquare className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Leer la conversación
              </button>

              {/*
                «Contestar» abre el hilo, donde está la caja de texto, en vez
                de saltar a `wa.me`. Es lo que lo hace funcionar para todo el
                mundo: con el enlace, la mitad de las conversaciones —las que
                Meta nos da sin teléfono— llevaban a una página de error de
                WhatsApp. Y de paso quien contesta lee antes lo que dijo el
                paciente, que es lo que hacía falta para contestar bien.
              */}
              <button
                type="button"
                onClick={() => abrir(conversacion.telefono)}
                className="btn-outline px-4 py-2 text-sm"
              >
                <MessageCircle className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Contestar
              </button>

              {conversacion.pendiente && (
                <button
                  type="button"
                  onClick={() => void marcarAtendida(conversacion)}
                  disabled={marcando === conversacion.telefono}
                  className="btn-outline px-4 py-2 text-sm sm:ml-auto"
                >
                  {marcando === conversacion.telefono ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Check className="h-4 w-4" strokeWidth={2} aria-hidden />
                  )}
                  Ya la atendí
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {/*
        Se amplía la ventana en vez de pasar de página.

        La lista va ordenada por «lo que necesita una persona primero», así que
        una conversación que se escala mientras alguien mira la página dos
        empuja a todas las demás y la página dos deja de ser la que era. Pedir
        más de lo mismo no tiene ese problema. La ruta igualmente acepta
        `skip`, para lo que haga falta después.
      */}
      {items.length < total && (
        <button
          type="button"
          onClick={() => setCuantas((antes) => antes + DE_ENTRADA)}
          disabled={cargando}
          className="btn-outline mx-auto mt-6 flex text-sm"
        >
          {cargando && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          Ver más conversaciones ({items.length} de {total})
        </button>
      )}
        </>
      )}

      {/*
        El hilo va FUERA del `if` de la pestaña, a propósito. Es un diálogo que
        tapa la pantalla entera: si estuviera dentro, cambiar de pestaña con una
        conversación abierta lo desmontaría de golpe, y lo que se perdería es el
        borrador que recepción tenía a medio escribir.
        Estando fuera, la pestaña solo se cambia después de cerrar el hilo — que es lo que
        la persona hace de todos modos, porque el hilo tapa las pestañas.
      */}
      {abierta && (
        <HiloDeConversacion
          telefono={abierta}
          onCerrar={() => setAbierta(null)}
          onCambio={() => void cargar()}
        />
      )}
    </div>
  );
}

/**
 * Los «chulitos» de WhatsApp, pero dichos. Sin acuse no se afirma nada: Meta
 * puede haberlo aceptado y no entregarlo, que es justo lo que pasó con los
 * recordatorios hasta que hubo método de pago.
 */
function EstadoDeEntrega({ entrega }: { entrega: MensajeDelHilo['entrega'] }) {
  if (!entrega) return <span className="ml-1">· sin confirmar entrega</span>;
  const texto = {
    sent: '· enviado ✓',
    delivered: '· entregado ✓✓',
    read: '· leído ✓✓',
    failed: '· NO LLEGÓ ✗',
  }[entrega.estado];
  return (
    <span className={`ml-1 ${entrega.estado === 'failed' ? 'font-semibold text-red-200' : ''}`}>{texto}</span>
  );
}

