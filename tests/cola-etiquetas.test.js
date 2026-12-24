// Pruebas de la cola de etiquetas (la "campanita") en api/conteos.js.
// Sin red: el cliente de Supabase se reemplaza con tests/simulacion-supabase.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepararEntorno, crearRespuesta, instalarSimulacion } from './simulacion-supabase.js';

prepararEntorno();
const { supabaseAdmin } = await import('../api/_supabase.js');
const { default: handler } = await import('../api/conteos.js');

const hace = min => new Date(Date.now() - min * 60000).toISOString();
const PERSONAS = [{ clave: 'conteos_personas', valor: JSON.stringify(['Persona Uno', 'Persona Dos']) }];
const TIENDAS = [{ id: 1, nombre: 'TIENDA PRUEBA NORTE' }];
const PRODUCTOS = [
  { tienda_id: 1, codigo: '4829', nombre: 'AUDIFONOS BLUETOOTH PRO X2' },
  { tienda_id: 1, codigo: '3104', nombre: 'CAFETERA ESPRESSO 15 BAR' },
];
const USUARIOS = {
  tok_bodega: { id: 'u2', email: 'bodega@prueba.test', app_metadata: { rol: 'bodeguero' }, user_metadata: { nombre: 'Beto Bodega' } },
};

function simular({ exigir = 'false', cola = [], conteos = [] } = {}) {
  return instalarSimulacion(supabaseAdmin, { usuarios: USUARIOS, tablas: {
    configuracion: [...PERSONAS, { clave: 'exigir_dispositivo', valor: exigir }],
    tiendas: TIENDAS, productos: PRODUCTOS, etiquetas_cola: cola, conteos,
  } });
}

async function llamar(method, accion, { body, headers = {} } = {}) {
  const res = crearRespuesta();
  await handler({ method, query: { accion }, body, headers }, res);
  return res;
}

test('GET cola junta la cola y los conteos sin imprimir, del más viejo al más nuevo', async () => {
  simular({
    cola: [{ id: 5, tienda_id: 1, tienda_nombre: 'TIENDA PRUEBA NORTE', producto_codigo: '4829',
      producto_nombre: 'AUDIFONOS', copias: 3, pedido_por: 'Persona Uno', pedido_en: hace(5), impreso_en: null }],
    conteos: [{ id: 9, tienda_id: 1, tienda_nombre: 'TIENDA PRUEBA NORTE', producto_codigo: '3104', producto_nombre: 'CAFETERA',
      lote: 'L1', vencimiento: null, mesa: 2, imprimir: true, contado_por: 'Persona Dos', imprimir_solicitado_en: hace(20) }],
  });
  const res = await llamar('GET', 'cola');
  assert.equal(res.statusCode, 200);
  const p = res.body.pendientes;
  assert.deepEqual(p.map(x => [x.tipo, x.id]), [['conteo', 9], ['cola', 5]]);
  assert.equal(p[0].pedido_por, 'Persona Dos');
  assert.equal(p[0].copias, 1);
  assert.equal(p[0].lote, 'L1');
  assert.ok(res.body.ahora);
});

test('con "exigir dispositivo" y sin credencial ni sesión → 403', async () => {
  simular({ exigir: 'true' });
  const res = await llamar('GET', 'cola');
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.codigo, 'dispositivo_no_vinculado');
});

test('una sesión con la pestaña Impresión (la estación) no necesita dispositivo', async () => {
  simular({ exigir: 'true' });
  const res = await llamar('GET', 'cola', { headers: { authorization: 'Bearer tok_bodega' } });
  assert.equal(res.statusCode, 200);
});

test('POST cola exige una persona de la lista', async () => {
  simular();
  const res = await llamar('POST', 'cola', { body: { quien: 'Alguien Más', tienda_id: 1, items: [{ producto_codigo: '4829', copias: 1 }] } });
  assert.equal(res.statusCode, 400);
});

test('POST cola rechaza productos que no son de la tienda y copias inválidas', async () => {
  simular();
  let res = await llamar('POST', 'cola', { body: { quien: 'Persona Uno', tienda_id: 1, items: [{ producto_codigo: '9999', copias: 1 }] } });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /9999/);
  res = await llamar('POST', 'cola', { body: { quien: 'Persona Uno', tienda_id: 1, items: [{ producto_codigo: '4829', copias: 0 }] } });
  assert.equal(res.statusCode, 400);
  res = await llamar('POST', 'cola', { body: { quien: 'Persona Uno', tienda_id: 1, items: [] } });
  assert.equal(res.statusCode, 400);
});

