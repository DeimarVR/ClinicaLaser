/**
 * REVISIÓN ADVERSARIAL: quePideConSuCita() con frases reales de WhatsApp.
 * Solo lee el código de producción; no escribe nada.
 */
import { quePideConSuCita } from '@/server/modules/bot/politica';

type Esperado = 'tocar' | 'agendar' | null;

interface Caso {
  frase: string;
  esperado: Esperado;
  nota?: string;
}

const CASOS: Caso[] = [
  // ---- 1. TOCAR: cancelar / mover. Lo que escribe la gente de verdad. ----
  { frase: 'buenas quiero cancelar mi cita de mañana', esperado: 'tocar' },
  { frase: 'necesito cancelarla por favor', esperado: 'tocar' },
  { frase: 'hola, me toca cancelar', esperado: 'tocar' },
  { frase: 'quiero anular la cita', esperado: 'tocar' },
  { frase: 'puedo reagendar?', esperado: 'tocar' },
  { frase: 'quiero reprogramar para otro dia', esperado: 'tocar' },
  { frase: 'me podra mover la cita para el sabado', esperado: 'tocar' },
  { frase: 'se puede mover la cita?', esperado: 'tocar' },
  { frase: 'quiero cambiar la hora de mi cita', esperado: 'tocar' },
  { frase: 'puedo cambiar mi cita para el otro jueves', esperado: 'tocar' },
  { frase: 'no voy a poder ir mañana', esperado: 'tocar' },
  { frase: 'no puedo asistir a la cita', esperado: 'tocar' },
  { frase: 'no podre llegar a la hora', esperado: 'tocar' },
  { frase: 'ya no voy a poder venir', esperado: 'tocar' },
  // las de abajo son las que sospecho que fallan
  { frase: 'me surgio algo y no alcanzo a llegar', esperado: 'tocar', nota: 'sin verbo de la lista' },
  { frase: 'toca pasarla para otro dia', esperado: 'tocar', nota: '«pasarla», no «pasar la cita»' },
  { frase: 'me la corre para el lunes?', esperado: 'tocar', nota: '«correr» conjugado' },
  { frase: 'quiero aplazar la cita', esperado: 'tocar', nota: 'aplazar no está en la lista' },
  { frase: 'puedo posponer la cita del viernes', esperado: 'tocar', nota: 'posponer tampoco' },
  { frase: 'quiero cambiarla para el martes', esperado: 'tocar', nota: '«cambiarla» enclítico' },
  { frase: 'no voy a ir', esperado: 'tocar', nota: '«voy a ir» sin «poder»' },
  { frase: 'me enferme, no alcanzo', esperado: 'tocar', nota: 'ninguna palabra clave' },
  { frase: 'quiero cambiar el dia de la cita', esperado: 'tocar', nota: 'cambiar + el dia + de la cita' },

  // ---- 2. AGENDAR: pedir cita nueva. ----
  { frase: 'quiero agendar una cita', esperado: 'agendar' },
  { frase: 'buenas, quisiera agendar', esperado: 'agendar' },
  { frase: 'quiero citarme', esperado: 'agendar' },
  { frase: 'necesito sacar una cita', esperado: 'agendar' },
  { frase: 'quiero pedir cita', esperado: 'agendar' },
  { frase: 'me gustaria separar una cita para valoracion', esperado: 'agendar' },
  { frase: 'quiero reservar cita', esperado: 'agendar' },
  { frase: 'quiero una cita', esperado: 'agendar' },
  { frase: 'necesito una cita para mi mama', esperado: 'agendar' },
  { frase: 'hay cupo para una cita esta semana', esperado: 'agendar', nota: 'sin verbo de pedir' },
  { frase: 'como hago para una cita', esperado: 'agendar', nota: 'sin verbo de pedir' },
  { frase: 'quiero saber si tienen cita para mañana', esperado: 'agendar', nota: '«quiero saber si tienen» = 24 chars antes de cita' },
  { frase: 'buenas tardes, quisiera saber como puedo tomar una cita de valoracion capilar', esperado: 'agendar' },
  { frase: 'quiero agendarme', esperado: 'agendar' },
  { frase: 'me puede dar una cita', esperado: 'agendar', nota: '«dar» no está en la lista' },
  { frase: 'quiero programar una cita para el lunes', esperado: 'agendar' },

  // ---- 3. NI UNO NI OTRO: lo que SÍ hay que pasar a una persona. ----
  { frase: 'hola buenas tardes', esperado: null },
  { frase: 'cuanto cuesta la valoracion?', esperado: null },
  { frase: 'quiero hablar con una persona', esperado: null },
  { frase: 'me quedo mal la cita anterior y quiero hablar con alguien', esperado: null },
  { frase: 'donde quedan ubicados?', esperado: null },
  { frase: 'me puede dar informacion de los tratamientos', esperado: null },
  { frase: 'quiero una cotizacion del tratamiento', esperado: null, nota: 'cotizacion contiene «cita»? no, pero ojo' },
  { frase: 'necesito una incapacidad', esperado: null },
  { frase: 'quiero poner una queja', esperado: null },
  { frase: 'ya pague, les mando el comprobante', esperado: null },
  // falsos positivos que sospecho
  { frase: 'me cancelaron el seguro, sigue valiendo lo mismo?', esperado: null, nota: 'FP: «cancel»' },
  { frase: 'la clinica cancelo mi cita el mes pasado y nadie me aviso, quiero hablar con el gerente', esperado: null, nota: 'FP: «cancel» pero pide persona' },
  { frase: 'me anularon el pago con la tarjeta', esperado: null, nota: 'FP: «anul»' },
  { frase: 'estoy en lista de espera para una cirugia capilar', esperado: null },
  { frase: 'ustedes atienden por la eps?', esperado: null },
  { frase: 'el mes pasado agende y no me atendieron, quiero reclamar', esperado: null, nota: 'FP: «agend» pero es una queja' },
  { frase: 'necesito que me devuelvan la plata de la cita que cancele', esperado: null, nota: 'habla de una cita ya cancelada' },
  { frase: 'quiero saber los resultados de mi biopsia', esperado: null },
  { frase: 'tengo una duda con la factura de la cita', esperado: null, nota: 'FP posible por «cita»' },
  { frase: 'buenas, me recomiendan algo para la caida del pelo', esperado: null },
];

