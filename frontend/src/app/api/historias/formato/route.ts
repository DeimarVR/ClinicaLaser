import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { requireAuth, route } from '@/server/http';
import { TIPOS_WORD } from '@/lib/historiaEnWord';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * El formato de historia clínica en blanco. No va en `public/`: trae el sello
 * de la doctora, y sin sesión cualquiera podría bajarlo.
 */
export const GET = route(async (req) => {
  requireAuth(req);
  const archivo = await readFile(path.join(process.cwd(), 'src/server/plantillas/historia-clinica.docx'));
  return new NextResponse(new Uint8Array(archivo), {
    headers: { 'Content-Type': TIPOS_WORD.docx, 'Cache-Control': 'private, no-store' },
  });
});
