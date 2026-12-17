// Rótulo en etiqueta 4×6: página 4in × 6in (girada si es horizontal), logo 2
// abajo a la derecha y diseño separado del de carta/A4.
import { test, expect } from '@playwright/test';
import { prepararPagina, sinPeticionesProhibidas } from './api-simulada.js';

// PNG 1×1 negro como logo 2 de prueba
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('rótulo 4×6 con dos logos y diseño propio', async ({ page }) => {
  await prepararPagina(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/#/rotulo');
  await page.waitForFunction(() => typeof openRotulo === 'function');
  await page.evaluate(l => localStorage.setItem('effi_rotulo_logo2_v1', l), LOGO);

  await page.selectOption('#rotulo-hoja-tam', '4x6');
  await page.fill('#rotulo-input-name', 'DEVOLUCIONES DE NOVIEMBRE\nYA\nRECIBIDAS Y PROCESADAS');
  await expect(page.locator('#rotulo-btn-imprimir')).toHaveText('Imprimir 4×6');
  await expect(page.locator('#rotulo-hoja-titulo')).toHaveText('Etiqueta 4×6 horizontal');
  await expect(page.locator('#rotulo-hoja .rn-logo2 img')).toHaveCount(1);
  await expect(page.locator('#rotulo-aviso')).toBeHidden();
  await expect(page.locator('#rotulo-logo2-aviso')).toBeHidden();
  if (process.env.E2E_CAPTURAS) await page.locator('.rotulo-modal').screenshot({ path: 'test-capturas/rotulo-4x6.png' });

  const html = await page.evaluate(async () => {
    let blob = null;
    const orig = URL.createObjectURL;
    URL.createObjectURL = b => { blob = b; return orig.call(URL, b); };
    window.open = () => ({ close() {} });
    printRotulo();
    return blob ? await blob.text() : null;
  });
  expect(html).toContain('@page { size: 4in 6in; margin: 0; }');
  expect(html).toContain('rotate(90deg)');
  expect(html).toContain('rn-logo2');

  // Volver a carta recupera el diseño de carta (logo 2 oculto por defecto)
  await page.selectOption('#rotulo-hoja-tam', 'carta');
  await expect(page.locator('#rotulo-hoja .rn-logo2')).toHaveCount(0);
  await expect(page.locator('#rotulo-logo2-pos')).toHaveValue('oculto');
  // Y de nuevo 4×6 conserva lo elegido allí
  await page.selectOption('#rotulo-hoja-tam', '4x6');
  await expect(page.locator('#rotulo-logo2-pos')).toHaveValue('inf-der');
  await sinPeticionesProhibidas(page);
});

test('rótulo 4×6 con muchos nombres pequeños para cortar', async ({ page }) => {
  await prepararPagina(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/#/rotulo');
  await page.waitForFunction(() => typeof openRotulo === 'function');
  await page.selectOption('#rotulo-hoja-tam', '4x6');
  await page.selectOption('#rotulo-modo', 'lista');
  await expect(page.locator('#rotulo-nombre-label')).toHaveText('Nombres (uno por línea)');
  await expect(page.locator('#rotulo-input-sub')).toBeHidden();
  await page.fill('#rotulo-input-name', 'Ana Rodríguez\nLuis\nMaría <b>José</b>\nBodega norte');
  await expect(page.locator('#rotulo-hoja .rn-celda')).toHaveCount(45);
  await expect(page.locator('#rotulo-aviso')).toBeHidden();
  if (process.env.E2E_CAPTURAS) await page.locator('.rotulo-modal').screenshot({ path: 'test-capturas/rotulo-4x6-lista.png' });

  // Sin repetir y con más nombres que espacios: aviso
  await page.uncheck('[data-rc="repetir"]');
  await page.fill('[data-rc="filas"]', '1');
  await expect(page.locator('#rotulo-aviso')).toContainText('más nombres que espacios');
  await page.fill('[data-rc="filas"]', '15');

  const html = await page.evaluate(async () => {
    let blob = null;
    const orig = URL.createObjectURL;
    URL.createObjectURL = b => { blob = b; return orig.call(URL, b); };
    window.open = () => ({ close() {} });
    printRotulo();
    return blob ? await blob.text() : null;
  });
  expect(html).toContain('@page { size: 4in 6in; margin: 0; }');
  expect(html).toContain('María &lt;b&gt;José');
  expect((html.match(/class="rn-celda"/g) || []).length).toBe(45);
  await sinPeticionesProhibidas(page);
});
