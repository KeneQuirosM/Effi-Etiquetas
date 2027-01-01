import { timingSafeEqual } from 'node:crypto';
import { supabaseAdmin, selectAll } from './_supabase.js';
import { rateLimit } from './_rateLimit.js';
import { requirePermiso, nombreDe } from './_permisos.js';
import { sha256 } from './_dispositivo.js';
import { registrar } from './_bitacora.js';

/**
 * Existencias: inventario de la plataforma (supabase/inventario_tiendas.sql).
 * Baja con cada mercado guardado y solo se corrige al comparar: se anotan los
 * descuadres con el Drive de la tienda y la plataforma queda igual a Drive.
 * Drive solo se lee, con google/inventario-tiendas.gs.
 * Ramas de /api/tiendas (límite de 12 funciones de Vercel):
 *   POST ?accion=inventario  lo llama el script de Google a las 5 p. m., no un
 *        navegador. Se identifica con INVENTARIO_SECRET en X-Inventario-Clave.
 *        { tienda, filas: [{ codigo, nombre, cantidad, lote, vencimiento, ubicacion }], filas_fuera, aviso }
 *        { tienda, error }   la hoja no se pudo leer: se conserva lo anterior
 *   GET  ?accion=inventario            panel, sesión con 'tab-existencias'
 *   GET  ?accion=inventario&fecha=F    solo las comparaciones de ese día
 *   POST ?accion=comparar              "Comparar ahora": {} → { tiendas: [nombre] };
 *                                      { tienda } → lee su Drive y la compara
 *   POST ?accion=enlazar               { inventario, tienda_id | null }
 * Y revisarExistencias(), que usa /api/mercado?accion=existencias.
 */
const MAX_FILAS = 20000;
const txt = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// Igual que normal_() del script: así "Tienda Ñ" y "TIENDA Ñ" son la misma
const normal = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
const ESPERA_SCRIPT_MS = 50000;     // maxDuration de api/tiendas.js en vercel.json: 60 s
// No existe la tabla, la función o la columna: falta ejecutar el SQL
export const faltaSQLInventario = e => ['42P01', 'PGRST205', 'PGRST202', '42883', '42703', 'PGRST204'].includes(e?.code);

function falloBD(error, mensaje) {
  console.error('inventario:', mensaje, error);
  return [500, { error: faltaSQLInventario(error) ? 'Falta crear las tablas: ejecuta supabase/inventario_tiendas.sql en Supabase' : mensaje }];
}
const responder = (res, [codigo, cuerpo]) => res.status(codigo).json(cuerpo);
const errorBD = (res, error, mensaje) => responder(res, falloBD(error, mensaje));

function claveValida(req) {
  const enviada = req.headers['x-inventario-clave'];
  return typeof enviada === 'string' &&
    timingSafeEqual(Buffer.from(sha256(enviada.trim())), Buffer.from(sha256(process.env.INVENTARIO_SECRET.trim())));
}

/* ── DE QUÉ TIENDA ES CADA INVENTARIO DEL MERCADO ────── */

// "1131 - MIIA OUTERWEAR DS" → { id: '1131', nombre: 'miia outerwear' }. El " DS"
// lo agrega Mercado cuando la fila trae proveedor: es el mismo inventario.
function partes(texto) {
  const m = /^\s*(\d+)\s*[-–]\s*(.*)$/.exec(String(texto ?? ''));
  return { id: m ? m[1] : '', nombre: normal(m ? m[2] : texto).replace(/ ds$/, '') };
}

/**
 * Enlaces seguros para los inventarios que aún no tienen tienda: mismo ID de
 * Effi o, si no, nombre igual. Dos ID distintos nunca se cruzan aunque el nombre
 * sea el mismo. Lo dudoso queda sin enlazar y se escoge en el panel.
 */
export function enlacesAutomaticos(inventarios, tiendas) {
  const fichas = tiendas.map(t => ({ t: t.id, ...partes(t.nombre) }));
  const ids = new Map();       // tienda → ID de los inventarios que le tocan
  const enlaces = new Map();
  for (const { nombre, tienda_id } of inventarios) {
    const p = partes(nombre);
    let destino = tienda_id || null;
    if (!destino) {
      let c = p.id ? fichas.filter(f => f.id === p.id) : [];
      if (!c.length && p.nombre) c = fichas.filter(f => f.nombre === p.nombre && !(f.id && p.id));
      if (c.length !== 1) continue;
      destino = c[0].t;
      enlaces.set(nombre, destino);
    }
    if (p.id) ids.set(destino, (ids.get(destino) || new Set()).add(p.id));
  }
  for (const [nombre, t] of enlaces) if (ids.get(t)?.size > 1) enlaces.delete(nombre);
  return enlaces;
}

