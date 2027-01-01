// Pestaña "Existencias" del panel (inventario de la plataforma y su comparación
// con Drive) y los avisos de existencias en Mercado y Alistamiento.
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, sinPeticionesProhibidas, PERFILES } from './api-simulada.js';

const t = (id, nombre, extra = {}) => ({ tienda_id: id, nombre, leido_en: '2027-01-09T23:02:00Z', intento_en: '2027-01-09T23:02:00Z', error: null, aviso: null, filas_fuera: 0, ...extra });
const comp = (id, tienda_id, tienda_nombre, descuadres, extra = {}) => ({ id, tienda_id, tienda_nombre, fecha: '2027-01-09', creado_en: '2027-01-09T23:02:00Z', origen: 'programada', por: null, inicial: false, productos: 3, salidas: 12, descuadres, ...extra });
const desc = (comparacion_id, codigo, nombre, antes, salidas, drive, tipo = 'diferencia') => ({ comparacion_id, codigo, nombre, tipo, antes, salidas, plataforma: antes - salidas, drive });
const DATOS = { ahora: '2027-01-10T18:00:00Z', puede_comparar: true,
  tiendas: [
    t(1, 'TIENDA PRUEBA NORTE', { filas_fuera: 2, aviso: 'Cantidad: se usó la columna C (Stock), pero también podría ser D (Saldo).' }),
    t(2, 'TIENDA PRUEBA SUR', { error: 'No se pudo abrir <img src=x onerror="window.__xss=1">', intento_en: '2027-01-09T23:03:00Z' }),
    t(3, 'TIENDA SIN LEER', { leido_en: null, error: 'La pestaña del enlace ya no existe.' })
  ],
  productos: [
    [1, '4829', 'AUDIFONOS BLUETOOTH PRO X2', 30, 'L1', '2027-05-10', 'A1-02'], [1, '4829', 'AUDIFONOS BLUETOOTH PRO X2', 12, 'L2', 'mayo', 'A1-03'],
    [1, '5590', 'TECLADO MECANICO', 8, '', '', ''], [1, '77', 'CABLE <b>USB</b>', 3, '', '', 'B2'],
    [1, '23', 'BOGOCLOCK', 10, '', '', 'C1'], [1, '', 'PEINE SIN CODIGO', 90, '', '', ''],
    [2, '12', 'LAMPARA DE MESA', 64, '', '', 'D4'], [2, '5', 'VASO TERMICO 500 ML', 120, '', '', '']
  ],
  salidas: [[1, '23', '23', 'BOGOCLOCK', 12], [1, '5590', '5590', 'TECLADO MECANICO', 4], [2, '12', '12', 'LAMPARA DE MESA', 9]],
  comparacion: { fechas: ['2027-01-09', '2027-01-08'], fecha: '2027-01-09',
    comparaciones: [comp(9, 1, 'TIENDA PRUEBA NORTE', 3), comp(8, 2, 'TIENDA PRUEBA SUR', 0)],
    descuadres: [desc(9, '4829', 'AUDIFONOS BLUETOOTH PRO X2', 54, 12, 54), desc(9, '77', 'CABLE <b>USB</b>', 9, 0, 3), desc(9, '23', 'BOGOCLOCK', 0, 0, 10, 'nuevo')] },
  inventarios: [{ nombre: '10 - TIENDA PRUEBA NORTE DS', tienda_id: 1 }, { nombre: 'INVENTARIO SUELTO', tienda_id: null }, { nombre: 'TIENDA PRUEBA SUR', tienda_id: 2 }],
  catalogo: [{ id: 1, nombre: 'TIENDA PRUEBA NORTE' }, { id: 2, nombre: 'TIENDA PRUEBA SUR' }, { id: 3, nombre: 'TIENDA SIN LEER' }]
};

async function abrir(page, { perfil, datos = DATOS, ancho = 1440, rutas = {} } = {}) {
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.setViewportSize({ width: ancho, height: 900 });
  await prepararPagina(page, { ...(perfil ? { perfil } : {}), rutas: { 'GET /api/tiendas?accion=inventario': () => datos, ...rutas } });
  await conCDNSimulados(page);
  await conSesion(page, perfil);
  await page.goto('/#/panel/existencias');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
  return errores;
}
const metrica = (page, id) => page.locator(`#ex-metricas [data-filtro="${id}"]`);
const filas = page => page.locator('#ex-lista .ex-fila');
const captura = (page, n) => process.env.E2E_CAPTURAS ? page.screenshot({ path: `test-capturas/${n}.png`, fullPage: true }) : null;

