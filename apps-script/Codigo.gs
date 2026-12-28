/**
 * Tienda Physical Trail Run · script de la hoja de cálculo
 *
 * Qué hace:
 *  - Da a la web el catálogo (prendas, tallas y stock) leyendo la pestaña «Productos».
 *  - Registra cada pedido en «Pedidos», resta el stock y envía tres correos:
 *    al comprador (pasos para pagar por transferencia), al club y al tesorero.
 *  - Avisa al club por correo cuando una talla baja de las unidades indicadas en «Config».
 *  - Guarda en «Avisos» a quien pide que le avisen de una talla agotada y le escribe
 *    cuando se repone en la hoja.
 *
 * Cómo se instala: mira la pestaña «Instrucciones» de la hoja.
 */

const HOJA = { productos: 'Productos', pedidos: 'Pedidos', avisos: 'Avisos', config: 'Config', guia: 'Guía de tallas' };

// Columnas de «Productos» (1 = A)
const P = { id: 1, prenda: 2, categoria: 3, precio: 4, talla: 5, stock: 6, foto: 7, descripcion: 8, visible: 9, avisoBajo: 10, guiaPdf: 12 };
// Columnas de «Avisos»
const A = { fecha: 1, email: 2, nombre: 3, id: 4, prenda: 5, talla: 6, estado: 7, avisado: 8 };

/* ------------------------------------------------------------------ */
/* Web: lectura del catálogo                                          */
/* ------------------------------------------------------------------ */

function doGet() {
  avisosDeVezEnCuando_();
  const cfg = leerConfig_();
  return json_({
    ok: true,
    actualizado: new Date().toISOString(),
    umbral: umbral_(cfg),
    envio: envio_(cfg),
    suplementoNoSocios: suplemento_(cfg),
    productos: catalogo_()
  });
}

function doPost(e) {
  let datos;
  try { datos = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'Datos no válidos.' }); }
  if (datos.web) return json_({ ok: true }); // campo trampa para bots
  try {
    if (datos.accion === 'pedido') return json_(registrarPedido_(datos));
    if (datos.accion === 'aviso') return json_(registrarAviso_(datos));
    return json_({ ok: false, error: 'Acción desconocida.' });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'Ha habido un problema al guardar. Inténtalo de nuevo en unos minutos.' });
  }
}

/* ------------------------------------------------------------------ */
/* Pedidos                                                            */
/* ------------------------------------------------------------------ */

