// Foco de escaneo, pistola, desplazamiento único y anchos de pantalla.
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, conRecursosExternosSimulados, CONFIG } from './api-simulada.js';

const CFG = { ...CONFIG, mostrar_btn_devoluciones: 'true', mostrar_btn_trazabilidad: 'true' };
async function preparar(page) {
  await prepararPagina(page, { config: CFG });
  await conCDNSimulados(page);
  await conRecursosExternosSimulados(page);
  await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
}
const enfocado = page => page.evaluate(() => {
  const a = document.activeElement;
  if (a?.tagName === 'IFRAME') return 'iframe:' + (a.contentDocument.activeElement?.id || '');
  return a?.id || a?.tagName;
});

test('escritorio: el campo de escaneo recibe el foco al abrir y al volver', async ({ page }) => {
  await preparar(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/devoluciones');
  await expect.poll(() => enfocado(page)).toBe('guiaInput');
  await page.click('.rail a[data-ruta="generador"]');
  await page.click('.rail a[data-ruta="devoluciones"]');
  await expect.poll(() => enfocado(page)).toBe('guiaInput');
  await page.click('.rail a[data-ruta="manifiestos"]');
  await expect.poll(() => enfocado(page), { timeout: 8000 }).toBe('iframe:scanInput');
  await page.click('.rail a[data-ruta="generador"]');
  await page.click('.rail a[data-ruta="manifiestos"]');
  await expect.poll(() => enfocado(page)).toBe('iframe:scanInput');
});

test('la pistola marca en Devoluciones solo con la vista activa', async ({ page }) => {
  await preparar(page);
  await page.goto('/#/devoluciones');
  await expect.poll(() => enfocado(page)).toBe('guiaInput');
  await page.keyboard.type('1000119384', { delay: 5 });
  await page.keyboard.press('Enter');
  await expect(page.locator('#__notify_container')).toContainText('1000119384');
  await page.click('.rail a[data-ruta="generador"]');
  await page.locator('#__notify_container').evaluate(n => { n.innerHTML = ''; });
  await page.keyboard.type('2000000001', { delay: 5 });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+e');   // atajo de exportar de Devoluciones
  await page.waitForTimeout(400);
  await expect(page.locator('#__notify_container')).not.toContainText('2000000001');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test.describe('celular (táctil)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('no se enfoca el campo de escaneo (no abre el teclado virtual)', async ({ page }) => {
    await preparar(page);
    await page.goto('/#/devoluciones');
    await page.waitForTimeout(800);
    expect(await enfocado(page)).not.toBe('guiaInput');
    await page.goto('/#/manifiestos');
    await page.waitForTimeout(1500);
    expect(await enfocado(page)).not.toBe('iframe:scanInput');
  });
});

for (const r of ['manifiestos', 'almacen', 'trazabilidad']) {
  test(`${r}: un solo desplazamiento (la página no se desplaza, el iframe ocupa el alto)`, async ({ page }) => {
    await preparar(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/' + r);
    await page.waitForTimeout(1200);
    const m = await page.evaluate(() => {
      const f = document.querySelector('.vista:not([hidden]) iframe').getBoundingClientRect();
      return { pagina: document.documentElement.scrollHeight, alto: innerHeight, fondo: Math.round(f.bottom) };
    });
    expect(m.pagina).toBeLessThanOrEqual(m.alto);
    expect(m.fondo).toBeGreaterThan(m.alto - 40);
  });
}

const RUTAS = ['generador', 'masiva', 'rotulo', 'panel', 'conteos', 'recepcion', 'cierre', 'mercado', 'devoluciones', 'alistamiento', 'reporte', 'almacen', 'manifiestos', 'trazabilidad'];
for (const w of [360, 768]) {
  test(`sin desborde horizontal a ${w} px en todas las rutas`, async ({ page }) => {
    await preparar(page);
    await conSesion(page);
    await page.setViewportSize({ width: w, height: 800 });
    await page.goto('/#/generador');
    const anchas = [];
    for (const r of RUTAS) {
      await page.evaluate(r => { location.hash = '#/' + r; }, r);
      await page.waitForTimeout(600);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      if (sw > w + 1) anchas.push(`${r}: ${sw}`);
    }
    expect(anchas).toEqual([]);
  });
}
