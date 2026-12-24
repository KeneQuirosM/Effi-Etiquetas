// Pestañas "Hoy" y "Vencimientos" del panel de coordinador.
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, sinPeticionesProhibidas, PERFILES } from './api-simulada.js';

const HOY = {
  hoy: '2026-12-02', ahora: '2026-12-02T16:00:00.000Z',   // miércoles 10:00 en Costa Rica
  recepciones: [
    { id: 1, tienda_nombre: 'TIENDA <img src=x onerror="window.__xss=1">', cajas: 4, recibido_por: 'Persona Uno', creado_en: '2026-11-23T14:00:00Z', ajuste_en: '2026-11-24T14:00:00Z' },
    { id: 2, tienda_nombre: 'TIENDA SIN AJUSTE', cajas: 1, recibido_por: 'Persona Dos', creado_en: '2026-12-01T14:00:00Z', ajuste_en: null },
    { id: 3, tienda_nombre: 'TIENDA EN PLAZO', cajas: 1, recibido_por: 'Persona Dos', creado_en: '2026-12-02T14:00:00Z', ajuste_en: '2026-12-02T15:00:00Z' },
  ],
  cortes: { hoy: [{ id: 7, fecha: '2026-12-02', horario: 'AM', lineas: 40, alistadas: 10, unidades: 90, guias: 60 }], ultimo: null },
  etiquetas: { cola: 5, conteos: 2 },
  sheets: { habilitado: true, pendientes: 3 },
  cierres: [{ id: 1, fecha: '2026-11-30', bodega: 'Central', responsable: 'Persona Uno', cumplidos: 25, total: 26 },
    { id: 2, fecha: '2026-11-28', bodega: 'Central', responsable: 'Persona Uno', cumplidos: 26, total: 26 }],
  vencimientos: { error: true },
};
const c = (id, venc, extra = {}) => ({ id, tienda_id: 1, tienda_nombre: 'TIENDA PRUEBA NORTE', producto_codigo: '4829', producto_nombre: 'AUDIFONOS BLUETOOTH PRO X2',
  lote: 'L' + id, vencimiento: venc, cantidad: 10, fecha: '2026-11-20', ...extra });
const VENC = { hoy: '2026-12-02', conteos: [c(1, '2026-11-25'), c(2, '2026-12-10'), c(3, '2026-12-10', { lote: 'L2', cantidad: 5 }), c(4, '2027-01-15'),
  c(5, '2027-02-20', { tienda_id: 2, tienda_nombre: 'TIENDA PRUEBA SUR', producto_codigo: '5590', producto_nombre: 'TECLADO MECANICO', lote: null })] };

async function abrir(page, ruta, { perfil, rutas = {} } = {}) {
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await prepararPagina(page, { ...(perfil ? { perfil } : {}), rutas: { 'GET /api/conteos?accion=hoy': () => HOY, 'GET /api/conteos?accion=vencimientos': () => VENC, ...rutas } });
  await conCDNSimulados(page);
  await conSesion(page, perfil);
  await page.goto(ruta);
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
  return errores;
}
const bloque = (page, k) => page.locator(`#hoy-bloques [data-bloque="${k}"]`);

test('Hoy: es la pestaña inicial del panel y resume cada módulo', async ({ page }) => {
  const errores = await abrir(page, '/#/panel');
  await expect(page).toHaveURL(/#\/panel\/hoy/);
  await expect(bloque(page, 'recepciones')).toContainText('1 vencida, 1 sin ajuste');
  await expect(bloque(page, 'recepciones')).toHaveClass(/hoy-alerta/);
  await expect(bloque(page, 'recepciones').locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await expect(bloque(page, 'cortes')).toContainText('30 líneas por alistar');
  await expect(bloque(page, 'cortes')).toContainText('10 de 40 líneas (25%)');
  await expect(bloque(page, 'etiquetas')).toContainText('7 pendientes');
  await expect(bloque(page, 'sheets')).toContainText('3 conteos sin copiar');
  await expect(bloque(page, 'cierres')).toContainText('falta el del martes, 1 de diciembre; el de hoy está pendiente');
  await expect(bloque(page, 'vencimientos')).toContainText('No se pudo consultar');
  expect(page.__llamadas.filter(l => l.clave === 'GET /api/conteos?accion=hoy')).toHaveLength(1);
  if (process.env.E2E_CAPTURAS) await page.screenshot({ path: 'test-capturas/hoy.png', fullPage: true });
  await bloque(page, 'etiquetas').getByRole('button').click();
  await expect(page.locator('#cola-dialogo')).toBeVisible();
  await page.keyboard.press('Escape');
  await bloque(page, 'recepciones').getByRole('link').click();
  await expect(page.locator('#tab-recepciones')).toBeVisible();
  expect(errores).toEqual([]);
  await sinPeticionesProhibidas(page);
});

test('Hoy: sin el permiso no aparece ni se consulta', async ({ page }) => {
  await abrir(page, '/#/panel', { perfil: PERFILES.bodeguero });
  await expect(page.locator('.tab-btn[data-tab="tab-hoy"]')).toHaveClass(/rol-oculto/);
  await expect(page.locator('#tab-hoy')).toBeHidden();
  expect(page.__llamadas.some(l => l.clave === 'GET /api/conteos?accion=hoy')).toBe(false);
});

test('Vencimientos: agrupa por tienda, filtra por plazo, tienda y texto', async ({ page }) => {
  const errores = await abrir(page, '/#/panel/vencimientos');
  const tramo = id => page.locator(`#vc-tramos [data-tramo="${id}"]`);
  await expect(tramo('vencido').locator('strong')).toHaveText('1');
  await expect(tramo('30')).toContainText('15 unidades');
  await expect(page.locator('.vc-grupo')).toHaveCount(2);
  await expect(page.locator('#vc-lista')).toContainText('15 (2 conteos)');
  await expect(page.locator('#vc-lista')).toContainText('Venció hace 7 días');
  if (process.env.E2E_CAPTURAS) await page.screenshot({ path: 'test-capturas/vencimientos.png', fullPage: true });
  await tramo('90').click();
  await expect(tramo('90')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#vc-lista tbody tr')).toHaveCount(1);
  await expect(page.locator('#vc-lista')).toContainText('Sin lote');
  await tramo('90').click();
  await page.selectOption('#vc-tienda', { label: 'TIENDA PRUEBA NORTE' });
  await expect(page.locator('#vc-lista tbody tr')).toHaveCount(3);
  await page.fill('#vc-buscar', 'l4');
  await expect(page.locator('#vc-lista tbody tr')).toHaveCount(1);
  expect(errores).toEqual([]);
});

test('Hoy y Vencimientos en celular: sin desborde horizontal', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await abrir(page, '/#/panel/hoy');
  await expect(bloque(page, 'cierres')).toBeVisible();
  const desborde = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await desborde()).toBeLessThanOrEqual(0);
  if (process.env.E2E_CAPTURAS) await page.screenshot({ path: 'test-capturas/hoy-movil.png', fullPage: true });
  await page.click('.tab-btn[data-tab="tab-vencimientos"]');
  await expect(page.locator('.vc-grupo').first()).toBeVisible();
  expect(await desborde()).toBeLessThanOrEqual(0);
  if (process.env.E2E_CAPTURAS) await page.screenshot({ path: 'test-capturas/vencimientos-movil.png', fullPage: true });
});
