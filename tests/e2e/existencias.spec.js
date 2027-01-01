// Pestaña "Existencias" del panel: inventario leído del Drive de cada tienda.
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, sinPeticionesProhibidas, PERFILES } from './api-simulada.js';

const t = (id, nombre, extra = {}) => ({ tienda_id: id, nombre, leido_en: '2027-01-10T11:00:00Z', intento_en: '2027-01-10T11:00:00Z', error: null, aviso: null, filas_fuera: 0, ...extra });
const DATOS = { ahora: '2027-01-10T12:00:00Z',
  tiendas: [
    t(1, 'TIENDA PRUEBA NORTE', { filas_fuera: 2, aviso: 'Cantidad: se usó la columna C (Stock), pero también podría ser D (Saldo).' }),
    t(2, 'TIENDA PRUEBA SUR', { error: 'No se pudo abrir <img src=x onerror="window.__xss=1">', intento_en: '2027-01-10T11:30:00Z' }),
    t(3, 'TIENDA SIN LEER', { leido_en: null, error: 'La pestaña del enlace ya no existe.' })
  ],
  productos: [
    [1, '4829', 'AUDIFONOS BLUETOOTH PRO X2', 30, 'L1', '2027-05-10', 'A1-02'], [1, '4829', 'AUDIFONOS BLUETOOTH PRO X2', 12, 'L2', 'mayo', 'A1-03'],
    [1, '5590', 'TECLADO MECANICO', 0, '', '', ''], [1, '77', 'CABLE <b>USB</b>', 3, '', '', 'B2'],
    [2, '12', 'LAMPARA DE MESA', 8, '', '', '']
  ] };

async function abrir(page, { perfil, datos = DATOS, ancho = 1440 } = {}) {
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.setViewportSize({ width: ancho, height: 900 });
  await prepararPagina(page, { ...(perfil ? { perfil } : {}), rutas: { 'GET /api/tiendas?accion=inventario': () => datos } });
  await conCDNSimulados(page);
  await conSesion(page, perfil);
  await page.goto('/#/panel/existencias');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
  return errores;
}
const metrica = (page, id) => page.locator(`#ex-metricas [data-filtro="${id}"]`);
const filas = page => page.locator('#ex-lista tbody tr');

test('Existencias: agrupa por tienda, dice qué tan al día está y filtra', async ({ page }) => {
  const errores = await abrir(page);
  await expect(page.locator('#ex-lista .vc-grupo')).toHaveCount(3);
  await expect(metrica(page, '')).toContainText('53 unidades');
  await expect(metrica(page, 'agotado').locator('strong')).toHaveText('1');
  await expect(metrica(page, 'bajo').locator('strong')).toHaveText('1');
  await expect(metrica(page, 'revisar')).toContainText('de 3 tiendas');
  await expect(filas(page)).toHaveCount(4);
  await expect(filas(page).first()).toContainText('42');
  await expect(filas(page).first()).toContainText('L1, vence 10/05/2027 (30)');
  await expect(page.locator('[data-tienda="1"]')).toContainText('2 filas de la hoja no se pudieron usar.');
  await expect(page.locator('[data-tienda="2"]')).toContainText('No se pudo abrir');
  await expect(page.locator('[data-tienda="3"]')).toContainText('Sin datos');
  await expect(page.locator('#ex-lista img')).toHaveCount(0);
  await expect(page.locator('#ex-lista')).toContainText('CABLE <b>USB</b>');
  if (process.env.E2E_CAPTURAS) await page.screenshot({ path: 'test-capturas/existencias.png', fullPage: true });

  await metrica(page, 'agotado').click();
  await expect(metrica(page, 'agotado')).toHaveAttribute('aria-pressed', 'true');
  await expect(filas(page)).toHaveCount(1);
  await metrica(page, 'agotado').click();
  await metrica(page, 'revisar').click();
  await expect(page.locator('#ex-lista .vc-grupo')).toHaveCount(2);
  await metrica(page, '').click();
  await page.fill('#ex-buscar', 'a1-03');
  await expect(filas(page)).toHaveCount(1);
  await page.fill('#ex-buscar', 'nada de esto');
  await expect(page.locator('#ex-lista')).toContainText('Nada coincide');
  await page.fill('#ex-buscar', '');
  await page.selectOption('#ex-tienda', { label: 'TIENDA PRUEBA SUR' });
  await expect(filas(page)).toHaveCount(1);
  expect(errores).toEqual([]);
  await sinPeticionesProhibidas(page);
});

test('Existencias: con muchas filas se completa al bajar y cada una queda en su tienda', async ({ page }) => {
  const datos = { ...DATOS, tiendas: [t(1, 'A'), t(2, 'B')],
    productos: Array.from({ length: 200 }, (_, i) => [i < 90 ? 1 : 2, String(i + 1), 'P' + i, 10, '', '', '']) };
  await abrir(page, { datos });
  await expect(filas(page).first()).toBeVisible();
  expect(await filas(page).count()).toBeLessThan(200);
  await expect.poll(async () => {
    await filas(page).last().scrollIntoViewIfNeeded();
    return filas(page).count();
  }).toBe(200);
  await expect(page.locator('[data-tienda="1"] tbody tr')).toHaveCount(90);
  await expect(page.locator('[data-tienda="2"] tbody tr')).toHaveCount(110);
});

test('Existencias: sin datos lo explica, y sin permiso no aparece ni se consulta', async ({ page, context }) => {
  await abrir(page, { datos: { ahora: DATOS.ahora, tiendas: [], productos: [] } });
  await expect(page.locator('#ex-lista')).toContainText('Todavía no hay existencias');
  const otra = await context.newPage();
  await abrir(otra, { perfil: PERFILES.bodeguero });
  await expect(otra.locator('.tab-btn[data-tab="tab-existencias"]')).toHaveClass(/rol-oculto/);
  expect(otra.__llamadas.some(l => l.clave === 'GET /api/tiendas?accion=inventario')).toBe(false);
});

test('Existencias en celular: sin desborde horizontal', async ({ page }) => {
  await abrir(page, { ancho: 375 });
  await expect(filas(page).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (process.env.E2E_CAPTURAS) await page.screenshot({ path: 'test-capturas/existencias-movil.png', fullPage: true });
});