// Guarda los enlaces automáticos que falten. Devuelve { inventarios, tiendas } o { error }
async function enlazarInventarios() {
  const [inv, tiendas] = await Promise.all([
    selectAll(() => supabaseAdmin.from('mercado_inventarios').select('nombre, tienda_id, visto_en').order('nombre')),
    selectAll(() => supabaseAdmin.from('tiendas').select('id, nombre').order('id'))
  ]);
  const error = inv.error || tiendas.error;
  if (error) return { error };
  for (const [nombre, tienda_id] of enlacesAutomaticos(inv.data, tiendas.data)) {
    const { error: e } = await supabaseAdmin.from('mercado_inventarios').update({ tienda_id }).eq('nombre', nombre).is('tienda_id', null);
    if (e) return { error: e };
    inv.data.find(i => i.nombre === nombre).tienda_id = tienda_id;
  }
  return { inventarios: inv.data, tiendas: tiendas.data };
}

/* ── COMPARAR CON DRIVE ──────────────────────────────── */

// Valida una lectura: { nombre, fallo, filas } o { mal: mensaje }
function validarLectura(b) {
  const nombre = txt(b.tienda, 300);
  if (!nombre) return { mal: 'Falta el nombre de la tienda' };
  if (b.error !== undefined) return { nombre, fallo: txt(b.error, 600) || 'No se pudo leer la hoja' };
  // Sin filas no se borra lo anterior: el script ya lo trata como un error
  if (!Array.isArray(b.filas) || !b.filas.length) return { mal: 'La lectura no trae productos' };
  if (b.filas.length > MAX_FILAS) return { mal: `Máximo ${MAX_FILAS} filas por tienda` };
  const filas = b.filas.map(f => ({
    codigo: txt(f?.codigo, 100), nombre: txt(f?.nombre, 300), cantidad: f?.cantidad,
    lote: txt(f?.lote, 100), vencimiento: txt(f?.vencimiento, 60), ubicacion: txt(f?.ubicacion, 100)
  }));
  if (filas.some(f => !Number.isFinite(f.cantidad) || (!f.codigo && !f.nombre))) {
    return { mal: 'Hay filas sin producto o sin una cantidad válida' };
  }
  return { nombre, filas };
}

// Compara una lectura: [código, cuerpo]. Lo usan el script (5 p. m.) y "Comparar ahora".
async function compararLectura(b, origen, por) {
  const { mal, nombre, fallo, filas } = validarLectura(b);
  if (mal) return [400, { error: mal }];

  // Los cortes de hoy con un inventario nuevo se enlazan antes de restar
  const enlace = await enlazarInventarios();
  if (enlace.error) return falloBD(enlace.error, 'No se pudieron leer las tiendas');
  const iguales = enlace.tiendas.filter(t => normal(t.nombre) === normal(nombre));
  if (iguales.length !== 1) {
    return [iguales.length ? 409 : 404, {
      error: `${iguales.length ? 'Hay más de una tienda llamada' : 'No hay una tienda llamada'} "${nombre}" en el sistema`
    }];
  }
  const tienda = iguales[0];

  if (fallo) {
    const { error } = await supabaseAdmin.from('inventario_tiendas')
      .upsert({ tienda_id: tienda.id, intento_en: new Date().toISOString(), error: fallo }, { onConflict: 'tienda_id' });
    if (error) return falloBD(error, 'No se pudo registrar el error');
    return [200, { ok: true, tienda: tienda.nombre, fallo }];
  }

  const fuera = Number(b.filas_fuera);
  const { data, error } = await supabaseAdmin.rpc('inventario_comparar', {
    p_tienda_id: tienda.id, p_filas: filas,
    p_filas_fuera: Number.isInteger(fuera) && fuera > 0 && fuera < 1e6 ? fuera : 0,
    p_aviso: txt(b.aviso, 1000), p_origen: origen, p_por: por
  });
  if (error) return falloBD(error, 'No se pudo comparar el inventario');
  return [200, { ok: true, tienda: tienda.nombre, ...data }];
}

export async function recibirInventario(req, res) {
  if (!rateLimit(req, res, { max: 300, windowMs: 60000, clave: 'inventario' })) return;
  if (!process.env.INVENTARIO_SECRET) {
    return res.status(503).json({ error: 'Falta la variable INVENTARIO_SECRET en Vercel' });
  }
  if (!claveValida(req)) return res.status(401).json({ error: 'La clave no coincide con INVENTARIO_SECRET de Vercel' });
  return responder(res, await compararLectura(req.body || {}, 'programada', null));
}

const scriptPublicado = () => Boolean(process.env.INVENTARIO_SCRIPT_URL && process.env.INVENTARIO_SECRET);

