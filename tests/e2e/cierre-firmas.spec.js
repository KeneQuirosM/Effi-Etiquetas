// Firma única (Cierre de bodega): cada persona confirma sus cierres sin firma
// y firma una sola vez. Datos ficticios.
import { test, expect } from '@playwright/test';
import { prepararPagina, conCDNSimulados } from './api-simulada.js';

const HOY = '2026-12-31';
const fila = (id, fecha, responsable, firmado = false) => ({ id, fecha, bodega: 'Bodega principal', responsable, items: null, cumplidos: 18, total: 18,
  observaciones: null, firmado, creado_en: '2026-12-31T15:00:00Z', actualizado_en: null });

async function abrir(page, { url = '/cierre/cierre.html', respuesta } = {}) {
  const envios = [];
  const base = await import('../../public/shared/cierre-checklist.js').then(() => globalThis.CierreChecklist.ITEMS);
  const marcas = Object.fromEntries(base.map((i, n) => [i.clave, n < 8 ? null : true]));
  const cierres = [fila(1, '2026-12-02', 'Persona Uno'), fila(2, '2026-12-03', 'Persona Uno'), fila(3, '2026-12-04', 'Persona Uno'),
    fila(4, '2026-12-07', 'Persona Dos'), fila(5, '2026-11-30', 'Persona Uno', true)].map(c => ({ ...c, items: marcas }));
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=cierres': () => ({ hoy: HOY, cierres }),
    'POST /api/conteos?accion=cierre_firmar': ({ cuerpo }) => {
      envios.push(cuerpo);
      return respuesta || { firmados: cuerpo.cierres.map(c => ({ id: c.id, items: c.items, cumplidos: 18, total: 18, observaciones: 'ok', actualizado_en: '2026-12-31T16:00:00Z', firmado: true })), omitidos: [] };
    }
  } });
  await conCDNSimulados(page);
  await page.goto(url);
  return envios;
}

async function dibujar(page) {
  const lienzo = page.locator('#fu-firma');
  await lienzo.scrollIntoViewIfNeeded();
  await lienzo.evaluate(e => e.scrollIntoView({ block: 'center' }));
  const r = await lienzo.boundingBox();
  await page.mouse.move(r.x + 40, r.y + 90);
  await page.mouse.down();
  for (let i = 1; i < 12; i++) await page.mouse.move(r.x + 40 + i * 14, r.y + 90 + (i % 2 ? -30 : 25), { steps: 3 });
  await page.mouse.up();
}

for (const [nombre, url, ancho] of [['celular', '/cierre/cierre.html', 390], ['escritorio en el shell', '/#/cierre', 1440]]) {
  test(`firma única: ${nombre}`, async ({ page }) => {
    await page.setViewportSize({ width: ancho, height: 900 });
    const captura = n => process.env.E2E_CAPTURAS && page.screenshot({ path: `test-capturas/firmas-${ancho}-${n}.png`, fullPage: false });
    const envios = await abrir(page, { url });
    await expect(page.locator('#af-titulo')).toHaveText('4 cierres sin firmar');
    await expect(page.locator('#af-detalle')).toHaveText('Persona Dos: 1 · Persona Uno: 3');
    await captura('aviso');
    await page.click('#btn-firmas');
    await expect(page.locator('#form-cierre')).toBeHidden();
    await expect(page.locator('#fu-firma-card')).toBeHidden();

    await page.selectOption('#fu-persona', 'Persona Uno');
    const dias = page.locator('.fu-dia');
    await expect(dias).toHaveCount(3);                       // solo los suyos y sin firma
    await expect(page.locator('.fu-dia input:checked')).toHaveCount(0);   // ninguno viene marcado
    await expect(page.locator('#fu-guardar')).toBeDisabled();
    await dias.nth(0).locator('input').check();
    await dias.nth(1).locator('input').check();
    await expect(page.locator('#fu-guardar')).toHaveText('Firmar 2 cierres');

    // Sin firma no se guarda
    await page.click('#fu-guardar');
    await expect(page.locator('#fu-firma-caja')).toHaveClass(/invalid/);

    // Una falla exige explicación
    await dias.nth(1).locator('.fu-ver').click();
    await dias.nth(1).locator('[data-punto="seguridad.alarma"] .seg-no').click();
    await expect(dias.nth(1).locator('.fu-resumen')).toContainText('17 de 18 cumplen');
    await captura('puntos');
    await dibujar(page);
    await page.click('#fu-guardar');
    await expect(dias.nth(1).locator('.fu-nota')).toHaveClass(/invalid/);
    await dias.nth(1).locator('textarea').fill('La alarma no armó');
    await dias.nth(1).locator('.fu-ver').click();
    await page.evaluate(() => scrollTo(0, 0));
    await captura('lista');
    await page.locator('#fu-firma').evaluate(e => e.scrollIntoView({ block: 'center' }));
    await captura('firma');

    await page.click('#fu-guardar');
    await expect(page.locator('dialog.ui-confirm[open] .ui-confirm-texto')).toContainText('Miércoles 2 de diciembre');
    await captura('confirmar');
    expect(envios).toHaveLength(0);
    await page.waitForTimeout(350);
    await page.click('dialog.ui-confirm[open] [data-respuesta="si"]');
    await expect(page.locator('#af-titulo')).toHaveText('2 cierres sin firmar');
    await expect(page.locator('#vista-firmas')).toBeHidden();
    await expect(page.locator('#form-cierre')).toBeVisible();

    expect(envios).toHaveLength(1);
    expect(envios[0].responsable).toBe('Persona Uno');
    expect(envios[0].firma).toMatch(/^data:image\/png;base64,/);
    expect(envios[0].cierres.map(c => c.id)).toEqual([1, 2]);
    expect(envios[0].cierres[1].items['seguridad.alarma']).toBe(false);
    expect(envios[0].cierres[1].nota).toBe('La alarma no armó');
    expect(envios[0].cierres[0].items['seguridad.alarma']).toBe(true);
  });
}

test('al cambiar de persona se borran la firma y lo marcado', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await abrir(page);
  await page.click('#btn-firmas');
  await page.selectOption('#fu-persona', 'Persona Uno');
  await page.locator('.fu-dia input').first().check();
  await dibujar(page);
  await expect(page.locator('#fu-firma-caja')).toHaveClass(/firmada/);
  await page.selectOption('#fu-persona', 'Persona Dos');
  await expect(page.locator('#fu-firma-caja')).not.toHaveClass(/firmada/);
  await expect(page.locator('.fu-dia')).toHaveCount(1);
  await expect(page.locator('#fu-guardar')).toBeDisabled();
});
