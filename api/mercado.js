import { supabaseAdmin, selectAll } from './_supabase.js';
import { setCors } from './_cors.js';
import { requirePermiso, nombreDe } from './_permisos.js';
import { registrar } from './_bitacora.js';
import { rateLimit } from './_rateLimit.js';
import { exigirDispositivo } from './_dispositivo.js';
import { leerPersonas, normalizarNombre } from './_personas.js';
import { revisarExistencias, faltaSQLInventario } from './_inventario.js';

/**
 * Mercado y Alistamiento (public/mercado/). El Excel del corte se procesa
 * en el navegador; aquí se guarda el resultado en filas (supabase/mercado.sql,
 * se aplica a mano) para poder auditar. Las tablas no tienen acceso
 * público (mercado_guias trae nombres de clientes): solo esta API las lee.
 * Las lecturas que pueden pasar de 1000 filas van con selectAll().
 *
 * Acceso: el trabajo diario es PÚBLICO, como Conteos (sin sesión): ver,
 * guardar cortes, asignar, marcar alistados e imprimir. Cada escritura
 * trae "quien" (y el corte, su responsable), que tiene que ser una persona
 * de Conteos. Va con límite de peticiones por IP y, si el coordinador
 * encendió "Exigir dispositivo vinculado", solo desde equipos vinculados
 * (también para leer, porque hay nombres de clientes). Borrar cortes,
 * tiendas, rangos y ubicaciones piden sesión con 'mercado-gestion'.
 *
 *   GET    ?accion=inicio              config + inventarios + ubicaciones
 *   GET    ?accion=cortes[&antes=id]   historial con avance
 *   GET    ?accion=corte&id=N          un corte completo + alistado
 *   GET    ?accion=alistado&id=N       solo el avance (para refrescar)
 *   POST   ?accion=alistar             { id, linea, alistado, quien }    (público)
 *   POST   ?accion=guias_repetidas     { guias: [texto] } → las que ya salieron en otro corte
 *   POST   ?accion=existencias         { guias: [{ inventario, guia, id, cantidad }] } → artículos
 *                                       que no alcanzan en el inventario de la plataforma
 *   POST   ?accion=corte               guarda un corte nuevo, con quien  (público)
 *   POST   ?accion=asignar             { id, personas, asignaciones, quien, ...} (público)
 *   POST   ?accion=inventario          { nombre, alias, persona }        (gestión)
 *   POST   ?accion=config              { rangos, tablas }                (gestión)
 *   POST   ?accion=ubicaciones         { tabla, archivo, filas }         (gestión)
 *   DELETE ?accion=corte&id=N                                            (gestión)
 *   GET    ?accion=salidas&desde&hasta  unidades por ID y tienda, cada guía una
 *                                       sola vez (panel, 'tab-salidas')
 */
const GESTION = 'mercado-gestion';
const CONFIG_CLAVE = 'mercado_config';
const LIMITE_CORTES = 50;
const MAX_LINEAS = 20000;
const MAX_UBICACIONES = 50000;
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
const TABLA_RE = /^[A-Z0-9_]{1,30}$/;
const SALIDAS_PERMISO = 'tab-salidas';
const SALIDAS_MAX_DIAS = 400;

const txt = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const idValido = v => Number.isSafeInteger(Number(v)) && Number(v) > 0;

