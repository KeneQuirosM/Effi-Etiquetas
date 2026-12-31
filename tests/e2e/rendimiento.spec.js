// Cambios de rendimiento: lo que se ve y se imprime debe quedar igual, con
// menos pintado y menos peticiones.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { prepararPagina, conCDNSimulados, conSesion } from './api-simulada.js';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const LIB_XLSX = readFileSync(require.resolve('xlsx/dist/xlsx.full.min.js'), 'utf8');
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const contar = (page, clave) => page.__llamadas.filter(l => l.clave === clave).length;

test('Manifiestos: tras cada lectura la tabla queda igual que con el pintado completo', async ({ page }) => {
  await prepararPagina(page);
  await conCDNSimulados(page);
  await page.route(/^https:\/\/cdn\.sheetjs\.com\//, r => r.fulfill({ contentType: 'text/javascript', body: LIB_XLSX }));
  await page.goto('/manifiesto/manifiesto.html');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Guía'], ...['1000300001', '1000300002', '1000300003', '1000300004', 'BC00012345'].map(g => [g])]), 'H');
  await page.setInputFiles('#fileInput', { name: 'm.xlsx', mimeType: 'application/octet-stream', buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) });
  await expect(page.locator('#dashTotal')).toHaveText('5');

  const r = await page.evaluate(() => {
    let completos = 0;
    const original = window.renderTablaGuias;
    window.renderTablaGuias = function () { completos++; return original.apply(this, arguments); };
    const foto = () => document.getElementById('guiasTableBody').innerHTML.replace(/ class=""/g, '').replace(/\s+/g, ' ') + document.getElementById('tablaContador').textContent;
    const distintas = [];
    setObservacion('1000300003', 'Alterado', document.querySelectorAll('.obs-select')[2]);
    // Faltante del medio, última, repetida, no manifestada, otra vez, y otras dos formas de la misma guía
    const lecturas = ['1000300003', 'BC00012345', '1000300003', '1000999999', '1000300001', '1000999999', '1W55555', 'CR1W55555', '1000300002'];
    for (const guia of lecturas) {
      const campo = document.getElementById('scanInput');
      campo.value = guia;
      onScanEnter({ key: 'Enter', target: campo });
      const parcial = foto();
      original();
      if (parcial !== foto()) distintas.push(guia);
    }
    return { completos, distintas, filas: document.querySelectorAll('#guiasTableBody tr').length, resaltadas: document.querySelectorAll('.fila-ultima').length };
  });
  expect(r).toEqual({ completos: 0, distintas: [], filas: 8, resaltadas: 1 });

  // Con una búsqueda escrita, leer una guía la limpia y muestra todas (como antes)
  await page.fill('#tablaBuscador', '300004');
  await expect(page.locator('#tablaContador')).toHaveText('1 de 8');
  await page.fill('#scanInput', '1000300004');
  await page.press('#scanInput', 'Enter');
  await expect(page.locator('#tablaBuscador')).toHaveValue('');
  await expect(page.locator('#guiasTableBody tr:visible')).toHaveCount(8);
  await expect(page.locator('#dashFaltantes')).toHaveText('0');
});

test('Logos: el generador no los espera y la primera impresión sí', async ({ page }) => {
  let soltar;
  const espera = new Promise(r => { soltar = r; });
  await page.addInitScript(() => { window.impresas = []; window.print = () => window.impresas.push(document.getElementById('label-logo-img').getAttribute('src')); });
  await prepararPagina(page, { rutas: { 'GET /api/config?accion=logos': async () => { await espera; return { sf_logo: LOGO }; } } });
  await page.goto('/#/generador');
  await page.locator('#select-tienda').selectOption({ index: 1 });   // utilizable sin logos
  await page.locator('#select-producto').selectOption({ index: 1 });
  await page.locator('#btn-print').click();
  expect(await page.evaluate(() => window.impresas)).toEqual([]);
  soltar();
  await expect.poll(() => page.evaluate(() => window.impresas)).toEqual([LOGO]);
  expect(page.__llamadas.filter(l => l.clave === 'GET /api/config').every(l => l.url.includes('sin_logos=1'))).toBe(true);
});

