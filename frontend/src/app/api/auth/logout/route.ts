import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Cierra la sesión del lado del servidor: borra la cookie httpOnly que deja el
 * login para las fotos y archivos del panel.
 *
 * El token del navegador se borra en el cliente, pero esta cookie seguía viva
 * ocho horas: en el computador compartido del consultorio, otra persona podía
 * abrir desde el historial los comprobantes y las fotos clínicas. No pide
 * sesión: borrar la propia cookie no le da nada a nadie.
 */
export function POST(): NextResponse {
  const respuesta = NextResponse.json({ ok: true });
  respuesta.cookies.set('token', '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  return respuesta;
}