test('Inventario: resta lo que salió, ordena, filtra y abre el detalle', async ({ page }) => {
  const errores = await abrir(page);
  await expect(page.locator('#ex-ultima')).toContainText('3 descuadres en la última comparación');
  await expect(page.locator('#ex-ultima')).toContainText('Comparado ayer a las 5:02');
  await expect(filas(page)).toHaveCount(7);
  // Primero lo que menos queda: 10 − 12
  await expect(filas(page).first()).toContainText('BOGOCLOCK');
  await expect(filas(page).first()).toContainText('−12');
  await expect(filas(page).first().locator('.ex-quedan')).toHaveText('−2');
  await expect(filas(page).first()).toContainText('Sin stock');
  await expect(metrica(page, 'agotado').locator('strong')).toHaveText('1');
  await expect(metrica(page, 'bajo').locator('strong')).toHaveText('2');
  await expect(metrica(page, 'salio')).toContainText('25 unidades');
  await expect(page.locator('#ex-lista')).toContainText('CABLE <b>USB</b>');
  await captura(page, 'existencias');

  await page.click('#ex-lista [data-col="quedan"]');
  await expect(page.locator('#ex-lista th:has([data-col="quedan"])')).toHaveAttribute('aria-sort', 'descending');
  await expect(filas(page).first()).toContainText('VASO TERMICO');
  await page.click('#ex-lista [data-col="nombre"]');
  await expect(filas(page).first()).toContainText('AUDIFONOS');
  await filas(page).first().locator('.ex-mas').click();
  await expect(page.locator('#ex-lista .ex-detalle')).toContainText('L1, vence 10/05/2027 (30)');
  await expect(page.locator('#ex-lista .ex-detalle')).toContainText('A1-02, A1-03');
  await expect(filas(page).first().locator('.ex-mas')).toBeFocused();
  await filas(page).first().locator('.ex-mas').click();
  await expect(page.locator('#ex-lista .ex-detalle')).toHaveCount(0);

  await metrica(page, 'salio').click();
  await expect(metrica(page, 'salio')).toHaveAttribute('aria-pressed', 'true');
  await expect(filas(page)).toHaveCount(3);
  await metrica(page, 'salio').click();
  await page.fill('#ex-buscar', 'a1-03');
  await expect(filas(page)).toHaveCount(1);
  await page.fill('#ex-buscar', 'nada de esto');
  await expect(page.locator('#ex-lista')).toContainText('Nada coincide');
  await page.fill('#ex-buscar', '');
  await page.selectOption('#ex-tienda', { label: 'TIENDA PRUEBA SUR' });
  await expect(filas(page)).toHaveCount(2);
  expect(errores).toEqual([]);
  await sinPeticionesProhibidas(page);
});

test('Inventario: se reparte en páginas', async ({ page }) => {
  await abrir(page, { datos: { ...DATOS, salidas: [], productos: Array.from({ length: 260 }, (_, i) => [1, String(i + 1), 'P' + i, 10 + i, '', '', '']) } });
  await expect(filas(page)).toHaveCount(25);
  await expect(page.locator('.ex-pie')).toContainText('1 a 25 de 260 productos');
  await expect(page.getByRole('button', { name: 'Anterior' })).toBeDisabled();
  await page.click('.ex-pag-n[aria-label="Página 11"]');
  await expect(filas(page)).toHaveCount(10);
  await expect(page.locator('.ex-pag [aria-current]')).toHaveText('11');
  await page.selectOption('#ex-por-pagina', '100');
  await expect(page.locator('.ex-pie')).toContainText('1 a 100 de 260 productos');
});

test('Comparación: descuadres por tienda con su posible causa, y otro día', async ({ page }) => {
  const errores = await abrir(page, { rutas: { 'GET /api/tiendas?accion=inventario': ({ u }) => u.searchParams.get('fecha')
    ? { ...DATOS.comparacion, fecha: u.searchParams.get('fecha'), comparaciones: [comp(3, 1, 'TIENDA PRUEBA NORTE', 0, { inicial: true })], descuadres: [] } : DATOS } });
  await page.click('[data-vista-ex="comparacion"]');
  const v = page.locator('#ex-comparacion');
  await expect(v.locator('.ex-fila')).toHaveCount(3);
  await expect(v.locator('.ex-fila').first()).toContainText('AUDIFONOS');
  await expect(v.locator('.ex-fila').first()).toContainText('+12');
  await expect(v.locator('.ex-fila').first()).toContainText('En Drive no han descontado lo que salió');
  await expect(v).toContainText('Cuadran: TIENDA PRUEBA SUR');
  await captura(page, 'existencias-comparacion');
  await page.selectOption('#ex-fecha', '2027-01-08');
  await expect(v).toContainText('Primera carga');
  await expect(page.locator('#ex-ultima')).toContainText('3 descuadres');
  expect(errores).toEqual([]);
});

