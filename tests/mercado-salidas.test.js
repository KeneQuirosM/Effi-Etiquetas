// Pruebas de GET /api/mercado?accion=salidas (pestaña "Salidas" del panel).
// Sin red: el cliente de Supabase se reemplaza con tests/simulacion-supabase.js.
// La deduplicación de guías la hace mercado_salidas en SQL (supabase/mercado.sql);
// aquí se prueban el permiso, la validación del rango y el paso de la respuesta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepararEntorno, crearRespuesta, instalarSimulacion } from './simulacion-supabase.js';

prepararEntorno();
const { supabaseAdmin } = await import('../api/_supabase.js');
const { default: handler } = await import('../api/mercado.js');

const USUARIOS = {
  'tok-admin':  { id: 'u-admin',  app_metadata: { rol: 'administrador' }, user_metadata: { nombre: 'Admin prueba' } },
  'tok-coord':  { id: 'u-coord',  app_metadata: { rol: 'coordinador' },   user_metadata: { nombre: 'Coord prueba' } },
  'tok-bodega': { id: 'u-bodega', app_metadata: { rol: 'bodeguero' },     user_metadata: { nombre: 'Bodega prueba' } }
};
const RESPUESTA = {
  cortes: [{ id: 1, fecha: '2026-12-01', horario: 'AM' }],
  articulos: [['2026-12-01', 'TIENDA A', 'X1', 'Artículo uno', 3, 2]],
  tiendas: [['2026-12-01', 'TIENDA A', 3, 2]],
  dias: [['2026-12-01', 3, 2]],
  repetidas: [], repetidas_total: 0, repetidas_unidades: 0, alias: {}
};

function simular(rpc = () => ({ data: RESPUESTA, error: null })) {
  return instalarSimulacion(supabaseAdmin, { usuarios: USUARIOS, tablas: { configuracion: [] }, rpc: { mercado_salidas: rpc } });
}
async function get(token, query) {
  const res = crearRespuesta();
  await handler({ method: 'GET', headers: token ? { authorization: `Bearer ${token}` } : {}, query: { accion: 'salidas', ...query } }, res);
  return res;
}
const RANGO = { desde: '2026-12-01', hasta: '2026-12-07' };

test('salidas sin sesión → 401 y no consulta', async () => {
  const ll = simular();
  const res = await get(null, RANGO);
  assert.equal(res.statusCode, 401);
  assert.equal(ll.rpc.length, 0);
});

test('salidas con bodeguero (sin tab-salidas por defecto) → 403', async () => {
  const ll = simular();
  const res = await get('tok-bodega', RANGO);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.codigo, 'sin_permiso');
  assert.equal(ll.rpc.length, 0);
});

test('salidas con coordinador → llama a mercado_salidas con el rango y devuelve sus datos', async () => {
  const ll = simular();
  const res = await get('tok-coord', RANGO);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ll.rpc, [{ nombre: 'mercado_salidas', args: { p_desde: '2026-12-01', p_hasta: '2026-12-07' } }]);
  assert.equal(res.body.desde, '2026-12-01');
  assert.deepEqual(res.body.articulos, RESPUESTA.articulos);
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('salidas rechaza rangos no válidos sin consultar', async () => {
  const ll = simular();
  for (const q of [{}, { desde: '2026-12-08', hasta: '2026-12-01' }, { desde: '2026-02-30', hasta: '2026-03-01' },
                   { desde: '2025-01-01', hasta: '2026-12-31' }, { desde: "2026-12-01'", hasta: '2026-12-02' }]) {
    const res = await get('tok-admin', q);
    assert.equal(res.statusCode, 400, JSON.stringify(q));
  }
  assert.equal(ll.rpc.length, 0);
});

test('salidas sin la función en la base → mensaje para ejecutar el SQL', async () => {
  simular(() => ({ data: null, error: { code: 'PGRST202', message: 'no existe' } }));
  const res = await get('tok-admin', RANGO);
  assert.equal(res.statusCode, 500);
  assert.match(res.body.error, /supabase\/mercado\.sql/);
});
