'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Fragment, useEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  ChevronUp,
  ClipboardList,
  FileSignature,
  HandCoins,
  History,
  Images,
  LayoutDashboard,
  Lock,
  MessageCircle,
  Package,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  Settings,
  ShieldCheck,
  Users,
  UserRound,
  Wallet,
  X,
} from 'lucide-react';
import { Asistente } from '@/components/admin/Asistente';
import { AuthGuard } from '@/components/admin/AuthGuard';
import { CampanaAvisos } from '@/components/admin/CampanaAvisos';
import { DialogoHost } from '@/components/admin/Dialogo';
import { Logo, LogoMark } from '@/components/site/Logo';
import { api, clearToken } from '@/lib/apiClient';
import { elegirMedico, useMedicoElegido, type MedicoDelPanel } from '@/lib/medicoElegido';
import type { Role } from '@/lib/types';

/** Una sección del panel, tal como aparece en la barra. */
interface Entrada {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  /**
   * Quién ve el enlace. Sin `roles`, lo ve cualquiera con sesión.
   *
   * Esto NO es la seguridad: las rutas de la API ya exigen el rol por su cuenta
   * con `requireRole`, y ahí es donde de verdad se decide. Aquí se decide otra
   * cosa, que también importa: que quien atiende el mostrador no tenga delante
   * un botón que solo le va a devolver un error, ni la duda de si debería
   * tocarlo.
   */
  roles?: Role[];
  /**
   * Lleva encima el número de cosas pendientes, y de QUÉ bandeja.
   *
   * Hoy hay una sola bandeja y por tanto un solo valor posible, pero sigue
   * siendo un nombre y no un `boolean`: con `boolean` había un único contador
   * compartido, y el día que vuelva a haber dos bandejas eso significa enseñar
   * en una el número de la otra —un 3 al lado de una bandeja vacía manda a
   * recepción a buscar un trabajo que no está ahí—. El nombre obliga a decir
   * de cuál es el número.
   */
  avisa?: 'whatsapp';
}

/**
 * Las secciones de la barra, por grupos.
 *
 * Eran quince entradas planas, y una lista de quince no se lee: se recorre. Con
 * encabezados hay dos bloques cortos, y encontrar «Caja y cierre» pasa de
 * repasar quince nombres a mirar el bloque de «Dinero». Los encabezados son
 * TEXTO, no enlaces: no llevan a ninguna parte, y por eso no tienen fondo, ni
 * borde, ni cambian de color al pasar por encima —todo lo que parece tocable y
 * no lo es, se toca una vez y enseña que el panel no responde—.
 *
 * Cuatro de las quince salieron a Configuración (Tratamientos, Sitio web,
 * Integraciones y las plantillas de consentimiento) y una desapareció como
 * sección propia: Mensajes, que ahora es una pestaña dentro de WhatsApp.
 */
const NAV: Array<{ titulo: string; entradas: Entrada[] }> = [
  {
    /*
     * El trabajo del día, en el orden en que pasa: se mira cómo viene la
     * jornada, se atiende la agenda, se contesta lo que llegó, y después se
     * trabaja sobre el paciente que está delante.
     */
    titulo: 'Día a día',
    entradas: [
      { href: '/admin', label: 'Tablero', icon: LayoutDashboard },
      { href: '/admin/citas', label: 'Citas', icon: CalendarDays },
      /*
       * Sin `roles`: la usa RECEPCIÓN, que es quien puede contestar un
       * WhatsApp, y dejarla solo para ADMIN sería volver a dejar la bandeja sin
       * lector, que es el problema que esa pantalla vino a resolver.
       */
      { href: '/admin/whatsapp', label: 'WhatsApp', icon: MessageCircle, avisa: 'whatsapp' },
      { href: '/admin/pacientes', label: 'Pacientes', icon: Users },
      { href: '/admin/control-pacientes', label: 'Control de pacientes', icon: ClipboardList },
      /*
       * El saludo a la base de pacientes de la doctora (21/12). Solo ADMIN:
       * tiene los datos de cientos de personas y decide a quién se le escribe.
       */
      { href: '/admin/pacientes-anteriores', label: 'Pacientes anteriores', icon: History, roles: ['ADMIN'] },
      /*
       * Firmar se queda en la barra, y con el nombre de lo que hace. Es trabajo
       * del día —el paciente delante, con la tablet— y empieza casi siempre sin
       * la ficha abierta: desde aquí es un clic. Lo que se fue a Configuración
       * es el TEXTO de los consentimientos, que es lo que se tocaba tres veces
       * al año.
       */
      { href: '/admin/consentimientos', label: 'Firmar consentimiento', icon: FileSignature },
      { href: '/admin/fotos', label: 'Fotos de pacientes', icon: Images },
    ],
  },
  {
    /*
     * Inventario entra en «Dinero» y no en un grupo propio. No es evidente
     * —son frascos, no plata— pero es de donde salen los costos y lo que se
     * vende en el mostrador, y abrir un tercer encabezado para una sola entrada
     * añade un renglón que hay que leer para no encontrar nada que elegir.
     */
    titulo: 'Dinero',
    entradas: [
      { href: '/admin/facturacion', label: 'Facturación', icon: Receipt },
      // Va pegado a Facturación y antes de Caja: es la misma plata, mirada desde
      // el otro lado — lo que se emitió y todavía no ha entrado.
      { href: '/admin/por-cobrar', label: 'Por cobrar', icon: HandCoins },
      { href: '/admin/caja', label: 'Caja y cierre', icon: Wallet },
      { href: '/admin/inventario', label: 'Inventario', icon: Package },
    ],
  },
];

