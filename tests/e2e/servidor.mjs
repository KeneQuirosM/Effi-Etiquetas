// Servidor estático local para las pruebas E2E: sirve public/ como Vercel
// (rewrites de vercel.json) y aplica las mismas cabeceras, CSP incluida.
// /api/* no existe aquí: las pruebas lo simulan con page.route (sin red).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pub = path.join(raiz, 'public');
const vercel = JSON.parse(fs.readFileSync(path.join(raiz, 'vercel.json'), 'utf8'));
const cabecerasGlobales = (vercel.headers || []).find(h => h.source === '/(.*)')?.headers || [];
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

export function crearServidor() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) { res.writeHead(404); return res.end('{"error":"sin API en pruebas"}'); }
    let f = path.normalize(path.join(pub, decodeURIComponent(url.pathname)));
    if (!f.startsWith(pub)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end('no encontrado'); }
    for (const { key, value } of cabecerasGlobales) res.setHeader(key, value);
    res.setHeader('Content-Type', TIPOS[path.extname(f)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(f).pipe(res);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4173);
  crearServidor().listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
}
