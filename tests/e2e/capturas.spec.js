// Capturas de las vistas para compararlas con los mockups (no compara píxeles:
// se revisan a ojo). Corre solo con E2E_CAPTURAS=1; salen en test-capturas/ (o E2E_CAPTURAS_DIR).
import { test } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, sinPeticionesProhibidas, CONFIG } from './api-simulada.js';

const RUTAS = (process.env.E2E_RUTAS || 'generador,masiva,rotulo,panel').split(',');
const ANCHOS = [{ n: 'escritorio', w: 1440, h: 1024 }, { n: 'movil', w: 390, h: 844 }];

test.skip(!process.env.E2E_CAPTURAS, 'solo con E2E_CAPTURAS=1');

for (const a of ANCHOS) {
  for (const r of RUTAS) {
    test(`captura ${r} ${a.n}`, async ({ page }) => {
      await prepararPagina(page, { config: { ...CONFIG, mostrar_btn_devoluciones: 'true', mostrar_btn_trazabilidad: 'true' } });
      await conCDNSimulados(page);
      await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
      if (r.startsWith('panel') || r === 'reporte' || process.env.E2E_SESION) await conSesion(page);
      await page.setViewportSize({ width: a.w, height: a.h });
      await page.goto('/#/' + (r === 'login' || r === 'menu' ? 'generador' : r));
      await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
      if (r === 'generador') {
        await page.evaluate(() => { const s = document.getElementById('select-tienda'); s.value = '1'; s.dispatchEvent(new Event('change')); const p = document.getElementById('select-producto'); p.value = '4829'; p.dispatchEvent(new Event('change')); });
      }
      if (r === 'masiva') {
        await page.evaluate(() => { const s = document.getElementById('bulk-select-tienda'); s.value = s.options[1].value; s.dispatchEvent(new Event('change')); });
      }
      if (r === 'login') await page.click('#btn-coord-toggle');
      if (r === 'menu' && a.w < 1024) await page.click('#topbar-menu');
      await page.waitForTimeout(1200);
      await page.screenshot({ path: `${process.env.E2E_CAPTURAS_DIR || 'test-capturas'}/${r.replace(/\//g, '-')}-${a.n}.png`, fullPage: true });
      await sinPeticionesProhibidas(page);
    });
  }
}
