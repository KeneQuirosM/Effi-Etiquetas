// Comparaciones que dependen de archivos: Manifiestos, Alistamiento y
// Trazabilidad. xlsx y pdf-lib son las librerías reales (devDependencies);
// pdf.js se reemplaza por un lector que devuelve el texto de window.__pdf.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { prepararPagina, conCDNSimulados } from './api-simulada.js';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const { PDFDocument } = require('pdf-lib');
const leerLib = m => readFileSync(require.resolve(m), 'utf8');
const LIB_XLSX = leerLib('xlsx/dist/xlsx.full.min.js');
const LIB_PDF = leerLib('pdf-lib/dist/pdf-lib.min.js');
const PDFJS = `window.pdfjsLib = { GlobalWorkerOptions: {}, getDocument() {
  const { paginas, ms = 0, error } = window.__pdf;
  return { promise: new Promise((ok, mal) => setTimeout(() => error ? mal(new Error('PDF dañado')) : ok({
    numPages: paginas.length, destroy: async () => {},
    getPage: async n => ({ getTextContent: async () => ({ items: paginas[n - 1].map(str => ({ str })) }) }),
  }), ms)) };
} };`;

const archivo = (name, buffer) => ({ name, mimeType: 'application/octet-stream', buffer });
function libro(name, filas, hoja = 'Hoja1') {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(filas), hoja);
  return archivo(name, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}
async function abrir(page, url) {
  await prepararPagina(page);
  await conCDNSimulados(page);
  await page.route(/^https:\/\/cdn\.sheetjs\.com\//, r => r.fulfill({ contentType: 'text/javascript', body: LIB_XLSX }));
  await page.route(/\/pdf\.js\//, r => r.fulfill({ contentType: 'text/javascript', body: PDFJS }));
  await page.route(/\/pdf-lib@/, r => r.fulfill({ contentType: 'text/javascript', body: LIB_PDF }));
  await page.goto(url);
}

/* ── Manifiestos ── */
const manifiesto = (name, guias) => libro(name, [['#', 'Guía'], ...guias.map((g, i) => [i + 1, g])]);
const escanear = async (page, ...guias) => { for (const g of guias) { await page.fill('#scanInput', g); await page.press('#scanInput', 'Enter'); } };
const conteo = async (page, total, correctas, faltantes, noManif) => {
  await expect(page.locator('#dashTotal')).toHaveText(String(total));
  await expect(page.locator('#dashCorrectas')).toHaveText(String(correctas));
  await expect(page.locator('#dashFaltantes')).toHaveText(String(faltantes));
  await expect(page.locator('#dashNoManif')).toHaveText(String(noManif));
};
const cargar = (page, f) => page.setInputFiles('#fileInput', f);
const pdf = async (page, datos) => { await page.evaluate(d => { window.__pdf = d; }, datos); await cargar(page, archivo('guias.pdf', Buffer.from('%PDF'))); };

test('Manifiestos: correctas, faltantes, sobrantes y repetidas', async ({ page }) => {
  await abrir(page, '/manifiesto/manifiesto.html');
  await cargar(page, manifiesto('m.xlsx', ['1000300001', 1000300002, '', 'BC00012345']));
  await conteo(page, 3, 0, 3, 0);
  await escanear(page, '1000300001', '1000300001', 'CRBC00012345CR001', '1000999999');
  await conteo(page, 3, 2, 1, 1);
  await expect(page.locator('#dashRepetidas')).toHaveText('1');
});

test('Manifiestos: el PDF reconoce las mismas guías que el Excel, no cédulas ni teléfonos', async ({ page }) => {
  await abrir(page, '/manifiesto/manifiesto.html');
  const guias = ['CRBC00012345', 'BC00012346', '1000300001', '2000300002', 'CR1234567'];
  await cargar(page, manifiesto('m.xlsx', guias));
  await conteo(page, 5, 0, 5, 0);
  await pdf(page, { paginas: [['Transportadora de prueba, cédula jurídica 3101123456', 'Tel: 2222333344', ...guias]] });
  await page.getByRole('button', { name: 'Reemplazar' }).click();
  await conteo(page, 5, 0, 5, 0);
  await escanear(page, ...guias);
  await conteo(page, 5, 5, 0, 0);
});

test('Manifiestos: queda el último archivo elegido aunque el anterior termine después', async ({ page }) => {
  await abrir(page, '/manifiesto/manifiesto.html');
  await pdf(page, { ms: 600, paginas: [['Manifiesto de prueba con texto suficiente', '1000300001', '1000300002']] });
  await cargar(page, manifiesto('ultimo.xlsx', ['1000400001', '1000400002', '1000400003', '1000400004']));
  await conteo(page, 4, 0, 4, 0);
  await page.waitForTimeout(900);
  await conteo(page, 4, 0, 4, 0);
  await expect(page.locator('#guiasTableBody')).toContainText('1000400001');
  await expect(page.locator('#fileInputLabel')).toHaveText('ultimo.xlsx');
});

const bueno = () => manifiesto('bueno.xlsx', ['1000300001', '1000300002', '1000300003']);
for (const [caso, elegir] of [
  ['un Excel sin guías', page => cargar(page, libro('otro.xlsx', [['Nombre'], ['x']]))],
  ['un Excel dañado', page => cargar(page, archivo('roto.xlsx', bueno().buffer.subarray(0, 3000)))],
  ['un PDF dañado', page => pdf(page, { error: true })],
]) {
  test(`Manifiestos: ${caso} no borra el avance ni detiene el guardado`, async ({ page }) => {
    await abrir(page, '/manifiesto/manifiesto.html');
    await cargar(page, bueno());
    await conteo(page, 3, 0, 3, 0);
    await escanear(page, '1000300001', '1000300002');
    await elegir(page);
    await expect(page.getByText('Se mantiene el manifiesto anterior')).toBeVisible();
    await expect(page.locator('#fileInputLabel')).toHaveText('bueno.xlsx');
    await conteo(page, 3, 2, 1, 0);
    // Las lecturas anteriores se recuerdan y las nuevas se guardan
    await escanear(page, '1000300001', '1000300003');
    await expect(page.locator('#dashRepetidas')).toHaveText('1');
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('effi_manifiesto_sesion_v1')).correctas.length)).toBe(3);
    await page.reload();
    await page.getByRole('button', { name: 'Continuar' }).click();
    await conteo(page, 3, 3, 0, 0);
    // Volver a cargar el correcto pide confirmación antes de reiniciar
    await cargar(page, bueno());
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await conteo(page, 3, 3, 0, 0);
    await expect(page.locator('#fileInputLabel')).toHaveText('bueno.xlsx');
  });
}

