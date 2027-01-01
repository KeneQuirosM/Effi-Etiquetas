import { supabaseAdmin, selectAll } from './_supabase.js';
import { setCors } from './_cors.js';
import { requirePermiso } from './_permisos.js';
import { registrar, nombreTienda } from './_bitacora.js';
import { leerInventario, recibirInventario, compararInventario, enlazarInventario } from './_inventario.js';

// Crear: Nueva Tienda o importación JSON. Renombrar: Nueva Tienda. Eliminar: Gestionar Inventario.
const PERMISO_METODO = {
  POST:   ['tab-add-tienda', 'cfg-json'],
  PATCH:  ['tab-add-tienda'],
  DELETE: ['tab-manage']
};

export default async function handler(req, res) {
  setCors(req, res, 'GET, POST, PATCH, DELETE, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();

  try {

    // ── Existencias: inventario de la plataforma y su comparación con Drive (api/_inventario.js) ──
    if (req.query?.accion === 'comparar' || req.query?.accion === 'enlazar') {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });
      return await (req.query.accion === 'comparar' ? compararInventario : enlazarInventario)(req, res);
    }
    if (req.query?.accion === 'inventario') {
      if (req.method === 'GET') return await leerInventario(req, res);
      if (req.method === 'POST') return await recibirInventario(req, res);
      return res.status(405).json({ error: 'Método no permitido' });
    }

    // ── GET: obtener todas las tiendas con sus productos ──
    if (req.method === 'GET') {
      // Paginado: sin esto Supabase corta en 1000 filas sin avisar
      const [
        { data: tiendas, error: tErr },
        { data: productos, error: pErr }
      ] = await Promise.all([
        selectAll(() => supabaseAdmin
          .from('tiendas')
          .select('id, nombre')
          .order('nombre')
          .order('id')),
        selectAll(() => supabaseAdmin
          .from('productos')
          .select('id, tienda_id, codigo, nombre, ubicacion')
          .order('codigo')
          .order('id'))
      ]);

      if (tErr) {
        console.error('Error tiendas:', tErr);
        return res.status(500).json({ error: 'No se pudieron cargar las tiendas' });
      }

      if (pErr) {
        console.error('Error productos:', pErr);
        return res.status(500).json({ error: 'No se pudieron cargar los productos' });
      }

      const result = tiendas.map(t => ({
        id: t.id,
        nombre: t.nombre,
        inventario: productos
          .filter(p => p.tienda_id === t.id)
          .map(p => ({
            id: p.codigo,
            producto: p.nombre,
            ubicacion: p.ubicacion || undefined,
            _dbId: p.id
          }))
      }));

      return res.status(200).json({ tiendas: result });
    }

    // Validar token para rutas protegidas
    if (!PERMISO_METODO[req.method]) return res.status(405).json({ error: 'Método no permitido' });
    const user = await requirePermiso(req, res, PERMISO_METODO[req.method]);
    if (!user) return;

    // ── POST: crear tienda ──
    if (req.method === 'POST') {
      const { nombre } = req.body;

      if (!nombre?.trim()) {
        return res.status(400).json({ error: 'Nombre requerido' });
      }

      const { data, error } = await supabaseAdmin
        .from('tiendas')
        .insert({ nombre: nombre.trim() })
        .select()
        .single();

      if (error) {
        console.error('Error creando tienda:', error);
        if (error.code === '23505') return res.status(409).json({ error: 'Ya existe una tienda con ese nombre' });
        return res.status(400).json({ error: 'No se pudo crear la tienda' });
      }

      await registrar(user, 'tienda_crear', `Creó la tienda "${data.nombre}"`, { tienda_id: data.id });
      return res.status(201).json(data);
    }

    // ── PATCH: renombrar tienda ──
    if (req.method === 'PATCH') {
      const { id, nombre } = req.body;

      if (!id || !nombre?.trim()) {
        return res.status(400).json({ error: 'ID y nombre requeridos' });
      }

      const anterior = await nombreTienda(id);   // para la bitácora
      const { data, error } = await supabaseAdmin
        .from('tiendas')
        .update({ nombre: nombre.trim() })
        .eq('id', id)
        .select()
        .single();

      if (error) {
        console.error('Error renombrando tienda:', error);
        if (error.code === '23505') return res.status(409).json({ error: 'Ya existe una tienda con ese nombre' });
        return res.status(400).json({ error: 'No se pudo renombrar la tienda' });
      }

      if (anterior !== data.nombre) {
        await registrar(user, 'tienda_renombrar', `Renombró la tienda "${anterior ?? id}" a "${data.nombre}"`, { tienda_id: data.id });
      }
      return res.status(200).json(data);
    }

    // ── DELETE: eliminar tienda ──
    if (req.method === 'DELETE') {
      const { id } = req.body;

      if (!id) {
        return res.status(400).json({ error: 'ID requerido' });
      }

      const { data: borradas, error } = await supabaseAdmin
        .from('tiendas')
        .delete()
        .eq('id', id)
        .select('nombre');

      if (error) {
        console.error('Error eliminando tienda:', error);
        return res.status(400).json({ error: 'No se pudo eliminar la tienda' });
      }

      if (borradas?.[0]) {
        await registrar(user, 'tienda_borrar', `Eliminó la tienda "${borradas[0].nombre}" con todos sus productos`, { tienda_id: id });
      }

      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Método no permitido' });

  } catch (err) {
    console.error('ERROR GENERAL tiendas:', err);

    return res.status(500).json({
      error: 'Error interno del servidor'
    });
  }
}
