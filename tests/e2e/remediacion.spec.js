import { test, expect } from '@playwright/test';
import {
  prepararPagina, conCDNSimulados, conRecursosExternosSimulados, conSesion, PERFILES, jwtFalso,
} from './api-simulada.js';

function diferido() {
  return Promise.withResolvers();
}

const vista = (page, id) => page.locator(`section.vista[data-vista="${id}"]`);

async function navegar(page, id) {
  await page.evaluate(destino => { location.hash = '#/' + destino; }, id);
  await expect(vista(page, id.split('?')[0])).toBeVisible();
}

async function preparar(page, opciones) {
  await prepararPagina(page, opciones);
  await conCDNSimulados(page);
  await conRecursosExternosSimulados(page);
  await page.addInitScript(() => localStorage.setItem('effi_mercado_quien_v1', 'Persona Uno'));
}

function corte(id) {
  return {
    corte: { id, archivo: `Corte sintético ${id}`, fecha: '2026-01-15', personas: ['Persona Uno'] },
    lineas: [], guias: [], asignaciones: {}, alistado: [],
  };
}

test('H-02 cancela el montaje tardío y deduplica la misma vista sin sustituir sus acciones', async ({ page }) => {
  await preparar(page);
  const esperandoConteos = diferido();
  const liberarConteos = diferido();
  const esperandoRecepcion = diferido();
  const liberarRecepcion = diferido();
  let recepciones = 0;
  await page.route('**/conteos/conteos.html', async route => {
    esperandoConteos.resolve();
    await liberarConteos.promise;
    await route.continue().catch(() => {});
  });
  await page.route('**/recepcion/recepcion.html', async route => {
    recepciones++;
    esperandoRecepcion.resolve();
    await liberarRecepcion.promise;
    await route.continue();
  });
  await page.goto('/#/generador');
  await page.evaluate(() => { location.hash = '#/conteos'; });
  await esperandoConteos.promise;
  await page.evaluate(() => { location.hash = '#/recepcion'; });
  await esperandoRecepcion.promise;
  await page.evaluate(() => {
    window.__shell.router.ir({ ruta: 'recepcion' });
    window.__shell.router.ir({ ruta: 'recepcion' });
  });
  liberarRecepcion.resolve();
  const recepcion = vista(page, 'recepcion');
  await expect(recepcion.locator('#f-cajas')).toBeVisible();
  await recepcion.locator('#f-cajas').fill('7');
  await recepcion.locator('#f-foto-galeria').evaluate(input => {
    input.addEventListener('click', e => {
      e.preventDefault();
      input.dataset.activada = 'sí';
    });
  });
  const handlerGlobal = await page.evaluate(() => typeof window.compartirWhatsApp);
  liberarConteos.resolve();
  await expect.poll(() => page.evaluate(() => window.__shell.vistas.obtener('conteos').ctx)).toBeNull();
  expect(recepciones).toBe(1);
  expect(handlerGlobal).toBe('undefined');
  expect(await page.evaluate(() => typeof window.compartirWhatsApp)).toBe(handlerGlobal);
  await recepcion.getByRole('button', { name: 'Galería' }).click();
  await expect(recepcion.locator('#f-foto-galeria')).toHaveAttribute('data-activada', 'sí');
  await expect(recepcion.locator('#f-cajas')).toHaveValue('7');
  await expect(vista(page, 'conteos').locator('#f-foto-galeria')).toHaveCount(0);
  await navegar(page, 'conteos');
  await expect(vista(page, 'conteos').locator('#f-foto-galeria')).not.toHaveAttribute('data-activada', 'sí');
});

test('H-01 conserva selección, foto, hora y firma al alternar formularios', async ({ page }) => {
  await preparar(page);
  await page.goto('/#/recepcion');
  const recepcion = vista(page, 'recepcion');
  await recepcion.locator('#f-tienda').selectOption('1');
  await recepcion.locator('#f-cajas').fill('7');
  await recepcion.locator('#f-fecha').fill('2026-01-15T09:04');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2QAAAABJRU5ErkJggg==', 'base64');
  await recepcion.locator('#f-foto-galeria').setInputFiles({ name: 'caja.png', mimeType: 'image/png', buffer: png });
  await expect(recepcion.locator('#foto-lista')).toBeVisible();
  const foto = await recepcion.locator('#foto-img').getAttribute('src');

  await navegar(page, 'cierre');
  const cierre = vista(page, 'cierre');
  await cierre.locator('#f-bodega').fill('Bodega de prueba');
  const firma = cierre.locator('#firma');
  await firma.scrollIntoViewIfNeeded();
  const rect = await firma.boundingBox();
  await page.mouse.move(rect.x + 15, rect.y + 15);
  await page.mouse.down();
  await page.mouse.move(rect.x + 45, rect.y + 35, { steps: 6 });
  await page.mouse.up();
  const trazos = () => firma.evaluate(canvas => {
    const a = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    return a.some((v, i) => i % 4 === 3 && v > 0);
  });
  await expect.poll(trazos).toBe(true);
  await navegar(page, 'conteos');
  const conteos = vista(page, 'conteos');
  await conteos.locator('#f-lote').fill('LOTE-ENSAYO');
  await navegar(page, 'recepcion');
  await expect(recepcion.locator('#f-cajas')).toHaveValue('7');
  await expect(recepcion.locator('#f-tienda')).toHaveValue('1');
  await expect(recepcion.locator('#f-fecha')).toHaveValue('2026-01-15T09:04');
  await expect(recepcion.locator('#foto-img')).toHaveAttribute('src', foto);
  await navegar(page, 'cierre');
  await expect(cierre.locator('#f-bodega')).toHaveValue('Bodega de prueba');
  await expect.poll(trazos).toBe(true);
  await navegar(page, 'conteos');
  await expect(conteos.locator('#f-lote')).toHaveValue('LOTE-ENSAYO');
});