/* ── Alistamiento ── */
test('Alistamiento: la continuación con teléfono se imprime y la guía ajena no', async ({ page }) => {
  await abrir(page, '/alistamiento/alistamiento.html');
  await page.evaluate(() => {
    const crear = URL.createObjectURL; const blobs = {};
    URL.createObjectURL = b => { const u = crear.call(URL, b); blobs[u] = b; return u; };
    window.open = u => { window.__impreso = blobs[u]; return null; };
  });
  const paginas = [['Guia 1000300001'], ['Detalle', 'Tel: 506 8888 7777'], ['+506 8888-7777 / 50688887777', 'Cédula 3101123456'],
    ['Guia 1000300009'], ['Detalle de la ajena'], ['Guia 1000300002', 'Hotel 1'], ['Guia 1000 300 008'], ['Hotel 1000300007']];
  const doc = await PDFDocument.create();
  paginas.forEach(() => doc.addPage([200, 200]));
  await page.evaluate(p => { window.__pdf = { paginas: p }; }, paginas);
  await page.setInputFiles('#excelInput', libro('a.xlsx', [['Guía transportadora'], ['1000300001'], ['1000300002'], ['1000300003']]));
  await page.setInputFiles('#pdfInput', archivo('a.pdf', Buffer.from(await doc.save())));
  await page.click('#compareBtn');
  await expect(page.locator('#foundCount')).toHaveText('2');
  await expect(page.locator('#notFoundCount')).toHaveText('1');
  await expect(page.locator('#printBtn')).toBeEnabled();
  await page.click('#printBtn');
  const bytes = await page.evaluate(async () => [...new Uint8Array(await window.__impreso.arrayBuffer())]);
  expect((await PDFDocument.load(Uint8Array.from(bytes))).getPageCount()).toBe(4);
});

