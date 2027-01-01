// Shell de la SPA: riel persistente, encabezado de página, router por hash y
// vistas. La lógica de negocio sigue en index.js (generador, impresión,
// panel) y en cada módulo; aquí solo se orquesta la navegación.
import * as bus from './nucleo/bus.js';
import { crearRouter } from './nucleo/router.js';
import * as vistas from './nucleo/vistas.js';
import { vistaModulo, MODULOS, alCambiarParametros } from './modulos.js';

// Los módulos cargados dentro del shell no arrancan solos (ver montar() en cada uno)
globalThis.__EFFI_SHELL__ = true;

const $ = id => document.getElementById(id);

// ── Registro de rutas ─────────────────────────────────────────────────────
const RUTAS = {
  generador: { titulo: 'Generador de etiquetas', sub: 'Configura el rótulo y valida la vista previa antes de imprimir.', movil: 'Etiquetas · Bodega' },
  masiva: { titulo: 'Impresión masiva', sub: 'Elige una tienda y cuántas etiquetas imprimir de cada producto.', movil: 'Impresión masiva' },
  rotulo: { titulo: 'Rótulo', sub: 'Diseña e imprime rótulos de estantería en hoja Carta o A4.', movil: 'Rótulo' },
  panel: { titulo: 'Panel de coordinador', sub: 'Inventario, configuración, usuarios y seguimiento de la bodega.', movil: 'Panel de coordinador' },
  ...Object.fromEntries(Object.entries(MODULOS).map(([k, m]) => [k, { titulo: m.titulo, sub: m.sub, movil: m.movil || m.titulo, modulo: true }])),
};

// Subrutas del panel: #/panel/<slug> <-> pestaña de index.js
const PANEL_TABS = {
  hoy: 'tab-hoy', vencimientos: 'tab-vencimientos', existencias: 'tab-existencias',
  productos: 'tab-add-item', tiendas: 'tab-add-tienda', inventario: 'tab-manage', configuracion: 'tab-config',
  usuarios: 'tab-users', bitacora: 'tab-bitacora', devoluciones: 'tab-devol', conteos: 'tab-conteos',
  impresion: 'tab-impresion', recepciones: 'tab-recepciones', cierres: 'tab-cierres', salidas: 'tab-salidas',
};
const SLUG_DE_TAB = Object.fromEntries(Object.entries(PANEL_TABS).map(([s, t]) => [t, s]));

// ── Envolturas de funciones de index.js (avisos al shell, sin cambiar su lógica) ──
function envolver(nombre, despues) {
  const orig = window[nombre];
  if (typeof orig !== 'function') return;
  window[nombre] = function (...args) {
    const r = orig.apply(this, args);
    if (r && typeof r.then === 'function') return r.then(v => { despues(args, v); return v; });
    despues(args, r);
    return r;
  };
}
envolver('loadData', () => bus.emit('inventario:actualizado'));
envolver('showOfflineBanner', () => pintarConexion(false));
envolver('hideOfflineBanner', () => pintarConexion(true));
envolver('updateBulkCount', () => {
  document.querySelectorAll('#bulk-list .bulk-item[data-id]').forEach(row => {
    try { row.classList.toggle('con-cantidad', (bulkQty.get(row.dataset.id) || 0) > 0); } catch {}
  });
});
envolver('rotuloActualizar', () => {
  try {
    const c = rotuloCfg, h = ROTULO_HOJAS[c.hoja] || ROTULO_HOJAS.carta;
    const vertical = c.orientacion === 'vertical';
    const [a, b] = vertical ? [h.h, h.w] : [h.w, h.h];
    const cm = v => (Math.round(v) / 10).toFixed(1);
    $('rotulo-hoja-titulo').textContent = `${h.etiqueta ? h.nombre : 'Hoja ' + (c.hoja === 'a4' ? 'A4' : 'carta')} ${vertical ? 'vertical' : 'horizontal'}`;
    $('rotulo-hoja-medidas').textContent = `${cm(a)} × ${cm(b)} cm`;
  } catch {}
});
envolver('switchTab', ([tab]) => {
  if (router?.actual?.ruta === 'panel' && SLUG_DE_TAB[tab] && document.getElementById(tab)?.classList.contains('active')) {
    router.sincronizar({ sub: SLUG_DE_TAB[tab] });
  }
});

