// Sesión del coordinador ante fallas momentáneas, e IDs de producto maliciosos
import { expect, test } from '@playwright/test';
import { conSesion, jwtFalso, PERFILES, prepararPagina } from './api-simulada.js';

const guardado = page => page.evaluate(() => localStorage.getItem('effi_coord_refresh_v1'));

for (const [nombre, status] of [['503', 503], ['429', 429], ['sin red', 0]]) {
  test(`una falla momentánea al renovar (${nombre}) conserva la sesión y se recupera sola`, async ({ page }) => {
    let vencida = false, falla = true;
    await prepararPagina(page, { rutas: {
      'GET /api/users?accion=yo': () => vencida ? { status: 401, body: { error: 'Token inválido' } } : PERFILES.administrador,
      'POST /api/refresh': () => {
        if (falla) return { status, body: { error: 'no disponible' } };
        vencida = false;
        return { token: jwtFalso(), refresh_token: 'r2' };
      },
    } });
    if (!status) await page.context().route('**/api/refresh', (route) => falla ? route.abort() : route.fallback());
    await conSesion(page);
    await page.goto('/#/generador');
    await expect(page.locator('#rail-usuario')).toContainText('Ana Admin');
    vencida = true;
    await page.evaluate(() => cargarPerfil());
    expect(await guardado(page)).toBe('r1');
    expect(await page.evaluate(() => coordUnlocked)).toBe(true);
    falla = false;
    await page.evaluate(() => cargarPerfil());
    expect(await guardado(page)).toBe('r2');
  });
}

test('un 401 al renovar sí cierra la sesión', async ({ page }) => {
  let vencida = false;
  await prepararPagina(page, { rutas: {
    'GET /api/users?accion=yo': () => vencida ? { status: 401, body: {} } : PERFILES.administrador,
    'POST /api/refresh': () => ({ status: 401, body: { error: 'Sesión expirada' } }),
  } });
  await conSesion(page);
  await page.goto('/#/generador');
  await expect(page.locator('#rail-usuario')).toContainText('Ana Admin');
  vencida = true;
  await page.evaluate(() => cargarPerfil());
  expect(await guardado(page)).toBeNull();
  expect(await page.evaluate(() => coordUnlocked)).toBe(false);
});

test('al abrir con el token vencido y el servicio caído no se pierde la sesión', async ({ page }) => {
  await prepararPagina(page, { rutas: {
    'GET /api/users?accion=yo': () => ({ status: 401, body: {} }),
    'POST /api/refresh': () => ({ status: 503, body: {} }),
  } });
  await conSesion(page);
  await page.addInitScript(t => localStorage.setItem('effi_coord_session_v1', t), jwtFalso(-5));
  await page.goto('/#/generador');
  await expect(page.locator('#select-tienda option')).toHaveCount(3);
  expect(await guardado(page)).toBe('r1');
  expect(await page.evaluate(() => coordUnlocked)).toBe(true);
});

test('un ID con código no se ejecuta en Gestionar inventario y el producto se puede eliminar', async ({ page }) => {
  const id = "x\\');window.__xss=localStorage.getItem(`effi_coord_refresh_v1`);//";
  await prepararPagina(page, { tiendas: { tiendas: [{ id: 1, nombre: 'T', inventario: [{ id, producto: 'MALICIOSO', _dbId: 9 }] }] } });
  await conSesion(page);
  await page.goto('/#/panel/hoy');
  await expect(page.locator('#rail-usuario')).toContainText('Ana Admin');
  await page.evaluate(() => switchTab('tab-manage'));
  await page.locator('#m-select-tienda').selectOption('1');
  const lista = page.locator('#manage-inv-list');
  await expect(lista.locator('.input-id')).toHaveValue(id);
  expect(await lista.locator('button[onclick]').count()).toBe(0);
  await lista.getByTitle('Eliminar').click();
  await expect(lista).toContainText('Sin productos');
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
});
