// Panel > Recepciones: corregir la tienda de una recepción.
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, sinPeticionesProhibidas, TIENDAS } from './api-simulada.js';

const [A, B] = TIENDAS.tiendas;
const fila = (id, t) => ({ id, tienda_id: t.id, tienda_nombre: t.nombre, cajas: 5, recibido_por: 'Persona Uno',
  creado_en: new Date(Date.now() - 3600000).toISOString(), recibido_en: null, ajuste_en: null, finalizado_en: null, foto_url: null });

async function abrir(page, enviados) {
  await conSesion(page);
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=recepciones': () => ({ recepciones: [fila(32, A), fila(33, A)], truncado: false, ahora: new Date().toISOString() }),
    'POST /api/conteos?accion=recepcion_tienda': ({ cuerpo }) => {
      enviados.push(cuerpo);
      const { foto_url, ...r } = fila(cuerpo.id, B);
      return { recepcion: r, ahora: new Date().toISOString() };
    },
  } });
  await page.goto('/#/panel/recepciones');
  await expect(page.locator('.rc-card')).toHaveCount(2);
}

for (const [w, h] of [[1440, 900], [390, 800]]) {
  test(`cambia la tienda sin perder una hora a medio escribir (${w} px)`, async ({ page }) => {
    const enviados = [];
    await page.setViewportSize({ width: w, height: h });
    await abrir(page, enviados);
    await page.locator('#rc-aj-33').fill('2026-01-15T09:04');
    if (process.env.E2E_CAPTURAS) await page.screenshot({ path: `test-capturas/recepcion-tarjetas-${w}.png` });
    await page.getByRole('button', { name: 'Cambiar la tienda de la recepción #32' }).click();
    const dlg = page.locator('#rc-tienda-dialogo');
    await expect(dlg).toContainText(`Ahora está en ${A.nombre}`);
    await expect(dlg.locator(`option[value="${A.id}"]`)).toHaveCount(0);   // la actual no se ofrece
    await dlg.getByRole('button', { name: 'Guardar' }).click();            // sin elegir no envía
    expect(enviados).toEqual([]);
    await dlg.locator('select').selectOption(String(B.id));
    if (process.env.E2E_CAPTURAS) await page.screenshot({ path: `test-capturas/recepcion-tienda-${w}.png` });
    await dlg.getByRole('button', { name: 'Guardar' }).click();
    await expect(dlg).toBeHidden();
    expect(enviados).toEqual([{ id: 32, tienda_id: B.id }]);
    await expect(page.locator('.rc-card[data-id="32"] .rc-tienda')).toHaveText(B.nombre);
    await expect(page.locator('.rc-card[data-id="33"] .rc-tienda')).toHaveText(A.nombre);
    await expect(page.locator('#rc-aj-33')).toHaveValue('2026-01-15T09:04');
    await sinPeticionesProhibidas(page);
  });
}

test('con filtro de tienda, la recepción corregida sale de la lista', async ({ page }) => {
  await abrir(page, []);
  await page.locator('#rc-tienda').selectOption(String(A.id));
  await page.getByRole('button', { name: 'Cambiar la tienda de la recepción #32' }).click();
  await page.locator('#rc-tienda-nueva').selectOption(String(B.id));
  await page.locator('#rc-tienda-ok').click();
  await expect(page.locator('.rc-card')).toHaveCount(1);
});
