'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { Loader2, Send, Sparkles, X } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { formatPhone, hoyEnClinica } from '@/lib/format';
import { aplanar, ordenarPorParecido, parecido } from '@/lib/parecido';

/** Cuántos pacientes se traen como mucho para elegir en el chat. */
const TOPE_BUSQUEDA = 12;
import {
  conPacienteElegido,
  conParametros,
  rutaDeLaAccion,
  type PacienteElegido,
} from '@/lib/accionDelAsistente';
import { guardarTratamientoPedido } from '@/lib/tratamientoPedido';
import { EVENTO_PARAMETROS } from '@/lib/parametrosDeLaUrl';

/**
 * El chat del panel.
 *
 * Muestra la conversación y ejecuta lo que el asistente devuelve. Las acciones
 * que solo miran —navegar, buscar, consultar— se hacen de una. Las que
 * escriben esperan a que la persona diga que sí, con el resumen delante.
 *
 * El servidor decide qué es cada cosa; aquí no se adivina. Si llega
 * `necesitaConfirmar`, se pregunta, y punto.
 */

interface Accion {
  type: string;
  [param: string]: unknown;
}

interface Turno {
  de: 'yo' | 'asistente';
  texto: string;
  /** Pendiente de confirmación, con lo que va a pasar escrito. */
  porConfirmar?: { accion: Accion; resumen: string; pase?: string };
  /**
   * Varios pacientes se llaman parecido y hay que elegir cuál.
   *
   * No se adivina: dos pacientes con el mismo nombre en una clínica no son
   * raros —madre e hija, dos primos—, y agendarle la cita al que no era se
   * descubre el día que uno llega y el otro no.
   */
  porElegir?: { opciones: PacienteElegido[]; accion: Accion; campo: 'paciente' | 'cliente' };
  /**
   * Las citas de alguien que tiene más de una, para señalar cuál.
   *
   * Van en su propio campo y no en `porElegir` porque no son lo mismo: las
   * fichas se buscan aquí y las citas llegan ya resueltas del servidor —no hay
   * ruta en el panel que liste las citas de un paciente, y no se va a abrir
   * una solo para esto—.
   */
  porElegirCita?: { opciones: Array<{ id: string; texto: string }>; pacienteId: string; paciente: string };
  /** Ya se resolvió: se contesta sí o no y el bloque queda quieto. */
  resuelto?: 'si' | 'no';
}

interface Respuesta {
  reply: string;
  action?: Accion;
  necesitaConfirmar?: boolean;
  resumen?: string;
  /**
   * El pase firmado que ata el sí a esta propuesta. Viaja de vuelta tal cual;
   * sin él el servidor no acepta la confirmación.
   */
  pase?: string;
}

const SALUDO =
  'Dime qué necesitas. Puedo llevarte a una pantalla, buscar un paciente o una factura, ' +
  'consultar caja, por cobrar e inventario, o dejarte listo un formulario.';

