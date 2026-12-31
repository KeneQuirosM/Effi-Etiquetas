/* Vista "conteos": el código del módulo corre dentro de montar(entorno) para
 * poder abrirse en el shell de la SPA (con document, window y temporizadores
 * acotados a su vista) y también como página independiente, igual que antes.
 * El cuerpo de la función es el código original del módulo. */
(function () {
function montar(entorno) {
const { document, window, setInterval, clearInterval, setTimeout, clearTimeout, location, history } = entorno;
const apiRequestJSON = entorno.apiRequestJSON || globalThis.apiRequestJSON;
// ───────────────────────────── código del módulo ─────────────────────────────
/* ── CONTEOS ─────────────────────────────────────────────
 * Pantalla pública (sin sesión de coordinador) para registrar desde el
 * celular cada conteo de mercancía que antes se mandaba a mano por
 * WhatsApp. Se guarda en BD vía POST /api/conteos (con foto comprimida
 * en el navegador) y el coordinador lo consulta en la pestaña "Conteos"
 * del panel de index.html.
 *
 * WhatsApp: no hay envío automático (una cuenta que manda mensajes por
 * API/bots sin la plataforma oficial de Meta puede ser bloqueada por
 * spam). En su lugar, tras guardar se ofrece "Compartir en WhatsApp",
 * que abre el menú de compartir del celular con la foto y el texto; la
 * persona elige el chat y lo envía ella misma, como hasta ahora.
 */

const FOTO_MAX_LADO = 1600;      // px del lado mayor tras comprimir
const FOTO_CALIDAD = 0.8;

let tiendas = [];                 // [{id, nombre, inventario:[{id, producto}]}]
let fotoBlob = null;              // JPEG comprimido listo para subir/compartir
let fotoURL = null;               // object URL de la vista previa
let ultimoMensaje = '';
let ultimaFoto = null;            // File para compartir del último conteo guardado
let guardando = false;

const $ = id => document.getElementById(id);

/* ── PREFERENCIAS (tienda y nombre recordados en este celular) ── */
function leerPrefs() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.CONTEOS_PREFS)) || {}; }
  catch (_) { return {}; }
}
function guardarPrefs(p) {
  try { localStorage.setItem(STORAGE_KEYS.CONTEOS_PREFS, JSON.stringify(p)); } catch (_) {}
}

/* ── BORRADOR ──
 * En celulares con poca memoria, Android cierra el navegador al abrir la
 * cámara y al volver la página se recarga vacía. El formulario se guarda
 * en cada cambio y se restaura al cargar; se borra al guardar el conteo.
 * La foto no se puede recuperar (el archivo se pierde con la pestaña).
 */
const CAMPOS_BORRADOR = ['f-tienda', 'f-contado', 'f-mesa', 'f-inicio', 'f-cierre', 'f-codigo', 'f-cantidad', 'f-cajas',
  'f-ancho', 'f-largo', 'f-alto', 'f-lote', 'f-venc'];

function guardarBorrador() {
  const b = {};
  CAMPOS_BORRADOR.forEach(id => { if ($(id).value) b[id] = $(id).value; });
  CASILLAS_SIN.forEach(([casilla]) => { if ($(casilla).checked) b[casilla] = true; });
  try { localStorage.setItem(STORAGE_KEYS.CONTEOS_BORRADOR, JSON.stringify(b)); } catch (_) {}
}

function leerBorrador() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.CONTEOS_BORRADOR)) || {}; }
  catch (_) { return {}; }
}

function borrarBorrador() {
  try { localStorage.removeItem(STORAGE_KEYS.CONTEOS_BORRADOR); } catch (_) {}
}

