'use client';

import { useEffect, useRef, useState } from 'react';
import { FileUp, Loader2, X } from 'lucide-react';
import { unzipSync } from 'fflate';
import { api } from '@/lib/apiClient';
import { medicoElegido } from '@/lib/medicoElegido';
import { contactoDelArchivo, leerChatExportado, tipoDelAdjunto, type ChatExportado } from '@/lib/chatExportado';
import { leerChatsDeWeb, type ChatsDeWeb } from '@/lib/chatsDeWhatsappWeb';

/**
 * IMPORTAR UN CHAT DEL CELULAR (26/12).
 *
 * Antes de pasar el número de un médico al sistema, sus chats se exportan del
 * celular («Más › Exportar chat», con o sin archivos). Aquí se sube ese .txt o
 * .zip: el navegador lo lee —el archivo entero no viaja al servidor—, sube las
 * fotos y audios al almacenamiento del panel y guarda los mensajes en la
 * conversación del paciente como «historial anterior».
 *
 * También recibe el .json con TODOS los chats de un número, sacados de WhatsApp
 * Web (`lib/chatsDeWhatsappWeb.ts`): cada uno va a la conversación de su paciente.
 */

interface MedicoParaImportar {
  id: string;
  slug: string;
  label: string;
  isDefault: boolean;
  conWhatsapp?: boolean;
}

const POR_TANDA = 300;
const TOPE_ARCHIVO = 15 * 1024 * 1024;

function soloDigitos(texto: string): string {
  return texto.replace(/\D/g, '');
}

function fechaCorta(fecha: Date | null): string {
  return fecha
    ? new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Bogota' }).format(fecha)
    : '';
}

