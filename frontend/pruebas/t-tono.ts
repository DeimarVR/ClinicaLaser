import { sinMuletillaDeApertura } from '../src/server/modules/bot/tono.ts';
const casos: Array<[string, string]> = [
  ['Perfecto, mañana tengo libre a las 3:00 p. m.', 'Mañana tengo libre a las 3:00 p. m.'],
  ['¡Claro! Atendemos de lunes a viernes.', 'Atendemos de lunes a viernes.'],
  ['Listo, su cita quedó cancelada.', 'Su cita quedó cancelada.'],
  ['Listo.', 'Listo.'],
  ['Claro', 'Claro'],
  ['Mañana tengo libre a las 3:00 p. m.', 'Mañana tengo libre a las 3:00 p. m.'],
  ['Clarear el cabello no es algo que hagamos aquí.', 'Clarear el cabello no es algo que hagamos aquí.'],
];
let malos = 0;
for (const [entra, espera] of casos) {
  const sale = sinMuletillaDeApertura(entra);
  const bien = sale === espera;
  if (!bien) malos += 1;
  console.log(bien ? '  OK  ' : '  MAL ', JSON.stringify(entra), '→', JSON.stringify(sale));
}
console.log(malos === 0 ? 'TODO BIEN' : `${malos} FALLOS`);
process.exit(malos === 0 ? 0 : 1);
