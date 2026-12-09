/* ══ SALIDAS POR ID Y TIENDA (pestaña "Salidas" del panel de coordinador) ══
 * Cuántas unidades salen de cada ID por tienda, según los cortes guardados en
 * Mercado y alistamiento. GET /api/mercado?accion=salidas&desde&hasta
 * (permiso 'tab-salidas') llama a mercado_salidas (supabase/mercado.sql), que
 * agrega en la base y cuenta cada guía UNA sola vez: si salió en varios
 * cortes, cuenta en el primero y las repeticiones vienen aparte.
 *
 * Usa lo de index.js (apiFetch, puede, notify, cargarExcelJS) y de
 * shared/dom-utils.js (esc, fechaLocalISO). index.js llama a abrirSalidas()
 * al abrir la pestaña y a limpiarSalidas() al cerrar sesión o perder el permiso.
 */
let slDatos = null;              // respuesta procesada (null = sin consultar)
let slTienda = '';               // filtro de tienda ('' = todas)
let slVistaActual = 'tienda';    // 'tienda' (agrupado) | 'ranking'
let slOrden = { col: 'unidades', dir: -1 };
let slLimite = 300;
let slBusqueda = '';
let slAbiertos = new Set();      // filas con el detalle abierto
let slSeq = 0;                   // descarta respuestas viejas
let slCargadoEn = 0;
let slExportando = false;

