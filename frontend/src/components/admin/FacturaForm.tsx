'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { HandCoins, Loader2, PackageMinus, Plus, Save, Trash2 } from 'lucide-react';
import { FirmaPad } from './FirmaPad';
import { NombrePacienteHoja } from './NombrePacienteHoja';
import { CampoConSugerencias } from '@/components/ui/CampoConSugerencias';
import { api, ApiError } from '@/lib/apiClient';
import { medicoElegido as leerMedicoElegido, type MedicoDelPanel } from '@/lib/medicoElegido';
import { comoSeDiceLaPromocion, descuentoPorPromociones, type Promocion } from '@/lib/promociones';
import { fechaLarga, formatCop } from '@/lib/format';
import {
  calcularTotales,
  claveFecha,
  hoyEnClinica,
  MEMBRETE,
  METODOS_PAGO,
  pesos,
  telefonoLocal,
  type Documento,
  type LineaDocumento,
  type MetodoPago,
  type TipoDocumento,
} from '@/lib/facturacion';

/**
 * Una línea del documento, más una marca que NO se guarda.
 *
 * `precioTocado` dice si el valor unitario lo escribió una persona. Sirve para
 * saber cuándo el catálogo puede pisarlo y cuándo no: elegir otro tratamiento
 * debe cambiar el precio, pero un precio que alguien ajustó a mano —un
 * descuento, un valor pactado— no lo toca nadie. Se queda en el navegador; al
 * guardar solo viajan cantidad, descripción y valor.
 */
type LineaEditable = LineaDocumento & { precioTocado?: boolean };

/** Una línea vacía lista para escribir. */
function lineaVacia(): LineaEditable {
  return { quantity: 1, description: '', unitPrice: 0 };
}

/**
 * Con qué líneas arranca un documento NUEVO.
 *
 * Tres en blanco, como siempre, salvo que venga algo del asistente: entonces
 * ocupa la PRIMERA, con cantidad 1, que es lo que significa «una limpieza
 * facial de 64 mil». Las otras dos siguen vacías, así que agregar lo que falte
 * no cambia.
 *
 * Cada campo entra por separado a propósito: si solo llegó el importe queda el
 * valor puesto y la descripción en blanco —el formulario sigue siendo
 * utilizable, solo hay que escribir qué se cobra— y al revés si solo llegó el
 * concepto.
 */
function lineasIniciales(inicial: Props['lineaInicial']): LineaEditable[] {
  const vacias = [lineaVacia(), lineaVacia(), lineaVacia()];
  if (!inicial || (inicial.concepto === undefined && inicial.valor === undefined)) return vacias;

  const [primera, ...resto] = vacias;
  return [
    {
      ...primera,
      description: inicial.concepto ?? '',
      unitPrice: inicial.valor ?? 0,
      /**
       * Un importe que alguien dijo en voz alta —«de 64 mil»— es un precio
       * pactado: si después se corrige una tilde de la descripción, el catálogo
       * no puede pisarlo por detrás. Cuando solo vino el concepto no se marca,
       * para que elegirlo de la lista traiga su precio como en cualquier otra
       * línea.
       */
      precioTocado: inicial.valor !== undefined,
    },
    ...resto,
  ];
}

/** Lo que se puede facturar sin escribirlo: tratamientos y productos. */
interface DelCatalogo {
  nombre: string;
  precio: number;
  /** Para distinguirlos en la lista de sugerencias. */
  grupo: 'Tratamiento' | 'Producto';
  /**
   * El id del producto del inventario. Solo lo traen los productos: un
   * tratamiento no sale de ningún estante y no descuenta nada.
   */
  productId?: string;
}

/**
 * La misma llave para «Mesoterapia», «mesoterapia» y «MESOTERAPIA».
 *
 * También quita tildes, porque el catálogo se escribió con ellas y el teclado
 * del mostrador muchas veces no. Sin esto, escribir «armonizacion» no encuentra
 * «Armonización» y hay que ir al Excel a buscar el precio, que es justo lo que
 * se quiere dejar de hacer.
 */