test('H-03 el último corte gobierna las respuestas, el historial y la recarga', async ({ page }) => {
  const pendiente = diferido();
  const liberar = diferido();
  let demorar = true;
  await preparar(page, { rutas: {
    'GET /api/mercado?accion=corte': async ({ u }) => {
      const id = Number(u.searchParams.get('id'));
      if (id === 2 && demorar) {
        pendiente.resolve();
        await liberar.promise;
      }
      return corte(id);
    },
  } });
  await page.goto('/#/mercado?corte=1');
  const estado = vista(page, 'mercado').locator('#corte-bar-estado');
  await expect(estado).toHaveText('Guardado #1');
  await page.evaluate(() => { location.hash = '#/mercado?corte=2'; });
  await expect(vista(page, 'mercado')).toHaveAttribute('aria-busy', 'true');
  await pendiente.promise;
  await page.evaluate(() => { location.hash = '#/mercado?corte=3'; });
  await expect(estado).toHaveText('Guardado #3');
  demorar = false;
  liberar.resolve();
  await page.goBack();
  await expect(estado).toHaveText('Guardado #2');
  await page.goForward();
  await expect(estado).toHaveText('Guardado #3');
  await page.reload();
  await expect(estado).toHaveText('Guardado #3');
  const horario = vista(page, 'mercado').locator('#enc-horario');
  await horario.fill('Horario sin guardar');
  await page.evaluate(() => { location.hash = '#/mercado?corte=1'; });
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page).toHaveURL(/corte=3$/);
  await expect(horario).toHaveValue('Horario sin guardar');
});

