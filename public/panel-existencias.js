/* ══ EXISTENCIAS (pestaña "Existencias" del panel de coordinador) ══
 * El inventario que cada tienda lleva en su Drive, como lo leyó por última vez
 * google/inventario-tiendas.gs. GET /api/tiendas?accion=inventario (permiso
 * 'tab-existencias'). Es una copia de la hoja: el sistema no descuenta salidas
 * ni suma conteos.
 *
 * Usa lo de index.js (apiFetch, fmtFechaDMY, fmtFechaHora) y shared/dom-utils.js
 * (esc, estadoVacio, pintarPorTandas). index.js llama a abrirExistencias() al
 * abrir la pestaña y a limpiarExistencias() al cerrar sesión o perder el permiso.
 * Al cargar no toca el DOM: así tests/inventario.test.js prueba el cálculo.
 */
const EX_BAJO = 5;                          // hasta cuántas unidades se marca "por acabarse"
const EX_VIEJO_MS = 24 * 60 * 60 * 1000;    // sin leer más de un día: se avisa
const EX_REFRESCO_MS = 2 * 60 * 1000;
let exDatos = null;          // tiendas ya agrupadas (null = sin consultar)
let exFiltro = '';           // '' | 'agotado' | 'bajo' | 'revisar'
let exSeq = 0;               // descarta respuestas viejas
let exCargadoEn = 0;
let exEspera = 0;

