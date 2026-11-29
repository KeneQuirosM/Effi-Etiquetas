// Regresión de la impresión masiva y del rótulo: el contenido impreso y su
// geometría deben coincidir con la línea base anterior al rediseño.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { prepararPagina, sinPeticionesProhibidas } from './api-simulada.js';

const archivo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'linea-base/impresion-masiva-rotulo.json');
const hash = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

test('impresión masiva y rótulo iguales a la línea base', async ({ page }) => {
  await prepararPagina(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);

  // ── Masiva: 2 + 1 etiquetas de la tienda 1
  await page.emulateMedia({ media: 'print' });
  const masiva = await page.evaluate(() => {
    let captura = null;
    window.print = () => {
      const area = document.getElementById('bulk-print-area');
      const vis = el => { const r = el.getBoundingClientRect(); return getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0; };
      // Lo único visible al imprimir debe ser el área de impresión
      const visibles = [...document.body.querySelectorAll('*')].filter(el => vis(el) && !area.contains(el) && !el.contains(area) && el.closest('body') && !el.closest('#__notify_container'))
        .map(el => el.id || el.className || el.tagName).slice(0, 5);
      captura = {
        html: area.innerHTML,
        etiquetas: [...area.querySelectorAll('.bulk-label')].map(l => { const r = l.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }),
        visiblesFuera: visibles,
      };
    };
    openBulk();
    const sel = document.getElementById('bulk-select-tienda');
    sel.value = sel.options[1].value; sel.dispatchEvent(new Event('change', { bubbles: true }));
    renderBulkList();
    const filas = [...document.querySelectorAll('#bulk-list .bulk-item[data-id]')];
    setBulkRowQty(filas[0], 2); setBulkRowQty(filas[1], 1);
    printBulk();
    return captura;
  });
  await page.emulateMedia({ media: 'screen' });

  // ── Rótulo: HTML del documento que se abre para imprimir
  const rotulo = await page.evaluate(async () => {
    let blob = null;
    const orig = URL.createObjectURL;
    URL.createObjectURL = b => { blob = b; return orig.call(URL, b); };
    window.open = () => ({ close() {} });
    openRotulo();
    document.getElementById('rotulo-input-name').value = 'PASILLO B';
    document.getElementById('rotulo-input-sub').value = 'Bodega <b>norte</b>';
    document.getElementById('rotulo-input-id').value = '12';
    printRotulo();
    return blob ? await blob.text() : null;
  });

  await sinPeticionesProhibidas(page);
  const resultado = {
    masiva: { etiquetas: masiva.etiquetas, visiblesFuera: masiva.visiblesFuera.filter(v => v !== 'toast'), htmlHash: hash(masiva.html), n: masiva.etiquetas.length },
    rotulo: { htmlHash: hash(rotulo || ''), largo: (rotulo || '').length, escapado: rotulo.includes('&lt;b&gt;norte') },
  };
  if (process.env.E2E_LINEA_BASE) { fs.writeFileSync(archivo, JSON.stringify(resultado, null, 2)); return; }
  const base = JSON.parse(fs.readFileSync(archivo, 'utf8'));
  expect(resultado).toEqual(base);
});