test('M-01 recupera el inicio desde rutas inválidas', async ({ page }) => {
  await preparar(page);
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await page.goto('/#/%');
  await expect(vista(page, 'generador')).toBeVisible();
  await expect(page).toHaveURL(/#\/generador$/);
  for (const hash of ['#/constructor', '#/conteos/sub/extra']) {
    await page.evaluate(h => { location.hash = h; }, hash);
    await expect(page).toHaveURL(/#\/generador$/);
  }
  expect(errores).toEqual([]);
});

test('M-02 descarta Reporte y respuestas del usuario anterior, también al revocar el permiso', async ({ page }) => {
  let perfil = PERFILES.administrador;
  let vencida = false;
  let consultasCatalogo = 0;
  const esperando = diferido();
  const liberar = diferido();
  await preparar(page, { rutas: {
    'GET /api/users?accion=yo': () => vencida ? { status: 401, body: { error: 'Sesión expirada' } } : perfil,
    'POST /api/refresh': () => ({ status: 401, body: { error: 'Renovación expirada' } }),
    'GET /api/tiendas': async () => {
      if (++consultasCatalogo === 2) {
        esperando.resolve();
        await liberar.promise;
        return { tiendas: [{ id: 1, nombre: 'Catálogo anterior', inventario: [] }] };
      }
      return { tiendas: [{ id: 2, nombre: 'Catálogo nuevo', inventario: [] }] };
    },
  } });
  await conSesion(page);
  await page.goto('/#/generador');
  await expect(page.locator('#rail-usuario')).toContainText('Ana Admin');
  await navegar(page, 'reporte');
  await esperando.promise;
  await page.evaluate(() => lockCoord());
  await expect(vista(page, 'reporte').locator('#exclusionGrid')).toHaveCount(0);
  liberar.resolve();
  perfil = { ...PERFILES.administrador, nombre: 'Otra persona' };
  await page.evaluate(token => activateCoord(token, 'sintético'), jwtFalso(60, 'usuario-2'));
  await expect(page.locator('#rail-usuario')).toContainText('Otra persona');
  await navegar(page, 'reporte');
  await expect(vista(page, 'reporte').locator('#exclusionGrid')).toContainText('Catálogo nuevo');
  await expect(vista(page, 'reporte').locator('#exclusionGrid')).not.toContainText('Catálogo anterior');
  perfil = PERFILES.bodeguero;
  await page.evaluate(() => cargarPerfil());
  await expect(page).toHaveURL(/#\/generador$/);
  await expect(vista(page, 'reporte').locator('#exclusionGrid')).toHaveCount(0);
  perfil = PERFILES.administrador;
  await page.evaluate(() => cargarPerfil());
  await navegar(page, 'reporte');
  vencida = true;
  await page.evaluate(() => cargarPerfil());
  await expect(page).toHaveURL(/#\/generador$/);
  await expect(vista(page, 'reporte').locator('#exclusionGrid')).toHaveCount(0);
});

test('M-03 reintenta el script fallido y comparte una sola carga en curso', async ({ page }) => {
  await preparar(page);
  let solicitudes = 0;
  const esperando = diferido();
  const liberar = diferido();
  await page.route('https://cdn.sheetjs.com/**', async route => {
    if (++solicitudes === 1) return route.abort();
    esperando.resolve();
    await liberar.promise;
    await route.fulfill({ contentType: 'text/javascript', body: 'window.XLSX = { utils: {} };' });
  });
  await page.goto('/#/devoluciones');
  await expect(page.getByText('No se pudo abrir esta pantalla.', { exact: false })).toBeVisible();
  await expect(page.locator('script[src*="cdn.sheetjs.com"]')).toHaveCount(0);
  await navegar(page, 'generador');
  await page.evaluate(() => { location.hash = '#/devoluciones'; });
  await esperando.promise;
  await page.evaluate(() => { location.hash = '#/alistamiento'; });
  await expect(page.locator('#page-titulo')).toHaveText('Alistamiento');
  liberar.resolve();
  await expect(vista(page, 'alistamiento')).toBeVisible();
  expect(solicitudes).toBe(2);
  await navegar(page, 'devoluciones');
  expect(solicitudes).toBe(2);
});

test('M-04 pausa el sondeo de Mercado y conserva los tres iframes inactivos', async ({ page }) => {
  await preparar(page, { rutas: {
    'GET /api/mercado?accion=corte': () => corte(1),
    'GET /api/mercado?accion=alistado': () => ({ alistado: [] }),
  } });
  await page.clock.install();
  await page.goto('/#/mercado?corte=1');
  await expect(vista(page, 'mercado').locator('#corte-bar-estado')).toHaveText('Guardado #1');
  await vista(page, 'mercado').locator('.mk-tab[data-tab="persona"]').click();
  const sondeos = () => page.__llamadas.filter(x => x.clave.endsWith('accion=alistado')).length;
  await expect.poll(sondeos).toBeGreaterThan(0);
  const documentos = [];
  for (const id of ['almacen', 'manifiestos', 'trazabilidad']) {
    await navegar(page, id);
    const frame = vista(page, id).frameLocator('iframe');
    await expect(frame.locator('html')).toHaveClass(/effi-incrustado/);
    await frame.locator('html').evaluate((el, identificador) => { el.dataset.marcaTest = identificador; }, id);
    documentos.push([id, frame]);
  }
  await navegar(page, 'generador');
  const reloj = documentos[0][1].locator('#hclock');
  const horaOculta = await reloj.textContent();
  const antes = sondeos();
  await page.clock.fastForward(60000);
  await expect(reloj).toHaveText(horaOculta);
  expect(sondeos()).toBe(antes);
  for (const [id, frame] of documentos) {
    await expect(frame.locator('html')).toHaveAttribute('data-effi-vista-oculta', '');
    await expect(frame.locator('html')).toHaveAttribute('data-marca-test', id);
  }
  await navegar(page, 'almacen');
  await expect(reloj).not.toHaveText(horaOculta);
  await navegar(page, 'mercado');
  await expect.poll(sondeos).toBeGreaterThan(antes);
});

test('M-05 el menú cerrado no acepta foco y restaura el foco al cerrar', async ({ page }) => {
  await preparar(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/generador');
  const boton = page.locator('#topbar-menu');
  const enlace = page.locator('#rail [data-ruta="generador"]');
  await boton.focus();
  await enlace.evaluate(el => el.focus());
  await expect(boton).toBeFocused();
  await boton.press('Enter');
  await expect(enlace).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(boton).toBeFocused();
  await boton.click();
  await page.locator('#rail-velo').click({ position: { x: 375, y: 100 } });
  await expect(boton).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });
  await enlace.focus();
  await expect(enlace).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(boton).toBeFocused();
  await expect(boton).toHaveAttribute('aria-expanded', 'false');
});
