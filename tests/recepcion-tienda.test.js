// Corregir la tienda de una recepción (POST /api/conteos?accion=recepcion_tienda). Sin red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepararEntorno, crearRespuesta, instalarSimulacion } from './simulacion-supabase.js';

prepararEntorno();
const { supabaseAdmin } = await import('../api/_supabase.js');
const { default: handler } = await import('../api/conteos.js');

const usuarios = {
  tok_admin: { id: 'u1', email: 'admin@prueba.test', app_metadata: { rol: 'administrador' }, user_metadata: { nombre: 'Ana Admin' } },
  tok_bodega: { id: 'u2', email: 'bodega@prueba.test', app_metadata: { rol: 'bodeguero' }, user_metadata: {} },
};
const recepcion = { id: 32, tienda_id: 1, tienda_nombre: 'TIENDA NORTE', cajas: 5, recibido_por: 'Persona Uno',
  creado_en: '2026-12-23T20:06:00Z', finalizado_en: '2026-12-24T15:00:00Z', foto_path: 'recepciones/x.jpg' };

async function llamar(body, token = 'tok_admin') {
  const ll = instalarSimulacion(supabaseAdmin, { usuarios, tablas: { configuracion: [], recepciones: [recepcion],
    tiendas: [{ id: 1, nombre: 'TIENDA NORTE' }, { id: 2, nombre: 'TIENDA SUR' }] } });
  const res = crearRespuesta();
  await handler({ method: 'POST', query: { accion: 'recepcion_tienda' }, body, headers: token ? { authorization: `Bearer ${token}` } : {} }, res);
  return { res, ll };
}

test('cambia solo la tienda, con el nombre de la base, y lo anota en la bitácora', async () => {
  const { res, ll } = await llamar({ id: 32, tienda_id: 2, tienda_nombre: 'falso' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ll.update.find(u => u.tabla === 'recepciones').fila, { tienda_id: 2, tienda_nombre: 'TIENDA SUR' });
  assert.ok(!('foto_path' in res.body.recepcion));
  const log = ll.insert.find(i => i.tabla === 'bitacora').fila;
  assert.equal(log.accion, 'recepcion_tienda');
  assert.match(log.detalle, /TIENDA NORTE.*TIENDA SUR/);
});

test('rechaza tienda inválida, inexistente o la misma, recepción inexistente y sin permiso', async () => {
  for (const [body, token, codigo] of [
    [{ id: 32 }, 'tok_admin', 400], [{ id: 32, tienda_id: 99 }, 'tok_admin', 400], [{ id: 32, tienda_id: 1 }, 'tok_admin', 400],
    [{ id: 7, tienda_id: 2 }, 'tok_admin', 404], [{ id: 32, tienda_id: 2 }, 'tok_bodega', 403], [{ id: 32, tienda_id: 2 }, null, 401],
  ]) {
    const { res, ll } = await llamar(body, token);
    assert.equal(res.statusCode, codigo, JSON.stringify(body));
    assert.ok(!ll.update.length);
  }
});