const exNorm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// Una entrada por tienda con sus productos. Las filas del mismo producto (un
// renglón por lote, o "07" y "7") se juntan: agotado es que no queda de ninguno.
function agruparExistencias({ tiendas, productos, ahora }) {
  const porId = new Map((tiendas || []).map(t => {
    const estado = t.error ? 'error' : !t.leido_en || Date.parse(ahora) - Date.parse(t.leido_en) > EX_VIEJO_MS ? 'viejo' : 'ok';
    return [t.tienda_id, { id: t.tienda_id, nombre: t.nombre, leido: t.leido_en, intento: t.intento_en, error: t.error || '',
      aviso: t.aviso || '', fuera: t.filas_fuera || 0, estado, unidades: 0, productos: new Map() }];
  }));
  for (const [tiendaId, codigo, nombre, cantidad, lote, vence, ubicacion] of productos || []) {
    const t = porId.get(tiendaId);
    if (!t) continue;
    const k = codigo ? 'id ' + codigo.toUpperCase().replace(/^0+(?=\d+$)/, '') : 'nombre ' + exNorm(nombre);
    let p = t.productos.get(k);
    if (!p) t.productos.set(k, p = { codigo, nombre, total: 0, lotes: [], ubicaciones: [] });
    p.nombre ||= nombre;
    p.total += cantidad;
    t.unidades += cantidad;
    if (lote || vence) p.lotes.push({ lote, vence, cantidad });
    if (ubicacion && !p.ubicaciones.includes(ubicacion)) p.ubicaciones.push(ubicacion);
  }
  return [...porId.values()]
    .map(t => ({ ...t, productos: [...t.productos.values()].map(p =>
      ({ ...p, nivel: p.total <= 0 ? 'agotado' : p.total <= EX_BAJO ? 'bajo' : '' })) }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

globalThis.ExistenciasCore = { agruparExistencias };

/* ── Pestaña ── */
const exNum = n => Number(n).toLocaleString('es-CR');
const exCuantos = (n, uno, varios) => `${exNum(n)} ${n === 1 ? uno : varios}`;

function abrirExistencias() {
  if (!exDatos || Date.now() - exCargadoEn > EX_REFRESCO_MS) cargarExistencias();
}

function limpiarExistencias() {
  exSeq++;
  clearTimeout(exEspera);
  exDatos = null;
  exFiltro = '';
  document.getElementById('ex-buscar').value = '';
  document.getElementById('ex-tienda').replaceChildren(new Option('Todas', ''));
  document.getElementById('ex-metricas').replaceChildren();
  document.getElementById('ex-lista').replaceChildren();
}

async function cargarExistencias() {
  const seq = ++exSeq;
  const lista = document.getElementById('ex-lista');
  if (!exDatos) lista.innerHTML = '<p class="sg-vacio">Cargando...</p>';
  try {
    const r = await apiFetch('GET', '/api/tiendas?accion=inventario');
    if (seq !== exSeq) return;
    exDatos = agruparExistencias(r);
    exCargadoEn = Date.now();
    const sel = document.getElementById('ex-tienda');
    const actual = sel.value;
    sel.replaceChildren(new Option('Todas', ''), ...exDatos.map(t => new Option(t.nombre, t.id)));
    if (exDatos.some(t => String(t.id) === actual)) sel.value = actual;
    renderExistencias();
  } catch (e) {
    if (seq !== exSeq || e?.name === 'AbortError') return;
    exDatos = null;
    document.getElementById('ex-metricas').replaceChildren();
    lista.innerHTML = `<p class="sg-vacio sg-error">${esc(e.message || 'No se pudieron cargar las existencias')}</p>`;
  }
}

// Tocar una métrica filtra la lista; otro toque quita el filtro
function exFiltrar(id) {
  exFiltro = exFiltro === id ? '' : id;
  renderExistencias();
  document.querySelector(`#ex-metricas [data-filtro="${id}"]`)?.focus();
}

// Con el buscador: 200 ms después de la última tecla
const buscarExistencias = () => { clearTimeout(exEspera); exEspera = setTimeout(renderExistencias, 200); };

function renderExistencias() {
  if (!exDatos) return;
  const tienda = document.getElementById('ex-tienda').value;
  const q = exNorm(document.getElementById('ex-buscar').value);
  const base = exDatos.filter(t => !tienda || String(t.id) === tienda).map(t => ({ ...t, visibles: !q ? t.productos
    : t.productos.filter(p => [p.codigo, p.nombre, ...p.ubicaciones, ...p.lotes.map(l => l.lote)].some(v => exNorm(v).includes(q))) }));

  const todos = base.flatMap(t => t.visibles);
  const nivel = n => todos.filter(p => p.nivel === n).length;
  const revisar = base.filter(t => t.estado !== 'ok').length;
  document.getElementById('ex-metricas').innerHTML = !exDatos.length ? '' : [
    ['', 'Productos', todos.length, exCuantos(todos.reduce((s, p) => s + p.total, 0), 'unidad', 'unidades')],
    ['agotado', 'Sin existencias', nivel('agotado'), 'en 0 o menos'],
    ['bajo', 'Por acabarse', nivel('bajo'), `quedan ${EX_BAJO} o menos`],
    ['revisar', 'Tiendas por revisar', revisar, `de ${exCuantos(base.length, 'tienda', 'tiendas')}`]
  ].map(([id, nombre, n, nota]) => {
    const on = exFiltro === id;
    return `<button type="button" class="sg-metrica sg-t-${id || 'todos'}${on ? ' activo' : ''}${n ? '' : ' cero'}" data-filtro="${id}" aria-pressed="${on}" onclick="exFiltrar('${id}')">
      <strong>${exNum(n)}</strong><span>${nombre}</span><small>${nota}</small></button>`;
  }).join('');

  const porNivel = exFiltro === 'agotado' || exFiltro === 'bajo';
  const grupos = base
    .filter(t => exFiltro !== 'revisar' || t.estado !== 'ok')
    .map(t => porNivel ? { ...t, visibles: t.visibles.filter(p => p.nivel === exFiltro) } : t)
    // Una tienda que nunca se pudo leer también se muestra, con su error
    .filter(t => t.visibles.length || (!q && !porNivel));

  const lista = document.getElementById('ex-lista');
  if (!grupos.length) {
    lista._tandas?.disconnect();
    lista._tandas = null;
    lista.innerHTML = `<div class="vc-grupo">${exDatos.length
      ? estadoVacio({ icono: 'busqueda', titulo: 'Nada coincide', texto: 'Cambia el filtro, la tienda o la búsqueda.' })
      : estadoVacio({ icono: 'lista', titulo: 'Todavía no hay existencias', texto: 'Aparecen cuando el script de Google lee las hojas de las tiendas.' })}</div>`;
    return;
  }
  // Por tandas: cada tienda abre su grupo y después van sus filas
  const items = grupos.flatMap(t => [{ t }, ...t.visibles.map(p => ({ p }))]);
  let cuerpo = null;
  pintarPorTandas(lista, items, { fila: '.ex-item', agregar: tanda => {
    let html = '';
    const volcar = () => { if (html) cuerpo.insertAdjacentHTML('beforeend', html); html = ''; };
    for (const { t, p } of tanda) {
      if (p) { html += exFilaHTML(p); continue; }
      volcar();
      lista.insertAdjacentHTML('beforeend', exGrupoHTML(t));
      cuerpo = lista.lastElementChild.querySelector('tbody');
    }
    volcar();
  } });
}

function exGrupoHTML(t) {
  const estado = t.estado === 'ok' ? `Leído el ${fmtFechaHora(t.leido)}`
    : t.estado === 'viejo' ? `<span class="sg-pill sg-t-bajo">${t.leido ? `Sin actualizar desde el ${fmtFechaHora(t.leido)}` : 'Sin leer'}</span>`
      : `<span class="sg-pill sg-t-agotado">${t.leido ? `Con datos del ${fmtFechaHora(t.leido)}` : 'Sin datos'}</span> Falló la lectura del ${fmtFechaHora(t.intento)}: ${esc(t.error)}`;
  const notas = [t.fuera ? `${exCuantos(t.fuera, 'fila de la hoja no se pudo usar', 'filas de la hoja no se pudieron usar')}.` : '', t.aviso].filter(Boolean);
  return `<section class="vc-grupo ex-item" data-tienda="${Number(t.id)}">
      <h3>${esc(t.nombre)} <small>${exCuantos(t.productos.length, 'producto', 'productos')}, ${exCuantos(t.unidades, 'unidad', 'unidades')}</small></h3>
      <p class="ex-estado">${estado}${notas.length ? `<br>${esc(notas.join(' '))}` : ''}</p>
      ${t.visibles.length ? `<table class="vc-tabla ex-tabla">
        <thead><tr><th>Producto</th><th class="vc-num">Existencias</th><th>Lotes</th><th>Ubicación</th></tr></thead>
        <tbody></tbody>
      </table>` : ''}
    </section>`;
}

function exFilaHTML(p) {
  const vence = v => /^\d{4}-\d{2}-\d{2}$/.test(v) ? fmtFechaDMY(v) : v;
  const lotes = p.lotes.map(l => `<span>${esc([l.lote || 'Sin lote', l.vence && `vence ${vence(l.vence)}`].filter(Boolean).join(', '))}${
    p.lotes.length > 1 ? ` <small>(${exNum(l.cantidad)})</small>` : ''}</span>`).join('');
  return `<tr class="ex-item">
            <td class="vc-prod"><b>${esc(p.nombre || `ID ${p.codigo}`)}</b><small>${p.codigo ? `ID ${esc(p.codigo)}` : 'Sin ID en la hoja'}</small></td>
            <td class="vc-num" data-et="Existencias">${p.nivel ? `<span class="sg-pill sg-t-${p.nivel}">${exNum(p.total)}</span>` : exNum(p.total)}</td>
            <td class="ex-lotes"${lotes ? ' data-et="Lotes"' : ''}>${lotes}</td>
            <td${p.ubicaciones.length ? ' data-et="Ubicación"' : ''}>${esc(p.ubicaciones.join(', '))}</td>
          </tr>`;
}

Object.assign(globalThis, { abrirExistencias, limpiarExistencias, cargarExistencias, renderExistencias, buscarExistencias, exFiltrar });