test('POST cola guarda los nombres de la base, no los del navegador, y limpia lo vencido', async () => {
  const ll = simular();
  const res = await llamar('POST', 'cola', { body: { quien: 'persona uno', tienda_id: 1,
    items: [{ producto_codigo: '4829', copias: 2, producto_nombre: '<b>falso</b>' }, { producto_codigo: '3104', copias: 1 }] } });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, { productos: 2, etiquetas: 3, sumadas: 0 });
  const ins = ll.insert.find(i => i.tabla === 'etiquetas_cola');
  assert.deepEqual(ins.fila.map(f => [f.producto_codigo, f.producto_nombre, f.copias, f.pedido_por, f.tienda_nombre]), [
    ['4829', 'AUDIFONOS BLUETOOTH PRO X2', 2, 'Persona Uno', 'TIENDA PRUEBA NORTE'],
    ['3104', 'CAFETERA ESPRESSO 15 BAR', 1, 'Persona Uno', 'TIENDA PRUEBA NORTE'],
  ]);
});

test('POST cola suma copias a un producto que ya está pendiente', async () => {
  const ll = simular({ cola: [{ id: 7, tienda_id: 1, producto_codigo: '4829', copias: 2, impreso_en: null, pedido_en: hace(10) }] });
  const res = await llamar('POST', 'cola', { body: { quien: 'Persona Dos', tienda_id: 1, items: [{ producto_codigo: '4829', copias: 3 }] } });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.sumadas, 1);
  assert.ok(!ll.insert.some(i => i.tabla === 'etiquetas_cola'), 'no duplica la fila');
  const upd = ll.update.find(u => u.tabla === 'etiquetas_cola');
  assert.equal(upd.fila.copias, 5);
  assert.equal(upd.fila.pedido_por, 'Persona Dos');
});

test('POST cola con Numeración guarda el formato y no se suma a la estándar pendiente', async () => {
  const pendiente = { id: 7, tienda_id: 1, producto_codigo: '4829', copias: 2, impreso_en: null, pedido_en: hace(10) };
  const envio = formato => ({ body: { quien: 'Persona Uno', tienda_id: 1, formato, items: [{ producto_codigo: '4829', copias: 1 }] } });
  let ll = simular({ cola: [pendiente] });   // fila sin formato = estándar
  let res = await llamar('POST', 'cola', envio('numeracion'));
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.sumadas, 0);
  assert.equal(ll.insert.find(i => i.tabla === 'etiquetas_cola').fila[0].formato, 'numeracion');

  ll = simular({ cola: [{ ...pendiente, formato: 'numeracion' }] });
  res = await llamar('POST', 'cola', envio('numeracion'));
  assert.equal(res.body.sumadas, 1);

  // La estándar no manda la columna: funciona aunque falte re-ejecutar el .sql
  ll = simular({ cola: [{ ...pendiente, formato: 'numeracion' }] });
  res = await llamar('POST', 'cola', envio(undefined));
  assert.equal(res.body.sumadas, 0);
  assert.ok(!('formato' in ll.insert.find(i => i.tabla === 'etiquetas_cola').fila[0]));

  simular();
  res = await llamar('POST', 'cola', envio('otro'));
  assert.equal(res.statusCode, 400);
});

test('con sesión, quien pide es el usuario de la sesión', async () => {
  const ll = simular();
  const res = await llamar('POST', 'cola', { headers: { authorization: 'Bearer tok_bodega' },
    body: { tienda_id: 1, items: [{ producto_codigo: '3104', copias: 1 }] } });
  assert.equal(res.statusCode, 201);
  assert.equal(ll.insert.find(i => i.tabla === 'etiquetas_cola').fila[0].pedido_por, 'Beto Bodega');
});

test('cola_impreso marca la fila de la cola o el conteo, según el tipo', async () => {
  let ll = simular();
  let res = await llamar('POST', 'cola_impreso', { body: { tipo: 'cola', id: 5, quien: 'Persona Uno' } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.reclamado, true);
  assert.equal(ll.update[0].tabla, 'etiquetas_cola');
  assert.equal(ll.update[0].fila.impreso_por, 'Persona Uno');

  ll = simular();
  res = await llamar('POST', 'cola_impreso', { body: { tipo: 'conteo', id: 9 } });
  assert.equal(res.body.reclamado, true);
  assert.equal(ll.update[0].tabla, 'conteos');
  assert.ok(ll.update[0].fila.impreso_en);

  res = await llamar('POST', 'cola_impreso', { body: { tipo: 'otro', id: 9 } });
  assert.equal(res.statusCode, 400);
});

test('DELETE cola quita una etiqueta pendiente', async () => {
  simular({ cola: [{ id: 5, impreso_en: null }] });
  const res = await llamar('DELETE', 'cola', { body: { id: 5 } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.quitada, true);
});
