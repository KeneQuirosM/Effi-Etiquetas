/* ══ COLA DE ETIQUETAS (la "campanita") ══
 * En el pasillo alguien ve cajas sin etiqueta: en Impresión masiva elige los
 * productos y las copias y pulsa "Enviar a la cola". Si hay una estación de
 * impresión activa (panel > Impresión) los imprime sola; si no, quedan
 * pendientes en la campanita (barra superior) y cualquiera los imprime desde
 * ahí. Lo que se imprime sale de la cola. Las etiquetas pedidas desde Conteos
 * siguen su camino (la estación), pero si nadie las imprime también aparecen
 * aquí. Todo dura 1 hora (lo decide la API).
 *
 * API: GET/POST/DELETE /api/conteos?accion=cola y POST ?accion=cola_impreso,
 * públicos como Conteos (dispositivo vinculado si se exige); con sesión y la
 * pestaña Impresión no hace falta vincular.
 *
 * Usa lo de index.js (API, coordUnlocked, coordToken, puede, getTienda,
 * itemsBulkSeleccionados, formatoBulk, bulkSelectNone, imprimirEtiquetasMasivas,
 * imprimirEtiquetaConteo) y de shared/ (apiRequestJSON, esc, notify, confirmar).
 * index.js llama a imprimirColaEnEstacion() en cada vuelta de la estación.
 */
const COLA_REFRESCO_MS = 30 * 1000;
const COLA_QUIEN_KEY = 'effi_cola_quien_v1';
const COLA_DISPOSITIVO_KEY = 'effi_dispositivo_v1';   // la credencial de shared/dispositivo.js

const cola = {
  pendientes: [], impresas: [],
  desfase: 0,            // reloj del servidor - reloj local (ms)
  error: null,           // texto del último error al consultar
  cargada: false,
  ocupada: false,        // imprimiendo o quitando desde la campanita
  seq: 0,                // descarta respuestas viejas
  personas: null,
};

function colaHeaders() {
  try {
    const c = localStorage.getItem(COLA_DISPOSITIVO_KEY);
    return c ? { 'X-Dispositivo': c } : {};
  } catch (_) { return {}; }
}

// Con sesión se manda el token: si tiene la pestaña Impresión, la API no pide
// dispositivo vinculado y anota su nombre. Un token vencido se ignora en la
// API (cuenta como sin sesión), así que aquí no se renueva.
function colaApi(method, accion, body, signal) {
  const token = coordUnlocked && coordToken ? coordToken : undefined;
  return apiRequestJSON(`${API}/api/conteos?accion=${accion}`, { method, token, body, headers: colaHeaders(), signal });
}

function colaConSesion() {
  return coordUnlocked && puede('tab-impresion');
}

function colaMensajeError(e) {
  if (e?.codigo === 'dispositivo_no_vinculado') {
    return 'Este equipo no está vinculado. Pide al coordinador el QR de Configuración > Dispositivos vinculados.';
  }
  if (!e?.status) return 'Sin conexión con el servidor.';
  return e.message || 'No se pudo consultar la cola.';
}

/* ── Consulta y campanita ── */
async function actualizarCola() {
  const seq = ++cola.seq;
  try {
    const r = await colaApi('GET', 'cola');
    if (seq !== cola.seq) return;
    aplicarCola(r);
  } catch (e) {
    if (seq !== cola.seq) return;
    cola.error = colaMensajeError(e);
    renderCampana();
    renderColaDialogo();
  }
}

function aplicarCola(r) {
  cola.pendientes = r.pendientes || [];
  cola.impresas = r.impresas || [];
  if (r.ahora) cola.desfase = Date.parse(r.ahora) - Date.now();
  cola.error = null;
  cola.cargada = true;
  renderCampana();
  renderColaDialogo();
}

function colaTotalEtiquetas() {
  return cola.pendientes.reduce((n, it) => n + (Number(it.copias) || 1), 0);
}