// Le pide algo al script publicado como aplicación web (google/inventario-tiendas.gs)
async function pedirAlScript(pedido) {
  let r, data = null;
  try {
    // Apps Script responde con un 302 a googleusercontent.com; fetch lo sigue
    r = await fetch(process.env.INVENTARIO_SCRIPT_URL.trim(), {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...pedido, clave: process.env.INVENTARIO_SECRET.trim() }),
      signal: AbortSignal.timeout(ESPERA_SCRIPT_MS)
    });
    data = await r.json().catch(() => null);
  } catch (e) {
    console.error('inventario: script de Google:', e.message);
    throw new Error(e.name === 'TimeoutError' ? 'Google tardó demasiado en leer la hoja. Vuelve a intentarlo.' : 'No se pudo conectar con Google. Vuelve a intentarlo.');
  }
  if (data?.ok) return data;
  console.error('inventario: script de Google respondió', r.status, data?.error);
  throw new Error(data?.error || 'El script de Google no respondió como se esperaba. Revisa que esté publicado y que INVENTARIO_SCRIPT_URL termine en /exec.');
}

export async function compararInventario(req, res) {
  const user = await requirePermiso(req, res, 'tab-existencias');
  if (!user) return;
  if (!scriptPublicado()) {
    return res.status(503).json({ error: 'Falta publicar el script de Google y poner INVENTARIO_SCRIPT_URL en Vercel (ver google/README.md)' });
  }
  const tienda = txt(req.body?.tienda, 300);
  let r;
  try {
    if (!tienda) {
      const { tiendas } = await pedirAlScript({ accion: 'tiendas' });
      return res.status(200).json({ tiendas: (Array.isArray(tiendas) ? tiendas : []).map(t => txt(t, 300)).filter(Boolean) });
    }
    const { lectura } = await pedirAlScript({ accion: 'leer', tienda });
    r = await compararLectura({ ...lectura, tienda }, 'manual', nombreDe(user));
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
  if (r[0] === 200 && !r[1].fallo) {
    await registrar(user, 'inventario_comparar', `Comparó ${tienda} con su Drive: ${r[1].inicial ? 'primera vez' : `${r[1].descuadres} descuadre(s)`}`, { tienda, descuadres: r[1].descuadres });
  }
  return responder(res, r);
}

export async function enlazarInventario(req, res) {
  const user = await requirePermiso(req, res, 'tab-existencias');
  if (!user) return;
  const nombre = txt(req.body?.inventario, 300), id = req.body?.tienda_id ?? null;
  if (!nombre || (id !== null && !(Number.isSafeInteger(id) && id > 0))) return res.status(400).json({ error: 'Datos no válidos' });
  let destino = null;
  if (id !== null) {
    const { data, error } = await supabaseAdmin.from('tiendas').select('id, nombre').eq('id', id).maybeSingle();
    if (error) return errorBD(res, error, 'No se pudo leer la tienda');
    if (!data) return res.status(404).json({ error: 'Esa tienda ya no existe' });
    destino = data.nombre;
  }
  const { error } = await supabaseAdmin.from('mercado_inventarios').update({ tienda_id: id }).eq('nombre', nombre);
  if (error) return errorBD(res, error, 'No se pudo guardar el enlace');
  await registrar(user, 'inventario_enlazar', destino ? `"${nombre}" del mercado descuenta de ${destino}` : `"${nombre}" del mercado quedó sin tienda`, { inventario: nombre, tienda_id: id });
  return res.status(200).json({ ok: true });
}

/* ── LECTURA ─────────────────────────────────────────── */

// Comparaciones de un día con sus descuadres. Sin fecha, las del último día.
async function leerComparaciones(fecha) {
  const campos = 'id, tienda_id, tienda_nombre, fecha, creado_en, origen, por, inicial, productos, salidas, descuadres';
  const { data: fechas, error: fErr } = await supabaseAdmin.from('inventario_comparaciones')
    .select('fecha').order('fecha', { ascending: false }).order('id', { ascending: false }).limit(1000);
  if (fErr) return { error: fErr };
  const dias = [...new Set(fechas.map(f => f.fecha))], dia = fecha || dias[0];
  if (!dia) return { fechas: [], fecha: null, comparaciones: [], descuadres: [] };
  const comp = await selectAll(() => supabaseAdmin.from('inventario_comparaciones').select(campos).eq('fecha', dia).order('id', { ascending: false }));
  if (comp.error) return { error: comp.error };
  const ids = comp.data.filter(c => c.descuadres > 0).map(c => c.id);
  const desc = !ids.length ? { data: [] } : await selectAll(() => supabaseAdmin.from('inventario_descuadres')
    .select('comparacion_id, clave, codigo, nombre, tipo, antes, salidas, plataforma, drive').in('comparacion_id', ids).order('comparacion_id').order('clave'));
  if (desc.error) return { error: desc.error };
  const numeros = ['antes', 'salidas', 'plataforma', 'drive'];
  return {
    fechas: dias, fecha: dia, comparaciones: comp.data.map(c => ({ ...c, salidas: Number(c.salidas) })),
    descuadres: desc.data.map(({ clave, ...d }) => ({ ...d, ...Object.fromEntries(numeros.map(n => [n, Number(d[n])])) }))
  };
}

export async function leerInventario(req, res) {
  const user = await requirePermiso(req, res, 'tab-existencias');
  if (!user) return;
  res.setHeader('Cache-Control', 'no-store');
  const fecha = req.query?.fecha;
  if (fecha !== undefined) {
    if (!FECHA_RE.test(fecha)) return res.status(400).json({ error: 'Fecha no válida' });
    const r = await leerComparaciones(fecha);
    return r.error ? errorBD(res, r.error, 'No se pudieron leer las comparaciones') : res.status(200).json(r);
  }

  const enlace = await enlazarInventarios();
  if (enlace.error) return errorBD(res, enlace.error, 'No se pudieron leer las existencias');
  const [lecturas, productos, salidas, comparacion] = await Promise.all([
    selectAll(() => supabaseAdmin.from('inventario_tiendas')
      .select('tienda_id, leido_en, intento_en, error, aviso, filas_fuera').order('tienda_id')),
    selectAll(() => supabaseAdmin.from('inventario_productos')
      .select('tienda_id, linea, codigo, nombre, cantidad, lote, vencimiento, ubicacion').order('tienda_id').order('linea')),
    supabaseAdmin.rpc('inventario_leer_salidas'),
    leerComparaciones()
  ]);
  for (const r of [lecturas, productos, salidas, comparacion]) if (r.error) return errorBD(res, r.error, 'No se pudieron leer las existencias');
  const nombres = new Map(enlace.tiendas.map(t => [t.id, t.nombre]));
  return res.status(200).json({
    ahora: new Date().toISOString(),
    puede_comparar: scriptPublicado(),
    tiendas: lecturas.data.map(t => ({ ...t, nombre: nombres.get(t.tienda_id) || `Tienda ${t.tienda_id}` })),
    // Filas como arreglos: con miles de productos pesa mucho menos
    productos: productos.data.map(p => [p.tienda_id, p.codigo, p.nombre, Number(p.cantidad), p.lote, p.vencimiento, p.ubicacion]),
    salidas: salidas.data || [],          // [tienda_id, clave, codigo, nombre, unidades] desde su última comparación
    comparacion,
    inventarios: enlace.inventarios,
    catalogo: enlace.tiendas
  });
}

/* ── AVISOS DEL MERCADO ──────────────────────────────── */

/**
 * ¿Alcanza lo que hay para este mercado? guias: [{ inventario, guia, id, cantidad }].
 * Devuelve { activo, tiendas: { inventario: tienda_id }, articulos: [[tienda_id,
 * clave, codigo, nombre, pide, hay, en_hoja]], sin_datos: [inventario] }, con los
 * artículos que no alcanzan. Las guías ya guardadas no piden de nuevo: en un corte
 * guardado salen los que quedaron por debajo de cero.
 */
export async function revisarExistencias(guias) {
  const enlace = await enlazarInventarios();
  if (enlace.error) throw enlace.error;
  const conocidos = new Map(enlace.inventarios.map(i => [i.nombre, i]));
  const pedidos = [...new Set(guias.map(g => g.inventario))];
  // Un inventario que sale por primera vez todavía no está guardado
  const todos = [...enlace.inventarios, ...pedidos.filter(n => !conocidos.has(n)).map(nombre => ({ nombre, tienda_id: null }))];
  const nuevos = enlacesAutomaticos(todos, enlace.tiendas);
  const { data: leidas, error: lErr } = await supabaseAdmin.from('inventario_tiendas').select('tienda_id, leido_en');
  if (lErr) throw lErr;
  const conInventario = new Set(leidas.filter(t => t.leido_en).map(t => t.tienda_id));
  const tiendas = {}, sinDatos = [];
  pedidos.forEach(n => {
    const t = conocidos.get(n)?.tienda_id || nuevos.get(n);
    if (t && conInventario.has(t)) tiendas[n] = t; else sinDatos.push(n);
  });
  const { data, error } = await supabaseAdmin.rpc('inventario_revisar', {
    p_filas: guias.filter(g => Object.hasOwn(tiendas, g.inventario)).map(g => ({ guia: g.guia, tienda_id: tiendas[g.inventario], id: g.id, cantidad: g.cantidad }))
  });
  if (error) throw error;
  return { activo: conInventario.size > 0, tiendas, sin_datos: sinDatos,
    articulos: (data || []).filter(([, , , , pide, hay]) => (pide > 0 ? hay < pide : hay < 0)) };
}