const SL_PASO = 300;
const SL_REFRESCO_MS = 2 * 60 * 1000;
const SL_SEP = '\u0001';
const SL_NUM = new Intl.NumberFormat('es-CR', { maximumFractionDigits: 2 });
const SL_PCT = new Intl.NumberFormat('es-CR', { maximumFractionDigits: 1 });
const SL_FMT_DIA = new Intl.DateTimeFormat('es-CR', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const SL_FMT_LARGA = new Intl.DateTimeFormat('es-CR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const SL_FMT_MES = new Intl.DateTimeFormat('es-CR', { timeZone: 'UTC', month: 'short' });

const slUTC = f => new Date(f + 'T12:00:00Z');
const slSumar = (f, n) => { const d = slUTC(f); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const slMayus = s => s.charAt(0).toUpperCase() + s.slice(1);
const slDia = f => slMayus(SL_FMT_DIA.format(slUTC(f)).replace(/\./g, ''));
const slLarga = f => slMayus(SL_FMT_LARGA.format(slUTC(f)));
const slN = n => SL_NUM.format(n || 0);
const slNorm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
// Promedios: enteros desde 10, un decimal por debajo
const slProm = v => SL_NUM.format(v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);
const slPlural = (n, uno, varios) => `${slN(n)} ${n === 1 ? uno : varios}`;
const $sl = id => document.getElementById(id);

// Nombre corto de la tienda (alias de Mercado) si lo tiene
function slNombreTienda(inv) {
  const a = slDatos?.alias?.[inv];
  return a && a !== inv ? a : inv;
}

/* ── Rangos ── */
function slPreset(p) {
  const hoy = fechaLocalISO();
  let desde = hoy, hasta = hoy;
  if (p === 'ayer') desde = hasta = slSumar(hoy, -1);
  else if (p === 'semana') desde = slSumar(hoy, -6);
  else if (p === '30') desde = slSumar(hoy, -29);
  else if (p === 'mes') desde = hoy.slice(0, 8) + '01';
  else if (p === 'anterior') {
    const ini = slUTC(hoy.slice(0, 8) + '01'); ini.setUTCMonth(ini.getUTCMonth() - 1);
    desde = ini.toISOString().slice(0, 10);
    hasta = slSumar(hoy.slice(0, 8) + '01', -1);
  }
  $sl('sl-desde').value = desde;
  $sl('sl-hasta').value = hasta;
  slMarcarPreset(p);
  cargarSalidas();
}
function slMarcarPreset(p) {
  document.querySelectorAll('.sl-presets [data-preset]').forEach(b => b.classList.toggle('active', b.dataset.preset === p));
}

function abrirSalidas() {
  if (!slDatos) slPreset('hoy');
  else if (Date.now() - slCargadoEn > SL_REFRESCO_MS) cargarSalidas({ silencioso: true });
}

function limpiarSalidas() {
  slSeq++;
  slDatos = null;
  slTienda = '';
  slAbiertos = new Set();
  if (!$sl('tab-salidas')) return;
  $sl('sl-tienda').replaceChildren(new Option('Todas', ''));
  for (const id of ['sl-kpis', 'sl-dias', 'sl-tiendas', 'sl-tabla', 'sl-mas', 'sl-rep-tabla']) $sl(id).replaceChildren();
  ['sl-graficos', 'sl-ids-wrap', 'sl-rep', 'sl-aviso-rep'].forEach(id => { $sl(id).hidden = true; });
  slEstadoVacio('Elige un rango y consulta.');
}

function slEstadoVacio(texto, conAtajos = false) {
  const el = $sl('sl-vacio');
  el.hidden = !texto;
  if (!texto) return;
  el.innerHTML = `<p>${esc(texto)}</p>` + (conAtajos ? `
    <div class="sl-vacio-acc">
      <button type="button" class="btn-action btn-ghost" onclick="slPreset('ayer')">Ver ayer</button>
      <button type="button" class="btn-action btn-ghost" onclick="slPreset('semana')">Últimos 7 días</button>
    </div>` : '');
}

/* ── Consulta ── */
async function cargarSalidas({ silencioso = false } = {}) {
  const desde = $sl('sl-desde').value;
  const hasta = $sl('sl-hasta').value;
  if (!desde || !hasta || desde > hasta) { if (!silencioso) notify('Revisa el rango de fechas', 'warn'); return; }
  const seq = ++slSeq;
  if (!silencioso) {
    $sl('tab-salidas').classList.add('sl-cargando');
    if (!slDatos) slEstadoVacio('Cargando...');
  }
  try {
    const r = await apiFetch('GET', `/api/mercado?accion=salidas&desde=${desde}&hasta=${hasta}`);
    if (seq !== slSeq) return;
    const mismoRango = slDatos && slDatos.desde === desde && slDatos.hasta === hasta;
    slDatos = slProcesar(r, desde, hasta);
    slCargadoEn = Date.now();
    if (!mismoRango) { slAbiertos = new Set(); slLimite = SL_PASO; }
    slLlenarTiendas();
    renderSalidas();
  } catch (e) {
    if (seq !== slSeq || e?.name === 'AbortError') return;
    if (silencioso) return;
    slDatos = null;
    ['sl-graficos', 'sl-ids-wrap', 'sl-rep', 'sl-aviso-rep'].forEach(id => { $sl(id).hidden = true; });
    $sl('sl-kpis').replaceChildren();
    slEstadoVacio(e.message || 'No se pudieron cargar las salidas');
  } finally {
    if (seq === slSeq) $sl('tab-salidas').classList.remove('sl-cargando');
  }
}

// Respuesta compacta de la base → estructuras para dibujar
function slProcesar(r, desde, hasta) {
  const dias = [];
  for (let f = desde; f <= hasta && dias.length < 400; f = slSumar(f, 1)) dias.push(f);
  const idx = new Map(dias.map((f, i) => [f, i]));
  const n = dias.length;

  const articulos = new Map();     // inventario␁id → {...}
  for (const [fecha, inv, id, desc, unidades, guias] of r.articulos || []) {
    const k = inv + SL_SEP + id;
    let a = articulos.get(k);
    if (!a) {
      a = { clave: k, inventario: inv, id, descripcion: desc || '', unidades: 0, guias: 0, porDia: new Array(n).fill(0), _f: '' };
      articulos.set(k, a);
    }
    const u = Number(unidades) || 0;
    a.unidades += u;
    a.guias += Number(guias) || 0;    // cada guía cuenta en un solo día: se puede sumar
    const i = idx.get(fecha);
    if (i !== undefined) a.porDia[i] += u;
    if (fecha >= a._f && desc) { a.descripcion = desc; a._f = fecha; }   // la descripción más reciente
  }
  articulos.forEach(a => { a.dias = a.porDia.filter(v => v > 0).length; delete a._f; });

  const tiendas = new Map();       // inventario → { unidades, guias, porDia, porDiaGuias }
  for (const [fecha, inv, unidades, guias] of r.tiendas || []) {
    let t = tiendas.get(inv);
    if (!t) { t = { inventario: inv, unidades: 0, guias: 0, ids: 0, porDia: new Array(n).fill(0), porDiaGuias: new Array(n).fill(0) }; tiendas.set(inv, t); }
    const i = idx.get(fecha);
    t.unidades += Number(unidades) || 0;
    t.guias += Number(guias) || 0;
    if (i !== undefined) { t.porDia[i] += Number(unidades) || 0; t.porDiaGuias[i] += Number(guias) || 0; }
  }
  articulos.forEach(a => { const t = tiendas.get(a.inventario); if (t) t.ids++; });

  const porDia = new Array(n).fill(0), porDiaGuias = new Array(n).fill(0), cortesDia = new Array(n).fill(0);
  for (const [fecha, unidades, guias] of r.dias || []) {
    const i = idx.get(fecha);
    if (i !== undefined) { porDia[i] = Number(unidades) || 0; porDiaGuias[i] = Number(guias) || 0; }
  }
  const cortes = r.cortes || [];
  cortes.forEach(c => { const i = idx.get(c.fecha); if (i !== undefined) cortesDia[i]++; });

  // Para "también sale en otra tienda"
  const porId = new Map();
  articulos.forEach(a => { (porId.get(a.id) || porId.set(a.id, []).get(a.id)).push(a); });

  return {
    desde, hasta, dias, articulos: [...articulos.values()], tiendas, porId, porDia, porDiaGuias, cortesDia, cortes,
    repetidas: r.repetidas || [], repetidasTotal: Number(r.repetidas_total) || 0,
    repetidasUnidades: Number(r.repetidas_unidades) || 0, alias: r.alias || {}
  };
}

function slLlenarTiendas() {
  const sel = $sl('sl-tienda');
  const lista = [...slDatos.tiendas.keys()].sort((a, b) => slNombreTienda(a).localeCompare(slNombreTienda(b), 'es'));
  if (slTienda && !slDatos.tiendas.has(slTienda)) slTienda = '';
  sel.replaceChildren(new Option('Todas', ''), ...lista.map(t => new Option(slNombreTienda(t), t)));
  sel.value = slTienda;
}

function slFiltrarTienda(inv) {
  slTienda = inv || '';
  slLimite = SL_PASO;
  $sl('sl-tienda').value = slTienda;
  renderSalidas();
}

function slVista(v) {
  slVistaActual = v;
  slLimite = SL_PASO;
  document.querySelectorAll('#sl-ids-wrap [data-vista]').forEach(b => {
    b.classList.toggle('active', b.dataset.vista === v);
    b.setAttribute('aria-pressed', String(b.dataset.vista === v));
  });
  renderSalidasTabla();
}

/* ── Dibujo ── */
// Serie diaria del alcance (todas las tiendas o la elegida)
function slSerie() {
  const d = slDatos;
  if (!slTienda) return { unidades: d.porDia, guias: d.porDiaGuias };
  const t = d.tiendas.get(slTienda);
  return t ? { unidades: t.porDia, guias: t.porDiaGuias } : { unidades: d.porDia.map(() => 0), guias: d.porDia.map(() => 0) };
}

function renderSalidas() {
  if (!slDatos) return;
  const d = slDatos;
  const hayDatos = d.articulos.length > 0;
  const serie = slSerie();
  const unidades = serie.unidades.reduce((s, v) => s + v, 0);
  const guias = serie.guias.reduce((s, v) => s + v, 0);
  const arts = slTienda ? d.articulos.filter(a => a.inventario === slTienda) : d.articulos;
  const ids = new Set(arts.map(a => a.id)).size;
  const diasConCorte = d.cortesDia.filter(c => c > 0).length;

  ['sl-graficos', 'sl-ids-wrap'].forEach(id => { $sl(id).hidden = !hayDatos; });
  if (!hayDatos) {
    $sl('sl-kpis').innerHTML = '';
    const rango = d.desde === d.hasta ? `el ${slLarga(d.desde).toLowerCase()}` : 'ese rango';
    slEstadoVacio(d.cortes.length
      ? `Los cortes de ${rango} no tienen salidas nuevas: todas sus guías ya habían salido antes.`
      : `No hay cortes guardados para ${rango}.`, d.desde === d.hasta);
  } else {
    slEstadoVacio('');
    const kpis = [
      [slN(unidades), 'unidades'],
      [slN(guias), guias === 1 ? 'guía' : 'guías'],
      [slN(ids), ids === 1 ? 'ID distinto' : 'IDs distintos'],
      slTienda ? null : [slN(d.tiendas.size), d.tiendas.size === 1 ? 'tienda' : 'tiendas'],
      [slN(d.cortes.length), d.cortes.length === 1 ? 'corte' : 'cortes'],
      d.dias.length > 1 && diasConCorte ? [slProm(unidades / diasConCorte), 'unidades por día con corte'] : null,
      guias ? [slProm(unidades / guias), 'unidades por guía'] : null
    ].filter(Boolean);
    $sl('sl-kpis').innerHTML = (slTienda
      ? `<div class="sl-kpi-filtro"><span>Tienda</span><strong title="${esc(slTienda)}">${esc(slNombreTienda(slTienda))}</strong>
           <button type="button" class="sl-quitar" onclick="slFiltrarTienda('')" aria-label="Quitar el filtro de tienda">✕</button></div>`
      : '') +
      kpis.map(([v, l]) => `<div class="sl-kpi"><strong>${esc(v)}</strong><span>${esc(l)}</span></div>`).join('');
  }

  slRenderAvisoRepetidas();
  if (hayDatos) {
    slRenderDias(serie);
    slRenderTiendas();
    renderSalidasTabla();
  }
  slRenderRepetidas();
}

function slRepetidasVisibles() {
  const r = slDatos.repetidas;
  return slTienda ? r.filter(x => x.inventario === slTienda) : r;
}

function slRenderAvisoRepetidas() {
  const el = $sl('sl-aviso-rep');
  const lista = slRepetidasVisibles();
  // Sin filtro se usan los totales del servidor (la lista llega recortada a 2000)
  const n = slTienda ? lista.length : slDatos.repetidasTotal;
  const u = slTienda ? lista.reduce((s, x) => s + Number(x.unidades || 0), 0) : slDatos.repetidasUnidades;
  el.hidden = !n;
  if (!n) return;
  el.innerHTML = `<span><b>${esc(slPlural(n, 'guía repetida', 'guías repetidas'))}</b> en otro corte no se ${n === 1 ? 'contó' : 'contaron'} otra vez (${esc(slPlural(u, 'unidad', 'unidades'))}).</span>
    <button type="button" class="sl-link" onclick="slVerRepetidas()">Ver cuáles</button>`;
}

function slVerRepetidas() {
  const det = $sl('sl-rep');
  det.open = true;
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Barras por día: altura = unidades; línea punteada = promedio de los días con corte
function slRenderDias(serie) {
  const d = slDatos;
  const n = d.dias.length;
  const wrap = $sl('sl-dias');
  const nota = $sl('sl-dias-nota');
  $sl('sl-dias-tit').textContent = n === 1 ? 'Resumen del día' : 'Unidades por día';
  if (n === 1) {
    // Un solo día: en vez de una barra, los cortes del día
    const cortes = d.cortes.map(c => c.horario ? esc(c.horario) : `#${esc(c.id)}`);
    nota.textContent = slLarga(d.dias[0]);
    wrap.innerHTML = `<div class="sl-dia-unico">
      <strong>${esc(slN(serie.unidades[0]))}</strong><span>unidades en ${esc(slPlural(serie.guias[0], 'guía', 'guías'))}</span>
      <p>${d.cortes.length ? `Cortes: ${cortes.join(', ')}` : 'Sin cortes'}</p></div>`;
    return;
  }
  const max = Math.max(...serie.unidades, 0);
  const tope = slTopeEje(max);
  const conCorte = d.cortesDia.map((c, i) => c > 0 || serie.unidades[i] > 0);
  const nCon = conCorte.filter(Boolean).length;
  const prom = nCon ? serie.unidades.reduce((s, v) => s + v, 0) / nCon : 0;
  const iMax = serie.unidades.indexOf(max);
  nota.textContent = max ? `Máximo ${slN(max)} el ${slDia(d.dias[iMax]).toLowerCase()}` : '';
  // Una etiqueta cada ~44 px de ancho disponible
  const caben = Math.max(2, Math.floor((wrap.clientWidth || 600) / 44));
  const paso = n <= caben ? 1 : [2, 3, 7, 14, 28].find(p => n / p <= caben) || 28;
  const hoy = fechaLocalISO();

  const cols = d.dias.map((f, i) => {
    const v = serie.unidades[i];
    const h = tope ? (v / tope) * 100 : 0;
    const cls = !conCorte[i] ? 'sl-col sl-col-sin' : 'sl-col';
    const futuro = f > hoy;
    return `<div class="${cls}${futuro ? ' sl-col-futuro' : ''}" data-i="${i}">
      <span class="sl-barra" style="height:${v ? Math.max(h, 1.5) : 0}%"></span></div>`;
  }).join('');
  const etiquetas = d.dias.map((f, i) => {
    const dt = slUTC(f);
    const inicioMes = i > 0 && dt.getUTCDate() === 1;
    const antesDeMes = paso > 1 && d.dias.slice(i + 1, i + paso).some(x => x.endsWith('-01'));
    const mostrar = paso === 1 || inicioMes || (i % paso === 0 && !antesDeMes);
    if (!mostrar) return '<span></span>';
    const txt = n <= 7 ? slDia(f).replace(/ [^ ]+$/, '') : (inicioMes || i === 0 ? `${dt.getUTCDate()} ${SL_FMT_MES.format(dt).replace('.', '')}` : String(dt.getUTCDate()));
    return `<span>${esc(txt)}</span>`;
  }).join('');

  const resumen = `Unidades por día del ${slLarga(d.desde)} al ${slLarga(d.hasta)}. Total ${slN(serie.unidades.reduce((s, v) => s + v, 0))}; máximo ${slN(max)}; promedio ${slN(Math.round(prom))} por día con corte.`;
  wrap.innerHTML = `
    <div class="sl-graf" role="img" aria-label="${esc(resumen)}">
      <div class="sl-eje" aria-hidden="true"><span>${esc(slN(tope))}</span><span>${esc(slN(tope / 2))}</span><span>0</span></div>
      <div class="sl-plot">
        <div class="sl-barras" style="--n:${n}">${cols}</div>
        ${prom && tope ? `<div class="sl-prom" style="bottom:${(prom / tope) * 100}%"><span>Prom. ${esc(slN(Math.round(prom)))}</span></div>` : ''}
      </div>
      <div></div>
      <div class="sl-x" style="--n:${n}" aria-hidden="true">${etiquetas}</div>
    </div>`;
}

// Tope "redondo" del eje para que las marcas sean legibles (1, 2, 2.5, 5 × 10^k)
function slTopeEje(max) {
  if (!(max > 0)) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(max)));
  for (const m of [1, 2, 2.5, 5, 10]) if (max <= m * p) return m * p;
  return 10 * p;
}

// Ayuda flotante de las barras (ratón y toque)
function slMostrarTip(col) {
  const tip = $sl('sl-tip');
  if (!col || !slDatos) { tip.hidden = true; return; }
  const i = Number(col.dataset.i);
  const serie = slSerie();
  const f = slDatos.dias[i];
  const c = slDatos.cortesDia[i];
  tip.innerHTML = `<b>${esc(slLarga(f))}</b>` + (c || serie.unidades[i]
    ? `<span>${esc(slPlural(serie.unidades[i], 'unidad', 'unidades'))}</span><span>${esc(slPlural(serie.guias[i], 'guía', 'guías'))} · ${esc(slPlural(c, 'corte', 'cortes'))}</span>`
    : '<span>Sin cortes</span>');
  tip.hidden = false;
  const caja = $sl('sl-dias-wrap').getBoundingClientRect();
  const r = col.getBoundingClientRect();
  const ancho = tip.offsetWidth;
  let x = r.left + r.width / 2 - caja.left - ancho / 2;
  x = Math.max(4, Math.min(x, caja.width - ancho - 4));
  const barra = col.querySelector('.sl-barra').getBoundingClientRect();
  tip.style.left = `${x}px`;
  tip.style.top = `${Math.max(4, Math.min(barra.top, r.bottom - 8) - caja.top - tip.offsetHeight - 8)}px`;
  document.querySelectorAll('#sl-dias .sl-col.sl-hover').forEach(el => el.classList.remove('sl-hover'));
  col.classList.add('sl-hover');
}

function slRenderTiendas() {
  const d = slDatos;
  const lista = [...d.tiendas.values()].sort((a, b) => b.unidades - a.unidades || a.inventario.localeCompare(b.inventario, 'es'));
  const total = lista.reduce((s, t) => s + t.unidades, 0);
  const max = lista[0]?.unidades || 0;
  $sl('sl-tiendas').innerHTML = lista.map(t => {
    const pct = total ? (t.unidades / total) * 100 : 0;
    const activa = slTienda === t.inventario;
    const nombre = slNombreTienda(t.inventario);
    return `<button type="button" class="sl-tienda${activa ? ' activa' : ''}${slTienda && !activa ? ' atenuada' : ''}"
        data-tienda="${esc(t.inventario)}" aria-pressed="${activa}" title="${esc(t.inventario)}">
      <span class="sl-tienda-nom">${esc(nombre)}</span>
      <span class="sl-tienda-val"><b>${esc(slN(t.unidades))}</b> <small>${esc(SL_PCT.format(pct))}%</small></span>
      <span class="sl-tienda-barra" aria-hidden="true"><span style="width:${max ? (t.unidades / max) * 100 : 0}%"></span></span>
      <span class="sl-tienda-sub">${esc(slPlural(t.guias, 'guía', 'guías'))} · ${esc(slPlural(t.ids, 'ID', 'IDs'))}</span>
    </button>`;
  }).join('');
}

// Días del rango con al menos un corte (los domingos sin corte no cuentan)
function slDiasConCorte() {
  return slDatos.cortesDia.filter(c => c > 0).length || slDatos.dias.length;
}

/* ── Tabla por ID ── */
const SL_COLS = {
  id:          { titulo: 'ID', valor: a => a.id, texto: true },
  descripcion: { titulo: 'Descripción', valor: a => a.descripcion, texto: true },
  inventario:  { titulo: 'Tienda', valor: a => slNombreTienda(a.inventario), texto: true },
  unidades:    { titulo: 'Unidades', valor: a => a.unidades },
  guias:       { titulo: 'Guías', valor: a => a.guias },
  dias:        { titulo: 'Días con salida', valor: a => a.dias }
};

function slComparar(a, b) {
  const c = SL_COLS[slOrden.col] || SL_COLS.unidades;
  const va = c.valor(a), vb = c.valor(b);
  const r = c.texto ? String(va).localeCompare(String(vb), 'es', { numeric: true }) : va - vb;
  return r * slOrden.dir || b.unidades - a.unidades || a.id.localeCompare(b.id, 'es', { numeric: true });
}

function slFiltrados() {
  const q = slNorm(slBusqueda);
  return slDatos.articulos.filter(a =>
    (!slTienda || a.inventario === slTienda) &&
    (!q || slNorm(a.id).includes(q) || slNorm(a.descripcion).includes(q)));
}

function slOrdenar(col) {
  if (slOrden.col === col) slOrden.dir = -slOrden.dir;
  else slOrden = { col, dir: SL_COLS[col].texto ? 1 : -1 };
  renderSalidasTabla();
}

function slSparkline(vals) {
  const n = vals.length;
  if (n < 2) return '';
  const max = Math.max(...vals);
  const W = 96, H = 26, P = 3;
  const x = i => P + (i * (W - 2 * P)) / (n - 1);
  const y = v => H - P - (max ? (v / max) * (H - 2 * P) : 0);
  const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const iMax = vals.indexOf(max);
  return `<svg class="sl-spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true" focusable="false">
    <line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" class="sl-spark-base"/>
    <polyline points="${pts}" class="sl-spark-linea"/>
    <circle cx="${x(iMax).toFixed(1)}" cy="${y(max).toFixed(1)}" r="2.5" class="sl-spark-pico"/></svg>`;
}

function renderSalidasTabla() {
  if (!slDatos) return;
  const ranking = slVistaActual === 'ranking';
  const filas = slFiltrados().sort(slComparar);
  const conTendencia = slDatos.dias.length > 1;
  const cols = ['id', 'descripcion', ...(ranking && !slTienda ? ['inventario'] : []), 'unidades', 'pct', 'guias', 'dias', ...(conTendencia ? ['tendencia'] : [])];
  const nCols = cols.length;

  const th = c => {
    if (c === 'pct') return `<th scope="col" class="sl-num">${ranking ? '% del total' : '% de la tienda'}</th>`;
    if (c === 'tendencia') return '<th scope="col" class="sl-tend">Tendencia</th>';
    const activo = slOrden.col === c;
    const orden = activo ? (slOrden.dir > 0 ? 'ascending' : 'descending') : 'none';
    const num = !SL_COLS[c].texto;
    return `<th scope="col" class="${num ? 'sl-num' : ''}${c === 'descripcion' ? ' sl-desc' : ''}" aria-sort="${orden}">
      <button type="button" class="sl-orden${activo ? ' activo' : ''}" data-orden="${c}">${esc(SL_COLS[c].titulo)}<span class="sl-flecha" aria-hidden="true">${activo ? (slOrden.dir > 0 ? '▲' : '▼') : ''}</span></button></th>`;
  };

  // Totales para los porcentajes y la barra de cada fila
  const totalTienda = new Map();
  slDatos.tiendas.forEach(t => totalTienda.set(t.inventario, t.unidades));
  const totalAlcance = slTienda ? (totalTienda.get(slTienda) || 0) : [...totalTienda.values()].reduce((s, v) => s + v, 0);
  const maxFila = filas.reduce((m, a) => Math.max(m, a.unidades), 0);
  const diasCorte = slDiasConCorte();

  const filaHTML = a => {
    const base = ranking ? totalAlcance : totalTienda.get(a.inventario) || 0;
    const pct = base ? (a.unidades / base) * 100 : 0;
    const abierta = slAbiertos.has(a.clave);
    const detalleId = `sl-det-${slHash(a.clave)}`;
    const celdas = cols.map(c => {
      switch (c) {
        case 'id': return `<td class="sl-id"><button type="button" class="sl-expandir" data-clave="${esc(a.clave)}" aria-expanded="${abierta}" aria-controls="${detalleId}" title="Ver detalle por día">
            <span class="sl-chev" aria-hidden="true"></span>${esc(a.id || '(sin ID)')}</button></td>`;
        case 'descripcion': return `<td class="sl-desc" title="${esc(a.descripcion)}">${esc(a.descripcion)}</td>`;
        case 'inventario': return `<td class="sl-tienda-celda" title="${esc(a.inventario)}">${esc(slNombreTienda(a.inventario))}</td>`;
        case 'unidades': return `<td class="sl-num sl-unid"><span class="sl-unid-barra" style="--w:${maxFila ? (a.unidades / maxFila) * 100 : 0}%"></span><b>${esc(slN(a.unidades))}</b></td>`;
        case 'pct': return `<td class="sl-num sl-sec">${esc(SL_PCT.format(pct))}%</td>`;
        case 'guias': return `<td class="sl-num">${esc(slN(a.guias))}</td>`;
        case 'dias': return `<td class="sl-num sl-sec" title="Días con salida de los ${diasCorte} días con corte">${a.dias}/${diasCorte}</td>`;
        case 'tendencia': return `<td class="sl-tend">${slSparkline(a.porDia)}</td>`;
        default: return '<td></td>';
      }
    }).join('');
    return `<tr class="sl-fila${abierta ? ' abierta' : ''}">${celdas}</tr>` +
      (abierta ? `<tr class="sl-det-fila" id="${detalleId}"><td colspan="${nCols}">${slDetalleHTML(a)}</td></tr>` : '');
  };

  let html = `<thead><tr>${cols.map(th).join('')}</tr></thead>`;
  let mostradas = 0;
  if (!filas.length) {
    html += `<tbody><tr><td colspan="${nCols}" class="sl-sin">${slBusqueda ? 'Ningún ID coincide con la búsqueda' : 'Sin salidas'}</td></tr></tbody>`;
  } else if (ranking) {
    const vis = filas.slice(0, slLimite);
    mostradas = vis.length;
    html += `<tbody>${vis.map(filaHTML).join('')}</tbody>`;
  } else {
    // Agrupado por tienda (tiendas de más a menos unidades)
    const grupos = new Map();
    filas.forEach(a => { (grupos.get(a.inventario) || grupos.set(a.inventario, []).get(a.inventario)).push(a); });
    const orden = [...grupos.keys()].sort((x, y) => (totalTienda.get(y) || 0) - (totalTienda.get(x) || 0));
    for (const inv of orden) {
      if (mostradas >= slLimite) break;
      const lista = grupos.get(inv);
      const t = slDatos.tiendas.get(inv);
      const vis = lista.slice(0, slLimite - mostradas);
      mostradas += vis.length;
      html += `<tbody class="sl-grupo">
        <tr class="sl-grupo-cab"><th scope="rowgroup" colspan="${nCols}">
          <span class="sl-grupo-nom" title="${esc(inv)}">${esc(slNombreTienda(inv))}</span>
          <span class="sl-grupo-tot">${esc(slPlural(t?.unidades || 0, 'unidad', 'unidades'))} · ${esc(slPlural(t?.guias || 0, 'guía', 'guías'))} · ${esc(slPlural(lista.length, 'ID', 'IDs'))}${slBusqueda ? ' que coinciden' : ''}</span>
        </th></tr>
        ${vis.map(filaHTML).join('')}
      </tbody>`;
    }
  }
  $sl('sl-tabla').innerHTML = html;
  $sl('sl-ids-tit').textContent = `Unidades por ID${filas.length ? ` (${slN(filas.length)})` : ''}`;
  const resto = filas.length - mostradas;
  $sl('sl-mas').innerHTML = resto > 0
    ? `<button type="button" class="btn-action btn-ghost" onclick="slMostrarMas()">Mostrar ${slN(Math.min(resto, SL_PASO))} más (quedan ${slN(resto)})</button>`
    : '';
}

function slMostrarMas() { slLimite += SL_PASO; renderSalidasTabla(); }

// Identificador estable para aria-controls (la clave tiene caracteres libres)
function slHash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// Detalle de un ID: barras por día, máximo, promedio y otras tiendas con el mismo ID
function slDetalleHTML(a) {
  const d = slDatos;
  const n = d.dias.length;
  const max = Math.max(...a.porDia);
  const iMax = a.porDia.indexOf(max);
  const otras = (d.porId.get(a.id) || []).filter(x => x !== a).sort((x, y) => y.unidades - x.unidades);
  const datos = [
    ['Unidades', slN(a.unidades)],
    ['Guías', slN(a.guias)],
    ['Unidades por guía', a.guias ? slProm(a.unidades / a.guias) : '—'],
    n > 1 ? ['Días con salida', `${a.dias} de ${slDiasConCorte()} con corte`] : null,
    n > 1 && a.dias ? ['Promedio en esos días', slProm(a.unidades / a.dias)] : null,
    n > 1 && max ? ['Día más alto', `${slN(max)} · ${slDia(d.dias[iMax])}`] : null
  ].filter(Boolean);
  let barras = '';
  if (n > 1 && n <= 62) {
    barras = `<div class="sl-mini" style="--n:${n}" role="img" aria-label="${esc(`Unidades por día de ${a.id}`)}">` +
      a.porDia.map((v, i) => `<span class="sl-mini-col" title="${esc(`${slLarga(d.dias[i])}: ${slPlural(v, 'unidad', 'unidades')}`)}">
        <span class="sl-mini-barra" style="height:${max ? Math.max((v / max) * 100, v ? 4 : 0) : 0}%"></span>
        ${n <= 14 ? `<small>${slUTC(d.dias[i]).getUTCDate()}</small>` : ''}</span>`).join('') + '</div>';
  }
  return `<div class="sl-det">
    <dl class="sl-det-datos">${datos.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    ${barras}
    ${otras.length ? `<p class="sl-det-otras">El mismo ID también sale en: ${otras.map(o =>
      `<button type="button" class="sl-link" data-tienda="${esc(o.inventario)}">${esc(slNombreTienda(o.inventario))}</button> (${esc(slN(o.unidades))})`).join(', ')}</p>` : ''}
  </div>`;
}

/* ── Guías repetidas ── */
function slRenderRepetidas() {
  const det = $sl('sl-rep');
  const lista = slRepetidasVisibles();
  det.hidden = !lista.length;
  if (!lista.length) { $sl('sl-rep-tabla').replaceChildren(); return; }
  const recortada = !slTienda && slDatos.repetidasTotal > lista.length;
  $sl('sl-rep-tit').textContent = `Guías repetidas que no se contaron otra vez (${slN(slTienda ? lista.length : slDatos.repetidasTotal)})`;
  const corte = (f, h, id) => `${slDia(f)}${h ? ' · ' + h : ''} <small>#${esc(id)}</small>`;
  $sl('sl-rep-tabla').innerHTML = `<thead><tr>
      <th scope="col">Guía</th><th scope="col">Tienda</th><th scope="col">Repetida en el corte</th>
      <th scope="col">Contada en el corte</th><th scope="col" class="sl-num">Unidades</th></tr></thead>
    <tbody>${lista.slice(0, 1000).map(r => `<tr>
      <td class="sl-mono">${esc(r.guia)}</td>
      <td title="${esc(r.inventario)}">${esc(slNombreTienda(r.inventario))}</td>
      <td>${corte(r.fecha, esc(r.horario || ''), r.corte_id)}</td>
      <td>${corte(r.primera_fecha, esc(r.primer_horario || ''), r.primer_corte)}${r.primera_fecha < slDatos.desde ? ' <span class="sl-pill">antes del rango</span>' : ''}</td>
      <td class="sl-num">${esc(slN(Number(r.unidades)))}</td></tr>`).join('')}</tbody>` +
    (recortada || lista.length > 1000 ? `<tfoot><tr><td colspan="5" class="sl-sin">Se muestran ${slN(Math.min(lista.length, 1000))} de ${slN(slDatos.repetidasTotal)}</td></tr></tfoot>` : '');
}

/* ── Exportar a Excel ── */
async function exportarSalidasExcel() {
  if (!slDatos || !slDatos.articulos.length) { notify('No hay salidas para exportar', 'warn'); return; }
  if (slExportando) return;
  slExportando = true;
  try {
    await cargarExcelJS();
    const d = slDatos;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Efficommerce';
    wb.created = new Date();
    const titulo = `Salidas por ID ${d.desde === d.hasta ? 'del ' + d.desde : `del ${d.desde} al ${d.hasta}`}${slTienda ? ' · ' + slNombreTienda(slTienda) : ''}`;
    const cab = { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00288E' } } };
    const hoja = (nombre, columnas, filas, { congelarCols = 0 } = {}) => {
      const ws = wb.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: 3, xSplit: congelarCols }] });
      ws.addRow([titulo]).font = { bold: true, size: 13 };
      ws.addRow(['Cada guía cuenta una sola vez: en el primer corte donde salió.']).font = { italic: true, color: { argb: 'FF5A6482' } };
      const h = ws.addRow(columnas.map(c => c.t));
      h.eachCell(c => { c.font = cab.font; c.fill = cab.fill; });
      filas.forEach(f => ws.addRow(f));
      columnas.forEach((c, i) => { ws.getColumn(i + 1).width = c.w || 12; if (c.fmt) ws.getColumn(i + 1).numFmt = c.fmt; });
      ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: columnas.length } };
      return ws;
    };
    const num = '#,##0.##';

    // 1) Por ID y tienda, con una columna por día
    const arts = slFiltrados().sort((a, b) =>
      slNombreTienda(a.inventario).localeCompare(slNombreTienda(b.inventario), 'es') || b.unidades - a.unidades);
    const variosDias = d.dias.length > 1 && d.dias.length <= 120;
    hoja('Por ID y tienda', [
      { t: 'Tienda', w: 28 }, { t: 'ID', w: 16 }, { t: 'Descripción', w: 44 },
      { t: 'Unidades', w: 11, fmt: num }, { t: 'Guías', w: 9, fmt: num }, { t: 'Días con salida', w: 10 },
      ...(variosDias ? d.dias.map(f => ({ t: f.slice(5), w: 7, fmt: num })) : [])
    ], arts.map(a => [slNombreTienda(a.inventario), a.id, a.descripcion, a.unidades, a.guias, a.dias,
      ...(variosDias ? a.porDia.map(v => v || null) : [])]), { congelarCols: 3 });

    // 2) Por tienda
    const tiendas = [...d.tiendas.values()].filter(t => !slTienda || t.inventario === slTienda).sort((a, b) => b.unidades - a.unidades);
    const total = tiendas.reduce((s, t) => s + t.unidades, 0);
    hoja('Por tienda', [
      { t: 'Tienda', w: 28 }, { t: 'Nombre completo', w: 36 }, { t: 'Unidades', w: 11, fmt: num }, { t: 'Guías', w: 9, fmt: num },
      { t: 'IDs', w: 8 }, { t: '% de unidades', w: 12, fmt: '0.0%' }
    ], tiendas.map(t => [slNombreTienda(t.inventario), t.inventario, t.unidades, t.guias, t.ids, total ? t.unidades / total : 0]));

    // 3) Por día
    const serie = slSerie();
    hoja('Por día', [
      { t: 'Fecha', w: 14 }, { t: 'Día', w: 26 }, { t: 'Unidades', w: 11, fmt: num }, { t: 'Guías', w: 9, fmt: num }, { t: 'Cortes', w: 8 }
    ], d.dias.map((f, i) => [f, slLarga(f), serie.unidades[i], serie.guias[i], d.cortesDia[i]]));

    // 4) Guías repetidas
    const rep = slRepetidasVisibles();
    if (rep.length) {
      hoja('Guías repetidas', [
        { t: 'Guía', w: 18 }, { t: 'Tienda', w: 28 }, { t: 'Repetida: fecha', w: 13 }, { t: 'Repetida: horario', w: 12 }, { t: 'Repetida: corte', w: 10 },
        { t: 'Contada: fecha', w: 13 }, { t: 'Contada: horario', w: 12 }, { t: 'Contada: corte', w: 10 }, { t: 'Unidades', w: 10, fmt: num }
      ], rep.map(r => [r.guia, slNombreTienda(r.inventario), r.fecha, r.horario || '', r.corte_id,
        r.primera_fecha, r.primer_horario || '', r.primer_corte, Number(r.unidades)]));
    }

    const buf = await wb.xlsx.writeBuffer();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = `salidas_por_id_${d.desde}_${d.hasta}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    notify('Excel generado', 'success');
  } catch (e) {
    notify(e.message || 'No se pudo generar el Excel', 'error');
  } finally {
    slExportando = false;
  }
}

/* ── Eventos (delegados en la pestaña) ── */
(function () {
  const tab = $sl('tab-salidas');
  if (!tab) return;
  tab.addEventListener('click', e => {
    const orden = e.target.closest('[data-orden]');
    if (orden) { slOrdenar(orden.dataset.orden); return; }
    const exp = e.target.closest('.sl-expandir');
    if (exp) {
      const k = exp.dataset.clave;
      if (slAbiertos.has(k)) slAbiertos.delete(k); else slAbiertos.add(k);
      renderSalidasTabla();
      tab.querySelector(`.sl-expandir[data-clave="${CSS.escape(k)}"]`)?.focus();
      return;
    }
    const tienda = e.target.closest('[data-tienda]');
    if (tienda) {
      const inv = tienda.dataset.tienda;
      slFiltrarTienda(slTienda === inv && tienda.classList.contains('sl-tienda') ? '' : inv);
      if (!tienda.classList.contains('sl-tienda')) $sl('sl-ids-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const col = e.target.closest('#sl-dias .sl-col');
    slMostrarTip(col);     // en pantallas táctiles, tocar muestra la ayuda
  });
  const dias = $sl('sl-dias');
  dias.addEventListener('mouseover', e => { const col = e.target.closest('.sl-col'); if (col) slMostrarTip(col); });
  dias.addEventListener('mouseleave', () => {
    $sl('sl-tip').hidden = true;
    dias.querySelectorAll('.sl-hover').forEach(el => el.classList.remove('sl-hover'));
  });
  let t = null;
  $sl('sl-buscar').addEventListener('input', e => {
    clearTimeout(t);
    t = setTimeout(() => { slBusqueda = e.target.value; slLimite = SL_PASO; renderSalidasTabla(); }, 150);
  });
  // Cambiar las fechas a mano consulta sola
  ['sl-desde', 'sl-hasta'].forEach(id => $sl(id).addEventListener('change', () => {
    slMarcarPreset('');
    if ($sl('sl-desde').value && $sl('sl-hasta').value && $sl('sl-desde').value <= $sl('sl-hasta').value) cargarSalidas();
  }));
  // Si el rango llega a hoy, se refresca solo cada 2 minutos con la pestaña a la vista
  setInterval(() => {
    if (!slDatos || document.hidden || !tab.classList.contains('active') || !tab.offsetParent) return;
    if (typeof puede === 'function' && !puede('tab-salidas')) return;
    if (slDatos.hasta < fechaLocalISO()) return;
    if (document.activeElement?.closest?.('#tab-salidas input')) return;
    cargarSalidas({ silencioso: true });
  }, SL_REFRESCO_MS);
})();
