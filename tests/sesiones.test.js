// Sesiones: /api/refresh, /api/auth, requireUser y el ID de producto.
// Sin red: globalThis.fetch simula Supabase Auth.
import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { prepararEntorno, crearRespuesta, instalarSimulacion } from './simulacion-supabase.js';

prepararEntorno();
const { supabaseAdmin } = await import('../api/_supabase.js');
const { default: refresh } = await import('../api/refresh.js');
const { default: productos } = await import('../api/productos.js');
const { requireUser } = await import('../api/_auth.js');

const fetchReal = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetchReal; mock.timers.reset(); });

let ip = 0;
const pedir = async (handler, body, { method = 'POST', desde = `10.0.0.${++ip}`, token } = {}) => {
  const res = crearRespuesta();
  await handler({ method, body, query: {}, headers: { 'x-forwarded-for': desde, ...(token && { authorization: `Bearer ${token}` }) } }, res);
  return res;
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sesionDe = quien => ({ access_token: `token-${quien}`, refresh_token: `nuevo-${quien}`, expires_at: 1, expires_in: 3600,
  token_type: 'bearer', user: { id: quien, email: `${quien}@prueba.test` } });

test('dos renovaciones a la vez: cada persona recibe su propia sesión', async () => {
  globalThis.fetch = async (_url, { body }) => {
    await new Promise(r => setTimeout(r, 20));
    return json(200, sesionDe(JSON.parse(body).refresh_token));
  };
  const [ana, beto] = await Promise.all([pedir(refresh, { refresh_token: 'ana' }), pedir(refresh, { refresh_token: 'beto' })]);
  assert.equal(ana.body.token, 'token-ana');
  assert.equal(beto.body.token, 'token-beto');
  assert.equal(beto.body.refresh_token, 'nuevo-beto');
});

test('refresh: solo un token rechazado da 401; Auth caído, limitando o sin red, no', async () => {
  const casos = [
    [() => json(400, { error_code: 'refresh_token_not_found' }), 401],
    [() => json(403, { error_code: 'user_banned' }), 401],
    [() => json(500, {}), 503],
    [() => new Response('<html>', { status: 502 }), 503],
    [() => json(200, {}), 503],
    [() => json(429, { error_code: 'over_request_rate_limit' }), 429],
    [() => { throw new TypeError('fetch failed'); }, 503],
  ];
  for (const [responder, esperado] of casos) {
    globalThis.fetch = async () => responder();
    assert.equal((await pedir(refresh, { refresh_token: 'x' })).statusCode, esperado);
  }
});

test('refresh: cuerpo ausente o JSON inválido da 400', async () => {
  assert.equal((await pedir(refresh, undefined)).statusCode, 400);
  assert.equal((await pedir(refresh, { refresh_token: { a: 1 } })).statusCode, 400);
  const res = crearRespuesta();
  await refresh({ method: 'POST', headers: { 'x-forwarded-for': '10.9.9.9' }, get body() { throw new Error('Invalid JSON'); } }, res);
  assert.equal(res.statusCode, 400);
});

test('refresh: 11 personas con la misma IP renuevan; la misma sesión se limita a 10', async () => {
  globalThis.fetch = async (_url, { body }) => json(200, sesionDe(JSON.parse(body).refresh_token));
  for (let i = 0; i < 11; i++) {
    assert.equal((await pedir(refresh, { refresh_token: `p${i}` }, { desde: '10.1.1.1' })).statusCode, 200);
  }
  const estados = [];
  for (let i = 0; i < 11; i++) estados.push((await pedir(refresh, { refresh_token: 'una' }, { desde: '10.1.1.1' })).statusCode);
  assert.deepEqual(estados, [...Array(10).fill(200), 429]);
});

test('login: el servidor no renueva por su cuenta la sesión de quien entró', async () => {
  instalarSimulacion(supabaseAdmin);
  // Módulo nuevo con el reloj ya simulado: un cliente global arrancaría su
  // renovación automática al importarse
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { default: auth } = await import('../api/auth.js?reloj');
  const llamadas = [];
  globalThis.fetch = async url => { llamadas.push(String(url)); return json(200, sesionDe('ana')); };
  assert.equal((await pedir(auth, { email: 'ana@prueba.test', password: 'x' })).statusCode, 200);
  for (let i = 0; i < 4; i++) {
    mock.timers.tick(30000);
    for (let j = 0; j < 5; j++) await new Promise(r => setImmediate(r));
  }
  assert.equal(llamadas.filter(u => u.includes('grant_type=refresh_token')).length, 0);
});

test('requireUser: Auth caído da 503 o 429, y solo un token inválido da 401', async () => {
  instalarSimulacion(supabaseAdmin);
  for (const [error, esperado] of [
    [{ name: 'AuthRetryableFetchError', status: 0 }, 503],
    [{ name: 'AuthApiError', status: 500 }, 503],
    [{ name: 'AuthApiError', status: 429 }, 429],
    [{ name: 'AuthApiError', status: 403, code: 'bad_jwt' }, 401],
  ]) {
    supabaseAdmin.auth.getUser = async () => ({ data: { user: null }, error });
    const res = crearRespuesta();
    assert.equal(await requireUser({ headers: { authorization: 'Bearer t' } }, res), null);
    assert.equal(res.statusCode, esperado);
  }
});

test('productos: rechaza IDs que puedan ejecutar código y acepta los normales', async () => {
  const llamadas = instalarSimulacion(supabaseAdmin, { usuarios: { t: { id: 'u', app_metadata: { rol: 'administrador' } } } });
  const crear = codigo => pedir(productos, { tienda_id: 1, codigo, nombre: 'N' }, { token: 't' });
  for (const malo of ["x\\');alert(1);//", "a'b", 'a"b', '<b>', '`', '   ', 12, 'x'.repeat(61)]) {
    assert.equal((await crear(malo)).statusCode, 400, String(malo));
    assert.equal((await pedir(productos, { id: 1, codigo: malo }, { method: 'PATCH', token: 't' })).statusCode, 400, String(malo));
  }
  assert.equal(llamadas.insert.filter(i => i.tabla === 'productos').length, 0);
  for (const bueno of ['4829', 'A-12B', 'ÑANDÚ 3/4', 'KIT (2)']) assert.equal((await crear(bueno)).statusCode, 201, bueno);
});
