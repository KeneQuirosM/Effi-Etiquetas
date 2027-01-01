// API simulada para las pruebas E2E (datos sintéticos, sin red).
// prepararPagina(page, { config, perfil, rutas }) intercepta /api/* y aborta
// cualquier petición a un host que no sea el servidor local, la fuente de
// Google Fonts o los CDN de solo lectura que la app ya usa.
import { expect, test } from '@playwright/test';

export const TIENDAS = {
  tiendas: [
    { id: 1, nombre: 'TIENDA PRUEBA NORTE', inventario: [
      { id: '4829', producto: 'AUDIFONOS BLUETOOTH PRO X2', ubicacion: 'A-04-2', _dbId: 101 },
      { id: '3104', producto: 'CAFETERA ESPRESSO 15 BAR', ubicacion: 'B-11-1', _dbId: 102 },
      { id: '77', producto: 'CEPILLO <img src=x onerror="window.__xss=1"> FACIAL', _dbId: 103 },
    ] },
    { id: 2, nombre: 'TIENDA PRUEBA SUR', inventario: [
      { id: '5590', producto: 'TECLADO MECANICO 75% RGB CON NOMBRE MUY LARGO PARA PROBAR AJUSTE', ubicacion: 'C-02-4', _dbId: 201 },
    ] },
  ],
};