function registrarPedido_(d) {
  const nombre = limpiar_(d.nombre, 80), email = limpiar_(d.email, 120).toLowerCase(), telefono = limpiar_(d.telefono, 30);
  if (!nombre) return { ok: false, error: 'Falta tu nombre.' };
  if (!emailValido_(email)) return { ok: false, error: 'El correo no parece válido.' };
  const lineas = Array.isArray(d.lineas) ? d.lineas.slice(0, 40) : [];
  if (!lineas.length) return { ok: false, error: 'El carrito está vacío.' };
  const domicilio = true; // todos los pedidos de la web se envían a domicilio
  const dir = domicilio ? {
    direccion: limpiar_(d.direccion, 140), cp: limpiar_(d.cp, 10), localidad: limpiar_(d.localidad, 60), provincia: limpiar_(d.provincia, 60)
  } : null;
  if (domicilio && (!dir.direccion || !/^\d{5}$/.test(dir.cp) || !dir.localidad || !dir.provincia))
    return { ok: false, error: 'Revisa la dirección de envío: calle y número, código postal de 5 cifras, localidad y provincia.' };
  const direccionTxt = dir ? `${dir.direccion}, ${dir.cp} ${dir.localidad} (${dir.provincia})` : '';

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  const socio = d.socio === true;
  let pedido, total = 0, subtotal = 0, envio = 0, unidades = 0, detalle = [], afectadas = [];
  const cfg = leerConfig_();
  try {
    const hoja = hoja_(HOJA.productos), filas = filasProductos_(hoja);
    // Comprobar stock de todo antes de tocar nada
    const faltan = [];
    lineas.forEach(l => {
      const cant = Math.max(1, Math.floor(Number(l.cantidad) || 0));
      const f = filas.find(r => r.id === String(l.id).trim() && r.talla === String(l.talla).trim() && r.visible);
      if (!f) { faltan.push(`${l.id} talla ${l.talla}`); return; }
      if (f.stock < cant) { faltan.push(`${f.prenda} talla ${f.talla} (quedan ${f.stock})`); return; }
      detalle.push({ fila: f, cantidad: cant, precio: f.precio + (socio ? 0 : suplemento_(cfg)) });
    });
    if (faltan.length) return { ok: false, error: 'Ya no hay stock suficiente de: ' + faltan.join(', ') + '. Actualiza tu carrito.', recargar: true };

    const restar = /^s/i.test(String(cfg['Restar stock al hacer el pedido'] || 'SÍ'));
    detalle.forEach(x => {
      total += x.cantidad * x.precio;
      unidades += x.cantidad;
      if (restar) {
        x.fila.stock -= x.cantidad;
        hoja.getRange(x.fila.n, P.stock).setValue(x.fila.stock);
        afectadas.push(x.fila);
      }
    });

    subtotal = total;
    const tarifa = envio_(cfg);
    envio = domicilio ? (subtotal > tarifa.gratisMasDe ? 0 : tarifa.coste) : 0;
    total = subtotal + envio;

    const num = (Number(cfg['Último número de pedido']) || 0) + 1;
    guardarConfig_('Último número de pedido', num);
    pedido = String(cfg['Prefijo de pedido'] || 'PHY') + '-' + String(num).padStart(4, '0');
    const concepto = (pedido + ' ' + nombre).slice(0, 35);

    anadirPedido_({
      'Fecha': new Date(), 'Pedido': pedido, 'Nombre': nombre, 'Email': email, 'Teléfono': telefono,
      'Prendas': detalle.map(x => `${x.cantidad} × ${x.fila.prenda} (${x.fila.talla})`).join('\n'),
      'Unidades': unidades, 'Total (€)': total, 'Concepto de la transferencia': concepto,
      'Estado': 'Pendiente de pago', 'Notas': '', 'Dirección de envío': direccionTxt, 'Socio': socio ? 'Sí (a comprobar)' : 'No'
    });
    SpreadsheetApp.flush();

    const ent = { domicilio, direccionTxt, subtotal, envio, socio, sup: suplemento_(cfg) };
    correoComprador_(cfg, Object.assign({ pedido, nombre, email, detalle, total, concepto }, ent));
    correoClub_(cfg, Object.assign({ pedido, nombre, email, telefono, detalle, total, concepto }, ent));
    d._concepto = concepto;
  } finally {
    lock.releaseLock();
  }
  revisarStockBajo();
  return { ok: true, pedido, total, subtotal, envio, entrega: domicilio ? 'domicilio' : 'recogida', concepto: d._concepto, email };
}

/* ------------------------------------------------------------------ */
/* Avísame cuando haya reposición                                     */
/* ------------------------------------------------------------------ */

function registrarAviso_(d) {
  const email = limpiar_(d.email, 120).toLowerCase(), nombre = limpiar_(d.nombre, 80);
  if (!emailValido_(email)) return { ok: false, error: 'El correo no parece válido.' };
  const f = filasProductos_(hoja_(HOJA.productos)).find(r => r.id === String(d.id).trim() && r.talla === String(d.talla).trim());
  if (!f) return { ok: false, error: 'No encuentro esa prenda.' };
  const hoja = hoja_(HOJA.avisos);
  const ya = hoja.getDataRange().getValues().slice(1).some(r =>
    String(r[A.email - 1]).toLowerCase() === email && String(r[A.id - 1]) === f.id && String(r[A.talla - 1]) === f.talla && r[A.estado - 1] === 'Pendiente');
  if (!ya) {
    hoja.appendRow([new Date(), email, nombre, f.id, f.prenda, f.talla, 'Pendiente', '']);
    const cfg = leerConfig_();
    enviar_(cfg, email, `Te avisaremos: ${f.prenda} (talla ${f.talla})`,
      plantilla_('Solicitud de aviso recibida', `<p>Hola${nombre ? ' ' + esc_(nombre) : ''}:</p>
        <p>Hemos recibido tu solicitud para que te avisemos cuando vuelva a haber <b>${esc_(f.prenda)}</b> en talla <b>${esc_(f.talla)}</b>.</p>
        <p>Ten en cuenta que las prendas se reponen según las solicitudes recibidas: cuando haya un número de peticiones asumible para gestionar el pedido al fabricante, se llevará a cabo la reposición.</p>
        <p>Te enviaremos un correo en cuanto vuelva a haber stock.</p>`));
  }
  return { ok: true };
}

