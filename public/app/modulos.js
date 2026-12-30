// Módulos que se abren dentro del shell. Cada uno sigue existiendo como
// página propia (mismas URL, ?vincular=, ?corte=) para los celulares
// vinculados y los marcadores.
//
// Vista nativa: se trae el HTML de la página del módulo, su CSS se acota a la
// vista ([data-vista="x"]) y su código (envuelto en montar(entorno), ver el
// inicio de cada módulo) corre con un `document` y un `window` que buscan
// dentro de la vista y registran sus listeners y temporizadores para
// limpiarlos al desmontar. La lógica del módulo no cambia.
//
// Iframe (excepción justificada): StockForge (6000 líneas con globales que
// chocan con index.js y defectos de integridad pendientes), Manifiesto (4
// archivos que comparten globales y pdf.js 2.16, que choca con el 3.11 de
// Alistamiento) y Trazabilidad (archivo único que debe abrir en file://).
import * as vistas from './nucleo/vistas.js';

export const MODULOS = {
  alistamiento: { titulo: 'Alistamiento', sub: 'Filtra el PDF de guías con el Excel del alistamiento e imprime por guía o por producto.', url: '/alistamiento/alistamiento.html' },
  recepcion: { titulo: 'Recepción de mercancía', sub: 'Registra cada ingreso de mercancía con su foto y avisa por WhatsApp.', url: '/recepcion/recepcion.html', movil: 'Recepción' },
  conteos: { titulo: 'Conteos', sub: 'Registra el conteo de cada producto con medidas, lote, vencimiento y foto.', url: '/conteos/conteos.html' },
  mercado: { titulo: 'Mercado y alistamiento', sub: 'Calcula el mercado del corte, repártelo por persona y marca lo alistado.', url: '/mercado/mercado.html', movil: 'Mercado' },
  almacen: { titulo: 'Gestión de almacén', sub: 'Mapa de ubicaciones, existencias y traslados entre celdas.', url: '/stockforge/almacen4.html', movil: 'Almacén', iframe: true },
  manifiestos: { titulo: 'Gestión de manifiestos', sub: 'Compara el manifiesto de la transportadora con las guías escaneadas.', url: '/manifiesto/manifiesto.html', movil: 'Manifiestos', iframe: true },
  devoluciones: { titulo: 'Gestión de devoluciones', sub: 'Marca con la pistola las guías devueltas y exporta el registro.', url: '/devoluciones/devoluciones.html', movil: 'Devoluciones' },
  cierre: { titulo: 'Cierre de bodega', sub: 'Lista de verificación diaria del cierre, con firma del responsable.', url: '/cierre/cierre.html', movil: 'Cierre de bodega' },
  trazabilidad: { titulo: 'Trazabilidad', sub: 'Cruza Base, Movimientos y Devoluciones para encontrar diferencias.', url: '/trazabilidad.html', iframe: true },
  reporte: { titulo: 'Reporte distribuidor', sub: 'Salidas por tienda y proveedor cruzadas con el catálogo de productos.', url: '/reporte/reporte_distribuidor_proveedor.html', movil: 'Reporte' },
};

let alCambiarParams = () => {};
export function alCambiarParametros(fn) { alCambiarParams = fn; }

export function vistaModulo(id) {
  return MODULOS[id].iframe ? vistaIframe(id) : vistaNativa(id);
}

