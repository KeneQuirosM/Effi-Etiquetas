/* ══ EXISTENCIAS (pestaña "Existencias" del panel de coordinador) ══
 * El inventario de la plataforma: lo que decía el Drive de cada tienda en la
 * última comparación, menos lo que salió en los mercados guardados desde
 * entonces. Al comparar (sola a las 5 p. m., o con "Comparar ahora") se anotan
 * los descuadres y la plataforma queda igual a Drive, que nunca se escribe.
 * GET /api/tiendas?accion=inventario (permiso 'tab-existencias'); las reglas
 * están en supabase/inventario_tiendas.sql y api/_inventario.js.
 *
 * Tres vistas: Inventario (la lista), Comparación (los descuadres por día) y
 * Tiendas (cómo va la lectura de cada una y qué inventario del mercado le resta).
 *
 * Usa lo de index.js (apiFetch, fmtFechaDMY) y shared/ (esc, notify, confirmar,
 * estadoVacio). index.js llama a abrirExistencias() al abrir la pestaña y a
 * limpiarExistencias() al cerrar sesión o perder el permiso.
 * Al cargar no toca el DOM: así tests/inventario.test.js prueba el cálculo.
 */
const EX_BAJO = 5;                          // hasta cuántas unidades se marca "por acabarse"
const EX_VIEJO_MS = 24 * 60 * 60 * 1000;    // sin comparar más de un día: se avisa
const EX_REFRESCO_MS = 2 * 60 * 1000;
const EX_NIVELES = { agotado: 'Sin stock', bajo: 'Por acabarse', bien: 'Disponible' };
let exDatos = null;          // { tiendas, lista, ... } ya calculado (null = sin consultar)
let exVista = 'inventario';  // 'inventario' | 'comparacion' | 'tiendas'
let exFiltro = '';           // '' | 'agotado' | 'bajo' | 'salio'
let exOrden = { col: 'quedan', dir: 1 };
let exPagina = 1;
let exAbiertos = new Set();  // productos con el detalle abierto
let exSeq = 0;               // descarta respuestas viejas
let exCargadoEn = 0;
let exEspera = 0;
let exComparando = false;

const exNorm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
// "007" y "7" son el mismo artículo (igual que inventario_clave del SQL)
const exClave = codigo => String(codigo).trim().toUpperCase().replace(/^0+(?=\d+$)/, '');

/**
 * { tiendas, lista }: una entrada por tienda y una por producto. Las filas del
 * mismo producto (un renglón por lote) se juntan: agotado es que no queda de
 * ninguno. quedan = Drive en la última comparación − lo que salió después.
 */