/**
 * Secciones que ya no están en la barra pero siguen teniendo dueño.
 *
 * Existe por una razón que no es cosmética: `seccionDe` es lo que decide si la
 * pantalla se monta o si sale el aviso de «no disponible para tu cuenta», y una
 * ruta que no esté en ninguna lista se da por libre para todos. Sin esto, sacar
 * «Integraciones» de la barra habría dejado de ocultar el enlace y de paso
 * habría abierto la pantalla a cualquiera que escribiera la dirección a mano:
 * el rol se habría perdido justo donde se pensaba que se estaba ordenando.
 *
 * `/admin/mensajes` sigue aquí aunque ya no sea una sección del menú: la ruta
 * existe mientras se convierte en una pestaña de WhatsApp, y entrar por la
 * dirección tiene que seguir funcionando.
 */
const FUERA_DE_LA_BARRA: Array<{ href: string; label: string; roles?: Role[] }> = [
  { href: '/admin/configuracion', label: 'Configuración' },
  { href: '/admin/cuenta', label: 'Mi cuenta' },
  { href: '/admin/tratamientos', label: 'Tratamientos' },
  { href: '/admin/mensajes', label: 'Mensajes' },
  { href: '/admin/sitio', label: 'Sitio web', roles: ['ADMIN'] },
  { href: '/admin/integraciones', label: 'Integraciones', roles: ['ADMIN'] },
];

/**
 * Todas las secciones con dueño, en una sola lista.
 *
 * El orden importa: `seccionDe` se queda con la primera que encaje por
 * `startsWith`, así que las de la barra van antes. Hoy ningún prefijo de las de
 * abajo se come a otra —`/admin/configuracion/consentimientos` no empieza por
 * `/admin/consentimientos`—, y se deja así de propósito.
 */
const SECCIONES: Array<{ href: string; roles?: Role[] }> = [
  ...NAV.flatMap((grupo) => grupo.entradas),
  ...FUERA_DE_LA_BARRA,
];

/** La sección de soporte. No va en `NAV`: solo se añade para un correo de soporte. */
const RUTA_DE_SOPORTE = '/admin/calidad';
const ENTRADA_DE_SOPORTE: Entrada = { href: RUTA_DE_SOPORTE, label: 'Calidad del bot', icon: ShieldCheck };

/** Dónde queda anotado si la barra estaba plegada, para no repetir el gesto. */
const CLAVE_PLEGADA = 'clinilaser:barra-plegada';

/**
 * El ancho es fijo: 224 px (`lg:w-56`), y 76 px plegada.
 *
 * Se probó dejarlo ajustable arrastrando el borde y se quitó a propósito: son
 * dos estados —ancha o de iconos— y con eso alcanza. Un ancho libre añade un
 * gesto que aprender y una forma más de que el panel se vea distinto en cada
 * computador, a cambio de nada que haga falta.
 */

/**
 * ¿La ruta es de esta sección? La misma dirección o algo debajo de ella.
 *
 * Con un `startsWith` a secas, «/admin/pacientes-anteriores» contaba como
 * «/admin/pacientes»: se encendían las dos entradas de la barra y, peor, la
 * pantalla heredaba los permisos de Pacientes en vez de los suyos (21/12).
 */
