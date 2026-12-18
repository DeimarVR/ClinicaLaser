/**
 * A qué dirección lleva cada acción del asistente.
 *
 * Vivía dentro del componente del chat, metido en un `switch` junto al código
 * que hace la petición y pinta el mensaje. Está aquí fuera por una razón
 * práctica: así se puede probar de verdad que «cuántos kapilsan quedan» acaba
 * en `/admin/inventario?q=kapilsan`, que es el eslabón donde se perdían los
 * filtros y nadie se enteraba.
 *
 * No toca React ni el navegador: entra una acción, sale una dirección.
 */

export interface AccionDelAsistente {
  type: string;
  [param: string]: unknown;
}

/** A dónde lleva cada pantalla. La misma lista que la del servidor. */
export const PANTALLAS: Record<string, string> = {
  inicio: '/admin',
  citas: '/admin/citas',
  pacientes: '/admin/pacientes',
  'control-pacientes': '/admin/control-pacientes',
  facturacion: '/admin/facturacion',
  'por-cobrar': '/admin/por-cobrar',
  caja: '/admin/caja',
  inventario: '/admin/inventario',
  consentimientos: '/admin/consentimientos',
  fotos: '/admin/fotos',
  tratamientos: '/admin/tratamientos',
  /*
   * «Mensajes» ya no es una pantalla: es la pestaña «Web» de WhatsApp. Se apunta
   * directo a la pestaña y NO a `/admin/mensajes`, que es una redirección.
   *
   * No es por ahorrar un salto. Si el asistente mandara a la dirección vieja y la
   * persona ya estuviera en `/admin/whatsapp`, la redirección la devolvería a la
   * misma ruta en la que ya está: React no remonta la pantalla, el aviso de
   * parámetros llevaba `/admin/mensajes` —que no coincide con la ruta actual y se
   * descarta—, y la pestaña no cambiaría. El chat diría «te llevo a los mensajes»
   * y en pantalla no pasaría nada. Apuntando aquí al destino de verdad, el aviso
   * trae la ruta correcta con su `bandeja=web` y la pestaña cambia siempre.
   */
  mensajes: '/admin/whatsapp?bandeja=web',
  whatsapp: '/admin/whatsapp',
  sitio: '/admin/sitio',
};

/** Una dirección con sus parámetros, saltándose los que vienen vacíos. */
export function conParametros(base: string, params: Record<string, unknown>): string {
  const busqueda = new URLSearchParams();
  for (const [clave, valor] of Object.entries(params)) {
    if (valor === undefined || valor === null || valor === '') continue;
    if (clave === 'type' || clave === 'confirmada') continue;
    busqueda.set(clave, String(valor));
  }
  const cola = busqueda.toString();
  return cola ? `${base}?${cola}` : base;
}

/** Un paciente de la base, en lo mínimo que hace falta para elegirlo. */
export interface PacienteElegido {
  id: string;
  fullName: string;
  phone: string;
  documentId: string | null;
  email?: string | null;
}

/**
 * Mete dentro de la acción al paciente que se eligió.
 *
 * El nombre que se guarda es el de la FICHA, no el que se tecleó: el
 * formulario tiene que enseñar exactamente a quién se eligió, con sus tildes y
 * su ortografía. Y va el `pacienteId`, que es lo que de verdad enlaza la cita o
 * la factura con su historia en vez de dejar un contacto suelto.
 */
export function conPacienteElegido(
  accion: AccionDelAsistente,
  campo: 'paciente' | 'cliente',
  quien: PacienteElegido,
): AccionDelAsistente {
  return {
    ...accion,
    [campo]: quien.fullName,
    pacienteId: quien.id,
    telefono: quien.phone,
    ...(quien.documentId ? { cedula: quien.documentId } : {}),
    ...(quien.email ? { correo: quien.email } : {}),
  };
}

/**
 * La dirección a la que lleva una acción, o null si la acción no navega
 * —hoy solo `movimiento_inventario`, que primero escribe contra la API—.
 */
export function rutaDeLaAccion(accion: AccionDelAsistente): string | null {
  const { type, ...params } = accion;

  switch (type) {
    case 'navegar': {
      /*
       * `Object.hasOwn` y no un acceso directo: `PANTALLAS['constructor']`
       * devuelve una función heredada del prototipo, que es verdadera y se
       * colaría hasta el router. Hoy el servidor valida la pantalla contra la
       * lista, así que no es alcanzable; es un cierre barato para que siga sin
       * serlo el día que alguien añada otro camino.
       */
      const pantalla = String(params.pantalla);
      return Object.hasOwn(PANTALLAS, pantalla) ? PANTALLAS[pantalla] : '/admin';
    }
    case 'buscar_paciente':
      return conParametros('/admin/pacientes', { q: params.q });
    case 'buscar_factura':
      return conParametros('/admin/facturacion', { q: params.q });
    case 'consultar_agenda':
      return conParametros('/admin/citas', { fecha: params.fecha });
    case 'consultar_caja':
      return conParametros('/admin/caja', params);
    case 'consultar_por_cobrar':
      return conParametros('/admin/por-cobrar', { q: params.q });
    case 'consultar_inventario':
      return conParametros('/admin/inventario', params);

    case 'nueva_factura':
      /*
       * Van también el importe y el concepto. El asistente los entendía y los
       * validaba, y aquí se tiraban: el chat decía «te dejo lista la factura»
       * y el formulario abría solo con el nombre. Quien revisa algo que cree
       * prerrellenado mira el nombre y guarda.
       */
      return conParametros('/admin/facturacion/nueva', {
        nombre: params.cliente,
        valor: params.valor,
        concepto: params.concepto,
        /*
         * Cuando el chat resolvió a qué paciente se refería el nombre, la
         * factura sale enlazada a su ficha, con su cédula y su teléfono. Son
         * los mismos parámetros que ya usa el botón de «Nueva factura» de Por
         * cobrar, así que la pantalla no necesita aprender nada nuevo.
         */
        pacienteId: params.pacienteId,
        cedula: params.cedula,
        telefono: params.telefono,
        correo: params.correo,
      });
    case 'nueva_cita':
      /*
       * Los parámetros van UNO A UNO y no con `...params`.
       *
       * Con el reparto entero viajaba también el `motivo` —«viene por caída de
       * cabello»—, que la pantalla descarta a propósito pero que antes de ser
       * descartado ya había pasado por la barra de direcciones y por el
       * historial del navegador. Eso es un dato de salud, y no tiene por qué
       * estar ahí ni un segundo.
       */
      return conParametros('/admin/citas', {
        nueva: '1',
        paciente: params.paciente,
        pacienteId: params.pacienteId,
        telefono: params.telefono,
        cedula: params.cedula,
        correo: params.correo,
        fecha: params.fecha,
        hora: params.hora,
      });
    case 'nuevo_paciente':
      return conParametros('/admin/pacientes', { ...params, nuevo: '1' });
    case 'registrar_abono':
      /*
       * El abono se registra DENTRO de la factura, así que aquí solo se puede
       * llevar a la lista para que la persona la abra. El valor y el método
       * viajan igualmente: la pantalla los recuerda y se los pasa al abono
       * cuando se abre la factura. Y el periodo se abre a «todo», porque una
       * factura con saldo pendiente casi nunca es de este mes.
       */
      return conParametros('/admin/facturacion', {
        q: params.factura,
        abonoValor: params.valor,
        abonoMetodo: params.metodo,
      });

    default:
      return null;
  }
}