// Solo "no existe la tabla/función" (si no, un error de datos se confundiría
// con "falta ejecutar el SQL")
function faltaTabla(error) {
  return ['42P01', 'PGRST205', 'PGRST202', '42883'].includes(error?.code);
}
// AAAA-MM-DD y que sea una fecha real (no 2026-13-45)
function fechaValida(v) {
  const s = String(v ?? '');
  if (!FECHA_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const CLAVE_RE = /^[A-Za-z0-9-]{8,64}$/;
const iguales = (a, b) => Math.abs(a - b) < 1e-6;

// Peticiones públicas: límite por IP (una bodega con varios equipos sale
// con la misma IP y "Por persona" refresca cada 20 s) y dispositivo
// vinculado si está activado. Si no se puede seguir, ya respondió.
async function accesoPublico(req, res, max, clave) {
  if (!rateLimit(req, res, { max, windowMs: 60000, clave: `mercado-${clave}` })) return false;
  return exigirDispositivo(req, res);
}

// Nombre de una persona de Conteos, escrito como está en la lista; null si no está
function personaDeLista(lista, nombre) {
  const n = normalizarNombre(nombre);
  return n ? lista.find(p => normalizarNombre(p) === n) || null : null;
}
function errorBD(res, error, mensaje) {
  console.error('mercado:', mensaje, error);
  return res.status(500).json({
    error: faltaTabla(error) ? 'Falta crear las tablas: ejecuta supabase/mercado.sql en Supabase' : mensaje
  });
}

async function leerConfig() {
  const { data, error } = await supabaseAdmin
    .from('configuracion').select('valor').eq('clave', CONFIG_CLAVE).maybeSingle();
  if (error) throw error;
  try { return JSON.parse(data?.valor || 'null'); } catch { return null; }
}

function limpiarConfig(body) {
  const rangos = Array.isArray(body?.rangos) ? body.rangos : null;
  if (!rangos || !rangos.length || rangos.length > 60) return { error: 'Escribe entre 1 y 60 rangos' };
  const limpios = [];
  for (const r of rangos) {
    const hasta = Number(r?.hasta);
    if (!Number.isSafeInteger(hasta) || hasta <= 0) return { error: `"Hasta" no válido: ${txt(r?.hasta, 30)}` };
    limpios.push({ hasta, nombre: txt(r?.nombre, 40).toUpperCase() });
  }
  limpios.sort((a, b) => a.hasta - b.hasta);
  for (let i = 1; i < limpios.length; i++) {
    if (limpios[i].hasta === limpios[i - 1].hasta) return { error: `El límite ${limpios[i].hasta} está repetido` };
  }
  const tablas = {};
  const pares = Object.entries(body?.tablas && typeof body.tablas === 'object' ? body.tablas : {});
  if (pares.length > 100) return { error: 'Máximo 100 inventarios con tabla de ubicaciones' };
  for (const [inv, t] of pares) {
    const nombre = txt(inv, 200);
    const tabla = txt(t, 30).toUpperCase();
    if (!nombre) continue;
    if (!TABLA_RE.test(tabla)) return { error: `Nombre de tabla no válido para ${nombre}: usa letras, números o _` };
    tablas[nombre] = tabla;
  }
  return { config: { rangos: limpios, tablas } };
}

function limpiarLineas(lineas) {
  if (!Array.isArray(lineas) || !lineas.length || lineas.length > MAX_LINEAS) return null;
  return lineas.map(l => ({
    transportadora: txt(l?.transportadora, 60),
    inventario: txt(l?.inventario, 200),
    descripcion: txt(l?.descripcion, 300),
    idArticulo: txt(l?.idArticulo, 60),
    ubicacion: txt(l?.ubicacion, 60),
    cantidad: num(l?.cantidad),
    filas: Math.trunc(num(l?.filas)),
    aviso: !!l?.aviso
  }));
}

function limpiarGuias(guias) {
  if (!Array.isArray(guias)) return [];
  return guias.slice(0, MAX_LINEAS * 5).map(g => ({
    transportadora: txt(g?.transportadora, 60),
    inventario: txt(g?.inventario, 200),
    guia: txt(g?.guia, 60),
    destinatario: txt(g?.destinatario, 200),
    descripcion: txt(g?.descripcion, 300),
    idArticulo: txt(g?.idArticulo, 60),
    cantidad: num(g?.cantidad)
  })).filter(g => g.guia && g.inventario);
}

// Personas (solo de la lista permitida, escritas como en ella) y asignaciones
// solo hacia esas personas y a inventarios del corte
function limpiarAsignacion(body, inventarios, permitidas) {
  const personas = [...new Set((Array.isArray(body?.personas) ? body.personas : [])
    .map(p => personaDeLista(permitidas, p)).filter(Boolean))].slice(0, 100);
  const validas = new Set(personas);
  const asignaciones = {};
  Object.entries(body?.asignaciones && typeof body.asignaciones === 'object' ? body.asignaciones : {})
    .forEach(([inv, p]) => {
      const persona = personaDeLista(permitidas, p);
      if (inventarios.has(inv) && validas.has(persona)) asignaciones[inv] = persona;
    });
  return { personas, asignaciones };
}

export default async function handler(req, res) {
  setCors(req, res, 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const accion = String(req.query?.accion || '');

  try {
    // ════ SALIDAS POR ID Y TIENDA (panel de coordinador) ════
    // Agrega en la base (mercado_salidas): una guía repetida en varios cortes
    // cuenta solo en el primero donde apareció.
    if (req.method === 'GET' && accion === 'salidas') {
      const user = await requirePermiso(req, res, SALIDAS_PERMISO);
      if (!user) return;
      const { desde, hasta } = req.query || {};
      if (!fechaValida(desde) || !fechaValida(hasta) || desde > hasta) {
        return res.status(400).json({ error: 'Revisa el rango de fechas' });
      }
      const dias = (Date.parse(hasta) - Date.parse(desde)) / 86400000 + 1;
      if (dias > SALIDAS_MAX_DIAS) {
        return res.status(400).json({ error: `El rango puede tener como máximo ${SALIDAS_MAX_DIAS} días` });
      }
      const { data, error } = await supabaseAdmin.rpc('mercado_salidas', { p_desde: desde, p_hasta: hasta });
      if (error) {
        console.error('mercado: salidas', error);
        return res.status(500).json({
          error: faltaTabla(error)
            ? 'Falta crear la consulta de salidas: ejecuta supabase/mercado.sql en Supabase'
            : 'No se pudieron leer las salidas'
        });
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ desde, hasta, ...(data || {}) });
    }

    // ════ LECTURAS ════
    if (req.method === 'GET') {
      if (!(await accesoPublico(req, res, 600, 'leer'))) return;

      if (accion === 'inicio') {
        const [config, inventarios, ubic, cargas] = await Promise.all([
          leerConfig(),
          selectAll(() => supabaseAdmin.from('mercado_inventarios').select('nombre, alias, persona, visto_en').order('nombre')),
          selectAll(() => supabaseAdmin.from('mercado_ubicaciones')
            .select('tabla, id_articulo, ubicacion').order('tabla').order('id_articulo')),
          supabaseAdmin.from('mercado_ubicaciones_cargas').select('tabla, archivo, filas, cargado_por, cargado_en')
        ]);
        for (const r of [inventarios, ubic, cargas]) if (r.error) return errorBD(res, r.error, 'No se pudo cargar el módulo');
        // Sin prototipo: un ID como "__proto__" queda como dato, no como propiedad especial
        const ubicaciones = Object.create(null);
        ubic.data.forEach(u => { (ubicaciones[u.tabla] ||= Object.create(null))[u.id_articulo] = u.ubicacion || ''; });
        return res.status(200).json({ config, inventarios: inventarios.data, ubicaciones, cargas: cargas.data });
      }

      if (accion === 'cortes') {
        const { data, error } = await supabaseAdmin.rpc('mercado_historial', {
          p_antes: idValido(req.query.antes) ? Number(req.query.antes) : null,
          p_limite: LIMITE_CORTES + 1
        });
        if (error) return errorBD(res, error, 'No se pudo leer el historial');
        return res.status(200).json({ cortes: data.slice(0, LIMITE_CORTES), mas: data.length > LIMITE_CORTES });
      }

      if (accion === 'corte' || accion === 'alistado') {
        if (!idValido(req.query.id)) return res.status(400).json({ error: 'id requerido' });
        const id = Number(req.query.id);
        const al = await selectAll(() => supabaseAdmin.from('mercado_alistado')
          .select('linea, por, en').eq('corte_id', id).order('linea'));
        if (al.error) return errorBD(res, al.error, 'No se pudo leer el avance');
        if (accion === 'alistado') return res.status(200).json({ alistado: al.data });

        const [corte, lineas, guias, asig] = await Promise.all([
          supabaseAdmin.from('mercado_cortes').select('*').eq('id', id).maybeSingle(),
          selectAll(() => supabaseAdmin.from('mercado_lineas').select('*').eq('corte_id', id).order('linea')),
          selectAll(() => supabaseAdmin.from('mercado_guias').select('*').eq('corte_id', id).order('n')),
          selectAll(() => supabaseAdmin.from('mercado_asignaciones').select('inventario, persona').eq('corte_id', id).order('inventario'))
        ]);
        for (const r of [corte, lineas, guias, asig]) if (r.error) return errorBD(res, r.error, 'No se pudo leer el corte');
        if (!corte.data) return res.status(404).json({ error: 'Ese corte no existe' });
        return res.status(200).json({
          corte: corte.data,
          lineas: lineas.data.map(l => ({
            transportadora: l.transportadora, inventario: l.inventario, descripcion: l.descripcion,
            idArticulo: l.id_articulo, ubicacion: l.ubicacion, cantidad: Number(l.cantidad), filas: l.filas, aviso: l.aviso
          })),
          guias: guias.data.map(g => ({
            transportadora: g.transportadora, inventario: g.inventario, guia: g.guia, destinatario: g.destinatario,
            descripcion: g.descripcion, idArticulo: g.id_articulo, cantidad: Number(g.cantidad)
          })),
          asignaciones: Object.fromEntries(asig.data.map(a => [a.inventario, a.persona])),
          alistado: al.data
        });
      }

      return res.status(400).json({ error: 'Acción no válida' });
    }

    // ════ GUÍAS QUE YA SALIERON EN OTRO CORTE (al subir un Excel) ════
    // Sin el SQL de existencias no hay nada que avisar: el mercado sigue igual
    if (req.method === 'POST' && accion === 'existencias') {
      if (!(await accesoPublico(req, res, 120, 'existencias'))) return;
      const lista = Array.isArray(req.body?.guias) ? req.body.guias : [];
      if (!lista.length || lista.length > MAX_LINEAS * 5) return res.status(400).json({ error: 'Lista de guías no válida' });
      const guias = lista.map(g => ({ inventario: txt(g?.inventario, 200), guia: txt(g?.guia, 60), id: txt(g?.id, 60), cantidad: num(g?.cantidad) }));
      try {
        return res.status(200).json(await revisarExistencias(guias));
      } catch (error) {
        if (faltaSQLInventario(error)) return res.status(200).json({ activo: false });
        return errorBD(res, error, 'No se pudieron revisar las existencias');
      }
    }

    if (req.method === 'POST' && accion === 'guias_repetidas') {
      if (!(await accesoPublico(req, res, 60, 'repetidas'))) return;
      const guias = [...new Set((Array.isArray(req.body?.guias) ? req.body.guias : []).map(g => txt(g, 60)).filter(Boolean))];
      if (guias.length > MAX_LINEAS) return res.status(400).json({ error: 'Demasiadas guías' });
      const encontradas = [];
      for (let i = 0; i < guias.length; i += 200) {
        const { data, error } = await selectAll(() => supabaseAdmin.from('mercado_guias')
          .select('guia, corte_id, n').in('guia', guias.slice(i, i + 200)).order('corte_id').order('n'));
        if (error) return errorBD(res, error, 'No se pudieron revisar las guías');
        encontradas.push(...data);
      }
      const ids = [...new Set(encontradas.map(g => g.corte_id))];
      const cortes = {};
      if (ids.length) {
        const { data, error } = await supabaseAdmin.from('mercado_cortes').select('id, fecha, horario').in('id', ids);
        if (error) return errorBD(res, error, 'No se pudieron revisar las guías');
        data.forEach(c => { cortes[c.id] = c; });
      }
      const porGuia = new Map();
      encontradas.forEach(g => {
        const c = cortes[g.corte_id];
        if (!c) return;
        const lista = porGuia.get(g.guia) || [];
        if (!lista.some(x => x.corte_id === c.id)) lista.push({ corte_id: c.id, fecha: c.fecha, horario: c.horario });
        porGuia.set(g.guia, lista);
      });
      return res.status(200).json({ repetidas: [...porGuia].map(([guia, cortes]) => ({ guia, cortes })) });
    }

    // ════ MARCAR ALISTADO (público, con nombre) ════
    if (req.method === 'POST' && accion === 'alistar') {
      if (!(await accesoPublico(req, res, 600, 'alistar'))) return;
      const { id, linea, alistado } = req.body || {};
      const quien = personaDeLista(await leerPersonas(), req.body?.quien);
      if (!quien) return res.status(400).json({ error: 'Escoge tu nombre antes de marcar', codigo: 'falta_nombre' });
      if (!idValido(id) || !Number.isInteger(linea) || linea < 0) {
        return res.status(400).json({ error: 'Datos no válidos' });
      }
      if (alistado) {
        const { error } = await supabaseAdmin.from('mercado_alistado')
          .upsert({ corte_id: Number(id), linea, por: quien, en: new Date().toISOString() },
                  { onConflict: 'corte_id,linea' });
        if (error) {
          if (error.code === '23503') return res.status(404).json({ error: 'Ese corte o esa línea ya no existe' });
          return errorBD(res, error, 'No se pudo guardar');
        }
      } else {
        const { error } = await supabaseAdmin.from('mercado_alistado').delete().eq('corte_id', Number(id)).eq('linea', linea);
        if (error) return errorBD(res, error, 'No se pudo guardar');
      }
      return res.status(200).json({ ok: true, por: alistado ? quien : null });
    }

    // ════ GUARDAR CORTE Y ASIGNAR (público, con nombre) ════
    if (req.method === 'POST' && (accion === 'corte' || accion === 'asignar')) {
      if (!(await accesoPublico(req, res, 60, accion))) return;
    }

    if (req.method === 'POST' && accion === 'corte') {
      const b = req.body || {};
      const lista = await leerPersonas();
      const quien = personaDeLista(lista, b.quien);
      if (!quien) return res.status(400).json({ error: 'Escoge tu nombre antes de guardar', codigo: 'falta_nombre' });
      const responsable = personaDeLista(lista, b.responsable_corte);
      if (!responsable) return res.status(400).json({ error: 'Escoge quién realiza el corte (Responsable del corte)' });
      const lineas = limpiarLineas(b.lineas);
      if (!lineas) return res.status(400).json({ error: 'El corte no tiene líneas de mercado' });
      if (!fechaValida(b.fecha)) return res.status(400).json({ error: 'Fecha no válida' });
      const guias = limpiarGuias(b.guias);
      // El corte tiene que cuadrar: mercado = alistamiento por guía = total
      // calculado. Si algo se perdió en el camino, no se guarda.
      const sumaLineas = lineas.reduce((s, l) => s + l.cantidad, 0);
      const sumaGuias = guias.reduce((s, g) => s + g.cantidad, 0);
      const totalMercado = num(b.totales?.unidadesMercado);
      if (lineas.some(l => !l.inventario || !(l.cantidad > 0)) || guias.some(g => !(g.cantidad > 0))) {
        return res.status(400).json({ error: 'El corte trae líneas sin tienda o con cantidad no válida; vuelve a subir el Excel' });
      }
      if (!iguales(sumaLineas, totalMercado) || !iguales(sumaGuias, sumaLineas)) {
        return res.status(400).json({ error: `El corte no cuadra (mercado ${sumaLineas}, guías ${sumaGuias}, total ${totalMercado}); vuelve a subir el Excel` });
      }
      const { personas, asignaciones } = limpiarAsignacion(b, new Set(lineas.map(l => l.inventario)), lista);
      let validacion = b.validacion && typeof b.validacion === 'object' ? b.validacion : null;
      if (JSON.stringify(validacion || {}).length > 500000) validacion = { recortada: true };
      const { data: id, error } = await supabaseAdmin.rpc('mercado_guardar_corte', { p: {
        fecha: b.fecha,
        horario: txt(b.horario, 40) || null,
        archivo: txt(b.archivo, 200) || null,
        responsable_corte: responsable,
        responsable_impresion: txt(b.responsable_impresion, 100) || null,
        personas, asignaciones, lineas, guias,
        totales: b.totales && typeof b.totales === 'object' ? b.totales : {},
        base: Array.isArray(b.base) ? b.base.slice(0, 5000) : [],
        validacion,
        creado_por: quien,
        // Si la respuesta se pierde y el navegador reintenta, no se duplica el corte
        clave: CLAVE_RE.test(String(b.clave || '')) ? String(b.clave) : null
      } });
      if (error) return errorBD(res, error, 'No se pudo guardar el corte');
      const unidades = lineas.reduce((s, l) => s + l.cantidad, 0);
      await registrar(null, 'mercado_corte_crear',
        `${quien} guardó el corte ${b.fecha}${b.horario ? ' ' + txt(b.horario, 40) : ''} (responsable ${responsable}; ${unidades} unidades, ${guias.length} filas de guías, ${personas.length} personas)`,
        { corte_id: id, archivo: txt(b.archivo, 200) || null, quien });
      return res.status(200).json({ id, personas, asignaciones });
    }

    if (req.method === 'POST' && accion === 'asignar') {
      const b = req.body || {};
      if (!idValido(b.id)) return res.status(400).json({ error: 'id requerido' });
      const id = Number(b.id);
      const lista = await leerPersonas();
      const quien = personaDeLista(lista, b.quien);
      if (!quien) return res.status(400).json({ error: 'Escoge tu nombre antes de guardar', codigo: 'falta_nombre' });
      const { data: actual, error: e0 } = await supabaseAdmin.from('mercado_cortes').select('personas').eq('id', id).maybeSingle();
      if (e0) return errorBD(res, e0, 'No se pudo guardar');
      if (!actual) return res.status(404).json({ error: 'Ese corte no existe' });
      const { data: invs, error: e1 } = await selectAll(() => supabaseAdmin
        .from('mercado_lineas').select('inventario, linea').eq('corte_id', id).order('linea'));
      if (e1) return errorBD(res, e1, 'No se pudo guardar');
      if (!invs.length) return res.status(404).json({ error: 'Ese corte no existe' });
      // Se aceptan las personas de Conteos y las que ya tenía el corte (aunque hayan salido de la lista)
      const { personas, asignaciones } = limpiarAsignacion(b, new Set(invs.map(l => l.inventario)),
        [...lista, ...(actual.personas || [])]);
      const p = { personas, asignaciones };
      ['horario', 'responsable_impresion'].forEach(k => {
        if (k in b) p[k] = txt(b[k], k === 'horario' ? 40 : 100) || null;
      });
      if ('responsable_corte' in b) {
        const responsable = personaDeLista(lista, b.responsable_corte);
        if (!responsable) return res.status(400).json({ error: 'Escoge quién realiza el corte (Responsable del corte)' });
        p.responsable_corte = responsable;
      }
      if (fechaValida(b.fecha)) p.fecha = b.fecha;
      const { error } = await supabaseAdmin.rpc('mercado_asignar', { p_corte: id, p });
      if (error) return errorBD(res, error, 'No se pudo guardar la asignación');
      await registrar(null, 'mercado_corte_asignar', `${quien} cambió la asignación del corte #${id}`, { corte_id: id, asignaciones, quien });
      return res.status(200).json({ ok: true, personas, asignaciones });
    }

    // ════ GESTIÓN (sesión de coordinador con 'mercado-gestion') ════
    const user = await requirePermiso(req, res, GESTION);
    if (!user) return;

    if (req.method === 'DELETE' && accion === 'corte') {
      if (!idValido(req.query.id)) return res.status(400).json({ error: 'id requerido' });
      const { data, error } = await supabaseAdmin.from('mercado_cortes')
        .delete().eq('id', Number(req.query.id)).select('id, fecha, horario, archivo');
      if (error) return errorBD(res, error, 'No se pudo borrar el corte');
      if (!data.length) return res.status(404).json({ error: 'Ese corte no existe' });
      const c = data[0];
      await registrar(user, 'mercado_corte_borrar', `Borró el corte ${c.fecha}${c.horario ? ' ' + c.horario : ''} (#${c.id})`,
        { corte_id: c.id, archivo: c.archivo });
      return res.status(200).json({ ok: true });
    }

    if (req.method === 'POST' && accion === 'inventario') {
      const b = req.body || {};
      const nombre = txt(b.nombre, 200);
      if (!nombre) return res.status(400).json({ error: 'Falta la tienda' });
      const fila = { nombre, alias: txt(b.alias, 60) || null, persona: txt(b.persona, 80) || null };
      const { error } = await supabaseAdmin.from('mercado_inventarios').upsert(fila, { onConflict: 'nombre' });
      if (error) return errorBD(res, error, 'No se pudo guardar la tienda');
      await registrar(user, 'mercado_inventario',
        `Tienda de mercado ${nombre}: nombre corto "${fila.alias || ''}", persona habitual "${fila.persona || ''}"`);
      return res.status(200).json({ ok: true });
    }

    if (req.method === 'POST' && accion === 'config') {
      const { config, error: invalido } = limpiarConfig(req.body);
      if (invalido) return res.status(400).json({ error: invalido });
      const { error } = await supabaseAdmin.from('configuracion').upsert(
        { clave: CONFIG_CLAVE, valor: JSON.stringify(config), actualizado_en: new Date().toISOString() },
        { onConflict: 'clave' });
      if (error) return errorBD(res, error, 'No se pudo guardar la configuración');
      await registrar(user, 'mercado_config',
        `Cambió la configuración del mercado (${config.rangos.length} rangos, ${Object.keys(config.tablas).length} tablas de ubicación)`);
      return res.status(200).json({ config });
    }

    if (req.method === 'POST' && accion === 'ubicaciones') {
      const b = req.body || {};
      const tabla = txt(b.tabla, 30).toUpperCase();
      if (!TABLA_RE.test(tabla)) return res.status(400).json({ error: 'Nombre de tabla no válido' });
      if (!Array.isArray(b.filas) || !b.filas.length || b.filas.length > MAX_UBICACIONES) {
        return res.status(400).json({ error: `La tabla debe tener entre 1 y ${MAX_UBICACIONES} filas` });
      }
      const filas = b.filas.map(f => ({
        id_articulo: txt(f?.id_articulo, 60), articulo: txt(f?.articulo, 300), ubicacion: txt(f?.ubicacion, 60)
      })).filter(f => f.id_articulo);
      const { data, error } = await supabaseAdmin.rpc('mercado_reemplazar_ubicaciones', {
        p_tabla: tabla, p_filas: filas, p_archivo: txt(b.archivo, 200) || null, p_por: nombreDe(user)
      });
      if (error) return errorBD(res, error, 'No se pudo guardar la tabla de ubicaciones');
      await registrar(user, 'mercado_ubicaciones', `Reemplazó la tabla de ubicaciones ${tabla} (${data} artículos)`,
        { archivo: txt(b.archivo, 200) || null });
      return res.status(200).json({ tabla, filas: data });
    }

    return res.status(405).json({ error: 'Método no permitido' });
  } catch (err) {
    console.error('mercado error:', err);
    if (faltaTabla(err)) return res.status(500).json({ error: 'Falta crear las tablas: ejecuta supabase/mercado.sql en Supabase' });
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
}
