// Lectura de prueba del inventario de una tienda (google/inventario-prueba.gs).
// El script corre en Google; aquí se carga con un SpreadsheetApp simulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const CODIGO = readFileSync(new URL('../google/inventario-prueba.gs', import.meta.url), 'utf8');
const ID_TIENDA = 'hoja-de-la-tienda-0123456789';

class Hoja {
  constructor(nombre, celdas = [], { gid = 0, oculta = false, soloLectura = false } = {}) {
    Object.assign(this, { nombre, celdas, gid, oculta, soloLectura });
  }
  getName() { return this.nombre; }
  getSheetId() { return this.gid; }
  isSheetHidden() { return this.oculta; }
  getLastRow() { return this.celdas.length; }
  getDataRange() {
    return {
      getValues: () => this.celdas.map(f => f.map(c => c?.v ?? c)),
      getDisplayValues: () => this.celdas.map(f => f.map(c => String(c?.t ?? c)))
    };
  }
  escribir() { if (this.soloLectura) throw new Error('Se intentó escribir en la hoja de la tienda'); }
  clear() { this.escribir(); this.celdas = []; }
  setFrozenRows() { this.escribir(); }
  autoResizeColumns() { this.escribir(); }
  getRange(fila, col, filas, cols) {
    this.escribir();
    const r = {
      setValues: v => {
        assert.equal(v.length, filas);
        v.forEach((f, i) => { assert.equal(f.length, cols); this.celdas[fila - 1 + i] = f; });
        return r;
      }
    };
    for (const m of ['setFontWeight', 'setFontColor', 'setBackground', 'setNumberFormat']) r[m] = () => r;
    return r;
  }
}

class Libro {
  constructor(id, hojas) { this.id = id; this.hojas = hojas; }
  getId() { return this.id; }
  getName() { return 'Inventario tienda'; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id; }
  getSpreadsheetTimeZone() { return 'America/Costa_Rica'; }
  getSheets() { return [...this.hojas]; }
  getSheetByName(n) { return this.hojas.find(h => h.nombre === n) || null; }
  insertSheet(n) { const h = new Hoja(n); this.hojas.push(h); return h; }
  deleteSheet(h) { this.hojas = this.hojas.filter(x => x !== h); }
}

function preparar(hojas, config = {}, tiendas) {
  const libros = new Map([[ID_TIENDA, new Libro(ID_TIENDA, hojas)]]);
  const props = new Map(), registro = [], pedidos = [];
  const ctx = vm.createContext({
    SpreadsheetApp: {
      openById: id => { if (!libros.has(id)) throw new Error('No existe'); return libros.get(id); },
      create: () => { const l = new Libro('resultado', [new Hoja('Hoja 1')]); libros.set(l.id, l); return l; }
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props.get(k) ?? null, setProperty: (k, v) => props.set(k, v) }) },
    Utilities: { formatDate: d => d.toISOString().slice(0, 10).split('-').reverse().join('/') },
    Logger: { log: t => registro.push(t) },
    UrlFetchApp: {
      fetch: url => { pedidos.push(url); return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ tiendas }) }; }
    }
  });
  vm.runInContext(CODIGO, ctx);
  ctx.nuevo = { ENLACE: `https://docs.google.com/spreadsheets/d/${ID_TIENDA}/edit#gid=0`, TIENDA: 'Tienda Uno', ...config };
  vm.runInContext('Object.assign(CONFIG, nuevo)', ctx);
  return {
    probar: () => vm.runInContext('probar()', ctx),
    tabla: n => libros.get('resultado').getSheetByName(n).celdas,
    dato: n => libros.get('resultado').getSheetByName('Resumen').celdas.find(f => f[0] === n)?.[1],
    libros, registro, pedidos
  };
}

const num = n => ({ v: n, t: String(n) });
const tienda = (filas, op) => new Hoja('Inventario', filas, { soloLectura: true, ...op });