// Estilo que el shell pone dentro de los módulos en iframe (mismo origen)
const CSS_INCRUSTADO = `
  :is(html, .guias-table-wrapper, .vp, .tbl-wrap) {
    scrollbar-width: thin;
    scrollbar-color: var(--border2, var(--ds-outline, #757684)) transparent;
  }
  @supports not (scrollbar-width: thin) {
    :is(html, .guias-table-wrapper, .vp, .tbl-wrap)::-webkit-scrollbar { width: 6px; height: 6px; }
    :is(html, .guias-table-wrapper, .vp, .tbl-wrap)::-webkit-scrollbar-track { background: transparent; }
    :is(html, .guias-table-wrapper, .vp, .tbl-wrap)::-webkit-scrollbar-thumb {
      background: var(--border2, var(--ds-outline, #757684));
      border-radius: 99px;
    }
    :is(html, .guias-table-wrapper, .vp, .tbl-wrap)::-webkit-scrollbar-button { display: none; }
  }
  .app-header { display: none !important; }
  html, body { background: transparent !important; }
  body { padding: 0 !important; margin: 0 !important; min-height: 0 !important; }
  .app-container { max-width: none !important; margin: 0 !important; background: transparent !important;
    border: 0 !important; border-radius: 0 !important; box-shadow: none !important; overflow: visible !important; }
  .main-contenido > .section-header:first-child,
  .dashboard-section > .section-header:first-child { display: none !important; }
  .main-contenido > .section-content, .dashboard-content { padding-left: 0 !important; padding-right: 0 !important; padding-top: 0 !important; }
  .dashboard-section { border: 0 !important; box-shadow: none !important; background: transparent !important; }
`;

// Campo de escaneo de cada módulo: se enfoca al abrir o volver a la vista para
// que la pistola escriba ahí. Solo con puntero fino (computadora): en celulares
// y tabletas enfocar abriría el teclado virtual sin que nadie lo pida.
const CAMPO_ESCANEO = { manifiestos: '#scanInput', devoluciones: '#guiaInput' };
export function enfocarEscaneo(id) {
  const sel = CAMPO_ESCANEO[id];
  if (!sel || !matchMedia('(pointer: fine)').matches) return;
  requestAnimationFrame(() => {
    const e = vistas.obtener(id);
    if (!e?.raiz || e.raiz.hidden || vistas.idActiva() !== id) return;
    if (document.querySelector('dialog[open], #pin-overlay.show, #traslado-overlay.show')) return;
    const iframe = e.raiz.querySelector('iframe');
    let doc = document, raiz = e.raiz;
    if (iframe) { try { doc = iframe.contentDocument; raiz = doc; } catch { return; } }
    const campo = raiz?.querySelector(sel);
    if (!campo || campo.disabled) return;
    // No interrumpir a quien está escribiendo en otro campo ni un modal del módulo abierto
    const activo = doc.activeElement;
    if (activo && activo !== campo && activo !== doc.body && /^(INPUT|SELECT|TEXTAREA)$/.test(activo.tagName)) return;
    if (raiz.querySelector('dialog[open], .modal.show, .modal[style*="block"], .modal[style*="flex"]')) return;
    if (iframe) iframe.focus();
    campo.focus({ preventScroll: true });
  });
}

// ── Iframe del mismo origen, conservado vivo ──────────────────────────────
function vistaIframe(id) {
  const m = MODULOS[id];
  let iframe;
  function visibilidad(activa) {
    const d = iframe?.contentDocument;
    if (!d) return;
    d.documentElement.toggleAttribute('data-effi-vista-oculta', !activa);
    d.dispatchEvent(new Event('effi:visibilidad-vista'));
  }
  return {
    id,
    activar() { visibilidad(true); enfocarEscaneo(id); },
    desactivar() { visibilidad(false); },
    desmontar() { iframe?.remove(); iframe = null; },
    montar(raiz, ctx) {
      iframe = document.createElement('iframe');
      iframe.className = 'vista-modulo-iframe';
      iframe.title = m.titulo;
      // StockForge dentro del shell arranca en su tema claro (el del Design
      // System) si la persona nunca eligió uno; oscuro y daltónico siguen en Ajustes
      try { if (id === 'almacen' && !localStorage.getItem('sf_theme')) localStorage.setItem('sf_theme', 'light'); } catch {}
      iframe.src = `${m.url}?embebido=1`;
      // Mismo origen: dentro del shell la página del módulo pierde su "marco"
      // (cabecera propia, fondo, tarjeta exterior y título repetido) para que
      // no parezca una página dentro de otra, y "Volver" lleva al generador.
      // El iframe ocupa exactamente el alto disponible (shell.css), así hay un
      // solo desplazamiento y los modales internos (fixed) quedan a la vista.
      iframe.addEventListener('load', () => {
        try {
          const d = iframe.contentDocument, w = iframe.contentWindow;
          if (!d || w.location.origin !== location.origin) return;
          const st = d.createElement('style');
          st.textContent = CSS_INCRUSTADO;
          d.head.appendChild(st);
          d.documentElement.classList.add('effi-incrustado');
          w.goBackToApp = () => { location.hash = '#/generador'; };
          visibilidad(vistas.idActiva() === id);
          enfocarEscaneo(id);
        } catch (e) { console.warn('[shell] no se pudo adaptar el iframe', e); }
      }, { signal: ctx.signal });
      raiz.appendChild(iframe);
    },
  };
}