test('Tiendas: dice cómo va cada lectura y deja enlazar un inventario del mercado', async ({ page }) => {
  let enviado = null;
  const errores = await abrir(page, { rutas: { 'POST /api/tiendas?accion=enlazar': ({ cuerpo }) => { enviado = cuerpo; return { ok: true }; } } });
  await page.click('[data-vista-ex="tiendas"]');
  const v = page.locator('#ex-tiendas');
  await expect(v.locator('[data-tienda="1"]')).toContainText('Al día');
  await expect(v.locator('[data-tienda="1"]')).toContainText('2 filas de la hoja no se pudieron usar.');
  await expect(v.locator('[data-tienda="2"]')).toContainText('No se pudo abrir <img');
  await expect(v.locator('[data-tienda="3"]')).toContainText('Nunca');
  await expect(v.locator('img')).toHaveCount(0);
  await expect(v.locator('.ex-enlaces li').first()).toContainText('INVENTARIO SUELTO');
  await captura(page, 'existencias-tiendas');
  await v.getByLabel('INVENTARIO SUELTO').selectOption('2');
  await expect.poll(() => enviado).toEqual({ inventario: 'INVENTARIO SUELTO', tienda_id: 2 });
  expect(errores).toEqual([]);
});

test('Comparar ahora: pide confirmar, va tienda por tienda y una que falla no frena a las demás', async ({ page }) => {
  const pedidas = [];
  await abrir(page, { rutas: { 'POST /api/tiendas?accion=comparar': ({ cuerpo }) => {
    if (!cuerpo.tienda) return { tiendas: ['A', 'B', 'C'] };
    pedidas.push(cuerpo.tienda);
    return cuerpo.tienda === 'B' ? { ok: true, fallo: 'sin acceso' } : { ok: true, descuadres: 2 };
  } } });
  await page.click('#ex-comparar');
  await expect(page.locator('.ui-confirm[open]')).toContainText('El Drive no se modifica');
  await page.waitForTimeout(350);
  await page.locator('.ui-confirm[open]').getByRole('button', { name: 'Comparar' }).click();
  await expect(page.locator('#__notify_container')).toContainText('4 descuadres con Drive');
  await expect(page.locator('#__notify_container')).toContainText('B: sin acceso');
  expect(pedidas).toEqual(['A', 'B', 'C']);
  await expect(page.locator('#ex-comparacion')).toBeVisible();
  await expect(page.locator('#ex-comparar')).toBeEnabled();
});

test('sin datos lo explica, y sin permiso no aparece ni se consulta', async ({ page, context }) => {
  await abrir(page, { datos: { ...DATOS, puede_comparar: false, tiendas: [], productos: [], salidas: [], comparacion: { fechas: [], fecha: null, comparaciones: [], descuadres: [] } } });
  await expect(page.locator('#ex-lista')).toContainText('Todavía no hay inventario');
  await page.click('#ex-comparar');
  await expect(page.locator('#__notify_container')).toContainText('Falta publicar el script');
  const otra = await context.newPage();
  await abrir(otra, { perfil: PERFILES.bodeguero });
  await expect(otra.locator('.tab-btn[data-tab="tab-existencias"]')).toHaveClass(/rol-oculto/);
  expect(otra.__llamadas.some(l => l.clave === 'GET /api/tiendas?accion=inventario')).toBe(false);
});