// true si había algo del artículo (no solo tienda/nombre, que se recuerdan siempre)
function restaurarBorrador() {
  const b = leerBorrador();
  CAMPOS_BORRADOR.forEach(id => { if (b[id] && id !== 'f-tienda') $(id).value = b[id]; });
  CASILLAS_SIN.forEach(([casilla]) => { $(casilla).checked = !!b[casilla]; });
  aplicarCasillasSin();
  return ['f-codigo', 'f-cantidad', 'f-cajas', 'f-ancho', 'f-largo', 'f-alto', 'f-lote', 'f-venc', 'f-sin-lote', 'f-sin-venc'].some(id => b[id]);
}

/* ── PERSONAS Y MESAS ──
 * Vienen de la API (se editan en Panel de coordinador > Configuración >
 * Conteos), así no quedan fijas en el HTML. Al llegar se repone lo que ya
 * estaba elegido: el borrador o lo recordado del último conteo; un nombre
 * escrito antes a mano (p. ej. "kene quirós") se empareja con la lista.
 */
async function cargarOpciones() {
  const selPersona = $('f-contado'), selMesa = $('f-mesa');
  try {
    const { personas, mesas } = await conReintentos(() => apiRequestJSON('/api/conteos?accion=opciones'));
    selPersona.innerHTML = '<option value="">-- Selecciona --</option>' +
      personas.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    selMesa.innerHTML = '<option value="">--</option>' +
      Array.from({ length: mesas }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
    const borrador = leerBorrador(), prefs = leerPrefs();
    const persona = borrador['f-contado'] || prefs.contadoPor;
    const coincide = personas.find(n => normalizar(n) === normalizar(persona));
    if (coincide) selPersona.value = coincide;
    const mesa = Number(borrador['f-mesa'] || prefs.mesa);
    if (Number.isInteger(mesa) && mesa >= 1 && mesa <= mesas) selMesa.value = String(mesa);
  } catch (e) {
    selPersona.innerHTML = '<option value="">No se pudo cargar la lista</option>';
    selMesa.innerHTML = '<option value="">--</option>';
    notify(mensajeErrorCarga(e, 'la lista de personas y mesas'), 'error', 0, { texto: 'Reintentar', alHacer: cargarOpciones });
  }
}

/* ── TIENDAS Y PRODUCTOS ── */
async function cargarTiendas() {
  const sel = $('f-tienda');
  try {
    const data = await conReintentos(() => apiRequestJSON('/api/tiendas'));
    tiendas = data.tiendas || [];
    sel.innerHTML = '<option value="">-- Selecciona --</option>' +
      tiendas.map(t => `<option value="${esc(t.id)}">${esc(t.nombre)}</option>`).join('');
    const tiendaId = leerBorrador()['f-tienda'] || leerPrefs().tiendaId;
    if (tiendaId && tiendas.some(t => String(t.id) === String(tiendaId))) {
      sel.value = String(tiendaId);
    }
    actualizarProductos();
  } catch (e) {
    sel.innerHTML = '<option value="">No se pudieron cargar las tiendas</option>';
    notify(mensajeErrorCarga(e, 'las tiendas'), 'error', 0, { texto: 'Reintentar', alHacer: cargarTiendas });
  }
}

function tiendaActual() {
  return tiendas.find(t => String(t.id) === $('f-tienda').value) || null;
}

function actualizarProductos() {
  renderBusqueda();
  const t = tiendaActual();
  $('dl-productos').innerHTML = (t?.inventario || [])
    .map(p => `<option value="${esc(p.id)}">${esc(p.producto)}</option>`).join('');
  actualizarNombreProducto();
}

function productoPorCodigo(codigo) {
  const t = tiendaActual();
  if (!t || !codigo) return null;
  return t.inventario.find(p => String(p.id).toLowerCase() === codigo.toLowerCase()) || null;
}

function actualizarNombreProducto() {
  const codigo = $('f-codigo').value.trim();
  const hint = $('f-codigo-nombre');
  const p = productoPorCodigo(codigo);
  hint.classList.toggle('ok', !!p);
  if (p) hint.textContent = p.producto;
  else if (codigo && tiendaActual()) hint.textContent = 'ID no encontrado en el catálogo de esta tienda (se guarda igual)';
  else hint.textContent = '';
}

/* ── BUSCAR PRODUCTO POR NOMBRE ──
 * Para quien no sabe el ID: filtra el catálogo de la tienda elegida (ya
 * descargado con /api/tiendas) sin distinguir mayúsculas ni tildes. Cada
 * palabra escrita debe aparecer en el nombre o el ID, en cualquier orden.
 * Al tocar un resultado se llena el ID.
 */
const MAX_RESULTADOS = 15;

function normalizar(s) {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

function buscarProductos(texto) {
  const t = tiendaActual();
  const palabras = normalizar(texto).split(/\s+/).filter(Boolean);
  if (!t || !palabras.length) return [];
  const encontrados = [];
  for (const p of t.inventario) {
    const nombre = normalizar(p.producto);
    const id = normalizar(p.id);
    if (palabras.every(w => nombre.includes(w) || id.includes(w))) {
      // Primero los que empiezan con lo escrito, luego el resto
      encontrados.push({ p, rango: nombre.startsWith(palabras[0]) || id === palabras[0] ? 0 : 1 });
    }
  }
  encontrados.sort((a, b) => a.rango - b.rango || String(a.p.producto).localeCompare(String(b.p.producto), 'es'));
  return encontrados.map(e => e.p);
}

function renderBusqueda() {
  const caja = $('buscar-resultados');
  const texto = $('f-buscar').value;
  if (!normalizar(texto)) { caja.hidden = true; caja.innerHTML = ''; return; }
  caja.hidden = false;
  if (!tiendaActual()) {
    caja.innerHTML = '<div class="buscar-vacio">Elige primero la tienda.</div>';
    return;
  }
  const res = buscarProductos(texto);
  if (!res.length) {
    caja.innerHTML = '<div class="buscar-vacio">Sin resultados en el catálogo de esta tienda.</div>';
    return;
  }
  caja.innerHTML = res.slice(0, MAX_RESULTADOS).map(p => `
    <button type="button" class="buscar-item" data-id="${esc(p.id)}">
      <span class="buscar-id">${esc(p.id)}</span>
      <span class="buscar-nombre">${esc(p.producto)}</span>
    </button>`).join('') +
    (res.length > MAX_RESULTADOS
      ? `<div class="buscar-vacio">${res.length - MAX_RESULTADOS} más: escribe más palabras para afinar.</div>`
      : '');
}

function elegirProducto(id) {
  $('f-codigo').value = id;
  limpiarBusqueda();
  // Dispara lo mismo que escribir el ID: nombre en verde, hora de inicio, borrador
  $('f-codigo').dispatchEvent(new Event('input', { bubbles: true }));
  $('f-codigo').closest('.field').scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function limpiarBusqueda() {
  $('f-buscar').value = '';
  renderBusqueda();
}

/* ── FOTO ── */
function cargarImagen(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('No se pudo leer la imagen')); };
    img.src = url;
  });
}

