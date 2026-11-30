// Cada módulo se abre como vista nativa dentro del shell (sin recargar el
// documento), sin errores, y la navegación con Atrás/Adelante funciona.
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, sinPeticionesProhibidas, CONFIG } from './api-simulada.js';

const CONFIG_TODO = { ...CONFIG, mostrar_btn_devoluciones: 'true', mostrar_btn_trazabilidad: 'true' };

const NATIVOS = ['conteos', 'recepcion', 'cierre', 'devoluciones', 'alistamiento', 'mercado', 'reporte'];
const IFRAME = ['almacen', 'manifiestos', 'trazabilidad'];

test('los módulos se abren dentro del shell sin recargar la página', async ({ page }) => {
  const errores = [];
  page.on('pageerror', e => errores.push(String(e)));
  await prepararPagina(page, { config: CONFIG_TODO });
  await conCDNSimulados(page);
  await conSesion(page);
  await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/generador');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
  await page.evaluate(() => { window.__sinRecarga = 'si'; });

  for (const id of [...NATIVOS, ...IFRAME]) {
    await page.click(`.rail a[data-ruta="${id}"]`);
    await expect(page).toHaveURL(new RegExp(`#/${id}`));
    const raiz = page.locator(`.vista[data-vista="${id}"]`);
    await expect(raiz).toBeVisible();
    if (NATIVOS.includes(id)) {
      await expect(raiz.locator('.vista-cargando')).toHaveCount(0, { timeout: 10000 });
      expect(await raiz.evaluate(r => r.querySelectorAll('*').length), `${id} sin contenido`).toBeGreaterThan(10);
    } else {
      await expect(raiz.locator('iframe')).toHaveCount(1);
    }
    await expect(page.locator('.rail a[aria-current="page"]')).toHaveAttribute('data-ruta', id);
  }
  // Sigue siendo el mismo documento
  expect(await page.evaluate(() => window.__sinRecarga)).toBe('si');

  // Atrás y Adelante
  await page.goBack();
  await expect(page).toHaveURL(/#\/manifiestos/);
  await page.goForward();
  await expect(page).toHaveURL(/#\/trazabilidad/);

  // Volver a un módulo montado conserva su DOM (no se vuelve a cargar)
  await page.click('.rail a[data-ruta="mercado"]');
  const mercado = page.locator('.vista[data-vista="mercado"]');
  await expect(mercado).toBeVisible();
  await mercado.evaluate(r => { r.dataset.marca = 'x'; });
  await page.click('.rail a[data-ruta="generador"]');
  await page.click('.rail a[data-ruta="mercado"]');
  await expect(mercado).toHaveAttribute('data-marca', 'x');

  expect(errores, 'errores de JavaScript').toEqual([]);
  await sinPeticionesProhibidas(page);
});

test('una recarga en una ruta de módulo la vuelve a abrir', async ({ page }) => {
  await prepararPagina(page);
  await conCDNSimulados(page);
  await page.goto('/#/conteos');
  await expect(page.locator('.vista[data-vista="conteos"] .vista-cargando')).toHaveCount(0, { timeout: 10000 });
  await expect(page.locator('#page-titulo')).toHaveText('Conteos');
  await page.reload();
  await expect(page.locator('.vista[data-vista="conteos"]')).toBeVisible();
  await expect(page.locator('#page-titulo')).toHaveText('Conteos');
});

// Las páginas independientes (celulares vinculados, marcadores) siguen funcionando
for (const [id, url, sel] of [
  ['conteos', '/conteos/conteos.html', '#f-tienda option'],
  ['recepcion', '/recepcion/recepcion.html', '#f-tienda option'],
  ['cierre', '/cierre/cierre.html', '.bottom-bar'],
  ['devoluciones', '/devoluciones/devoluciones.html', '#guiaInput'],
  ['alistamiento', '/alistamiento/alistamiento.html', '.log-wrap'],
  ['mercado', '/mercado/mercado.html', '.mk-tabs'],
]) {
  test(`página independiente: ${id}`, async ({ page }) => {
    const errores = [];
    page.on('pageerror', e => errores.push(String(e)));
    await prepararPagina(page);
    await conCDNSimulados(page);
    await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
    await page.goto(url);
    await expect(page.locator(sel).first()).toBeAttached();
    if (id === 'conteos' || id === 'recepcion') await expect.poll(() => page.locator('#f-tienda option').count()).toBeGreaterThan(1);
    expect(errores).toEqual([]);
  });
}

test('?vincular= sigue canjeándose en la página independiente', async ({ page }) => {
  let canje = null;
  await prepararPagina(page, { rutas: { 'POST /api/dispositivos?accion=vincular': ({ cuerpo }) => { canje = cuerpo; return { credencial: 'u.s', nombre: 'Cel' }; } } });
  await page.goto('/conteos/conteos.html?vincular=tok123');
  await expect.poll(() => canje?.token).toBe('tok123');
  await expect(page).toHaveURL(/conteos\.html$/);
});