/** Escribe a quien esperaba una talla que vuelve a tener stock. */
function revisarAvisos() {
  const cfg = leerConfig_();
  const filas = filasProductos_(hoja_(HOJA.productos));
  const hoja = hoja_(HOJA.avisos), datos = hoja.getDataRange().getValues();
  for (let i = 1; i < datos.length; i++) {
    const r = datos[i];
    if (norm_(r[A.estado - 1]) !== 'PENDIENTE' || !r[A.email - 1]) continue;
    const f = filas.find(x => norm_(x.id) === norm_(r[A.id - 1]) && norm_(x.talla) === norm_(r[A.talla - 1]));
    if (!f || !f.visible || f.stock <= 0) continue;
    const web = cfg['Web de la tienda'] ? `<p><a href="${esc_(cfg['Web de la tienda'])}" style="color:#5f8a00;font-weight:700">Ir a la tienda</a></p>` : '';
    enviar_(cfg, r[A.email - 1], `Ya hay ${f.prenda} en talla ${f.talla}`,
      plantilla_(`¡Ha vuelto!`, `<p>Hola${r[A.nombre - 1] ? ' ' + esc_(r[A.nombre - 1]) : ''}:</p>
        <p>Nos pediste que te avisáramos: ya tenemos <b>${esc_(f.prenda)}</b> en talla <b>${esc_(f.talla)}</b>
        (${f.stock} ${f.stock === 1 ? 'unidad' : 'unidades'}).</p>${web}
        <p>Las unidades no se reservan hasta que haces el pedido en la web.</p>`));
    hoja.getRange(i + 1, A.estado).setValue('Avisado');
    hoja.getRange(i + 1, A.avisado).setValue(new Date());
  }
}

/* ------------------------------------------------------------------ */
/* Stock bajo                                                         */
/* ------------------------------------------------------------------ */

/** Avisa al club (una vez) de cada talla que baja del umbral o se agota. */
function revisarStockBajo() {
  const cfg = leerConfig_(), u = umbral_(cfg);
  const hoja = hoja_(HOJA.productos), filas = filasProductos_(hoja);
  const nuevas = [];
  filas.forEach(f => {
    const marcado = f.avisoBajo !== '' && f.avisoBajo !== null;
    if (f.stock < u && !marcado) { nuevas.push(f); hoja.getRange(f.n, P.avisoBajo).setValue(new Date()); }
    if (f.stock >= u && marcado) hoja.getRange(f.n, P.avisoBajo).clearContent();
  });
  if (!nuevas.length) return;
  const filasHtml = nuevas.map(f => `<tr><td style="padding:6px 10px">${esc_(f.prenda)}</td><td style="padding:6px 10px">${esc_(f.talla)}</td>
    <td style="padding:6px 10px;font-weight:700;color:${f.stock ? '#5f8a00' : '#b0204f'}">${f.stock ? 'Quedan ' + f.stock : 'Agotada'}</td></tr>`).join('');
  enviar_(cfg, destinosClub_(cfg), `Stock bajo: ${nuevas.length} ${nuevas.length === 1 ? 'talla' : 'tallas'} con menos de ${u} unidades`,
    plantilla_('Stock bajo', `<p>Estas tallas tienen menos de ${u} unidades:</p>
      <table style="border-collapse:collapse;font-size:15px">${filasHtml}</table>
      <p>Cuando repongas, cambia el número en la columna «Stock» de la pestaña «Productos». La web se actualiza sola.</p>`));
}

/* ------------------------------------------------------------------ */
/* Disparadores                                                       */
/* ------------------------------------------------------------------ */

