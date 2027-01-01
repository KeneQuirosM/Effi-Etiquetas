// Existencias de las tiendas: API (/api/tiendas?accion=inventario) y cálculo de
// la pestaña "Existencias" (public/panel-existencias.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../public/panel-existencias.js';
import { prepararEntorno, crearRespuesta, instalarSimulacion } from './simulacion-supabase.js';

prepararEntorno();
const { supabaseAdmin } = await import('../api/_supabase.js');
const { default: handler } = await import('../api/tiendas.js');
const { default: mercado } = await import('../api/mercado.js');
const { enlacesAutomaticos } = await import('../api/_inventario.js');
const { calcularExistencias, explicarDescuadre, paginasVisibles } = globalThis.ExistenciasCore;

const CLAVE = 'clave-de-prueba-del-script';
const USUARIOS = {
  coord:  { id: 'c', app_metadata: { rol: 'coordinador' } },
  bodega: { id: 'b', app_metadata: { rol: 'bodeguero' } }
};
const TIENDAS = [{ id: 1, nombre: 'Tienda Ñandú' }, { id: 2, nombre: 'Doble' }, { id: 3, nombre: 'DOBLE' }];
const FILA = { codigo: '007', nombre: 'Crema', cantidad: 4, lote: 'L1', vencimiento: '2027-05-10', ubicacion: 'A1' };