test('Logos: si no llegan, se imprime igual con la copia de este equipo', async ({ page }) => {
  await page.addInitScript(l => { localStorage.setItem('sf_logo', l); window.impresas = []; window.print = () => window.impresas.push(document.getElementById('label-logo-img').getAttribute('src')); }, LOGO);
  await prepararPagina(page, { rutas: { 'GET /api/config?accion=logos': () => ({ status: 500, body: { error: 'x' } }) } });
  await page.goto('/#/generador');
  await page.locator('#select-tienda').selectOption({ index: 1 });
  await page.locator('#select-producto').selectOption({ index: 1 });
  await page.locator('#btn-print').click();
  await expect.poll(() => page.evaluate(() => window.impresas)).toEqual([LOGO]);
});

test('Logos: una imagen enorme se guarda reducida y con transparencia', async ({ page }) => {
  let guardado;
  await conSesion(page);
  await prepararPagina(page, { rutas: { 'POST /api/config': ({ cuerpo }) => { guardado = cuerpo; return { ok: true }; } } });
  await page.goto('/#/panel/configuracion');
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 2400; c.height = 1200;
    const x = c.getContext('2d');
    const ruido = x.createImageData(2000, 800);   // con detalle, como una foto; la esquina queda transparente
    for (let i = 0; i < ruido.data.length; i++) ruido.data[i] = i % 4 === 3 ? 255 : (i * 7919) % 251;
    x.putImageData(ruido, 200, 200);
    return c.toDataURL('image/png');
  });
  await page.setInputFiles('#logo-file-input', { name: 'l.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1], 'base64') });
  await expect.poll(() => guardado?.clave).toBe('sf_logo');
  const r = await page.evaluate(async src => {
    const i = new Image(); i.src = src; await i.decode();
    const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(i, 0, 0);
    return [i.naturalWidth, i.naturalHeight, x.getImageData(5, 5, 1, 1).data[3]];
  }, guardado.valor);
  expect(r).toEqual([1600, 800, 0]);
  expect(guardado.valor.length).toBeLessThan(url.length);
});

const hoy = new Date().toISOString();
const conteosN = n => Array.from({ length: n }, (_, i) => ({ id: i + 1, tienda_id: 1, tienda_nombre: 'TIENDA PRUEBA NORTE', contado_por: 'Persona Uno', mesa: 1,
  producto_codigo: `C${i + 1}`, producto_nombre: 'PRODUCTO', cantidad: 2, lote: 'L', creado_en: hoy }));

test('Conteos: pinta por tandas, suma todo y selecciona también lo que no se ve', async ({ page }) => {
  await conSesion(page);
  await prepararPagina(page, { rutas: { 'GET /api/conteos': () => ({ conteos: conteosN(300), truncado: false, sheets: { activo: false } }) } });
  await page.goto('/#/panel/conteos');
  const tarjetas = page.locator('#conteo-list .conteo-card');
  await expect(tarjetas).toHaveCount(60);
  await expect(page.locator('#conteo-resumen')).toContainText('300');
  await expect(page.locator('#conteo-resumen')).toContainText('600');
  await tarjetas.last().scrollIntoViewIfNeeded();
  await expect(tarjetas).toHaveCount(120);

  await page.locator('#ct-sel-todos').check();
  await expect(page.locator('#ct-sel-n')).toHaveText('300 seleccionados');
  await expect(tarjetas).toHaveCount(120);   // conserva el lugar
  await tarjetas.last().scrollIntoViewIfNeeded();
  await expect(tarjetas).toHaveCount(180);
  await expect(tarjetas.last().locator('input[type=checkbox]')).toBeChecked();

  // Varias teclas seguidas: un solo pintado
  await page.evaluate(() => { window.pintados = 0; const o = window.pintarPorTandas; window.pintarPorTandas = (...a) => { window.pintados++; return o(...a); }; });
  await page.locator('#ct-buscar').pressSequentially('C299');
  await expect(tarjetas).toHaveCount(1);
  expect(await page.evaluate(() => window.pintados)).toBe(1);
  await page.locator('#ct-buscar').fill('');
  await expect(tarjetas).toHaveCount(60);
  for (let i = 0; i < 6; i++) await page.locator('#conteo-list').evaluate(async el => { el.scrollTop = el.scrollHeight; await new Promise(r => setTimeout(r, 120)); });
  await expect(tarjetas).toHaveCount(300);
  expect(await tarjetas.evaluateAll(els => new Set(els.map(e => e.dataset.id)).size)).toBe(300);
});

