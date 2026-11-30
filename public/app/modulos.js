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
  recepcion: { titulo: 'Recepción de Mercancía', sub: 'Registra cada ingreso de mercancía con su foto y avisa por WhatsApp.', url: '/recepcion/recepcion.html', movil: 'Recepción' },
  conteos: { titulo: 'Conteos', sub: 'Registra el conteo de cada producto con medidas, lote, vencimiento y foto.', url: '/conteos/conteos.html' },
  mercado: { titulo: 'Mercado y Alistamiento', sub: 'Calcula el mercado del corte, repártelo por persona y marca lo alistado.', url: '/mercado/mercado.html', movil: 'Mercado' },
  almacen: { titulo: 'Gestión de Almacén', sub: 'Mapa de ubicaciones, existencias y traslados entre celdas.', url: '/stockforge/almacen4.html', movil: 'Almacén', iframe: true },
  manifiestos: { titulo: 'Gestión de Manifiestos', sub: 'Compara el manifiesto de la transportadora con las guías escaneadas.', url: '/manifiesto/manifiesto.html', movil: 'Manifiestos', iframe: true },
  devoluciones: { titulo: 'Gestión de Devoluciones', sub: 'Marca con la pistola las guías devueltas y exporta el registro.', url: '/devoluciones/devoluciones.html', movil: 'Devoluciones' },
  cierre: { titulo: 'Cierre de Bodega', sub: 'Lista de verificación diaria del cierre, con firma del responsable.', url: '/cierre/cierre.html', movil: 'Cierre de bodega' },
  trazabilidad: { titulo: 'Trazabilidad', sub: 'Cruza Base, Movimientos y Devoluciones para encontrar diferencias.', url: '/trazabilidad.html', iframe: true },
  reporte: { titulo: 'Reporte Distribuidor', sub: 'Salidas por tienda y proveedor cruzadas con el catálogo de productos.', url: '/reporte/reporte_distribuidor_proveedor.html', movil: 'Reporte' },
};

// Módulos cuyas páginas repiten id (f-tienda, btn-guardar, excelInput,
// toastContainer…): solo uno de cada familia queda montado a la vez.
const FAMILIAS = [['conteos', 'recepcion', 'cierre'], ['alistamiento', 'reporte', 'devoluciones']];

let alCambiarParams = () => {};
export function alCambiarParametros(fn) { alCambiarParams = fn; }

export function vistaModulo(id) {
  return MODULOS[id].iframe ? vistaIframe(id) : vistaNativa(id);
}

