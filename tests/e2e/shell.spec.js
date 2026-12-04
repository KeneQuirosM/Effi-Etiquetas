// Comportamiento del shell: fugas al navegar, contratos de API iguales dentro
// y fuera del shell, permisos por perfil y cambios sin guardar.
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, sinPeticionesProhibidas, PERFILES, CONFIG } from './api-simulada.js';

async function metricas(page, cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const m = Object.fromEntries(metrics.map(x => [x.name, x.value]));
  return { listeners: m.JSEventListeners, nodos: m.Nodes, documentos: m.Documents, heap: m.JSHeapUsedSize };
}

test('navegar muchas veces entre módulos no acumula listeners, nodos ni documentos', async ({ page }) => {
  await prepararPagina(page, { config: { ...CONFIG, mostrar_btn_devoluciones: 'true' } });
  await conCDNSimulados(page);
  await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
  await page.goto('/#/generador');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const rutas = ['conteos', 'recepcion', 'cierre', 'devoluciones', 'alistamiento', 'mercado', 'masiva', 'rotulo', 'generador'];
  const ciclo = async () => {
    for (const r of rutas) {
      await page.evaluate(r => { location.hash = '#/' + r; }, r);
      await expect(page.locator(`.vista[data-vista="${r}"]`)).toBeVisible();
      await expect(page.locator(`.vista[data-vista="${r}"] .vista-cargando`)).toHaveCount(0, { timeout: 10000 });
    }
  };
  await ciclo(); await ciclo();
  const a = await metricas(page, cdp);
  for (let i = 0; i < 8; i++) await ciclo();
  const b = await metricas(page, cdp);
  console.log('métricas ciclo 2 → 10', a, b);
  expect(b.documentos, 'documentos').toBeLessThanOrEqual(a.documentos);
  expect(b.listeners - a.listeners, 'listeners nuevos tras 8 ciclos').toBeLessThanOrEqual(20);
  expect(b.nodos / a.nodos, 'nodos DOM').toBeLessThan(1.15);
  expect(b.heap / a.heap, 'heap JS').toBeLessThan(1.3);
});

test('Conteos envía exactamente lo mismo dentro del shell que en su página', async ({ page }) => {
  const cuerpos = [];
  const llenarYGuardar = async (raiz) => {
    const q = s => page.locator(`${raiz} ${s}`);
    await q('#f-tienda').selectOption('1');
    await q('#f-contado').selectOption({ index: 1 });
    await q('#f-mesa').selectOption({ index: 1 });
    await q('#f-inicio').fill('08:00');
    await q('#f-cierre').fill('08:30');
    await q('#f-codigo').fill('4829');
    await q('#f-cantidad').fill('12');
    await q('#f-cajas').fill('2');
    await q('#f-sin-lote').check();
    await q('#f-sin-venc').check();
    await q('#btn-guardar').click();
    await expect.poll(() => cuerpos.length).toBeGreaterThan(0);
  };
  const rutas = { 'POST /api/conteos': ({ cuerpo }) => { cuerpos.push(cuerpo); return { status: 201, body: { conteo: { id: 1, fecha: '2026-11-29', creado_en: '2026-11-29T14:00:00Z', producto_nombre: 'AUDIFONOS' } } }; } };
  await prepararPagina(page, { rutas });
  await page.goto('/conteos/conteos.html');
  await expect.poll(() => page.locator('#f-tienda option').count()).toBeGreaterThan(1);
  await llenarYGuardar('body');
  const fuera = cuerpos.pop();

  await page.evaluate(() => localStorage.removeItem('effi_conteos_borrador_v1'));
  await page.goto('/#/conteos');
  await expect.poll(() => page.locator('[data-vista="conteos"] #f-tienda option').count()).toBeGreaterThan(1);
  await llenarYGuardar('[data-vista="conteos"]');
  const dentro = cuerpos.pop();
  expect(dentro).toEqual(fuera);
  await sinPeticionesProhibidas(page);
});