/* ── Trazabilidad ── */
async function analizar(page, base, mov, dev = [['2026-12-05', 'TIENDA UNO', 999, 0]]) {
  await page.setInputFiles('#baseInput', libro('b.xlsx', [['Distribuidor', 'Proveedor Dropshipping', 'ID artículo', 'Cantidad', 'Fecha relación de despacho'], ...base], 'Base'));
  await page.setInputFiles('#movInput', libro('m.xlsx', [['FECHA', 'TIENDA', 'ID', 'CANTIDAD', 'TIPO'], ...mov], 'Movimientos'));
  await page.setInputFiles('#devInput', libro('d.xlsx', [['FECHA', 'TIENDA', 'ID', 'CANTIDAD'], ...dev], 'Devoluciones'));
  await expect(page.locator('#analyzeBtn')).toBeEnabled();
  await page.click('#analyzeBtn');
  await expect(page.locator('#resultsPanel')).toHaveClass(/show/);
  /* global analysisAFull, analysisBFull */
  return page.evaluate(() => ({ a: analysisAFull.map(r => [r.tienda, r.fechaKey, r.diferencia]), b: analysisBFull.filter(r => r.diferencia).map(r => [r.tienda, r.diferencia]) }));
}
const T = '55868 - TIENDA UNO';

test('Trazabilidad: fechas de texto día/mes, y mes/día solo si la columna lo demuestra', async ({ page }) => {
  await abrir(page, '/trazabilidad.html');
  const base = [[T, '', 1, 5, '2026-12-05'], [T, '', 1, 4, '2026-12-25']];
  const mov = (f1, f2) => [[f1, 'TIENDA UNO', 1, 5, 'Salida'], [f2, 'TIENDA UNO', 1, 4, 'Salida']];
  expect((await analizar(page, base, mov('05/12/2026', '25/12/2026 10:30'))).a).toEqual([]);
  expect((await analizar(page, base, mov('5-12-26', '25-12-26'))).a).toEqual([]);
  expect((await analizar(page, base, mov('12/5/2026', '12/25/2026 10:30 PM'))).a).toEqual([]);
  expect((await analizar(page, base, mov('06/12/2026', '25/12/2026'))).a).toEqual([[T, '2026-12-05', 5]]);
});

test('Trazabilidad: dos tiendas con el mismo nombre se separan por ID si todas las filas lo traen', async ({ page }) => {
  await abrir(page, '/trazabilidad.html');
  const A = '52048 - Steak and Beer', B = '58425 - Steak and Beer', f = '2026-12-05';
  const base = [[A, '', 1, 5, f], [B, '', 1, 5, f], [T, '', 1, 3, f]];
  const una = [f, 'TIENDA UNO', 1, 3, 'Salida'];
  expect((await analizar(page, base, [[f, A, 1, 10, 'Salida'], una])).a).toEqual([[B, f, 5]]);
  await page.selectOption('#filterTienda', B);
  await expect(page.locator('#metricUnidadesSalida')).toHaveText('5');
  // Devoluciones de tiendas homónimas tampoco se compensan entre sí
  expect((await analizar(page, base, [[f, A, 1, 5, 'Salida'], [f, B, 1, 5, 'Salida'], una, [f, A, 1, 2, 'Devolución'], [f, B, 1, 1, 'Devolución']], [[f, A, 1, 3]])).b)
    .toEqual([[A, -1], [B, 1]]);
  // Si Movimientos solo trae el nombre, se comparan juntas y se avisa
  expect((await analizar(page, base, [[f, 'Steak and Beer', 1, 10, 'Salida'], una])).a).toEqual([]);
  await expect(page.getByText(/tiendas distintas con el mismo nombre/).first()).toBeVisible();
});

test('Trazabilidad: al cambiar un archivo no se puede analizar con el anterior mientras se lee', async ({ page }) => {
  await abrir(page, '/trazabilidad.html');
  const f = '2026-12-05', base = [[T, '', 1, 5, f]], mov = [[f, 'TIENDA UNO', 1, 5, 'Salida'], [f, 'TIENDA UNO', 1, 2, 'Devolución']];
  expect((await analizar(page, base, mov)).b).toEqual([['TIENDA UNO', 2]]);
  // El archivo nuevo tarda en leerse: el botón espera y el análisis usa los datos nuevos
  await page.evaluate(() => {
    const leer = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (a) { setTimeout(() => leer.call(this, a), 600); };
  });
  await page.setInputFiles('#devInput', libro('d2.xlsx', [['FECHA', 'TIENDA', 'ID', 'CANTIDAD'], [f, 'TIENDA UNO', 1, 2]], 'Devoluciones'));
  expect(await page.locator('#analyzeBtn').isDisabled()).toBe(true);
  await page.click('#analyzeBtn');
  await expect(page.locator('#resultsPanel')).toHaveClass(/show/);
  expect(await page.evaluate(() => analysisBFull.filter(r => r.diferencia).length)).toBe(0);
});
