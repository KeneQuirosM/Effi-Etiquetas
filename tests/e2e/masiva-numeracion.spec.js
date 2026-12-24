// Impresión masiva con el tipo de etiqueta Numeración (hoja de corte): directa,
// a la cola y desde la campanita. La hoja debe medir lo mismo que la del generador.
import { test, expect } from '@playwright/test';
import { prepararPagina, sinPeticionesProhibidas } from './api-simulada.js';
import { elegir, medirEtiqueta, finImpresion } from './impresion-util.js';

async function capturar(page) {
  await page.addInitScript(() => {
    window.impresiones = [];
    window.print = () => window.impresiones.push([...document.querySelectorAll('#bulk-print-area .bulk-label')].map(l => {
      const r = l.getBoundingClientRect();
      const g = l.querySelector('.bulk-numeracion');
      const rg = g?.getBoundingClientRect();
      const celdas = [...l.querySelectorAll('.num-box')];
      return { w: Math.round(r.width), h: Math.round(r.height),
        hoja: g && { x: Math.round(rg.left - r.left), y: Math.round(rg.top - r.top), w: Math.round(rg.width), h: Math.round(rg.height) },
        celdas: celdas.length, ids: [...new Set(celdas.map(c => c.textContent))], fs: celdas[0] && getComputedStyle(celdas[0]).fontSize };
    }));
  });
}
const sumar = (page, i) => page.locator('#bulk-list .bulk-item[data-id]').nth(i).locator('.bulk-qty-btn[data-step="1"]').click();

test('imprime una hoja de corte por copia, igual a la del generador', async ({ page }) => {
  await capturar(page);
  await prepararPagina(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/generador');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
  await elegir(page, { tienda: 1, producto: '3104', formato: 'numeracion' });
  const ref = (await medirEtiqueta(page)).partes['#label-numeracion'];
  await finImpresion(page);

  await page.goto('/#/masiva');
  await page.locator('#bulk-select-tienda').selectOption('1');
  await page.locator('#bulk-formato').selectOption('numeracion');
  await sumar(page, 0); await sumar(page, 1); await sumar(page, 1);   // 77 ×1, 3104 ×2
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => printBulk());
  const [hojas] = await page.evaluate(() => window.impresiones);
  expect(hojas.map(h => h.ids)).toEqual([['77'], ['3104'], ['3104']]);
  for (const h of hojas) {
    expect(h).toMatchObject({ w: 384, h: 576, celdas: 72 });
    expect(h.hoja).toEqual({ x: ref.x, y: ref.y, w: ref.w, h: ref.h });
  }
  await sinPeticionesProhibidas(page);
});

test('una hoja por página en el PDF', async ({ page }) => {
  await prepararPagina(page);
  await page.goto('/#/masiva');
  await page.waitForFunction(() => document.querySelectorAll('#bulk-select-tienda option').length > 1);
  await page.evaluate(() => {
    window.print = () => { window.html = document.getElementById('bulk-print-area').innerHTML; };
    imprimirEtiquetasMasivas(['77', '3104', '4829'].map(id => ({ id, formato: 'numeracion' })));
    document.getElementById('bulk-print-area').innerHTML = window.html;
    document.body.classList.add('print-bulk');
  });
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(await page.pdf({ preferCSSPageSize: true }));
  expect(doc.getPageCount()).toBe(3);
});

test('la cola lleva el tipo de etiqueta y la campanita lo imprime así', async ({ page }) => {
  let enviado = null, pendientes = [];
  await capturar(page);
  await prepararPagina(page, { rutas: {
    'POST /api/conteos?accion=cola': ({ cuerpo }) => {
      enviado = cuerpo;
      pendientes = [{ tipo: 'cola', id: 5, tienda_id: 1, tienda_nombre: 'TIENDA PRUEBA NORTE', producto_codigo: '77', producto_nombre: 'CEPILLO',
        copias: 1, formato: cuerpo.formato, pedido_por: 'Persona Uno', pedido_en: new Date().toISOString(), impreso_en: null }];
      return { status: 201, body: { productos: 1, etiquetas: 1, sumadas: 0 } };
    },
    'GET /api/conteos?accion=cola': () => ({ pendientes, impresas: [], ahora: new Date().toISOString() }),
    'POST /api/conteos?accion=cola_impreso': () => { pendientes = []; return { reclamado: true }; },
  } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/masiva');
  await page.locator('#bulk-select-tienda').selectOption('1');
  await page.locator('#bulk-formato').selectOption('numeracion');
  await sumar(page, 0);
  await page.locator('#bulk-cola-btn').click();
  await expect(page.locator('#cola-envio-resumen')).toContainText('1 etiqueta de numeración de TIENDA PRUEBA NORTE');
  await page.locator('#cola-quien').selectOption('Persona Uno');
  await page.locator('#cola-envio-ok').click();
  await expect.poll(() => enviado?.formato).toBe('numeracion');
  await page.locator('#page-head-acc [data-cola-abrir]').click();
  await expect(page.locator('#cola-dialogo .cola-item')).toContainText('1 copia · Numeración');
  await page.locator('#cola-dialogo').getByRole('button', { name: 'Imprimir 77' }).click();
  await expect.poll(() => page.evaluate(() => window.impresiones[0]?.[0]?.ids)).toEqual(['77']);
});

test('la barra cabe y queda alineada en cada ancho', async ({ page }) => {
  await prepararPagina(page);
  for (const [w, h] of [[1920, 900], [1440, 900], [1100, 800], [800, 900], [390, 800]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/#/masiva');
    await page.locator('#bulk-select-tienda').selectOption('1');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    // Con poll: la vista entra con una animación corta
    if (w >= 1280) await expect.poll(() => page.evaluate(() =>
      new Set([...document.querySelector('.masiva-barra').children].map(e => Math.round(e.getBoundingClientRect().top))).size)).toBe(1);
    else await page.waitForTimeout(400);
    if (process.env.E2E_CAPTURAS) await page.screenshot({ path: `test-capturas/masiva-numeracion-${w}.png` });
  }
});