function llaveDeNombre(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

interface Props {
  /** Documento existente. Si falta, es uno nuevo. */
  documento?: Documento;
  /**
   * Cliente con el que arranca un documento NUEVO, ya escrito.
   *
   * Lo usa el botón de «Nueva factura» de Por cobrar: quien ya debe vuelve por
   * otro tratamiento y no hay por qué volver a teclear su nombre, su cédula y
   * su teléfono, que es justo donde se cuelan los duplicados.
   *
   * Solo cuenta al abrir uno nuevo: al editar, los datos salen del documento,
   * que los tiene congelados del día que se emitió.
   */
  cliente?: {
    patientId?: string | null;
    nombre: string;
    cedula?: string | null;
    telefono?: string | null;
  };
  /**
   * La primera línea ya escrita, para un documento NUEVO.
   *
   * La manda el asistente: de «hazle una factura a (nombre) por una limpieza
   * facial de 64 mil» entiende las tres cosas, y antes solo viajaba el nombre.
   * El chat decía «te dejo lista la factura, revísala» y el formulario abría
   * con el cliente y nada más, que es peor que no prometer nada: quien revisa
   * algo que cree prerrellenado comprueba el nombre y guarda.
   *
   * Los dos campos son opcionales y llegan YA VALIDADOS por quien lee la
   * dirección —de ahí vienen los topes—; aquí solo se colocan. Sin ninguno de
   * los dos, el formulario arranca igual que siempre.
   *
   * Como `cliente`, solo cuenta al crear: al editar, las líneas salen del
   * documento.
   */
  lineaInicial?: { concepto?: string; valor?: number };
}

export function FacturaForm({ documento, cliente, lineaInicial }: Props) {
  const router = useRouter();
  const editando = Boolean(documento);

  const [tipo, setTipo] = useState<TipoDocumento>(documento?.type ?? 'FACTURA');
  /**
   * La fecha se autocompleta con el día de hoy —calculado en la zona de la
   * clínica, no en la del navegador— y queda editable, que es justo lo que se
   * pidió: normalmente se factura el mismo día, pero a veces hay que registrar
   * algo de ayer.
   */
  const [fecha, setFecha] = useState(
    documento ? claveFecha(documento.issueDate) : hoyEnClinica(),
  );

  const [paciente, setPaciente] = useState<{ id: string; fullName: string } | null>(
    documento?.patient ??
      (cliente?.patientId ? { id: cliente.patientId, fullName: cliente.nombre } : null),
  );
  const [nombre, setNombre] = useState(documento?.clientName ?? cliente?.nombre ?? '');
  const [cedula, setCedula] = useState(documento?.clientDocument ?? cliente?.cedula ?? '');
  const [telefono, setTelefono] = useState(documento?.clientPhone ?? cliente?.telefono ?? '');

  const [items, setItems] = useState<LineaEditable[]>(
    documento && documento.items.length > 0
      ? documento.items.map((item) => ({
          quantity: item.quantity,
          description: item.description,
          unitPrice: item.unitPrice,
          productId: item.productId ?? null,
          /**
           * Lo que ya está en un documento emitido lleva su precio decidido,
           * sea el de lista o uno pactado. Al corregir una descripción no puede
           * llegar el catálogo por detrás y cambiarle el valor a una factura
           * que el paciente ya tiene en la mano.
           */
          precioTocado: true,
        }))
      : lineasIniciales(editando ? undefined : lineaInicial),
  );

  /** Tratamientos y productos con su precio, para no teclearlos. */
  const [catalogo, setCatalogo] = useState<DelCatalogo[]>([]);

  const [descuento, setDescuento] = useState(documento?.discount ?? 0);
  /**
   * Las promociones del centro (ver `lib/promociones.ts`). En una factura
   * NUEVA el descuento se propone solo mientras nadie lo haya escrito a mano;
   * en cuanto alguien lo toca, manda lo que escribió. Al editar no se propone
   * nada: una factura ya emitida no cambia de total porque hoy haya promoción.
   */
  const [promociones, setPromociones] = useState<Promocion[]>([]);
  const [descuentoAMano, setDescuentoAMano] = useState(editando);
  const [abono, setAbono] = useState(documento?.deposit ?? 0);
  /**
   * Cómo se pagó el abono inicial.
   *
   * Existe porque antes no existía: el abono al emitir se guardaba siempre
   * como efectivo, así que un anticipo por transferencia hacía que el cierre
   * esperara ese dinero en el cajón y el conteo saliera corto, sin pista de
   * por qué.
   */
  const [metodoAbono, setMetodoAbono] = useState<MetodoPago>('EFECTIVO');

  /**
   * Si la caja del día elegido ya está cerrada.
   *
   * El bloqueo de verdad vive en el servidor, que es donde tiene que estar.
   * Pero enterarse al pulsar «Emitir documento», con la factura entera ya
   * escrita y el paciente esperando, es una forma pésima de enterarse. Esto
   * solo sirve para decirlo desde el principio, y se vuelve a preguntar cada
   * vez que se cambia la fecha porque cambiar la fecha cambia la respuesta.
   */
  const [diaCerrado, setDiaCerrado] = useState(false);
  /** Lo que este cliente ya debe de OTRAS facturas. Nulo mientras no se sepa. */
  const [saldoPrevio, setSaldoPrevio] = useState<number | null>(null);
  const [notas, setNotas] = useState(documento?.notes ?? '');

  /**
   * La firma se propone desde la guardada del usuario solo al crear. Al editar
   * se conserva la que el documento ya tenía: cambiar la firma guardada no
   * puede reescribir la de una factura ya entregada.
   */
  const [firma, setFirma] = useState<string | null>(documento?.signature ?? null);
  const [firmante, setFirmante] = useState(documento?.signedBy ?? '');

  const [guardando, setGuardando] = useState(false);
  /*
   * DE QUÉ MÉDICO ES (23/12): cada uno factura con su numeración. Arranca en el
   * médico elegido arriba en el panel; con «Todos» hay que escogerlo. Al
   * editar no se cambia: moverla de numeración no se arregla sin anular.
   */
  const [medicos, setMedicos] = useState<{ items: MedicoDelPanel[]; propio: string | null }>({ items: [], propio: null });
  const [medico, setMedico] = useState<string | null>(null);
  useEffect(() => {
    if (documento) return;
    api
      .get<{ items: MedicoDelPanel[]; propio: string | null }>('/api/medicos')
      .then((d) => {
        setMedicos(d);
        const elegido = leerMedicoElegido();
        if (elegido !== 'todos' && d.items.some((m) => m.slug === elegido)) setMedico(elegido);
        else if (d.items.length === 1) setMedico(d.items[0].slug);
      })
      .catch(() => {});
  }, [documento]);
  const escogeMedico = !documento && !medicos.propio && medicos.items.length > 1;
  const [error, setError] = useState<string | null>(null);

  /**
   * La firma del profesional se propone sola.
   *
   * Solo en documentos NUEVOS y solo si aún no hay firma: una factura ya
   * emitida tiene que conservar la que llevaba, aunque su autor haya cambiado
   * de firma guardada después.
   */
  useEffect(() => {
    if (editando) return;

    api
      .get<{ user: { fullName: string; signature: string | null } }>('/api/auth/me')
      .then((datos) => {
        if (datos.user.signature) setFirma((actual) => actual ?? datos.user.signature);
        setFirmante((actual) => actual || datos.user.fullName);
      })
      .catch(() => {
        // Sin firma guardada se dibuja a mano, como antes.
      });
  }, [editando]);

  /**
   * ¿Este cliente ya debe algo de antes?
   *
   * Se pregunta cuando cambia el nombre —lo escriba quien lo escriba o venga ya
   * puesto desde Por cobrar— con una espera de por medio, para no consultar en
   * cada tecla mientras se teclea un nombre nuevo.
   *
   * Al EDITAR no se pregunta: el saldo de la propia factura que se está
   * editando cuenta dentro de lo que debe, así que el aviso se estaría
   * refiriendo a sí mismo.
   *
   * Si la consulta falla, no pasa nada: esto avisa, no autoriza. La factura se
   * emite igual.
   */
  useEffect(() => {
    const texto = nombre.trim();
    if (editando || texto.length < 3) {
      setSaldoPrevio(null);
      return undefined;
    }

    const control = new AbortController();
    const temporizador = setTimeout(() => {
      api
        .get<{ items: Array<{ nombre: string; patientId: string | null; debe: number }> }>(
          `/api/por-cobrar?q=${encodeURIComponent(texto)}`,
          { signal: control.signal },
        )
        .then((datos) => {
          /*
           * Con historia se compara por id, que es el dato que no miente. Sin
           * ella solo queda el nombre, y se compara con la misma llave sin
           * tildes ni mayúsculas que usa el resto del formulario.
           */
          const suyo = paciente
            ? datos.items.find((cliente) => cliente.patientId === paciente.id)
            : datos.items.find(
                (cliente) => llaveDeNombre(cliente.nombre) === llaveDeNombre(texto),
              );
          setSaldoPrevio(suyo?.debe ?? null);
        })
        .catch(() => {
          setSaldoPrevio(null);
        });
    }, 500);

    return () => {
      clearTimeout(temporizador);
      control.abort();
    };
  }, [nombre, paciente, editando]);

  /** ¿La caja del día elegido está cerrada? Se pregunta al cambiar la fecha. */
  useEffect(() => {
    if (editando) {
      setDiaCerrado(false);
      return undefined;
    }

    const control = new AbortController();

    api
      .get<{ cerrado: boolean }>(`/api/caja/dia?fecha=${encodeURIComponent(fecha)}`, {
        signal: control.signal,
      })
      .then((datos) => setDiaCerrado(datos.cerrado))
      .catch(() => {
        // Si no se puede consultar, no se estorba: el servidor sigue siendo
        // quien decide al guardar.
        setDiaCerrado(false);
      });

    return () => control.abort();
  }, [fecha, editando]);

  /**
   * El catálogo de lo que se cobra: tratamientos y productos, con su precio.
   *
   * Se pide una sola vez al abrir el formulario. Las dos listas se piden a la
   * vez y por separado —`allSettled`, no `all`— porque si el inventario falla
   * no hay motivo para quedarse también sin los tratamientos: lo que llegue
   * sirve, y lo que no, se sigue escribiendo a mano como hasta ahora. Por eso
   * tampoco se muestra ningún error: el formulario nunca dependió de esto.
   */
  useEffect(() => {
    const control = new AbortController();

    Promise.allSettled([
      api.get<{ items: Array<{ name: string; priceCop: number | null; active: boolean }> }>(
        '/api/treatments',
        { signal: control.signal },
      ),
      api.get<{ items: Array<{ id: string; name: string; salePrice: number | null }> }>(
        '/api/inventario',
        { signal: control.signal },
      ),
    ]).then(([tratamientos, productos]) => {
      if (control.signal.aborted) return;

      const encontrados: DelCatalogo[] = [];

      if (tratamientos.status === 'fulfilled') {
        for (const servicio of tratamientos.value.items) {
          // Un tratamiento dado de baja no se factura; en la lista solo estorba.
          if (!servicio.active) continue;
          encontrados.push({
            nombre: servicio.name,
            precio: servicio.priceCop ?? 0,
            grupo: 'Tratamiento',
          });
        }
      }

      if (productos.status === 'fulfilled') {
        for (const producto of productos.value.items) {
          encontrados.push({
            nombre: producto.name,
            precio: producto.salePrice ?? 0,
            grupo: 'Producto',
            productId: producto.id,
          });
        }
      }

      /**
       * Si un nombre aparece dos veces —un producto que se llama igual que el
       * tratamiento donde se aplica— manda el primero, y los tratamientos van
       * primero. Sin esto, la lista muestra el mismo texto repetido y quien
       * factura no tiene forma de saber cuál de los dos está eligiendo.
       */
      const vistos = new Set<string>();
      setCatalogo(
        encontrados.filter((entrada) => {
          const llave = llaveDeNombre(entrada.nombre);
          if (!llave || vistos.has(llave)) return false;
          vistos.add(llave);
          return true;
        }),
      );
    });

    return () => control.abort();
  }, []);

  /** Del nombre escrito a lo que hay en el catálogo, sin importar tildes ni mayúsculas. */
  const porNombre = useMemo(() => {
    const mapa = new Map<string, DelCatalogo>();
    for (const entrada of catalogo) mapa.set(llaveDeNombre(entrada.nombre), entrada);
    return mapa;
  }, [catalogo]);

  /** El catálogo como lo pide el desplegable: qué se escribe y qué se lee debajo. */
  const sugerencias = useMemo(
    () =>
      catalogo.map((entrada) => ({
        valor: entrada.nombre,
        detalle:
          entrada.precio > 0
            ? `${entrada.grupo} · $ ${pesos(entrada.precio)}`
            : `${entrada.grupo} · sin precio`,
      })),
    [catalogo],
  );

  useEffect(() => {
    if (editando) return;
    api
      .get<{ items: Promocion[] }>('/api/promociones')
      .then((datos) => setPromociones(datos.items ?? []))
      .catch(() => setPromociones([]));
  }, [editando]);

  const porPromocion = useMemo(
    () =>
      descuentoPorPromociones(
        items,
        promociones,
        fecha,
        catalogo.filter((c) => c.grupo === 'Tratamiento').map((c) => c.nombre),
      ),
    [items, promociones, fecha, catalogo],
  );

  useEffect(() => {
    if (!descuentoAMano) setDescuento(porPromocion.total);
  }, [porPromocion.total, descuentoAMano]);

  /**
   * Totales en vivo, solo para que la persona vea lo que va sumando mientras
   * escribe. El número que se guarda lo vuelve a calcular el servidor.
   */
  const totales = useMemo(
    () => calcularTotales(items, descuento, abono),
    [items, descuento, abono],
  );

  function cambiarLinea(
    indice: number,
    campo: 'quantity' | 'description' | 'unitPrice',
    valor: string,
  ) {
    setItems((actuales) =>
      actuales.map((linea, i) => {
        if (i !== indice) return linea;

        if (campo === 'description') {
          /**
           * El precio se pone solo cuando lo escrito es exactamente algo del
           * catálogo, que es lo que pasa al elegir de la lista. Mientras se
           * teclea a medias no coincide con nada y no se toca el valor: nadie
           * quiere ver el precio bailando letra por letra.
           *
           * Y no se pisa un precio escrito a mano. Ese es el caso que importa:
           * si al paciente se le hizo un precio especial y luego alguien
           * corrige una tilde de la descripción, el descuento no puede
           * desaparecer sin que nadie lo note.
           */
          const deLista = porNombre.get(llaveDeNombre(valor));
          const ponerPrecio = deLista !== undefined && !linea.precioTocado;
          return {
            ...linea,
            description: valor,
            ...(ponerPrecio ? { unitPrice: deLista.precio } : {}),
            /**
             * El vínculo con el inventario sigue SIEMPRE a la descripción, sin
             * la protección que tiene el precio. El precio se puede pactar; de
             * qué producto se trata, no. Si el texto deja de ser el nombre de
             * un producto, la línea deja de descontar: descontar del estante
             * algo que ya no dice ser ese producto es peor que no descontar.
             */
            productId: deLista?.productId ?? null,
          };
        }

        // Solo dígitos: teclear una letra en una casilla de plata no debe
        // dejar el campo en NaN ni borrar lo que ya había.
        const numero = Number.parseInt(valor.replace(/\D/g, ''), 10);
        const limpio = Number.isNaN(numero) ? 0 : numero;

        if (campo === 'unitPrice') {
          /**
           * Escribir el valor lo vuelve tuyo y el catálogo ya no lo toca.
           * Dejar la casilla vacía suelta esa marca: si después se vuelve a
           * elegir algo de la lista, su precio entra como la primera vez.
           */
          return { ...linea, unitPrice: limpio, precioTocado: limpio > 0 };
        }

        return { ...linea, quantity: limpio };
      }),
    );
  }

  function soloEnteros(valor: string): number {
    const numero = Number.parseInt(valor.replace(/\D/g, ''), 10);
    return Number.isNaN(numero) ? 0 : numero;
  }

  async function guardar() {
    setError(null);

    const utiles = items.filter((linea) => linea.description.trim().length > 0);
    if (utiles.length === 0) {
      setError('Agrega al menos un concepto con descripción.');
      return;
    }
    if (nombre.trim().length < 2) {
      setError('Escribe el nombre del cliente.');
      return;
    }
    if (escogeMedico && !medico) {
      setError('Escoge de qué médico es: cada uno factura con su propia numeración.');
      return;
    }

    const cuerpo = {
      type: tipo,
      issueDate: fecha,
      patientId: paciente?.id ?? null,
      clientName: nombre.trim(),
      clientDocument: cedula.trim() || null,
      clientPhone: telefono.trim() || null,
      items: utiles.map((linea) => ({
        quantity: linea.quantity || 1,
        description: linea.description.trim(),
        unitPrice: linea.unitPrice,
        productId: linea.productId ?? null,
      })),
      discount: descuento,
      deposit: abono,
      depositMethod: metodoAbono,
      notes: notas.trim() || null,
      signature: firma,
      signedBy: firmante.trim() || null,
      ...(escogeMedico && medico ? { medico } : {}),
    };

    setGuardando(true);
    try {
      const guardado = editando
        ? await api.put<Documento>(`/api/invoices/${documento!.id}`, cuerpo)
        : await api.post<Documento>('/api/invoices', cuerpo);

      router.push(`/admin/facturacion/${guardado.id}`);
      router.refresh();
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : 'No pudimos guardar el documento. Revisa los datos e intenta de nuevo.',
      );
      setGuardando(false);
    }
  }

  const casilla =
    'w-full rounded-xl border border-line bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-brand-400 focus:ring-2 focus:ring-brand-400/25';

  return (
    <div className="mx-auto max-w-5xl">
      {error && (
        <p className="mb-6 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-700">{error}</p>
      )}

      {/*
        Se avisa arriba y antes de escribir nada. Enterarse al pulsar «Emitir»,
        con el documento entero ya lleno, es enterarse tarde.
      */}
      {diaCerrado && (
        <p className="mb-6 rounded-2xl bg-accent-100 px-5 py-4 text-sm leading-relaxed text-accent-700">
          <strong>La caja del {fechaLarga(fecha)} ya está cerrada.</strong> Puedes emitir el
          documento igual, pero no vas a poder cobrarle un abono con esa fecha: cambia la fecha, o
          pide que reabran el día desde Caja.
        </p>
      )}

      {/* ---- Tipo, número y fecha ------------------------------------- */}
      <section className="rounded-2xl border border-line bg-surface p-6">
        {escogeMedico && (
          <div className="mb-6">
            <span className="mb-2 block text-xs font-semibold uppercase tracking-wide text-muted">
              De qué médico es
            </span>
            <div className="flex max-w-md rounded-xl border border-line p-1" role="group" aria-label="Médico de la factura">
              {medicos.items.map((m) => (
                <button
                  key={m.slug}
                  type="button"
                  onClick={() => setMedico(m.slug)}
                  aria-pressed={medico === m.slug}
                  className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                    medico === m.slug ? 'text-white' : 'text-ink/70 hover:bg-brand-50'
                  }`}
                  style={medico === m.slug ? { background: m.color } : undefined}
                >
                  <span aria-hidden className="h-2.5 w-2.5 rounded-[3px]" style={{ background: medico === m.slug ? '#fff' : m.color }} />
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="grid gap-6 sm:grid-cols-3">
          <div>
            <span className="mb-2 block text-xs font-semibold uppercase tracking-wide text-muted">
              Tipo de documento
            </span>
            <div className="flex rounded-xl border border-line p-1">
              {(['FACTURA', 'COTIZACION'] as const).map((opcion) => (
                <button
                  key={opcion}
                  type="button"
                  onClick={() => setTipo(opcion)}
                  aria-pressed={tipo === opcion}
                  className={`flex-1 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                    tipo === opcion
                      ? 'bg-brand-700 text-white'
                      : 'text-ink/70 hover:bg-brand-50'
                  }`}
                >
                  {opcion === 'FACTURA' ? 'Factura' : 'Cotización'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mb-2 block text-xs font-semibold uppercase tracking-wide text-muted">
              Número
            </span>
            <p className="rounded-xl border border-dashed border-line px-3 py-2 text-sm text-muted">
              {documento
                ? `${documento.series}-${String(documento.number).padStart(4, '0')}`
                : 'Se asigna al guardar'}
            </p>
          </div>

          <div>
            <label
              htmlFor="fecha"
              className="mb-2 block text-xs font-semibold uppercase tracking-wide text-muted"
            >
              Fecha
            </label>
            <input
              id="fecha"
              type="date"
              value={fecha}
              onChange={(evento) => setFecha(evento.target.value)}
              className={casilla}
            />
          </div>
        </div>
      </section>

      {/* ---- Cliente --------------------------------------------------- */}
      <section className="mt-6 rounded-2xl border border-line bg-surface p-6">
        <h2 className="font-display text-lg">Cliente</h2>

        {/*
          Lo que este cliente ya debía ANTES de esta factura.

          Sale aquí dentro y no en la pantalla que envuelve al formulario a
          propósito: así aparece igual se llegue desde «Cobrar más» en Por
          cobrar o se elija el paciente a mano en el buscador. Enterarse de que
          alguien ya arrastra un saldo justo cuando se le va a fiar otro
          tratamiento es el único momento en que ese dato sirve de algo.
        */}
        {saldoPrevio !== null && saldoPrevio > 0 && (
          <div className="mt-4 flex items-start gap-3 rounded-2xl border border-accent-200 bg-accent-100/60 p-4 text-sm">
            <HandCoins
              className="mt-0.5 h-4 w-4 shrink-0 text-accent-700"
              strokeWidth={2}
              aria-hidden
            />
            <p className="min-w-0 leading-relaxed text-brand-900">
              {nombre.trim()} ya tiene un saldo pendiente de{' '}
              <strong>{formatCop(saldoPrevio)}</strong>. Lo que factures aquí se le suma a
              eso.{' '}
              <Link href="/admin/por-cobrar" className="font-medium text-brand-800 hover:underline">
                Ver lo que debe
              </Link>
            </p>
          </div>
        )}

        {/*
          Un solo campo, no dos.

          Antes había un buscador arriba y un campo «Cliente» abajo con el mismo
          nombre repetido: dos casillas para un dato, y ninguna explicaba en qué
          se diferenciaban. Ahora se escribe el nombre donde va el nombre; si
          coincide con una historia, se ofrece, y elegirla trae cédula y
          teléfono y deja el documento vinculado. Se puede facturar igual a
          alguien que no es paciente: al mostrador llega gente a comprar un
          producto y obligarla a tener historia clínica sería absurdo.
        */}
        <div className="mt-5 grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
          <div>
            <label htmlFor="nombre" className="mb-1.5 block text-sm font-medium">
              Cliente
            </label>
            <NombrePacienteHoja
              valor={nombre}
              onEscribir={(valor) => {
                setNombre(valor);
                // Si se reescribe el nombre a mano, deja de ser esa historia.
                if (paciente) setPaciente(null);
              }}
              onElegir={(encontrado) => {
                setPaciente({ id: encontrado.id, fullName: encontrado.fullName });
                // Se copian los datos, no se congelan: siguen editables.
                setNombre(encontrado.fullName);
                setCedula(encontrado.documentId ?? '');
                setTelefono(telefonoLocal(encontrado.phone));
              }}
              vinculado={Boolean(paciente)}
              claseContenedor="block"
              claseInput={casilla}
              etiqueta="Cliente"
              placeholder="Nombre completo"
              mensajeVacio="No es un paciente registrado. Se factura igual con lo que escribas."
            />
            <p className="mt-1.5 text-xs text-muted">
              {paciente
                ? 'Vinculado a su historia. El documento quedará en su historial.'
                : 'Si es paciente, elígelo de la lista y se rellenan sus datos.'}
            </p>
          </div>
          <div>
            <label htmlFor="cedula" className="mb-1.5 block text-sm font-medium">
              C.C. / NIT
            </label>
            <input
              id="cedula"
              value={cedula}
              onChange={(evento) => setCedula(evento.target.value)}
              className={casilla}
            />
          </div>
          <div>
            <label htmlFor="telefono" className="mb-1.5 block text-sm font-medium">
              Teléfono
            </label>
            <input
              id="telefono"
              value={telefono}
              onChange={(evento) => setTelefono(evento.target.value)}
              className={casilla}
            />
          </div>
        </div>
      </section>

      {/* ---- Conceptos -------------------------------------------------- */}
      <section className="mt-6 rounded-2xl border border-line bg-surface p-6">
        <h2 className="font-display text-lg">Conceptos</h2>
        {catalogo.length > 0 && (
          <p className="mt-1 text-sm text-muted">
            Empieza a escribir en «Descripción» y aparecen los tratamientos y productos con su
            precio. El valor se puede cambiar después, y lo que se escriba a mano se respeta.
          </p>
        )}

        {/*
          Una tabla de verdad no cabe en un teléfono: con scroll horizontal se
          escribe la descripción, se arrastra, se pone el valor y se arrastra de
          vuelta. Así que de `sm` para arriba esto son filas de tabla, y por
          debajo cada línea se convierte en una tarjeta con sus etiquetas.
          Los inputs son los mismos en los dos casos —no hay markup duplicado—:
          solo cambian la rejilla y el orden.
        */}
        <div className="mt-4 space-y-3 sm:space-y-0">
          <div
            className="hidden border-b border-line pb-2 text-xs uppercase tracking-wide text-muted sm:grid sm:grid-cols-[4.5rem_1fr_8rem_7rem_2.25rem] sm:gap-3"
            aria-hidden
          >
            <span className="font-semibold">Cant.</span>
            <span className="font-semibold">Descripción</span>
            <span className="text-right font-semibold">Vr. unitario</span>
            <span className="text-right font-semibold">Vr. total</span>
            <span />
          </div>

          {items.map((linea, indice) => (
            <div
              key={indice}
              className="border-b border-line/60 py-2 sm:grid sm:grid-cols-[4.5rem_1fr_8rem_7rem_2.25rem] sm:items-center sm:gap-3 max-sm:grid max-sm:grid-cols-2 max-sm:gap-3 max-sm:rounded-xl max-sm:border max-sm:border-line max-sm:p-3"
            >
              <div className="max-sm:order-2">
                <span className="mb-1 block text-xs uppercase tracking-wide text-muted sm:hidden" aria-hidden>
                  Cant.
                </span>
                <input
                  inputMode="numeric"
                  value={linea.quantity === 0 ? '' : linea.quantity}
                  onChange={(evento) => cambiarLinea(indice, 'quantity', evento.target.value)}
                  className={`${casilla} text-center`}
                  aria-label={`Cantidad de la línea ${indice + 1}`}
                />
              </div>

              <div className="max-sm:order-1 max-sm:col-span-2">
                <span className="mb-1 block text-xs uppercase tracking-wide text-muted sm:hidden" aria-hidden>
                  Descripción
                </span>
                {/*
                  El desplegable lo dibujamos nosotros, no el navegador. Con el
                  `<datalist>` de serie, en el celular la lista se abría a
                  pantalla completa, se salía del formulario y tapaba lo que se
                  estaba llenando; en el computador se veía bien. Este se pega
                  al campo, ocupa su ancho y tiene su propio scroll, así que se
                  ve igual en los dos.
                */}
                <CampoConSugerencias
                  valor={linea.description}
                  onEscribir={(texto) => cambiarLinea(indice, 'description', texto)}
                  sugerencias={sugerencias}
                  className={casilla}
                  placeholder="Concepto o tratamiento"
                  etiqueta={`Descripción de la línea ${indice + 1}`}
                />
                {/*
                  Se dice en el momento, no después. Una línea enlazada al
                  inventario va a mover existencias en cuanto entre plata, y si
                  alguien cambia el texto —«Minoxidil (2 frascos)»— el enlace se
                  suelta y deja de descontar. Sin esta marca, las dos cosas
                  pasan invisibles.
                */}
                {linea.productId && (
                  <p className="mt-1 flex items-center gap-1 text-xs text-brand-800">
                    <PackageMinus className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                    Descuenta del inventario al cobrar
                  </p>
                )}
              </div>

              <div className="max-sm:order-3">
                <span className="mb-1 block text-xs uppercase tracking-wide text-muted sm:hidden" aria-hidden>
                  Vr. unitario
                </span>
                <input
                  inputMode="numeric"
                  value={linea.unitPrice === 0 ? '' : pesos(linea.unitPrice)}
                  onChange={(evento) => cambiarLinea(indice, 'unitPrice', evento.target.value)}
                  className={`${casilla} text-right`}
                  placeholder="0"
                  aria-label={`Valor unitario de la línea ${indice + 1}`}
                />
              </div>

              <div className="text-right tabular-nums max-sm:order-4 max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-2 max-sm:border-t max-sm:border-line/60 max-sm:pt-3 max-sm:text-left">
                <span className="text-xs uppercase tracking-wide text-muted sm:hidden" aria-hidden>
                  Total
                </span>
                <span>{pesos(linea.quantity * linea.unitPrice)}</span>
              </div>

              <div className="max-sm:order-5 max-sm:flex max-sm:items-center max-sm:justify-end max-sm:border-t max-sm:border-line/60 max-sm:pt-3">
                <button
                  type="button"
                  onClick={() => setItems((actuales) => actuales.filter((_, i) => i !== indice))}
                  disabled={items.length === 1}
                  className="rounded-lg p-1.5 text-muted transition-colors hover:bg-red-50 hover:text-red-600 disabled:pointer-events-none disabled:opacity-30"
                  aria-label={`Quitar la línea ${indice + 1}`}
                >
                  <Trash2 className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                </button>
              </div>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setItems((actuales) => [...actuales, lineaVacia()])}
          className="mt-4 flex items-center gap-2 rounded-xl border border-line px-4 py-2 text-sm font-medium transition-colors hover:bg-brand-50 hover:text-brand-800"
        >
          <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />
          Agregar línea
        </button>
      </section>

      {/* ---- Totales y observaciones ------------------------------------ */}
      <section className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-line bg-surface p-6">
          <label htmlFor="notas" className="mb-2 block font-display text-lg">
            Observaciones
          </label>
          <textarea
            id="notas"
            rows={6}
            value={notas}
            onChange={(evento) => setNotas(evento.target.value)}
            className={`${casilla} resize-y`}
            placeholder="Se imprimen debajo del cuadro de conceptos."
          />
        </div>

        <div className="rounded-2xl border border-line bg-surface p-6">
          <dl className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <dt className="text-muted">Subtotal</dt>
              <dd className="tabular-nums font-medium">$ {pesos(totales.subtotal)}</dd>
            </div>

            <div className="flex items-center justify-between gap-4">
              <label htmlFor="descuento" className="text-muted">Descuento</label>
              <input
                id="descuento"
                inputMode="numeric"
                value={descuento === 0 ? '' : pesos(descuento)}
                onChange={(evento) => {
                  setDescuentoAMano(true);
                  setDescuento(soloEnteros(evento.target.value));
                }}
                placeholder="0"
                className={`${casilla} w-40 text-right`}
              />
            </div>

            {porPromocion.detalle.length > 0 && (
              <div className="rounded-xl bg-leaf-100/50 px-3 py-2 text-xs leading-relaxed text-ink/80">
                {porPromocion.detalle.map((d, indice) => (
                  <p key={`${indice}-${d.promocion.id}`}>
                    Promoción: {comoSeDiceLaPromocion(d.promocion)} · {d.concepto}: −$ {pesos(d.descuento)}
                  </p>
                ))}
                {descuentoAMano && descuento !== porPromocion.total && (
                  <button
                    type="button"
                    onClick={() => {
                      setDescuentoAMano(false);
                      setDescuento(porPromocion.total);
                    }}
                    className="mt-1 font-medium text-leaf-700 hover:underline"
                  >
                    Aplicar el descuento de la promoción ($ {pesos(porPromocion.total)})
                  </button>
                )}
              </div>
            )}

            <div className="flex items-center justify-between border-t border-line pt-3">
              <dt className="font-display text-lg">Total</dt>
              <dd className="font-display text-xl tabular-nums text-brand-800">
                $ {pesos(totales.total)}
              </dd>
            </div>

            {/*
              Al EDITAR, el abono deja de escribirse aquí.
              El dinero cobrado sale de los pagos registrados, y escribirlo a
              mano dejaba la factura diciendo que se pagaron 20.000 mientras en
              Caja seguían apareciendo 5.000. Para cobrar más está el bloque de
              pagos, abajo en la factura, que además pide el medio.
            */}
            {editando ? (
              <div className="flex items-center justify-between gap-4 pt-1">
                <dt className="text-muted">Abono</dt>
                <dd className="tabular-nums">$ {pesos(abono)}</dd>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-4 pt-1">
                  <label htmlFor="abono" className="text-muted">Abono</label>
                  <input
                    id="abono"
                    inputMode="numeric"
                    value={abono === 0 ? '' : pesos(abono)}
                    onChange={(evento) => setAbono(soloEnteros(evento.target.value))}
                    placeholder="0"
                    disabled={diaCerrado}
                    title={
                      diaCerrado
                        ? 'La caja de ese día ya está cerrada: no se puede cobrar con esa fecha.'
                        : undefined
                    }
                    className={`${casilla} w-40 text-right ${
                      diaCerrado ? 'cursor-not-allowed bg-line/40 text-muted' : ''
                    }`}
                  />
                </div>

                {abono > 0 && tipo === 'FACTURA' && !diaCerrado && (
                  <div className="flex items-center justify-between gap-4">
                    <label htmlFor="abono-medio" className="text-muted">
                      Cómo pagó
                    </label>
                    <select
                      id="abono-medio"
                      value={metodoAbono}
                      onChange={(evento) => setMetodoAbono(evento.target.value as MetodoPago)}
                      className={`${casilla} w-40 min-w-0`}
                    >
                      {METODOS_PAGO.map((metodo) => (
                        <option key={metodo.id} value={metodo.id}>
                          {metodo.etiqueta}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </>
            )}

            <div className="flex items-center justify-between border-t border-line pt-3">
              <dt className="font-medium">Saldo</dt>
              <dd className="tabular-nums font-semibold">$ {pesos(totales.balance)}</dd>
            </div>
          </dl>

          {abono > totales.total && totales.total > 0 && (
            <p className="mt-4 rounded-xl bg-accent-100 px-4 py-3 text-xs text-accent-700">
              El abono supera el total. El saldo queda en cero; si sobró plata, devuélvela o
              déjala anotada en observaciones.
            </p>
          )}
        </div>
      </section>

      {/* ---- Firma de quien elabora ------------------------------------ */}
      <section className="mt-6 rounded-2xl border border-line bg-surface p-6">
        <h2 className="font-display text-lg">Firma autorizada</h2>
        <p className="mb-4 mt-1 text-sm text-muted">
          Sale impresa sobre la línea de firma, igual que en el talonario.
        </p>

        <FirmaPad valor={firma} onCambio={setFirma} />

        <div className="mt-4 max-w-sm">
          <label htmlFor="firmante" className="mb-1.5 block text-sm font-medium">
            Nombre bajo la firma <span className="font-normal text-muted">(opcional)</span>
          </label>
          <input
            id="firmante"
            value={firmante}
            onChange={(evento) => setFirmante(evento.target.value)}
            className={casilla}
            placeholder="Quien elabora el documento"
          />
        </div>
      </section>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-md text-xs text-muted">
          {MEMBRETE.nombre} · {MEMBRETE.nit}. El número del documento no cambia al editar.
        </p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => router.back()}
            className="rounded-xl border border-line px-5 py-2.5 text-sm font-medium transition-colors hover:bg-cream"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={guardar}
            disabled={guardando}
            className="btn-primary disabled:pointer-events-none disabled:opacity-60"
          >
            {guardando ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Save className="h-4 w-4" strokeWidth={2} aria-hidden />
            )}
            {editando ? 'Guardar cambios' : 'Emitir documento'}
          </button>
        </div>
      </div>
    </div>
  );
}