// Reduce la foto de la cámara (varios MB) a un JPEG liviano. Los
// navegadores actuales ya aplican la orientación EXIF al dibujar.
async function comprimirFoto(file) {
  const img = await cargarImagen(file);
  const escala = Math.min(1, FOTO_MAX_LADO / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * escala);
  const h = Math.round(img.naturalHeight * escala);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(img, 0, 0, w, h);
  return new Promise((resolve, reject) =>
    canvas.toBlob(b => b ? resolve(b) : reject(new Error('No se pudo comprimir la foto')), 'image/jpeg', FOTO_CALIDAD));
}

function blobADataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function onFotoSeleccionada(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';             // permite volver a elegir la misma foto
  if (!file) return;
  if (!file.type.startsWith('image/')) return notify('El archivo no es una imagen', 'warn');
  try {
    fotoBlob = await comprimirFoto(file);
    if (fotoURL) URL.revokeObjectURL(fotoURL);
    fotoURL = URL.createObjectURL(fotoBlob);
    $('foto-img').src = fotoURL;
    $('foto-vacia').hidden = true;
    $('foto-lista').hidden = false;
  } catch (err) {
    notify(err.message || 'No se pudo procesar la foto', 'error');
  }
}

function quitarFoto() {
  fotoBlob = null;
  if (fotoURL) URL.revokeObjectURL(fotoURL);
  fotoURL = null;
  $('foto-img').removeAttribute('src');
  $('foto-lista').hidden = true;
  $('foto-vacia').hidden = false;
}

