// Existencias de las tiendas: API (/api/tiendas?accion=inventario) y cálculo de
// la pestaña "Existencias" (public/panel-existencias.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../public/panel-existencias.js';
import { prepararEntorno, crearRespuesta, instalarSimulacion } from './simulacion-supabase.js';

prepararEntorno();
const { supabaseAdmin } = await import('../api/_supabase.js');
const { default: handler } = await import('../api/tiendas.js');
const { agruparExistencias } = globalThis.ExistenciasCore;

const CLAVE = 'clave-de-prueba-del-script';
const USUARIOS = {
  coord:  { id: 'c', app_metadata: { rol: 'coordinador' } },
  bodega: { id: 'b', app_metadata: { rol: 'bodeguero' } }
};
const TIENDAS = [{ id: 1, nombre: 'Tienda Ñandú' }, { id: 2, nombre: 'Doble' }, { id: 3, nombre: 'DOBLE' }];
const FILA = { codigo: '007', nombre: 'Crema', cantidad: 4, lote: 'L1', vencimiento: '2027-05-10', ubicacion: 'A1' };

async function llamar(method, { body, token, clave, tablas = {}, rpc = {} } = {}) {
  const ll = instalarSimulacion(supabaseAdmin, { usuarios: USUARIOS, tablas: { configuracion: [], tiendas: TIENDAS, ...tablas },
    rpc: { inventario_reemplazar: a => ({ data: a.p_filas.length, error: null }), ...rpc } });
  const res = crearRespuesta();
  const headers = { ...(token && { authorization: `Bearer ${token}` }), ...(clave && { 'x-inventario-clave': clave }) };
  await handler({ method, headers, query: { accion: 'inventario' }, body }, res);
  return { res, ll };
}
const enviar = (body, clave = CLAVE, op = {}) => llamar('POST', { body, clave, ...op });

test('recibir: sin la clave del script no guarda nada, ni con sesión de coordinador', async () => {
  delete process.env.INVENTARIO_SECRET;
  assert.equal((await enviar({ tienda: 'Tienda Ñandú', filas: [FILA] })).res.statusCode, 503);
  process.env.INVENTARIO_SECRET = CLAVE;
  for (const op of [{}, { clave: 'otra' }, { token: 'coord' }]) {
    const { res, ll } = await llamar('POST', { body: { tienda: 'Tienda Ñandú', filas: [FILA] }, ...op });
    assert.equal(res.statusCode, 401);
    assert.equal(ll.rpc.length + ll.from.length, 0);
  }
  assert.equal((await llamar('DELETE', { clave: CLAVE })).res.statusCode, 405);
});