// Salidas por ID y tienda (GET /api/mercado?accion=salidas), con datos
// sintéticos deterministas y el mismo formato compacto que mercado_salidas
export function salidasSinteticas(desde, hasta) {
  const tiendas = ['TIENDA PRUEBA NORTE DS', 'TIENDA PRUEBA SUR', 'DISTRIBUIDOR PRUEBA'];
  const arts = [['4829', 'AUDIFONOS BLUETOOTH PRO X2'], ['3104', 'CAFETERA ESPRESSO 15 BAR'], ['5590', 'TECLADO MECANICO 75% RGB'],
    ['7711', 'LAMPARA LED ESCRITORIO'], ['8820', 'BOTELLA TERMICA 1 L'], ['9013', 'MOUSE INALAMBRICO']];
  const r = { cortes: [], articulos: [], tiendas: [], dias: [], repetidas: [], repetidas_total: 0, repetidas_unidades: 0,
    alias: { 'TIENDA PRUEBA NORTE DS': 'Norte' } };
  let id = 100;
  for (let f = desde; f <= hasta; f = new Date(Date.parse(f + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)) {
    const dia = new Date(f + 'T12:00:00Z').getUTCDay();
    if (dia === 0) continue;                       // domingo sin cortes
    const semilla = Number(f.slice(8, 10));
    r.cortes.push({ id: ++id, fecha: f, horario: 'AM' }, { id: ++id, fecha: f, horario: 'PM' });
    let du = 0, dg = 0;
    tiendas.forEach((t, ti) => {
      let tu = 0, tg = 0;
      arts.forEach(([aid, desc], ai) => {
        if ((ai + ti + semilla) % 3 === 0) return;
        const u = ((semilla * (ai + 3) + ti * 7) % 9) + 1 + (ti === 0 ? 6 : 0);
        const g = Math.max(1, Math.round(u * 0.7));
        r.articulos.push([f, t, aid, desc, u, g]);
        tu += u; tg += g;
      });
      if (tu) r.tiendas.push([f, t, tu, tg]);
      du += tu; dg += tg;
    });
    r.dias.push([f, du, dg]);
  }
  if (r.cortes.length > 2) {
    const c = r.cortes[r.cortes.length - 1], p = r.cortes[0];
    r.repetidas.push({ guia: '1000306690', inventario: 'TIENDA PRUEBA SUR', fecha: c.fecha, horario: c.horario, corte_id: c.id,
      unidades: 2, primer_corte: p.id, primera_fecha: p.fecha, primer_horario: p.horario });
    r.repetidas_total = 1; r.repetidas_unidades = 2;
  }
  return { desde, hasta, ...r };
}

export const CONFIG = { mostrar_ubicacion: 'true', decoracion_tema: 'ninguna' };

const PERMISOS_TODOS = ['tab-hoy','tab-add-item','tab-add-tienda','tab-manage','tab-devol','tab-conteos','tab-impresion','tab-recepciones','tab-cierres','tab-salidas','tab-existencias',
  'cfg-logos','cfg-qr','cfg-grupo','cfg-nav','cfg-decoracion','cfg-conteos','cfg-disp','cfg-feriados','cfg-json',
  'nav-masiva','nav-almacen','nav-devoluciones','nav-manifiestos','nav-rotulo','nav-alistamiento','nav-conteos','nav-recepcion',
  'nav-cierre','nav-trazabilidad','nav-reporte','nav-mercado','mercado-gestion','almacen-editar'];

export const PERFILES = {
  administrador: { email: 'admin@prueba.test', nombre: 'Ana Admin', rol: 'administrador', permisos: Object.fromEntries(PERMISOS_TODOS.map(k => [k, true])), inactividad_min: 0 },
  bodeguero: { email: 'bodega@prueba.test', nombre: 'Beto Bodega', rol: 'bodeguero', inactividad_min: 0,
    permisos: Object.fromEntries(PERMISOS_TODOS.map(k => [k, k.startsWith('nav-') && k !== 'nav-reporte' || k === 'tab-conteos' || k === 'tab-impresion'])) },
};

export function jwtFalso(minutos = 60, sub = 'u1') {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, exp: Math.floor(Date.now() / 1000) + minutos * 60 })}.firma`;
}

const PERMITIDOS = [/^http:\/\/(127\.0\.0\.1|localhost):\d+\//, /^https:\/\/fonts\.(googleapis|gstatic)\.com\//,
  /^https:\/\/(cdn\.sheetjs\.com|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net)\//, /^https:\/\/effi\.com\.co\/public\/images\//, /^data:|^blob:/];

export async function prepararPagina(page, { config = CONFIG, tiendas = TIENDAS, perfil = PERFILES.administrador, rutas = {} } = {}) {
  const prohibidas = [];
  const llamadas = [];
  page.__prohibidas = prohibidas;
  page.__llamadas = llamadas;
  const origen = new URL(test.info().project.use.baseURL).origin;
  await page.context().route('**/*', async route => {
    const url = route.request().url();
    const u = new URL(url);
    if (u.origin !== origen) {
      if (!PERMITIDOS.some(re => re.test(url))) prohibidas.push(url);
      return route.abort();
    }
    if (!u.pathname.startsWith('/api/')) return route.continue();
    const metodo = route.request().method();
    const accion = u.searchParams.get('accion') || '';
    const clave = `${metodo} ${u.pathname}${accion ? '?accion=' + accion : ''}`;
    let cuerpo = null;
    try { cuerpo = route.request().postDataJSON(); } catch { cuerpo = route.request().postData(); }
    llamadas.push({ clave, cuerpo, url });
    const json = (status, data) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (rutas[clave]) { const r = await rutas[clave]({ u, cuerpo, metodo }); return json(r.status ?? 200, r.body ?? r); }
    switch (clave) {
      case 'GET /api/tiendas': return json(200, tiendas);
      case 'GET /api/tiendas?accion=inventario': return json(200, { ahora: '2026-12-02T16:00:00.000Z', puede_comparar: false, tiendas: [], productos: [], salidas: [],
        comparacion: { fechas: [], fecha: null, comparaciones: [], descuadres: [] }, inventarios: [], catalogo: [] });
      case 'POST /api/mercado?accion=guias_repetidas': return json(200, { repetidas: [] });
      case 'POST /api/mercado?accion=existencias': return json(200, { activo: false });
      case 'GET /api/config': return json(200, config);
      case 'GET /api/config?accion=logos':
        return json(200, Object.fromEntries(Object.entries(config).filter(([k]) => ['sf_logo', 'effi_rotulo_logo_v1', 'effi_rotulo_logo2_v1'].includes(k))));
      case 'POST /api/auth': return json(200, { token: jwtFalso(), refresh_token: 'r1', expires_at: 0, user: { email: perfil.email } });
      case 'POST /api/refresh': return json(200, { token: jwtFalso(), refresh_token: 'r2' });
      case 'GET /api/users?accion=yo': return json(200, perfil);
      case 'GET /api/conteos?accion=opciones': return json(200, { mesas: 4, personas: ['Persona Uno', 'Persona Dos'] });
      case 'GET /api/dispositivos?accion=estado': return json(200, { vinculado: true, nombre: 'Equipo prueba', exigir: false });
      case 'GET /api/conteos?accion=cierres': return json(200, { hoy: '2026-11-29', cierres: [] });
      case 'GET /api/mercado?accion=inicio': return json(200, { config: {}, inventarios: [], ubicaciones: {}, cargas: [] });
      case 'GET /api/users': return json(200, { users: [
        { id: 'u1', email: 'admin@prueba.test', nombre: 'Ana Admin', rol: 'administrador', created_at: '2026-10-01T12:00:00Z', yo: true },
        { id: 'u2', email: 'bodega@prueba.test', nombre: 'Beto Bodega', rol: 'bodeguero', created_at: '2026-10-02T12:00:00Z' } ] });
      case 'GET /api/users?accion=permisos': return json(200, { permisos: { coordinador: PERFILES.administrador.permisos, bodeguero: PERFILES.bodeguero.permisos } });
      case 'GET /api/users?accion=inactividad': return json(200, { inactividad: { coordinador: 0, bodeguero: 0 }, opciones: [0, 5, 10, 15, 30, 60] });
      case 'GET /api/users?accion=bitacora': return json(200, { registros: [], mas: false });
      case 'GET /api/conteos': return json(200, { conteos: [], truncado: false, sheets: { activo: false } });
      case 'GET /api/conteos?accion=vencimientos': return json(200, { hoy: '2026-12-02', conteos: [] });
      case 'GET /api/conteos?accion=hoy': return json(200, { hoy: '2026-12-02', ahora: '2026-12-02T16:00:00.000Z', recepciones: [], cortes: { hoy: [], ultimo: null },
        etiquetas: { cola: 0, conteos: 0 }, sheets: { habilitado: false, pendientes: 0 }, cierres: [], vencimientos: [] });
      case 'GET /api/conteos?accion=recepciones': return json(200, { recepciones: [], truncado: false, ahora: new Date().toISOString() });
      case 'GET /api/conteos?accion=cierres_panel': return json(200, { cierres: [] });
      case 'GET /api/conteos?accion=cola': return json(200, { pendientes: [], impresas: [], ahora: new Date().toISOString() });
      case 'GET /api/conteos?accion=por_imprimir': return json(200, { conteos: [], ultimo_id: 0, ahora: new Date().toISOString() });
      case 'GET /api/devoluciones': return json(200, { dias: [] });
      case 'GET /api/dispositivos': return json(200, { dispositivos: [], exigir: false });
      case 'GET /api/mercado?accion=salidas':
        return json(200, salidasSinteticas(u.searchParams.get('desde'), u.searchParams.get('hasta')));
      case 'GET /api/mercado?accion=cortes': return json(200, { cortes: [], mas: false });
      case 'GET /api/stockforge': return json(200, {
        con_costos: false, zonas: [], racks: [], cells: {}, people: [], tiendas: [], movements: [],
        bodega: { area_total_m2: 500, area_pasillos_m2: 80, area_excluida_m2: 0 },
      });
      default:
        expect.soft(false, `Acción API sin respuesta simulada: ${clave}`).toBe(true);
        return json(501, { error: `Acción API sin respuesta simulada: ${clave}` });
    }
  });
}

// Librerías de CDN (bloqueadas en el entorno de pruebas): se sirven stubs y se
// quita la SRI de las páginas de los módulos solo dentro de las pruebas.
const STUBS = {
  'cdn.sheetjs.com': 'window.XLSX = window.XLSX || { utils: {}, read() { return { SheetNames: [], Sheets: {} }; } };',
  'pdf.js': 'window.pdfjsLib = window.pdfjsLib || { GlobalWorkerOptions: {}, getDocument() { return { promise: Promise.reject(new Error("stub")) }; } };',
  'pdf-lib': 'window.PDFLib = window.PDFLib || {};',
  'exceljs': 'window.ExcelJS = window.ExcelJS || {};',
  'tesseract': 'window.Tesseract = window.Tesseract || {};',
};
export async function conCDNSimulados(page) {
  await page.route(/^https:\/\/(cdn\.sheetjs\.com|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net)\//, route => {
    const url = route.request().url();
    const clave = Object.keys(STUBS).find(k => url.includes(k));
    if (url.endsWith('.css')) return route.fulfill({ contentType: 'text/css', body: '' });
    return route.fulfill({ contentType: 'text/javascript', body: clave ? STUBS[clave] : '' });
  });
  await page.route(/\/((conteos|recepcion|cierre|devoluciones|alistamiento|reporte|mercado|manifiesto|stockforge)\/[^/]+|trazabilidad)\.html(\?.*)?$/, async route => {
    const r = await route.fetch({ maxRedirects: 0 });
    const html = (await r.text()).replace(/\s+integrity="[^"]*"/g, '');
    return route.fulfill({ response: r, body: html });
  });
}

// Recursos externos de solo lectura que el proxy del entorno de pruebas no deja
// pasar (Google Fonts, logo de effi.com.co): se responden vacíos para que la
// consola refleje solo lo que hace la aplicación.
export async function conRecursosExternosSimulados(page) {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route =>
    route.fulfill({ status: 200, contentType: route.request().url().includes('googleapis') ? 'text/css' : 'font/woff2', body: '' }));
  await page.route(/^https:\/\/effi\.com\.co\//, route =>
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' }));
}

export async function sinPeticionesProhibidas(page) {
  expect(page.__prohibidas, 'peticiones a hosts no permitidos').toEqual([]);
}

/** Abre la app con sesión de coordinador ya guardada (evita el login en cada prueba). */
export async function conSesion(page, perfil = PERFILES.administrador) {
  await page.addInitScript(([tok, p]) => {
    try {
      localStorage.setItem('effi_coord_session_v1', tok);
      localStorage.setItem('effi_coord_refresh_v1', 'r1');
      localStorage.setItem('effi_coord_perfil_v1', JSON.stringify(p));
    } catch {}
  }, [jwtFalso(), { rol: perfil.rol, permisos: perfil.permisos, nombre: perfil.nombre, inactividadMin: 0 }]);
}