/* ── HORAS DE INICIO Y CIERRE ── */
function horaActual() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function ponerHoraActual(id) {
  $(id).value = horaActual();
  $(id).closest('.field').classList.remove('invalid');
  guardarBorrador();
}

// Minutos entre inicio y cierre; si el cierre es menor, cruzó la medianoche
function duracionMin(inicio, cierre) {
  if (!inicio || !cierre) return null;
  const min = h => { const [a, b] = h.split(':').map(Number); return a * 60 + b; };
  return (min(cierre) - min(inicio) + 1440) % 1440;
}

function fmtDuracion(m) {
  if (m === null) return '';
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

// Casillas "no tiene número de lote" / "no tiene fecha de vencimiento":
// deshabilitan y limpian su campo
const CASILLAS_SIN = [['f-sin-lote', 'f-lote'], ['f-sin-venc', 'f-venc']];

function aplicarCasillasSin() {
  CASILLAS_SIN.forEach(([casilla, campo]) => {
    const sin = $(casilla).checked;
    $(campo).disabled = sin;
    if (sin) {
      $(campo).value = '';
      $(campo).closest('.field').classList.remove('invalid');
    }
  });
}

/* ── VALIDACIÓN ── */
function marcar(id, invalido) {
  $(id).closest('.field').classList.toggle('invalid', invalido);
  return invalido;
}

function leerFormulario() {
  const num = id => $(id).value.trim();
  const datos = {
    tienda_id: $('f-tienda').value,
    contado_por: $('f-contado').value.trim(),
    mesa: $('f-mesa').value,
    producto_codigo: $('f-codigo').value.trim(),
    cantidad: num('f-cantidad'),
    cajas: num('f-cajas'),
    ancho_cm: num('f-ancho'),
    largo_cm: num('f-largo'),
    alto_cm: num('f-alto'),
    lote: $('f-sin-lote').checked ? '' : $('f-lote').value.trim(),
    sin_lote: $('f-sin-lote').checked,
    vencimiento: $('f-sin-venc').checked ? '' : $('f-venc').value,
    sin_vencimiento: $('f-sin-venc').checked,
    hora_inicio: $('f-inicio').value,
    hora_cierre: $('f-cierre').value,
    imprimir: $('f-imprimir').checked
  };

  const esEntero = v => v !== '' && Number.isInteger(Number(v)) && Number(v) >= 0;
  const esMedida = v => v === '' || (Number.isFinite(Number(v)) && Number(v) >= 0);
  const errores = [
    marcar('f-tienda', !datos.tienda_id) && 'Selecciona la tienda',
    marcar('f-contado', !datos.contado_por) && 'Indica quién contó',
    marcar('f-mesa', !datos.mesa) && 'Selecciona la mesa',
    marcar('f-codigo', !datos.producto_codigo) && 'Indica el ID del artículo',
    marcar('f-cantidad', !esEntero(datos.cantidad)) && 'La cantidad debe ser un número entero',
    marcar('f-cajas', !esEntero(datos.cajas) || Number(datos.cajas) < 1) && 'Las cajas deben ser al menos 1',
    marcar('f-ancho', !esMedida(datos.ancho_cm)) && 'Ancho inválido',
    marcar('f-largo', !esMedida(datos.largo_cm)) && 'Largo inválido',
    marcar('f-alto', !esMedida(datos.alto_cm)) && 'Alto inválido',
    marcar('f-lote', !datos.lote && !datos.sin_lote) && 'Indica el número de lote o marca "no tiene número de lote"',
    marcar('f-venc', !datos.vencimiento && !datos.sin_vencimiento) && 'Indica la fecha de vencimiento o marca "no tiene fecha de vencimiento"'
  ].filter(Boolean);

  return { datos, errores };
}

/* ── AVISOS DE SENTIDO COMÚN ──
 * Datos válidos pero raros: no bloquean, piden confirmar. Los umbrales se
 * ajustan acá si la operación lo necesita.
 */
const AVISO_CANTIDAD = 5000;      // unidades en un solo conteo
const AVISO_CAJAS = 200;
const AVISO_MEDIDA_CM = 250;      // una medida mayor suele ser un error de tipeo (1500 en vez de 15.0)
const AVISO_VENC_ANIOS = 10;      // vencimiento más lejano que esto

function avisosSentidoComun(d) {
  const avisos = [];
  const cant = Number(d.cantidad), cajas = Number(d.cajas);
  if (d.vencimiento) {
    const hoy = fechaLocalISO();
    const limite = `${Number(hoy.slice(0, 4)) + AVISO_VENC_ANIOS}${hoy.slice(4)}`;
    if (d.vencimiento < hoy) avisos.push({ campo: 'f-venc', texto: `La fecha de vencimiento (${fechaCorta(d.vencimiento)}) ya pasó: el producto está vencido.` });
    else if (d.vencimiento > limite) avisos.push({ campo: 'f-venc', texto: `La fecha de vencimiento (${fechaCorta(d.vencimiento)}) es a más de ${AVISO_VENC_ANIOS} años.` });
  }
  if (cant === 0) avisos.push({ campo: 'f-cantidad', texto: 'La cantidad es 0.' });
  else if (cant > AVISO_CANTIDAD) avisos.push({ campo: 'f-cantidad', texto: `La cantidad es muy alta: ${cant.toLocaleString('es-CR')} unidades.` });
  if (cajas > AVISO_CAJAS) avisos.push({ campo: 'f-cajas', texto: `Son muchas cajas: ${cajas.toLocaleString('es-CR')}.` });
  if (cant > 0 && cajas > cant) avisos.push({ campo: 'f-cantidad', texto: `Hay más cajas (${cajas}) que unidades (${cant}). ¿Están invertidas?` });
  [['f-ancho', 'ancho', d.ancho_cm], ['f-largo', 'largo', d.largo_cm], ['f-alto', 'alto', d.alto_cm]].forEach(([campo, nombre, v]) => {
    if (v !== '' && Number(v) > AVISO_MEDIDA_CM) avisos.push({ campo, texto: `El ${nombre} es ${Number(v).toLocaleString('es-CR')} cm (más de ${(AVISO_MEDIDA_CM / 100).toLocaleString('es-CR')} m).` });
  });
  return avisos;
}

// Muestra los avisos; resuelve true si eligen guardar igual
function confirmarAvisos(avisos) {
  const dlg = $('dlg-avisos');
  if (!dlg || typeof dlg.showModal !== 'function') {
    return Promise.resolve(window.confirm(avisos.map(a => '- ' + a.texto).join('\n') + '\n\n¿Guardar igual?'));
  }
  $('dlg-avisos-lista').innerHTML = avisos.map(a => `<li>${esc(a.texto)}</li>`).join('');
  return new Promise(resolve => {
    const cerrar = valor => { dlg.close(); resolve(valor); };
    $('dlg-guardar').onclick = () => cerrar(true);
    $('dlg-revisar').onclick = () => cerrar(false);
    dlg.oncancel = e => { e.preventDefault(); cerrar(false); };   // tecla atrás / Escape = revisar
    dlg.showModal();
    subirAvisosSobreDialogo();
    $('dlg-revisar').focus();
  });
}

/* ── MENSAJE PARA WHATSAPP ── */
function fechaCorta(iso) {
  if (!iso) return 'N/A';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function armarMensaje(d, tiendaNombre, productoNombre) {
  const medidas = [d.ancho_cm, d.largo_cm, d.alto_cm].some(v => v !== '')
    ? `${d.ancho_cm || '-'} x ${d.largo_cm || '-'} x ${d.alto_cm || '-'} cm (ancho x largo x alto)`
    : 'N/A';
  const dur = duracionMin(d.hora_inicio, d.hora_cierre);
  const horario = d.hora_inicio || d.hora_cierre
    ? `${d.hora_inicio || '-'} a ${d.hora_cierre || '-'}${dur !== null ? ` (${fmtDuracion(dur)})` : ''}`
    : 'N/A';
  return [
    `*Ingresa mercancía de:* ${tiendaNombre}`,
    `*Contado por:* ${d.contado_por}`,
    `*Mesa:* ${d.mesa}`,
    `*Horario del conteo:* ${horario}`,
    `*Artículo:* ID ${d.producto_codigo}${productoNombre ? ' - ' + productoNombre : ''}`,
    `*Unidades contadas:* ${Number(d.cantidad).toLocaleString('es-CR')}`,
    `*Cajas:* ${d.cajas !== '' ? d.cajas : 'N/A'}`,
    `*Medidas:* ${medidas}`,
    `*Lote:* ${d.lote || 'N/A'}`,
    `*Vencimiento:* ${fechaCorta(d.vencimiento)}`
  ].join('\n');
}

/* ── GUARDAR ── */
async function guardarConteo(e) {
  e.preventDefault();
  if (guardando) return;

  const { datos, errores } = leerFormulario();
  if (errores.length) {
    notify(errores[0], 'warn');
    const primero = document.querySelector('.field.invalid input, .field.invalid select');
    if (primero) primero.focus();
    return;
  }
  const avisos = avisosSentidoComun(datos);
  if (avisos.length) {
    guardando = true;   // evita un segundo envío mientras el diálogo está abierto
    const seguir = await confirmarAvisos(avisos);
    guardando = false;
    if (!seguir) {
      const campo = $(avisos[0].campo);
      campo.focus();
      campo.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
  }
  if (!datos.hora_cierre) {
    datos.hora_cierre = horaActual();
    $('f-cierre').value = datos.hora_cierre;
  }

  const btn = $('btn-guardar');
  guardando = true;
  btn.disabled = true;
  btn.textContent = 'Guardando...';

  try {
    const body = { ...datos, tienda_id: Number(datos.tienda_id), mesa: Number(datos.mesa) };
    if (fotoBlob) body.foto = await blobADataURL(fotoBlob);

    const res = await apiRequestJSON('/api/conteos', { method: 'POST', body, headers: headersDispositivo() });

    guardarPrefs({ tiendaId: datos.tienda_id, contadoPor: datos.contado_por, mesa: datos.mesa, imprimir: datos.imprimir });
    borrarBorrador();

    const tienda = tiendaActual();
    const nombreProd = res.conteo?.producto_nombre || productoPorCodigo(datos.producto_codigo)?.producto || '';
    ultimoMensaje = armarMensaje(datos, tienda ? tienda.nombre : '', nombreProd);
    ultimaFoto = fotoBlob
      ? new File([fotoBlob], `conteo-${datos.producto_codigo.replace(/[^\w-]+/g, '_')}.jpg`, { type: 'image/jpeg' })
      : null;

    $('ok-msg').textContent = ultimoMensaje;
    const fotoGuardada = ultimaFoto && !res.aviso_foto;
    $('ok-sub').textContent = `Registro #${res.conteo?.id ?? ''}${fotoGuardada ? ' · con foto' : ' · sin foto'}${datos.imprimir ? ' · etiqueta enviada a imprimir' : ''}`;
    // La foto no se subió pero el conteo sí: avisar (sigue disponible para WhatsApp)
    if (res.aviso_foto) notify(res.aviso_foto, 'warn', 12000);
    $('error-guardar').hidden = true;
    $('form-conteo').hidden = true;
    $('vista-ok').hidden = false;
    window.scrollTo(0, 0);
  } catch (err) {
    manejarNoVinculado(err);
    const motivo = err.message && err.message !== 'Error'
      ? err.message
      : err.status ? `el servidor no respondió bien (código ${err.status})` : 'sin conexión';
    notify(`No se pudo guardar el conteo: ${motivo}`, 'error');
    // Respaldo: ofrecer compartirlo por WhatsApp sin guardar (botón = toque
    // directo, así el menú de compartir no queda bloqueado en iPhone)
    $('error-guardar-txt').textContent = `(${motivo})`;
    $('error-guardar').hidden = false;
    $('error-guardar').scrollIntoView({ block: 'center', behavior: 'smooth' });
  } finally {
    guardando = false;
    btn.disabled = false;
    btn.textContent = 'Guardar conteo';
  }
}

/* ── COMPARTIR SIN GUARDAR ──
 * Si el servidor falla, el conteo se puede mandar igual por WhatsApp con
 * la foto, avisando en el mensaje que no quedó en el sistema.
 */
function compartirSinGuardar() {
  const { datos } = leerFormulario();
  const tienda = tiendaActual();
  const nombreProd = productoPorCodigo(datos.producto_codigo)?.producto || '';
  ultimoMensaje = armarMensaje(datos, tienda ? tienda.nombre : '', nombreProd) +
    '\n\n*Nota:* no se pudo guardar en el sistema; registrarlo cuando vuelva a funcionar.';
  ultimaFoto = fotoBlob
    ? new File([fotoBlob], `conteo-${String(datos.producto_codigo).replace(/[^\w-]+/g, '_')}.jpg`, { type: 'image/jpeg' })
    : null;
  compartirWhatsApp();
}

/* ── COMPARTIR ── */
// Copia síncrona (textarea + execCommand): a diferencia de
// navigator.clipboard, no hace esperar al toque del botón, así el menú de
// compartir que se abre justo después sigue contando como acción del usuario.
function copiarSincrono(texto) {
  const ta = document.createElement('textarea');
  ta.value = texto;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, texto.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (_) {}
  ta.remove();
  return ok;
}

async function copiarMensaje() {
  let ok = false;
  try { await navigator.clipboard.writeText(ultimoMensaje); ok = true; }
  catch (_) { ok = copiarSincrono(ultimoMensaje); }
  notify(ok ? 'Mensaje copiado' : 'No se pudo copiar el mensaje', ok ? 'success' : 'error');
}

// Con foto: menú nativo de compartir (en el celular aparece WhatsApp) con
// la imagen y el texto como pie. Algunos teléfonos (iPhone) descartan el
// texto al compartir imágenes, por eso también se copia para pegarlo.
// Sin soporte para compartir archivos: abre WhatsApp solo con el texto.
//
// Importante: nada de await antes de navigator.share/window.open. iOS solo
// los permite dentro del toque del botón; una espera previa (p. ej. copiar
// con navigator.clipboard) hacía que se bloquearan sin aviso.
function compartirWhatsApp() {
  if (ultimaFoto && navigator.canShare && navigator.canShare({ files: [ultimaFoto] })) {
    const copiado = copiarSincrono(ultimoMensaje);
    navigator.share({ files: [ultimaFoto], text: ultimoMensaje }).catch(err => {
      if (err.name === 'AbortError') return;   // la persona cerró el menú
      notify(copiado
        ? 'No se pudo abrir el menú de compartir. El mensaje quedó copiado: abre WhatsApp y pégalo.'
        : 'No se pudo abrir el menú de compartir. Usa "Copiar mensaje" y pégalo en WhatsApp.', 'warn');
    });
    return;
  }
  const url = 'https://wa.me/?text=' + encodeURIComponent(ultimoMensaje);
  const win = window.open(url, '_blank', 'noopener');
  if (!win) window.location.href = url;   // ventana bloqueada: abrir en la misma pestaña
  if (ultimaFoto) notify('WhatsApp se abre solo con el texto; adjunta la foto manualmente.', 'info');
}

/* ── NUEVO CONTEO ── */
// Conserva tienda y "contado por" (lo normal es contar varios artículos
// seguidos de la misma tienda); limpia todo lo demás.
function nuevoConteo() {
  ['f-codigo', 'f-cantidad', 'f-cajas', 'f-ancho', 'f-largo', 'f-alto', 'f-lote', 'f-venc', 'f-inicio', 'f-cierre']
    .forEach(id => { $(id).value = ''; });
  CASILLAS_SIN.forEach(([casilla]) => { $(casilla).checked = false; });
  $('error-guardar').hidden = true;
  aplicarCasillasSin();
  document.querySelectorAll('.field.invalid').forEach(f => f.classList.remove('invalid'));
  quitarFoto();
  limpiarBusqueda();
  actualizarNombreProducto();
  ultimaFoto = null;
  guardarBorrador();
  $('vista-ok').hidden = true;
  $('form-conteo').hidden = false;
  window.scrollTo(0, 0);
  $('f-codigo').focus();
}

/* ── INICIO ── */
(function init() {
  const prefs = leerPrefs();
  $('f-imprimir').checked = prefs.imprimir !== false;   // marcada por defecto

  $('f-tienda').addEventListener('change', actualizarProductos);
  $('f-codigo').addEventListener('input', actualizarNombreProducto);
  $('f-buscar').addEventListener('input', renderBusqueda);
  // Enter en el buscador no debe enviar el formulario: elige el primer resultado
  $('f-buscar').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const primero = $('buscar-resultados').querySelector('.buscar-item');
    if (primero) elegirProducto(primero.dataset.id);
  });
  $('buscar-resultados').addEventListener('click', e => {
    const item = e.target.closest('.buscar-item');
    if (item) elegirProducto(item.dataset.id);
  });
  $('f-foto').addEventListener('change', onFotoSeleccionada);
  CASILLAS_SIN.forEach(([casilla]) => $(casilla).addEventListener('change', () => { aplicarCasillasSin(); guardarBorrador(); }));
  $('f-foto-galeria').addEventListener('change', onFotoSeleccionada);
  $('form-conteo').addEventListener('submit', guardarConteo);
  globalThis.sincronizarInvalidos?.($('form-conteo'));
  $('form-conteo').addEventListener('input', e => {
    const f = e.target.closest('.field.invalid');
    if (f) f.classList.remove('invalid');
    // El inicio se marca con lo primero que se escribe del artículo
    if (!$('f-inicio').value && !['f-inicio', 'f-cierre', 'f-tienda', 'f-contado', 'f-mesa', 'f-imprimir', 'f-buscar', 'f-sin-venc', 'f-sin-lote'].includes(e.target.id)) {
      $('f-inicio').value = horaActual();
    }
    guardarBorrador();
  });
  // select y date disparan "change" (no siempre "input")
  $('form-conteo').addEventListener('change', guardarBorrador);

  if (restaurarBorrador()) {
    notify('Se recuperó el conteo que estabas llenando. Si habías tomado una foto, vuelve a agregarla.', 'info', 7000);
  }
  actualizarNombreProducto();

  cargarTiendas();
  cargarOpciones();
  revisarDispositivo();   // canjea el QR de vinculación si viene en la URL
})();

// ─────────────────────────────────────────────────────────────────────────────
return { compartirSinGuardar, compartirWhatsApp, copiarMensaje, nuevoConteo, ponerHoraActual, quitarFoto };   // funciones que usan los onclick del HTML
}
(globalThis.EffiVistas = globalThis.EffiVistas || {})['conteos'] = montar;
// Página independiente (/conteos/...): arranca sola con el documento real
if (!globalThis.__EFFI_SHELL__) {
  conectarAcciones(document, montar({ document, window, setInterval, clearInterval, setTimeout, clearTimeout, location, history }), goBackToApp);
}
})();
