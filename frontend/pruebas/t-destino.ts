import { env } from './dobles/env.ts';
import { laQueDijo, sinElDestino, type CitaDelPaciente } from '../src/server/modules/bot/citasDelPaciente.ts';

/**
 * 21/10: «quiero reagendar mi cita para el jueves» escogía la cita que YA
 * estaba el jueves. El jueves es a dónde va, no cuál es. Lo destapó GitHub:
 * la prueba fallaba solo los miércoles.
 */
let total = 0;
let malos = 0;
function ok(cond: boolean, texto: string, extra = '') {
  total += 1;
  console.log(cond ? '  OK  ' : '  MAL ', texto, extra ? `— ${extra}` : '');
  if (!cond) malos += 1;
}
(env as Record<string, unknown>).CLINIC_TIMEZONE = 'America/Bogota';

const cita = (id: string, iso: string, servicio: string): CitaDelPaciente =>
  ({
    id,
    manageToken: `tok-${id}`,
    startsAt: new Date(iso),
    servicio,
    minutos: 60,
    estado: 'PENDIENTE',
    telefonoDeLaCita: null,
    nombreDeLaCita: 'Dorado Baluna',
  }) as unknown as CitaDelPaciente;

// Domingo 25 a las 4:00 p. m. y jueves 29 a las 12:00 p. m. (hora de Bogotá).
const domingo = cita('dom', '2026-10-25T21:00:00Z', 'Valoración capilar');
const jueves = cita('jue', '2026-10-29T17:00:00Z', 'Mesoterapia capilar');
const citas = [domingo, jueves];
const AL_JUEVES = { fecha: '2026-11-05', hora: '12:00' }; // otro jueves

console.log('\n1) Lo que se quita de la frase');
ok(!/jueves/.test(sinElDestino('quiero reagendar una cita de dorado baluna para el jueves', AL_JUEVES)), 'el día de la semana del destino');
ok(!/\bel 5\b/.test(sinElDestino('pasarla para el 5 de noviembre', AL_JUEVES)), '«el 5» del destino');
ok(!/las 12/.test(sinElDestino('para el jueves a las 12', AL_JUEVES)), 'la hora del destino');
{
  // Producción: «solo mover mi cita del lunes de las 7 a las 7:30».
  const f = sinElDestino('solo mover mi cita del lunes de las 7 a las 7:30', { fecha: '2026-10-26', hora: '07:30' });
  ok(/las 7\b/.test(f) && !/7:30/.test(f), 'de «las 7 a las 7:30» se queda «las 7» (cuál) y se va «7:30» (a dónde)', f);
}
ok(sinElDestino('la del domingo', undefined) === 'la del domingo', 'sin destino no se toca nada');
ok(/lunes/.test(sinElDestino('mi cita del lunes pasarla a otra hora', { fecha: '2026-10-26', hora: '09:00' })), '«del lunes» dice CUÁL: se queda aunque el destino también sea lunes');

console.log('\n2) Cuál cita se escoge');
ok(laQueDijo(citas, 'quiero reagendar una cita de dorado baluna para el jueves')?.id === 'jue', 'SIN quitar el destino escogía la del jueves (el error)');
ok(laQueDijo(citas, sinElDestino('quiero reagendar una cita de dorado baluna para el jueves', AL_JUEVES)) === null, 'quitándolo, no se adivina: se pregunta cuál');
ok(laQueDijo(citas, sinElDestino('la del domingo pasarla para el jueves', AL_JUEVES))?.id === 'dom', '«la del domingo para el jueves» → la del domingo');
ok(laQueDijo(citas, sinElDestino('la mesoterapia la quiero para el jueves 5', AL_JUEVES))?.id === 'jue', 'nombrar el tratamiento sigue sirviendo');
{
  // Dos citas a las 7: lunes y jueves. Se mueve la del lunes al MISMO lunes, 7:30.
  const lunes7 = cita('lun', '2026-10-26T12:00:00Z', 'Valoración capilar');
  const jueves7 = cita('jue7', '2026-10-29T12:00:00Z', 'Mesoterapia capilar');
  const elegida = laQueDijo([lunes7, jueves7], sinElDestino('solo mover mi cita del lunes de las 7 a las 7:30', { fecha: '2026-10-26', hora: '07:30' }));
  ok(elegida?.id === 'lun', 'producción: «del lunes de las 7 a las 7:30» → la del lunes', String(elegida?.id));
}

console.log(`\n══ ${total - malos}/${total} aserciones`);
if (malos) console.log(`FALLOS: ${malos}`);
process.exit(0);