function renderCampana() {
  const n = colaTotalEtiquetas();
  const texto = n > 99 ? '99+' : String(n);
  const etiqueta = n
    ? `Cola de etiquetas: ${n} etiqueta${n === 1 ? '' : 's'} por imprimir`
    : 'Cola de etiquetas: sin pendientes';
  document.querySelectorAll('[data-cola-abrir]').forEach(b => {
    const num = b.querySelector('.cola-num');
    const antes = Number(b.dataset.colaN || 0);
    if (num) { num.textContent = texto; num.hidden = n === 0; }
    b.setAttribute('aria-label', etiqueta);
    b.title = n ? `${n} por imprimir` : 'Cola de etiquetas';
    b.classList.toggle('cola-hay', n > 0);
    // Un aviso visual corto cuando llega algo nuevo
    if (n > antes) { b.classList.remove('cola-nueva'); void b.offsetWidth; b.classList.add('cola-nueva'); }
    b.dataset.colaN = String(n);
  });
}

function colaHace(iso) {
  const min = Math.max(0, Math.round((Date.now() + cola.desfase - Date.parse(iso)) / 60000));
  return min < 1 ? 'ahora' : `hace ${min} min`;
}

function colaDetalle(it) {
  const partes = [it.tienda_nombre];
  if (it.tipo === 'conteo') {
    partes.push('Conteo');
    if (it.lote) partes.push(`Lote ${it.lote}`);
  } else {
    partes.push(`${Number(it.copias)} copia${Number(it.copias) === 1 ? '' : 's'}`);
    if (it.formato === 'numeracion') partes.push('Numeración');
  }
  if (it.pedido_por) partes.push(it.pedido_por);
  return partes.filter(Boolean).map(esc).join(' · ');
}

function colaFila(it, i, impresa) {
  const nombre = `ID ${esc(it.producto_codigo)} · ${esc(it.producto_nombre || '')}`;
  const cuando = impresa
    ? `impresa ${colaHace(it.impreso_en)}${it.impreso_por ? ' por ' + esc(it.impreso_por) : ''}`
    : colaHace(it.pedido_en);
  const quitar = !impresa && it.tipo === 'cola'
    ? `<button type="button" class="ui-btn ui-btn-ghost ui-btn-icon ui-btn-sm" data-cola-quitar="${i}" aria-label="Quitar de la cola ${esc(it.producto_codigo)}" title="Quitar de la cola"><span data-icono="delete"></span></button>`
    : '';
  const accion = impresa ? 'data-cola-reimprimir' : 'data-cola-imprimir';
  return `
    <div class="cola-item">
      <div class="cola-item-txt">
        <strong>${nombre}</strong>
        <span>${colaDetalle(it)} · ${cuando}</span>
      </div>
      <div class="cola-item-acc">
        ${quitar}
        <button type="button" class="ui-btn ui-btn-secundario ui-btn-sm" ${accion}="${i}" aria-label="${impresa ? 'Reimprimir' : 'Imprimir'} ${esc(it.producto_codigo)}">${impresa ? 'Reimprimir' : 'Imprimir'}</button>
      </div>
    </div>`;
}

function renderColaDialogo() {
  const dlg = document.getElementById('cola-dialogo');
  if (!dlg?.open) return;
  const lista = document.getElementById('cola-lista');
  const nota = document.getElementById('cola-nota');
  const n = colaTotalEtiquetas();
  nota.textContent = cola.error
    || (!cola.cargada ? 'Cargando...'
      : n ? `${n} etiqueta${n === 1 ? '' : 's'} pendiente${n === 1 ? '' : 's'}. Se quitan solas después de 1 hora.` : '');
  nota.classList.toggle('cola-nota-error', !!cola.error);
  lista.innerHTML = cola.pendientes.length
    ? cola.pendientes.map((it, i) => colaFila(it, i, false)).join('')
    : (cola.cargada && !cola.error ? '<p class="cola-vacia">No hay etiquetas por imprimir.</p>' : '');
  const box = document.getElementById('cola-impresas-box');
  box.hidden = !cola.impresas.length;
  document.getElementById('cola-impresas').innerHTML = cola.impresas.map((it, i) => colaFila(it, i, true)).join('');
  const todo = document.getElementById('cola-imprimir-todo');
  todo.disabled = !cola.pendientes.length || cola.ocupada;
  todo.textContent = n ? `Imprimir todo (${n})` : 'Imprimir todo';
  dlg.querySelectorAll('[data-cola-imprimir],[data-cola-quitar]').forEach(b => { b.disabled = cola.ocupada; });
  if (typeof pintarIconosDS === 'function') pintarIconosDS(dlg);
}

function abrirColaDialogo() {
  const dlg = document.getElementById('cola-dialogo');
  if (!dlg || dlg.open) return;
  dlg.showModal();
  renderColaDialogo();
  actualizarCola();
}

