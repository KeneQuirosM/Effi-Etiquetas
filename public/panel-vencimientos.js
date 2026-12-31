/* ══ VENCIMIENTOS (pestaña "Vencimientos" del panel de coordinador) ══
 * Qué producto contado vence en 30, 60 o 90 días (o ya venció), por tienda.
 * GET /api/conteos?accion=vencimientos (permiso 'tab-conteos') trae los conteos
 * con vencimiento desde 90 días atrás hasta 90 adelante. Es lo CONTADO, no lo
 * que queda: el sistema no descuenta las salidas.
 *
 * Usa lo de index.js (apiFetch, fmtFechaDMY) y shared/dom-utils.js
 * (esc). index.js llama a abrirVencimientos() al abrir la pestaña y a
 * limpiarVencimientos() al cerrar sesión o perder el permiso.
 * Al cargar no toca el DOM: así tests/seguimiento.test.js prueba el cálculo.
 */
const VC_TRAMOS = [
  { id: 'vencido', nombre: 'Vencidos', hasta: -1 },
  { id: '30', nombre: 'Hasta 30 días', hasta: 30 },
  { id: '60', nombre: 'De 31 a 60 días', hasta: 60 },
  { id: '90', nombre: 'De 61 a 90 días', hasta: 90 }
];
const VC_REFRESCO_MS = 2 * 60 * 1000;
let vcDatos = null;          // { hoy, lotes } (null = sin consultar)
let vcTramo = '';            // '' = todos
let vcSeq = 0;               // descarta respuestas viejas
let vcCargadoEn = 0;

// Días entre dos fechas AAAA-MM-DD
function vcDias(desde, hasta) {
  return Math.round((Date.parse(hasta + 'T00:00:00Z') - Date.parse(desde + 'T00:00:00Z')) / 86400000);
}

// Junta los conteos del mismo producto, lote y vencimiento de una tienda y
// dice en qué tramo cae cada uno. Ordenados por lo que vence primero.
function agruparVencimientos(conteos, hoy) {
  const lotes = new Map();
  for (const c of conteos || []) {
    const lote = String(c.lote ?? '').trim();
    const k = JSON.stringify([c.tienda_id ?? c.tienda_nombre, c.producto_codigo, lote.toLowerCase(), c.vencimiento]);
    let l = lotes.get(k);
    if (!l) {
      const dias = vcDias(hoy, c.vencimiento);
      const tramo = VC_TRAMOS.find(t => dias <= t.hasta);
      if (!tramo) continue;
      l = { tiendaClave: String(c.tienda_id ?? c.tienda_nombre), tienda: c.tienda_nombre, codigo: c.producto_codigo, producto: c.producto_nombre || '',
        lote, vencimiento: c.vencimiento, dias, tramo: tramo.id, unidades: 0, conteos: 0, contado: '' };
      lotes.set(k, l);
    }
    l.unidades += Number(c.cantidad) || 0;
    l.conteos++;
    if (c.fecha > l.contado) l.contado = c.fecha;
  }
  return [...lotes.values()].sort((a, b) => a.dias - b.dias || a.tienda.localeCompare(b.tienda, 'es') ||
    String(a.codigo).localeCompare(String(b.codigo), 'es', { numeric: true }));
}

function vcFaltan(dias) {
  if (dias === 0) return 'Vence hoy';
  const n = Math.abs(dias);
  return dias < 0 ? `Venció hace ${n} día${n === 1 ? '' : 's'}` : `En ${n} día${n === 1 ? '' : 's'}`;
}

globalThis.VencimientosCore = { agruparVencimientos, vcFaltan, vcDias };

/* ── Pestaña ── */
const vcNorm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const vcNum = n => Number(n).toLocaleString('es-CR');

function abrirVencimientos() {
  if (!vcDatos || Date.now() - vcCargadoEn > VC_REFRESCO_MS) cargarVencimientos();
}

function limpiarVencimientos() {
  vcSeq++;
  vcDatos = null;
  vcTramo = '';
  document.getElementById('vc-buscar').value = '';
  document.getElementById('vc-tienda').replaceChildren(new Option('Todas', ''));
  document.getElementById('vc-tramos').replaceChildren();
  document.getElementById('vc-lista').replaceChildren();
}

async function cargarVencimientos() {
  const seq = ++vcSeq;
  const lista = document.getElementById('vc-lista');
  if (!vcDatos) lista.innerHTML = '<p class="sg-vacio">Cargando...</p>';
  try {
    const r = await apiFetch('GET', '/api/conteos?accion=vencimientos');
    if (seq !== vcSeq) return;
    vcDatos = { hoy: r.hoy, lotes: agruparVencimientos(r.conteos, r.hoy) };
    vcCargadoEn = Date.now();
    const sel = document.getElementById('vc-tienda');
    const actual = sel.value;
    const tiendas = [...new Map(vcDatos.lotes.map(l => [l.tiendaClave, l.tienda]))].sort((a, b) => a[1].localeCompare(b[1], 'es'));
    sel.replaceChildren(new Option('Todas', ''), ...tiendas.map(([k, n]) => new Option(n, k)));
    if (tiendas.some(([k]) => k === actual)) sel.value = actual;
    renderVencimientos();
  } catch (e) {
    if (seq !== vcSeq || e?.name === 'AbortError') return;
    vcDatos = null;
    document.getElementById('vc-tramos').replaceChildren();
    lista.innerHTML = `<p class="sg-vacio sg-error">${esc(e.message || 'No se pudieron cargar los vencimientos')}</p>`;
  }
}