async function llamar(method, { body, token, clave, tablas = {}, rpc = {}, query = {}, api = handler } = {}) {
  const ll = instalarSimulacion(supabaseAdmin, { usuarios: USUARIOS, tablas: { configuracion: [], tiendas: TIENDAS, ...tablas },
    rpc: { inventario_comparar: () => ({ data: { inicial: false, descuadres: 2 }, error: null }), ...rpc } });
  const res = crearRespuesta();
  const headers = { ...(token && { authorization: `Bearer ${token}` }), ...(clave && { 'x-inventario-clave': clave }) };
  await api({ method, headers, query: { accion: 'inventario', ...query }, body }, res);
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

test('recibir: compara la lectura con la tienda del mismo nombre', async () => {
  const { res, ll } = await enviar({ tienda: ' TIENDA ñandu ', filas: [FILA, { nombre: 'Sin ID', cantidad: 0 }], filas_fuera: 2, aviso: 'ojo' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.descuadres, 2);
  assert.deepEqual(ll.rpc, [{ nombre: 'inventario_comparar', args: { p_tienda_id: 1, p_filas_fuera: 2, p_aviso: 'ojo', p_origen: 'programada', p_por: null,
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
    { rpc: { inventario_comparar: () => ({ data: null, error: { code: 'PGRST202' } }) } });
  assert.equal(res.statusCode, 500);
  assert.match(res.body.error, /inventario_tiendas\.sql/);
});

test('leer: exige sesión con tab-existencias (la clave del script no sirve)', async () => {
  assert.equal((await llamar('GET')).res.statusCode, 401);
  assert.equal((await llamar('GET', { clave: CLAVE })).res.statusCode, 401);
  assert.equal((await llamar('GET', { token: 'bodega' })).res.statusCode, 403);
  const { res } = await llamar('GET', { token: 'coord', tablas: {
    inventario_tiendas: [{ tienda_id: 1, leido_en: null, intento_en: 'x', error: 'e', aviso: null, filas_fuera: 0 }],
    inventario_productos: [{ tienda_id: 1, linea: 1, ...FILA, cantidad: '4' }],
    inventario_comparaciones: [{ id: 7, tienda_id: 1, fecha: '2027-01-09', descuadres: 1, salidas: '3' }, { id: 6, tienda_id: 1, fecha: '2027-01-08', descuadres: 0, salidas: '0' }],
    inventario_descuadres: [{ comparacion_id: 7, clave: '7', codigo: '007', nombre: 'Crema', tipo: 'diferencia', antes: '9', salidas: '3', plataforma: '6', drive: '4' }]
  }, rpc: { inventario_leer_salidas: () => ({ data: [[1, '7', '7', 'Crema', 3]], error: null }) } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.tiendas[0].nombre, 'Tienda Ñandú');
  assert.deepEqual(res.body.productos, [[1, '007', 'Crema', 4, 'L1', '2027-05-10', 'A1']]);
  assert.deepEqual(res.body.salidas, [[1, '7', '7', 'Crema', 3]]);
  assert.deepEqual([res.body.comparacion.fecha, res.body.comparacion.fechas, res.body.comparacion.comparaciones.map(c => c.id)], ['2027-01-09', ['2027-01-09', '2027-01-08'], [7]]);
  assert.deepEqual(res.body.comparacion.descuadres[0], { comparacion_id: 7, codigo: '007', nombre: 'Crema', tipo: 'diferencia', antes: 9, salidas: 3, plataforma: 6, drive: 4 });
  assert.equal((await llamar('GET', { token: 'coord', query: { fecha: 'x' } })).res.statusCode, 400);
});

// ── Comparar ahora: le pide la lectura al script publicado ──
async function comparar(body, { respuesta, token = 'coord', ...op } = {}) {
  const pedidos = [], real = globalThis.fetch;
  globalThis.fetch = async (url, o) => { pedidos.push({ url, ...JSON.parse(o.body) }); return { status: 200, json: async () => respuesta }; };
  try { return { ...(await llamar('POST', { query: { accion: 'comparar' }, body, token, ...op })), pedidos }; }
  finally { globalThis.fetch = real; }
}

test('comparar ahora: permiso, script sin publicar, lista y lectura de una tienda', async () => {
  delete process.env.INVENTARIO_SCRIPT_URL;
  assert.equal((await comparar({}, { token: null })).res.statusCode, 401);
  assert.equal((await comparar({}, { token: 'bodega' })).res.statusCode, 403);
  assert.equal((await comparar({})).res.statusCode, 503);
  process.env.INVENTARIO_SCRIPT_URL = 'https://script.google.com/macros/s/x/exec';
  try {
    const lista = await comparar({}, { respuesta: { ok: true, tiendas: ['Tienda Ñandú'] } });
    assert.deepEqual(lista.res.body, { tiendas: ['Tienda Ñandú'] });
    assert.deepEqual(lista.pedidos, [{ url: process.env.INVENTARIO_SCRIPT_URL, accion: 'tiendas', clave: CLAVE }]);

    const una = await comparar({ tienda: 'Tienda Ñandú' }, { respuesta: { ok: true, lectura: { tienda: 'x', filas: [FILA] } } });
    assert.equal(una.res.body.descuadres, 2);
    assert.deepEqual([una.ll.rpc[0].args.p_tienda_id, una.ll.rpc[0].args.p_origen], [1, 'manual']);
    assert.equal(una.ll.insert.filter(i => i.tabla === 'bitacora').length, 1);

    const mala = await comparar({ tienda: 'Tienda Ñandú' }, { respuesta: { ok: true, lectura: { tienda: 'x', error: 'sin acceso' } } });
    assert.equal(mala.res.body.fallo, 'sin acceso');
    assert.equal(mala.ll.rpc.length, 0);

    const clave = await comparar({ tienda: 'Tienda Ñandú' }, { respuesta: { ok: false, error: 'La clave no coincide' } });
    assert.deepEqual([clave.res.statusCode, clave.res.body.error], [502, 'La clave no coincide']);
    assert.equal(clave.ll.rpc.length, 0);
  } finally { delete process.env.INVENTARIO_SCRIPT_URL; }
});

test('enlazar: guarda la tienda escogida y exige el permiso', async () => {
  const enlazar = (body, token = 'coord') => llamar('POST', { query: { accion: 'enlazar' }, body, token });
  assert.equal((await enlazar({ inventario: 'X DS', tienda_id: 1 }, 'bodega')).res.statusCode, 403);
  assert.equal((await enlazar({ inventario: 'X DS', tienda_id: '1' })).res.statusCode, 400);
  assert.equal((await enlazar({ inventario: 'X DS', tienda_id: 99 })).res.statusCode, 404);
  for (const tienda_id of [1, null]) {
    const { res, ll } = await enlazar({ inventario: 'X DS', tienda_id });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(ll.update, [{ tabla: 'mercado_inventarios', fila: { tienda_id } }]);
  }
});

test('enlaces: por ID, luego por nombre igual; lo dudoso queda sin enlazar', () => {
  const tiendas = [{ id: 1, nombre: '1131 - Miia' }, { id: 2, nombre: 'Bogo' }, { id: 3, nombre: 'Steak and Beer' }, { id: 4, nombre: 'Par' }, { id: 5, nombre: 'PAR' }, { id: 6, nombre: '52 - Lanea' }];
  const inv = (...n) => n.map(nombre => ({ nombre, tienda_id: null }));
  const de = l => Object.fromEntries(enlacesAutomaticos(l, tiendas));
  assert.deepEqual(de(inv('1131 - MIIA OUTERWEAR DS', '1131 - MIIA', '900 - BOGO DS', 'Bogó', 'Par', '53 - Lanea', 'Otra')),
    { '1131 - MIIA OUTERWEAR DS': 1, '1131 - MIIA': 1, '900 - BOGO DS': 2, 'Bogó': 2 });
  // Effi tiene dos "Steak and Beer": sin el ID en la tienda no se sabe cuál es
  assert.deepEqual(de(inv('52048 - Steak and Beer', '58425 - Steak and Beer')), {});
  assert.deepEqual(de([{ nombre: '52048 - Steak and Beer', tienda_id: 3 }, ...inv('58425 - Steak and Beer')]), {});
});

// ── Avisos del mercado ──
test('mercado: avisa lo que no alcanza y dice qué no se revisó', async () => {
  const op = { api: mercado, query: { accion: 'existencias' }, body: { guias: [
    { inventario: 'Tienda Ñandú DS', guia: 'G1', id: '23', cantidad: 12 }, { inventario: 'Nadie', guia: 'G2', id: '1', cantidad: 1 }] } };
  const { res, ll } = await llamar('POST', { ...op, tablas: { inventario_tiendas: [{ tienda_id: 1, leido_en: 'x' }, { tienda_id: 2, leido_en: null }], mercado_inventarios: [] },
    rpc: { inventario_revisar: () => ({ data: [[1, '23', '023', 'BOGOCLOCK', 12, 5, true], [1, '5', '5', 'Gel', 2, 2, true], [1, '6', '6', 'Ya guardado', 0, 0, true], [1, '8', '8', 'De más', 0, -1, true]], error: null }) } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ll.rpc[0].args.p_filas, [{ guia: 'G1', tienda_id: 1, id: '23', cantidad: 12 }]);
  assert.deepEqual(res.body, { activo: true, tiendas: { 'Tienda Ñandú DS': 1 }, sin_datos: ['Nadie'],
    articulos: [[1, '23', '023', 'BOGOCLOCK', 12, 5, true], [1, '8', '8', 'De más', 0, -1, true]] });
  // Sin el SQL aplicado el mercado sigue igual
  assert.deepEqual((await llamar('POST', { ...op, tablas: { mercado_inventarios: { error: { code: '42703' } } } })).res.body, { activo: false });
  assert.equal((await llamar('POST', { ...op, body: {} })).res.statusCode, 400);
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

test('existencias: junta los lotes y resta lo que salió después de la comparación', () => {
  const { tiendas: [t], lista } = calcularExistencias({ ahora: AHORA, tiendas: [tienda(1)], productos: [
    [1, '07', 'Crema', 0, 'A', '2027-02-01', 'P1'], [1, '7', 'Crema', 10, 'B', '', 'P1'],
    [1, '8', 'Gel', 5, '', '', ''], [1, '9', 'Jabón', 2, '', '', ''], [1, '', 'Peine', 20, '', '', ''], [1, '', 'PEINE', 1, '', '', ''],
    [99, '1', 'De nadie', 5, '', '', '']
  ], salidas: [[1, '7', '7', 'CREMA', 4], [1, '9', '9', 'JABON', 2], [1, '55', '55', 'NO ESTÁ', 3], [99, '1', '1', 'x', 1]] });
  assert.deepEqual(lista.map(p => [p.codigo, p.drive, p.salio, p.quedan, p.nivel, p.lotes.length, p.enHoja]), [
    ['07', 10, 4, 6, 'bien', 2, true], ['8', 5, 0, 5, 'bajo', 0, true], ['9', 2, 2, 0, 'agotado', 0, true],
    ['', 21, 0, 21, 'bien', 0, true], ['55', 0, 3, -3, 'agotado', 0, false]]);
  assert.deepEqual(lista[0].ubicaciones, ['P1']);
  assert.equal(t.productos, 5);
});

test('descuadres: posible causa', () => {
  const c = (antes, salidas, drive, tipo = 'diferencia') => explicarDescuadre({ tipo, antes, salidas, plataforma: antes - salidas, drive });
  assert.match(c(10, 4, 10), /no han descontado/);
  assert.match(c(10, 4, 8), /descontaron menos/);
  assert.match(c(10, 4, 3), /descontaron más/);
  assert.match(c(10, 0, 30), /Entró mercancía/);
  assert.match(c(10, 0, 7), /sin un mercado/);
  assert.match(c(0, 0, 5, 'nuevo'), /nuevo en la hoja/);
  assert.match(c(5, 0, 0, 'retirado'), /Ya no está/);
});

test('páginas: muestra las cercanas y salta el resto', () => {
  assert.deepEqual(paginasVisibles(1, 1), [1]);
  assert.deepEqual(paginasVisibles(5, 10), [1, 0, 4, 5, 6, 0, 10]);
  assert.deepEqual(paginasVisibles(1, 4), [1, 2, 3, 4]);
});

test('existencias: estado de cada tienda', () => {
  const estados = Object.fromEntries(calcularExistencias({ ahora: AHORA, productos: [], tiendas: [
    tienda(1), tienda(2, { leido_en: '2027-01-09T11:59:00Z' }), tienda(3, { error: 'x' }), tienda(4, { leido_en: null }),
    tienda(5, { leido_en: '2027-01-09T12:00:00Z' })
  ] }).tiendas.map(t => [t.nombre, t.estado]));
  assert.deepEqual(estados, { T1: 'ok', T2: 'viejo', T3: 'error', T4: 'viejo', T5: 'ok' });
});
