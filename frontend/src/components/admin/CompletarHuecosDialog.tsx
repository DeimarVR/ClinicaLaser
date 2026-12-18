'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarPlus, Loader2, PhoneOff, UserRound, X } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { hoyEnClinica } from '@/lib/format';
import { SIN_TELEFONO } from '@/lib/conversacionWhatsapp';
import {
  HUECO_CUANDO,
  HUECO_HORA,
  HUECO_NOMBRE,
  HUECO_TRATAMIENTO,
  type HuecoDeLaPlantilla,
} from '@/lib/mensajesDelPanel';
import { textoParaElHueco, type DatosDelRelleno } from '@/lib/rellenoDeHuecos';
import {
  armarCitaParaAgendar,
  elDeLaFichaEsOtro,
  hayQueElegirPaciente,
  queFaltaParaAgendar,
  telefonoAlElegirPaciente,
  type EleccionDelDialogo,
  type PacienteDeLaFicha,
  type RellenoElegido,
} from '@/lib/pacienteDeLaCita';
import { BuscadorPaciente } from '@/components/admin/BuscadorPaciente';
import { SelectorHueco } from '@/components/admin/SelectorHueco';
import { SelectorTratamiento } from '@/components/admin/SelectorTratamiento';
import type { Service } from '@/lib/types';

/*
 * `CitaParaAgendar`, `ResumenDeLaCita` y `RellenoElegido` —los tipos del
 * acuerdo con la pantalla— vivían aquí dentro y se mudaron a
 * `pacienteDeLaCita.ts`, junto a la lógica que los construye. Quien los
 * necesite los importa de allí, que es donde se decide qué llevan. Es la misma
 * separación que ya hace `rellenoDeHuecos.ts` con el texto de los huecos: lo
 * que se puede decidir sin pintar nada vive en un archivo que se puede probar.
 */

/**
 * Completar a mano los huecos de un mensaje del panel, eligiendo en vez de
 * escribiendo.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * POR QUÉ ES UN DIÁLOGO Y NO TRES CAMPOS DEBAJO DE LA CAJA.
 *
 * Es la decisión de diseño más importante de este archivo y no es estética. El
 * bloque de «Contestar desde el panel» vive dentro de un `max-h-[50vh]` con una
 * banda pegada abajo, encima del hilo de la conversación — y el hilo es lo que
 * hay que leer para decidir qué contestar. El fallo que se acabó de arreglar en
 * esa pantalla fue justamente ese: cosas que crecían en el bloque de abajo
 * dejaban la conversación en una franja de dos renglones. Un buscador de
 * pacientes, un desplegable de tratamientos y una grilla de horas son, juntos,
 * bastante más alto que todo lo que ya cabe ahí; puestos fijos, el hilo volvería
 * a desaparecer, y encima en el caso más frecuente, que es el que tiene huecos.
 *
 * Así que los selectores salen ENCIMA, en un diálogo que ocupa su propia
 * ventana: el bloque de abajo no gana ni un píxel. Lo único que cambia allí es
 * que el aviso de huecos —que ya existía y ya ocupaba su sitio— ahora se puede
 * tocar para abrir esto. Medido en un navegador de verdad: con el diálogo
 * cerrado el hilo mide lo mismo que antes del cambio, y con el diálogo abierto
 * el hilo no se toca porque está debajo.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * Y POR QUÉ ELEGIR UNA HORA AGENDA LA CITA.
 *
 * Porque escribir «su cita es el martes a las 10» sin que exista ninguna cita
 * el martes a las 10 es exactamente el fallo que este diálogo viene a evitar. Si
 * hay paciente, tratamiento y hora, hay todo lo que hace falta para agendar, y
 * dejar que el mensaje salga sin agendar sería construir el problema con más
 * pasos. Se agenda al ENVIAR y no al aceptar este diálogo —el orden lo decide el
 * servidor: primero la cita, después el mensaje— y antes se pregunta con el
 * resumen delante, porque crear una cita cambia la agenda de la doctora.
 *
 * Se puede desmarcar, y eso también está pensado: la mayoría de las citas de
 * este centro las agenda la recepcionista POR TELÉFONO, así que hay un caso muy
 * real —«esta cita ya está en la agenda, solo quiero mandarle la
 * confirmación»— en el que agendar crearía un duplicado. La casilla nace
 * MARCADA porque lo normal es que la cita no exista; desmarcarla es decir
 * explícitamente que sí existe.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * EL PACIENTE NO ES UN HUECO DEL MENSAJE, Y ESO ES LO ÚLTIMO QUE SE ARREGLÓ.
 *
 * Durante un tiempo este diálogo enseñaba un campo por cada HUECO que tuviera
 * el texto, y nada más. El mensaje de confirmación empieza con «Estimada/o
 * paciente», sin nombre, así que no tenía hueco de nombre: no salía buscador de
 * pacientes, y la cita se creaba a nombre del PERFIL DE WHATSAPP, sin ficha. En
 * producción eso fue una cita a nombre de «Deimar» mientras el paciente de
 * verdad ya existía en el sistema — la única fila de la agenda sin «Ver ficha».
 *
 * Ahora las dos cosas están separadas, y el porqué completo está en
 * `pacienteDeLaCita.ts`: los huecos son del MENSAJE, el paciente es de la CITA.
 * Si se va a agendar, se pregunta por el paciente SIEMPRE, diga lo que diga el
 * texto. Y el nombre del perfil pasa a ser una sugerencia que hay que aceptar de
 * un clic, en vez del valor que se guardaba sin que nadie lo mirara.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * EL TECLADO, que también costó un mensaje perdido.
 *
 * Pulsar Enter aquí dentro cerraba el diálogo Y el panel de la conversación de
 * detrás, y se perdía lo escrito. La causa estaba en el panel —se explica allí—
 * pero la defensa vive aquí: el foco entra en el diálogo al abrirlo y no se le
 * deja salir mientras esté abierto, y Enter se atiende en el propio diálogo. No
 * hay ningún camino por el que una tecla pulsada aquí llegue a un botón de
 * detrás.
 */

