// Medición de la etiqueta 4×6 tal como sale impresa: geometría de cada parte
// (relativa a #etiqueta, en px CSS a 96 dpi), textos, QR decodificado y PDF.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const jsqrRuta = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../node_modules/jsqr/dist/jsQR.js');

export async function elegir(page, { tienda, producto, formato = 'estandar' }) {
  await page.evaluate(({ tienda, producto, formato }) => {
    const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
    set('select-tienda', String(tienda));
    if (producto != null) set('select-producto', String(producto));
    set('select-formato', formato);
  }, { tienda, producto, formato });
}

const PARTES = ['.label-header', '#label-logo-img', '#label-logo-text', '#label-qr-area', '#view-name', '.label-notes',
  '.label-fragil', '.label-lote', '.label-footer', '#view-tienda', '#view-id', '#label-numeracion'];

export async function medirEtiqueta(page) {
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => document.body.classList.add('print-single'));
  const m = await page.evaluate(partes => {
    const et = document.getElementById('etiqueta');
    const r0 = et.getBoundingClientRect();
    const out = { etiqueta: { w: Math.round(r0.width), h: Math.round(r0.height) }, partes: {} };
    for (const sel of partes) {
      const el = et.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const visible = cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      out.partes[sel] = visible ? { x: Math.round(r.left - r0.left), y: Math.round(r.top - r0.top), w: Math.round(r.width), h: Math.round(r.height),
        fs: cs.fontSize, ff: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), fw: cs.fontWeight, texto: (el.innerText || '').trim().slice(0, 80) } : null;
    }
    return out;
  }, PARTES);
  return m;
}

export async function pdfEtiqueta(page) {
  const buf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const doc = await PDFDocument.load(buf);
  return doc.getPages().map(p => ({ w: Math.round(p.getWidth()), h: Math.round(p.getHeight()) }));
}

export async function finImpresion(page) {
  await page.evaluate(() => document.body.classList.remove('print-single'));
  await page.emulateMedia({ media: 'screen' });
}

export async function decodificarQR(page) {
  await page.addScriptTag({ path: jsqrRuta });
  return page.evaluate(async () => {
    const svg = document.querySelector('#label-qr-code svg');
    if (!svg) return null;
    const xml = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    await new Promise((ok, mal) => { img.onload = ok; img.onerror = mal; img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml); });
    const c = document.createElement('canvas'); c.width = 400; c.height = 400;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 400, 400); x.imageSmoothingEnabled = false;
    x.drawImage(img, 40, 40, 320, 320);
    const d = x.getImageData(0, 0, 400, 400);
    const r = window.jsQR(d.data, 400, 400);
    return r ? r.data : null;
  });
}