function esDeLaSeccion(pathname: string, href: string): boolean {
  if (href === '/admin') return pathname === '/admin';
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** La sección a la que pertenece una ruta, para saber qué rol pide. */
function seccionDe(pathname: string) {
  return SECCIONES.find((item) => esDeLaSeccion(pathname, item.href));
}

/** Las iniciales sirven de retrato cuando no cabe el nombre entero. */
function iniciales(nombre: string) {
  return nombre
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((parte) => parte[0]?.toUpperCase() ?? '')
    .join('');
}

/**
 * El menú del perfil, en el pie de la barra.
 *
 * El nombre del usuario era un enlace suelto a «Mi cuenta». Ahora abre un menú
 * de dos entradas, porque hizo falta un sitio para «Configuración» y este es el
 * sitio: lo que se ajusta una vez al año no puede estar en la barra compitiendo
 * con Citas, pero tampoco puede estar escondido en una dirección que haya que
 * recordar. El perfil es donde todo el mundo busca los ajustes.
 *
 * «Cerrar sesión» NO entra en el menú y se queda a la vista, debajo. Es la
 * única acción del pie que alguien puede necesitar con prisa —un mostrador es
 * un equipo compartido— y meterla aquí le habría costado un clic y un
 * descubrimiento.
 *
 * El panel se dibuja hacia ARRIBA y pegado al pie. Hacia abajo no hay sitio: el
 * pie ya está contra el borde de la pantalla. Y plegada la barra se abre hacia
 * la derecha, donde sí hay espacio, que es lo que permite que 76 px de ancho no
 * recorten el menú.
 */
function MenuDePerfil({
  nombre,
  rol,
  plegada,
}: {
  nombre: string;
  rol: string;
  plegada: boolean;
}) {
  const [abierto, setAbierto] = useState(false);
  const caja = useRef<HTMLDivElement>(null);
  const pathname = usePathname();

  // Al navegar se cierra solo: si no, el menú se queda abierto encima de la
  // pantalla que se acaba de pedir.
  useEffect(() => setAbierto(false), [pathname]);

  // Cerrar al tocar fuera y con Escape, como la campana de avisos.
  useEffect(() => {
    if (!abierto) return undefined;

    function fuera(evento: MouseEvent) {
      if (!caja.current?.contains(evento.target as Node)) setAbierto(false);
    }
    function alPulsar(evento: KeyboardEvent) {
      if (evento.key === 'Escape') setAbierto(false);
    }

    document.addEventListener('mousedown', fuera);
    document.addEventListener('keydown', alPulsar);
    return () => {
      document.removeEventListener('mousedown', fuera);
      document.removeEventListener('keydown', alPulsar);
    };
  }, [abierto]);

  /** Lo que se esconde cuando la barra está plegada, solo en escritorio. */
  const soloAncha = plegada ? 'lg:hidden' : '';

  return (
    <div ref={caja} className="relative min-w-0 flex-1">
      {abierto && (
        <div
          className={`absolute bottom-full left-0 z-50 mb-2 w-full overflow-hidden rounded-xl border border-line bg-surface shadow-lift ${
            plegada ? 'lg:bottom-0 lg:left-full lg:mb-0 lg:ml-2 lg:w-52' : ''
          }`}
        >
          <Link
            href="/admin/cuenta"
            className="flex items-center gap-2.5 px-4 py-3 text-sm transition-colors hover:bg-brand-50"
          >
            <UserRound className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} aria-hidden />
            Mi cuenta
          </Link>
          {/*
            Configuración dice en su propia pantalla lo que hay dentro. Aquí no
            se desglosa a propósito: un submenú con cuatro entradas más dentro de
            un menú que ya está dentro de una barra es exactamente el tipo de
            laberinto que este cambio vino a deshacer.
          */}
          <Link
            href="/admin/configuracion"
            className="flex items-center gap-2.5 border-t border-line px-4 py-3 text-sm transition-colors hover:bg-brand-50"
          >
            <Settings className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} aria-hidden />
            Configuración
          </Link>
        </div>
      )}

      <button
        type="button"
        onClick={() => setAbierto((estaba) => !estaba)}
        aria-expanded={abierto}
        aria-haspopup="true"
        /* El nombre entero en el `aria-label`: plegada solo se ven las
           iniciales, y «MR» no dice de quién es la sesión abierta. */
        aria-label={`${nombre}, ${rol}. Mi cuenta y configuración`}
        title={plegada ? `${nombre} · ${rol}` : undefined}
        className={`flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-brand-50 ${
          plegada ? 'lg:justify-center lg:px-0' : ''
        }`}
      >
        {/* Plegada, el retrato son las iniciales: es lo único que cabe en 76 px. */}
        {plegada && (
          <span className="hidden h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-semibold text-brand-800 lg:grid">
            {iniciales(nombre)}
          </span>
        )}

        <span className={`min-w-0 flex-1 ${soloAncha}`}>
          <span className="block truncate text-sm font-medium">{nombre}</span>
          <span className="mt-0.5 block truncate text-xs capitalize text-muted">{rol}</span>
        </span>

        <ChevronUp
          className={`h-4 w-4 shrink-0 text-muted transition-transform ${soloAncha} ${
            abierto ? '' : 'rotate-180'
          }`}
          strokeWidth={1.8}
          aria-hidden
        />
      </button>
    </div>
  );
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();

  /**
   * El menú solo existe por debajo de `lg`. De ahí para arriba la barra
   * lateral es fija y este estado no pinta nada.
   */
  const [menuAbierto, setMenuAbierto] = useState(false);
  const botonMenu = useRef<HTMLButtonElement>(null);
  const botonCerrar = useRef<HTMLButtonElement>(null);

  /**
   * La barra reducida a iconos, solo en escritorio.
   *
   * Empieza siempre desplegada y el valor guardado se lee ya montado: leerlo
   * durante el render daría un HTML distinto en el servidor y en el navegador,
   * que es de las pocas cosas que React no perdona. `listo` existe para eso:
   * hasta que no se ha leído no se anima el ancho, así que quien tenía la barra
   * plegada no ve cómo se encoge cada vez que entra.
   */
  const [plegada, setPlegada] = useState(false);
  const [listo, setListo] = useState(false);

  useEffect(() => {
    try {
      setPlegada(window.localStorage.getItem(CLAVE_PLEGADA) === '1');
    } catch {
      // Navegador con el almacenamiento capado: se queda desplegada y ya.
    }
    setListo(true);
  }, []);

  function recordar(clave: string, valor: string) {
    try {
      window.localStorage.setItem(clave, valor);
    } catch {
      // Si no se puede guardar, el cambio vale para esta sesión igual.
    }
  }

  function alternarPlegada() {
    setPlegada((estaba) => {
      const ahora = !estaba;
      recordar(CLAVE_PLEGADA, ahora ? '1' : '0');
      return ahora;
    });
  }

  // Al navegar se cierra solo: si no, quien toca un enlace se queda mirando el
  // menú encima de la página que acaba de pedir.
  useEffect(() => {
    setMenuAbierto(false);
  }, [pathname]);

  /**
   * Cuántas cosas quedan sin atender en cada bandeja.
   *
   * Va en el menú porque nadie entra a mirar una bandeja por si acaso: si el
   * número no está a la vista, los mensajes se quedan ahí. Se vuelve a pedir al
   * cambiar de pantalla, que es cuando puede haber cambiado —justo después de
   * marcar uno como atendido, sin ir más lejos.
   */
  const [pendientes, setPendientes] = useState({ whatsapp: 0 });

  /*
   * LOS DOS MÉDICOS (23/12). El selector sale solo si hay más de uno y quien
   * entra no es uno de ellos: al médico el servidor le muestra lo suyo siempre.
   */
  const medicoElegido = useMedicoElegido();
  const [medicos, setMedicos] = useState<{ items: MedicoDelPanel[]; propio: string | null }>({
    items: [],
    propio: null,
  });
  useEffect(() => {
    if (pathname === '/admin/login') return undefined;
    const control = new AbortController();
    api
      .get<{ items: MedicoDelPanel[]; propio: string | null }>('/api/medicos', { signal: control.signal })
      .then((d) => {
        setMedicos(d);
        // Un médico que ya no existe se olvida, para no dejar el panel filtrando por nada.
        if (medicoElegido !== 'todos' && !d.items.some((m) => m.slug === medicoElegido)) elegirMedico('todos');
      })
      .catch(() => {});
    return () => control.abort();
    // Solo al entrar: la lista de médicos casi nunca cambia.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname === '/admin/login']);
  const conSelector = !medicos.propio && medicos.items.length > 1;

  useEffect(() => {
    if (pathname === '/admin/login') return undefined;

    const control = new AbortController();

    /**
     * Las tres cuentas van a un solo número, el de WhatsApp.
     *
     * Antes eran dos bandejas con dos números: «Mensajes» sumaba los mensajes
     * del formulario de la web sin contestar y los recordatorios de mañana sin
     * mandar, y «WhatsApp» contaba sus conversaciones. Mensajes dejó de ser una
     * sección —ahora es una pestaña dentro de WhatsApp— y su cuenta NO podía
     * desaparecer con ella: un mensaje de la web que nadie ve es una persona
     * esperando una respuesta que el centro ni sabe que pidió, y ese es
     * exactamente el problema por el que esa pantalla se escribió.
     *
     * Se suman porque el menú responde a una sola pregunta —«¿me falta algo
     * ahí?»— y es la misma pantalla: adentro, cada pestaña dice cuántos son los
     * suyos. Esto DEPENDE de que las pestañas lleven su propio número; si
     * entraran sin contador, un 5 en el menú dejaría a recepción abriendo la
     * conversación equivocada hasta dar con los dos que estaban en la otra
     * pestaña.
     *
     * El de WhatsApp cuenta CONVERSACIONES, no mensajes: una persona que
     * escribió tres veces es una sola llamada que devolver, y un 3 donde hay un
     * solo asunto hace que el número deje de significar nada.
     *
     * Cada petición lleva su propio `catch`: el contador es un adorno útil, y
     * una ruta que falle no puede dejar el panel sin menú.
     */
    void Promise.all([
      api
        .get<{ sinAtender: number }>('/api/contact-messages?handled=false&take=1', {
          signal: control.signal,
        })
        .then((d) => d.sinAtender ?? 0)
        .catch(() => 0),
      api
        .get<{ pendientes: number }>('/api/appointments/recordatorios', {
          signal: control.signal,
        })
        .then((d) => d.pendientes ?? 0)
        .catch(() => 0),
      api
        .get<{ sinAtender: number }>('/api/whatsapp/conversaciones?pendientes=true&take=1', {
          signal: control.signal,
        })
        .then((d) => d.sinAtender ?? 0)
        .catch(() => 0),
    ]).then(([web, recordatorios, conversaciones]) =>
      setPendientes({ whatsapp: web + recordatorios + conversaciones }),
    );

    return () => control.abort();
  }, [pathname]);

  useEffect(() => {
    if (!menuAbierto) return undefined;

    function alPulsar(evento: KeyboardEvent) {
      if (evento.key === 'Escape') setMenuAbierto(false);
    }

    window.addEventListener('keydown', alPulsar);
    botonCerrar.current?.focus();

    // El menú tapa la pantalla: sin esto el dedo arrastra la página de detrás.
    const overflowPrevio = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', alPulsar);
      document.body.style.overflow = overflowPrevio;
    };
  }, [menuAbierto]);

  function cerrarMenu() {
    setMenuAbierto(false);
    // El foco vuelve de donde salió, o se pierde al principio de la página.
    botonMenu.current?.focus();
  }

  // El login no lleva barra lateral ni exige sesión.
  if (pathname === '/admin/login') return <>{children}</>;

  function logout() {
    clearToken();
    // La cookie de los archivos también: si no, seguía abriendo fotos 8 horas.
    void fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    router.replace('/admin/login');
  }

  /**
   * Plegada solo tiene sentido de `lg` para arriba: en el celular el panel es
   * un cajón que se abre entero. Por eso todo lo que sigue va con `lg:`.
   */
  const soloAncha = plegada ? 'lg:hidden' : '';

  return (
    <AuthGuard>
      {(user) => {
        const seccion = seccionDe(pathname);
        const puedeVer = !seccion?.roles || seccion.roles.includes(user.role);
        /*
         * «Calidad del bot» es de SOPORTE, no de la clínica (ver
         * `calidad.service.ts`): solo la ve un correo de `SOPORTE_EMAILS`. A
         * los demás no les sale en la barra, y si escriben la dirección les
         * sale lo mismo que con una que no existe. La API, además, les
         * contesta 404 por su cuenta.
         */
        const esDeSoporte = pathname.startsWith(RUTA_DE_SOPORTE);
        const noExiste = esDeSoporte && !user.soporte;

        /*
         * Los grupos, ya filtrados por rol, y sin los que se quedaron vacíos:
         * un encabezado con nada debajo es una promesa de algo que no está, y
         * quien lo vea va a buscar el enlace que falta.
         */
        const grupos = NAV.map((grupo) => ({
          titulo: grupo.titulo,
          entradas: grupo.entradas.filter(
            (item) => !item.roles || item.roles.includes(user.role),
          ),
        }))
          .concat(user.soporte ? [{ titulo: 'Soporte', entradas: [ENTRADA_DE_SOPORTE] }] : [])
          .filter((grupo) => grupo.entradas.length > 0);

        return (
          <div className="flex min-h-screen flex-col lg:flex-row">
            {/* ---- Barra superior: solo móvil y tablet ------------------ */}
            <header className="no-imprimir sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-line bg-surface px-4 py-3 lg:hidden">
              <Link href="/" aria-label="Ir al sitio">
                <Logo height={36} />
              </Link>

              <div className="flex items-center gap-2">
                {/* La campana va aquí y no dentro del menú: un aviso que hay
                    que abrir un cajón para ver no avisa de nada. */}
                <CampanaAvisos />

                <button
                  ref={botonMenu}
                  type="button"
                  onClick={() => setMenuAbierto(true)}
                  aria-expanded={menuAbierto}
                  aria-controls="menu-panel"
                  className="grid h-11 w-11 place-items-center rounded-xl border border-line text-ink transition-colors hover:bg-brand-50"
                >
                  <Menu className="h-5 w-5" strokeWidth={1.8} aria-hidden />
                  <span className="sr-only">Abrir el menú</span>
                </button>
              </div>
            </header>

            {/* Fondo oscuro. Solo existe con el menú abierto y solo en móvil. */}
            {menuAbierto && (
              <button
                type="button"
                onClick={cerrarMenu}
                aria-label="Cerrar el menú"
                className="fixed inset-0 z-40 bg-ink/50 lg:hidden"
              />
            )}

            {/*
              Un solo panel para las dos formas: cajón que entra desde la
              izquierda en móvil, barra fija de siempre en escritorio.

              `invisible` cuando está cerrado no es decoración: sin eso los
              enlaces del cajón siguen recibiendo el tabulador aunque estén
              fuera de la pantalla, y quien navega con teclado se pierde en un
              menú que no ve. Va en la transición junto a `transform` para que
              la salida se vea deslizarse en vez de desaparecer de golpe.
            */}
            <aside
              id="menu-panel"
              className={`no-imprimir fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col overflow-hidden border-r border-line bg-surface transition-[transform,visibility] duration-200 lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:max-w-none lg:visible lg:translate-x-0 lg:overflow-visible ${
                listo ? 'lg:transition-[transform,visibility,width]' : ''
              } ${plegada ? 'lg:w-[76px]' : 'lg:w-56'} ${
                menuAbierto ? 'visible translate-x-0' : 'invisible -translate-x-full'
              }`}
            >
              <div
                className={`flex shrink-0 items-center gap-3 border-b border-line p-6 lg:p-4 ${
                  plegada ? 'lg:flex-col lg:gap-2 lg:p-3' : ''
                } justify-between`}
              >
                <Link href="/" aria-label="Ir al sitio">
                  <Logo height={48} className={soloAncha} />
                  {plegada && <LogoMark size={36} className="hidden lg:block" />}
                </Link>

                <button
                  ref={botonCerrar}
                  type="button"
                  onClick={cerrarMenu}
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-brand-50 lg:hidden"
                >
                  <X className="h-5 w-5" strokeWidth={1.8} aria-hidden />
                  <span className="sr-only">Cerrar el menú</span>
                </button>

              </div>

              {conSelector && (
                <div className={`shrink-0 border-b border-line px-4 py-3 ${plegada ? 'lg:px-2' : ''}`}>
                  <p className={`mb-1.5 text-xs font-semibold text-muted ${soloAncha}`}>Ver la agenda de</p>
                  <div
                    role="group"
                    aria-label="Elegir médico"
                    className={`grid gap-1 rounded-xl border border-line bg-cream p-1 ${
                      plegada ? 'lg:grid-cols-1' : ''
                    }`}
                    style={{ gridTemplateColumns: plegada ? undefined : `repeat(${medicos.items.length + 1}, minmax(0, 1fr))` }}
                  >
                    {[...medicos.items.map((m) => ({ slug: m.slug, label: m.label, color: m.color })), { slug: 'todos', label: 'Todos', color: '' }].map(
                      (op) => {
                        const activo = medicoElegido === op.slug;
                        return (
                          <button
                            key={op.slug}
                            type="button"
                            aria-pressed={activo}
                            title={op.label}
                            onClick={() => elegirMedico(op.slug)}
                            className={`flex h-10 min-w-0 flex-col items-center justify-center rounded-lg px-1 text-[0.78rem] font-semibold transition-colors ${
                              activo ? 'text-white' : 'text-ink hover:bg-surface'
                            }`}
                            style={activo ? { background: op.color || 'rgb(var(--brand-900))' } : undefined}
                          >
                            <span className={`truncate ${plegada ? 'lg:sr-only' : ''}`}>{op.label}</span>
                            {/* El color de cada médico, el mismo de sus citas en la agenda. */}
                            {op.color && !activo && (
                              <span aria-hidden className="mt-0.5 h-1 w-5 rounded-full" style={{ background: op.color }} />
                            )}
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>
              )}

              {/*
                Lo único que se desplaza es la lista de secciones.
                Antes se desplazaba la barra ENTERA, así que la cuenta y el
                botón de cerrar sesión quedaban por debajo del borde de la
                pantalla: había que bajar a buscarlos, y en un portátil de
                pantalla corta ni se sospechaba que estuvieran ahí.
              */}
              <nav
                className={`flex flex-1 flex-col overflow-y-auto p-3 ${
                  plegada ? 'lg:px-2' : 'lg:p-2.5'
                }`}
              >
                {grupos.map((grupo, indice) => (
                  /*
                    `role="group"` con el nombre del bloque: plegada la barra el
                    encabezado se esconde, y sin esto quien navega con lector de
                    pantalla perdería la única pista de que son dos bloques.
                  */
                  <div
                    key={grupo.titulo}
                    role="group"
                    aria-label={grupo.titulo}
                    className={indice > 0 ? 'mt-4' : ''}
                  >
                    {/*
                      Un encabezado, no un enlace: pequeño, en mayúsculas, del
                      color del texto apagado y sin nada que invite a tocarlo.
                      `aria-hidden` porque el nombre ya va en el `aria-label` del
                      grupo y leerlo dos veces solo alarga el recorrido.
                    */}
                    <p
                      aria-hidden
                      className={`px-3 pb-1.5 text-[0.7rem] font-semibold uppercase tracking-wider text-muted ${soloAncha}`}
                    >
                      {grupo.titulo}
                    </p>

                    {/* Plegada no hay sitio para el encabezado: queda una raya
                        corta, que es lo único que cabe en 76 px y basta para que
                        los dos bloques no se lean como una lista sola. */}
                    {plegada && indice > 0 && (
                      <span className="mx-auto mb-2 hidden h-px w-6 bg-line lg:block" aria-hidden />
                    )}

                    <div className="flex flex-col gap-1">
                      {grupo.entradas.map((item) => {
                        const active = esDeLaSeccion(pathname, item.href);
                        /* Cada bandeja enseña SU número, no el de la de al lado. */
                        const pendiente = item.avisa ? pendientes[item.avisa] : 0;

                        return (
                          <Link
                            key={item.href}
                            href={item.href}
                            aria-current={active ? 'page' : undefined}
                            /* El nombre puede no verse entero: plegada no se ve, y
                               estrecha se recorta. El globito del navegador es lo
                               único que queda para saber qué es cada icono. */
                            title={item.label}
                            className={`flex items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium transition-colors lg:px-3 lg:py-2.5 ${
                              plegada ? 'lg:justify-center lg:px-0' : ''
                            } ${
                              active
                                ? 'bg-brand-700 text-white'
                                : 'text-ink/75 hover:bg-brand-50 hover:text-brand-800'
                            }`}
                          >
                            <span className="relative shrink-0">
                              <item.icon className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                              {/* Plegada no hay sitio para el número: queda el punto. */}
                              {pendiente > 0 && plegada && (
                                <span
                                  className="absolute -right-1.5 -top-1 hidden h-2 w-2 rounded-full bg-red-500 ring-2 ring-surface lg:block"
                                  aria-hidden
                                />
                              )}
                            </span>
                            {/* `truncate` para que al angostar la barra el nombre se
                                recorte con puntos suspensivos en vez de partirse en
                                dos renglones y descuadrar la fila. */}
                            <span className={`min-w-0 flex-1 truncate ${soloAncha}`}>
                              {item.label}
                            </span>
                            {pendiente > 0 && (
                              <span
                                className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${soloAncha} ${
                                  active ? 'bg-white/20 text-white' : 'bg-red-500 text-white'
                                }`}
                              >
                                {pendiente}
                                <span className="sr-only"> sin atender</span>
                              </span>
                            )}
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </nav>

              {/*
                La cuenta y el cierre de sesión también en móvil. Antes estaban
                ocultos por debajo de `lg`, así que desde el celular no había
                forma de cerrar sesión ni de entrar a la propia cuenta.
              */}
              <div
                className={`shrink-0 border-t border-line bg-surface p-4 ${
                  plegada ? 'lg:px-2' : ''
                }`}
              >
                <div
                  className={`flex items-center justify-between gap-2 ${
                    plegada ? 'lg:flex-col' : ''
                  }`}
                >
                  {/* El nombre abre «Mi cuenta» y «Configuración». Ver
                      `MenuDePerfil` para por qué los ajustes viven aquí. */}
                  <MenuDePerfil
                    nombre={user.fullName}
                    rol={user.role.toLowerCase()}
                    plegada={plegada}
                  />

                  {/* En escritorio la barra está siempre a la vista, así que la
                      campana vive aquí. En móvil está arriba, en su barra. */}
                  <div className="hidden shrink-0 lg:block">
                    <CampanaAvisos />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={logout}
                  title={plegada ? 'Cerrar sesión' : undefined}
                  className={`mt-4 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-muted transition-colors hover:bg-red-50 hover:text-red-600 ${
                    plegada ? 'lg:mt-2 lg:justify-center lg:px-0' : ''
                  }`}
                >
                  <LogOut className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
                  <span className={soloAncha}>Cerrar sesión</span>
                </button>
              </div>

              {/*
                Plegar la barra, a caballo sobre el borde derecho.

                Estaba dentro de la cabecera y ahí era un icono gris del mismo
                tono que todo lo demás: estaba, pero no se veía. Aquí no compite
                con nada y se entiende solo —el botón está justo en el borde que
                mueve—. Solo en escritorio: en el celular el panel se cierra
                entero con la X de arriba.
              */}
              <button
                type="button"
                onClick={alternarPlegada}
                title={plegada ? 'Ampliar el menú' : 'Reducir el menú a iconos'}
                className="absolute right-0 top-1/2 hidden h-7 w-7 -translate-y-1/2 translate-x-1/2 place-items-center rounded-full border border-line bg-surface text-muted shadow-sm transition-colors hover:border-brand-400 hover:bg-brand-50 hover:text-brand-800 lg:grid"
              >
                {plegada ? (
                  <PanelLeftOpen className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                ) : (
                  <PanelLeftClose className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                )}
                <span className="sr-only">{plegada ? 'Ampliar el menú' : 'Reducir el menú'}</span>
              </button>
            </aside>

            {/*
              El `pb-24` de abajo no es decoración: en el móvil la barra del
              navegador aparece y desaparece al desplazarse, y sin aire al final
              el último elemento queda debajo de ella y el scroll parece
              trabarse justo antes de terminar.
            */}
            <main className="min-w-0 flex-1 overflow-x-hidden bg-cream p-5 pb-24 sm:p-8 sm:pb-24 lg:p-10 lg:pb-16">
              {/*
                Ocultar el enlace no basta: la dirección se puede escribir a
                mano, y entonces la página se montaría y dispararía llamadas que
                la API va a rechazar una por una, dejando la pantalla llena de
                errores rojos sin explicar. Mejor decirlo de frente y no montar
                nada.
              */}
              {noExiste ? (
                <div className="mx-auto max-w-md px-6 py-20 text-center">
                  <p className="font-display text-6xl text-brand-300">404</p>
                  <h1 className="mt-6 text-2xl">Esta página no existe</h1>
                  <Link href="/admin" className="btn-primary mt-8">
                    Volver al tablero
                  </Link>
                </div>
              ) : puedeVer ? (
                /*
                  Al cambiar de médico la página se vuelve a montar y pide sus
                  datos otra vez: así ninguna pantalla tiene que escuchar el
                  selector por su cuenta. La agenda no: ella misma recarga y así
                  no se pierde la semana que se estaba mirando.
                */
                <Fragment key={pathname.startsWith('/admin/citas') ? 'agenda' : medicoElegido}>{children}</Fragment>
              ) : (
                <div className="mx-auto max-w-md rounded-2xl border border-line bg-surface px-6 py-16 text-center">
                  <Lock className="mx-auto h-7 w-7 text-brand-300" strokeWidth={1.5} aria-hidden />
                  <h1 className="mt-4 text-xl">Esta sección no está disponible para tu cuenta</h1>
                  <p className="mt-2 text-sm text-muted">
                    Solo un administrador puede entrar aquí. Si necesitas algo de esta parte,
                    pídeselo a quien administra el centro.
                  </p>
                  <Link href="/admin" className="btn-primary mt-8">
                    Volver al tablero
                  </Link>
                </div>
              )}
            </main>

            {/*
              El asistente va aquí, fuera de `main`, para que siga abierto al
              cambiar de pantalla: la mitad de lo que hace es justamente
              llevarte de una a otra, y un chat que se cierra en cada salto no
              sirve para encadenar dos órdenes.
            */}
            <Asistente />
            {/* Las preguntas de «¿seguro?» del panel (ver `Dialogo.tsx`). */}
            <DialogoHost />
          </div>
        );
      }}
    </AuthGuard>
  );
}
