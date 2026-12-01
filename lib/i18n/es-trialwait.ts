/**
 * Ronda 38: palabras en español de la prueba en espera (HOLLER_TRIAL_WAITS_ENABLED, lib/trial-wait): la línea en un resultado limitado de /es/check,
 * la tarjeta en la aplicación y en la confirmación del registro, y los dos correos. Mismas claves que en-trialwait.ts. Trato de usted.
 */
export const ES_TRIALWAIT = {
  'chk.trial_waits': 'Esta zona aún no está activa. Si se registra ahora, su prueba gratis empieza el día en que se active, no hoy.',

  'tw.kind.permits.one': 'permiso de construcción',
  'tw.kind.permits.many': 'permisos de construcción',
  'tw.kind.bids.one': 'licitación abierta',
  'tw.kind.bids.many': 'licitaciones abiertas',
  'tw.kind.storms.one': 'reporte de tormenta',
  'tw.kind.storms.many': 'reportes de tormenta',
  'tw.kind.other.one': 'otro registro público',
  'tw.kind.other.many': 'otros registros públicos',
  'tw.near.at_least': 'al menos ',
  'tw.near.some': 'Cerca de {place}, en los últimos {days} días, Holler registró {floor}{list} que coinciden con sus oficios.',
  'tw.near.none': 'Cerca de {place}, Holler no ha registrado ningún registro público que coincida con sus oficios en los últimos {days} días.',

  'tw.wait.h': 'Su zona aún no está activa',
  'tw.wait.p1': 'Holler todavía no está activo para {trade} cerca de {place}. Su prueba gratis no ha empezado y no se le cobra nada. Empieza el día en que su zona se active, con los {days} días completos.',
  'tw.wait.p2': 'Puede cambiar su oficio o su código postal en Configuración. Si elige un oficio y un código postal que estén activos hoy, su prueba empieza de inmediato. También puede eliminar su cuenta en cualquier momento.',
  'tw.wait.billing': 'Los planes y los pagos se abren cuando empiece su prueba gratis. No se cobra nada mientras espera.',
  'tw.wait.setup_h': 'Ya está registrado, y su prueba está en espera.',
  'tw.wait.setup_sub': 'Esto es lo que Holler ve hoy cerca de usted.',
  'tw.wait.settings': 'Cambiar mi oficio o código postal',

  'tw.mail.w.subject': 'Aún no estamos activos cerca de usted',
  'tw.mail.w.first': 'Gracias por registrarse. Holler todavía no está activo para {trade} cerca de {place}, así que su prueba gratis no ha empezado y no se le cobrará nada.',
  'tw.mail.w.starts': 'Su prueba gratis de {days} días empieza el día en que su zona se active. Ese día le escribiremos.',
  'tw.mail.w.change': 'Puede cambiar su oficio o su código postal en Configuración. Si elige un oficio y un código postal que estén activos hoy, su prueba empieza de inmediato.',
  'tw.mail.w.cta': 'Abrir Configuración',
  'tw.mail.footer': 'Recibe esto porque se registró en Holler. Es un solo correo sobre su prueba en espera de su zona, aparte de los correos de alertas.',

  'tw.mail.l.subject': 'Su zona está activa, su prueba gratis empieza hoy',
  'tw.mail.l.first': 'Holler ya está activo para {trade} cerca de {place}. Su prueba gratis de {days} días empieza hoy y termina el {end}.',
  'tw.mail.l.what': 'Los registros públicos cerca de {place} que coinciden con sus oficios ahora llegan como alertas a este correo, y cada uno enlaza a su fuente pública.',
  'tw.mail.l.no_card': 'No se necesita tarjeta. No se cobra nada a menos que elija un plan.',
} as const;