test('lee la hoja con título arriba, separa lo dudoso y no escribe en la tienda', () => {
  const p = preparar([tienda([
    ['INVENTARIO TIENDA UNO', '', '', '', '', ''],
    ['', '', '', '', '', ''],
    ['Código', 'Producto', 'Stock mínimo', 'Entradas', 'Stock actual', 'Fecha de vencimiento'],
    [{ v: 7, t: '007' }, 'Crema', num(5), num(100), num(40), { v: new Date('2027-05-10T12:00:00Z'), t: '5/10/27' }],
    ['12', 'Jabón', num(5), num(10), num(8), 'mayo 2027'],
    ['', 'Sin código', num(5), num(1), num(3), ''],
    ['13', 'Texto', num(5), num(1), '1.250', ''],
    ['14', 'Roto', num(5), num(1), '#N/A', ''],
    ['15', 'Vacío', num(5), num(1), '', ''],
    ['', '', '', '', num(0), ''],
    ['', 'TOTAL', '', '', num(51), '']
  ])]);
  p.probar();
  assert.deepEqual([...p.tabla('Inventario')].slice(1).map(f => [...f]), [
    [4, '007', 'Crema', 40, '', '10/05/2027', '', ''],
    [5, '12', 'Jabón', 8, '', 'mayo 2027', '', '']
  ]);
  assert.equal(p.dato('Unidades en total'), 48);
  assert.equal(p.dato('Columna de Cantidad'), 'E (Stock actual)');
  assert.equal(p.dato('Filas que no se pudieron usar'), 4);
  assert.equal(p.dato('Filas de total ignoradas'), 1);
  assert.deepEqual([...p.tabla('Revisar')].slice(1).map(f => [f[0], f[5]]), [[5, 'Sí'], [6, 'No'], [7, 'No'], [8, 'No'], [9, 'No']]);
  assert.equal(p.libros.get('resultado').getSheetByName('Hoja 1'), null);
});

test('avisa si hay más de una columna posible y respeta la indicada a mano', () => {
  const filas = [['ID', 'Nombre', 'Cantidad', 'Saldo'], ['1', 'A', num(10), num(4)]];
  const auto = preparar([tienda(filas)]);
  auto.probar();
  assert.equal(auto.dato('Unidades en total'), 4);
  assert.match(auto.dato('Revisa la columna de Cantidad'), /C \(Cantidad\)/);

  for (const cantidad of ['C', 'cantidad']) {
    const mano = preparar([tienda(filas)], { COLUMNAS: { cantidad } });
    mano.probar();
    assert.equal(mano.dato('Unidades en total'), 10);
  }
});

test('usa la pestaña del enlace y repetir la prueba reemplaza el resultado', () => {
  const otra = new Hoja('Otra', [['ID', 'Stock'], ['9', num(1)]], { gid: 0, soloLectura: true });
  const buena = tienda([['ID', 'Stock'], ['1', num(2)], ['01', num(3)]], { gid: 55 });
  const p = preparar([otra, buena], { ENLACE: `https://docs.google.com/spreadsheets/d/${ID_TIENDA}/edit?gid=55#gid=55` });
  p.probar();
  p.probar();
  assert.equal(p.tabla('Inventario').length, 3);
  assert.equal(p.dato('Unidades en total'), 5);
  assert.equal(p.dato('Productos distintos'), 1);
  assert.equal(p.dato('Productos en más de una fila'), 1);
});

test('compara los ID con el sistema sin contar los ceros a la izquierda', () => {
  const filas = [['ID', 'Producto', 'Stock'], ['007', 'Crema', num(1)], ['99', '=HYPERLINK("x")', num(2)]];
  const tiendas = [{ nombre: 'TIENDA UNO', inventario: [{ id: '7', producto: 'Crema' }, { id: '8', producto: 'Gel' }] }];
  const p = preparar([tienda(filas)], { URL_SISTEMA: 'https://ejemplo.test/#/panel' }, tiendas);
  p.probar();
  assert.deepEqual(p.pedidos, ['https://ejemplo.test/api/tiendas']);
  assert.equal(p.dato('ID en la hoja y en el sistema'), 1);
  assert.equal(p.dato('ID solo en la hoja'), 1);
  assert.deepEqual([...p.tabla('Solo en el sistema')[1]], ['8', 'Gel']);
  assert.equal(p.tabla('Inventario')[2][2], '\'=HYPERLINK("x")');

  const mal = preparar([tienda(filas)], { URL_SISTEMA: 'https://ejemplo.test', TIENDA: 'Tienda' }, tiendas);
  mal.probar();
  assert.match(mal.dato('Comparación con el sistema'), /Parecidas: TIENDA UNO/);
  assert.equal(mal.dato('Unidades en total'), 3);
});

test('explica qué falta cuando no puede leer', () => {
  assert.throws(() => preparar([], { ENLACE: '' }).probar(), /Llena ENLACE y TIENDA/);
  assert.throws(() => preparar([], { ENLACE: 'https://docs.google.com/spreadsheets/d/otra-hoja-sin-acceso-000/edit' }).probar(), /no tiene acceso/);
  const p = preparar([tienda([['uno', 'dos'], ['a', 'b']])]);
  assert.throws(() => p.probar(), /No encontré las columnas/);
  assert.match(p.registro.join('\n'), /A=uno \| B=dos/);
  assert.equal(p.libros.has('resultado'), false);
});
