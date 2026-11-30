import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion } from './api-simulada.js';

const trabajo = {
  id: 21, tienda_id: 1, tienda_nombre: 'TIENDA PRUEBA NORTE',
  producto_codigo: '4829', producto_nombre: 'AUDIFONOS BLUETOOTH PRO X2',
  lote: 'LOTE-SINTETICO', contado_por: 'Persona Uno', mesa: 1,
};
const inicio = { ultimo_id: 20, ahora: '2026-01-15T15:00:00Z' };

async function abrirEstacion(page) {
  await conSesion(page);
  await page.addInitScript(() => {
    window.enviosPrueba = [];
    // El cuadro se trata como cancelado: la aplicación no recibe acuse del dispositivo.
    window.print = () => window.enviosPrueba.push({
      lote: document.getElementById('view-lote').textContent,
      sencilla: document.body.classList.contains('print-single'),
    });
  });
  await page.goto('/#/panel/impresion');
  await expect(page.locator('#estacion-btn')).toBeVisible();
  await page.locator('#estacion-btn').click();
}

test('estación conserva polling tras navegar y documenta cancelación sin acuse físico', async ({ page }) => {
  let sinConexion = true;
  let reclamado = false;
  let reclamos = 0;
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=por_imprimir': ({ u }) => {
      if (!u.searchParams.has('despues_de')) return inicio;
      if (sinConexion) return { status: 503, body: { error: 'Conexión interrumpida' } };
      return { conteos: reclamado ? [] : [trabajo] };
    },
    'POST /api/conteos?accion=impreso': ({ cuerpo }) => {
      expect(cuerpo).toEqual({ id: trabajo.id });
      reclamos++;
      reclamado = true;
      return { reclamado: true };
    },
  } });
  await abrirEstacion(page);
  await expect(page.locator('#estacion-detalle')).toContainText('Se reintenta sola');
  expect(reclamos).toBe(0);
  await page.evaluate(() => { location.hash = '#/generador'; });
  await expect(page.locator('#vista-generador')).toBeVisible();
  sinConexion = false;
  // El timer real sigue vivo fuera de la pestaña de impresión.
  await expect.poll(() => page.evaluate(() => window.enviosPrueba), { timeout: 10000 })
    .toEqual([{ lote: 'LOTE-SINTETICO', sencilla: true }]);
  expect(reclamos).toBe(1);
  // El mock de cancelar el cuadro no devuelve confirmación. La cola aún registra el reclamo.
  await page.evaluate(() => cicloEstacion());
  expect(reclamos).toBe(1);
  await expect.poll(() => page.evaluate(() => window.enviosPrueba.length)).toBe(1);
});

test('dos estaciones reciben el mismo trabajo y solo imprime quien obtiene el reclamo', async ({ page, context }) => {
  const dos = Promise.withResolvers();
  let reclamado = false;
  const ids = [];
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=por_imprimir': ({ u }) => u.searchParams.has('despues_de')
      ? { conteos: reclamado ? [] : [trabajo] } : inicio,
    'POST /api/conteos?accion=impreso': async ({ cuerpo }) => {
      ids.push(cuerpo.id);
      if (ids.length === 2) dos.resolve();
      await dos.promise;
      if (reclamado) return { reclamado: false };
      reclamado = true;
      return { reclamado: true };
    },
  } });
  const otra = await context.newPage();
  await Promise.all([abrirEstacion(page), abrirEstacion(otra)]);
  await expect.poll(() => ids).toEqual([trabajo.id, trabajo.id]);
  const envios = async () => (await page.evaluate(() => window.enviosPrueba.length))
    + (await otra.evaluate(() => window.enviosPrueba.length));
  await expect.poll(envios).toBe(1);
});