test('bodeguero: el riel oculta lo que su perfil no permite', async ({ page }) => {
  await prepararPagina(page, { perfil: PERFILES.bodeguero });
  await conSesion(page, PERFILES.bodeguero);
  await page.goto('/#/panel');
  await expect(page.locator('#rol-operario')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#nav-btn-reporte')).toBeHidden();
  await expect(page.locator('#nav-btn-panel')).toBeVisible();
  await expect(page.locator('.tab-btn[data-tab="tab-users"]')).toBeHidden();
  await expect(page.locator('.tab-btn[data-tab="tab-conteos"]')).toBeVisible();
  await expect(page.locator('.tab-btn[data-tab="tab-add-item"]')).toBeHidden();
});

test('sin sesión el panel pide iniciar sesión y al cerrar sesión vuelve al generador', async ({ page }) => {
  await prepararPagina(page);
  await page.goto('/#/panel');
  await expect(page.locator('#pin-overlay')).toHaveClass(/show/);
  await page.fill('#coord-email', 'admin@prueba.test');
  await page.fill('#coord-password', 'x');
  await page.click('#pin-submit');
  await expect(page.locator('#coord-panel')).toBeVisible();
  await expect(page).toHaveURL(/#\/panel/);
  await page.click('#rol-operario');
  await page.locator('dialog .ui-confirm-aceptar, dialog button:has-text("Cerrar sesión")').first().click();
  await expect(page).toHaveURL(/#\/generador/);
  await expect(page.locator('#nav-btn-panel')).toBeHidden();
});

test('la etiqueta se imprime completa aunque la vista visible sea otra (estación)', async ({ page }) => {
  const { elegir, medirEtiqueta, pdfEtiqueta, finImpresion, decodificarQR } = await import('./impresion-util.js');
  const base = (await import('./linea-base/impresion-4x6.json', { with: { type: 'json' } })).default['estandar-con-qr'];
  await prepararPagina(page);
  await conSesion(page);
  await page.goto('/#/panel/impresion');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
  await expect(page.locator('#vista-generador')).toBeHidden();
  await elegir(page, { tienda: 1, producto: '4829', formato: 'estandar' });
  const m = await medirEtiqueta(page);
  // La vista aparece solo para imprimir: sin animación de entrada, o sale en blanco
  const opacidad = await page.evaluate(() => {
    let el = document.getElementById('etiqueta'), min = 1;
    for (; el; el = el.parentElement) min = Math.min(min, Number(getComputedStyle(el).opacity));
    return min;
  });
  const paginas = await pdfEtiqueta(page);
  const qr = await decodificarQR(page);
  await finImpresion(page);
  expect(opacidad).toBe(1);
  expect(paginas).toEqual(base.paginas);
  expect(m.etiqueta).toEqual(base.etiqueta);
  expect(m.partes['#view-id']).toEqual(base.partes['#view-id']);
  expect(qr).toBe('A-04-2');
  await expect(page.locator('#vista-generador')).toBeHidden();
});

test('sin sesión, Reporte pide iniciar sesión sin recargar la app', async ({ page }) => {
  await prepararPagina(page);
  await page.goto('/#/generador');
  await page.evaluate(() => { window.__marca = 1; location.hash = '#/reporte'; });
  await expect(page.locator('#pin-overlay')).toHaveClass(/show/);
  await expect(page).toHaveURL(/#\/generador/);
  expect(await page.evaluate(() => window.__marca)).toBe(1);
  await page.fill('#coord-email', 'a@b.c'); await page.fill('#coord-password', 'x'); await page.click('#pin-submit');
  await expect(page).toHaveURL(/#\/reporte/);
});

test('StockForge en tema claro: la cabecera tiene contraste AA', async ({ page }) => {
  await prepararPagina(page);
  await page.addInitScript(() => localStorage.setItem('sf_theme', 'light'));
  await page.goto('/stockforge/almacen4.html');
  await page.waitForTimeout(800);
  const r = await page.evaluate(() => {
    const rgb = c => (c.match(/[\d.]+/g) || []).map(Number);
    const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
    const h = document.querySelector('header');
    const fondo = rgb(getComputedStyle(h).backgroundColor);
    const textos = [...h.querySelectorAll('*')].filter(e => e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && e.offsetWidth > 0)
      .map(e => ({ t: e.textContent.trim().slice(0, 20), c: ratio(rgb(getComputedStyle(e).color), fondo) }));
    return { fondo, peor: textos.sort((a, b) => a.c - b.c)[0] };
  });
  expect(r.fondo.slice(0, 3)).toEqual([255, 255, 255]);
  expect(r.peor.c, `peor contraste: ${r.peor.t}`).toBeGreaterThanOrEqual(4.5);
});

test('Navidad: se monta una vez, no bloquea clics, respeta movimiento reducido y no se imprime', async ({ page }) => {
  const { elegir, medirEtiqueta, pdfEtiqueta, finImpresion } = await import('./impresion-util.js');
  const base = (await import('./linea-base/impresion-4x6.json', { with: { type: 'json' } })).default['estandar-con-qr'];
  await prepararPagina(page, { config: { ...CONFIG, decoracion_tema: 'navidad' } });
  await page.goto('/#/generador');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
  await expect(page.locator('body')).toHaveClass(/navidad/);
  for (const r of ['masiva', 'rotulo', 'conteos', 'generador']) await page.evaluate(r => { location.hash = '#/' + r; }, r);
  await expect(page.locator('#page-titulo')).toHaveText('Generador de etiquetas');
  for (const sel of ['.xmas-snow', '.xmas-luces', '.xmas-mensaje']) await expect(page.locator(sel)).toHaveCount(1);
  // "Feliz Navidad" solo en el pie del riel, no repetido en el encabezado
  await expect(page.locator('.xmas-badge')).toHaveCount(0);
  expect(await page.evaluate(() => ['.xmas-snow', '.xmas-luces'].map(s => getComputedStyle(document.querySelector(s)).pointerEvents))).toEqual(['none', 'none']);
  // Los enlaces del riel siguen recibiendo el clic aunque haya nieve encima
  await page.click('.rail a[data-ruta="masiva"]');
  await expect(page).toHaveURL(/#\/masiva/);
  await page.click('.rail a[data-ruta="generador"]');
  // La etiqueta impresa es la misma con la decoración activa
  await elegir(page, { tienda: 1, producto: '4829', formato: 'estandar' });
  const m = await medirEtiqueta(page);
  const paginas = await pdfEtiqueta(page);
  const visiblesAlImprimir = await page.evaluate(() => [...document.querySelectorAll('.xmas-snow,.xmas-luces,.xmas-mensaje,.xmas-badge')].filter(e => getComputedStyle(e).display !== 'none').length);
  await finImpresion(page);
  expect(paginas).toEqual(base.paginas);
  expect(m.partes['#view-name']).toEqual(base.partes['#view-name']);
  expect(visiblesAlImprimir).toBe(0);
  // Movimiento reducido: sin nieve ni parpadeo
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.xmas-snow')).display)).toBe('none');
  // "ninguna" la apaga sin recargar
  await page.evaluate(() => aplicarDecoracion('ninguna'));
  await expect(page.locator('body')).not.toHaveClass(/navidad/);
  await expect(page.locator('.xmas-badge')).toBeHidden();
});

test('Navidad: la línea dorada permanece en el encabezado durante el desplazamiento', async ({ page }) => {
  await prepararPagina(page, {
    config: { ...CONFIG, decoracion_tema: 'navidad' },
    rutas: {
      'GET /api/conteos': () => ({
        conteos: Array.from({ length: 15 }, (_, id) => ({
          id: id + 1, contado_por: 'Persona Uno', tienda_nombre: 'Tienda de prueba',
          producto_codigo: '4829', producto_nombre: 'Producto de prueba', cantidad: 3,
          creado_en: '2026-11-29T14:00:00Z',
        })),
        truncado: false, sheets: { activo: false },
      }),
    },
  });
  await conSesion(page);
  await page.goto('/#/panel/conteos');
  await expect(page.locator('#conteo-list .conteo-card')).toHaveCount(15);
  const cabecera = page.locator('.page-head');
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(y => window.scrollTo(0, y), height);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    if (width < 1024) {
      await expect.poll(() => cabecera.evaluate(el => getComputedStyle(el, '::after').content)).toBe('none');
      await expect(page.locator('.topbar')).toHaveCSS('box-shadow', /201, 150, 46/);
      const pestañas = page.locator('#coord-panel .tab-btn:visible');
      for (const pestaña of await pestañas.all()) {
        await pestaña.click();
        await expect(pestaña).toHaveClass(/active/);
        expect(await cabecera.evaluate(el => getComputedStyle(el, '::after').content)).toBe('none');
      }
      for (const ruta of ['generador', 'recepcion', 'panel/conteos']) {
        await page.evaluate(r => { location.hash = '#/' + r; }, ruta);
        await expect(page.locator('body')).toHaveAttribute('data-ruta', ruta.split('/')[0]);
        expect(await cabecera.evaluate(el => getComputedStyle(el, '::after').content)).toBe('none');
      }
      await expect(page.locator('#conteo-list .conteo-card')).toHaveCount(15);
    } else {
      await expect(cabecera).toHaveCSS('position', 'sticky');
      await expect.poll(() => cabecera.evaluate(el => getComputedStyle(el, '::after').backgroundImage)).toContain('linear-gradient');
    }
  }
});