interface Props {
  /** Los huecos que de verdad quedan en la caja. Solo se pregunta por estos. */
  huecos: HuecoDeLaPlantilla[];
  /** El texto escrito, para poder enseñar cómo va a quedar cada hueco. */
  texto: string;
  /** El teléfono de la conversación, o `null` si Meta no nos lo dio. */
  telefonoReal: string | null;
  /** El nombre del perfil de WhatsApp, como SUGERENCIA del nombre. */
  nombreDelPerfil: string | null;
  onCerrar: () => void;
  onAceptar: (elegido: RellenoElegido) => void;
}

export function CompletarHuecosDialog({
  huecos,
  texto,
  telefonoReal,
  nombreDelPerfil,
  onCerrar,
  onAceptar,
}: Props) {
  const pideNombre = huecos.includes(HUECO_NOMBRE);
  const pideTratamiento = huecos.includes(HUECO_TRATAMIENTO);
  /*
   * Los dos huecos de fecha piden lo mismo —un día y una hora de la agenda—
   * aunque el texto que acabe entrando sea distinto en cada uno: el de la
   * confirmación lleva día y hora, el del recordatorio solo la hora. Esa
   * diferencia la resuelve `textoParaElHueco`; aquí los dos se preguntan igual.
   */
  const pideCita = huecos.includes(HUECO_CUANDO) || huecos.includes(HUECO_HORA);

  const [servicios, setServicios] = useState<Service[]>([]);
  const [cargando, setCargando] = useState(pideCita || pideTratamiento);
  const [errorDeCarga, setErrorDeCarga] = useState<string | null>(null);

  const [paciente, setPaciente] = useState<PacienteDeLaFicha | null>(null);
  /*
   * EL NOMBRE ARRANCA VACÍO, y esto es un cambio deliberado.
   *
   * Antes arrancaba con el nombre del perfil de WhatsApp, y ahí estaba el fallo:
   * el perfil es como se llama la persona a sí misma en su teléfono —puede ser
   * «Deimar», «Mi Amor» o una tienda— y puesto de salida en un campo que nadie
   * tiene por qué tocar acababa siendo el nombre de una cita de verdad, sin
   * ficha y sin que nadie lo hubiera elegido.
   *
   * Sigue estando a un gesto: debajo hay un botón que lo pone tal cual. La
   * diferencia entre un valor por omisión y una sugerencia que se acepta es
   * exactamente la diferencia entre no mirarlo y mirarlo, y aquí lo que se crea
   * es una fila en la agenda de la doctora.
   */
  const [nombre, setNombre] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [fecha, setFecha] = useState(hoyEnClinica());
  const [hora, setHora] = useState('');
  /*
   * El instante exacto, tal como lo calculó el SERVIDOR al dar los huecos
   * libres. Es lo que se usa para escribir la fecha en el mensaje, y no un
   * `new Date(fecha + 'T' + hora)` armado aquí: eso usaría la zona del portátil
   * del mostrador, y basta tenerla mal puesta para que el mensaje diga una hora
   * y la agenda otra.
   */
  const [startsAt, setStartsAt] = useState('');
  const [telefono, setTelefono] = useState(telefonoReal ?? '');
  const [agendar, setAgendar] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const ventana = useRef<HTMLDivElement>(null);
  /*
   * `onCerrar` en una referencia, y esto NO es un adorno: es la mitad del
   * arreglo del fallo del teclado.
   *
   * La pantalla pasa un `() => setCompletando(false)` escrito en el sitio, así
   * que la función cambia de identidad en cada render. Con `onCerrar` en las
   * dependencias del efecto de abajo, el efecto se desmontaría y se volvería a
   * montar cada vez —y con él la línea que pone el foco en la ventana—, así que
   * el refresco automático del hilo, cada quince segundos, sacaría el foco del
   * campo que se está rellenando. Es exactamente el error que había en el panel
   * de detrás y que cerraba la conversación al pulsar Enter; aquí no se vuelve a
   * cometer.
   */
  const alCerrar = useRef(onCerrar);
  useEffect(() => {
    alCerrar.current = onCerrar;
  }, [onCerrar]);

  useEffect(() => {
    if (!pideCita && !pideTratamiento) return;
    void (async () => {
      try {
        const catalogo = await api.get<{ items: Service[] }>('/api/treatments');
        /*
         * Solo los ACTIVOS. Un tratamiento dado de baja sigue en la tabla
         * porque hay citas viejas que lo nombran, pero `createBooking` rechaza
         * agendarlo: ofrecerlo aquí sería dejar elegir una opción que al enviar
         * va a fallar, con el paciente esperando respuesta.
         */
        setServicios(catalogo.items.filter((servicio) => servicio.active));
      } catch (caught) {
        setErrorDeCarga(
          caught instanceof Error ? caught.message : 'No pudimos cargar los tratamientos',
        );
      } finally {
        setCargando(false);
      }
    })();
  }, [pideCita, pideTratamiento]);

  /**
   * Escape cierra, y EL FOCO SE QUEDA DENTRO mientras esto esté abierto.
   *
   * Las dos mitades son el arreglo del fallo del teclado, y la segunda es la que
   * de verdad importa. El panel de la conversación de detrás volvía a poner el
   * foco en su botón de cerrar cada vez que se refrescaba la lista —cada quince
   * segundos— aunque este diálogo estuviera abierto y encima. El foco se iba sin
   * que nada se viera moverse, y el siguiente Enter no caía en el campo que la
   * persona estaba rellenando: caía en el botón de cerrar del panel. Resultado:
   * el panel se cerraba, este diálogo se iba con él y el mensaje a medio escribir
   * se perdía.
   *
   * La causa se arregló allí —el foco se pone solo al abrir el panel, no en cada
   * render— y esto es la defensa: si el foco acaba fuera por cualquier camino
   * (ese, el tabulador, un campo que se desactiva), se devuelve a la ventana del
   * diálogo. Mientras esté abierto, ninguna tecla puede llegar a un control de
   * detrás.
   *
   * Se usa `focusin` y no `focus` porque `focus` no burbujea, así que en
   * `document` no se oiría.
   */
  useEffect(() => {
    function alPulsar(evento: KeyboardEvent) {
      if (evento.key !== 'Escape') return;
      /*
       * Y no si hay OTRO diálogo encima de este. El selector de tratamiento
       * abre el suyo —«Nuevo tratamiento»— dentro de esta ventana, y ese no
       * escucha Escape: sin esta guarda, un Escape ahí cerraría este diálogo
       * entero y se perdería el tratamiento a medio escribir. Es el mismo fallo
       * que tenía el panel de detrás, un nivel más arriba.
       */
      if (elFocoEstaEnUnDialogoDeEncima(ventana.current)) return;
      alCerrar.current();
    }

    function alEntrarElFoco(evento: FocusEvent) {
      const caja = ventana.current;
      if (!caja) return;
      if (evento.target instanceof Node && caja.contains(evento.target)) return;
      caja.focus();
    }

    window.addEventListener('keydown', alPulsar);
    document.addEventListener('focusin', alEntrarElFoco);
    /*
     * El foco entra en la VENTANA del diálogo y no en el primer campo. Enfocar
     * el buscador de pacientes sería más cómodo con teclado, pero en el móvil
     * —que es desde donde se atiende la mitad del tiempo— abre el teclado del
     * sistema de golpe y tapa media pantalla antes de que se vea qué hay que
     * rellenar. Desde la ventana, el tabulador llega al primer campo en un paso.
     */
    ventana.current?.focus();

    return () => {
      window.removeEventListener('keydown', alPulsar);
      document.removeEventListener('focusin', alEntrarElFoco);
    };
    /*
     * SIN DEPENDENCIAS: solo al abrir y al cerrar. Todo lo que este efecto
     * necesita de fuera vive en referencias justamente para que la lista pueda
     * estar vacía. Ver el comentario de `alCerrar`.
     */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * La hora se suelta al cambiar de día o de tratamiento.
   *
   * Los huecos libres se calculan con esos dos datos —la duración sale del
   * tratamiento y los cruces del día—, así que la casilla elegida antes puede
   * ya no estar en la lista o estar ocupada. Dejarla puesta agendaría una hora
   * que nadie ve marcada. Es la misma regla que en el alta de cita del panel.
   */
  useEffect(() => {
    setHora('');
    setStartsAt('');
  }, [fecha, serviceId]);

  const servicio = servicios.find((item) => item.id === serviceId);

  /**
   * Lo que va a entrar en cada hueco con lo elegido hasta ahora.
   *
   * Se calcula con las MISMAS funciones que lo van a escribir de verdad, no con
   * un texto parecido hecho para la vista previa. Es lo único que garantiza que
   * lo que se lee aquí sea literalmente lo que va a quedar en el mensaje: una
   * vista previa escrita aparte habría sido un segundo formateador de fechas,
   * que es exactamente el problema que este cambio viene a resolver.
   */
  const datos: DatosDelRelleno = useMemo(
    () => ({
      nombre: nombre.trim() || undefined,
      tratamiento: servicio?.name,
      cuando: startsAt || null,
    }),
    [nombre, servicio?.name, startsAt],
  );

  const vistaPrevia = huecos
    .map((hueco) => ({ hueco, valor: textoParaElHueco(hueco, datos, texto) }))
    .filter((fila): fila is { hueco: HuecoDeLaPlantilla; valor: string } => fila.valor !== null);

  /** Lo elegido, en la forma que entiende la lógica que decide qué se crea. */
  const eleccion: EleccionDelDialogo = {
    paciente,
    nombre,
    serviceId,
    tratamiento: servicio?.name ?? '',
    fecha,
    hora,
    telefono,
    startsAt,
  };

  /** Si se va a crear una cita de verdad con esto. */
  const seVaAAgendar = agendar && pideCita;
  const pidePaciente = hayQueElegirPaciente({ agendar, pideCita, pideNombre });
  /** La sugerencia del perfil, solo mientras no haya nombre puesto. */
  const sugerenciaDelPerfil = nombreDelPerfil?.trim() ?? '';
  const ofreceElPerfil = Boolean(sugerenciaDelPerfil) && !nombre.trim();

  function vincular(elegido: PacienteDeLaFicha) {
    setPaciente(elegido);
    /*
     * El nombre se copia de la ficha y queda EDITABLE: la ficha puede tenerlo
     * escrito de otra forma, y lo que se guarda en la cita es lo que la persona
     * del mostrador decida que se guarde. El enlace a la ficha no depende de
     * esto —va por `patientId`— así que corregir una tilde no desliga nada.
     *
     * Y con esto el hueco de nombre del mensaje, si lo hay, queda relleno del
     * mismo gesto: `rellenoDeHuecos` le aplica `primerNombre`, que es el mismo
     * recorte que hace el mensaje automático.
     */
    setNombre(elegido.fullName);
    setTelefono((actual) => telefonoAlElegirPaciente(actual, elegido.phone));
    setError(null);
  }

  function aceptar() {
    setError(null);

    /*
     * Si se va a agendar, lo que manda es lo que exige una CITA, y eso incluye
     * el paciente aunque el texto no lo nombre. Las comprobaciones de los huecos
     * del mensaje quedan cubiertas: el tratamiento y la hora son los mismos
     * campos, y el nombre se exige igual.
     */
    if (seVaAAgendar) {
      const falta = queFaltaParaAgendar(eleccion);
      if (falta) {
        setError(falta);
        return;
      }
    } else {
      /* Sin cita, solo hace falta lo que el MENSAJE va a escribir. */
      if (pideNombre && nombre.trim().length < 2) {
        setError('Escribe el nombre del paciente, o búscalo si ya está registrado.');
        return;
      }
      if (pideTratamiento && !serviceId) {
        setError('Elige el tratamiento.');
        return;
      }
      if (pideCita && !hora) {
        setError('Elige el día y la hora de la cita en la lista de horarios libres.');
        return;
      }
    }

    onAceptar({ datos, cita: seVaAAgendar ? armarCitaParaAgendar(eleccion) : null });
  }

  /**
   * Enter aquí dentro NO puede llegar a nada de detrás.
   *
   * Pulsar Enter en este diálogo cerraba el panel de la conversación y se perdía
   * el mensaje a medio escribir (la causa, en el comentario del foco de más
   * arriba). Así que Enter se atiende aquí y hace lo único razonable: lo mismo
   * que el botón de abajo, que es aceptar y poner los datos en el mensaje.
   * Aceptar no manda nada —escribe el texto en la caja y cierra esto—, así que
   * es un gesto que se puede deshacer volviendo a abrir el diálogo; de las dos
   * opciones que había, confirmar es más útil que no hacer nada.
   *
   * Tres excepciones, las tres por lo mismo —Enter ya significa algo ahí—:
   *
   *   · un BOTÓN o un ENLACE con el foco: el navegador lo activa, y ese es el
   *     gesto que la persona pidió. Se deja pasar sin tocarlo.
   *
   *   · el BUSCADOR DE PACIENTES: ahí Enter es «ya terminé de escribir» mientras
   *     se mira la lista de coincidencias, y aceptar el diálogo entero en ese
   *     momento sería tirar la búsqueda a medias. Se traga y no hace nada.
   *
   *   · otro DIÁLOGO ENCIMA de este, que es el de «Nuevo tratamiento»: sus
   *     teclas son suyas. Se explica abajo, en la línea que lo comprueba.
   *
   * En todo lo demás se llama a `preventDefault`, que además cierra la puerta a
   * que un `<form>` por encima pueda volver a enviarse solo si algún día este
   * diálogo cambia de sitio.
   */
  function alTeclear(evento: React.KeyboardEvent<HTMLDivElement>) {
    if (evento.key !== 'Enter') return;

    const destino = evento.target as HTMLElement | null;
    if (destino?.closest('button, a[href], textarea')) return;
    /*
     * Tercera excepción, y la más fácil de olvidar: el diálogo de «Nuevo
     * tratamiento» que abre el selector vive DENTRO de esta ventana, así que
     * sus teclas burbujean hasta aquí. Un Enter escribiendo el nombre de un
     * tratamiento nuevo aceptaría este diálogo y cerraría los dos. Las teclas
     * del diálogo de encima son suyas.
     */
    if (estaEnUnDialogoDeEncima(destino, ventana.current)) return;

    evento.preventDefault();
    if (destino?.closest('[data-buscador-paciente]')) return;
    aceptar();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Completar los datos del mensaje"
      className="fixed inset-0 z-[60] grid place-items-center bg-brand-900/50 p-4 backdrop-blur-sm sm:p-5"
    >
      {/*
        `z-[60]` y no `z-50`: el hilo de la conversación ya está en `z-50`, y con
        el mismo nivel este diálogo quedaba DETRÁS —se oía el clic y no pasaba
        nada visible—. Y el alto va con tope y barra propia, igual que el alta de
        cita: la grilla de horarios de un día con muchos huecos es más alta que
        una pantalla de móvil.

        `tabIndex={-1}` para que esta caja pueda RECIBIR el foco sin entrar en el
        recorrido del tabulador: es donde entra el foco al abrir y donde se
        devuelve si se escapa. Sin él, `focus()` no hace nada.
      */}
      <div
        ref={ventana}
        tabIndex={-1}
        onKeyDown={alTeclear}
        className="max-h-[92vh] w-full min-w-0 max-w-lg overflow-y-auto rounded-3xl bg-surface p-6 outline-none sm:p-7"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-xl leading-tight">Completar el mensaje</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Elige los datos y se escriben solos en el mensaje, con el mismo formato que usa el
              sistema. No se manda nada todavía.
            </p>
          </div>
          <button
            type="button"
            onClick={onCerrar}
            aria-label="Cerrar sin completar"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-brand-50"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {errorDeCarga && (
          <p className="mt-5 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">
            {errorDeCarga}
          </p>
        )}

        {cargando ? (
          <p className="flex items-center gap-3 py-12 text-sm text-muted">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Cargando los tratamientos…
          </p>
        ) : (
          <div className="mt-6 space-y-5">
            {/* ---- De quién es la cita ---------------------------------- */}
            {pidePaciente && (
              <div>
                <span className="field-label">
                  {seVaAAgendar ? 'Paciente de la cita' : 'Paciente'}
                </span>
                {/*
                  El MISMO buscador que el resto del panel, a propósito: es el que
                  ya se sabe usar y el único que devuelve el id de la ficha, que
                  es lo que hace que la cita salga con «Ver ficha» en la agenda.
                  El `data-` es para el teclado: ver `alTeclear`.
                */}
                <div data-buscador-paciente>
                  <BuscadorPaciente
                    seleccionado={paciente}
                    onSeleccionar={vincular}
                    onQuitar={() => setPaciente(null)}
                  />
                </div>
                {/*
                  Y debajo, el nombre a mano. NO es una alternativa escondida:
                  por WhatsApp escribe gente que no está registrada —es el caso
                  normal de un paciente nuevo— y obligar a crearle ficha para
                  poder contestarle un mensaje sería absurdo. Si se eligió del
                  buscador se rellena solo y se queda editable, porque la ficha
                  puede tener el nombre escrito de otra forma.
                */}
                <input
                  value={nombre}
                  onChange={(evento) => setNombre(evento.target.value)}
                  className="field mt-2"
                  placeholder="O escribe el nombre y apellido"
                  aria-label="Nombre del paciente"
                />

                {/*
                  LA SUGERENCIA DEL PERFIL DE WHATSAPP, como botón y no como
                  valor de salida. Es lo que antes se guardaba solo y produjo la
                  cita a nombre de «Deimar»: sigue estando a un clic, pero ahora
                  hay que darlo, y mientras no se dé se ve que el nombre está
                  vacío.
                */}
                {ofreceElPerfil && (
                  <button
                    type="button"
                    onClick={() => setNombre(sugerenciaDelPerfil)}
                    className="mt-2 flex items-center gap-1.5 rounded-xl bg-cream px-3 py-1.5 text-xs text-ink/80 transition-colors hover:bg-brand-50"
                  >
                    <UserRound className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                    <span>
                      Usar <strong className="font-medium">{sugerenciaDelPerfil}</strong>, el
                      nombre del perfil de WhatsApp
                    </span>
                  </button>
                )}

                <p className="mt-1.5 text-xs leading-relaxed text-muted">
                  Si ya está registrado, búscalo arriba y la cita queda ligada a su ficha. Si es
                  alguien nuevo, escribe el nombre aquí sin más.
                </p>

                {/*
                  LO QUE SE VA A GUARDAR, dicho antes de guardarlo.

                  Solo cuando se va a crear una cita de verdad, que es cuando
                  esto tiene consecuencias. Una cita sin ficha no es un error
                  —hay pacientes nuevos todos los días— pero sí es algo que hay
                  que ver: en la agenda es la única fila que no se puede abrir, y
                  descubierto después hay que corregirla a mano.
                */}
                {seVaAAgendar && nombre.trim().length >= 2 && (
                  <p
                    className={`mt-2 rounded-xl px-3 py-2 text-xs leading-relaxed ${
                      paciente ? 'bg-leaf-100/60 text-ink' : 'bg-accent-100/60 text-accent-700'
                    }`}
                  >
                    {paciente ? (
                      <>
                        La cita queda a nombre de{' '}
                        <strong className="font-medium">{nombre.trim()}</strong> y ligada a su
                        ficha.
                      </>
                    ) : (
                      <>
                        La cita queda a nombre de{' '}
                        <strong className="font-medium">{nombre.trim()}</strong>,{' '}
                        <strong className="font-medium">sin ficha</strong>: no se va a poder abrir
                        desde la agenda. Si ya está registrado, búscalo arriba.
                      </>
                    )}
                  </p>
                )}
              </div>
            )}

            {/* ---- El tratamiento --------------------------------------- */}
            {(pideTratamiento || pideCita) && (
              <div>
                <label htmlFor="hueco-tratamiento" className="field-label">
                  Tratamiento
                </label>
                <SelectorTratamiento
                  id="hueco-tratamiento"
                  value={serviceId}
                  onChange={setServiceId}
                  servicios={servicios}
                  onCreado={(creado) => {
                    setServicios((actual) => [...actual, creado]);
                    setServiceId(creado.id);
                  }}
                  placeholder="Elige el tratamiento"
                  className="field flex-1"
                />
                <p className="mt-1.5 text-xs leading-relaxed text-muted">
                  {servicio ? `Dura ${servicio.durationMin} minutos. ` : ''}
                  {/*
                    Cuando el tratamiento NO es uno de los huecos hay que decir
                    por qué se pregunta igual: de él sale la duración, y sin
                    duración no se puede saber qué horas quedan libres. Sin esta
                    frase parece un campo de más y se rellena a desgana.
                  */}
                  {pideTratamiento
                    ? 'Es el que va a salir escrito en el mensaje.'
                    : 'Hace falta para saber cuánto dura la cita y qué horas quedan libres.'}
                </p>
              </div>
            )}

            {/* ---- El día y la hora ------------------------------------- */}
            {pideCita && (
              <>
                <div>
                  <label htmlFor="hueco-fecha" className="field-label">
                    Día
                  </label>
                  <input
                    id="hueco-fecha"
                    type="date"
                    value={fecha}
                    min={hoyEnClinica()}
                    onChange={(evento) => setFecha(evento.target.value)}
                    className="field sm:max-w-[16rem]"
                  />
                </div>

                <div>
                  <span className="field-label">Hora</span>
                  {/*
                    La misma grilla de horarios libres que el alta de cita y que
                    la reserva de la web, con los mismos datos. No se escribe la
                    hora a mano: una hora escrita puede estar ocupada, caer en la
                    pausa del mediodía o ser de un día cerrado, y el choque solo
                    se vería al enviar — con el mensaje ya prometido.
                  */}
                  <SelectorHueco
                    fecha={fecha}
                    serviceId={serviceId}
                    valor={hora}
                    onElegir={(elegida, instante) => {
                      setHora(elegida);
                      setStartsAt(instante);
                    }}
                  />
                </div>
              </>
            )}

            {/* ---- Agendar de verdad ------------------------------------ */}
            {pideCita && (
              <div className="rounded-2xl border border-leaf-300 bg-leaf-100/40 p-4">
                <label className="flex items-start gap-3 text-sm leading-relaxed">
                  <input
                    type="checkbox"
                    checked={agendar}
                    onChange={(evento) => setAgendar(evento.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-leaf-700"
                  />
                  <span>
                    <strong className="font-medium">Agendar esta cita al enviar</strong>
                    <span className="mt-1 block text-xs text-ink/70">
                      La cita queda en la agenda de la doctora antes de que salga el mensaje. Si
                      no se puede agendar, no se manda nada. Desmárcalo solo si esta cita{' '}
                      <strong className="font-medium">ya está en la agenda</strong> y lo único que
                      falta es avisarle.
                    </span>
                  </span>
                </label>

                {agendar && (
                  <div className="mt-4">
                    <label htmlFor="hueco-telefono" className="field-label">
                      Celular / WhatsApp de la cita
                    </label>
                    <input
                      id="hueco-telefono"
                      inputMode="tel"
                      value={telefono}
                      onChange={(evento) => setTelefono(evento.target.value)}
                      className="field"
                      placeholder="300 111 2233"
                    />
                    {/*
                      EL AVISO DEL TELÉFONO, que es la trampa de esta pantalla.
                      De la mitad de estas conversaciones Meta no nos da el
                      número, y una cita SIN teléfono no se puede guardar: la
                      columna no lo admite. Tampoco vale meter ahí el
                      identificador que manda Meta —no es un número, no se puede
                      marcar y es lo que producía el «+1145287538227545» de la
                      bandeja—. Así que cuando no lo tenemos hay que pedirlo, y
                      esto lo dice en vez de dejar un campo vacío sin explicar.
                    */}
                    {telefonoReal ? (
                      <p className="mt-1.5 text-xs leading-relaxed text-muted">
                        Es el número desde el que escribe. Cámbialo si te dicta otro.
                      </p>
                    ) : (
                      <p className="mt-1.5 flex items-start gap-2 text-xs leading-relaxed text-accent-700">
                        <PhoneOff className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                        <span>
                          De esta persona <strong className="font-medium">no tenemos teléfono</strong>{' '}
                          ({SIN_TELEFONO}): WhatsApp no nos lo da. Una cita sin número no se puede
                          guardar, así que pídeselo por el chat y escríbelo aquí. Si no lo tienes
                          todavía, desmarca «Agendar» y manda solo el mensaje.
                        </span>
                      </p>
                    )}

                    {/*
                      EL TELÉFONO DE LA FICHA, cuando no es el mismo.

                      Elegir por la persona entre dos números buenos es lo que
                      produjo el fallo que todo esto arregla, así que se enseñan
                      los dos y se cambia de un clic. Gana el de la conversación
                      por omisión porque es el que acabamos de ver escribir; el
                      de la ficha puede llevar dos años sin tocarse.
                    */}
                    {paciente && elDeLaFichaEsOtro(telefono, paciente.phone) && (
                      <button
                        type="button"
                        onClick={() => setTelefono(paciente.phone)}
                        className="mt-2 rounded-xl bg-cream px-3 py-1.5 text-xs text-ink/80 transition-colors hover:bg-brand-50"
                      >
                        En su ficha está el{' '}
                        <strong className="font-medium">{paciente.phone}</strong> · usar ese
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ---- Cómo va a quedar ------------------------------------- */}
            {vistaPrevia.length > 0 && (
              <div className="rounded-2xl bg-cream/60 px-4 py-3">
                <p className="text-xs font-medium text-ink/70">Así va a quedar en el mensaje:</p>
                <ul className="mt-2 space-y-1.5">
                  {vistaPrevia.map((fila) => (
                    <li key={fila.hueco} className="text-xs leading-relaxed">
                      <span className="text-muted">{fila.hueco}</span>{' '}
                      <span aria-hidden>→</span>{' '}
                      <strong className="font-medium">{fila.valor}</strong>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {error && (
              <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm leading-relaxed text-red-700" role="alert">
                {error}
              </p>
            )}

            <div className="flex flex-wrap gap-3">
              <button type="button" onClick={aceptar} className="btn-primary flex-1">
                <CalendarPlus className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                Poner los datos en el mensaje
              </button>
              <button type="button" onClick={onCerrar} className="btn-outline px-5">
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * ¿Ese elemento está dentro de un diálogo abierto ENCIMA de esta ventana?
 *
 * Hace falta porque este diálogo no es el último de la pila: el selector de
 * tratamiento abre el suyo —«Nuevo tratamiento»— y lo pinta DENTRO de esta
 * ventana, así que sus teclas burbujean hasta aquí y un Enter o un Escape
 * suyos acabarían cerrando este diálogo entero con el formulario a medio
 * escribir. Es el mismo fallo que tenía el panel de la conversación de detrás,
 * un nivel más arriba, y se arregla con la misma idea: las teclas del diálogo
 * de encima son del diálogo de encima.
 *
 * Se decide con el DOM y no con una bandera de estado («¿está abierto el
 * selector?») a propósito. Una bandera habría que acordarse de encenderla por
 * cada diálogo que alguien añada aquí dentro algún día, y olvidarse no daría
 * ningún error: daría un Escape que cierra dos ventanas y pierde el trabajo,
 * que es justo lo que no se nota hasta que pasa en el mostrador. El DOM, en
 * cambio, ya lo sabe: lo que distingue al diálogo de encima del de abajo es
 * que el de abajo CONTIENE esta ventana y el de encima no.
 */
function estaEnUnDialogoDeEncima(
  elemento: Element | null | undefined,
  ventana: HTMLElement | null,
): boolean {
  if (!elemento || !ventana) return false;
  const masCercano = elemento.closest('[role="dialog"]');
  if (!masCercano) return false;
  return !masCercano.contains(ventana);
}

/** Lo mismo, para lo que tiene el foco: es lo que recibe las teclas sueltas. */
function elFocoEstaEnUnDialogoDeEncima(ventana: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false;
  return estaEnUnDialogoDeEncima(document.activeElement, ventana);
}