test('Vencimientos: los grupos quedan completos y en orden al bajar', async ({ page }) => {
  await conSesion(page);
  const filas = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, tienda_id: i % 3 + 1, tienda_nombre: `TIENDA ${i % 3 + 1}`, producto_codigo: `P${i}`,
    producto_nombre: 'PRODUCTO', lote: `L${i}`, vencimiento: '2026-12-20', cantidad: 1, fecha: '2026-12-01', creado_en: hoy }));
  await prepararPagina(page, { rutas: { 'GET /api/conteos?accion=vencimientos': () => ({ hoy: '2026-12-02', conteos: filas }) } });
  await page.goto('/#/panel/vencimientos');
  const f = page.locator('#vc-lista tbody tr');
  await expect(f).toHaveCount(60);
  await expect(page.locator('#vc-lista h3').first()).toContainText('67 lotes');
  for (const n of [120, 180, 200]) { await f.last().scrollIntoViewIfNeeded(); await expect(f).toHaveCount(n); }
  expect(await page.locator('#vc-lista .vc-grupo').evaluateAll(gs => gs.map(g => g.querySelectorAll('tbody tr').length))).toEqual([67, 67, 66]);
  await page.locator('#vc-buscar').fill('P199');
  await expect(f).toHaveCount(1);
});

test('Estación: conteos y cola en una sola petición por ciclo', async ({ page }) => {
  let pendientes = [{ tipo: 'cola', id: 5, tienda_id: 1, tienda_nombre: 'T', producto_codigo: '4829', producto_nombre: 'AUDIFONOS', copias: 2, pedido_por: 'Persona Uno', pedido_en: hoy }];
  await conSesion(page);
  await page.addInitScript(() => { window.n = 0; window.print = () => { window.n += document.querySelectorAll('#bulk-print-area .bulk-label').length; }; });
  await prepararPagina(page, { rutas: {
    'GET /api/conteos?accion=por_imprimir': ({ u }) => u.searchParams.has('despues_de')
      ? { conteos: [], cola: { pendientes, impresas: [], ahora: hoy } } : { ultimo_id: 0, ahora: hoy },
    'POST /api/conteos?accion=cola_impreso': () => { pendientes = []; return { reclamado: true }; },
  } });
  await page.goto('/#/panel/impresion');
  await page.locator('#estacion-btn').click();
  await expect.poll(() => page.evaluate(() => window.n)).toBe(2);
  await page.waitForTimeout(500);
  const antes = [contar(page, 'GET /api/conteos?accion=por_imprimir'), contar(page, 'GET /api/conteos?accion=cola')];
  await page.evaluate(async () => { await cicloEstacion(); await cicloEstacion(); });
  expect(contar(page, 'GET /api/conteos?accion=por_imprimir') - antes[0]).toBe(2);
  expect(contar(page, 'GET /api/conteos?accion=cola') - antes[1]).toBe(0);
  expect(await page.evaluate(() => window.n)).toBe(2);
});

test('Recepciones: al recargar conserva el enlace de cada foto', async ({ page }) => {
  let vez = 0;
  await conSesion(page);
  await prepararPagina(page, { rutas: { 'GET /api/conteos?accion=recepciones': () => { vez++; return { ahora: hoy, truncado: false, recepciones: [1, 2].slice(0, vez).map(id => ({
    id, tienda_id: 1, tienda_nombre: 'T', cajas: 1, recibido_por: 'Persona Uno', creado_en: hoy, foto_url: `/fonts/foto-${id}.jpg?token=${vez}` })) }; } } });
  await page.goto('/#/panel/recepciones');
  const fotos = page.locator('#rc-lista .rc-foto img');
  await expect(fotos).toHaveCount(1);
  await page.evaluate(() => cargarRecepciones());
  await expect(fotos).toHaveCount(2);
  const enlaces = await fotos.evaluateAll(els => els.map(e => e.getAttribute('src')).sort());
  expect(enlaces).toEqual(['/fonts/foto-1.jpg?token=1', '/fonts/foto-2.jpg?token=2']);
  await page.evaluate(() => { rcFotos.forEach(f => { f.desde -= 46 * 60000; }); return cargarRecepciones(); });
  await expect(fotos.first()).toHaveAttribute('src', /token=3$/);
});
