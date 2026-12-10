// Cola de etiquetas (campanita): enviar desde Impresión masiva, imprimir y
// quitar desde la campanita, y la estación imprimiendo la cola sola.
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, sinPeticionesProhibidas } from './api-simulada.js';

const hace = min => new Date(Date.now() - min * 60000).toISOString();
const deCola = (id, codigo, nombre, copias, extra = {}) => ({
  tipo: 'cola', id, tienda_id: 1, tienda_nombre: 'TIENDA PRUEBA NORTE', producto_codigo: codigo,
  producto_nombre: nombre, copias, pedido_por: 'Persona Uno', pedido_en: hace(3), impreso_en: null, ...extra,
});
const conteo = {
  tipo: 'conteo', id: 21, tienda_id: 1, tienda_nombre: 'TIENDA PRUEBA NORTE', producto_codigo: '3104',
  producto_nombre: 'CAFETERA ESPRESSO 15 BAR', lote: 'LOTE-SINTETICO', vencimiento: null, mesa: 1,
  contado_por: 'Persona Dos', copias: 1, pedido_por: 'Persona Dos', pedido_en: hace(10),
};

// Cada window.print deja { modo, etiquetas: [{ nombre, id }] } en window.impresiones
async function capturarImpresiones(page) {
  await page.addInitScript(() => {
    window.impresiones = [];
    window.print = () => {
      const bulk = document.body.classList.contains('print-bulk');
      window.impresiones.push(bulk
        ? { modo: 'masiva', etiquetas: [...document.querySelectorAll('#bulk-print-area .bulk-label')]
          .map(l => ({ nombre: l.querySelector('p').textContent, id: l.querySelector('p:last-child span').textContent })) }
        : { modo: 'sencilla', lote: document.getElementById('view-lote').textContent });
    };
  });
}

test('celular sin sesión: elige productos, dice quién es y los envía a la cola', async ({ page }) => {
  let enviado = null;
  await prepararPagina(page, { rutas: {
    'POST /api/conteos?accion=cola': ({ cuerpo }) => { enviado = cuerpo; return { status: 201, body: { productos: 2, etiquetas: 3, sumadas: 0 } }; },
  } });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/#/masiva');
  await page.locator('#bulk-select-tienda').selectOption('1');
  const filas = page.locator('#bulk-list .bulk-item[data-id]');
  await filas.nth(0).locator('.bulk-qty-btn[data-step="1"]').click();
  await filas.nth(0).locator('.bulk-qty-btn[data-step="1"]').click();
  await filas.nth(1).locator('.bulk-qty-btn[data-step="1"]').click();

  // La acción principal en celular es enviar a la cola, fija abajo
  const btn = page.locator('#bulk-cola-btn');
  await expect(btn).toHaveText('Enviar 3 a la cola');
  const caja = await btn.boundingBox();
  expect(caja.y + caja.height).toBeGreaterThan(800 - 20);
  await btn.click();

  const dlg = page.locator('#cola-envio');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('2 productos · 3 etiquetas de TIENDA PRUEBA NORTE');
  await dlg.locator('#cola-envio-ok').click();          // sin elegir persona no envía
  expect(enviado).toBeNull();
  await dlg.locator('#cola-quien').selectOption('Persona Dos');
  await dlg.locator('#cola-envio-ok').click();
  await expect(dlg).toBeHidden();
  expect(enviado).toEqual({ quien: 'Persona Dos', tienda_id: 1,
    items: [{ producto_codigo: '77', copias: 2 }, { producto_codigo: '3104', copias: 1 }] });   // la lista va por ID
  await expect(page.locator('#__notify_container')).toContainText('Enviadas a la cola: 3 etiquetas');
  await expect(btn).toBeDisabled();                       // se limpió la selección
  expect(await page.evaluate(() => localStorage.getItem('effi_cola_quien_v1'))).toBe('Persona Dos');
  await sinPeticionesProhibidas(page);
});

test('con sesión de Impresión no pregunta quién es', async ({ page }) => {
  let enviado = null;
  await conSesion(page);
  await prepararPagina(page, { rutas: {
    'POST /api/conteos?accion=cola': ({ cuerpo }) => { enviado = cuerpo; return { status: 201, body: { productos: 1, etiquetas: 1, sumadas: 0 } }; },
  } });
  await page.goto('/#/masiva');
  await page.locator('#bulk-select-tienda').selectOption('1');
  await page.locator('#bulk-list .bulk-item[data-id]').first().locator('.bulk-qty-btn[data-step="1"]').click();
  await page.locator('#bulk-cola-btn').click();
  await expect(page.locator('#cola-quien-campo')).toBeHidden();
  await page.locator('#cola-envio-ok').click();
  await expect.poll(() => enviado).toEqual({ tienda_id: 1, items: [{ producto_codigo: '77', copias: 1 }] });
});

