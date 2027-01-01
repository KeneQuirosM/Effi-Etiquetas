import { timingSafeEqual } from 'node:crypto';
import { supabaseAdmin, selectAll } from './_supabase.js';
import { rateLimit } from './_rateLimit.js';
import { requirePermiso } from './_permisos.js';
import { sha256 } from './_dispositivo.js';

/**
 * Existencias: el inventario que cada tienda lleva en su Drive, tal como lo lee
 * google/inventario-tiendas.gs (tablas de supabase/inventario_tiendas.sql).
 * Ramas de /api/tiendas (límite de 12 funciones de Vercel):
 *   POST ?accion=inventario  lo llama el script de Google, no un navegador.
 *        Se identifica con la clave INVENTARIO_SECRET en X-Inventario-Clave.
 *        { tienda, filas: [{ codigo, nombre, cantidad, lote, vencimiento, ubicacion }], filas_fuera, aviso }
 *        { tienda, error }   la hoja no se pudo leer: se conserva lo anterior
 *   GET  ?accion=inventario  panel, sesión con 'tab-existencias'
 */
const MAX_FILAS = 20000;
const txt = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// Igual que normal_() del script: así "Tienda Ñ" y "TIENDA Ñ" son la misma
const normal = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const faltaTabla = e => ['42P01', 'PGRST205', 'PGRST202', '42883'].includes(e?.code);

function errorBD(res, error, mensaje) {
  console.error('inventario:', mensaje, error);
  return res.status(500).json({
    error: faltaTabla(error) ? 'Falta crear las tablas: ejecuta supabase/inventario_tiendas.sql en Supabase' : mensaje
  });
}

function claveValida(req) {
  const enviada = req.headers['x-inventario-clave'];
  return typeof enviada === 'string' &&
    timingSafeEqual(Buffer.from(sha256(enviada.trim())), Buffer.from(sha256(process.env.INVENTARIO_SECRET.trim())));
}

export async function recibirInventario(req, res) {
  if (!rateLimit(req, res, { max: 300, windowMs: 60000, clave: 'inventario' })) return;
  if (!process.env.INVENTARIO_SECRET) {
    return res.status(503).json({ error: 'Falta la variable INVENTARIO_SECRET en Vercel' });
  }
  if (!claveValida(req)) return res.status(401).json({ error: 'La clave no coincide con INVENTARIO_SECRET de Vercel' });

  const b = req.body || {};
  const nombre = txt(b.tienda, 300);
  if (!nombre) return res.status(400).json({ error: 'Falta el nombre de la tienda' });

  const fallo = b.error === undefined ? '' : txt(b.error, 600) || 'No se pudo leer la hoja';
  let filas = [];
  if (!fallo) {
    // Sin filas no se borra lo anterior: el script ya lo trata como un error
    if (!Array.isArray(b.filas) || !b.filas.length) return res.status(400).json({ error: 'La lectura no trae productos' });
    if (b.filas.length > MAX_FILAS) return res.status(400).json({ error: `Máximo ${MAX_FILAS} filas por tienda` });
    filas = b.filas.map(f => ({
      codigo: txt(f?.codigo, 100), nombre: txt(f?.nombre, 300), cantidad: f?.cantidad,
      lote: txt(f?.lote, 100), vencimiento: txt(f?.vencimiento, 60), ubicacion: txt(f?.ubicacion, 100)
    }));
    if (filas.some(f => !Number.isFinite(f.cantidad) || (!f.codigo && !f.nombre))) {
      return res.status(400).json({ error: 'Hay filas sin producto o sin una cantidad válida' });
    }
  }

  const { data: tiendas, error: tErr } = await selectAll(() => supabaseAdmin.from('tiendas').select('id, nombre').order('id'));
  if (tErr) return errorBD(res, tErr, 'No se pudieron leer las tiendas');
  const iguales = tiendas.filter(t => normal(t.nombre) === normal(nombre));
  if (iguales.length !== 1) {
    return res.status(iguales.length ? 409 : 404).json({
      error: `${iguales.length ? 'Hay más de una tienda llamada' : 'No hay una tienda llamada'} "${nombre}" en el sistema`
    });
  }
  const tienda = iguales[0];

  if (fallo) {
    const { error } = await supabaseAdmin.from('inventario_tiendas')
      .upsert({ tienda_id: tienda.id, intento_en: new Date().toISOString(), error: fallo }, { onConflict: 'tienda_id' });
    if (error) return errorBD(res, error, 'No se pudo registrar el error');
    return res.status(200).json({ ok: true, tienda: tienda.nombre });
  }

  const fuera = Number(b.filas_fuera);
  const { data, error } = await supabaseAdmin.rpc('inventario_reemplazar', {
    p_tienda_id: tienda.id, p_filas: filas,
    p_filas_fuera: Number.isInteger(fuera) && fuera > 0 && fuera < 1e6 ? fuera : 0, p_aviso: txt(b.aviso, 1000)
  });
  if (error) return errorBD(res, error, 'No se pudo guardar el inventario');
  return res.status(200).json({ ok: true, tienda: tienda.nombre, filas: data });
}

export async function leerInventario(req, res) {
  const user = await requirePermiso(req, res, 'tab-existencias');
  if (!user) return;
  const [lecturas, productos, tiendas] = await Promise.all([
    selectAll(() => supabaseAdmin.from('inventario_tiendas')
      .select('tienda_id, leido_en, intento_en, error, aviso, filas_fuera').order('tienda_id')),
    selectAll(() => supabaseAdmin.from('inventario_productos')
      .select('tienda_id, linea, codigo, nombre, cantidad, lote, vencimiento, ubicacion').order('tienda_id').order('linea')),
    selectAll(() => supabaseAdmin.from('tiendas').select('id, nombre').order('id'))
  ]);
  for (const r of [lecturas, productos, tiendas]) if (r.error) return errorBD(res, r.error, 'No se pudieron leer las existencias');
  const nombres = new Map(tiendas.data.map(t => [t.id, t.nombre]));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    ahora: new Date().toISOString(),
    tiendas: lecturas.data.map(t => ({ ...t, nombre: nombres.get(t.tienda_id) || `Tienda ${t.tienda_id}` })),
    // Filas como arreglos: con miles de productos pesa mucho menos
    productos: productos.data.map(p => [p.tienda_id, p.codigo, p.nombre, Number(p.cantidad), p.lote, p.vencimiento, p.ubicacion])
  });
}
