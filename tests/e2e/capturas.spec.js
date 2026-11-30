// Capturas de las vistas para compararlas con los mockups (no compara píxeles:
// se revisan a ojo). Corre solo con E2E_CAPTURAS=1; salen en test-capturas/ (o E2E_CAPTURAS_DIR).
import { test } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, sinPeticionesProhibidas, CONFIG } from './api-simulada.js';

const RUTAS = (process.env.E2E_RUTAS || 'generador,masiva,rotulo,panel').split(',');
const ANCHOS = process.env.E2E_ANCHOS
  ? process.env.E2E_ANCHOS.split(',').map(w => ({ n: w, w: Number(w), h: Number(w) < 768 ? 844 : 1000 }))
  : [{ n: 'escritorio', w: 1440, h: 1024 }, { n: 'movil', w: 390, h: 844 }];

test.skip(!process.env.E2E_CAPTURAS, 'solo con E2E_CAPTURAS=1');

for (const a of ANCHOS) {
  for (const r of RUTAS) {
    test(`captura ${r} ${a.n}`, async ({ page }) => {
      await prepararPagina(page, { config: { ...CONFIG, mostrar_btn_devoluciones: 'true', mostrar_btn_trazabilidad: 'true', ...(process.env.E2E_TEMA ? { decoracion_tema: process.env.E2E_TEMA } : {}) } });
      await conCDNSimulados(page);
      // Mercado con corte: la biblioteca real de Excel (copia local del devDependency, sin red)
      if (r.startsWith('mercado-') && r !== 'mercado-quien') {
        await page.route(/^https:\/\/cdn\.sheetjs\.com\//, route => route.fulfill({ contentType: 'text/javascript', path: 'node_modules/xlsx/dist/xlsx.full.min.js' }));
      }
      await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
      if (r.startsWith('panel') || r === 'reporte' || process.env.E2E_SESION) await conSesion(page);
      await page.setViewportSize({ width: a.w, height: a.h });
      await page.goto('/#/' + (['login', 'menu', 'estados'].includes(r) ? 'generador' : r.startsWith('mercado-') ? 'mercado' : r));
      await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
      if (r === 'generador') {
        await page.evaluate(() => { const s = document.getElementById('select-tienda'); s.value = '1'; s.dispatchEvent(new Event('change')); const p = document.getElementById('select-producto'); p.value = '4829'; p.dispatchEvent(new Event('change')); });
      }
      if (r === 'masiva') {
        await page.evaluate(() => { const s = document.getElementById('bulk-select-tienda'); s.value = s.options[1].value; s.dispatchEvent(new Event('change')); });
      }
      // Mercado con un corte cargado (fixture anonimizado) y la pestaña pedida: mercado-corte, mercado-asignacion, mercado-persona, mercado-quien
      if (r.startsWith('mercado-')) {
        const vista = r.slice(8);
        if (vista === 'quien') {
          await page.click('#btn-quien');
        } else {
          await page.setInputFiles('#file-corte', 'tests/fixtures/CORTE041102.xlsx');
          await page.waitForSelector('#corte-contenido:not([hidden])', { timeout: 15000 });
          if (vista !== 'corte') await page.click(`.mk-tab[data-tab="${vista}"]`);
        }
      }
      if (r === 'login') await page.click('#btn-coord-toggle');
      if (r === 'menu' && a.w < 1024) await page.click('#topbar-menu');
      if (r === 'estados') await page.evaluate(() => {
        showOfflineBanner('No hay conexión con el servidor. Se muestra la copia guardada en este equipo.');
        notify('Etiqueta enviada a imprimir', 'success', 0);
        notify('No se pudo guardar el producto', 'error', 0, { texto: 'Reintentar', alHacer() {} });
        notify('Revisa la cantidad antes de guardar', 'warn', 0);
        confirmar({ titulo: '¿Eliminar la tienda?', mensaje: 'Se borran también sus productos. No se puede deshacer.', aceptar: 'Eliminar', peligro: true });
      });
      await page.waitForTimeout(1200);
      await page.screenshot({ path: `${process.env.E2E_CAPTURAS_DIR || 'test-capturas'}/${r.replace(/\//g, '-')}-${a.n}.png`, fullPage: true });
      await sinPeticionesProhibidas(page);
    });
  }
}