export function ImportarChat({
  telefonoInicial,
  onCerrar,
  onListo,
}: {
  telefonoInicial?: string | null;
  onCerrar: () => void;
  onListo: (conversacion: string) => void;
}) {
  const [medicos, setMedicos] = useState<MedicoParaImportar[]>([]);
  const [nombreArchivo, setNombreArchivo] = useState('');
  const [chat, setChat] = useState<ChatExportado | null>(null);
  const [varios, setVarios] = useState<ChatsDeWeb | null>(null);
  const zip = useRef<Uint8Array | null>(null);
  const [centro, setCentro] = useState('');
  const [telefono, setTelefono] = useState(telefonoInicial ? soloDigitos(telefonoInicial).replace(/^57(?=3\d{9}$)/, '') : '');
  const [nombre, setNombre] = useState('');
  const [medicoId, setMedicoId] = useState('');
  const [leyendo, setLeyendo] = useState(false);
  const [progreso, setProgreso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultado, setResultado] = useState<{ guardados: number; repetidos: number; conversacion: string; chats?: number } | null>(null);

  useEffect(() => {
    void api
      .get<{ items: MedicoParaImportar[] }>('/api/medicos')
      .then((d) => {
        setMedicos(d.items);
        /* El del selector del panel, si hay uno elegido; si no, la doctora. */
        const elegido = d.items.find((m) => m.slug === medicoElegido());
        setMedicoId((actual) => actual || elegido?.id || d.items.find((m) => m.isDefault)?.id || d.items[0]?.id || '');
      })
      .catch(() => setMedicos([]));
  }, []);

  useEffect(() => {
    const alTeclear = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape' && !progreso) onCerrar();
    };
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [progreso, onCerrar]);

  async function leer(archivo: File) {
    setError(null);
    setChat(null);
    setVarios(null);
    setResultado(null);
    setLeyendo(true);
    zip.current = null;
    setNombreArchivo(archivo.name);
    try {
      if (/\.json$/i.test(archivo.name)) {
        setVarios(leerChatsDeWeb(await archivo.text()));
        return;
      }
      let texto: string;
      if (/\.zip$/i.test(archivo.name)) {
        const bytes = new Uint8Array(await archivo.arrayBuffer());
        const textos = unzipSync(bytes, { filter: (f) => /\.txt$/i.test(f.name) });
        const nombres = Object.keys(textos);
        const elegido = nombres.find((n) => /_chat\.txt$/i.test(n)) ?? nombres[0];
        if (!elegido) throw new Error('Ese .zip no trae el chat (.txt). Exporta el chat otra vez desde WhatsApp.');
        texto = new TextDecoder('utf-8').decode(textos[elegido]);
        zip.current = bytes;
      } else {
        texto = await archivo.text();
      }
      const leido = leerChatExportado(texto);
      if (!leido.mensajes.length) {
        throw new Error('No reconozco ese archivo como un chat exportado de WhatsApp.');
      }
      const contacto = contactoDelArchivo(archivo.name);
      const delCentro =
        leido.autores.find((a) => contacto && a.nombre !== contacto && leido.autores.some((b) => b.nombre === contacto)) ??
        leido.autores.find((a) => /clinilaser|cl[ií]nica|\bdra?\b|doctor/i.test(a.nombre)) ??
        leido.autores[1] ??
        leido.autores[0];
      setCentro(delCentro.nombre);
      const paciente = leido.autores.find((a) => a.nombre !== delCentro.nombre)?.nombre ?? '';
      const contactoEsNumero = contacto ? soloDigitos(contacto).length >= 10 : false;
      setNombre(contacto && !contactoEsNumero ? contacto : /\d{7,}/.test(paciente) ? '' : paciente);
      if (!telefono && contacto && contactoEsNumero) setTelefono(soloDigitos(contacto).replace(/^57(?=3\d{9}$)/, ''));
      if (!telefono && /\d{10,}/.test(soloDigitos(paciente))) setTelefono(soloDigitos(paciente).replace(/^57(?=3\d{9}$)/, ''));
      setChat(leido);
    } catch (fallo) {
      setError(fallo instanceof Error ? fallo.message : 'No se pudo leer el archivo.');
    } finally {
      setLeyendo(false);
    }
  }

  async function importar() {
    if (!chat) return;
    setError(null);
    try {
      /* 1. Las fotos y audios que vinieron en el .zip. */
      const subidos = new Map<string, { clave: string; contentType: string; nombre: string }>();
      const pedidos = [...new Set(chat.mensajes.map((m) => m.adjunto).filter((a): a is string => Boolean(a)))];
      if (zip.current && pedidos.length) {
        const queridos = new Set(pedidos);
        const sueltos = unzipSync(zip.current, { filter: (f) => queridos.has(f.name.split('/').pop() ?? f.name) });
        let n = 0;
        for (const [ruta, bytes] of Object.entries(sueltos)) {
          n += 1;
          const nombreDelArchivo = ruta.split('/').pop() ?? ruta;
          const contentType = tipoDelAdjunto(nombreDelArchivo);
          if (!contentType || bytes.byteLength > TOPE_ARCHIVO || bytes.byteLength === 0) continue;
          setProgreso(`Subiendo archivos: ${n} de ${Object.keys(sueltos).length}…`);
          const { urlDeSubida, clave } = await api.post<{ urlDeSubida: string; clave: string }>('/api/uploads', {
            carpeta: 'historial',
            contentType,
            size: bytes.byteLength,
          });
          const subida = await fetch(urlDeSubida, {
            method: 'PUT',
            body: new Blob([new Uint8Array(bytes)], { type: contentType }),
            headers: { 'Content-Type': contentType },
          });
          if (!subida.ok) throw new Error(`El almacenamiento rechazó un archivo (${subida.status}).`);
          subidos.set(nombreDelArchivo, { clave, contentType, nombre: nombreDelArchivo });
        }
      }

      /* 2. Los mensajes, por tandas. */
      const mensajes = chat.mensajes.map((m) => {
        const archivo = m.adjunto ? subidos.get(m.adjunto) ?? null : null;
        const sinSubir = m.adjunto && !archivo ? `📎 ${m.adjunto}` : '';
        return {
          de: m.autor === centro ? ('centro' as const) : ('paciente' as const),
          en: m.en.toISOString(),
          texto: [sinSubir, m.texto].filter(Boolean).join('\n'),
          omitido: m.omitido,
          archivo,
        };
      });
      let guardados = 0;
      let repetidos = 0;
      let conversacion = '';
      for (let i = 0; i < mensajes.length; i += POR_TANDA) {
        setProgreso(`Guardando mensajes: ${Math.min(i + POR_TANDA, mensajes.length)} de ${mensajes.length}…`);
        const r = await api.post<{ guardados: number; repetidos: number; conversacion: string }>('/api/whatsapp/importar', {
          telefono,
          medicoId: medicoId || null,
          nombre: nombre.trim() || null,
          mensajes: mensajes.slice(i, i + POR_TANDA),
        });
        guardados += r.guardados;
        repetidos += r.repetidos;
        conversacion = r.conversacion;
      }
      setResultado({ guardados, repetidos, conversacion });
    } catch (fallo) {
      setError(fallo instanceof Error ? fallo.message : 'No se pudo importar el chat.');
    } finally {
      setProgreso(null);
    }
  }

  /** Todos los chats del archivo, uno por uno. Si se corta, se sube otra vez: lo ya guardado no se repite. */
  async function importarVarios() {
    if (!varios) return;
    setError(null);
    let guardados = 0;
    let repetidos = 0;
    let conversacion = '';
    let hechos = 0;
    try {
      for (const c of varios.chats) {
        setProgreso(`Guardando chats: ${hechos + 1} de ${varios.chats.length}…`);
        for (let i = 0; i < c.mensajes.length; i += POR_TANDA) {
          const r = await api.post<{ guardados: number; repetidos: number; conversacion: string }>('/api/whatsapp/importar', {
            ...(c.telefono ? { telefono: c.telefono } : { usuario: c.nombre }),
            medicoId: medicoId || null,
            nombre: c.nombre,
            mensajes: c.mensajes.slice(i, i + POR_TANDA),
          });
          guardados += r.guardados;
          repetidos += r.repetidos;
          conversacion ||= r.conversacion;
        }
        hechos += 1;
      }
      setResultado({ guardados, repetidos, conversacion, chats: hechos });
    } catch (fallo) {
      const motivo = fallo instanceof Error ? fallo.message : 'No se pudo importar.';
      setError(`Se guardaron ${hechos} de ${varios.chats.length} chats. ${motivo} Puede subir el archivo otra vez: no se repite nada.`);
    } finally {
      setProgreso(null);
    }
  }

  const medicoDelChat = medicos.find((m) => m.id === medicoId);
  const sinSuNumero = medicoDelChat && !medicoDelChat.isDefault && medicoDelChat.conWhatsapp === false;
  const listoParaImportar = Boolean(
    (varios || (chat && centro && soloDigitos(telefono).length >= 10)) && !sinSuNumero && !progreso,
  );

  const deQueWhatsapp = medicos.length > 1 ? (
                  <div>
                    <label htmlFor="imp-medico" className="field-label">
                      ¿De qué WhatsApp era este chat?
                    </label>
                    <select id="imp-medico" className="field" value={medicoId} onChange={(e) => setMedicoId(e.target.value)}>
                      {medicos.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.isDefault ? 'El de la doctora (principal)' : `El ${m.label.toLowerCase() === 'doctor' ? 'del doctor' : `de ${m.label}`}`}
                        </option>
                      ))}
                    </select>
                    {sinSuNumero && (
                      <p className="mt-1.5 text-xs text-accent-700">
                        Ese médico todavía no tiene su WhatsApp conectado. Conéctalo primero en Configuración › Médicos y su
                        WhatsApp, y después importa sus chats.
                      </p>
                    )}
                  </div>
                ) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="titulo-importar"
      className="fixed inset-0 z-50 grid place-items-center bg-brand-900/50 p-5 backdrop-blur-sm"
    >
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-3xl bg-surface p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="titulo-importar" className="font-display text-2xl">
              Importar un chat del celular
            </h2>
            <p className="mt-1 text-sm text-muted">
              En WhatsApp, abre el chat › Más › Exportar chat. Sube aquí el archivo que sale (.txt, o .zip si lo
              exportaste con archivos).
            </p>
          </div>
          <button type="button" onClick={onCerrar} disabled={Boolean(progreso)} aria-label="Cerrar" className="text-muted">
            <X className="h-5 w-5" strokeWidth={1.8} />
          </button>
        </div>

        {resultado ? (
          <div className="mt-6 space-y-4">
            <p className="rounded-2xl bg-leaf-100 px-4 py-3 text-sm text-leaf-700">
              Listo: {resultado.guardados} {resultado.guardados === 1 ? 'mensaje quedó' : 'mensajes quedaron'} en el
              historial
              {resultado.chats ? `, en ${resultado.chats} ${resultado.chats === 1 ? 'conversación' : 'conversaciones'}` : ''}
              {resultado.repetidos ? ` (${resultado.repetidos} ya estaban de antes)` : ''}.
            </p>
            <div className="flex gap-2">
              <button type="button" className="btn-primary px-4 py-2 text-sm" onClick={() => onListo(resultado.conversacion)}>
                Ver la conversación
              </button>
              <button
                type="button"
                className="btn-outline px-4 py-2 text-sm"
                onClick={() => {
                  setResultado(null);
                  setChat(null);
                  setVarios(null);
                  setNombreArchivo('');
                  setTelefono('');
                  setNombre('');
                }}
              >
                Importar otro
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-6 space-y-5">
            <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-line px-4 py-4 text-sm hover:border-brand-300">
              {leyendo ? (
                <Loader2 className="h-5 w-5 animate-spin text-brand-700" aria-hidden />
              ) : (
                <FileUp className="h-5 w-5 text-brand-700" strokeWidth={1.8} aria-hidden />
              )}
              <span className="min-w-0 truncate">{nombreArchivo || 'Escoger el archivo del chat (.txt, .zip o .json)'}</span>
              <input
                type="file"
                accept=".txt,.zip,.json,text/plain,application/zip,application/json"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void leer(f);
                  e.target.value = '';
                }}
              />
            </label>

            {varios && (
              <>
                <p className="text-sm text-muted">
                  {varios.chats.length} {varios.chats.length === 1 ? 'conversación' : 'conversaciones'} y {varios.mensajes}{' '}
                  mensajes{varios.numero ? ` del número ${varios.numero}` : ''}, del{' '}
                  {fechaCorta(varios.desde ? new Date(varios.desde) : null)} al{' '}
                  {fechaCorta(varios.hasta ? new Date(varios.hasta) : null)}. Quedan solo para leer: no se le escribe a nadie.
                </p>
                {deQueWhatsapp}
              </>
            )}

            {chat && (
              <>
                <p className="text-sm text-muted">
                  {chat.mensajes.length} mensajes, del {fechaCorta(chat.desde)} al {fechaCorta(chat.hasta)}
                  {chat.mensajes.some((m) => m.adjunto) ? ` · ${chat.mensajes.filter((m) => m.adjunto).length} con archivo` : ''}.
                </p>

                <fieldset>
                  <legend className="field-label">¿Quién es del centro?</legend>
                  <div className="mt-1 space-y-1.5">
                    {chat.autores.map((a) => (
                      <label key={a.nombre} className="flex cursor-pointer items-center gap-2 text-sm">
                        <input type="radio" name="centro" checked={centro === a.nombre} onChange={() => setCentro(a.nombre)} />
                        {a.nombre} <span className="text-muted">({a.mensajes})</span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="imp-telefono" className="field-label">
                      Celular del paciente *
                    </label>
                    <input
                      id="imp-telefono"
                      className="field"
                      inputMode="tel"
                      value={telefono}
                      onChange={(e) => setTelefono(e.target.value)}
                      placeholder="300 123 4567"
                    />
                  </div>
                  <div>
                    <label htmlFor="imp-nombre" className="field-label">
                      Nombre del paciente
                    </label>
                    <input id="imp-nombre" className="field" value={nombre} onChange={(e) => setNombre(e.target.value)} />
                  </div>
                </div>

                {deQueWhatsapp}
              </>
            )}

            {error && <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

            <div className="flex gap-2">
              <button
                type="button"
                disabled={!listoParaImportar}
                onClick={() => void (varios ? importarVarios() : importar())}
                className="btn-primary px-4 py-2 text-sm disabled:opacity-50"
              >
                {progreso ?? 'Importar'}
              </button>
              <button type="button" onClick={onCerrar} disabled={Boolean(progreso)} className="btn-outline px-4 py-2 text-sm">
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