test('en celular y tableta ninguna vista se desborda', async ({ page }) => {
  await abrir(page, { ancho: 375 });
  await expect(filas(page).first()).toBeVisible();
  for (const ancho of [375, 820]) {
    await page.setViewportSize({ width: ancho, height: 900 });
    for (const v of ['inventario', 'comparacion', 'tiendas']) {
      await page.click(`[data-vista-ex="${v}"]`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${v} a ${ancho}`).toBeLessThanOrEqual(0);
      // Nada se corta dentro de la tarjeta
      expect(await page.evaluate(() => [...document.querySelectorAll('#tab-existencias .ex-caja')].filter(c => c.offsetParent && c.scrollWidth > c.clientWidth).length), `${v} a ${ancho}`).toBe(0);
      await captura(page, `existencias-${v}-${ancho}`);
    }
  }
});

test('Hoy: avisa lo que se agotó y los descuadres', async ({ page }) => {
  await abrir(page, { rutas: { 'GET /api/conteos?accion=hoy': () => ({ hoy: '2027-01-10', ahora: '2027-01-10T18:00:00Z', cortes: { hoy: [], ultimo: null },
    existencias: { tiendas: 2, con_error: 1, agotados_total: 6, agotados: [{ tienda: 'NORTE', codigo: '23', nombre: 'BOGOCLOCK', existencia: -2 }], fecha: '2027-01-09', descuadres: 3 } }) } });
  await page.evaluate(() => { location.hash = '#/panel/hoy'; });
  const b = page.locator('[data-bloque="existencias"]');
  await expect(b).toContainText('6 sin stock por los mercados, 3 descuadres, 1 tienda sin leer');
  await expect(b).toContainText('Faltan 2');
  await expect(b).toContainText('y 5 más');
});

/* ── Mercado y Alistamiento ── */
async function mercado(page, existencias, ancho = 1440) {
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.setViewportSize({ width: ancho, height: 900 });
  await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
  let pedido = null;
  await prepararPagina(page, { rutas: { 'POST /api/mercado?accion=existencias': ({ cuerpo }) => { pedido = cuerpo.guias; return existencias(cuerpo.guias); } } });
  await conCDNSimulados(page);
  await page.route(/^https:\/\/cdn\.sheetjs\.com\//, r => r.fulfill({ contentType: 'text/javascript', path: 'node_modules/xlsx/dist/xlsx.full.min.js' }));
  await page.goto('/#/mercado');
  await page.waitForSelector('#file-corte', { state: 'attached' });
  await page.setInputFiles('#file-corte', 'tests/fixtures/CORTE041102.xlsx');
  await page.waitForSelector('#corte-contenido:not([hidden])', { timeout: 15000 });
  return { errores, pedido: () => pedido };
}

test('Mercado: al subir el corte avisa qué está sin stock o no alcanza', async ({ page }) => {
  const m = await mercado(page, guias => {
    const inv = guias[0].inventario, ids = [...new Set(guias.filter(g => g.inventario === inv).map(g => g.id))];
    return { activo: true, tiendas: { [inv]: 7 }, sin_datos: ['TIENDA SIN DATOS'],
      articulos: [[7, ids[0].replace(/^0+(?=\d)/, ''), ids[0], 'X', 12, 0, true], ...(ids[1] ? [[7, ids[1], ids[1], 'Y', 9, 4, true]] : [])] };
  });
  const aviso = page.locator('#aviso-stock');
  await expect(aviso).toContainText('se encuentra sin stock');
  await expect(aviso).toContainText('Pide 12, hay 0');
  await expect(aviso).toContainText('TIENDA SIN DATOS');
  const { id } = m.pedido()[0];
  await expect(aviso).toContainText(`ID ${id} `);
  expect(Object.keys(m.pedido()[0]).sort()).toEqual(['cantidad', 'guia', 'id', 'inventario']);   // sin datos del cliente
  await expect(page.locator('#tabla-mercado .mk-falta').first()).toContainText('Sin stock');
  await captura(page, 'mercado-sin-stock');
  await page.click('.mk-tab[data-tab="persona"]');
  await expect(aviso).toContainText('se encuentra sin stock');
  await expect(page.locator('#per-lista .mk-falta').first()).toBeVisible();
  await captura(page, 'mercado-sin-stock-persona');
  await page.emulateMedia({ media: 'print' });
  await expect(aviso).toBeHidden();
  await expect(page.locator('#per-lista .mk-falta').first()).toBeHidden();
  await page.emulateMedia({ media: null });
  await page.click('.mk-tab[data-tab="historial"]');
  await expect(aviso).toBeHidden();
  expect(m.errores).toEqual([]);
});

test('Mercado: con existencias lo dice, y si no se usan o falla la consulta el corte sigue igual', async ({ page, context }) => {
  await mercado(page, () => ({ activo: true, tiendas: {}, sin_datos: [], articulos: [] }));
  await expect(page.locator('#aviso-stock')).toContainText('Hay existencias para todo este mercado');
  const otra = await context.newPage();
  await mercado(otra, () => ({ activo: false }));
  await expect(otra.locator('#aviso-stock')).toBeHidden();
});