function fmt(v: Esperado): string {
  return v === null ? 'null    ' : v === 'tocar' ? 'tocar   ' : 'agendar ';
}

let fallos = 0;
const filas: string[] = [];

for (const caso of CASOS) {
  const real = quePideConSuCita([caso.frase]);
  const ok = real === caso.esperado;
  if (!ok) fallos += 1;
  filas.push(
    `${ok ? ' OK ' : 'FALLA'} | esp=${fmt(caso.esperado)} | real=${fmt(real)} | ${caso.frase}` +
      (caso.nota ? `\n        ↳ ${caso.nota}` : ''),
  );
}

console.log('TABLA quePideConSuCita (40+ frases reales)');
console.log('='.repeat(110));
for (const f of filas) console.log(f);
console.log('='.repeat(110));
console.log(`total=${CASOS.length}  discrepancias=${fallos}`);

/* ------------------------------------------------------------------ *
 * Lo que de verdad importa: sobre la VENTANA de mensajes, no uno solo
 * ------------------------------------------------------------------ */
console.log('\n--- El portero se queda puesto: 4 turnos de la persona ---');
const ventana = [
  'quiero cancelar mi cita del jueves',
  'listo gracias',
  'otra cosa, cuanto cuesta el tratamiento de plasma',
  'y me pueden mandar la factura al correo',
  'quiero hablar con una persona del centro por favor',
];
// Así lo llama cerebro.service.ts: [textoDeAhora, ...ultimos 4 de la persona]
for (let i = 1; i < ventana.length; i += 1) {
  const texto = ventana[i];
  const historial = ventana.slice(0, i).slice(-4);
  console.log(
    `mensaje #${i + 1} «${texto}» → ${String(quePideConSuCita([texto, ...historial]))}`,
  );
}