// Estilo que el shell pone dentro de los módulos en iframe (mismo origen)
const CSS_INCRUSTADO = `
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
  return {
    id,
    activar() { enfocarEscaneo(id); },
    montar(raiz, ctx) {
      const iframe = document.createElement('iframe');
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
          enfocarEscaneo(id);
        } catch (e) { console.warn('[shell] no se pudo adaptar el iframe', e); }
      }, { signal: ctx.signal });
      raiz.appendChild(iframe);
    },
  };
}

// ── Vista nativa ──────────────────────────────────────────────────────────
const scriptsCargados = new Map();   // ruta -> Promise
function cargarScript(url, el) {
  const clave = url.origin === location.origin ? url.pathname : url.href;
  if (scriptsCargados.has(clave)) return scriptsCargados.get(clave);
  const yaEsta = [...document.scripts].some(s => s.src && new URL(s.src).pathname === url.pathname && new URL(s.src).origin === url.origin);
  if (yaEsta) { const p = Promise.resolve(); scriptsCargados.set(clave, p); return p; }
  const p = new Promise((ok, mal) => {
    const s = document.createElement('script');
    s.src = url.origin === location.origin ? url.pathname + url.search : url.href;
    for (const a of ['integrity', 'crossorigin', 'referrerpolicy']) if (el.hasAttribute(a)) s.setAttribute(a, el.getAttribute(a));
    s.onload = () => ok();
    s.onerror = () => { scriptsCargados.delete(clave); mal(new Error(`No se pudo cargar ${s.src}`)); };
    document.head.appendChild(s);
  });
  scriptsCargados.set(clave, p);
  return p;
}

/** Acota un CSS a la vista: body/html/:root pasan a ser la raíz de la vista. */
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
  const recorrer = reglas => {
    for (const r of reglas) {
      if (r instanceof CSSStyleRule) r.selectorText = r.selectorText.split(/,(?![^(]*\))/).map(sel).join(', ');
      else if (r.cssRules) recorrer(r.cssRules);
    }
  };
  recorrer(hoja.cssRules);
  return [...hoja.cssRules].map(r => r.cssText).join('\n');
}

function vistaNativa(id) {
  const m = MODULOS[id];
  const alcance = `[data-vista="${id}"]`;
  let exportadas = {};
  let previas = {};
  let antesDeSalir = [];   // handlers beforeunload del módulo
  let alSalir = [];        // handlers pagehide / unload
  let temporizadores = new Set();
  let intervalos = new Set();

  function crearEntorno(raiz, ctx, destino) {
    const doc = document;
    const activa = () => vistas.idActiva() === id;
    const envueltos = new WeakMap();
    const envolver = fn => {
      if (!envueltos.has(fn)) envueltos.set(fn, function (e) { if (activa()) return fn.call(this, e); });
      return envueltos.get(fn);
    };
    const opc = o => ({ ...(typeof o === 'boolean' ? { capture: o } : o || {}), signal: ctx.signal });

    const docProxy = new Proxy(doc, {
      get(t, p) {
        switch (p) {
          case 'getElementById': return i => raiz.querySelector('#' + CSS.escape(i)) || t.getElementById(i);
          case 'querySelector': return s => raiz.querySelector(s);
          case 'querySelectorAll': return s => raiz.querySelectorAll(s);
          case 'getElementsByClassName': return c => raiz.getElementsByClassName(c);
          case 'getElementsByTagName': return n => raiz.getElementsByTagName(n);
          case 'body': return raiz;
          case 'readyState': return 'complete';
          case 'addEventListener': return (tipo, fn, o) => {
            if (tipo === 'DOMContentLoaded' || tipo === 'readystatechange') { queueMicrotask(() => fn.call(t, new Event(tipo))); return; }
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
          if (tipo === 'load') { queueMicrotask(() => fn.call(t, new Event('load'))); return; }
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
      setTimeout: (fn, ms, ...a) => { const h = setTimeout(() => { temporizadores.delete(h); typeof fn === 'function' && fn(...a); }, ms); temporizadores.add(h); return h; },
      clearTimeout: h => { temporizadores.delete(h); clearTimeout(h); },
      setInterval: (fn, ms, ...a) => { const h = setInterval(fn, ms, ...a); intervalos.add(h); return h; },
      clearInterval: h => { intervalos.delete(h); clearInterval(h); },
    };
  }

  const instalar = () => {
    previas = {};
    for (const [k, f] of Object.entries(exportadas)) {
      previas[k] = Object.prototype.hasOwnProperty.call(window, k) ? window[k] : undefined;
      window[k] = f;
    }
  };
  const retirar = () => {
    for (const k of Object.keys(exportadas)) {
      if (window[k] !== exportadas[k]) continue;
      if (previas[k] === undefined) delete window[k]; else window[k] = previas[k];
    }
  };

  return {
    id,
    async montar(raiz, ctx, destino) {
      // Desmontar la otra vista de la familia (mismos id en el HTML)
      for (const fam of FAMILIAS) {
        if (!fam.includes(id)) continue;
        for (const otro of fam) {
          if (otro !== id && vistas.obtener(otro)?.montada && !vistas.cambiosSinGuardar(otro)) vistas.desmontar(otro);
        }
      }
      raiz.innerHTML = '<div class="vista-cargando" aria-busy="true"><div class="ui-skeleton" style="height:96px"></div><div class="ui-skeleton" style="height:320px"></div></div>';

      const res = await fetch(m.url, { cache: 'no-cache', signal: ctx.signal });
      if (!res.ok) throw new Error(`No se pudo abrir ${m.url} (${res.status})`);
      const pagina = new DOMParser().parseFromString(await res.text(), 'text/html');
      const base = new URL(m.url, location.origin);

      // CSS propio del módulo, acotado a la vista (una sola vez)
      if (!document.querySelector(`style[data-vista-css="${id}"]`)) {
        const textos = [];
        for (const l of pagina.querySelectorAll('link[rel="stylesheet"]')) {
          const u = new URL(l.getAttribute('href'), base);
          if (u.origin !== location.origin || u.pathname.startsWith('/shared/')) continue;
          textos.push(await (await fetch(u.pathname + u.search, { signal: ctx.signal })).text());
        }
        pagina.querySelectorAll('style').forEach(s => textos.push(s.textContent));
        const st = document.createElement('style');
        st.dataset.vistaCss = id;
        st.textContent = acotarCSS(textos.join('\n'), alcance);
        document.head.appendChild(st);
      }

      // Scripts: librerías y compartidos una sola vez; el del módulo define EffiVistas[id]
      for (const s of pagina.querySelectorAll('script[src]')) {
        await cargarScript(new URL(s.getAttribute('src'), base), s);
      }
      const montarModulo = globalThis.EffiVistas?.[id];
      if (typeof montarModulo !== 'function') throw new Error(`El módulo ${id} no define su vista`);

      // Contenido de la página (sin scripts)
      raiz.replaceChildren();
      pagina.body.classList.forEach(c => raiz.classList.add(c));
      for (const n of [...pagina.body.childNodes]) {
        if (n.nodeName === 'SCRIPT') continue;
        raiz.appendChild(document.importNode(n, true));
      }
      pintarIconosDS?.(raiz);

      exportadas = montarModulo(crearEntorno(raiz, ctx, destino)) || {};
      instalar();
      // En pantallas táctiles el foco inicial del módulo abriría el teclado
      // virtual al solo navegar hasta la vista: se suelta
      if (!matchMedia('(pointer: fine)').matches && raiz.contains(document.activeElement)) document.activeElement.blur();
    },
    activar() { instalar(); enfocarEscaneo(id); },
    desactivar() {
      retirar();
      // Un diálogo modal abierto en una vista oculta bloquearía toda la app
      vistas.obtener(id)?.raiz.querySelectorAll('dialog[open]').forEach(d => d.close());
    },
    desmontar(ctx) {
      retirar();
      for (const fn of alSalir) { try { fn(new Event('pagehide')); } catch (e) { console.error(e); } }
      temporizadores.forEach(clearTimeout); intervalos.forEach(clearInterval);
      temporizadores = new Set(); intervalos = new Set(); antesDeSalir = []; alSalir = []; exportadas = {};
      const raiz = vistas.obtener(id)?.raiz;
      if (raiz) { raiz.replaceChildren(); raiz.className = 'vista vista-modulo'; delete raiz.dataset.imprimir; }
    },
    sucio() {
      let msg = null;
      const ev = { preventDefault() { msg = msg || 'Hay cambios sin guardar.'; }, set returnValue(v) { if (v) msg = msg || 'Hay cambios sin guardar.'; }, get returnValue() { return ''; } };
      for (const fn of antesDeSalir) { try { const r = fn(ev); if (typeof r === 'string' && r) msg = msg || 'Hay cambios sin guardar.'; } catch {} }
      return msg;
    },
  };
}
