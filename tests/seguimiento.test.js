// Pestañas "Hoy" y "Vencimientos": cálculo del navegador y permisos de la API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../public/shared/horario-laboral.js';
import '../public/panel-vencimientos.js';
import '../public/panel-hoy.js';
import { prepararEntorno, crearRespuesta, instalarSimulacion } from './simulacion-supabase.js';

prepararEntorno();
delete process.env.SHEETS_WEBHOOK_URL;
const { supabaseAdmin } = await import('../api/_supabase.js');
const { default: handler } = await import('../api/conteos.js');
const { agruparVencimientos, vcFaltan } = globalThis.VencimientosCore;
const { revisarCierres } = globalThis.HoyCore;
const HL = globalThis.HorarioLaboral;

const conteo = (extra = {}) => ({ id: 1, tienda_id: 1, tienda_nombre: 'NORTE', producto_codigo: '10', producto_nombre: 'Crema',
  lote: 'A1', vencimiento: '2026-12-20', cantidad: 5, fecha: '2026-12-01', ...extra });

test('vencimientos: tramos en sus bordes', () => {
  const hoy = '2026-12-01';
  const tramo = f => agruparVencimientos([conteo({ vencimiento: f })], hoy)[0]?.tramo;
  assert.equal(tramo('2026-11-30'), 'vencido');
  assert.equal(tramo('2026-12-01'), '30');
  assert.equal(tramo('2026-12-31'), '30');
  assert.equal(tramo('2027-01-01'), '60');
  assert.equal(tramo('2027-01-30'), '60');
  assert.equal(tramo('2027-01-31'), '90');
  assert.equal(tramo('2027-03-01'), '90');
  assert.equal(tramo('2027-03-02'), undefined);
  assert.equal(vcFaltan(0), 'Vence hoy');
  assert.equal(vcFaltan(-1), 'Venció hace 1 día');
});

test('vencimientos: suma el mismo lote y separa lote, fecha y tienda', () => {
  const lotes = agruparVencimientos([
    conteo(), conteo({ id: 2, lote: ' a1 ', cantidad: 7, fecha: '2026-12-03' }),
    conteo({ id: 3, lote: 'B2' }), conteo({ id: 4, vencimiento: '2026-12-21' }), conteo({ id: 5, tienda_id: 2, tienda_nombre: 'SUR' })
  ], '2026-12-01');
  assert.equal(lotes.length, 4);
  const a1 = lotes.find(l => l.conteos === 2);
  assert.deepEqual([a1.unidades, a1.contado], [12, '2026-12-03']);
});

const cierre = (fecha, bodega = 'Central') => ({ fecha, bodega, responsable: 'Ana', cumplidos: 26, total: 26 });
const cr = s => Date.parse(`${s}:00-06:00`);

test('cierres: el lunes revisa el sábado y no el domingo', () => {
  const r = revisarCierres([cierre('2026-12-04'), cierre('2026-12-03')], '2026-12-07', cr('2026-12-07T09:00'), HL);
  assert.equal(r.anterior, '2026-12-05');
  assert.equal(r.bodegas[0].faltaAnterior, true);
  assert.equal(r.yaCerro, false);
});

test('cierres: el de hoy solo falta después de la hora de salida', () => {
  const lista = [cierre('2026-12-01'), cierre('2026-11-30')];
  assert.equal(revisarCierres(lista, '2026-12-02', cr('2026-12-02T16:59'), HL).yaCerro, false);
  const r = revisarCierres(lista, '2026-12-02', cr('2026-12-02T17:00'), HL);
  assert.equal(r.yaCerro, true);
  assert.deepEqual([r.bodegas[0].faltaAnterior, r.bodegas[0].hoy], [false, null]);
});

test('cierres: salta feriados e ignora un nombre de bodega mal escrito una vez', () => {
  HL.setFeriados(['2026-12-01']);
  try {
    const r = revisarCierres([cierre('2026-11-30'), cierre('2026-11-28', ' central '), cierre('2026-11-27', 'Cental')], '2026-12-02', cr('2026-12-02T10:00'), HL);
    assert.equal(r.anterior, '2026-11-30');
    assert.equal(r.bodegas.length, 1);
    assert.equal(r.bodegas[0].faltaAnterior, false);
  } finally { HL.setFeriados([]); }
});

// ── API ──
const USUARIOS = {
  admin:  { id: 'a', app_metadata: { rol: 'administrador' } },
  coord:  { id: 'c', app_metadata: { rol: 'coordinador' } },
  bodega: { id: 'b', app_metadata: { rol: 'bodeguero' } }
};
async function get(token, accion, tablas = {}, rpc = {}) {
  const ll = instalarSimulacion(supabaseAdmin, { usuarios: USUARIOS, tablas: { configuracion: [], ...tablas }, rpc: { mercado_historial: () => ({ data: [], error: null }), ...rpc } });
  const res = crearRespuesta();
  await handler({ method: 'GET', headers: token ? { authorization: `Bearer ${token}` } : {}, query: { accion } }, res);
  return { res, ll };
}

test('hoy: exige sesión y el permiso tab-hoy', async () => {
  assert.equal((await get(null, 'hoy')).res.statusCode, 401);
  assert.equal((await get('bodega', 'hoy')).res.statusCode, 403);
  assert.equal((await get('coord', 'hoy')).res.statusCode, 200);
});

test('hoy: solo consulta los bloques que el perfil puede ver', async () => {
  const configuracion = [{ clave: 'permisos_roles', valor: JSON.stringify({ coordinador: { 'tab-recepciones': false, 'tab-cierres': false } }) }];
  const { res, ll } = await get('coord', 'hoy', { configuracion });
  assert.equal(res.statusCode, 200);
  assert.equal('recepciones' in res.body, false);
  assert.equal('cierres' in res.body, false);
  assert.equal(ll.from.includes('recepciones') || ll.from.includes('cierres_bodega'), false);
  assert.ok('etiquetas' in res.body && 'vencimientos' in res.body);
});

test('hoy: un bloque que falla no tumba los demás', async () => {
  const { res } = await get('admin', 'hoy', { recepciones: { error: { message: 'no existe' } }, etiquetas_cola: [{ copias: 3 }, { copias: 2 }] });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.recepciones, { error: true });
  assert.deepEqual(res.body.etiquetas, { cola: 5, conteos: 0 });
  assert.deepEqual(res.body.sheets, { habilitado: false, pendientes: 0 });
});

test('vencimientos: con sesión de Conteos (bodeguero sí); sin sesión no', async () => {
  assert.equal((await get(null, 'vencimientos')).res.statusCode, 401);
  const { res } = await get('bodega', 'vencimientos', { conteos: [conteo()] });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.conteos.length, 1);
  assert.match(res.body.hoy, /^\d{4}-\d{2}-\d{2}$/);
});
