// Pestaña "Salidas" del panel de coordinador (unidades por ID y tienda de los
// cortes de Mercado). Datos sintéticos de salidasSinteticas().
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, sinPeticionesProhibidas, PERFILES } from './api-simulada.js';

async function abrir(page, perfil) {
  await prepararPagina(page, perfil ? { perfil } : {});
  await conCDNSimulados(page);
  await conSesion(page, perfil);
  await page.goto('/#/panel/salidas');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
}

test('Salidas: consulta, filtra por tienda, busca, ordena y abre el detalle', async ({ page }) => {
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await abrir(page);
  await expect(page.locator('#tab-salidas')).toBeVisible();
  // Abre con "Hoy"
  await expect(page.locator('.sl-presets [data-preset="hoy"]')).toHaveClass(/active/);
  await page.click('.sl-presets [data-preset="30"]');
  await expect(page.locator('#sl-kpis .sl-kpi').first()).toContainText('unidades');
  const consulta = page.__llamadas.filter(l => l.clave === 'GET /api/mercado?accion=salidas').at(-1);
  expect(new URL(consulta.url).searchParams.get('desde')).toMatch(/^\d{4}-\d{2}-\d{2}$/);

  // 30 barras, 3 tiendas, alias en lugar del nombre largo
  await expect(page.locator('#sl-dias .sl-col')).toHaveCount(30);
  await expect(page.locator('#sl-tiendas .sl-tienda')).toHaveCount(3);
  await expect(page.locator('#sl-tiendas')).toContainText('Norte');
  await expect(page.locator('#sl-aviso-rep')).toContainText('1 guía repetida');

  // Total de la franja = suma de la tabla
  const sumaTabla = async () => page.$$eval('#sl-tabla .sl-unid b', bs => bs.reduce((s, b) => s + Number(b.textContent.replace(/\D/g, '')), 0));
  const kpi = async () => Number((await page.locator('#sl-kpis .sl-kpi strong').first().textContent()).replace(/\D/g, ''));
  expect(await sumaTabla()).toBe(await kpi());

  // Filtro por tienda tocando la barra
  await page.click('#sl-tiendas [data-tienda="TIENDA PRUEBA SUR"]');
  await expect(page.locator('#sl-tienda')).toHaveValue('TIENDA PRUEBA SUR');
  await expect(page.locator('#sl-tabla .sl-grupo-cab')).toHaveCount(1);
  expect(await sumaTabla()).toBe(await kpi());
  await page.click('.sl-quitar');
  await expect(page.locator('#sl-tabla .sl-grupo-cab')).toHaveCount(3);

  // Búsqueda
  await page.fill('#sl-buscar', 'cafetera');
  await expect(page.locator('#sl-tabla .sl-fila')).toHaveCount(3);
  await page.fill('#sl-buscar', '');

  // Ranking y orden por ID
  await page.click('[data-vista="ranking"]');
  await expect(page.locator('#sl-tabla thead')).toContainText('Tienda');
  const unidades = await page.$$eval('#sl-tabla .sl-unid b', bs => bs.map(b => Number(b.textContent.replace(/\D/g, ''))));
  expect(unidades).toEqual([...unidades].sort((a, b) => b - a));
  await page.click('[data-orden="id"]');
  await expect(page.locator('th[aria-sort="ascending"]')).toContainText('ID');

  // Detalle de una fila
  await page.locator('#sl-tabla .sl-expandir').first().click();
  await expect(page.locator('#sl-tabla .sl-det')).toBeVisible();
  await expect(page.locator('#sl-tabla .sl-det')).toContainText('Días con salida');
  await expect(page.locator('#sl-tabla .sl-det-otras')).toContainText('también sale en');

  // Repetidas
  await page.click('#sl-aviso-rep .sl-link');
  await expect(page.locator('#sl-rep')).toHaveAttribute('open', '');
  await expect(page.locator('#sl-rep-tabla')).toContainText('1000306690');

  expect(errores).toEqual([]);
  await sinPeticionesProhibidas(page);
});

test('Salidas: sin el permiso no aparece la pestaña', async ({ page }) => {
  await abrir(page, PERFILES.bodeguero);
  await expect(page.locator('.tab-btn[data-tab="tab-salidas"]')).toHaveClass(/rol-oculto/);
  expect(page.__llamadas.some(l => l.clave === 'GET /api/mercado?accion=salidas')).toBe(false);
});