function calcularExistencias({ tiendas, productos, salidas, ahora }) {
  const porId = new Map((tiendas || []).map(t => {
    const estado = t.error ? 'error' : !t.leido_en || Date.parse(ahora) - Date.parse(t.leido_en) > EX_VIEJO_MS ? 'viejo' : 'ok';
    return [t.tienda_id, { id: t.tienda_id, nombre: t.nombre, leido: t.leido_en, intento: t.intento_en, error: t.error || '',
      aviso: t.aviso || '', fuera: t.filas_fuera || 0, estado, productos: 0, quedan: 0 }];
  }));
  const mapa = new Map();
  const de = (t, k, codigo, nombre) => {
    const clave = `${t.id} ${k}`;
    if (!mapa.has(clave)) mapa.set(clave, { clave, tiendaId: t.id, tienda: t.nombre, codigo, nombre, drive: 0, salio: 0, lotes: [], ubicaciones: [], enHoja: false });
    return mapa.get(clave);
  };
  for (const [tiendaId, codigo, nombre, cantidad, lote, vence, ubicacion] of productos || []) {
    const t = porId.get(tiendaId);
    if (!t) continue;
    const p = de(t, codigo ? 'id ' + exClave(codigo) : 'nombre ' + exNorm(nombre), codigo, nombre);
    p.enHoja = true;
    p.nombre ||= nombre;
    p.drive += cantidad;
    if (lote || vence) p.lotes.push({ lote, vence, cantidad });
    if (ubicacion && !p.ubicaciones.includes(ubicacion)) p.ubicaciones.push(ubicacion);
  }
  for (const [tiendaId, clave, codigo, nombre, unidades] of salidas || []) {
    const t = porId.get(tiendaId);
    if (t) de(t, 'id ' + clave, codigo, nombre).salio += Number(unidades);
  }
  const lista = [...mapa.values()].map(p => {
    const quedan = p.drive - p.salio;
    const t = porId.get(p.tiendaId);
    t.productos++;
    t.quedan += quedan;
    return { ...p, quedan, nivel: quedan <= 0 ? 'agotado' : quedan <= EX_BAJO ? 'bajo' : 'bien' };
  });
  return { tiendas: [...porId.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')), lista };
}

// Qué pudo pasar con un descuadre (d.drive − d.plataforma)
function explicarDescuadre(d) {
  if (d.tipo === 'retirado') return 'Ya no está en la hoja de la tienda';
  if (d.tipo === 'nuevo') return d.salidas > 0 ? 'Salió en un mercado y no estaba en la hoja' : 'Es nuevo en la hoja';
  if (d.salidas > 0 && d.drive === d.antes) return 'En Drive no han descontado lo que salió';
  if (d.drive > d.plataforma) return d.drive > d.antes ? 'Entró mercancía o corrigieron la hoja' : 'En Drive descontaron menos de lo que salió';
  return d.salidas > 0 ? 'En Drive descontaron más de lo que salió' : 'Bajó en Drive sin un mercado en la plataforma';
}

// Números de página con saltos: 1 … 4 5 6 … 20 (0 = salto)
function paginasVisibles(actual, total) {
  const ver = [...new Set([1, actual - 1, actual, actual + 1, total])].filter(n => n >= 1 && n <= total);
  return ver.flatMap((n, i) => i && n - ver[i - 1] === 2 ? [n - 1, n] : i && n - ver[i - 1] > 2 ? [0, n] : [n]);
}

globalThis.ExistenciasCore = { calcularExistencias, explicarDescuadre, paginasVisibles };

/* ── Pestaña ── */
const exNum = n => Number(n).toLocaleString('es-CR', { maximumFractionDigits: 2 }).replace('-', '−');
const exCuantos = (n, uno, varios) => `${exNum(n)} ${n === 1 ? uno : varios}`;
const exEl = id => document.getElementById(id);
const exDiaCR = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Costa_Rica' });
const exHora = iso => new Intl.DateTimeFormat('es-CR', { timeZone: 'America/Costa_Rica', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
// "hoy a las 5:02 p. m.", "ayer a las ...", "el 03/01/2027 a las ..."
function exCuando(iso) {
  const dia = exDiaCR(iso), hoy = exDiaCR(exDatos.ahora), ayer = exDiaCR(new Date(Date.parse(exDatos.ahora) - 86400000).toISOString());
  return `${dia === hoy ? 'hoy' : dia === ayer ? 'ayer' : `el ${fmtFechaDMY(dia)}`} a las ${exHora(iso)}`;
}

function abrirExistencias() {
  if (!exDatos || Date.now() - exCargadoEn > EX_REFRESCO_MS) cargarExistencias();
}

function limpiarExistencias() {
  exSeq++;
  clearTimeout(exEspera);
  exDatos = null;
  exComparando = false;
  exEl('ex-comparar').disabled = true;
  exVista = 'inventario'; exFiltro = ''; exPagina = 1;
  exAbiertos = new Set();
  exEl('ex-buscar').value = '';
  exEl('ex-tienda').replaceChildren(new Option('Todas las tiendas', ''));
  for (const id of ['ex-metricas', 'ex-lista', 'ex-comparacion', 'ex-tiendas', 'ex-ultima', 'ex-progreso']) exEl(id).replaceChildren();
}

async function cargarExistencias() {
  const seq = ++exSeq;
  if (!exDatos) exEl('ex-lista').innerHTML = '<p class="sg-vacio">Cargando...</p>';
  try {
    const r = await apiFetch('GET', '/api/tiendas?accion=inventario');
    if (seq !== exSeq) return;
    exDatos = { ...r, ...calcularExistencias(r) };
    exCargadoEn = Date.now();
    const sel = exEl('ex-tienda'), actual = sel.value;
    sel.replaceChildren(new Option('Todas las tiendas', ''), ...exDatos.tiendas.map(t => new Option(t.nombre, t.id)));
    if (exDatos.tiendas.some(t => String(t.id) === actual)) sel.value = actual;
    renderExistencias();
  } catch (e) {
    if (seq !== exSeq || e?.name === 'AbortError') return;
    exDatos = null;
    exEl('ex-comparar').disabled = true;
    exEl('ex-metricas').replaceChildren();
    exEl('ex-ultima').replaceChildren();
    exVerPanel('inventario');
    exEl('ex-lista').innerHTML = `<p class="sg-vacio sg-error">${esc(e.message || 'No se pudieron cargar las existencias')}</p>`;
  }
}

function exVerPanel(vista) {
  exVista = vista;
  document.querySelectorAll('#ex-vistas [data-vista-ex]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.vistaEx === vista)));
  document.querySelectorAll('#tab-existencias [data-panel-ex]').forEach(p => { p.hidden = p.dataset.panelEx !== vista; });
}
function exCambiarVista(vista) { exVerPanel(vista); renderExistencias(); }

// Tocar una métrica filtra la lista; otro toque quita el filtro
function exFiltrar(id) {
  exFiltro = exFiltro === id ? '' : id;
  exPagina = 1;
  renderInventario();
  document.querySelector(`#ex-metricas [data-filtro="${id}"]`)?.focus();
}
function exOrdenar(col) {
  exOrden = { col, dir: exOrden.col === col ? -exOrden.dir : 1 };
  exPagina = 1;
  renderInventario();
  document.querySelector(`#ex-lista [data-col="${col}"]`)?.focus();
}
function exIrPagina(n) {
  exPagina = n;
  renderInventario();
  exEl('ex-lista').scrollIntoView({ block: 'nearest' });
  exEl('ex-lista').querySelector('.ex-pag [aria-current]')?.focus({ preventScroll: true });
}
function exFiltrosCambiaron() { exPagina = 1; renderInventario(); }
// Con el buscador: 200 ms después de la última tecla
const buscarExistencias = () => { clearTimeout(exEspera); exEspera = setTimeout(exFiltrosCambiaron, 200); };

function renderExistencias() {
  if (!exDatos) return;
  const { comparacion: c, tiendas } = exDatos;
  const porRevisar = tiendas.filter(t => t.estado !== 'ok').length;
  const ultima = tiendas.map(t => t.leido).filter(Boolean).sort().at(-1);
  // De cada tienda vale su comparación más reciente; otro día elegido no cambia la cuenta
  const descuadres = exUltimas((exDatos.ultimoDia ??= c).comparaciones).reduce((s, x) => s + x.descuadres, 0);
  exEl('ex-ultima').innerHTML = !ultima ? '<strong>Todavía no se ha comparado con Drive</strong>'
    : `<strong>${descuadres ? exCuantos(descuadres, 'descuadre', 'descuadres') + ' en la última comparación' : 'La última comparación cuadró'}</strong>
       <span>Comparado ${esc(exCuando(ultima))}</span>`;
  exEl('ex-comparar').disabled = exComparando;
  const cuenta = (vista, n) => { const b = document.querySelector(`#ex-vistas [data-vista-ex="${vista}"] .ex-cuenta`); b.hidden = !n; b.textContent = exNum(n); };
  cuenta('comparacion', descuadres);
  cuenta('tiendas', porRevisar);
  exVerPanel(exVista);
  ({ inventario: renderInventario, comparacion: renderComparacion, tiendas: renderTiendas })[exVista]();
}

const exUltimas = comparaciones => [...new Map([...comparaciones].reverse().map(c => [c.tienda_id ?? c.tienda_nombre, c])).values()];

/* ── Vista Inventario: la lista ── */
const EX_COLUMNAS = [
  ['nombre', 'Producto', ''], ['codigo', 'ID', ''], ['tienda', 'Tienda', ''],
  ['drive', 'Drive', 'vc-num'], ['salio', 'Salió', 'vc-num'], ['quedan', 'Quedan', 'vc-num'], ['nivel', 'Estado', '']
];
const EX_PESO = { agotado: 0, bajo: 1, bien: 2 };

function renderInventario() {
  if (!exDatos) return;
  const tienda = exEl('ex-tienda').value, q = exNorm(exEl('ex-buscar').value);
  const base = exDatos.lista.filter(p => (!tienda || String(p.tiendaId) === tienda) &&
    (!q || [p.codigo, p.nombre, p.tienda, ...p.ubicaciones, ...p.lotes.map(l => l.lote)].some(v => exNorm(v).includes(q))));
  const cuantos = n => base.filter(p => p.nivel === n).length;
  const salieron = base.filter(p => p.salio > 0);
  exEl('ex-metricas').innerHTML = !exDatos.tiendas.length ? '' : [
    ['', 'Productos', base.length, `quedan ${exCuantos(base.reduce((s, p) => s + Math.max(0, p.quedan), 0), 'unidad', 'unidades')}`],
    ['agotado', 'Sin stock', cuantos('agotado'), 'en 0 o menos'],
    ['bajo', 'Por acabarse', cuantos('bajo'), `quedan ${EX_BAJO} o menos`],
    ['salio', 'Con salidas', salieron.length, `${exCuantos(salieron.reduce((s, p) => s + p.salio, 0), 'unidad', 'unidades')} desde la comparación`]
  ].map(([id, nombre, n, nota]) => {
    const on = exFiltro === id;
    return `<button type="button" class="sg-metrica sg-t-${id || 'todos'}${on ? ' activo' : ''}${n ? '' : ' cero'}" data-filtro="${id}" aria-pressed="${on}" onclick="exFiltrar('${id}')">
      <strong>${exNum(n)}</strong><span>${nombre}</span><small>${nota}</small></button>`;
  }).join('');

  const visibles = !exFiltro ? base : exFiltro === 'salio' ? salieron : base.filter(p => p.nivel === exFiltro);
  const cont = exEl('ex-lista');
  if (!visibles.length) {
    cont.innerHTML = !exDatos.tiendas.length
      ? estadoVacio({ icono: 'lista', titulo: 'Todavía no hay inventario', texto: 'Aparece con la primera comparación con el Drive de las tiendas.' })
      : estadoVacio({ icono: 'busqueda', titulo: 'Nada coincide', texto: 'Cambia el filtro, la tienda o la búsqueda.' });
    return;
  }
  const { col, dir } = exOrden;
  const numerica = ['drive', 'salio', 'quedan'].includes(col);
  const texto = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true });
  const orden = [...visibles].sort((a, b) => dir * (numerica ? a[col] - b[col] : col === 'nivel' ? EX_PESO[a.nivel] - EX_PESO[b.nivel] : texto(a[col], b[col])) ||
    texto(a.nombre, b.nombre) || texto(a.tienda, b.tienda));

  const porPagina = Number(exEl('ex-por-pagina').value), paginas = Math.ceil(orden.length / porPagina);
  exPagina = Math.min(Math.max(1, exPagina), paginas);
  const desde = (exPagina - 1) * porPagina, pagina = orden.slice(desde, desde + porPagina);
  cont.innerHTML = `<table class="ex-tabla">
      <thead><tr>${EX_COLUMNAS.map(([c, t, clase]) => `<th class="${clase}" aria-sort="${c !== col ? 'none' : dir > 0 ? 'ascending' : 'descending'}">
        <button type="button" data-col="${c}" onclick="exOrdenar('${c}')">${t}<span class="ex-flecha" aria-hidden="true"></span></button></th>`).join('')}
        <th><span class="sr-only">Detalle</span></th></tr></thead>
      <tbody>${pagina.map(exFilaHTML).join('')}</tbody>
    </table>
    <div class="ex-pie">
      <span>${exNum(desde + 1)} a ${exNum(desde + pagina.length)} de ${exCuantos(orden.length, 'producto', 'productos')}</span>
      ${paginas < 2 ? '' : `<nav class="ex-pag" aria-label="Páginas">
        <button type="button" ${exPagina === 1 ? 'disabled' : ''} onclick="exIrPagina(${exPagina - 1})">Anterior</button>
        ${paginasVisibles(exPagina, paginas).map(n => n ? `<button type="button" class="ex-pag-n"${n === exPagina ? ' aria-current="page"' : ''} aria-label="Página ${n}" onclick="exIrPagina(${n})">${n}</button>` : '<span>…</span>').join('')}
        <button type="button" ${exPagina === paginas ? 'disabled' : ''} onclick="exIrPagina(${exPagina + 1})">Siguiente</button>
      </nav>`}
    </div>`;
  // La clave lleva texto de la hoja: va por listener, no en el onclick
  cont.querySelectorAll('.ex-mas').forEach((b, i) => b.addEventListener('click', () => {
    const { clave } = pagina[i];
    if (!exAbiertos.delete(clave)) exAbiertos.add(clave);
    renderInventario();
    exEl('ex-lista').querySelectorAll('.ex-mas')[i]?.focus();
  }));
}

function exFilaHTML(p) {
  const abierto = exAbiertos.has(p.clave), vence = v => /^\d{4}-\d{2}-\d{2}$/.test(v) ? fmtFechaDMY(v) : v;
  const nombre = p.nombre || `ID ${p.codigo}`;
  const datos = [
    ['Ubicación', p.ubicaciones.join(', ') || 'Sin ubicación en la hoja'],
    ['Lotes', p.lotes.map(l => `${[l.lote || 'Sin lote', l.vence && `vence ${vence(l.vence)}`].filter(Boolean).join(', ')} (${exNum(l.cantidad)})`).join('\n') || 'Sin lotes en la hoja'],
    ...(p.enHoja ? [] : [['Nota', 'Salió en un mercado, pero no está en la hoja de la tienda']]),
    ...(p.codigo ? [] : [['Nota', 'Sin ID en la hoja: no se le descuentan los mercados']])
  ];
  return `<tr class="ex-fila${abierto ? ' abierta' : ''}">
      <td class="ex-nombre"><b>${esc(nombre)}</b></td>
      <td class="ex-id">${p.codigo ? `<span class="ex-solo-movil">ID </span>${esc(p.codigo)}` : 'Sin ID'}</td>
      <td class="ex-de">${esc(p.tienda)}</td>
      <td class="vc-num" data-et="Drive">${exNum(p.drive)}</td>
      <td class="vc-num${p.salio ? ' ex-salio' : ' ex-nada'}" data-et="Salió">${p.salio ? '−' + exNum(p.salio) : '0'}</td>
      <td class="vc-num ex-quedan" data-et="Quedan">${exNum(p.quedan)}</td>
      <td class="ex-est"><span class="ex-pill ex-${p.nivel}">${EX_NIVELES[p.nivel]}</span></td>
      <td class="ex-acc"><button type="button" class="ex-mas" aria-expanded="${abierto}" aria-label="Lotes y ubicación de ${esc(nombre)}"></button></td>
    </tr>${abierto ? `<tr class="ex-detalle"><td colspan="8"><dl>${datos.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></td></tr>` : ''}`;
}

/* ── Vista Comparación: los descuadres de un día ── */
function renderComparacion() {
  const c = exDatos.comparacion, cont = exEl('ex-comparacion');
  if (!c.fecha) {
    cont.innerHTML = `<div class="ex-caja">${estadoVacio({ icono: 'lista', titulo: 'Todavía no hay comparaciones', texto: 'La primera carga el inventario; desde la segunda se ven los descuadres.' })}</div>`;
    return;
  }
  const filas = c.comparaciones.flatMap(x => c.descuadres.filter(d => d.comparacion_id === x.id).map(d => ({ ...d, x })));
  const con = c.comparaciones.filter(x => x.descuadres > 0), cuadran = c.comparaciones.filter(x => !x.inicial && !x.descuadres), nuevas = c.comparaciones.filter(x => x.inicial);
  const nombres = l => [...new Set(l.map(x => x.tienda_nombre))].join(', ');
  cont.innerHTML = `
    <div class="ex-dia">
      <label for="ex-fecha">Día</label>
      <select class="ui-select" id="ex-fecha" onchange="exCambiarDia(this.value)">${c.fechas.map(f => `<option value="${esc(f)}"${f === c.fecha ? ' selected' : ''}>${esc(fmtFechaDMY(f))}</option>`).join('')}</select>
      <p>${exCuantos(c.comparaciones.length, 'comparación', 'comparaciones')}, ${exCuantos(filas.length, 'descuadre', 'descuadres')}</p>
    </div>
    ${con.map(x => `<section class="ex-caja">
      <h3>${esc(x.tienda_nombre)} <small>${esc(exHora(x.creado_en))}, ${x.origen === 'manual' ? `la hizo ${esc(x.por || 'un coordinador')}` : 'automática'}</small></h3>
      <table class="ex-tabla ex-tabla-d">
        <thead><tr><th>Producto</th><th>ID</th><th class="vc-num">Plataforma</th><th class="vc-num">Drive</th><th class="vc-num">Diferencia</th><th>Posible causa</th></tr></thead>
        <tbody>${filas.filter(d => d.x === x).sort((a, b) => Math.abs(b.drive - b.plataforma) - Math.abs(a.drive - a.plataforma)).map(d => {
          const dif = d.drive - d.plataforma;
          return `<tr class="ex-fila"><td class="ex-nombre"><b>${esc(d.nombre || `ID ${d.codigo}`)}</b></td>
            <td class="ex-id"><span class="ex-solo-movil">ID </span>${esc(d.codigo)}</td>
            <td class="vc-num" data-et="Plataforma">${exNum(d.plataforma)}</td><td class="vc-num" data-et="Drive">${exNum(d.drive)}</td>
            <td class="vc-num" data-et="Diferencia"><span class="ex-pill ex-${dif < 0 ? 'agotado' : 'bajo'}">${dif > 0 ? '+' : '−'}${exNum(Math.abs(dif))}</span></td>
            <td class="ex-causa">${esc(explicarDescuadre(d))}</td></tr>`;
        }).join('')}</tbody>
      </table></section>`).join('')}
    ${cuadran.length ? `<p class="ex-cuadra"><b>Cuadran:</b> ${esc(nombres(cuadran))}</p>` : ''}
    ${nuevas.length ? `<p class="ex-cuadra"><b>Primera carga, sin nada con qué comparar:</b> ${esc(nombres(nuevas))}</p>` : ''}
    <p class="vc-nota">Después de cada comparación la plataforma queda con lo que dice Drive. La posible causa es una orientación: no se puede saber con certeza.</p>`;
}

async function exCambiarDia(fecha) {
  const seq = exSeq;
  try {
    const r = await apiFetch('GET', `/api/tiendas?accion=inventario&fecha=${encodeURIComponent(fecha)}`);
    if (seq !== exSeq || !exDatos) return;
    exDatos.comparacion = r;
  } catch (e) {
    if (seq !== exSeq || e?.name === 'AbortError') return;
    notify(e.message || 'No se pudo cargar ese día', 'error');
  }
  renderComparacion();
  exEl('ex-fecha')?.focus();
}

/* ── Vista Tiendas: lectura de cada una y qué le resta el mercado ── */
function renderTiendas() {
  const { tiendas, inventarios, catalogo } = exDatos;
  const con = new Set(tiendas.map(t => t.id));
  const de = t => inventarios.filter(i => i.tienda_id === t.id).map(i => i.nombre);
  const filas = tiendas.map(t => {
    const notas = [t.error && `${exCuando(t.intento)}: ${t.error}`, t.fuera && `${exCuantos(t.fuera, 'fila de la hoja no se pudo usar', 'filas de la hoja no se pudieron usar')}.`, t.aviso,
      !de(t).length && 'Ningún inventario del mercado le descuenta.'].filter(Boolean);
    return `<tr class="ex-fila" data-tienda="${Number(t.id)}"><td class="ex-nombre"><b>${esc(t.nombre)}</b>${notas.map(n => `<small>${esc(n)}</small>`).join('')}</td>
      <td class="ex-de">${t.leido ? esc(exCuando(t.leido)) : 'Nunca'}</td><td class="vc-num" data-et="Productos">${exNum(t.productos)}</td>
      <td class="ex-est"><span class="ex-pill ex-${{ ok: 'bien', viejo: 'bajo', error: 'agotado' }[t.estado]}">${{ ok: 'Al día', viejo: 'Sin comparar', error: 'Falló la lectura' }[t.estado]}</span></td></tr>`;
  });
  // Primero los que no descuentan de ninguna tienda
  const enlaces = [...inventarios].sort((a, b) => !!a.tienda_id - !!b.tienda_id || a.nombre.localeCompare(b.nombre, 'es'));
  const sueltos = enlaces.filter(i => !i.tienda_id).length;
  exEl('ex-tiendas').innerHTML = `
    <div class="ex-caja">${tiendas.length ? `<table class="ex-tabla ex-tabla-t">
      <thead><tr><th>Tienda</th><th>Última comparación</th><th class="vc-num">Productos</th><th>Estado</th></tr></thead><tbody>${filas.join('')}</tbody></table>`
      : estadoVacio({ icono: 'lista', titulo: 'Ninguna tienda todavía', texto: 'Aparecen con la primera comparación.' })}</div>
    ${enlaces.length ? `<details class="ex-caja ex-enlaces"${sueltos ? ' open' : ''}>
      <summary>De qué tienda se descuenta cada inventario del mercado${sueltos ? ` <span class="ex-pill ex-bajo">${exNum(sueltos)} sin tienda</span>` : ''}</summary>
      <ul>${enlaces.map((i, n) => `<li><label for="ex-enl-${n}">${esc(i.nombre)}</label>
        <select class="ui-select" id="ex-enl-${n}" data-enlace="${n}"><option value="">Ninguna: no se descuenta</option>${catalogo.map(t =>
          `<option value="${Number(t.id)}"${t.id === i.tienda_id ? ' selected' : ''}>${esc(t.nombre)}${con.has(t.id) ? '' : ' (sin inventario)'}</option>`).join('')}</select></li>`).join('')}</ul>
    </details>` : ''}`;
  exEl('ex-tiendas').querySelectorAll('[data-enlace]').forEach(s => s.addEventListener('change', () => exEnlazar(enlaces[s.dataset.enlace], s)));
}

async function exEnlazar(inv, sel) {
  const tienda_id = Number(sel.value) || null;
  sel.disabled = true;
  try {
    await apiFetch('POST', '/api/tiendas?accion=enlazar', { inventario: inv.nombre, tienda_id });
    notify(tienda_id ? 'Listo: sus mercados ya descuentan de esa tienda' : 'Sus mercados ya no descuentan de ninguna tienda', 'success');
    await cargarExistencias();
  } catch (e) {
    sel.value = inv.tienda_id || '';
    notify(e.message || 'No se pudo guardar', 'error');
  } finally { sel.disabled = false; }
}

/* ── Comparar ahora ── */
// Una petición por tienda: así se ve el avance y una que falle no frena al resto
async function compararAhora() {
  if (exComparando || !exDatos) return;
  if (!exDatos.puede_comparar) {
    notify('Falta publicar el script de Google y poner INVENTARIO_SCRIPT_URL en Vercel (ver google/README.md)', 'warn', 8000);
    return;
  }
  if (!(await confirmar({ titulo: 'Comparar con Drive ahora',
    mensaje: 'Se lee el Drive de cada tienda, se anotan los descuadres y la plataforma queda igual a Drive. Hazlo cuando ya terminaron los descargues. El Drive no se modifica.',
    aceptar: 'Comparar' })) || exComparando || !exDatos) return;
  exComparando = true;
  const boton = exEl('ex-comparar'), progreso = exEl('ex-progreso');
  boton.disabled = true;
  const fallos = [];
  let descuadres = 0, hechas = 0;
  const sigue = () => exComparando;      // limpiarExistencias() la cancela al cerrar sesión
  try {
    progreso.textContent = 'Buscando las tiendas...';
    const { tiendas } = await apiFetch('POST', '/api/tiendas?accion=comparar', {});
    for (const [i, tienda] of tiendas.entries()) {
      if (!sigue()) return;
      progreso.textContent = `Comparando ${i + 1} de ${tiendas.length}: ${tienda}`;
      try {
        const r = await apiFetch('POST', '/api/tiendas?accion=comparar', { tienda });
        if (r.fallo) fallos.push(`${tienda}: ${r.fallo}`); else { hechas++; descuadres += r.descuadres || 0; }
      } catch (e) {
        if (e?.status === 401 || e?.status === 403) throw e;
        fallos.push(`${tienda}: ${e.message}`);
      }
    }
    if (!sigue()) return;
    if (hechas) notify(descuadres ? `${exCuantos(descuadres, 'descuadre', 'descuadres')} con Drive. La plataforma ya quedó actualizada.` : 'Todo cuadra con Drive', descuadres ? 'warn' : 'success', 8000);
    if (fallos.length) notify(`No se pudo comparar ${exCuantos(fallos.length, 'tienda', 'tiendas')}. ${fallos[0]}`, 'error', 10000);
    exVista = hechas ? 'comparacion' : exVista;
  } catch (e) {
    if (sigue() && e?.name !== 'AbortError') notify(e.message || 'No se pudo comparar', 'error', 8000);
  } finally {
    if (sigue()) {
      exComparando = false;
      progreso.textContent = '';
      boton.disabled = false;
      await cargarExistencias();
    }
  }
}

Object.assign(globalThis, { abrirExistencias, limpiarExistencias, cargarExistencias, exCambiarVista, exFiltrar, exOrdenar, exIrPagina,
  exFiltrosCambiaron, buscarExistencias, exCambiarDia, compararAhora });
