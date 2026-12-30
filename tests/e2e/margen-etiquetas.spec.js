// Las reglas @page no se acotan a una vista: la de un módulo abierto antes no
// puede cambiar el margen de las etiquetas 4×6 (salían encogidas y con la
// fecha y la URL del navegador después de pasar por Mercado).
import { test, expect } from '@playwright/test';
import { prepararPagina, conCDNSimulados } from './api-simulada.js';

// Reglas @page sin nombre vigentes en el documento, en orden de cascada
const reglasPage = page => page.evaluate(() => {
  const out = [];
  const recorrer = rs => { for (const r of rs) {
    if (r instanceof CSSPageRule) { if (!r.selectorText) out.push(r.style.cssText); } else if (r.cssRules) recorrer(r.cssRules);
  } };
  for (const s of document.styleSheets) { if (s.disabled) continue; try { recorrer(s.cssRules); } catch (_) {} }
  return out;
});

test('después de abrir Mercado, la etiqueta sigue saliendo a 4×6 sin margen', async ({ page }) => {
  await prepararPagina(page);
  await conCDNSimulados(page);
  await page.goto('/#/masiva');
  await page.waitForFunction(() => document.querySelectorAll('#bulk-select-tienda option').length > 1);
  const antes = await reglasPage(page);
  await page.goto('/#/mercado');
  await page.waitForSelector('style[data-vista-css="mercado"]', { state: 'attached' });
  await expect(page.locator('.vista[data-vista="mercado"] .mk-tabs')).toBeVisible();
  // Imprime sin salir de Mercado, como la campanita o la estación.
  // Lo que ve window.print() en el momento de imprimir
  await page.evaluate(() => {
    window.print = () => { window.html = document.getElementById('bulk-print-area').innerHTML; };
    imprimirEtiquetasMasivas([{ id: '132', formato: 'numeracion' }]);
    document.getElementById('bulk-print-area').innerHTML = window.html;
    document.body.classList.add('print-bulk');
  });
  const pdf = await page.pdf({ preferCSSPageSize: true });
  if (process.env.E2E_PDF) (await import('node:fs')).writeFileSync(process.env.E2E_PDF, pdf);
  expect(await reglasPage(page)).toEqual(antes);
});

test('las listas de Mercado conservan su margen de 12 mm dentro de la app', async ({ page }) => {
  await prepararPagina(page);
  await conCDNSimulados(page);
  await page.goto('/#/mercado');
  const raiz = page.locator('.vista[data-vista="mercado"]');
  await expect(raiz.locator('.mk-tabs')).toBeVisible();
  const nombre = await raiz.evaluate(r => getComputedStyle(r).page);
  const margen = await page.evaluate(n => {
    for (const r of document.querySelector('style[data-vista-css="mercado"]').sheet.cssRules) {
      for (const x of [r, ...(r.cssRules || [])]) if (x instanceof CSSPageRule && x.selectorText === n) return x.style.margin;
    }
  }, nombre);
  expect(margen).toBe('12mm');
  if (process.env.E2E_PDF) {
    const fs = await import('node:fs');
    fs.writeFileSync(process.env.E2E_PDF.replace('.pdf', '-lista.pdf'), await page.pdf({ preferCSSPageSize: true }));
    await raiz.evaluate(r => {
      r.dataset.imprimir = 'hoja';
      r.querySelector('.mk-hoja').innerHTML = '<section class="hoja-sec"><p>Hoja uno</p></section><section class="hoja-sec"><p>Hoja dos</p></section>';
    });
    fs.writeFileSync(process.env.E2E_PDF.replace('.pdf', '-hoja.pdf'), await page.pdf({ preferCSSPageSize: true }));
  }
});
