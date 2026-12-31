// Los tres hallazgos graves de la auditoría visual: el producto en vertical en
// Hoy, los campos con error sin marcar en escritorio y los días de Cierre
// marcados como "Falta" cuando el historial no cargó.
import { expect, test } from '@playwright/test';
import { prepararPagina, conSesion } from './api-simulada.js';

const ROJO = 'rgb(255, 218, 214)';   // --danger-bg

for (const w of [390, 768, 1024, 1280, 1440]) {
  test(`Hoy: el producto se lee aunque la tienda tenga un nombre largo (${w})`, async ({ page }) => {
    await prepararPagina(page, { rutas: { 'GET /api/conteos?accion=hoy': () => ({ body: {
      hoy: '2026-12-02', ahora: '2026-12-02T16:00:00.000Z',
      vencimientos: [
        { id: 1, tienda_id: 1, tienda_nombre: '57215 - DISTRIBUCIONES LINEA VERDE C.R DS', producto_codigo: '1', producto_nombre: 'CREMA CORPORAL DE PRUEBA 250 ML', cantidad: 5, lote: 'L1', vencimiento: '2026-12-10', creado_en: '2026-11-30T15:00:00Z' },
        { id: 2, tienda_id: 2, tienda_nombre: 'SUR', producto_codigo: '2', producto_nombre: 'JABON', cantidad: 5, lote: 'L2', vencimiento: '2026-12-11', creado_en: '2026-11-30T15:00:00Z' }],
    } }) } });
    await conSesion(page);
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/#/panel/hoy');
    const fila = page.locator('.hoy-lista li').filter({ hasText: 'CREMA' });
    await expect(fila).toBeVisible();
    expect((await fila.locator('b').boundingBox()).width).toBeGreaterThan(110);
    expect((await fila.boundingBox()).height).toBeLessThan(110);
    if (process.env.E2E_CAPTURAS) await page.screenshot({ path: `test-capturas/graves-hoy-${w}.png` });
  });
}

for (const [ruta, form, campo] of [['conteos', '#form-conteo', '#f-codigo'], ['recepcion', '#form-recepcion', '#f-cajas'], ['cierre', '#form-cierre', '#f-bodega']]) {
  for (const w of [390, 1440]) {
    test(`${ruta}: lo que falta se marca en rojo y se anuncia (${w})`, async ({ page }) => {
      await prepararPagina(page);
      await page.setViewportSize({ width: w, height: 900 });
      await page.goto('/#/' + ruta);
      const vista = page.locator(`[data-vista="${ruta}"]`);
      const c = vista.locator(campo);
      await expect(c).toBeVisible();
      await c.fill('');
      await vista.locator(form).evaluate(f => f.requestSubmit());
      await expect(c).toHaveCSS('background-color', ROJO);
      await expect(c).toHaveAttribute('aria-invalid', 'true');
      if (process.env.E2E_CAPTURAS) await page.screenshot({ path: `test-capturas/graves-${ruta}-${w}.png` });
      await c.fill('1');
      await c.dispatchEvent('change');
      await expect(c).not.toHaveCSS('background-color', ROJO);
      await expect(c).not.toHaveAttribute('aria-invalid', 'true');
    });
  }
}

test('Cierre: sin historial los días quedan "sin datos" y Reintentar los corrige', async ({ page }) => {
  let falla = true;
  await prepararPagina(page, { rutas: { 'GET /api/conteos?accion=cierres': () => falla
    ? { status: 500, body: { error: 'Error interno del servidor' } }
    : { body: { hoy: '2026-11-29', cierres: [] } } } });
  await page.goto('/#/cierre');
  const vista = page.locator('[data-vista="cierre"]');
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible({ timeout: 15000 });
  await expect(vista.locator('.dia.falta')).toHaveCount(0);
  await expect(vista.locator('.dia').first()).toHaveAttribute('aria-label', /sin datos/);
  await expect(vista.locator('#ley-falta')).toBeHidden();
  await expect(vista.locator('#ley-nd')).toBeVisible();
  await expect(vista.locator('#hero-estado')).toHaveText('Sin datos');
  if (process.env.E2E_CAPTURAS) await page.screenshot({ path: 'test-capturas/graves-cierre-sin-datos.png' });
  falla = false;
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(vista.locator('.dia.falta').first()).toBeVisible();
  await expect(vista.locator('#ley-nd')).toBeHidden();
  await expect(vista.locator('#hero-estado')).toHaveText('Pendiente');
});