test('recibir: guarda la lectura en la tienda del mismo nombre', async () => {
  const { res, ll } = await enviar({ tienda: ' TIENDA ñandu ', filas: [FILA, { nombre: 'Sin ID', cantidad: 0 }], filas_fuera: 2, aviso: 'ojo' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ll.rpc, [{ nombre: 'inventario_reemplazar', args: { p_tienda_id: 1, p_filas_fuera: 2, p_aviso: 'ojo',
    p_filas: [FILA, { codigo: '', nombre: 'Sin ID', cantidad: 0, lote: '', vencimiento: '', ubicacion: '' }] } }]);
});

test('recibir: rechaza tiendas desconocidas o repetidas y lecturas que no cuadran', async () => {
  assert.equal((await enviar({ tienda: 'Otra', filas: [FILA] })).res.statusCode, 404);
  assert.equal((await enviar({ tienda: 'Doble', filas: [FILA] })).res.statusCode, 409);
  for (const body of [{ filas: [FILA] }, { tienda: 'Tienda Ñandú' }, { tienda: 'Tienda Ñandú', filas: [] },
    { tienda: 'Tienda Ñandú', filas: [FILA, { ...FILA, cantidad: '4' }] }, { tienda: 'Tienda Ñandú', filas: [{ cantidad: 1 }] }]) {
    const { res, ll } = await enviar(body);
    assert.equal(res.statusCode, 400);
    assert.equal(ll.rpc.length, 0);
  }
});

test('recibir: un error de lectura no toca los productos guardados', async () => {
  const { res, ll } = await enviar({ tienda: 'Tienda Ñandú', error: 'No se pudo abrir' });
  assert.equal(res.statusCode, 200);
  assert.equal(ll.rpc.length, 0);
  assert.equal(ll.upsert.length, 1);
  const { intento_en, ...fila } = ll.upsert[0].fila;
  assert.deepEqual(fila, { tienda_id: 1, error: 'No se pudo abrir' });
});

test('recibir: si falta ejecutar el SQL lo dice', async () => {
  const { res } = await enviar({ tienda: 'Tienda Ñandú', filas: [FILA] }, CLAVE,
    { rpc: { inventario_reemplazar: () => ({ data: null, error: { code: 'PGRST202' } }) } });
  assert.equal(res.statusCode, 500);
  assert.match(res.body.error, /inventario_tiendas\.sql/);
});

test('leer: exige sesión con tab-existencias (la clave del script no sirve)', async () => {
  assert.equal((await llamar('GET')).res.statusCode, 401);
  assert.equal((await llamar('GET', { clave: CLAVE })).res.statusCode, 401);
  assert.equal((await llamar('GET', { token: 'bodega' })).res.statusCode, 403);
  const { res } = await llamar('GET', { token: 'coord', tablas: {
    inventario_tiendas: [{ tienda_id: 1, leido_en: null, intento_en: 'x', error: 'e', aviso: null, filas_fuera: 0 }],
    inventario_productos: [{ tienda_id: 1, linea: 1, ...FILA, cantidad: '4' }]
  } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.tiendas[0].nombre, 'Tienda Ñandú');
  assert.deepEqual(res.body.productos, [[1, '007', 'Crema', 4, 'L1', '2027-05-10', 'A1']]);
});

test('GET /api/tiendas sin acción sigue igual', async () => {
  instalarSimulacion(supabaseAdmin, { tablas: { tiendas: TIENDAS, productos: [] } });
  const res = crearRespuesta();
  await handler({ method: 'GET', headers: {} }, res);
  assert.equal(res.body.tiendas.length, 3);
});

// ── Cálculo del panel ──
const AHORA = '2027-01-10T12:00:00Z';
const tienda = (id, extra = {}) => ({ tienda_id: id, nombre: 'T' + id, leido_en: '2027-01-10T11:00:00Z', intento_en: '2027-01-10T11:00:00Z', error: null, aviso: null, filas_fuera: 0, ...extra });

test('existencias: junta los lotes del mismo producto y marca agotado por el total', () => {
  const [t] = agruparExistencias({ ahora: AHORA, tiendas: [tienda(1)], productos: [
    [1, '07', 'Crema', 0, 'A', '2027-02-01', 'P1'], [1, '7', 'Crema', 6, 'B', '', 'P1'],
    [1, '8', 'Gel', 5, '', '', ''], [1, '9', 'Jabón', -1, '', '', ''], [1, '', 'Peine', 20, '', '', ''], [1, '', 'PEINE', 1, '', '', ''],
    [99, '1', 'De nadie', 5, '', '', '']
  ] });
  assert.deepEqual(t.productos.map(p => [p.codigo, p.total, p.nivel, p.lotes.length]),
    [['07', 6, '', 2], ['8', 5, 'bajo', 0], ['9', -1, 'agotado', 0], ['', 21, '', 0]]);
  assert.deepEqual(t.productos[0].ubicaciones, ['P1']);
  assert.equal(t.unidades, 31);
});

test('existencias: estado de cada tienda', () => {
  const estados = Object.fromEntries(agruparExistencias({ ahora: AHORA, productos: [], tiendas: [
    tienda(1), tienda(2, { leido_en: '2027-01-09T11:59:00Z' }), tienda(3, { error: 'x' }), tienda(4, { leido_en: null }),
    tienda(5, { leido_en: '2027-01-09T12:00:00Z' })
  ] }).map(t => [t.nombre, t.estado]));
  assert.deepEqual(estados, { T1: 'ok', T2: 'viejo', T3: 'error', T4: 'viejo', T5: 'ok' });
});
