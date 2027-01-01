/* ══ HOY (pestaña inicial del panel de coordinador) ══
 * Lo que necesita atención en este momento, sin abrir pestaña por pestaña:
 * recepciones, avance del corte, etiquetas pendientes, conteos sin copiar a
 * Google Sheets, cierre de bodega, existencias y vencimientos.
 * GET /api/conteos?accion=hoy (permiso 'tab-hoy') trae solo los bloques cuya
 * pestaña puede ver el perfil; un bloque que falló llega como { error: true }.
 *
 * Usa lo de index.js (apiFetch, rcCalculo, rcCorto, RC_ORDEN, RC_RIESGO_HORAS),
 * cola-etiquetas.js (abrirColaDialogo), panel-vencimientos.js y shared/.
 * index.js llama a abrirHoy() al abrir la pestaña y a limpiarHoy() al cerrar
 * sesión o cambiar los permisos.
 */
const HOY_REFRESCO_MS = 2 * 60 * 1000;
const HOY_MAX_DETALLE = 5;
let hoySeq = 0;              // descarta respuestas viejas
let hoyEnCurso = false;
let hoyCargadoEn = 0;

/**
 * Qué cierres faltan, por bodega. Las bodegas salen de los cierres de los
 * últimos 30 días; un nombre que aparece una sola vez se toma por error de
 * tipeo, salvo que no haya ninguna habitual.
 *   - anterior: el último día laboral antes de hoy (si la bodega ya existía)
 *   - hoy: hecho, o pendiente, y si ya pasó la hora de salida, faltante
 */
