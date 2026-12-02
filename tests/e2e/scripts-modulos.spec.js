import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { prepararPagina, conCDNSimulados, conRecursosExternosSimulados, conSesion } from './api-simulada.js';

const feedback = '/_next-live/feedback/feedback.js';
const ajeno = 'https://vercel.live/_next-live/feedback/feedback.js';
const cdnAjeno = 'https://cdn.jsdelivr.net/npm/widget-ajeno/index.js';

for (const [id, html, entrada] of [
  ['alistamiento', 'alistamiento.html', 'alistamiento.js'],
  ['cierre', 'cierre.html', 'cierre.js'],
  ['conteos', 'conteos.html', 'conteos.js'],
  ['devoluciones', 'devoluciones.html', 'devoluciones.js'],
  ['mercado', 'mercado.html', 'mercado.js'],
  ['recepcion', 'recepcion.html', 'recepcion.js'],
  ['reporte', 'reporte_distribuidor_proveedor.html', 'reporte.js'],
]) {
  test(`monta ${id} con HTML de preview y solo carga sus scripts`, async ({ page }) => {
    await prepararPagina(page);
    await conCDNSimulados(page);
    await conRecursosExternosSimulados(page);
    if (id === 'reporte') await conSesion(page);
    await page.addInitScript(() => {
      localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno');
      window.violacionesScript = [];
      document.addEventListener('securitypolicyviolation', e => {
        if (e.effectiveDirective.startsWith('script-src')) window.violacionesScript.push(e.blockedURI);
      });
    });
    const rutaAjena = id === 'conteos' ? '/recepcion/recepcion.js' : '/conteos/conteos.js';
    const solicitudes = [];
    page.on('request', r => {
      if (r.resourceType() === 'script') solicitudes.push(new URL(r.url()));
    });
    await page.route(`**${feedback}`, route => route.fulfill({ status: 404 }));
    await page.route(`**/${id}/${html}`, async route => {
      const respuesta = await route.fetch({ maxRedirects: 0 });
      const body = (await respuesta.text()).replace(/\s+integrity="[^"]*"/g, '')
        .replace('</head>', `<script src="${feedback}"></script></head>`)
        .replace('</body>', `<div><script src="${ajeno}"></script>
          <script src="${cdnAjeno}"></script><script src="${rutaAjena}"></script></div></body>`);
      await route.fulfill({ response: respuesta, body });
    });

    await page.goto(`/#/${id}`);
    const raiz = page.locator(`section.vista[data-vista="${id}"]`);
    await expect(raiz).toBeVisible({ timeout: 5000 });
    await expect(raiz.locator('script')).toHaveCount(0);
    expect(solicitudes.some(u => u.pathname === `/${id}/${entrada}`)).toBe(true);
    expect(solicitudes.filter(u => [feedback, rutaAjena].includes(u.pathname)
      || [ajeno, cdnAjeno].includes(u.href)).map(u => u.href)).toEqual([]);
    expect(await page.evaluate(() => window.violacionesScript)).toEqual([]);
  });
}

test('una dependencia permitida conserva SRI y se reintenta después de un fallo de integridad', async ({ page }) => {
  await prepararPagina(page);
  await conRecursosExternosSimulados(page);
  const biblioteca = 'window.XLSX = { utils: {} };';
  const hash = 'sha384-' + createHash('sha384').update(biblioteca).digest('base64');
  let intentos = 0;
  await page.route('https://cdn.sheetjs.com/**', route => route.fulfill({
    contentType: 'text/javascript',
    body: ++intentos === 1 ? '' : biblioteca,
  }));
  await page.route('**/devoluciones/devoluciones.html', async route => {
    const respuesta = await route.fetch({ maxRedirects: 0 });
    const body = (await respuesta.text()).replace(/integrity="[^"]*"/, `integrity="${hash}"`);
    await route.fulfill({ response: respuesta, body });
  });

  await page.goto('/#/devoluciones');
  await expect(page.getByText('No se pudo abrir esta pantalla.', { exact: false })).toBeVisible();
  await expect(page.locator('script[src*="cdn.sheetjs.com"]')).toHaveCount(0);

  await page.evaluate(() => { location.hash = '#/generador'; });
  await expect(page.locator('#vista-generador')).toBeVisible();
  await page.evaluate(() => { location.hash = '#/devoluciones'; });
  await expect(page.locator('section.vista[data-vista="devoluciones"]')).toBeVisible();
  const script = page.locator('script[src*="cdn.sheetjs.com"]');
  await expect(script).toHaveAttribute('integrity', hash);
  await expect(script).toHaveAttribute('crossorigin', 'anonymous');
  expect(intentos).toBe(2);
});
