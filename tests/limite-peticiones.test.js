// Límite de peticiones: cada acción lleva su propio contador por IP, así la
// bodega (una sola IP) no se queda sin cupo para guardar por marcar alistado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rateLimit } from '../api/_rateLimit.js';
import { crearRespuesta } from './simulacion-supabase.js';

const pedir = (ip, max, clave) => {
  const res = crearRespuesta();
  return { ok: rateLimit({ headers: { 'x-forwarded-for': ip } }, res, { max, windowMs: 60000, clave }), res };
};

test('una acción frecuente no gasta el cupo de otra', () => {
  for (let i = 0; i < 100; i++) assert.equal(pedir('10.0.0.1', 600, 'mercado-alistar').ok, true);
  assert.equal(pedir('10.0.0.1', 60, 'mercado-corte').ok, true);
});

test('el tope de cada acción sigue valiendo, por IP', () => {
  for (let i = 0; i < 20; i++) assert.equal(pedir('10.0.0.2', 20, 'conteo').ok, true);
  const { ok, res } = pedir('10.0.0.2', 20, 'conteo');
  assert.equal(ok, false);
  assert.equal(res.statusCode, 429);
  assert.ok(Number(res.headers['Retry-After']) > 0);
  assert.equal(pedir('10.0.0.3', 20, 'conteo').ok, true);
});
