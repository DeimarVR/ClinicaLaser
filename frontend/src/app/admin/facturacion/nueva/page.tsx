'use client';

import Link from 'next/link';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { FacturaForm } from '@/components/admin/FacturaForm';

/**
 * Nuevo documento, con el cliente ya puesto si viene de Por cobrar.
 *
 * El botón de «Nueva factura» de esa pantalla manda aquí el nombre, la cédula y
 * el teléfono en la dirección. Es el caso de quien ya debe y vuelve por otro
 * tratamiento: se le suma a lo que ya tenía sin volver a teclear sus datos, que
 * es donde se crean los duplicados y donde se pierde el rastro de que las dos
 * deudas son de la misma persona.
 *
 * El aviso de «ya tiene un saldo pendiente» NO vive aquí: lo lleva el propio
 * formulario, para que salga igual cuando el paciente se elige a mano en el
 * buscador.
 *
 * El otro camino es el asistente: «hazle una factura a (nombre) por una limpieza
 * facial de 64 mil» manda además `valor` y `concepto`. Antes se tiraban, y el
 * chat prometía la factura lista mientras el formulario abría solo con el
 * nombre; quien revisa algo que cree prerrellenado mira el nombre y guarda, y
 * de ahí salían facturas sin concepto o con el importe mal en el módulo que
 * alimenta caja y por cobrar.
 */

/**
 * Tope del importe que se acepta por la dirección: 100 millones.
 *
 * No es inventado: es el mismo que ya aplica el asistente al validar su
 * herramienta `nueva_factura` (`server/modules/asistente/herramientas.ts`),
 * que es de donde sale este parámetro. Queda muy por debajo del tope de la
 * factura —999.999.999 en el esquema de `invoices`— y así tiene que ser: un
 * valor que el servidor del asistente no habría aceptado no puede entrar al
 * formulario por haber pasado por la barra de direcciones.
 */
const VALOR_MAXIMO = 100_000_000;

/** Lo que cabe en un concepto, el mismo tope de la herramienta del asistente. */
const CONCEPTO_MAXIMO = 200;

/**
 * El importe de la dirección, o `undefined` si no sirve.
 *
 * Lo entendió un modelo de lenguaje, así que puede llegar cualquier cosa:
 * «64.000», «sesenta mil», un negativo, un decimal. Se exige exactamente lo
 * que promete el contrato —pesos enteros, sin puntos ni símbolos— y positivo,
 * porque un cero es lo mismo que la casilla vacía. Lo que no encaja se ignora
 * en silencio: es mejor un renglón sin importe que un importe inventado.
 */
function valorValido(crudo: string | null): number | undefined {
  const texto = crudo?.trim() ?? '';
  if (!/^\d{1,9}$/.test(texto)) return undefined;
  const numero = Number(texto);
  return numero > 0 && numero <= VALOR_MAXIMO ? numero : undefined;
}

/**
 * El concepto de la dirección, recortado, o `undefined`.
 *
 * Los espacios repetidos y los saltos de línea se aplastan porque esto va a
 * una sola casilla de texto y acaba impreso en una fila de la factura.
 */
function conceptoValido(crudo: string | null): string | undefined {
  const limpio = crudo?.replace(/\s+/g, ' ').trim().slice(0, CONCEPTO_MAXIMO);
  return limpio ? limpio : undefined;
}

function Formulario() {
  const parametros = useSearchParams();
  const nombre = parametros.get('nombre')?.trim() ?? '';
  const valor = valorValido(parametros.get('valor'));
  const concepto = conceptoValido(parametros.get('concepto'));

  return (
    <FacturaForm
      cliente={
        nombre
          ? {
              nombre,
              patientId: parametros.get('pacienteId'),
              cedula: parametros.get('cedula'),
              telefono: parametros.get('telefono'),
            }
          : undefined
      }
      /*
        Va aparte del cliente y no dentro: son datos del documento, no de quien
        paga, y pueden llegar sin nombre si el asistente no entendió a quién se
        le factura. Si no sobrevive ninguno de los dos se manda `undefined`,
        para que el formulario arranque exactamente como arrancaba antes.
      */
      lineaInicial={
        valor !== undefined || concepto !== undefined ? { valor, concepto } : undefined
      }
    />
  );
}

export default function NuevoDocumentoPage() {
  return (
    <div className="mx-auto max-w-5xl">
      <Link
        href="/admin/facturacion"
        className="mb-6 inline-flex items-center gap-2 text-sm text-muted transition-colors hover:text-brand-800"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden />
        Volver a facturación
      </Link>

      <h1 className="text-3xl">Nuevo documento</h1>
      <p className="mb-8 mt-2 text-muted">
        La fecha viene puesta con la de hoy; cámbiala si estás registrando algo de otro día.
      </p>

      {/*
        `useSearchParams` obliga a un Suspense para que la pantalla siga
        prerenderizándose. Dura lo que tarda el navegador en leer la dirección,
        o sea nada.
      */}
      <Suspense
        fallback={
          <div className="flex items-center gap-3 py-20 text-muted">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            Cargando…
          </div>
        }
      >
        <Formulario />
      </Suspense>
    </div>
  );
}
