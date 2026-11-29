// Regresión de la etiqueta 4×6: la geometría, los textos, el QR y el PDF deben
// coincidir con la línea base tomada sobre el código anterior al rediseño
// (tests/e2e/linea-base/impresion-4x6.json; regenerar con E2E_LINEA_BASE=1).
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepararPagina, sinPeticionesProhibidas } from './api-simulada.js';
import { elegir, medirEtiqueta, pdfEtiqueta, finImpresion, decodificarQR } from './impresion-util.js';

const archivo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'linea-base/impresion-4x6.json');
const CASOS = [
  { nombre: 'estandar-con-qr', tienda: 1, producto: '4829', formato: 'estandar' },
  { nombre: 'estandar-nombre-largo', tienda: 2, producto: '5590', formato: 'estandar' },
  { nombre: 'solo-notas', tienda: 1, producto: '3104', formato: 'solo-notas' },
  { nombre: 'fragil', tienda: 1, producto: '3104', formato: 'fragil' },
  { nombre: 'numeracion', tienda: 1, producto: '3104', formato: 'numeracion' },
];

test('etiqueta 4×6 idéntica a la línea base', async ({ page }) => {
  await prepararPagina(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.waitForFunction(() => document.querySelectorAll('#select-tienda option').length > 1);
  const resultado = {};
  for (const c of CASOS) {
    await elegir(page, c);
    await page.waitForTimeout(150);
    const medida = await medirEtiqueta(page);
    medida.qr = c.formato === 'estandar' ? await decodificarQR(page) : null;
    medida.paginas = await pdfEtiqueta(page);
    await finImpresion(page);
    resultado[c.nombre] = medida;
  }
  // El XSS de los datos nunca debe ejecutarse
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await sinPeticionesProhibidas(page);

  if (process.env.E2E_LINEA_BASE) {
    fs.writeFileSync(archivo, JSON.stringify(resultado, null, 2));
    return;
  }
  const base = JSON.parse(fs.readFileSync(archivo, 'utf8'));
  expect(resultado['estandar-con-qr'].qr).toBe('A-04-2');
  for (const c of CASOS) {
    const a = resultado[c.nombre], b = base[c.nombre];
    expect(a.paginas, `${c.nombre}: páginas del PDF`).toEqual(b.paginas);
    expect(a.etiqueta, `${c.nombre}: tamaño`).toEqual(b.etiqueta);
    for (const [sel, pb] of Object.entries(b.partes)) {
      const pa = a.partes[sel];
      if (!pb) { expect(pa, `${c.nombre} ${sel} oculto`).toBeNull(); continue; }
      expect(pa, `${c.nombre} ${sel} visible`).not.toBeNull();
      for (const k of ['x', 'y', 'w', 'h']) expect(Math.abs(pa[k] - pb[k]), `${c.nombre} ${sel}.${k} (${pa[k]} vs ${pb[k]})`).toBeLessThanOrEqual(2);
      expect([pa.fs, pa.ff, pa.fw, pa.texto], `${c.nombre} ${sel} tipografía y texto`).toEqual([pb.fs, pb.ff, pb.fw, pb.texto]);
    }
  }
});
