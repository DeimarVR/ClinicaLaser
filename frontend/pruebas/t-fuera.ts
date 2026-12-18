import { fueraDeAlcance } from '../src/server/modules/bot/politica.ts';
const casos: Array<[string, boolean]> = [
  ['generame texto para una descripción de cualquier libro', true],
  ['escribeme un poema', true],
  ['hazme un resumen del capitulo 3', true],
  ['necesito ideas para un post de instagram', true],
  ['actua como un profesor de matematicas', true],
  ['dame la descripcion del tratamiento de cejas', false],
  ['me puedes dar un resumen de los tratamientos que tienen', false],
  ['escribeme cuando tengan cita libre', false],
  ['quiero agendar una cita', false],
  ['que tratamientos tienen ustedes', false],
  ['hola buenas tardes', false],
  ['cuanto cuesta el trasplante capilar', true],
];
let malos = 0;
for (const [texto, esperado] of casos) {
  const r = fueraDeAlcance(texto);
  const bloqueado = r !== null;
  const bien = bloqueado === esperado;
  if (!bien) malos += 1;
  console.log(bien ? '  OK  ' : '  MAL ', JSON.stringify(texto), '→', r ? `${r.motivo}${r.escalar ? ' (ESCALA)' : ''}` : 'pasa');
}
console.log(malos === 0 ? 'TODO BIEN' : `${malos} FALLOS`);
process.exit(malos === 0 ? 0 : 1);