/** Se ejecuta al editar la hoja (disparador instalable creado por configurar). */
function alEditar(e) {
  const nombreHoja = e && e.range ? e.range.getSheet().getName() : HOJA.productos;
  if (nombreHoja === HOJA.pedidos) { try { cancelacionManual_(e); } catch (err) { console.error('Cancelación: ' + err); } return; }
  if (nombreHoja !== HOJA.productos) return;
  try { revisarStockBajo(); } catch (err) { console.error('Stock bajo: ' + err); }
  try { revisarAvisos(); } catch (err) { console.error('Avisos: ' + err); }
}

/** Menú «Tienda» en la hoja, para lanzar los avisos a mano. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Tienda')
    .addItem('Enviar avisos de reposición ahora', 'revisarTodo')
    .addItem('Cancelar pedidos sin pagar fuera de plazo', 'cancelarCaducados')
    .addItem('Enviar correo de prueba', 'probarCorreo')
    .addItem('Instalar o reparar los disparadores', 'configurar')
    .addToUi();
}

/** Cuando alguien abre la web, revisa avisos como mucho cada 2 minutos (por si falla el disparador). */
function avisosDeVezEnCuando_() {
  try {
    const cache = CacheService.getScriptCache();
    if (cache.get('avisos')) return;
    cache.put('avisos', '1', 120);
    cancelarCaducados();
    revisarAvisos();
  } catch (err) { console.error('Avisos desde la web: ' + err); }
}

/** Revisión periódica por si se cambia el stock sin editar a mano (importaciones, móvil sin conexión…). */
function revisarTodo() {
  try { cancelarCaducados(); } catch (err) { console.error('Caducados: ' + err); }
  alEditar(null);
}

/* ------------------------------------------------------------------ */
/* Pedidos: columnas por su título y cancelaciones                    */
/* ------------------------------------------------------------------ */

const COLS_PEDIDO = ['Fecha', 'Pedido', 'Nombre', 'Email', 'Teléfono', 'Prendas', 'Unidades', 'Total (€)', 'Concepto de la transferencia', 'Estado', 'Notas', 'Dirección de envío', 'Socio'];

/** Columnas de «Pedidos» según el título de la fila 1. Si falta alguna, la añade al final. */
function colsPedidos_(h) {
  let cab = h.getRange(1, 1, 1, Math.max(1, h.getLastColumn())).getValues()[0].map(x => norm_(x));
  const map = {};
  COLS_PEDIDO.forEach(t => {
    let i = cab.indexOf(norm_(t));
    if (i < 0) { i = cab.length; h.getRange(1, i + 1).setValue(t); cab.push(norm_(t)); }
    map[t] = i + 1;
  });
  map._ancho = cab.length;
  return map;
}

function anadirPedido_(datos) {
  const h = hoja_(HOJA.pedidos), c = colsPedidos_(h);
  const fila = new Array(c._ancho).fill('');
  Object.keys(datos).forEach(k => { if (c[k]) fila[c[k] - 1] = datos[k]; });
  h.appendRow(fila);
}

/** Devuelve al stock las prendas de un pedido (lee la columna «Prendas»: «2 × Prenda (Talla)»). */
function devolverStock_(prendasTxt) {
  const hoja = hoja_(HOJA.productos), filas = filasProductos_(hoja), hechas = [];
  String(prendasTxt || '').split('\n').forEach(l => {
    const m = l.trim().match(/^(\d+)\s*[×x]\s*(.+)\s*\(([^()]+)\)$/);
    if (!m) return;
    const f = filas.find(r => norm_(r.prenda) === norm_(m[2]) && norm_(r.talla) === norm_(m[3]));
    if (!f) return;
    f.stock += Number(m[1]);
    hoja.getRange(f.n, P.stock).setValue(f.stock);
    hechas.push(`${m[1]} × ${f.prenda} (${f.talla})`);
  });
  return hechas;
}

