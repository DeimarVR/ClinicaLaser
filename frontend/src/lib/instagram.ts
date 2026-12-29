/**
 * LAS PUBLICACIONES DE INSTAGRAM DEL INICIO, puestas a mano (juan, 29/12/2026).
 *
 * No hay token de Meta, así que no se actualizan solas: son una selección fija.
 * Cada imagen está en `public/instagram/` y lleva a la publicación original.
 * Para cambiar una: guardar su portada ahí (4:5) y editar esta lista.
 *
 * No se escogen publicaciones donde se reconozca a un paciente, salvo con su
 * autorización firmada.
 */
export const CUENTAS_INSTAGRAM = ['clinilaser_capilarpasto', 'clinilaserpasto'] as const;

export const PUBLICACIONES_INSTAGRAM: ReadonlyArray<{
  codigo: string;
  cuenta: (typeof CUENTAS_INSTAGRAM)[number];
  texto: string;
}> = [
  { codigo: 'DajI_SQBrGd', cuenta: 'clinilaser_capilarpasto', texto: '¿Quién lo realiza?' },
  { codigo: 'DglsRghujyb', cuenta: 'clinilaserpasto', texto: 'Revisando los clientes fieles para no dejarlos sin cita en diciembre' },
  { codigo: 'DZK_4JXh5v9', cuenta: 'clinilaser_capilarpasto', texto: '3 hábitos que destruyen tu cabello' },
  { codigo: 'DgQNXU-JZcp', cuenta: 'clinilaserpasto', texto: 'Que la vida siempre te lleve a donde seas feliz' },
  { codigo: 'DZDUFf0hhW_', cuenta: 'clinilaser_capilarpasto', texto: 'Calificando tratamientos para la alopecia androgenética' },
  { codigo: 'DhNlYqPpTPG', cuenta: 'clinilaserpasto', texto: 'POV: creas contenido de doctor' },
  { codigo: 'DaddRhQhUg3', cuenta: 'clinilaser_capilarpasto', texto: 'Dime en qué zonas se está cayendo tu cabello' },
  { codigo: 'DhMVhGnJqO_', cuenta: 'clinilaserpasto', texto: 'El outfit más caro que tengo' },
];