/* ── Imprimir ── */
// Etiquetas de la cola con la misma etiqueta de Impresión masiva, en un solo trabajo
function imprimirColaItems(items) {
  const etiquetas = items.flatMap(it => Array(Math.max(1, Number(it.copias) || 1))
    .fill({ id: it.producto_codigo, nombre: it.producto_nombre, tienda: it.tienda_nombre, formato: it.formato }));
  imprimirEtiquetasMasivas(etiquetas);
}

// Reclama cada etiqueta (solo una persona o estación la imprime) y devuelve las reclamadas
async function reclamarCola(items, signal) {
  const ok = [];
  let quien = '';
  try { quien = localStorage.getItem(COLA_QUIEN_KEY) || ''; } catch (_) {}
  for (const it of items) {
    const r = await colaApi('POST', 'cola_impreso', { tipo: it.tipo, id: it.id, quien: quien || undefined }, signal);
    if (r.reclamado) ok.push(it);
  }
  return ok;
}

function imprimirReclamadas(items) {
  const deCola = items.filter(it => it.tipo === 'cola');
  if (deCola.length) imprimirColaItems(deCola);
  items.filter(it => it.tipo === 'conteo').forEach(it => imprimirEtiquetaConteo(it));
}

async function imprimirDesdeCampana(items) {
  if (cola.ocupada || !items.length) return;
  cola.ocupada = true;
  renderColaDialogo();
  try {
    if (logosCargando) await logosCargando;
    const ok = await reclamarCola(items);
    const otras = items.length - ok.length;
    // El diálogo modal taparía la hoja al imprimir
    const dlg = document.getElementById('cola-dialogo');
    const abierto = dlg?.open;
    if (abierto && ok.length) dlg.close();
    imprimirReclamadas(ok);
    if (otras) notify(`${otras === 1 ? 'Una ya la imprimió' : otras + ' ya las imprimió'} otra persona o la estación`, 'info');
    if (abierto && ok.length) abrirColaDialogo();
  } catch (e) {
    notify(colaMensajeError(e), 'error');
  } finally {
    cola.ocupada = false;
    await actualizarCola();
  }
}

async function quitarDeCola(it) {
  if (cola.ocupada) return;
  const ok = await confirmar({ titulo: 'Quitar de la cola',
    mensaje: `¿Quitar ID ${it.producto_codigo} (${it.copias} copia${Number(it.copias) === 1 ? '' : 's'}) de la cola?`,
    aceptar: 'Quitar', peligro: true });
  if (!ok) return;
  cola.ocupada = true;
  try {
    await colaApi('DELETE', 'cola', { id: it.id });
    notify('Quitada de la cola', 'success');
  } catch (e) {
    notify(colaMensajeError(e), 'error');
  } finally {
    cola.ocupada = false;
    await actualizarCola();
  }
}

// La estación (index.js) imprime todo lo pendiente de la cola en un solo
// trabajo. Los conteos no: siguen su camino (por_imprimir). Devuelve lo
// impreso para el registro de la estación.
// recibida: la cola que ya trajo por_imprimir (o { error }); sin ella se pide.
async function imprimirColaEnEstacion(signal, recibida) {
  if (recibida?.error) throw new Error(recibida.error);
  const r = recibida || await colaApi('GET', 'cola', undefined, signal);
  if (recibida) cola.seq++;   // descarta una consulta de la campanita pedida antes
  aplicarCola(r);
  const deCola = cola.pendientes.filter(it => it.tipo === 'cola');
  if (!deCola.length) return [];
  if (logosCargando) await logosCargando;
  const ok = await reclamarCola(deCola, signal);
  if (ok.length) imprimirColaItems(ok);
  actualizarCola();
  return ok;
}

/* ── Enviar desde Impresión masiva ── */
async function personasCola() {
  if (cola.personas) return cola.personas;
  const r = await apiRequestJSON(`${API}/api/conteos?accion=opciones`);
  cola.personas = Array.isArray(r.personas) ? r.personas : [];
  return cola.personas;
}