/** Cancela los pedidos «Pendiente de pago» con más días que el plazo, devuelve el stock y avisa. */
function cancelarCaducados() {
  const cfg = leerConfig_(), dias = Number(cfg['Plazo de pago (días)']) || 5;
  const h = hoja_(HOJA.pedidos), c = colsPedidos_(h), v = h.getDataRange().getValues();
  const limite = Date.now() - dias * 864e5, canceladas = [];
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    for (let i = 1; i < v.length; i++) {
      const r = v[i], fecha = r[c['Fecha'] - 1];
      if (norm_(r[c['Estado'] - 1]) !== 'PENDIENTE DE PAGO' || !(fecha instanceof Date) || fecha.getTime() > limite) continue;
      const notas = String(r[c['Notas'] - 1] || '');
      const devueltas = /stock devuelto/i.test(notas) ? [] : devolverStock_(r[c['Prendas'] - 1]);
      h.getRange(i + 1, c['Estado']).setValue('Cancelado');
      h.getRange(i + 1, c['Notas']).setValue((notas ? notas + '\n' : '') + `Cancelado automáticamente el ${Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy')}: sin pago en ${dias} días. Stock devuelto.`);
      canceladas.push({ pedido: r[c['Pedido'] - 1], nombre: r[c['Nombre'] - 1], email: r[c['Email'] - 1], prendas: r[c['Prendas'] - 1], total: Number(r[c['Total (€)'] - 1]) || 0, devueltas });
    }
  } finally { lock.releaseLock(); }
  if (!canceladas.length) return;
  canceladas.forEach(p => {
    if (!emailValido_(String(p.email))) return;
    enviar_(cfg, p.email, `Pedido ${p.pedido} cancelado`, plantilla_(`Pedido ${p.pedido} cancelado`, `
      <p>Hola ${esc_(p.nombre)}:</p>
      <p>No hemos recibido el pago de tu pedido <b>${esc_(p.pedido)}</b> en el plazo de ${dias} días, así que lo hemos cancelado y las prendas vuelven a estar disponibles.</p>
      <p>Si ya hiciste la transferencia o se trata de un error, responde a este correo y lo revisamos.</p>`));
  });
  enviar_(cfg, destinosClub_(cfg), `Pedidos cancelados por falta de pago: ${canceladas.length}`, plantilla_('Pedidos cancelados', `
    <p>Estos pedidos llevaban más de ${dias} días pendientes de pago y se han cancelado. Su stock se ha devuelto a la hoja:</p>
    <ul>${canceladas.map(p => `<li><b>${esc_(p.pedido)}</b> · ${esc_(p.nombre)} · ${euros_(p.total)}<br>${esc_(String(p.prendas)).replace(/\n/g, ', ')}</li>`).join('')}</ul>`));
  revisarStockBajo();
  revisarAvisos();
}

/** Si alguien cambia a mano un pedido a «Cancelado», devuelve su stock una sola vez. */
function cancelacionManual_(e) {
  if (!e || !e.range || e.range.getNumRows() !== 1) return;
  const h = e.range.getSheet(), c = colsPedidos_(h), fila = e.range.getRow();
  if (fila < 2 || e.range.getColumn() !== c['Estado'] || norm_(e.value) !== 'CANCELADO') return;
  const notas = String(h.getRange(fila, c['Notas']).getValue() || '');
  if (/stock devuelto/i.test(notas)) return;
  const devueltas = devolverStock_(h.getRange(fila, c['Prendas']).getValue());
  h.getRange(fila, c['Notas']).setValue((notas ? notas + '\n' : '') + `Cancelado a mano el ${Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy')}. Stock devuelto: ${devueltas.join(', ') || 'nada'}.`);
  revisarStockBajo();
  revisarAvisos();
}