// ── Vistas locales (su DOM ya está en index.html) ─────────────────────────
const vistaGenerador = {
  id: 'generador',
  montar(raiz, ctx) {
    const sel = $('select-formato');
    const tarjetas = [...raiz.querySelectorAll('.ui-radio-card[data-formato]')];
    const pill = $('gen-formato-pill');
    const pintarFormato = () => {
      tarjetas.forEach(t => {
        const on = t.dataset.formato === sel.value;
        t.setAttribute('aria-checked', String(on));
        t.tabIndex = on ? 0 : -1;
      });
      pill.textContent = sel.options[sel.selectedIndex]?.text || '';
    };
    tarjetas.forEach((t, i) => {
      ctx.escuchar(t, 'click', () => {
        if (sel.value === t.dataset.formato) return;
        sel.value = t.dataset.formato;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      ctx.escuchar(t, 'keydown', e => {
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!d) return;
        e.preventDefault();
        const sig = tarjetas[(i + d + tarjetas.length) % tarjetas.length];
        sig.focus(); sig.click();
      });
    });
    ctx.escuchar(sel, 'change', pintarFormato);
    pintarFormato();

    // Vista previa: la etiqueta se dibuja a su tamaño real (4 in = 384 px) y se
    // reduce para caber en el escenario, así nada cambia de renglón en pantalla.
    // Al imprimir no se aplica (la regla que usa --etq-zoom es solo de pantalla).
    const hoja = raiz.querySelector('.gen-hoja');
    const escalar = () => {
      if (hoja.clientWidth) hoja.style.setProperty('--etq-zoom', Math.min(1, Math.floor(hoja.clientWidth / 384 * 1000) / 1000));
    };
    new ResizeObserver(escalar).observe(hoja);

    // Celular: pestañas Configurar / Vista previa y resumen del producto
    const grid = $('gen-grid');
    const tabC = $('gen-tab-config'), tabV = $('gen-tab-vista');
    const mostrar = panel => {
      grid.dataset.panel = panel;
      tabC.setAttribute('aria-selected', String(panel === 'config'));
      tabV.setAttribute('aria-selected', String(panel === 'vista'));
    };
    ctx.escuchar(tabC, 'click', () => mostrar('config'));
    ctx.escuchar(tabV, 'click', () => mostrar('vista'));

    const resumen = () => {
      const t = $('select-tienda'), p = $('select-producto');
      const hay = !!p.value;
      $('gen-resumen').hidden = !hay;
      if (!hay) return;
      $('gen-resumen-prod').textContent = p.options[p.selectedIndex]?.text || '';
      $('gen-resumen-meta').textContent = [sel.options[sel.selectedIndex]?.text.split(' (')[0], t.options[t.selectedIndex]?.text].filter(Boolean).join(' · ');
      const sid = $('select-id');
      $('gen-resumen-id').textContent = sid.options[sid.selectedIndex]?.text?.replace(/[^\d]/g, '') || '';
    };
    // Después de que index.js sincronice producto e ID
    ['select-tienda', 'select-producto', 'select-id', 'select-formato'].forEach(id => ctx.escuchar($(id), 'change', () => setTimeout(resumen, 0)));
  },
};

const vistaMasiva = {
  id: 'masiva',
  montar() { if (hayInventario()) openBulk(); },
  activar() {
    // El inventario carga después del shell: si la lista de tiendas aún está vacía, llenarla
    if ($('bulk-select-tienda').options.length <= 1 && hayInventario()) openBulk();
  },
};

let rotuloAbierto = false;
const vistaRotulo = {
  id: 'rotulo',
  activar() {
    if (!rotuloAbierto) { openRotulo(); rotuloAbierto = true; }
    else rotuloActualizar();
  },
};

let rutaTrasLogin = null;
const vistaPanel = {
  id: 'panel',
  montar(raiz, ctx) {
    ctx.escuchar($('panel-iniciar'), 'click', () => { rutaTrasLogin = { ruta: 'panel', sub: router.actual?.sub }; openPinModal(); });
    document.querySelector('#coord-panel .coord-tabs')?.classList.add('ui-tabs');
  },
  activar(ctx, destino) {
    if (!sesionActiva()) {
      rutaTrasLogin = destino;
      // Con una sesión guardada, index.js la restaura en un momento: esperar
      // a que lo haga en vez de pedir la contraseña
      if (!localStorage.getItem('effi_coord_session_v1')) openPinModal();
      return;
    }
    const tab = PANEL_TABS[destino.sub];
    if (tab && !$(tab)?.classList.contains('active')) switchTab(tab);
    else if (!tab) {
      const activa = document.querySelector('.coord-tabs .tab-btn.active:not(.rol-oculto)');
      if (activa) router.sincronizar({ sub: SLUG_DE_TAB[activa.dataset.tab] || '' });
    }
    // "Hoy" es la pestaña inicial (ya viene activa, sin pasar por switchTab) y
    // al volver al panel tiene que mostrar lo de este momento
    if ($('tab-hoy').classList.contains('active') && puede('tab-hoy')) {
      abrirHoy();
    }
    if (typeof cargarPerfil === 'function') cargarPerfil();
  },
};

// ── Registro y montaje ────────────────────────────────────────────────────
for (const v of [vistaGenerador, vistaMasiva, vistaRotulo, vistaPanel]) {
  vistas.registrar(v, document.querySelector(`.vista[data-vista="${v.id}"]`));
}
const contModulos = $('vistas-modulos');
for (const id of Object.keys(MODULOS)) {
  const raiz = document.createElement('section');
  raiz.className = 'vista vista-modulo';
  raiz.dataset.vista = id;
  raiz.hidden = true;
  contModulos.appendChild(raiz);
  vistas.registrar(vistaModulo(id), raiz);
}

// ── Encabezado de página y riel ───────────────────────────────────────────
let primera = true;
function pintarRuta(destino) {
  const r = RUTAS[destino.ruta];
  $('page-titulo').textContent = r.titulo;
  // Sin subtítulos que expliquen lo evidente: solo el saludo del panel, que es un dato
  $('page-sub').textContent = destino.ruta === 'panel' ? ($('coord-saludo')?.textContent || '') : '';
  // Celular: la barra superior muestra el nombre de la pantalla (la marca ya está en el menú)
  document.querySelector('.topbar-nombre').textContent = r.titulo;
  $('topbar-sub').textContent = '';
  document.title = `${r.titulo} · Efficommerce`;
  document.body.dataset.ruta = destino.ruta;
  document.querySelectorAll('.rail .ui-nav-item').forEach(a => {
    if (a.dataset.ruta === destino.ruta) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.querySelectorAll('.rail .ui-nav-item [data-icono]').forEach(i => {
    const on = i.closest('.ui-nav-item').getAttribute('aria-current') === 'page';
    if (on !== i.hasAttribute('data-relleno')) { i.toggleAttribute('data-relleno', on); }
  });
  pintarIconosDS(document.querySelector('.rail'));
  // Si el menú no cabe entero, la pantalla actual queda siempre a la vista
  const activo = document.querySelector('.rail .ui-nav-item[aria-current="page"]');
  if (activo) {
    const nav = document.querySelector('.rail-nav');
    const a = activo.getBoundingClientRect(), n = nav.getBoundingClientRect();
    if (a.bottom > n.bottom - 8) nav.scrollTop += a.bottom - n.bottom + 16;
    else if (a.top < n.top + 8) nav.scrollTop -= n.top - a.top + 16;
  }
  $('anuncio-ruta').textContent = r.titulo;
  if (!primera) $('page-titulo').focus({ preventScroll: true });
  primera = false;
  window.scrollTo({ top: 0 });
}

function hayInventario() {
  try { return !!appData?.tiendas?.length; } catch { return false; }
}
function sesionActiva() {
  try { return !!coordUnlocked; } catch { return false; }
}

const corteValido = id => /^[1-9]\d*$/.test(id || '') && Number.isSafeInteger(Number(id));

const router = crearRouter({
  resolver(p) {
    if (!Object.hasOwn(RUTAS, p.ruta)) return null;
    let sub = p.sub;
    if (p.ruta === 'panel' && sub && !Object.hasOwn(PANEL_TABS, sub)) sub = '';
    if (p.ruta !== 'panel') sub = '';
    const params = {};
    if (p.ruta === 'mercado' && corteValido(p.params.corte)) params.corte = p.params.corte;
    return { ruta: p.ruta, sub, params };
  },
  async antesDeSalir(destino) {
    const actual = router.actual;
    if (!actual || actual.ruta === destino.ruta) return true;
    const msg = vistas.cambiosSinGuardar(actual.ruta);
    if (!msg) return true;
    return confirmar({ titulo: 'Hay cambios sin guardar', mensaje: `${msg} Si sales de esta pantalla quedan aquí, sin perderse, hasta que vuelvas.`, aceptar: 'Salir de todos modos', cancelar: 'Seguir aquí' });
  },
  async alCambiar(destino) {
    cerrarCajon();
    // Reporte es solo para coordinadores: sin sesión se pide iniciarla
    // (su página independiente redirigiría a "/" y recargaría la app)
    if (destino.ruta === 'reporte' && sesionActiva() && !puede('nav-reporte')) {
      router.reemplazar({ ruta: 'generador' });
      return;
    }
    if (destino.ruta === 'reporte' && !sesionActiva() && !(typeof hasActiveSession === 'function' && hasActiveSession())) {
      rutaTrasLogin = destino;
      router.reemplazar({ ruta: 'generador' });
      openPinModal();
      return;
    }
    pintarRuta(destino);
    try {
      if (!(await vistas.activar(destino.ruta, destino))) return;
    } catch (err) {
      if (router.actual !== destino) return;
      console.error(err);
      notify('No se pudo abrir esta pantalla. Vuelve a intentarlo.', 'error');
    }
    bus.emit('ruta:cambio', destino);
  },
});

// ── Sesión de coordinador en el riel (selector Operario / Coordinador) ────
const btnCoord = $('btn-coord-toggle');
const btnOper = $('rol-operario');
btnCoord.removeAttribute('onclick');
btnCoord.addEventListener('click', () => {
  if (sesionActiva()) router.ir({ ruta: 'panel', sub: router.actual?.ruta === 'panel' ? router.actual.sub : '' });
  else { rutaTrasLogin = { ruta: 'panel' }; openPinModal(); }
});
async function salirCoordinador() {
  if (!sesionActiva()) return;
  const ok = await confirmar({ titulo: '¿Cerrar la sesión de coordinador?', mensaje: 'Vuelves al modo operario. Para entrar de nuevo necesitas tu correo y contraseña.', aceptar: 'Cerrar sesión', cancelar: 'Cancelar' });
  if (ok) lockCoord();
}
btnOper.addEventListener('click', salirCoordinador);
$('rail-salir').addEventListener('click', salirCoordinador);

function pintarSesion() {
  const on = sesionActiva();
  document.body.classList.toggle('coord-activo', on);
  btnCoord.setAttribute('aria-pressed', String(on));
  btnOper.setAttribute('aria-pressed', String(!on));
  const saludo = ($('coord-saludo')?.textContent || '').replace(/^Hola,\s*/, '');
  const rol = ($('coord-badge')?.textContent || '').trim();
  $('rail-estado-sesion').hidden = !on;
  $('rail-usuario').textContent = on ? [saludo, rol && rol.charAt(0) + rol.slice(1).toLowerCase()].filter(Boolean).join(' · ') || 'Coordinador' : '';
  if (router.actual?.ruta === 'panel') $('page-sub').textContent = on ? ($('coord-saludo')?.textContent || '') : '';
}
new MutationObserver(() => {
  pintarSesion();
  if (!sesionActiva() && (router.actual?.ruta === 'panel' || router.actual?.ruta === 'reporte')) router.reemplazar({ ruta: 'generador' });
  bus.emit('sesion:cambio', sesionActiva());
}).observe(btnCoord, { attributes: true, attributeFilter: ['class'] });
new MutationObserver(pintarSesion).observe($('coord-badge'), { childList: true, characterData: true, subtree: true });
new MutationObserver(pintarSesion).observe($('coord-saludo'), { childList: true, characterData: true, subtree: true, attributes: true });
document.addEventListener('effi:sesion-cerrada', () => {
  const ruta = router.actual?.ruta;
  vistas.desmontar('reporte');
  vistas.desmontar('mercado');
  // Los formularios públicos no heredan la sesión del coordinador.
  if (['panel', 'reporte', 'mercado'].includes(ruta)) router.reemplazar({ ruta: 'generador' });
});

window.addEventListener('effi:credenciales-expiradas', () => {
  if (sesionActiva()) lockCoord();
});
window.addEventListener('effi:permiso-revocado', () => {
  if (sesionActiva()) refrescarPerfil();
});

let podiaGestionarMercado;
document.addEventListener('effi:perfil', () => {
  if (!puede('nav-reporte')) {
    vistas.desmontar('reporte');
    if (router.actual?.ruta === 'reporte') router.reemplazar({ ruta: 'generador' });
  }
  const gestion = puede('mercado-gestion');
  if (podiaGestionarMercado !== undefined && podiaGestionarMercado !== gestion) {
    const estabaActivo = vistas.idActiva() === 'mercado';
    vistas.desmontar('mercado');
    if (estabaActivo) router.ir(router.actual);
  }
  podiaGestionarMercado = gestion;
});

// Inicio de sesión desde el modal: index.js marca el panel como visible
new MutationObserver(() => {
  if (!$('coord-panel').classList.contains('visible')) return;
  $('coord-panel').classList.remove('visible');
  const destino = rutaTrasLogin || { ruta: 'panel' };
  rutaTrasLogin = null;
  router.ir(destino);
}).observe($('coord-panel'), { attributes: true, attributeFilter: ['class'] });

// ── Estado de conexión (pie del riel y encabezado) ────────────────────────
function pintarConexion(enLinea) {
  $('rail-estado-txt').textContent = enLinea ? 'En línea' : 'Sin conexión';
  $('rail-estado-val').classList.toggle('mal', !enLinea);
  const badge = $('estado-sistema');
  badge.classList.toggle('ui-badge-exito', enLinea);
  badge.classList.toggle('ui-badge-alerta', !enLinea);
  $('estado-sistema-txt').textContent = enLinea ? 'Sistema activo' : 'Sin conexión';
  const tb = $('topbar-estado');
  tb.classList.toggle('ui-badge-exito', enLinea);
  tb.classList.toggle('ui-badge-alerta', !enLinea);
  tb.lastElementChild.textContent = enLinea ? 'Activo' : 'Sin conexión';
}

// ── Cajón del riel (tablet y celular) ─────────────────────────────────────
const menuMovil = matchMedia('(max-width: 1023px)');
const riel = $('rail');
const botonMenu = $('topbar-menu');

function abrirCajon() {
  if (!menuMovil.matches) return;
  riel.inert = false;
  document.body.classList.add('rail-abierto');
  $('rail-velo').hidden = false;
  botonMenu.setAttribute('aria-expanded', 'true');
  (riel.querySelector('.ui-nav-item[aria-current="page"]') || $('rail-cerrar')).focus();
}
function cerrarCajon(restaurarFoco = false) {
  const abierto = document.body.classList.contains('rail-abierto');
  if (menuMovil.matches && (restaurarFoco && abierto || riel.contains(document.activeElement))) {
    botonMenu.focus();
  }
  document.body.classList.remove('rail-abierto');
  $('rail-velo').hidden = true;
  botonMenu.setAttribute('aria-expanded', 'false');
  riel.inert = menuMovil.matches;
}
botonMenu.addEventListener('click', abrirCajon);
$('rail-cerrar').addEventListener('click', () => cerrarCajon(true));
$('rail-velo').addEventListener('click', () => cerrarCajon(true));
document.addEventListener('keydown', e => {
  if (!document.body.classList.contains('rail-abierto')) return;
  if (e.key === 'Escape') { cerrarCajon(true); return; }
  if (e.key !== 'Tab') return;
  const controles = [...riel.querySelectorAll('a[href], button:not([disabled])')]
    .filter(el => el.tabIndex >= 0 && el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
  const indice = controles.indexOf(document.activeElement);
  const limite = e.shiftKey ? indice <= 0 : indice < 0 || indice === controles.length - 1;
  if (!limite) return;
  e.preventDefault();
  (e.shiftKey ? controles.at(-1) : controles[0])?.focus();
});
menuMovil.addEventListener('change', () => cerrarCajon());
cerrarCajon();

// Cerrar la pestaña con cambios sin guardar en alguna vista montada
window.addEventListener('beforeunload', e => {
  if (vistas.cambiosSinGuardar()) { e.preventDefault(); e.returnValue = ''; }
});

bus.on('sesion:cambio', on => {
  if (on && router.actual?.ruta === 'panel') vistaPanel.activar(null, router.actual);
});

// Rutas que necesitan el inventario recién cargado
bus.on('inventario:actualizado', () => {
  if (router.actual?.ruta === 'masiva') vistaMasiva.activar();
});

// Un módulo cambió su URL propia (p. ej. Mercado abre un corte): llevarla al hash
alCambiarParametros((id, params) => {
  if (router.actual?.ruta !== id) return;
  const limpios = {};
  if (id === 'mercado' && corteValido(params.corte)) limpios.corte = params.corte;
  router.sincronizar({ params: limpios });
});

// ── Arranque ──────────────────────────────────────────────────────────────
pintarIconosDS(document);
pintarSesion();
router.iniciar();

// Para las pruebas y la depuración
window.__shell = { router, vistas, bus };