export function Asistente() {
  const router = useRouter();
  const pathname = usePathname();

  const [abierto, setAbierto] = useState(false);
  const [turnos, setTurnos] = useState<Turno[]>([{ de: 'asistente', texto: SALUDO }]);
  const [texto, setTexto] = useState('');
  const [pensando, setPensando] = useState(false);
  const finRef = useRef<HTMLDivElement>(null);
  const campoRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (abierto) {
      finRef.current?.scrollIntoView({ behavior: 'smooth' });
      campoRef.current?.focus();
    }
  }, [turnos, abierto]);

  /** Cierra con Escape, como cualquier panel que se abre encima. */
  useEffect(() => {
    if (!abierto) return;
    const alPulsar = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape') setAbierto(false);
    };
    window.addEventListener('keydown', alPulsar);
    return () => window.removeEventListener('keydown', alPulsar);
  }, [abierto]);

  const decir = useCallback((texto: string) => {
    setTurnos((previos) => [...previos, { de: 'asistente', texto }]);
  }, []);

  /**
   * Un puntero al `enviar` de ESTE render.
   *
   * `ejecutar` está memoizado y no depende de `enviar` —no puede: `enviar` se
   * rehace en cada render porque lee los turnos—. Llamarlo directamente desde
   * dentro congelaría la versión del render en que se creó el callback, y el
   * historial que viajaría al servidor sería el de hace tres mensajes: justo el
   * que no incluye la pregunta que se está contestando.
   */
  const enviarAhora = useRef<typeof enviar | null>(null);

  /**
   * Busca el nombre en la base y decide qué hacer.
   *
   * Devuelve la acción ya enlazada cuando se sabe de quién se habla, o `null`
   * cuando hace falta que la persona elija —y en ese caso deja la pregunta
   * puesta en el chat—.
   */
  const resolverPaciente = useCallback(
    async (accion: Accion, campo: 'paciente' | 'cliente', nombre: string): Promise<Accion | null> => {
      const buscar = async (texto: string) => {
        const salida = await api.get<{ items: PacienteElegido[] }>(
          conParametros('/api/patients', { q: texto, take: TOPE_BUSQUEDA, active: 'true' }),
        );
        return salida.items ?? [];
      };

      let encontrados: PacienteElegido[] = [];
      try {
        encontrados = await buscar(nombre);

        /*
         * Si la búsqueda exacta no encontró nada, se busca a lo bruto y se
         * filtra aquí por parecido.
         *
         * Quien escribe está con un paciente delante: escribe «juan moncay»
         * sin la o, «maria» sin tilde, «muñoz» con ene, o el apellido primero.
         * La base compara letra por letra y distingue las tildes, así que a
         * cualquiera de esas le contesta «no está» — y entonces se crea una
         * ficha repetida, que parte el historial del paciente en dos.
         *
         * Se pide por el TROZO más largo (las primeras letras de la palabra
         * más larga, normalmente el apellido), que es lo que sobrevive a un
         * dedazo al final, y se ordena por parecido descartando lo que no
         * llega. Traer de más y filtrar aquí es más barato que enseñarle a la
         * base a ser tolerante.
         */
        const palabras = aplanar(nombre).split(' ').filter((palabra) => palabra.length >= 3);
        if (encontrados.length === 0 && palabras.length) {
          const masLarga = palabras.reduce((a, b) => (b.length > a.length ? b : a));
          const trozo = masLarga.slice(0, Math.max(4, masLarga.length - 2));
          const candidatos = await buscar(trozo);
          encontrados = ordenarPorParecido(nombre, candidatos);
        } else if (encontrados.length > 1) {
          // Con varios, el mejor escrito va primero: ahorra leer la lista entera.
          encontrados = ordenarPorParecido(nombre, encontrados, 0);
        }
      } catch (fallo) {
        /*
         * Que falle la búsqueda no puede bloquear la cita. Se sigue con el
         * nombre escrito, que es exactamente lo que pasaba antes de esto.
         */
        console.error('[asistente] no se pudo buscar el paciente', fallo);
        return accion;
      }

      if (encontrados.length === 0) return accion;

      /*
       * Uno solo NO basta para enlazar a ciegas.
       *
       * Aquí había un fallo serio: con un único resultado se vinculaba sin
       * mirar si de verdad se parecía. Y la base devuelve un único resultado
       * con una facilidad enorme — «(nombre)» cuando en la clínica solo está
       * «(nombre) (nombre)», porque «ana» está DENTRO de «(nombre)». La cita se
       * colgaba de la historia clínica de otra persona y la confirmación de
       * WhatsApp salía a su teléfono, mientras al paciente de verdad no lo
       * llamaba nadie.
       *
       * Se enlaza solo cuando el nombre escrito y el de la ficha son
       * prácticamente el mismo. Con menos, se enseña igual pero para que una
       * persona lo señale: una pulsación de más no le cuesta nada a nadie,
       * agendarle la cita a quien no era cuesta un paciente.
       */
      if (encontrados.length === 1 && parecido(nombre, encontrados[0].fullName) >= 0.9) {
        return conPacienteElegido(accion, campo, encontrados[0]);
      }

      /*
       * Varios con el mismo nombre exacto siguen siendo varios: aquí NO se
       * desempata por parecido, porque equivocarse de paciente no se nota
       * hasta que alguien llega a una cita que no era suya.
       */
      /*
       * El texto dice cuántos hay DE VERDAD, y avisa si la lista está
       * recortada. Decía «hay 8» cuando se habían pedido 8 y podía haber
       * veinte: quien atiende elegía el menos malo de los ocho creyendo que
       * eran todos, y el paciente correcto era el noveno.
       */
      const hayMas = encontrados.length >= TOPE_BUSQUEDA;
      const cuantos = encontrados.length === 1 ? 'Encontré a una persona' : `Hay ${encontrados.length}${hayMas ? ' o más' : ''} pacientes`;
      setTurnos((previos) => [
        ...previos,
        {
          de: 'asistente',
          texto:
            `${cuantos} que coinciden con «${nombre}». ¿Cuál es?` +
            (hayMas ? '\nSi no está, búscalo dentro del formulario.' : ''),
          porElegir: { opciones: encontrados, accion, campo },
        },
      ]);
      return null;
    },
    [],
  );

  /**
   * Hace la acción.
   *
   * Las de mirar son una navegación con sus parámetros. Las de escribir pegan
   * contra la ruta de siempre, la misma que usa el formulario de la pantalla:
   * no hay un camino paralelo que se salte validaciones.
   */
  /**
   * Navega, y además AVISA.
   *
   * El aviso no sobra: si ya estás en la pantalla a la que vas —pedir
   * «cuántos kapilsan quedan» estando en inventario— React no la vuelve a
   * montar y la pantalla no se enteraría de que ahora hay un filtro. El
   * destino va dentro del aviso porque la dirección del navegador todavía no
   * ha cambiado cuando esto se dispara.
   */
  const ir = useCallback(
    (destino: string) => {
      router.push(destino);
      window.dispatchEvent(new CustomEvent(EVENTO_PARAMETROS, { detail: destino }));
    },
    [router],
  );

  const ejecutar = useCallback(
    async (recibida: Accion) => {
      let accion = recibida;
      const { type, ...params } = accion;

      /*
       * Antes de abrir un formulario con el nombre de un paciente, se mira
       * QUIÉN es.
       *
       * «Hazle una cita a (nombre) (nombre)» llegaba al formulario como un texto
       * suelto, así que la cita quedaba sin ficha y, si el nombre se escribía
       * distinto, se creaba un paciente repetido. Ahora se busca en la base:
       * si hay uno solo, se enlaza y se traen su teléfono y su cédula; si hay
       * varios, se pregunta cuál en el propio chat; y si no hay ninguno, se
       * sigue igual que antes, que para eso el formulario también sirve para
       * dar de alta.
       */
      /*
       * `elegir_paciente` es la acción que mandan cancelar y reagendar cuando
       * hay más de una ficha con ese nombre. Reusa este mismo camino —buscar,
       * pintar los botones, esperar a que señalen— en vez de inventarse otro:
       * equivocarse de paciente cuesta lo mismo creando una cita que
       * cancelándola.
       */
      const campo =
        type === 'nueva_cita' || type === 'elegir_paciente'
          ? 'paciente'
          : type === 'nueva_factura'
            ? 'cliente'
            : null;
      if (campo && typeof params[campo] === 'string' && !params.pacienteId) {
        const resuelta = await resolverPaciente(accion, campo, String(params[campo]));
        if (!resuelta) return;
        accion = resuelta;
      }

      /*
       * Casi todo es ir a una pantalla con sus filtros puestos, y ese mapa vive
       * fuera —en `accionDelAsistente`— para poder probarlo sin navegador.
       */
      const destino = rutaDeLaAccion(accion);
      if (destino) {
        // El tratamiento va por memoria, no por la dirección (ver tratamientoPedido).
        if (accion.type === 'nueva_cita') guardarTratamientoPedido(accion.motivo);
        ir(destino);
        return;
      }

      switch (type) {
        /*
         * Señalada la ficha, se le vuelve a preguntar al asistente CON EL ID.
         *
         * No se navega a ninguna pantalla a propósito: cancelar no tiene
         * formulario que rellenar, así que mandar a la agenda a buscar la cita
         * y darle al botón es más trabajo del que el asistente ahorra. Lo que
         * pasa es que la conversación sigue donde iba —«la cita es el jueves a
         * las 3, ¿la cancelo?»— pero ya sin ninguna duda de a quién.
         */
        /*
         * Varias citas del mismo paciente: se pintan para señalar cuál. Las
         * opciones vienen DENTRO de la acción, ya resueltas por el servidor.
         */
        case 'elegir_cita': {
          const opciones = Array.isArray(params.opciones)
            ? (params.opciones as Array<{ id?: unknown; texto?: unknown }>)
                .filter((o) => typeof o?.id === 'string' && typeof o?.texto === 'string')
                .map((o) => ({ id: String(o.id), texto: String(o.texto) }))
            : [];
          if (!opciones.length) {
            decir('No me llegaron las citas para elegir. Dime cuál es y seguimos.');
            return;
          }
          setTurnos((previos) => [
            ...previos,
            {
              de: 'asistente',
              texto: `${String(params.paciente ?? 'Esa persona')} tiene ${opciones.length} citas próximas. ¿Cuál?`,
              porElegirCita: {
                opciones,
                pacienteId: String(params.pacienteId ?? ''),
                paciente: String(params.paciente ?? ''),
              },
            },
          ]);
          return;
        }

        case 'elegir_paciente': {
          const quien = typeof params.paciente === 'string' ? params.paciente : 'ese paciente';
          await enviarAhora.current?.(`Es ${quien}`, undefined, String(params.pacienteId ?? ''));
          return;
        }

        case 'movimiento_inventario': {
          /*
           * Esta sí escribe, y ya viene confirmada: el servidor no deja llegar
           * aquí nada que la persona no haya aceptado.
           */
          const productos = await api.get<{ items: Array<{ id: string; name: string }> }>(
            conParametros('/api/inventario', { q: params.producto }),
          );
          const producto = productos.items[0];
          if (!producto) {
            decir(`No encontré ningún producto que se llame «${params.producto}».`);
            return;
          }
          if (productos.items.length > 1) {
            decir(
              `Hay ${productos.items.length} productos que coinciden con «${params.producto}». ` +
                'Mejor regístralo desde inventario para no equivocar el producto.',
            );
            ir(conParametros('/admin/inventario', { q: params.producto }));
            return;
          }

          /*
           * La ruta pide la fecha PARTIDA —`fecha` y `hora`, en hora de la
           * clínica— y no un instante ya resuelto. Esto mandaba un `occurredAt`
           * que no existe en su esquema, así que `fecha` faltaba y la petición
           * se rechazaba SIEMPRE: el movimiento no se guardaba nunca y el chat
           * decía que sí. Como la existencia se calcula sumando movimientos,
           * cada salida perdida dejaba el inventario alto para siempre.
           */
          await api.post('/api/inventario/movimientos', {
            productId: producto.id,
            type: params.tipo,
            /*
             * `USO_EN_PACIENTE` no se manda aunque el modelo lo proponga: ese
             * motivo exige a qué paciente se le aplicó, y el asistente no
             * pregunta por el paciente. Se guardaría como un rechazo más.
             */
            reason:
              params.motivo && params.motivo !== 'USO_EN_PACIENTE'
                ? params.motivo
                : params.tipo === 'ENTRADA'
                  ? 'COMPRA'
                  : 'OTRO',
            quantity: params.cantidad,
            // El día de la CLÍNICA, no el del equipo: la hora la pone la ruta.
            fecha: hoyEnClinica(),
          });
          decir(`Registrado: ${params.tipo === 'SALIDA' ? 'salida' : 'entrada'} de ${params.cantidad} de «${producto.name}».`);
          ir(conParametros('/admin/inventario', { q: producto.name }));
          return;
        }

        default:
          decir('Esa acción todavía no la sé hacer.');
      }
    },
    [ir, decir, resolverPaciente],
  );

  async function enviar(
    mensaje: string,
    confirmar?: { type: string; params: Accion; pase?: string },
    /**
     * El id de la ficha que se acaba de señalar en la lista de botones.
     *
     * Va por su lado y NO dentro del mensaje. El texto que se manda al señalar
     * es «Es (nombre) (nombre) (nombre) (nombre)», y por ese nombre el servidor volvería a
     * encontrar a los mismos tres Juanes y a enseñar la lista otra vez. Lo que
     * desempata es el identificador.
     */
    pacienteElegido?: string,
    /** Cuál de sus citas se señaló, cuando tiene más de una. */
    citaElegida?: string,
  ) {
    const limpio = mensaje.trim();
    if (!limpio && !confirmar) return;

    /*
     * LAS LISTAS DE ANTES SE CIERRAN AL ESCRIBIR, y no es cosmética.
     *
     * Una lista de pacientes o de citas se quedaba abierta para siempre: diez
     * mensajes después se podía pulsar y mandaba la elección de entonces, con
     * la conversación ya hablando de otra persona. El servidor la daba por
     * buena. Si se sigue escribiendo, lo de arriba ya no viene a cuento.
     */
    if (limpio) {
      setTurnos((previos) => [
        ...previos.map((t) =>
          t.porElegir || t.porElegirCita ? { ...t, porElegir: undefined, porElegirCita: undefined } : t,
        ),
        { de: 'yo', texto: limpio },
      ]);
    }
    setTexto('');
    setPensando(true);

    try {
      /*
       * Solo los últimos turnos. Mandar la conversación entera no mejora la
       * respuesta y sí hace cada mensaje más caro.
       */
      const history = turnos
        .filter((t) => !t.porConfirmar)
        .slice(-8)
        .map((t) => ({
          role: t.de === 'yo' ? ('user' as const) : ('assistant' as const),
          // Recortado al mismo largo que acepta el servidor: un turno más
          // largo haría rebotar la petición entera por un mensaje viejo.
          content: t.texto.slice(0, 600),
        }));

      const salida = await api.post<Respuesta>(
        '/api/asistente',
        {
          message: limpio || 'sí',
          history,
          pantalla: pathname,
          ...(confirmar
            ? { confirmar: { type: confirmar.type, params: confirmar.params, pase: confirmar.pase } }
            : {}),
          ...(pacienteElegido ? { pacienteElegido } : {}),
          ...(citaElegida ? { citaElegida } : {}),
        },
        /*
         * El navegador espera MÁS que el servidor a propósito. El servidor
         * corta la llamada al modelo a los 20 segundos y contesta con una
         * frase escrita; si el navegador cortara antes, esa frase no llegaría
         * y la persona vería un error de red pelado.
         */
        { signal: AbortSignal.timeout(45_000) },
      );

      if (salida.necesitaConfirmar && salida.action) {
        setTurnos((previos) => [
          ...previos,
          {
            de: 'asistente',
            texto: salida.reply,
            porConfirmar: {
              accion: salida.action!,
              resumen: salida.resumen ?? '',
              pase: salida.pase,
            },
          },
        ]);
        return;
      }

      decir(salida.reply);
      if (salida.action) await ejecutar(salida.action);
    } catch (fallo) {
      /* El detalle técnico se queda en la consola; aquí va una frase. */
      console.error('[asistente]', fallo);
      decir(
        fallo instanceof Error && fallo.message
          ? fallo.message
          : 'No pude responder ahora mismo. Inténtalo otra vez.',
      );
    } finally {
      setPensando(false);
    }
  }

  /*
   * Se actualiza en CADA render, justo después de declarar `enviar`. Así lo que
   * hay en la referencia es siempre el último, con los turnos al día.
   */
  enviarAhora.current = enviar;

  /** Se eligió uno de los pacientes de la lista: se sigue con ese. */
  function elegirPaciente(indice: number, quien: PacienteElegido) {
    const turno = turnos[indice];
    if (!turno?.porElegir) return;

    const { accion, campo } = turno.porElegir;
    // La lista se cierra y queda escrito a quién se eligió, para que la
    // conversación se pueda releer después y se entienda qué pasó.
    setTurnos((previos) =>
      previos.map((t, i) =>
        i === indice ? { ...t, porElegir: undefined, texto: `${t.texto}\n→ ${quien.fullName}` } : t,
      ),
    );
    void ejecutar(conPacienteElegido(accion, campo, quien));
  }

  /** Se señaló una de las citas: se sigue con esa, por su identificador. */
  function elegirCita(indice: number, cual: { id: string; texto: string }) {
    const turno = turnos[indice];
    if (!turno?.porElegirCita) return;

    const { pacienteId } = turno.porElegirCita;
    setTurnos((previos) =>
      previos.map((t, i) =>
        i === indice ? { ...t, porElegirCita: undefined, texto: `${t.texto}\n→ ${cual.texto}` } : t,
      ),
    );
    /*
     * Se manda la ficha TAMBIÉN, no solo la cita: el servidor vuelve a resolver
     * de quién se habla en cada mensaje, y sin ella volvería a preguntar cuál
     * de los tres Juanes era antes de llegar a mirar la cita señalada.
     */
    void enviarAhora.current?.(`Esa: ${cual.texto}`, undefined, pacienteId, cual.id);
  }

  function responderConfirmacion(indice: number, acepta: boolean) {
    const turno = turnos[indice];
    if (!turno?.porConfirmar) return;

    setTurnos((previos) =>
      previos.map((t, i) => (i === indice ? { ...t, resuelto: acepta ? 'si' : 'no' } : t)),
    );

    if (!acepta) {
      decir('Listo, no hago nada.');
      return;
    }

    const { type, ...params } = turno.porConfirmar.accion;
    void enviar('', { type, params: { type, ...params }, pase: turno.porConfirmar.pase });
  }

  return (
    <>
      {!abierto && (
        <button
          type="button"
          onClick={() => setAbierto(true)}
          aria-label="Abrir el asistente"
          /*
           * Abajo a la DERECHA. Estaba a la izquierda y ahí se montaba encima
           * del «Cerrar sesión» del menú lateral: tapaba un botón que la gente
           * usa todos los días.
           *
           * Flotando de verdad: sombra de elevación, un aro claro que lo separa
           * del fondo cuando debajo hay una tabla, y el vaivén lento de
           * `asistente-flotar`. Con `motion-safe` para que quien pida menos
           * movimiento en su sistema lo vea quieto.
           */
          className="group fixed bottom-6 right-6 z-40 grid h-14 w-14 place-items-center rounded-full border border-line bg-surface shadow-lift ring-4 ring-surface/70 transition-transform duration-300 hover:scale-110 motion-safe:animate-asistente-flotar"
        >
          {/*
            El isotipo de la clínica, no un icono genérico. Es el mismo archivo
            que usa la web, sobre círculo claro: el isotipo lleva negro dentro y
            sobre el verde de la marca se perdía.
          */}
          <Image
            src="/isotipo.png"
            alt=""
            width={64}
            height={64}
            // 40 dentro de 56: el PNG trae bastante aire alrededor del
            // monograma, y más pequeño el «CL» no se lee.
            className="h-10 w-10 object-contain"
            aria-hidden
          />
          {/* Un punto para que se note que es el asistente y no un adorno. */}
          <span
            aria-hidden
            className="absolute -right-0.5 -top-0.5 grid h-5 w-5 place-items-center rounded-full bg-brand-700 text-white shadow-soft"
          >
            <Sparkles className="h-3 w-3" strokeWidth={2} />
          </span>
        </button>
      )}

      {abierto && (
        <div
          role="dialog"
          aria-label="Asistente"
          /*
           * En móvil ocupa el ancho de la pantalla; de tablet para arriba se
           * ancla a la derecha, donde ahora está el botón que la abre.
           */
          className="fixed inset-x-3 bottom-3 z-40 flex max-h-[min(34rem,80vh)] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-lift sm:inset-x-auto sm:right-6 sm:w-[24rem]"
        >
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-cream px-4 py-3">
            <span className="flex items-center gap-2 font-display text-lg">
              {/* El mismo isotipo del botón: quien abre el panel ve que es el mismo. */}
              <Image
                src="/isotipo.png"
                alt=""
                width={48}
                height={48}
                className="h-5 w-5 object-contain"
                aria-hidden
              />
              Asistente
            </span>
            <button
              type="button"
              onClick={() => setAbierto(false)}
              aria-label="Cerrar"
              className="rounded-lg p-1.5 text-muted transition-colors hover:bg-brand-50"
            >
              <X className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            </button>
          </header>

          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {turnos.map((turno, indice) => (
              <div
                key={`${indice}-${turno.texto.slice(0, 12)}`}
                className={turno.de === 'yo' ? 'flex justify-end' : 'flex justify-start'}
              >
                <div
                  className={`max-w-[85%] whitespace-pre-line rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                    turno.de === 'yo'
                      ? 'bg-brand-700 text-white'
                      : 'bg-cream text-ink'
                  }`}
                >
                  {turno.texto}

                  {turno.porConfirmar && !turno.resuelto && (
                    <div className="mt-3 border-t border-line pt-3">
                      <p className="text-xs text-muted">{turno.porConfirmar.resumen}</p>
                      <div className="mt-2 flex gap-2">
                        <button
                          type="button"
                          onClick={() => responderConfirmacion(indice, true)}
                          className="rounded-lg bg-brand-700 px-3 py-1.5 text-xs font-medium text-white"
                        >
                          Sí, hazlo
                        </button>
                        <button
                          type="button"
                          onClick={() => responderConfirmacion(indice, false)}
                          className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium"
                        >
                          No
                        </button>
                      </div>
                    </div>
                  )}

                  {turno.porElegir && (
                    <div className="mt-3 space-y-1.5 border-t border-line pt-3">
                      {turno.porElegir.opciones.map((quien) => (
                        <button
                          key={quien.id}
                          type="button"
                          onClick={() => elegirPaciente(indice, quien)}
                          className="flex w-full flex-col items-start rounded-lg border border-line bg-surface px-3 py-2 text-left transition-colors hover:border-brand-700 hover:bg-brand-50"
                        >
                          <span className="text-xs font-medium text-ink">{quien.fullName}</span>
                          {/*
                            La cédula y el teléfono son lo único que de verdad
                            distingue a dos personas que se llaman igual. Sin
                            ellos la lista no sirve para elegir.
                          */}
                          <span className="text-[11px] text-muted">
                            {[quien.documentId ? `CC ${quien.documentId}` : null, formatPhone(quien.phone)]
                              .filter(Boolean)
                              .join(' · ') || 'Sin documento ni teléfono'}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {turno.porElegirCita && (
                    <div className="mt-3 space-y-1.5 border-t border-line pt-3">
                      {turno.porElegirCita.opciones.map((cual) => (
                        <button
                          key={cual.id}
                          type="button"
                          onClick={() => elegirCita(indice, cual)}
                          className="flex w-full flex-col items-start rounded-lg border border-line bg-surface px-3 py-2 text-left transition-colors hover:border-brand-700 hover:bg-brand-50"
                        >
                          <span className="text-xs font-medium text-ink">{cual.texto}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {turno.resuelto && (
                    <p className="mt-2 text-xs text-muted">
                      {turno.resuelto === 'si' ? 'Confirmado.' : 'Cancelado.'}
                    </p>
                  )}
                </div>
              </div>
            ))}

            {pensando && (
              <div className="flex items-center gap-2 text-sm text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                Pensando…
              </div>
            )}
            <div ref={finRef} />
          </div>

          <form
            onSubmit={(evento) => {
              evento.preventDefault();
              void enviar(texto);
            }}
            className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-3"
          >
            <label htmlFor="asistente-mensaje" className="sr-only">
              Escríbele al asistente
            </label>
            <input
              id="asistente-mensaje"
              ref={campoRef}
              value={texto}
              onChange={(evento) => setTexto(evento.target.value)}
              placeholder="Llévame a caja…"
              disabled={pensando}
              className="field flex-1 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={pensando || !texto.trim()}
              aria-label="Enviar"
              className="btn-primary shrink-0 px-3 py-2"
            >
              <Send className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