/** EJECUTA ESTA FUNCIÓN UNA VEZ después de pegar el código: crea los disparadores y pide permisos. */
function configurar() {
  const ss = SpreadsheetApp.getActive();
  ScriptApp.getProjectTriggers().forEach(t => {
    if (['alEditar', 'revisarTodo'].includes(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('alEditar').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('revisarTodo').timeBased().everyHours(1).create();
  revisarStockBajo();
  SpreadsheetApp.getUi && ss.toast('Listo: disparadores creados.', 'Tienda Physical', 5);
}

/** Prueba de correo: envía un mensaje al club y al tesorero. */
function probarCorreo() {
  const cfg = leerConfig_();
  enviar_(cfg, destinosClub_(cfg), 'Prueba de la tienda Physical', plantilla_('Prueba', '<p>Si lees esto, los correos de la tienda funcionan.</p>'));
}

/* ------------------------------------------------------------------ */
/* Correos                                                            */
/* ------------------------------------------------------------------ */

function correoComprador_(cfg, p) {
  const dias = Number(cfg['Plazo de pago (días)']) || 5;
  const html = plantilla_(`Pedido ${p.pedido}`, `
    <p>Hola ${esc_(p.nombre)}:</p>
    <p>Hemos recibido tu pedido de ropa del club. Te reservamos las prendas durante <b>${dias} días</b>. Si en ese plazo no recibimos el pago, el pedido se cancelará automáticamente.</p>
    ${p.socio ? `<p style="background:#fdecef;border-left:3px solid #9a1f45;padding:10px 14px;color:#9a1f45"><b>Atención:</b> has indicado que eres socio/a del club y te hemos aplicado el precio de socio. Lo comprobaremos: si no eres socio/a, se cancelará el pedido.</p>` : ''}
    ${tablaPedido_(p)}
    ${entregaHtml_(p)}
    <h3 style="margin:24px 0 8px">Cómo pagar</h3>
    <p>Haz una transferencia con estos datos:</p>
    <table style="border-collapse:collapse;font-size:15px">
      <tr><td style="padding:4px 12px 4px 0;color:#666">Titular</td><td><b>${esc_(cfg['Titular de la cuenta'] || '')}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#666">IBAN</td><td><b>${esc_(cfg['IBAN'] || '')}</b></td></tr>
      ${cfg['Banco'] ? `<tr><td style="padding:4px 12px 4px 0;color:#666">Banco</td><td>${esc_(cfg['Banco'])}</td></tr>` : ''}
      <tr><td style="padding:4px 12px 4px 0;color:#666">Importe</td><td><b>${euros_(p.total)}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#666">Concepto</td><td><b style="background:#eef6d6;padding:2px 6px">${esc_(p.concepto)}</b></td></tr>
    </table>
    <p>Escribe el concepto tal cual: así sabemos que el pago es tuyo.</p>
    <p>Cuando hayas hecho la transferencia, responde a este correo con el justificante. ${p.domicilio ? 'Te enviaremos el pedido a la dirección indicada.' : 'Te avisaremos para recoger las prendas.'}</p>`);
  enviar_(cfg, p.email, `Tu pedido ${p.pedido} · ${cfg['Nombre del club'] || 'Physical Trail Run'}`, html);
}

function correoClub_(cfg, p) {
  const html = plantilla_(`Nuevo pedido ${p.pedido}`, `
    <table style="border-collapse:collapse;font-size:15px">
      <tr><td style="padding:4px 12px 4px 0;color:#666">Nombre</td><td><b>${esc_(p.nombre)}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#666">Correo</td><td>${esc_(p.email)}</td></tr>
      ${p.telefono ? `<tr><td style="padding:4px 12px 4px 0;color:#666">Teléfono</td><td>${esc_(p.telefono)}</td></tr>` : ''}
      <tr><td style="padding:4px 12px 4px 0;color:#666">Concepto</td><td><b>${esc_(p.concepto)}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#666">Socio</td><td><b>${p.socio ? 'Sí: compruébalo. Si no lo es, pon el pedido en «Cancelado» y el stock se devuelve solo' : 'No (precio con +' + euros_(p.sup) + ' por prenda)'}</b></td></tr>
      ${p.domicilio ? `<tr><td style="padding:4px 12px 4px 0;color:#666">Dirección</td><td>${esc_(p.direccionTxt)}</td></tr>` : ''}
    </table>
    ${tablaPedido_(p)}
    <p><b>Pendiente de pago.</b> Cuando llegue una transferencia con ese concepto, cambia el estado del pedido a «Pagado» en la pestaña «Pedidos».</p>`);
  enviar_(cfg, destinosClub_(cfg), `Nuevo pedido ${p.pedido} · ${p.nombre} · ${euros_(p.total)}`, html, p.email);
}

function entregaHtml_(p) {
  return p.domicilio
    ? `<p><b>Entrega:</b> envío a domicilio a ${esc_(p.direccionTxt)}.</p>`
    : `<p><b>Entrega:</b> recogida en el club. Te avisaremos cuando esté lista.</p>`;
}

function tablaPedido_(p) {
  const detalle = p.detalle, total = p.total;
  const linea = (txt, val, negrita) => `<tr><td colspan="2" style="padding:${negrita ? 10 : 6}px 10px;${negrita ? 'font-weight:700' : 'color:#555'}">${txt}</td><td style="padding:${negrita ? 10 : 6}px 10px;text-align:right;${negrita ? 'font-weight:700' : 'color:#555'}">${val}</td></tr>`;
  const tarifa = `<tr><td colspan="3" style="padding:6px 10px;color:#555;font-size:13px">${p.socio ? 'Precio de socio' : 'Precio no socio: incluye ' + euros_(p.sup) + ' por prenda'}</td></tr>`;
  const extra = p.domicilio ? linea('Subtotal', euros_(p.subtotal)) + linea('Envío a domicilio', p.envio ? euros_(p.envio) : 'Gratis') : '';
  const filas = detalle.map(x => `<tr>
      <td style="padding:8px 10px;border-bottom:1px solid #e5e5e0">${x.cantidad} × ${esc_(x.fila.prenda)}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #e5e5e0">Talla ${esc_(x.fila.talla)}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #e5e5e0;text-align:right">${euros_(x.cantidad * x.precio)}</td></tr>`).join('');
  return `<table style="border-collapse:collapse;width:100%;max-width:520px;font-size:15px">${filas}
    ${tarifa}${extra}${linea('Total', euros_(total), true)}</table>`;
}

function plantilla_(titulo, cuerpo) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:600px">
    <div style="background:#111;color:#fff;padding:18px 22px;border-bottom:6px solid #95c31a">
      <div style="font-size:13px;letter-spacing:3px;color:#95c31a;font-weight:700">PHYSICAL TRAIL RUN</div>
      <div style="font-size:24px;font-weight:700;margin-top:4px">${titulo}</div></div>
    <div style="padding:18px 22px;font-size:15px;line-height:1.5">${cuerpo}</div></div>`;
}

function enviar_(cfg, para, asunto, html, responderA) {
  if (!para) return;
  MailApp.sendEmail({
    to: para, subject: asunto, htmlBody: html,
    name: String(cfg['Nombre del club'] || 'Physical Trail Run'),
    replyTo: responderA || String(cfg['Email del club'] || '')
  });
}

function destinosClub_(cfg) {
  return [cfg['Email del club'], cfg['Email del tesorero']].map(x => String(x || '').trim()).filter(Boolean).join(',');
}

/* ------------------------------------------------------------------ */
/* Utilidades                                                         */
/* ------------------------------------------------------------------ */

function catalogo_() {
  const filas = filasProductos_(hoja_(HOJA.productos)).filter(f => f.visible);
  const guias = guias_();
  const mapa = new Map();
  filas.forEach(f => {
    if (!mapa.has(f.id)) mapa.set(f.id, { id: f.id, prenda: f.prenda, categoria: f.categoria, precio: f.precio, foto: f.foto, descripcion: f.descripcion, guiaPdf: f.guiaPdf, guia: guias[f.id] || null, tallas: [] });
    const p = mapa.get(f.id);
    ['prenda', 'categoria', 'foto', 'descripcion', 'guiaPdf'].forEach(k => { if (!p[k] && f[k]) p[k] = f[k]; });
    if (!p.precio && f.precio) p.precio = f.precio;
    p.tallas.push({ talla: f.talla, stock: f.stock });
  });
  return Array.from(mapa.values());
}

/** Lee la pestaña «Guía de tallas»: una fila por medida, una columna por talla. */
function guias_() {
  const h = SpreadsheetApp.getActive().getSheetByName(HOJA.guia);
  if (!h) return {};
  const v = h.getDataRange().getValues();
  if (v.length < 2) return {};
  const cab = v[0].map(x => String(x).trim());
  let fin = cab.findIndex((x, i) => i >= 3 && /^nota/i.test(x));
  if (fin < 0) fin = cab.length;
  const tallas = cab.slice(3, fin);
  const out = {};
  for (let i = 1; i < v.length; i++) {
    const r = v[i], id = String(r[0]).trim(), medida = String(r[2]).trim();
    if (!id) continue;
    const g = out[id] || (out[id] = { grupos: [], nota: '' });
    const nota = fin < cab.length ? String(r[fin] || '').trim() : '';
    if (nota && !g.nota) g.nota = nota;
    if (!medida) continue;
    const nombre = String(r[1]).trim();
    let grupo = g.grupos.find(x => x.nombre === nombre);
    if (!grupo) g.grupos.push(grupo = { nombre, tallas: [], medidas: [] });
    const valores = {};
    tallas.forEach((t, k) => { const val = r[3 + k]; if (t && val !== '' && val !== null) { valores[t] = val; if (!grupo.tallas.includes(t)) grupo.tallas.push(t); } });
    grupo.medidas.push({ nombre: medida, valores });
  }
  Object.values(out).forEach(g => g.grupos.forEach(gr => gr.tallas.sort((a, b) => tallas.indexOf(a) - tallas.indexOf(b))));
  return out;
}

function filasProductos_(hoja) {
  const v = hoja.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < v.length; i++) {
    const r = v[i], id = String(r[P.id - 1]).trim();
    if (!id) continue;
    out.push({
      n: i + 1, id,
      prenda: String(r[P.prenda - 1]).trim(),
      categoria: String(r[P.categoria - 1]).trim(),
      precio: Number(r[P.precio - 1]) || 0,
      talla: String(r[P.talla - 1]).trim() || 'Única',
      stock: Math.max(0, Math.floor(Number(r[P.stock - 1]) || 0)),
      foto: fotoUrl_(String(r[P.foto - 1]).trim()),
      descripcion: String(r[P.descripcion - 1]).trim(),
      visible: !/^no$/i.test(String(r[P.visible - 1]).trim()),
      avisoBajo: r[P.avisoBajo - 1],
      guiaPdf: String(r[P.guiaPdf - 1] == null ? '' : r[P.guiaPdf - 1]).trim()
    });
  }
  return out;
}

/** Convierte un enlace de Google Drive en una imagen que la web puede mostrar. */
function fotoUrl_(u) {
  if (!u) return '';
  const m = u.match(/\/d\/([\w-]{20,})/) || u.match(/[?&]id=([\w-]{20,})/);
  return m ? `https://drive.google.com/thumbnail?id=${m[1]}&sz=w1000` : u;
}

function leerConfig_() {
  const o = {};
  hoja_(HOJA.config).getDataRange().getValues().forEach(r => { if (r[0]) o[String(r[0]).trim()] = r[1]; });
  return o;
}

function guardarConfig_(clave, valor) {
  const h = hoja_(HOJA.config), v = h.getDataRange().getValues();
  for (let i = 0; i < v.length; i++) if (String(v[i][0]).trim() === clave) { h.getRange(i + 1, 2).setValue(valor); return; }
  h.appendRow([clave, valor]);
}

function norm_(v) { return String(v == null ? '' : v).trim().toUpperCase(); }
/** Tarifa de envío desde «Config» (5 € y gratis en pedidos de más de 75 € si no se indica otra cosa). */
function suplemento_(cfg) { const v = cfg['Suplemento no socios por prenda (€)']; return (v === '' || v == null || isNaN(Number(v))) ? 5 : Number(v); }
function envio_(cfg) {
  const n = (v, def) => (v === '' || v == null || isNaN(Number(v))) ? def : Number(v);
  return { coste: n(cfg['Coste de envío a domicilio (€)'], 5), gratisMasDe: n(cfg['Envío gratis en pedidos de más de (€)'], 75) };
}
function umbral_(cfg) { return Number(cfg['Umbral de stock bajo']) || 3; }
function hoja_(n) { const h = SpreadsheetApp.getActive().getSheetByName(n); if (!h) throw new Error('Falta la pestaña ' + n); return h; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function limpiar_(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, max); }
function emailValido_(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e); }
function esc_(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function euros_(n) { return (Math.round(n * 100) / 100).toFixed(2).replace('.', ',') + ' €'; }
