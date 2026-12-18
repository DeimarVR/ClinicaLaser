'use client';

import {
  CAMPOS_VITALES,
  cambiosRespectoA,
  normalizarSigno,
  tieneSignos,
  ERROR_DEL_CAMPO,
  type SignosVitales,
} from '@/lib/signosVitales';

/**
 * LOS CUATRO SIGNOS VITALES DE UNA SESIÓN (5/11): peso, talla, frecuencia
 * cardíaca y presión arterial.
 *
 * Dos tamaños: `tarjeta` para el celular y la ficha facial, y `hoja` para la
 * fila de la hoja ancha de control evolutivo, que imita el papel y va en letra
 * pequeña.
 *
 * Cuando la sesión los trae copiados de la última vez, lo dice arriba («Copiados
 * de la sesión del 3 de oct») y, en el que se cambió, cuánto era antes. Así se
 * ve de un vistazo qué se midió hoy y qué se dejó igual.
 */
export function SignosVitalesCampos({
  valores,
  editable,
  onCambio,
  copiadosDe,
  antes,
  variante = 'tarjeta',
  idBase,
}: {
  valores: SignosVitales;
  editable: boolean;
  onCambio?: (parche: Partial<SignosVitales>) => void;
  /** Fecha (YYYY-MM-DD o ISO) de la sesión de la que se copiaron, si se copiaron. */
  copiadosDe?: string | null;
  /** Lo que se copió, para decir «antes 72» en lo que se cambió. */
  antes?: SignosVitales | null;
  variante?: 'tarjeta' | 'hoja';
  idBase: string;
}) {
  if (!editable && !tieneSignos(valores)) return null;
  const cambiados = antes ? cambiosRespectoA(valores, antes) : [];
  const cuando = copiadosDe ? fechaCorta(copiadosDe) : null;

  if (variante === 'hoja') {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 py-0.5 text-[9px]">
        <span className="font-bold uppercase tracking-wide text-brand-700">Signos vitales</span>
        {CAMPOS_VITALES.map((campo) => {
          const valor = valores[campo.clave] ?? '';
          const malo = editable && normalizarSigno(campo.clave, valor) === undefined;
          return (
            <label key={campo.clave} className="flex items-center gap-1" title={malo ? ERROR_DEL_CAMPO[campo.clave] : campo.etiqueta}>
              <span className="text-ink/70">{campo.corta}</span>
              {editable ? (
                <input
                  id={`${idBase}-${campo.clave}`}
                  value={valor}
                  inputMode={campo.clave === 'bloodPressure' ? 'text' : 'decimal'}
                  maxLength={9}
                  placeholder={campo.ejemplo}
                  onChange={(e) => onCambio?.({ [campo.clave]: e.target.value || null })}
                  className={`w-12 border-b bg-transparent text-center outline-none focus:bg-brand-50 ${
                    malo ? 'border-red-500 text-red-700' : 'border-brand-700/40'
                  } ${cambiados.includes(campo.clave) ? 'font-semibold' : ''}`}
                  aria-label={campo.etiqueta}
                />
              ) : (
                <span className="font-medium">{valor || '—'}</span>
              )}
              <span className="text-ink/60">{campo.unidad}</span>
            </label>
          );
        })}
        {editable && cuando && (
          <span className="no-imprimir rounded-full bg-accent-100 px-1.5 py-px text-[8px] font-medium text-accent-700">
            {cambiados.length ? 'Ajustados hoy' : `Copiados del ${cuando}: cámbielos si variaron`}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-brand-800">Signos vitales</span>
        {editable && cuando && (
          <span className="rounded-full bg-accent-100 px-2 py-0.5 text-[11px] font-medium text-accent-700">
            Copiados de la sesión del {cuando}: cámbielos si variaron
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {CAMPOS_VITALES.map((campo) => {
          const valor = valores[campo.clave] ?? '';
          const malo = editable && normalizarSigno(campo.clave, valor) === undefined;
          const cambio = cambiados.includes(campo.clave);
          const id = `${idBase}-${campo.clave}`;
          return (
            <div key={campo.clave}>
              <label htmlFor={id} className="field-label">
                {campo.etiqueta}
              </label>
              {editable ? (
                <div
                  className={`flex items-center rounded-lg border bg-white px-3 ${
                    malo ? 'border-red-400' : cambio ? 'border-2 border-brand-400' : 'border-line'
                  }`}
                >
                  <input
                    id={id}
                    value={valor}
                    inputMode={campo.clave === 'bloodPressure' ? 'text' : 'decimal'}
                    maxLength={9}
                    placeholder={campo.ejemplo}
                    onChange={(e) => onCambio?.({ [campo.clave]: e.target.value || null })}
                    className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
                  />
                  <span className="text-xs text-muted">{campo.unidad}</span>
                </div>
              ) : (
                <p className="text-sm">
                  {valor || '—'} {valor ? <span className="text-xs text-muted">{campo.unidad}</span> : null}
                </p>
              )}
              {malo ? (
                <p className="mt-1 text-[11px] text-red-700">{ERROR_DEL_CAMPO[campo.clave]}</p>
              ) : cambio && antes ? (
                <p className="mt-1 text-[11px] text-leaf-700">
                  Cambiado hoy (antes {antes[campo.clave] ?? 'vacío'})
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function fechaCorta(fecha: string): string {
  const clave = fecha.slice(0, 10);
  const [a, m, d] = clave.split('-').map(Number);
  if (!a || !m || !d) return clave;
  return new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(Date.UTC(a, m - 1, d)),
  );
}
