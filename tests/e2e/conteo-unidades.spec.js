// Regresiones de números: unidades del Reporte y avance de Devoluciones.
// Usa la librería xlsx real (devDependency) en lugar del stub del CDN.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { prepararPagina, conSesion, conCDNSimulados, CONFIG } from './api-simulada.js';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const LIB = readFileSync(require.resolve('xlsx/dist/xlsx.full.min.js'), 'utf8');

function libro(filas) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(filas), 'Hoja1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
const archivo = (name, filas) => ({ name, mimeType: 'application/octet-stream', buffer: libro(filas) });

async function preparar(page, rutas = {}) {
  await prepararPagina(page, { config: { ...CONFIG, mostrar_btn_devoluciones: 'true' }, rutas });
  await conCDNSimulados(page);
  await page.route(/^https:\/\/cdn\.sheetjs\.com\//, r => r.fulfill({ contentType: 'text/javascript', body: LIB }));
}

test('Reporte: suma la columna Cantidad, también de 1000 en adelante', async ({ page }) => {
  await preparar(page);
  await conSesion(page);
  await page.goto('/#/reporte');
  const entrada = page.locator('[data-vista="reporte"] input[type="file"]').first();
  await expect(entrada).toBeAttached();
  await expect.poll(() => page.__llamadas.filter(l => l.clave === 'GET /api/tiendas').length).toBeGreaterThan(1);
  const total = page.locator('#statsBar .stat').filter({ hasText: 'Unidades Salidas' }).locator('.stat-val');
  const cab = ['Distribuidor', 'Fecha de salida', 'ID artículo', 'Descripción artículo', 'Cantidad'];
  await entrada.setInputFiles(archivo('reporte.xlsx', [cab,
    ['1 - TIENDA PRUEBA NORTE', 46000, '4829', 'AUDIFONOS', 1500], ['1 - TIENDA PRUEBA NORTE', 46000, '4829', 'AUDIFONOS', 2],
    ['1 - TIENDA PRUEBA NORTE', 46000, '3104', 'CAFETERA', 0], ['2 - TIENDA PRUEBA SUR', 46000, '5590', 'TECLADO', 3]]));
  await expect.poll(async () => (await total.textContent()).replace(/\D/g, '')).toBe('1505');
  // Sin columna de cantidad, cada fila sigue siendo una unidad
  await entrada.setInputFiles(archivo('sin-cantidad.xlsx', [cab.slice(0, 4), ['1 - TIENDA PRUEBA NORTE', 46000, '4829', 'AUDIFONOS']]));
  await expect(total).toHaveText('1');
  // CSV: la cantidad llega como texto
  await entrada.setInputFiles({ name: 'r.csv', mimeType: 'text/csv', buffer: Buffer.from('Tienda;Cantidad;SKU;Producto\nTIENDA PRUEBA NORTE;1.200;4829;AUDIFONOS\n') });
  await expect.poll(async () => (await total.textContent()).replace(/\D/g, '')).toBe('1200');
});

test('Devoluciones: cuenta guías únicas y solo las del archivo cargado', async ({ page }) => {
  const enviados = [];
  await preparar(page, { 'POST /api/devoluciones': ({ cuerpo }) => { enviados.push(cuerpo.guias); return { recibidas: cuerpo.guias.length, nuevas: cuerpo.guias.length, existentes: 0 }; } });
  await page.goto('/#/devoluciones');
  await expect(page.locator('#guiaInput')).toBeVisible();
  const cargar = async f => {
    const [selector] = await Promise.all([page.waitForEvent('filechooser'), page.click('#loadFileBtn')]);
    await selector.setFiles(f);
    await expect(page.locator('#fileLabel')).toHaveText(f.name);
  };
  const marcar = async g => { await page.fill('#guiaInput', g); await page.press('#guiaInput', 'Enter'); };
  const cab = ['Guía transportadora', 'Destinatario', 'ID artículo', 'Cantidad'];

  // Guía 1001 con dos artículos: 3 filas, 2 guías
  await cargar(archivo('lunes.xlsx', [cab, [1001, 'Cliente A', '1', 1], [1001, 'Cliente A', '2', 1], [1002, 'Cliente B', '3', 1]]));
  await expect(page.locator('#totalCount')).toHaveText('2');
  await marcar('1001');
  await expect(page.locator('#progressPct')).toHaveText('50%');
  await marcar(' 1002 ');
  await expect(page.locator('#progressPct')).toHaveText('100%');
  await expect(page.locator('#pendientesCount')).toHaveText('0');

  // Otro archivo: las marcas del anterior no cuentan ni se registran
  await cargar(archivo('martes.xlsx', [cab, [2001, 'Cliente C', '1', 1], [2002, 'Cliente D', '1', 1]]));
  await expect(page.locator('#totalCount')).toHaveText('2');
  await expect(page.locator('#devueltasCount')).toHaveText('0');
  await marcar('2001');
  await expect(page.locator('#progressPct')).toHaveText('50%');
  const descarga = page.waitForEvent('download');
  await page.click('#exportBtn');
  await expect(page.locator('dialog[open]')).toContainText('¿Exportar 1 guía marcada?');
  await page.locator('dialog[open]').getByRole('button', { name: 'Exportar' }).click();
  const hoja = XLSX.read(readFileSync(await (await descarga).path()));
  expect(XLSX.utils.sheet_to_json(hoja.Sheets[hoja.SheetNames[0]])).toHaveLength(1);
  await expect.poll(() => enviados).toEqual([['2001']]);

  // Al volver al primero, sus marcas siguen ahí
  await cargar(archivo('lunes.xlsx', [cab, [1001, 'Cliente A', '1', 1], [1002, 'Cliente B', '3', 1]]));
  await expect(page.locator('#progressPct')).toHaveText('100%');
});