function revisarCierres(cierres, hoy, ahoraMs, HL) {
  const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const sumar = (f, n) => new Date(Date.parse(f + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const horario = f => (HL.esFeriado(f) ? null : HL.HORARIO[new Date(f + 'T00:00:00Z').getUTCDay()] || null);

  let anterior = null;
  for (let i = 1; i <= 15 && !anterior; i++) if (horario(sumar(hoy, -i))) anterior = sumar(hoy, -i);
  const salida = horario(hoy)?.[1];
  const minutos = Math.floor((ahoraMs - Date.parse(hoy + 'T06:00:00Z')) / 60000);   // desde la medianoche de Costa Rica

  const porBodega = new Map();
  for (const c of cierres) {
    const k = norm(c.bodega);
    if (!porBodega.has(k)) porBodega.set(k, { bodega: c.bodega, cierres: [] });
    porBodega.get(k).cierres.push(c);
  }
  const todas = [...porBodega.values()];
  const habituales = todas.filter(b => b.cierres.length > 1);
  return {
    anterior, laboral: !!salida, yaCerro: !!salida && minutos >= salida,
    bodegas: (habituales.length ? habituales : todas).map(b => ({
      bodega: b.bodega,
      hoy: b.cierres.find(c => c.fecha === hoy) || null,
      faltaAnterior: !!anterior && b.cierres.some(c => c.fecha < anterior) && !b.cierres.some(c => c.fecha === anterior)
    })).sort((a, b) => a.bodega.localeCompare(b.bodega, 'es'))
  };
}

globalThis.HoyCore = { revisarCierres };

const hoyNum = n => Number(n || 0).toLocaleString('es-CR');
const hoyPlural = (n, uno, varios) => `${hoyNum(n)} ${n === 1 ? uno : varios}`;
const hoyDia = f => new Intl.DateTimeFormat('es-CR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(f + 'T12:00:00Z'));

/* Una línea del detalle: qué, un dato corto y cómo va (columnas alineadas) */
const hoyLinea = (que, dato, como) => `<b title="${esc(que)}">${esc(que)}</b><span class="hoy-dato">${esc(dato)}</span><span class="hoy-como">${esc(como)}</span>`;
const HOY_PESO = { alerta: 0, aviso: 1, neutro: 2 };

/* Cada bloque devuelve { titulo, tono, estado, nota, lineas: [html], accion: html }
 * tono: alerta (hay que actuar) | aviso | ok | neutro. null = no se muestra. */
const HOY_BLOQUES = {
  recepciones(lista, d) {
    const ahora = Date.parse(d.ahora);
    const items = lista.map(r => ({ r, c: rcCalculo(r, ahora) }));
    const n = tono => items.filter(x => x.c.tono === tono).length;
    const vencidas = n('vencida'), riesgo = n('riesgo'), espera = n('espera');
    const partes = [];
    if (vencidas) partes.push(hoyPlural(vencidas, 'vencida', 'vencidas'));
    if (riesgo) partes.push(`${hoyNum(riesgo)} por vencer`);
    if (espera) partes.push(`${hoyNum(espera)} sin ajuste`);
    const pend = items.filter(x => x.c.tono !== 'ok').sort((a, b) => (RC_ORDEN[a.c.tono] - RC_ORDEN[b.c.tono]) ||
      (a.c.tono === 'espera' ? b.c.desdeRecepcion - a.c.desdeRecepcion : a.c.restan - b.c.restan));
    const lineas = pend.slice(0, HOY_MAX_DETALLE).map(({ r, c }) => {
      const txt = c.tono === 'espera' ? `Sin ajuste hace ${rcCorto(c.desdeRecepcion)}`
        : c.tono === 'vencida' ? `Vencida hace ${rcCorto(-c.restan)}` : `Quedan ${rcCorto(c.restan)}`;
      return hoyLinea(r.tienda_nombre, hoyPlural(Number(r.cajas), 'caja', 'cajas'), txt);
    });
    if (pend.length > HOY_MAX_DETALLE) lineas.push(`<span>y ${hoyNum(pend.length - HOY_MAX_DETALLE)} más</span>`);
    if (!pend.length && lista.length) lineas.push(`<span>${hoyPlural(lista.length, 'abierta', 'abiertas')}, en plazo</span>`);
    return { titulo: 'Recepciones', tono: vencidas ? 'alerta' : partes.length ? 'aviso' : 'ok',
      estado: partes.join(', ') || (lista.length ? 'En plazo' : 'Sin recepciones abiertas'), lineas, nota: pend.length ? 'En horas laborables' : '',
      accion: '<a href="#/panel/recepciones">Ver recepciones</a>' };
  },

  cortes({ hoy: cortes, ultimo }) {
    if (!cortes.length) {
      return { titulo: 'Avance del corte', tono: 'neutro', estado: 'Sin corte hoy',
        lineas: ultimo ? [`<span>El último fue el ${esc(hoyDia(ultimo.fecha))}</span>`] : [], accion: '<a href="#/mercado">Abrir Mercado</a>' };
    }
    const lineas = cortes.map(c => {
      const pct = c.lineas ? Math.floor((c.alistadas / c.lineas) * 100) : 0;
      const nombre = c.horario || `Corte #${c.id}`;
      return `<a class="hoy-corte" href="#/mercado?corte=${Number(c.id)}">
        <b>${esc(nombre)}</b><span>${hoyNum(c.alistadas)} de ${hoyNum(c.lineas)} líneas (${pct}%)</span>
        <span class="hoy-barra" aria-hidden="true"><span style="width:${pct}%"></span></span></a>`;
    });
    const faltan = cortes.reduce((s, c) => s + Math.max(0, c.lineas - c.alistadas), 0);
    return { titulo: 'Avance del corte', tono: faltan ? 'aviso' : 'ok',
      estado: faltan ? `${hoyPlural(faltan, 'línea', 'líneas')} por alistar` : 'Todo alistado', lineas,
      accion: '<a href="#/mercado">Abrir Mercado</a>' };
  },

  etiquetas({ cola, conteos }) {
    const n = cola + conteos;
    const lineas = [];
    if (cola) lineas.push(`<span>${hoyNum(cola)} de la cola</span>`);
    if (conteos) lineas.push(`<span>${hoyNum(conteos)} de conteos</span>`);
    return { titulo: 'Etiquetas por imprimir', tono: n ? 'aviso' : 'ok',
      estado: n ? hoyPlural(n, 'pendiente', 'pendientes') : 'Sin pendientes', lineas,
      accion: n ? '<button type="button" onclick="abrirColaDialogo()">Ver la cola</button>' : '' };
  },

  sheets({ habilitado, pendientes }) {
    if (!habilitado) return null;
    return { titulo: 'Copia en Google Sheets', tono: pendientes ? 'aviso' : 'ok',
      estado: pendientes ? `${hoyPlural(pendientes, 'conteo', 'conteos')} sin copiar` : 'Al día', lineas: [],
      accion: pendientes ? '<a href="#/panel/conteos">Enviar pendientes</a>' : '' };
  },

  cierres(lista, d) {
    const accion = '<a href="#/panel/cierres">Ver cierres</a>';
    const titulo = 'Cierre de bodega';
    const r = revisarCierres(lista, d.hoy, Date.parse(d.ahora), HorarioLaboral);
    if (!r.bodegas.length) return { titulo, tono: 'aviso', estado: 'Sin cierres en los últimos 30 días', lineas: [], accion };
    const faltaAnterior = r.bodegas.filter(b => b.faltaAnterior), sinHoy = r.bodegas.filter(b => !b.hoy);
    const lineas = r.bodegas.map(b => {
      const partes = [];
      if (b.faltaAnterior) partes.push(`falta el del ${hoyDia(r.anterior)}`);
      if (b.hoy) partes.push(`hecho hoy por ${b.hoy.responsable} (${b.hoy.cumplidos}/${b.hoy.total})`);
      else if (r.laboral) partes.push(r.yaCerro ? 'falta el de hoy' : 'el de hoy está pendiente');
      return `<b>${esc(b.bodega)}</b> <span>${esc(partes.join('; ') || 'al día')}</span>`;
    });
    const alerta = faltaAnterior.length || (r.yaCerro && sinHoy.length);
    return { titulo, tono: alerta ? 'alerta' : r.laboral && sinHoy.length ? 'neutro' : 'ok',
      estado: alerta ? 'Falta un cierre' : r.laboral && sinHoy.length ? 'Pendiente de hoy' : r.laboral ? 'Hecho' : 'Al día', lineas, accion };
  },

  existencias(r) {
    if (!r) return null;
    const { agotados_total: n, agotados, descuadres, con_error: fallas, fecha } = r;
    const partes = [];
    if (n) partes.push(`${hoyNum(n)} sin stock por los mercados`);
    if (descuadres) partes.push(hoyPlural(descuadres, 'descuadre', 'descuadres'));
    if (fallas) partes.push(hoyPlural(fallas, 'tienda sin leer', 'tiendas sin leer'));
    const lineas = agotados.map(a => hoyLinea(a.nombre || `ID ${a.codigo}`, a.tienda, a.existencia < 0 ? `Faltan ${hoyNum(-a.existencia)}` : 'Quedó en 0'));
    if (n > agotados.length) lineas.push(`<span>y ${hoyNum(n - agotados.length)} más</span>`);
    return { titulo: 'Existencias', tono: n ? 'alerta' : partes.length ? 'aviso' : 'ok', estado: partes.join(', ') || 'Cuadran con Drive', lineas,
      nota: fecha ? `Última comparación: ${hoyDia(fecha)}` : '', accion: '<a href="#/panel/existencias">Ver existencias</a>' };
  },

  vencimientos(conteos, d) {
    const lotes = agruparVencimientos(conteos, d.hoy);
    const yaVencidos = lotes.filter(l => l.dias < 0), vencidos = yaVencidos.length, pronto = lotes.filter(l => l.dias >= 0);
    const partes = [];
    if (vencidos) partes.push(hoyPlural(vencidos, 'lote vencido', 'lotes vencidos'));
    if (pronto.length) partes.push(`${hoyNum(pronto.length)} en 30 días`);
    // Los que vencieron hace menos y los que vencen primero
    const muestra = [...yaVencidos.slice(-2), ...pronto.slice(0, 3)];
    const lineas = muestra.map(l => hoyLinea(l.producto || `ID ${l.codigo}`, l.tienda, vcFaltan(l.dias)));
    if (lotes.length > muestra.length) lineas.push(`<span>y ${hoyNum(lotes.length - muestra.length)} más</span>`);
    return { titulo: 'Vencimientos', tono: vencidos ? 'alerta' : partes.length ? 'aviso' : 'ok',
      estado: partes.join(', ') || 'Nada vence en 30 días', lineas, accion: '<a href="#/panel/vencimientos">Ver vencimientos</a>' };
  }
};

function renderHoy(d) {
  const bloques = Object.entries(HOY_BLOQUES).map(([k, armar]) => {
    if (d[k] === undefined) return null;          // el perfil no ve esa pestaña
    const b = d[k]?.error
      ? { titulo: { recepciones: 'Recepciones', cortes: 'Avance del corte', etiquetas: 'Etiquetas por imprimir', sheets: 'Copia en Google Sheets', cierres: 'Cierre de bodega', existencias: 'Existencias', vencimientos: 'Vencimientos' }[k],
          tono: 'aviso', estado: 'No se pudo consultar', lineas: [], accion: '' }
      : armar(d[k], d);
    return b && { k, ...b };
  }).filter(Boolean);
  const pintar = b => `<section class="hoy-bloque hoy-${b.tono}" data-bloque="${b.k}" aria-labelledby="hoy-t-${b.k}">
      <div class="hoy-que">
        <h3 id="hoy-t-${b.k}">${b.titulo}</h3>
        <p class="hoy-estado">${esc(b.estado)}</p>
        ${b.nota ? `<p class="hoy-nota">${esc(b.nota)}</p>` : ''}
      </div>
      ${b.lineas.length ? `<ul>${b.lineas.map(l => `<li>${l}</li>`).join('')}</ul>` : ''}
      ${b.accion ? `<div class="hoy-accion">${b.accion}</div>` : ''}
    </section>`;
  // Arriba lo que pide algo, lo más urgente primero; lo que está al día, en una franja
  const pide = bloques.filter(b => b.tono !== 'ok').sort((a, b) => HOY_PESO[a.tono] - HOY_PESO[b.tono]);
  const alDia = bloques.filter(b => b.tono === 'ok');
  const html = (pide.length ? `<div class="hoy-lista">${pide.map(pintar).join('')}</div>` : '') +
    (alDia.length ? `<h2 class="hoy-sub">Al día</h2><div class="hoy-aldia">${alDia.map(pintar).join('')}</div>` : '');
  const cont = document.getElementById('hoy-bloques');
  // Repintar solo si cambió: no le quita el foco a un enlace en cada refresco
  if (cont._html !== html) { cont.innerHTML = html; cont._html = html; }
  const hora = new Intl.DateTimeFormat('es-CR', { timeZone: 'America/Costa_Rica', hour: 'numeric', minute: '2-digit' }).format(new Date(d.ahora));
  const dia = hoyDia(d.hoy);
  document.getElementById('hoy-fecha').innerHTML = `<strong>${esc(dia.charAt(0).toUpperCase() + dia.slice(1))}</strong> <span>Actualizado a las ${esc(hora)}</span>`;
}

function abrirHoy() {
  // La navegación puede llamarla dos veces seguidas: una sola consulta
  if (hoyEnCurso || Date.now() - hoyCargadoEn < 3000) return;
  cargarHoy();
}

function limpiarHoy() {
  hoySeq++;
  hoyEnCurso = false;
  hoyCargadoEn = 0;
  const cont = document.getElementById('hoy-bloques');
  cont.replaceChildren();
  cont._html = '';
  document.getElementById('hoy-fecha').textContent = '';
}

async function cargarHoy() {
  const seq = ++hoySeq;
  const cont = document.getElementById('hoy-bloques');
  hoyEnCurso = true;
  if (!cont._html) cont.innerHTML = '<p class="sg-vacio">Cargando...</p>';
  try {
    const d = await apiFetch('GET', '/api/conteos?accion=hoy');
    if (seq !== hoySeq) return;
    renderHoy(d);
    hoyCargadoEn = Date.now();
  } catch (e) {
    if (seq !== hoySeq || e?.name === 'AbortError') return;
    // Con datos en pantalla se dejan (con su hora) y se avisa ahí mismo
    if (cont._html) document.getElementById('hoy-fecha').textContent = 'No se pudo actualizar. Lo que ves es de la última consulta.';
    else cont.innerHTML = `<p class="sg-vacio sg-error">${esc(e.message || 'No se pudo cargar el resumen de hoy')}</p>`;
  } finally {
    if (seq === hoySeq) hoyEnCurso = false;
  }
}

Object.assign(globalThis, { abrirHoy, limpiarHoy, cargarHoy });

if (globalThis.document) {
  const refrescar = () => {
    if (document.hidden || !coordUnlocked || !puede('tab-hoy') || document.body.dataset.ruta !== 'panel') return;
    if (!document.getElementById('tab-hoy').classList.contains('active')) return;
    if (!hoyEnCurso && Date.now() - hoyCargadoEn >= HOY_REFRESCO_MS - 5000) cargarHoy();
  };
  setInterval(refrescar, HOY_REFRESCO_MS);
  document.addEventListener('visibilitychange', refrescar);
}
