import { SITE } from '@/lib/config';
import { membreteDe, TITULOS, claveFecha, numeroFormateado, partesFecha, pesos, type MedicoDeLaFactura } from '@/lib/facturacion';

/**
 * EL CORREO QUE ACOMPAÑA A LA FACTURA (18/11). El primero era tres líneas de
 * texto suelto; el dueño pidió que se viera profesional. Ahora lleva el logo,
 * una tarjeta con el número, la fecha, el total y el saldo, y el pie con la
 * dirección y el WhatsApp del centro.
 *
 * Es HTML de correo, no de página: tablas y estilos en línea, que es lo único
 * que respetan Gmail, Outlook y el correo del celular. El logo se carga desde
 * el sitio (un correo no puede llevar imágenes de `public/` adjuntas sin que
 * salgan como archivo), y si el cliente de correo bloquea imágenes, se lee el
 * nombre del centro en su lugar.
 */

const VERDE = '#00325A';
const TINTA = '#18181B';
const SUAVE = '#52525B';
const FONDO = '#F3F5F8';

function escapar(t: string): string {
  return t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
}

function urlDelSitio(): string {
  const url = (SITE.url || '').replace(/\/+$/, '');
  return !url || /localhost|127\.0\.0\.1/.test(url) ? 'https://clinicalaser.vercel.app' : url;
}

export interface DatosDelCorreo {
  type: 'FACTURA' | 'COTIZACION';
  series: string;
  number: number;
  issueDate: Date | string;
  clientName: string;
  total: number;
  deposit: number;
  balance: number;
  professional?: MedicoDeLaFactura | null;
}

export function correoDeLaFactura(doc: DatosDelCorreo): { asunto: string; html: string; texto: string } {
  const esFactura = doc.type === 'FACTURA';
  const numero = numeroFormateado(doc);
  const cual = esFactura ? 'su factura' : 'su cotización';
  const saludo = doc.clientName.trim().split(/\s+/)[0] ?? '';
  const nombre = saludo ? saludo.charAt(0).toUpperCase() + saludo.slice(1).toLowerCase() : '';
  const { dia, mes, anio } = partesFecha(claveFecha(typeof doc.issueDate === 'string' ? doc.issueDate : doc.issueDate.toISOString()));
  const fecha = `${dia}/${mes}/${anio}`;
  const membrete = membreteDe(doc.professional);
  const whatsapp = `https://wa.me/57${membrete.telefono}`;
  const sitio = urlDelSitio();

  const asunto = `${esFactura ? 'Su factura' : 'Su cotización'} ${numero} · Clinilaser`;

  const filas: Array<[string, string, boolean]> = [
    [TITULOS[doc.type] === 'FACTURA' ? 'Factura N.º' : 'Cotización N.º', numero, false],
    ['Fecha', fecha, false],
    ['Total', `$ ${pesos(doc.total)}`, true],
    ...(esFactura && doc.deposit > 0
      ? ([
          ['Abonado', `$ ${pesos(doc.deposit)}`, false],
          ['Saldo pendiente', `$ ${pesos(doc.balance)}`, true],
        ] as Array<[string, string, boolean]>)
      : []),
  ];

  const filasHtml = filas
    .map(
      ([rotulo, valor, fuerte]) =>
        `<tr><td style="padding:9px 0;border-bottom:1px solid #E1E5EB;color:${SUAVE};font-size:14px;">${rotulo}</td>` +
        `<td align="right" style="padding:9px 0;border-bottom:1px solid #E1E5EB;color:${fuerte ? VERDE : TINTA};font-size:${fuerte ? 16 : 14}px;font-weight:${fuerte ? 700 : 500};">${escapar(valor)}</td></tr>`,
    )
    .join('');

  const html =
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapar(asunto)}</title></head>` +
    `<body style="margin:0;padding:0;background:${FONDO};font-family:Helvetica,Arial,sans-serif;color:${TINTA};">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${FONDO};padding:28px 12px;"><tr><td align="center">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border-radius:16px;overflow:hidden;">` +
    /* Logo */
    `<tr><td style="padding:28px 32px 20px;border-bottom:3px solid ${VERDE};">` +
    `<img src="${sitio}/logo.png" width="170" alt="Clinilaser" style="display:block;width:170px;max-width:60%;height:auto;border:0;font-size:22px;font-weight:700;color:${VERDE};">` +
    `</td></tr>` +
    /* Mensaje */
    `<tr><td style="padding:28px 32px 8px;">` +
    `<p style="margin:0 0 12px;font-size:18px;font-weight:700;">Hola${nombre ? ` ${escapar(nombre)}` : ''},</p>` +
    `<p style="margin:0;font-size:15px;line-height:1.55;color:${TINTA};">Gracias por confiar en nosotros. Le enviamos ${cual}; la encuentra adjunta en PDF.</p>` +
    `</td></tr>` +
    /* Tarjeta con los datos */
    `<tr><td style="padding:20px 32px 8px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#E8F0FB;border-radius:12px;padding:6px 18px;">${filasHtml}</table>` +
    `</td></tr>` +
    /* Ayuda */
    `<tr><td style="padding:20px 32px 28px;">` +
    `<p style="margin:0 0 16px;font-size:14px;line-height:1.55;color:${SUAVE};">Si tiene alguna pregunta sobre ${cual}, escríbanos por WhatsApp y con gusto le ayudamos.</p>` +
    `<a href="${whatsapp}" style="display:inline-block;background:${VERDE};color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:700;padding:12px 22px;border-radius:999px;">Escribir por WhatsApp</a>` +
    `</td></tr>` +
    /* Pie */
    `<tr><td style="padding:18px 32px 24px;background:#F8FAFC;border-top:1px solid #E1E5EB;font-size:12px;line-height:1.6;color:${SUAVE};">` +
    `<strong style="color:${TINTA};">Clinilaser</strong> · ${escapar(membrete.eslogan)}<br>` +
    `${membrete.titular ? `${escapar(membrete.titular)} · ${escapar(membrete.nit)}<br>` : ''}` +
    `${escapar(membrete.direccion)}, Pasto<br>` +
    `Tel. y WhatsApp ${membrete.telefono} · <a href="${sitio}" style="color:${VERDE};text-decoration:none;">${escapar(new URL(sitio).host)}</a>${membrete.redes ? ` · ${escapar(membrete.redes)}` : ''}` +
    `</td></tr>` +
    `</table></td></tr></table></body></html>`;

  const texto =
    `Hola${nombre ? ` ${nombre}` : ''},\n\n` +
    `Gracias por confiar en nosotros. Le enviamos ${cual} ${numero} del ${fecha} por $ ${pesos(doc.total)}` +
    `${esFactura && doc.deposit > 0 ? ` (abonado $ ${pesos(doc.deposit)}, saldo $ ${pesos(doc.balance)})` : ''}. ` +
    `La encuentra adjunta en PDF.\n\nSi tiene alguna pregunta, escríbanos por WhatsApp: ${whatsapp}\n\n` +
    `Clinilaser · ${membrete.eslogan}\n${membrete.titular ? `${membrete.titular} · ${membrete.nit}\n` : ''}${membrete.direccion}, Pasto\nTel. ${membrete.telefono} · ${sitio}`;

  return { asunto, html, texto };
}