test('campanita: muestra lo pendiente, imprime, reimprime y quita', async ({ page }) => {
  let pendientes = [deCola(5, '4829', 'AUDIFONOS BLUETOOTH PRO X2', 2), conteo, deCola(6, '77', 'CEPILLO <img src=x onerror="window.__xss=1"> FACIAL', 1)];
  let impresas = [];
  const reclamos = [], borradas = [];
  await capturarImpresiones(page);
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=cola': () => ({ pendientes, impresas, ahora: new Date().toISOString() }),
    'POST /api/conteos?accion=cola_impreso': ({ cuerpo }) => {
      reclamos.push([cuerpo.tipo, cuerpo.id]);
      const it = pendientes.find(p => p.tipo === cuerpo.tipo && p.id === cuerpo.id);
      pendientes = pendientes.filter(p => p !== it);
      if (it?.tipo === 'cola') impresas = [{ ...it, impreso_en: new Date().toISOString(), impreso_por: 'Persona Uno' }, ...impresas];
      return { reclamado: Boolean(it) };
    },
    'DELETE /api/conteos?accion=cola': ({ cuerpo }) => {
      borradas.push(cuerpo.id);
      pendientes = pendientes.filter(p => !(p.tipo === 'cola' && p.id === cuerpo.id));
      return { quitada: true };
    },
  } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/generador');

  const campana = page.locator('#page-head-acc [data-cola-abrir]');
  await expect(campana.locator('.cola-num')).toHaveText('4');
  await campana.click();
  const dlg = page.locator('#cola-dialogo');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.cola-item')).toHaveCount(3);
  await expect(dlg).toContainText('Conteo · Lote LOTE-SINTETICO · Persona Dos');
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();

  // Imprimir una etiqueta de la cola: 2 copias en un solo trabajo
  await dlg.getByRole('button', { name: 'Imprimir 4829' }).click();
  await expect.poll(() => page.evaluate(() => window.impresiones)).toEqual([
    { modo: 'masiva', etiquetas: [{ nombre: 'AUDIFONOS BLUETOOTH PRO X2', id: '4829' }, { nombre: 'AUDIFONOS BLUETOOTH PRO X2', id: '4829' }] }]);
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('#cola-lista .cola-item')).toHaveCount(2);
  await expect(campana.locator('.cola-num')).toHaveText('2');

  // Quitar (con confirmación)
  await dlg.getByRole('button', { name: 'Quitar de la cola 77' }).click();
  await page.locator('.ui-confirm [data-respuesta="si"]').click();
  await expect.poll(() => borradas).toEqual([6]);
  await expect(dlg.locator('#cola-lista .cola-item')).toHaveCount(1);
  // Los conteos no se quitan a mano: siguen su camino
  await expect(dlg.getByRole('button', { name: /Quitar de la cola/ })).toHaveCount(0);

  // Imprimir todo: el conteo sale con su etiqueta 4x6 (lote incluido)
  await dlg.locator('#cola-imprimir-todo').click();
  await expect.poll(() => page.evaluate(() => window.impresiones.length)).toBe(2);
  expect((await page.evaluate(() => window.impresiones))[1]).toEqual({ modo: 'sencilla', lote: 'LOTE-SINTETICO' });
  await expect(campana.locator('.cola-num')).toBeHidden();
  await expect(dlg).toContainText('No hay etiquetas por imprimir.');
  expect(reclamos).toEqual([['cola', 5], ['conteo', 21]]);

  // Reimprimir desde "Impresas en la última hora" no reclama de nuevo
  await dlg.locator('#cola-impresas-box summary').click();
  await dlg.getByRole('button', { name: 'Reimprimir 4829' }).click();
  await expect.poll(() => page.evaluate(() => window.impresiones.length)).toBe(3);
  expect(reclamos).toHaveLength(2);
  await sinPeticionesProhibidas(page);
});

