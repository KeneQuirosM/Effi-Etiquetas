// Regresiones de la auditoría visual: lo que se rompía según el ancho de pantalla.
import { expect, test } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados } from './api-simulada.js';

async function abrir(page, ruta, width, height = 844) {
  await prepararPagina(page);
  await conCDNSimulados(page);
  await conSesion(page);
  await page.setViewportSize({ width, height });
  await page.goto('/#/' + ruta);
}

for (const w of [390, 1024, 1280, 1440]) {
  test(`la etiqueta de la vista previa mantiene 10x15 y cabe en su hoja (${w})`, async ({ page }) => {
    await abrir(page, 'generador', w, 900);
    if (w < 768) await page.getByText('Vista previa', { exact: true }).click();
    await expect(page.locator('#etiqueta')).toBeVisible();
    await expect.poll(() => page.evaluate(() => {
      const e = document.getElementById('etiqueta').getBoundingClientRect();
      const h = document.querySelector('.gen-hoja').getBoundingClientRect();
      return Math.abs(e.height / e.width - 1.5) < 0.02 && e.left >= h.left - 1 && e.right <= h.right + 1;
    })).toBe(true);
  });
}

test('los select conservan la flecha en escritorio', async ({ page }) => {
  await abrir(page, 'conteos', 1440, 900);
  const sel = page.locator('[data-vista="conteos"] select').first();
  await expect(sel).toBeVisible();
  expect(await sel.evaluate(e => getComputedStyle(e).backgroundImage)).toContain('url(');
});

test('la barra fija de impresión masiva es opaca en el celular', async ({ page }) => {
  await abrir(page, 'masiva', 390);
  await expect(page.locator('#bulk-cola-btn')).toBeVisible();
  const fondo = await page.evaluate(() => {
    const s = getComputedStyle(document.querySelector('.masiva-barra'), '::before');
    return { pos: s.position, color: s.backgroundColor, contenido: s.content };
  });
  expect(fondo.contenido).not.toBe('none');
  expect(fondo.pos).toBe('fixed');
  expect(fondo.color).toMatch(/^rgb\(/);
});

test('los avisos no tapan la acción fija', async ({ page }) => {
  await abrir(page, 'masiva', 390);
  await expect(page.locator('#bulk-cola-btn')).toBeVisible();
  await page.evaluate(() => window.notify('Prueba', 'info', 8000));
  await page.waitForTimeout(500);
  const [aviso, boton] = await Promise.all([
    page.locator('#__notify_container > *').last().boundingBox(), page.locator('#bulk-cola-btn').boundingBox()]);
  expect(aviso.y + aviso.height).toBeLessThanOrEqual(boton.y);
});

for (const w of [390, 1024, 1440]) {
  test(`panel: pestañas agrupadas, la activa a la vista y sin desborde (${w})`, async ({ page }) => {
    await abrir(page, 'panel/bitacora', w, 900);
    await expect(page.locator('.coord-tabs .coord-grupo')).toHaveCount(4);
    const activa = page.locator('.coord-tabs [role="tab"][aria-selected="true"]');
    await expect(activa).toHaveText('Bitácora');
    await expect(activa).toBeInViewport({ ratio: 0.99 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('sin tienda elegida no se puede eliminar una tienda', async ({ page }) => {
  await abrir(page, 'panel/inventario', 1440, 900);
  await expect(page.locator('#m-eliminar-tienda')).toBeDisabled();
});

for (const [nombre, ruta, cuadros] of [['Manifiestos', '/manifiesto/manifiesto.html', 5], ['Devoluciones', '/#/devoluciones', 3]]) for (const w of [390, 1024, 1440]) {
  test(`${nombre}: cuadros rellenos de color con la cifra en blanco y alineada (${w})`, async ({ page }) => {
    await prepararPagina(page);
    await conCDNSimulados(page);
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto(ruta);
    await expect(page.locator('.metric-card')).toHaveCount(cuadros);
    const leer = () => page.locator('.metric-card').evaluateAll(cs => cs.map(c => {
      const v = c.querySelector('.metric-value');
      return { fondo: getComputedStyle(c).backgroundColor, cifra: getComputedStyle(v).color,
        fila: Math.round(c.getBoundingClientRect().top), y: Math.round(v.getBoundingClientRect().top), cabe: c.scrollWidth <= c.clientWidth };
    }));
    const r = await leer();
    expect(new Set(r.map(x => x.fondo)).size).toBe(cuadros);
    expect(r.every(x => x.cifra === 'rgb(255, 255, 255)' && x.cabe)).toBe(true);
    for (const x of r) expect(x.y).toBe(r.find(o => o.fila === x.fila).y);
    // En papel no se imprimen los fondos: la cifra tiene que ser oscura
    await page.emulateMedia({ media: 'print' });
    expect((await leer()).every(x => x.cifra === 'rgb(0, 0, 0)')).toBe(true);
  });
}