// ── Vista nativa ──────────────────────────────────────────────────────────
// La respuesta de una página puede incluir scripts del proveedor de hosting.
// Solo las dependencias de la aplicación pueden pasar al documento del shell.
const SHEETJS = 'https://cdn.sheetjs.com/xlsx-0.20.2/package/dist/xlsx.full.min.js';
const DOM_UTILS = '/shared/dom-utils.js';
const API = '/shared/api.js';
const DISPOSITIVO = '/shared/dispositivo.js';
const CONFIRMAR = '/shared/confirmar.js';
const ICONOS = '/shared/iconos.js';

const SCRIPTS_MODULO = {
  alistamiento: [SHEETJS, 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js', DOM_UTILS, ICONOS, '/mercado/mercado-core.js', 'alistamiento.js'],
  cierre: [DOM_UTILS, API, CONFIRMAR, DISPOSITIVO, '/shared/cierre-checklist.js', 'cierre.js'],
  conteos: [DOM_UTILS, API, DISPOSITIVO, 'conteos.js'],
  devoluciones: [SHEETJS, DOM_UTILS, ICONOS, CONFIRMAR, API, DISPOSITIVO, 'devoluciones.js'],
  mercado: [SHEETJS, DOM_UTILS, CONFIRMAR, API, DISPOSITIVO, '/shared/a11y.js', 'mercado-core.js', 'mercado.js'],
  recepcion: [DOM_UTILS, API, DISPOSITIVO, 'recepcion.js'],
  reporte: [SHEETJS, 'https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js',
    DOM_UTILS, ICONOS, 'reporte.js'],
};

function claveDependencia(url) {
  // Los scripts locales pueden llevar una versión de caché en el query.
  return url.origin === location.origin ? url.origin + url.pathname : url.href;
}

const scriptsCargados = new Map();
for (const [archivo, exportado] of [
  ['dom-utils', 'conectarAcciones'], ['api', 'apiRequestJSON'],
  ['confirmar', 'confirmar'], ['a11y', 'registrarModal'], ['cierre-checklist', 'CierreChecklist'],
]) {
  if (globalThis[exportado]) {
    scriptsCargados.set(new URL(`/shared/${archivo}.js`, location.origin).href, Promise.resolve());
  }
}

function cargarScript(url, el) {
  if (scriptsCargados.has(url.href)) return scriptsCargados.get(url.href);
  const p = new Promise((ok, mal) => {
    const s = document.createElement('script');
    s.src = url.href;
    for (const a of ['integrity', 'crossorigin', 'referrerpolicy']) {
      if (el.hasAttribute(a)) s.setAttribute(a, el.getAttribute(a));
    }
    s.onload = () => ok();
    s.onerror = () => {
      s.remove();
      scriptsCargados.delete(url.href);
      mal(new Error(`No se pudo cargar ${url.pathname}`));
    };
    document.head.appendChild(s);
  });
  scriptsCargados.set(url.href, p);
  return p;
}

/** Acota un CSS a la vista: body/html/:root pasan a ser la raíz de la vista.
 *  Un @page sin nombre vale para todo el documento (el margen de Mercado
 *  encogía las etiquetas 4×6): pasa a ser una página con nombre que solo usa
 *  esta vista. */
export function acotarCSS(texto, alcance) {
  const hoja = new CSSStyleSheet();
  hoja.replaceSync(texto.replace(/@import[^;]+;/g, ''));
  const sel = s => {
    s = s.trim();
    s = s.replace(/^(html|:root)(?=$|[\s,.:#[>+~])\s*/, '');
    if (!s) return alcance;
    if (/^body(?=$|[\s.:#[>+~])/.test(s)) return alcance + s.slice(4);
    return `${alcance} ${s}`;
  };
  const pagina = 'vista-' + alcance.replace(/^.*="|"\]$/g, '');
  let conPagina = false;
  const recorrer = reglas => {
    for (const r of reglas) {
      if (r instanceof CSSPageRule) {
        if (!r.selectorText || r.selectorText.startsWith(':')) { r.selectorText = pagina + r.selectorText; conPagina = true; }
      } else if (r instanceof CSSStyleRule) r.selectorText = r.selectorText.split(/,(?![^(]*\))/).map(sel).join(', ');
      else if (r.cssRules) recorrer(r.cssRules);
    }
  };
  recorrer(hoja.cssRules);
  if (conPagina) hoja.insertRule(`${alcance} { page: ${pagina}; }`, 0);
  return [...hoja.cssRules].map(r => r.cssText).join('\n');
}

function vistaNativa(id) {
  const m = MODULOS[id];
  const alcance = `[data-vista="${id}"]`;
  const base = new URL(m.url, location.origin);
  const permitidos = new Set(SCRIPTS_MODULO[id].map(src => claveDependencia(new URL(src, base))));
  let modulo;
  let contenedor;
  let antesDeSalir = [];   // handlers beforeunload del módulo
  let alSalir = [];        // handlers pagehide / unload
  let temporizadores = new Set();
  let intervalos = new Map();

  function crearEntorno(raiz, ctx, destino) {
    const doc = document;
    const activa = () => !ctx.signal.aborted && vistas.idActiva() === id;
    const envueltos = new WeakMap();
    const envolver = fn => {
      if (!envueltos.has(fn)) envueltos.set(fn, function (e) { if (activa()) return fn.call(this, e); });
      return envueltos.get(fn);
    };
    const opc = o => ({ ...(typeof o === 'boolean' ? { capture: o } : o || {}), signal: ctx.signal });

    const docProxy = new Proxy(doc, {
      get(t, p) {
        switch (p) {
          case 'getElementById': return i => raiz.querySelector('#' + CSS.escape(i));
          case 'hidden': return !activa() || t.hidden;
          case 'querySelector': return s => raiz.querySelector(s);
          case 'querySelectorAll': return s => raiz.querySelectorAll(s);
          case 'getElementsByClassName': return c => raiz.getElementsByClassName(c);
          case 'getElementsByTagName': return n => raiz.getElementsByTagName(n);
          case 'body': return raiz;
          case 'readyState': return 'complete';
          case 'addEventListener': return (tipo, fn, o) => {
            if (tipo === 'DOMContentLoaded' || tipo === 'readystatechange') { queueMicrotask(() => { if (!ctx.signal.aborted) fn.call(t, new Event(tipo)); }); return; }
            t.addEventListener(tipo, envolver(fn), opc(o));
          };
          case 'removeEventListener': return (tipo, fn, o) => t.removeEventListener(tipo, envueltos.get(fn) || fn, o);
        }
        const v = Reflect.get(t, p);
        return typeof v === 'function' ? v.bind(t) : v;
      },
      set(t, p, v) { if (p === 'title') return true; return Reflect.set(t, p, v); },
    });

    const winProxy = new Proxy(window, {
      get(t, p) {
        if (p === 'addEventListener') return (tipo, fn, o) => {
          if (tipo === 'beforeunload') { antesDeSalir.push(fn); return; }
          if (tipo === 'pagehide' || tipo === 'unload') { alSalir.push(fn); t.addEventListener(tipo, fn, opc(o)); return; }
          if (tipo === 'load') { queueMicrotask(() => { if (!ctx.signal.aborted) fn.call(t, new Event('load')); }); return; }
          t.addEventListener(tipo, fn, opc(o));
        };
        if (p === 'removeEventListener') return (tipo, fn, o) => {
          antesDeSalir = antesDeSalir.filter(f => f !== fn);
          alSalir = alSalir.filter(f => f !== fn);
          t.removeEventListener(tipo, fn, o);
        };
        if (p === 'document') return docProxy;
        if (p === 'location') return locProxy;
        if (p === 'history') return histProxy;
        const v = Reflect.get(t, p);
        return typeof v === 'function' && !/^[A-Z]/.test(String(p)) ? v.bind(t) : v;
      },
      set(t, p, v) { return Reflect.set(t, p, v); },
    });

    // La URL propia del módulo (p. ej. ?corte=12 en Mercado) vive en el hash del shell
    const pagina = new URL(m.url, location.origin);
    const params = new URLSearchParams(destino?.params || {});
    const locProxy = {
      get pathname() { return pagina.pathname; },
      get search() { const q = params.toString(); return q ? '?' + q : ''; },
      get hash() { return ''; },
      get origin() { return location.origin; },
      get host() { return location.host; },
      get hostname() { return location.hostname; },
      get protocol() { return location.protocol; },
      get href() { return location.origin + pagina.pathname + this.search; },
      set href(v) { location.href = v; },
      assign: u => location.assign(u),
      replace: u => location.replace(u),
      reload: () => location.reload(),
      toString() { return this.href; },
    };
    const histProxy = {
      replaceState(_s, _t, url) {
        const u = new URL(url ?? '', locProxy.href);
        for (const k of [...params.keys()]) params.delete(k);
        u.searchParams.forEach((v, k) => params.set(k, v));
        alCambiarParams(id, Object.fromEntries(params));
      },
      pushState(s, t, url) { this.replaceState(s, t, url); },
      back: () => history.back(),
      get state() { return null; },
    };

    return {
      document: docProxy,
      window: winProxy,
      location: locProxy,
      history: histProxy,
      signal: ctx.signal,
      fetch: (url, opts) => fetch(url, { ...opts, signal: ctx.signal }),
      apiRequestJSON: (path, opts) => apiRequestJSON(path, { ...opts, signal: ctx.signal }),
      setTimeout: (fn, ms, ...a) => { const h = setTimeout(() => { temporizadores.delete(h); typeof fn === 'function' && fn(...a); }, ms); temporizadores.add(h); return h; },
      clearTimeout: h => { temporizadores.delete(h); clearTimeout(h); },
      setInterval(fn, ms, ...args) {
        const id = Symbol();
        intervalos.set(id, ctx.intervalo(() => fn(...args), ms));
        return id;
      },
      clearInterval(id) {
        intervalos.get(id)?.();
        intervalos.delete(id);
      },
    };
  }

  return {
    id,
    async montar(raiz, ctx, destino) {
      contenedor = raiz.parentNode;
      raiz.innerHTML = '<div class="vista-cargando" aria-busy="true"><div class="ui-skeleton" style="height:96px"></div><div class="ui-skeleton" style="height:320px"></div></div>';

      const res = await fetch(m.url, { cache: 'no-cache', signal: ctx.signal });
      if (!res.ok) throw new Error(`No se pudo abrir ${m.url} (${res.status})`);
      const pagina = new DOMParser().parseFromString(await res.text(), 'text/html');

      // CSS propio del módulo, acotado a la vista (una sola vez)
      let estilo;
      if (!document.querySelector(`style[data-vista-css="${id}"]`)) {
        const textos = [];
        for (const l of pagina.querySelectorAll('link[rel="stylesheet"]')) {
          const u = new URL(l.getAttribute('href'), base);
          if (u.origin !== location.origin || u.pathname.startsWith('/shared/')) continue;
          const css = await fetch(u.pathname + u.search, { signal: ctx.signal });
          if (!css.ok) throw new Error(`No se pudo cargar ${u.pathname}`);
          textos.push(await css.text());
        }
        pagina.querySelectorAll('style').forEach(s => textos.push(s.textContent));
        const st = document.createElement('style');
        st.dataset.vistaCss = id;
        st.textContent = acotarCSS(textos.join('\n'), alcance);
        estilo = st;
      }

      // Respeta el orden y los atributos de las dependencias declaradas en el HTML.
      for (const script of pagina.querySelectorAll('script')) {
        script.remove();
        if (!script.getAttribute('src')) continue;
        let url;
        try { url = new URL(script.getAttribute('src'), base); } catch { continue; }
        if (!permitidos.has(claveDependencia(url))) continue;
        ctx.signal.throwIfAborted();
        await cargarScript(url, script);
      }
      const montarModulo = globalThis.EffiVistas?.[id];
      if (typeof montarModulo !== 'function') throw new Error(`El módulo ${id} no define su vista`);

      ctx.signal.throwIfAborted();
      if (estilo) document.head.appendChild(estilo);
      // Contenido de la página (sin scripts)
      raiz.replaceChildren();
      pagina.body.classList.forEach(c => raiz.classList.add(c));
      for (const n of [...pagina.body.childNodes]) {
        raiz.appendChild(document.importNode(n, true));
      }
      pintarIconosDS?.(raiz);

      modulo = montarModulo(crearEntorno(raiz, ctx, destino)) || {};
      conectarAcciones(raiz, modulo, () => { location.hash = '#/generador'; });
      // En pantallas táctiles el foco inicial del módulo abriría el teclado
      // virtual al solo navegar hasta la vista: se suelta
      if (!matchMedia('(pointer: fine)').matches && raiz.contains(document.activeElement)) document.activeElement.blur();
    },
    activar(ctx, destino) {
      const raiz = vistas.obtener(id).raiz;
      if (!raiz.isConnected) contenedor.appendChild(raiz);
      enfocarEscaneo(id);
      return modulo?.activar?.(destino);
    },
    desactivar() {
      const raiz = vistas.obtener(id).raiz;
      modulo?.desactivar?.();
      raiz.querySelectorAll('dialog[open]').forEach(d => d.close());
      // El formulario conserva su estado local y sus archivos. Fuera del
      // documento no comparte IDs, foco ni controles con la vista activa.
      raiz.remove();
    },
    desmontar() {
      for (const fn of alSalir) { try { fn(new Event('pagehide')); } catch (e) { console.error(e); } }
      temporizadores.forEach(clearTimeout);
      temporizadores = new Set(); intervalos = new Map(); antesDeSalir = []; alSalir = [];
      modulo = null;
      const raiz = vistas.obtener(id).raiz;
      raiz.replaceChildren();
      raiz.className = 'vista vista-modulo';
      delete raiz.dataset.imprimir;
      if (!raiz.isConnected) contenedor.appendChild(raiz);
    },
    sucio() {
      let msg = null;
      const ev = { preventDefault() { msg = msg || 'Hay cambios sin guardar.'; }, set returnValue(v) { if (v) msg = msg || 'Hay cambios sin guardar.'; }, get returnValue() { return ''; } };
      for (const fn of antesDeSalir) { try { const r = fn(ev); if (typeof r === 'string' && r) msg = msg || 'Hay cambios sin guardar.'; } catch {} }
      return msg;
    },
  };
}