test('campanita: si otra persona ya la imprimió, no se imprime dos veces', async ({ page }) => {
  await capturarImpresiones(page);
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=cola': () => ({ pendientes: [deCola(5, '4829', 'AUDIFONOS', 1)], impresas: [], ahora: new Date().toISOString() }),
    'POST /api/conteos?accion=cola_impreso': () => ({ reclamado: false }),
  } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/generador');
  await page.locator('#page-head-acc [data-cola-abrir]').click();
  await page.locator('#cola-dialogo').getByRole('button', { name: 'Imprimir 4829' }).click();
  await expect(page.locator('#__notify_container')).toContainText('ya la imprimió otra persona o la estación');
  expect(await page.evaluate(() => window.impresiones)).toEqual([]);
});

test('celular: la campanita está en la barra superior', async ({ page }) => {
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=cola': () => ({ pendientes: [deCola(5, '4829', 'AUDIFONOS', 3)], impresas: [], ahora: new Date().toISOString() }),
  } });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/#/masiva');
  const campana = page.locator('#topbar [data-cola-abrir]');
  await expect(campana).toBeVisible();
  await expect(campana.locator('.cola-num')).toHaveText('3');
  await campana.click();
  await expect(page.locator('#cola-dialogo .cola-item')).toHaveCount(1);
});

test('equipo sin vincular (cuando se exige): la campanita lo explica', async ({ page }) => {
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=cola': () => ({ status: 403, body: { error: 'Dispositivo no vinculado', codigo: 'dispositivo_no_vinculado' } }),
  } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/generador');
  await page.locator('#page-head-acc [data-cola-abrir]').click();
  await expect(page.locator('#cola-nota')).toContainText('Este equipo no está vinculado');
});

test('estación activa: imprime la cola sola en un trabajo y deja los conteos a su camino', async ({ page }) => {
  let pendientes = [deCola(5, '4829', 'AUDIFONOS BLUETOOTH PRO X2', 2), deCola(6, '3104', 'CAFETERA ESPRESSO 15 BAR', 1), conteo];
  const reclamos = [];
  await conSesion(page);
  await capturarImpresiones(page);
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=por_imprimir': ({ u }) => u.searchParams.has('despues_de')
      ? { conteos: [] } : { ultimo_id: 20, ahora: new Date().toISOString() },
    'GET /api/conteos?accion=cola': () => ({ pendientes, impresas: [], ahora: new Date().toISOString() }),
    'POST /api/conteos?accion=cola_impreso': ({ cuerpo }) => {
      reclamos.push([cuerpo.tipo, cuerpo.id]);
      const it = pendientes.find(p => p.tipo === cuerpo.tipo && p.id === cuerpo.id);
      pendientes = pendientes.filter(p => p !== it);
      return { reclamado: Boolean(it) };
    },
  } });
  await page.goto('/#/panel/impresion');
  await page.locator('#estacion-btn').click();
  await expect.poll(() => page.evaluate(() => window.impresiones), { timeout: 10000 }).toEqual([{ modo: 'masiva', etiquetas: [
    { nombre: 'AUDIFONOS BLUETOOTH PRO X2', id: '4829' }, { nombre: 'AUDIFONOS BLUETOOTH PRO X2', id: '4829' },
    { nombre: 'CAFETERA ESPRESSO 15 BAR', id: '3104' }] }]);
  expect(reclamos).toEqual([['cola', 5], ['cola', 6]]);
  await expect(page.locator('#estacion-log')).toContainText('2 copias · Cola · Persona Uno');

  // Reimprimir desde el registro de la estación usa la etiqueta de la cola
  await page.locator('#estacion-log .conteo-print').last().click();
  await expect.poll(() => page.evaluate(() => window.impresiones.length)).toBe(2);
  expect((await page.evaluate(() => window.impresiones))[1].etiquetas).toHaveLength(2);
});

test('estación: si la cola falla, los conteos se siguen imprimiendo sin marcar error', async ({ page }) => {
  let entregado = false;
  await conSesion(page);
  await capturarImpresiones(page);
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=por_imprimir': ({ u }) => u.searchParams.has('despues_de')
      ? { conteos: entregado ? [] : [{ ...conteo, id: 22 }] } : { ultimo_id: 20, ahora: new Date().toISOString() },
    'POST /api/conteos?accion=impreso': () => { entregado = true; return { reclamado: true }; },
    'GET /api/conteos?accion=cola': () => ({ status: 500, body: { error: 'Falta crear la cola de etiquetas' } }),
  } });
  await page.goto('/#/panel/impresion');
  await page.locator('#estacion-btn').click();
  await expect.poll(() => page.evaluate(() => window.impresiones), { timeout: 10000 })
    .toEqual([{ modo: 'sencilla', lote: 'LOTE-SINTETICO' }]);
  await expect(page.locator('#estacion-box')).not.toHaveClass(/error/);
});