// Tocar un tramo filtra la lista; otro toque quita el filtro
function vcFiltrarTramo(id) {
  vcTramo = vcTramo === id ? '' : id;
  renderVencimientos();
  document.querySelector(`#vc-tramos [data-tramo="${id}"]`)?.focus();
}

// Con el buscador: 200 ms después de la última tecla
const buscarVencimientos = () => { clearTimeout(vcEspera); vcEspera = setTimeout(renderVencimientos, 200); };
let vcEspera = 0;

function renderVencimientos() {
  if (!vcDatos) return;
  const tienda = document.getElementById('vc-tienda').value;
  const q = vcNorm(document.getElementById('vc-buscar').value);
  const base = vcDatos.lotes.filter(l => (!tienda || l.tiendaClave === tienda) &&
    (!q || [l.codigo, l.producto, l.lote].some(v => vcNorm(v).includes(q))));

  document.getElementById('vc-tramos').innerHTML = VC_TRAMOS.map(t => {
    const de = base.filter(l => l.tramo === t.id);
    const u = de.reduce((s, l) => s + l.unidades, 0);
    const on = vcTramo === t.id;
    return `<button type="button" class="sg-metrica sg-t-${t.id}${on ? ' activo' : ''}${de.length ? '' : ' cero'}" data-tramo="${t.id}" aria-pressed="${on}" onclick="vcFiltrarTramo('${t.id}')">
      <strong>${vcNum(de.length)}</strong><span>${t.nombre}</span><small>${vcNum(u)} ${u === 1 ? 'unidad' : 'unidades'}</small></button>`;
  }).join('');

  const visibles = vcTramo ? base.filter(l => l.tramo === vcTramo) : base;
  const lista = document.getElementById('vc-lista');
  if (!visibles.length) {
    lista.innerHTML = `<div class="vc-grupo">${vcDatos.lotes.length
      ? estadoVacio({ icono: 'busqueda', titulo: 'Nada coincide', texto: 'Cambia el plazo, la tienda o la búsqueda.' })
      : estadoVacio({ icono: 'lista', titulo: 'Nada por vencer', texto: 'No hay productos contados que venzan en los próximos 90 días.' })}</div>`;
    return;
  }
  const grupos = new Map();
  visibles.forEach(l => { if (!grupos.has(l.tiendaClave)) grupos.set(l.tiendaClave, []); grupos.get(l.tiendaClave).push(l); });
  // Las filas se agregan por tandas; cada tienda abre su grupo al llegar su primera fila
  const enOrden = [...grupos.values()].flat();
  let clave = null, cuerpo = null;
  pintarPorTandas(lista, enOrden, { fila: '.vc-tabla tbody tr', agregar: tanda => {
    let html = '';
    const volcar = () => { if (html) cuerpo.insertAdjacentHTML('beforeend', html); html = ''; };
    for (const l of tanda) {
      if (l.tiendaClave !== clave) {
        volcar();
        clave = l.tiendaClave;
        lista.insertAdjacentHTML('beforeend', vcGrupoHTML(grupos.get(clave)));
        cuerpo = lista.lastElementChild.querySelector('tbody');
      }
      html += vcFilaHTML(l);
    }
    volcar();
  } });
}

function vcGrupoHTML(ls) {
  return `<section class="vc-grupo">
      <h3>${esc(ls[0].tienda)} <small>${vcNum(ls.length)} ${ls.length === 1 ? 'lote' : 'lotes'}</small></h3>
      <table class="vc-tabla">
        <thead><tr><th>Producto</th><th>Lote</th><th>Vence</th><th>Plazo</th><th class="vc-num">Contadas</th><th class="vc-num">Último conteo</th></tr></thead>
        <tbody></tbody>
      </table>
    </section>`;
}

function vcFilaHTML(l) {
  return `<tr>
            <td class="vc-prod"><b>${esc(l.producto || `ID ${l.codigo}`)}</b><small>ID ${esc(l.codigo)}</small></td>
            <td data-et="Lote">${esc(l.lote || 'Sin lote')}</td>
            <td data-et="Vence">${esc(fmtFechaDMY(l.vencimiento))}</td>
            <td class="vc-plazo"><span class="sg-pill sg-t-${l.tramo}">${vcFaltan(l.dias)}</span></td>
            <td class="vc-num" data-et="Contadas">${vcNum(l.unidades)}${l.conteos > 1 ? ` <small>(${l.conteos} conteos)</small>` : ''}</td>
            <td class="vc-num" data-et="Último conteo">${esc(fmtFechaDMY(l.contado))}</td>
          </tr>`;
}

Object.assign(globalThis, { abrirVencimientos, limpiarVencimientos, cargarVencimientos, renderVencimientos, buscarVencimientos, vcFiltrarTramo });
