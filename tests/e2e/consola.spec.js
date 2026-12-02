// Consola limpia: ninguna vista (dentro del shell ni como página propia)
// produce errores de JavaScript, violaciones de CSP ni avisos propios.
// Corre en un Chromium limpio (sin extensiones) con la API simulada.
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, conRecursosExternosSimulados, CONFIG } from './api-simulada.js';

const RUTAS = ['generador', 'masiva', 'rotulo', 'panel', 'conteos', 'recepcion', 'cierre', 'mercado', 'devoluciones', 'alistamiento', 'reporte', 'almacen', 'manifiestos', 'trazabilidad'];
const PAGINAS = ['/conteos/conteos.html', '/recepcion/recepcion.html', '/cierre/cierre.html', '/devoluciones/devoluciones.html',
  '/alistamiento/alistamiento.html', '/mercado/mercado.html', '/manifiesto/manifiesto.html', '/stockforge/almacen4.html', '/trazabilidad.html'];

async function registrar(page) {
  const msgs = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) msgs.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', e => msgs.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e => console.error(`CSP ${e.violatedDirective} ${e.blockedURI}`));
  });
  return msgs;
}

test('consola limpia en todas las rutas del shell', async ({ page }) => {
  const msgs = await registrar(page);
  await prepararPagina(page, { config: { ...CONFIG, mostrar_btn_devoluciones: 'true', mostrar_btn_trazabilidad: 'true' } });
  await conCDNSimulados(page);
  await conRecursosExternosSimulados(page);
  await conSesion(page);
  await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
  for (const w of [390, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/#/generador');
    for (const r of RUTAS) {
      await page.evaluate(r => { location.hash = '#/' + r; }, r);
      await page.waitForTimeout(700);
    }
  }
  console.log(msgs.join('\n'));
  expect(msgs).toEqual([]);
});

for (const url of PAGINAS) {
  test(`consola limpia: ${url}`, async ({ page }) => {
    const msgs = await registrar(page);
    await prepararPagina(page);
    await conCDNSimulados(page);
    await conRecursosExternosSimulados(page);
  await conRecursosExternosSimulados(page);
    await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url);
    await page.waitForTimeout(900);
    console.log(url, msgs.join('\n'));
    expect(msgs).toEqual([]);
  });
}
