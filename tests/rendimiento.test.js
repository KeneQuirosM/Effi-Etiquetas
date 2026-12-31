// API de los cambios de rendimiento: logos aparte de la configuración y cola de
// etiquetas dentro de por_imprimir. Sin red (tests/simulacion-supabase.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepararEntorno, crearRespuesta, instalarSimulacion } from './simulacion-supabase.js';

prepararEntorno();
const { supabaseAdmin } = await import('../api/_supabase.js');
const { default: config } = await import('../api/config.js');
const { default: conteos } = await import('../api/conteos.js');

const FILAS = [
  { clave: 'sf_logo', valor: 'data:image/png;base64,AAAA' },
  { clave: 'effi_rotulo_logo_v1', valor: 'data:image/png;base64,BBBB' },
  { clave: 'mostrar_ubicacion', valor: 'true' },
];
// La simulación común ignora .in() y .not(): aquí hacen falta de verdad
function simularConfig(filas = FILAS) {
  supabaseAdmin.from = tabla => {
    assert.equal(tabla, 'configuracion');
    let r = filas;
    const q = {
      select: () => q,
      in: (c, v) => { r = r.filter(f => v.includes(f[c])); return q; },
      not: (c, op, v) => { assert.equal(op, 'in'); const l = v.slice(1, -1).split(','); r = r.filter(f => !l.includes(f[c])); return q; },
      then: (ok, err) => Promise.resolve({ data: r, error: null }).then(ok, err),
    };
    return q;
  };
}
async function pedir(handler, query, headers = {}) {
  const res = crearRespuesta();
  await handler({ method: 'GET', query, headers }, res);
  return res;
}

test('config: sin parámetros sigue trayendo todo (StockForge y páginas ya abiertas)', async () => {
  simularConfig();
  const r = await pedir(config, {});
  assert.deepEqual(Object.keys(r.body), ['sf_logo', 'effi_rotulo_logo_v1', 'mostrar_ubicacion']);
});

test('config: sin_logos no trae ningún logo y accion=logos trae solo los logos', async () => {
  simularConfig();
  assert.deepEqual((await pedir(config, { sin_logos: '1' })).body, { mostrar_ubicacion: 'true' });
  assert.deepEqual(Object.keys((await pedir(config, { accion: 'logos' })).body), ['sf_logo', 'effi_rotulo_logo_v1']);
});

test('config: los logos sin cambios responden 304 y al cambiar vuelven completos', async () => {
  simularConfig();
  const etag = (await pedir(config, { accion: 'logos' })).headers.ETag;
  for (const previa of [etag, `W/${etag}`]) {
    const r = await pedir(config, { accion: 'logos' }, { 'if-none-match': previa });
    assert.equal(r.statusCode, 304);
    assert.equal(r.body, undefined);
  }
  simularConfig([{ clave: 'sf_logo', valor: 'otro' }]);
  const r = await pedir(config, { accion: 'logos' }, { 'if-none-match': etag });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.sf_logo, 'otro');
});

const ahora = new Date().toISOString();
const USUARIOS = { tok: { id: 'u1', email: 'a@prueba.test', app_metadata: { rol: 'administrador' }, user_metadata: {} } };
const COLA = [{ id: 5, producto_codigo: '4829', copias: 3, pedido_en: ahora, impreso_en: null }];
const auth = { authorization: 'Bearer tok' };

test('por_imprimir: la cola solo viene con con_cola', async () => {
  instalarSimulacion(supabaseAdmin, { usuarios: USUARIOS, tablas: { conteos: [], etiquetas_cola: COLA, configuracion: [] } });
  const sin = await pedir(conteos, { accion: 'por_imprimir', despues_de: '0', desde: ahora }, auth);
  assert.equal(sin.body.cola, undefined);
  const con = await pedir(conteos, { accion: 'por_imprimir', despues_de: '0', desde: ahora, con_cola: '1' }, auth);
  assert.equal(con.statusCode, 200);
  const cola = await pedir(conteos, { accion: 'cola' }, auth);
  assert.deepEqual(con.body.cola.pendientes, cola.body.pendientes);
  assert.equal(con.body.cola.pendientes[0].id, 5);
});

test('por_imprimir: si la cola falla, los conteos salen igual', async () => {
  instalarSimulacion(supabaseAdmin, { usuarios: USUARIOS, tablas: {
    conteos: [{ id: 9, imprimir: true, producto_codigo: '1', foto_path: 'x' }], configuracion: [],
    etiquetas_cola: { error: { message: 'relation "etiquetas_cola" does not exist' } } } });
  const r = await pedir(conteos, { accion: 'por_imprimir', despues_de: '0', con_cola: '1' }, auth);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.conteos.length, 1);
  assert.match(r.body.cola.error, /etiquetas_cola\.sql/);
});