async function abrirEnvioCola() {
  const tiendaId = document.getElementById('bulk-select-tienda').value;
  const items = itemsBulkSeleccionados();
  if (!tiendaId || !items.length) return notify('Selecciona al menos un producto', 'warn');
  const m = items.reduce((n, it) => n + it.copias, 0);
  const tienda = getTienda(tiendaId)?.nombre || '';
  document.getElementById('cola-envio-resumen').textContent =
    `${items.length} producto${items.length === 1 ? '' : 's'} · ${m} etiqueta${m === 1 ? '' : 's'} ${formatoBulk() === 'numeracion' ? ' de numeración' : ''} de ${tienda}. ` +
    'Si la estación está activa se imprimen solas; si no, quedan en la campanita por 1 hora.';

  const campo = document.getElementById('cola-quien-campo');
  const sel = document.getElementById('cola-quien');
  const conSesion = colaConSesion();
  campo.hidden = conSesion;
  sel.required = !conSesion;
  if (!conSesion) {
    try {
      const personas = await personasCola();
      let guardada = '';
      try { guardada = localStorage.getItem(COLA_QUIEN_KEY) || ''; } catch (_) {}
      sel.innerHTML = '<option value="">-- Selecciona --</option>' +
        personas.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
      if (personas.includes(guardada)) sel.value = guardada;
    } catch (e) {
      return notify('No se pudo cargar la lista de personas. Revisa la conexión.', 'error');
    }
  }
  const dlg = document.getElementById('cola-envio');
  dlg.showModal();
  (conSesion || sel.value ? document.getElementById('cola-envio-ok') : sel).focus();
}

async function enviarACola(ev) {
  ev.preventDefault();
  const sel = document.getElementById('cola-quien');
  const conSesion = colaConSesion();
  if (!conSesion && !sel.value) { sel.focus(); return notify('Elige quién eres', 'warn'); }
  const tiendaId = Number(document.getElementById('bulk-select-tienda').value);
  const items = itemsBulkSeleccionados().map(it => ({ producto_codigo: it.id, copias: it.copias }));
  if (!items.length) return;
  const formato = formatoBulk() === 'numeracion' ? 'numeracion' : undefined;   // sin formato = estándar
  const btn = document.getElementById('cola-envio-ok');
  btn.disabled = true;
  try {
    if (!conSesion) { try { localStorage.setItem(COLA_QUIEN_KEY, sel.value); } catch (_) {} }
    const r = await colaApi('POST', 'cola', { quien: conSesion ? undefined : sel.value, tienda_id: tiendaId, formato, items });
    document.getElementById('cola-envio').close();
    bulkSelectNone();
    notify(`Enviadas a la cola: ${r.etiquetas} etiqueta${r.etiquetas === 1 ? '' : 's'}`, 'success');
    actualizarCola();
  } catch (e) {
    notify(colaMensajeError(e), 'error', 7000);
  } finally {
    btn.disabled = false;
  }
}

/* ── Arranque ── */
(function iniciarCola() {
  document.addEventListener('click', ev => {
    if (ev.target.closest('[data-cola-abrir]')) return abrirColaDialogo();
    if (ev.target.closest('[data-cola-cerrar]')) return document.getElementById('cola-dialogo').close();
    if (ev.target.closest('[data-cola-envio-cancelar]')) return document.getElementById('cola-envio').close();
    if (ev.target.closest('#cola-imprimir-todo')) return imprimirDesdeCampana([...cola.pendientes]);
    const imp = ev.target.closest('[data-cola-imprimir]');
    if (imp) { const it = cola.pendientes[Number(imp.dataset.colaImprimir)]; if (it) imprimirDesdeCampana([it]); return; }
    const re = ev.target.closest('[data-cola-reimprimir]');
    if (re) { const it = cola.impresas[Number(re.dataset.colaReimprimir)]; if (it) imprimirColaItems([it]); return; }
    const q = ev.target.closest('[data-cola-quitar]');
    if (q) { const it = cola.pendientes[Number(q.dataset.colaQuitar)]; if (it) quitarDeCola(it); }
  });
  document.getElementById('cola-envio-form')?.addEventListener('submit', enviarACola);
  // Clic en el fondo del diálogo de la cola: cerrar
  document.getElementById('cola-dialogo')?.addEventListener('click', ev => {
    if (ev.target === ev.currentTarget) ev.currentTarget.close();
  });

  // Consulta cada 30 s mientras la pestaña está visible, y al volver a ella
  setInterval(() => { if (!document.hidden) actualizarCola(); }, COLA_REFRESCO_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) actualizarCola(); });
  actualizarCola();
})();

window.abrirEnvioCola = abrirEnvioCola;
window.imprimirColaEnEstacion = imprimirColaEnEstacion;
window.imprimirColaItems = imprimirColaItems;
