import Image from 'next/image';
import { Facebook, Instagram, Mail, MapPin, Phone } from 'lucide-react';
import {
  claveFecha,
  FILAS_IMPRESAS,
  MEMBRETE,
  membreteDe,
  partesFecha,
  pesos,
  telefonoLocal,
  TITULOS,
  type Documento,
} from '@/lib/facturacion';

/**
 * El documento tal como sale impreso, calcado del talonario.
 *
 * Va en el verde de la marca y no en negro: el papel es verde, y una factura
 * que no se parece al talonario que el paciente ya conoce se lee como un
 * recibo improvisado. Los verdes salen como grises legibles en una impresora
 * en blanco y negro, así que no se pierde nada por imprimir sin color.
 *
 * La clase `hoja` es la que respeta la regla de impresión de globals.css: al
 * imprimir, todo lo demás de la página se oculta.
 */
export function DocumentoImpreso({ documento }: { documento: Documento }) {
  const clave = claveFecha(documento.issueDate);
  const { dia, mes, anio } = partesFecha(clave);
  const membrete = membreteDe(documento.professional);
  const anulado = documento.status === 'ANULADA';
  const esCotizacion = documento.type === 'COTIZACION';

  // Se completan las filas hasta el mínimo del talonario para que el cuadro
  // salga siempre del mismo alto y la firma no baile de una hoja a otra.
  const vacias = Math.max(0, FILAS_IMPRESAS - documento.items.length);

  /** Etiqueta redondeada verde, como las del papel. */
  const pastilla =
    'inline-block rounded-md border border-brand-700 px-2 py-0.5 text-[8px] font-bold uppercase tracking-wide text-brand-700';

  return (
    <article className="hoja relative mx-auto w-full max-w-[210mm] bg-white p-7 text-[10px] leading-snug text-ink sm:p-9">
      {anulado && (
        <p
          aria-label="Documento anulado"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-[86px] font-black uppercase tracking-widest text-red-600/10"
        >
          Anulada
        </p>
      )}

      {/* ---- Membrete ---------------------------------------------------- */}
      <header className="flex items-start justify-between gap-6">
        <div className="shrink-0">
          <Image src="/logo.png" alt="" width={220} height={78} className="h-auto w-[150px]" priority />
          {membrete.titular && <p className="mt-1.5 max-w-[190px] text-[10px] font-semibold text-ink">{membrete.titular}</p>}
          <p className={`${membrete.titular ? '' : 'mt-1.5 '}text-[10px] font-semibold text-ink`}>{membrete.nit}</p>
        </div>

        <div className="flex-1 pt-0.5 text-[9px] leading-relaxed">
          <p className="flex items-start gap-1.5">
            <MapPin className="mt-px h-3 w-3 shrink-0 text-brand-700" strokeWidth={2} aria-hidden />
            <span>{membrete.direccion}</span>
          </p>
          {membrete.correo && (
            <p className="mt-0.5 flex items-center gap-1.5">
              <Mail className="h-3 w-3 shrink-0 text-brand-700" strokeWidth={2} aria-hidden />
              {membrete.correo}
            </p>
          )}
          <p className="mt-0.5 flex items-center gap-1.5">
            <Phone className="h-3 w-3 shrink-0 text-brand-700" strokeWidth={2} aria-hidden />
            {membrete.telefono}
          </p>
          {membrete.redes && (
            <p className="mt-0.5 flex items-center gap-1.5">
              {/* Facebook e Instagram comparten usuario, igual que en el papel. */}
              <Facebook className="h-3 w-3 shrink-0 text-brand-700" strokeWidth={2} aria-hidden />
              <Instagram className="-ml-0.5 h-3 w-3 shrink-0 text-brand-700" strokeWidth={2} aria-hidden />
              {membrete.redes}
            </p>
          )}

          <div className="mt-1.5 text-[8px] italic leading-snug text-ink/80">
            {membrete.servicios.map((linea) => (
              <p key={linea}>{linea}</p>
            ))}
          </div>
        </div>
      </header>

      {/* ---- Fecha, número y tipo ---------------------------------------- */}
      <div className="mt-4 flex items-end justify-between gap-6 border-t-2 border-brand-700 pt-4">
        <div>
          <span className={pastilla}>Fecha</span>
          <table className="mt-1 border-collapse text-center">
            <tbody>
              <tr className="text-[12px] tabular-nums">
                <td className="w-11 rounded-l-md border-y border-l border-brand-700 px-2 py-1.5">{dia}</td>
                <td className="w-11 border border-brand-700 px-2 py-1.5">{mes}</td>
                <td className="w-11 rounded-r-md border-y border-r border-brand-700 px-2 py-1.5">
                  {anio.slice(2)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="rounded-lg border-2 border-brand-700 px-4 py-2">
          <p className="flex items-center gap-3">
            <span className="text-[13px] font-bold uppercase text-brand-700">{TITULOS.FACTURA}</span>
            <span className="text-[10px] font-semibold text-brand-700">N.º</span>
            <span className="text-[19px] font-bold leading-none tabular-nums text-red-600">
              {documento.series}-{String(documento.number).padStart(4, '0')}
            </span>
          </p>
          <p className="mt-1.5 flex items-center gap-2">
            <span className="text-[11px] font-bold uppercase text-brand-700">{TITULOS.COTIZACION}</span>
            <span
              aria-hidden
              className="flex h-3.5 w-3.5 items-center justify-center border border-brand-700 text-[11px] font-black leading-none text-red-600"
            >
              {esCotizacion ? '×' : ''}
            </span>
            <span className="sr-only">
              {esCotizacion ? 'Es una cotización' : 'No es una cotización'}
            </span>
          </p>
        </div>
      </div>

      {/* ---- Cliente ------------------------------------------------------ */}
      <section className="mt-4 space-y-2">
        <div className="flex items-end gap-2">
          <span className={`${pastilla} shrink-0`}>Cliente</span>
          <span className="min-h-[18px] flex-1 border-b border-brand-700 px-1 text-[12px]">
            {documento.clientName}
          </span>
        </div>

        <div className="flex items-end gap-2">
          <span className={`${pastilla} shrink-0`}>C.C. o NIT</span>
          <span className="min-h-[18px] flex-1 border-b border-brand-700 px-1 text-[12px] tabular-nums">
            {documento.clientDocument ?? ''}
          </span>
          <span className={`${pastilla} shrink-0`}>Teléfono</span>
          <span className="min-h-[18px] w-40 border-b border-brand-700 px-1 text-[12px] tabular-nums">
            {telefonoLocal(documento.clientPhone)}
          </span>
        </div>
      </section>

      {/* ---- Conceptos ---------------------------------------------------- */}
      <table className="mt-4 w-full border-collapse overflow-hidden rounded-md">
        <thead>
          <tr className="bg-brand-700 text-[9px] font-bold uppercase tracking-wide text-white">
            <th scope="col" className="w-14 border border-brand-700 px-2 py-1.5">Cant.</th>
            <th scope="col" className="border border-brand-700 px-2 py-1.5 text-left">Detalle / Servicio</th>
            <th scope="col" className="w-28 border border-brand-700 px-2 py-1.5 text-right">V. unitario</th>
            <th scope="col" className="w-28 border border-brand-700 px-2 py-1.5 text-right">V. total</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {documento.items.map((linea) => (
            <tr key={linea.id}>
              <td className="border border-brand-700/50 px-2 py-1.5 text-center text-[11px]">
                {linea.quantity}
              </td>
              <td className="border border-brand-700/50 px-2 py-1.5 text-left text-[11px]">
                {linea.description}
              </td>
              <td className="border border-brand-700/50 px-2 py-1.5 text-right text-[11px]">
                {pesos(linea.unitPrice)}
              </td>
              <td className="border border-brand-700/50 px-2 py-1.5 text-right text-[11px]">
                {pesos(linea.total)}
              </td>
            </tr>
          ))}

          {Array.from({ length: vacias }).map((_, indice) => (
            <tr key={`vacia-${indice}`} aria-hidden>
              <td className="border border-brand-700/50 px-2 py-1.5 text-[11px]">&nbsp;</td>
              <td className="border border-brand-700/50 px-2 py-1.5" />
              <td className="border border-brand-700/50 px-2 py-1.5" />
              <td className="border border-brand-700/50 px-2 py-1.5" />
            </tr>
          ))}
        </tbody>
      </table>

      {/*
        ---- Pie: nota legal, abono/saldo, firmas y total -------------------

        Calcado del talonario, que reparte así:
          · La nota legal ocupa una celda del mismo cuadro, a la izquierda,
            alta como las dos filas de ABONO y SALDO.
          · TOTAL NO va con abono y saldo: va abajo, en la fila de las firmas,
            a la derecha. Es lo último que se lee.
          · «Firma autorizada» y «Aceptada» son recuadros redondeados con el
            rótulo dentro, arriba a la izquierda, no líneas para firmar encima.
      */}
      <div className="mt-2 flex items-stretch">
        <div className="flex flex-1 items-center border border-brand-700/70 px-2 py-1.5">
          <p className="text-center text-[6.5px] font-medium uppercase leading-tight text-ink/80">
            {esCotizacion
              ? 'Documento sin valor como factura de venta. Precios sujetos a cambio.'
              : MEMBRETE.notaLegal}
          </p>
        </div>

        <table className="w-64 shrink-0 border-collapse tabular-nums">
          <tbody>
            {documento.discount > 0 && (
              <tr>
                <th scope="row" className="w-24 border border-brand-700 px-2 py-1 text-left text-[11px] font-bold uppercase text-brand-700">
                  Descuento
                </th>
                <td className="border border-brand-700 px-2 py-1 text-right text-[11px]">
                  − {pesos(documento.discount)}
                </td>
              </tr>
            )}
            <tr>
              <th scope="row" className="w-24 border border-brand-700 px-2 py-1 text-left text-[11px] font-bold uppercase text-brand-700">
                Abono
              </th>
              <td className="border border-brand-700 px-2 py-1 text-right text-[11px]">
                {documento.deposit > 0 ? pesos(documento.deposit) : ''}
              </td>
            </tr>
            <tr>
              <th scope="row" className="w-24 border border-brand-700 px-2 py-1 text-left text-[11px] font-bold uppercase text-brand-700">
                Saldo
              </th>
              <td className="border border-brand-700 px-2 py-1 text-right text-[11px]">
                {pesos(documento.balance)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Firma autorizada + TOTAL, en la misma línea. */}
      <div className="mt-1.5 flex items-start gap-2">
        <div className="relative h-[62px] flex-1 rounded-2xl border-[1.5px] border-brand-700 px-3 pt-1">
          <span className="text-[9px] font-semibold uppercase tracking-wide text-brand-700">
            Firma autorizada:
          </span>
          {documento.signature && (
            /* eslint-disable-next-line @next/next/no-img-element -- data URL embebido */
            <img
              src={documento.signature}
              alt="Firma de quien elaboró el documento"
              className="absolute bottom-1.5 left-6 max-h-[38px] object-contain"
            />
          )}
          {documento.signedBy && (
            <span className="absolute bottom-1 right-3 text-[7px] text-ink/60">
              {documento.signedBy}
            </span>
          )}
        </div>

        <div className="flex w-64 shrink-0 items-stretch">
          {/* El bloque verde continúa la columna de rótulos de abono y saldo. */}
          <span aria-hidden className="w-24 shrink-0 rounded-l-lg bg-brand-700" />
          <span className="flex flex-1 items-center justify-between rounded-r-lg rounded-l-none border-[1.5px] border-brand-700 px-2 py-1.5">
            <span className="text-[13px] font-bold tabular-nums">
              $ {pesos(documento.total)}
            </span>
            <span className="text-[11px] font-bold uppercase text-brand-700">Total</span>
          </span>
        </div>
      </div>

      {/* Aceptada: el recuadro donde firma el cliente. */}
      <div className="mt-1.5 flex justify-end">
        <div className="h-[52px] w-[62%] rounded-2xl border-[1.5px] border-brand-700 px-3 pt-1">
          <span className="text-[9px] font-semibold uppercase tracking-wide text-brand-700">
            Aceptada
          </span>
        </div>
      </div>

      {documento.notes && (
        <div className="mt-2 rounded-md border border-brand-700/40 px-2 py-1">
          <p className="text-[7px] font-bold uppercase tracking-wide text-brand-700">
            Observaciones
          </p>
          <p className="mt-0.5 whitespace-pre-line text-[9px]">{documento.notes}</p>
        </div>
      )}

    </article>
  );
}
