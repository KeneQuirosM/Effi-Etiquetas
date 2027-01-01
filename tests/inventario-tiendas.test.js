// Lectura del inventario de las tiendas desde Drive (google/inventario-tiendas.gs).
// El script corre en Google; aquí se carga con un SpreadsheetApp simulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const CODIGO = readFileSync(new URL('../google/inventario-tiendas.gs', import.meta.url), 'utf8');

class Hoja {
  constructor(nombre, celdas = [], { gid = 0, oculta = false, soloLectura = false } = {}) {
    Object.assign(this, { nombre, celdas, gid, oculta, soloLectura, maxFilas: Math.max(1000, celdas.length) });
  }
  getName() { return this.nombre; }
  getSheetId() { return this.gid; }
  isSheetHidden() { return this.oculta; }
  getLastRow() { return this.celdas.length; }
  getMaxRows() { return this.maxFilas; }
  insertRowsAfter(_, n) { this.escribir(); this.maxFilas += n; }
  getDataRange() {
    return {
      getValues: () => this.celdas.map(f => f.map(c => c?.v ?? c)),
      getDisplayValues: () => this.celdas.map(f => f.map(c => String(c?.t ?? c)))
    };
  }
  escribir() { if (this.soloLectura) throw new Error('Se intentó escribir en la hoja de la tienda'); }
  setFrozenRows() { this.escribir(); }
  getRange(fila, col, filas, cols) {
    this.escribir();
    // Google rechaza un rango fuera de la cuadrícula
    if (fila + filas - 1 > this.maxFilas) throw new Error('Rango fuera de la hoja');
    const r = {
      getValues: () => this.celdas.slice(fila - 1, fila - 1 + filas).map(f => f.slice(0, cols)),
      setValues: v => {
        assert.equal(v.length, filas);
        v.forEach((f, i) => {
          assert.equal(f.length, cols);
          // Sheets guarda el texto sin el apóstrofo; una fórmula sin él se ejecutaría
          this.celdas[fila - 1 + i] = [...f].map(c => {
            assert.ok(!(typeof c === 'string' && c.startsWith('=')), 'Se escribió una fórmula');
            return typeof c === 'string' && c.startsWith("'") ? c.slice(1) : c;
          });
        });
        return r;
      },
      clearContent: () => { this.celdas.length = fila - 1; return r; }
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

const num = n => ({ v: n, t: String(n) });
const idDe = clave => `hoja-de-la-tienda-${clave}-0123456789`;
const enlace = (clave, gid = 0) => `https://docs.google.com/spreadsheets/d/${idDe(clave)}/edit?gid=${gid}#gid=${gid}`;
const hoja = (filas, op) => new Hoja('Inventario', filas, { soloLectura: true, ...op });
const simple = (...filas) => hoja([['ID', 'Producto', 'Stock'], ...filas.map(([id, n, c]) => [id, n, num(c)])]);

// hojas: { a: [Hoja], b: [Hoja] }; tiendas: lo que iría en TIENDAS
function preparar(hojas, tiendas, { url = '', sistema = [], recibir = () => [200, { ok: true }] } = {}) {
  const libros = new Map(Object.entries(hojas).map(([k, h]) => [idDe(k), new Libro(idDe(k), h)]));
  const props = new Map(), registro = [], pedidos = [], abiertas = [], enviados = [], activadores = ['actualizar', 'otra'], horario = [];
  const reloj = { ahora: Date.parse('2027-01-04T15:00:00Z'), porHoja: 0 };
  class Fecha extends Date {
    constructor(...a) { super(...(a.length ? a : [reloj.ahora])); }
    static now() { return reloj.ahora; }
  }
  const ctx = vm.createContext({
    Date: Fecha,
    SpreadsheetApp: {
      openById: id => {
        if (id !== 'resultado') { abiertas.push(id); reloj.ahora += reloj.porHoja; }
        if (!libros.has(id)) throw new Error('No existe');
        return libros.get(id);
      },
      create: () => { const l = new Libro('resultado', [new Hoja('Hoja 1')]); libros.set(l.id, l); return l; }
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props.get(k) ?? null, setProperty: (k, v) => props.set(k, v) }) },
    ScriptApp: {
      getProjectTriggers: () => activadores.map(f => ({ getHandlerFunction: () => f })),
      deleteTrigger: a => activadores.splice(activadores.indexOf(a.getHandlerFunction()), 1),
      newTrigger: f => {
        const pasos = [];
        const t = new Proxy({}, { get: (_, m) => (...a) => { if (m === 'create') { activadores.push(f); horario.push(pasos); } else pasos.push([m, ...a]); return t; } });
        return t;
      }
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ setMimeType: () => JSON.parse(t) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      formatDate: (d, _, f) => f === 'dd/MM/yyyy' ? d.toISOString().slice(0, 10).split('-').reverse().join('/')
        : d.toISOString().slice(0, f.length).replace('T', ' '),
      getUuid: () => '0123abcd-0123-0123-0123-0123456789ab'
    },
    Logger: { log: t => registro.push(t) },
    UrlFetchApp: {
      fetch: (u, op) => {
        if (op?.method === 'post') {
          enviados.push({ url: u, clave: op.headers['X-Inventario-Clave'], ...JSON.parse(op.payload) });
          const [codigo, cuerpo] = recibir(JSON.parse(op.payload));
          return { getResponseCode: () => codigo, getContentText: () => JSON.stringify(cuerpo) };
        }
        pedidos.push(u); return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ tiendas: sistema }) }; }
    }
  });
  const codigo = CODIGO.replace("const URL_SISTEMA = '';", `const URL_SISTEMA = ${JSON.stringify(url)};`);
  assert.ok(!url || codigo !== CODIGO);
  vm.runInContext(codigo, ctx);
  const lista = nueva => { ctx.nueva = nueva; vm.runInContext('TIENDAS.splice(0, TIENDAS.length, ...nueva)', ctx); };
  lista(tiendas);
  const tabla = n => libros.get('resultado').getSheetByName(n).celdas;
  return {
    actualizar: () => { abiertas.length = 0; registro.length = 0; enviados.length = 0; vm.runInContext('actualizar()', ctx); },
    configurar: () => vm.runInContext('configurar()', ctx),
    programar: () => { vm.runInContext('programar()', ctx); return { activadores, horario }; },
    pedir: cuerpo => { ctx.evento = { postData: { contents: JSON.stringify(cuerpo) } }; return vm.runInContext('doPost(evento)', ctx); },
    filas: n => tabla(n).slice(1).map(f => [...f]),
    dato: (tienda, titulo) => tabla('Resumen').find(f => f[0] === tienda)?.[tabla('Resumen')[0].indexOf(titulo)],
    lista, libros, registro, pedidos, abiertas, enviados, reloj
  };
}

test('lee una hoja con título arriba, separa lo dudoso y no escribe en la tienda', () => {
  const p = preparar({ a: [hoja([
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
  ])] }, [{ tienda: 'Uno', enlace: enlace('a') }]);
  p.actualizar();
  assert.deepEqual(p.filas('Inventario'), [
    ['Uno', 4, '007', 'Crema', 40, '', '10/05/2027', '', ''],
    ['Uno', 5, '12', 'Jabón', 8, '', 'mayo 2027', '', '']
  ]);
  assert.equal(p.dato('Uno', 'Unidades'), 48);
  assert.equal(p.dato('Uno', 'Columna de cantidad'), 'E (Stock actual)');
  assert.equal(p.dato('Uno', 'Filas que no se pudieron usar'), 4);
  assert.equal(p.dato('Uno', 'Estado'), 'Leída, revisar');
  assert.deepEqual(p.filas('Revisar').map(f => [f[1], f[6]]), [[5, 'Sí'], [6, 'No'], [7, 'No'], [8, 'No'], [9, 'No']]);
  assert.equal(p.libros.get('resultado').getSheetByName('Hoja 1'), null);
});

test('varias tiendas: cada una con sus columnas, y una con error no detiene a las demás', () => {
  const p = preparar({
    a: [simple(['1', 'A', 2], ['01', 'A', 3])],
    b: [new Hoja('Otra', [['x']], { gid: 0, soloLectura: true }),
      hoja([['ID', 'Nombre', 'Cantidad', 'Saldo'], ['1', 'B', num(10), num(4)]], { gid: 55 })]
  }, [
    { tienda: 'Uno', enlace: enlace('a') },
    { tienda: 'Sin acceso', enlace: enlace('z') },
    { tienda: 'Dos', enlace: enlace('b', 55) },
    { tienda: '', enlace: '' }
  ]);
  p.actualizar();
  assert.deepEqual(p.filas('Inventario').map(f => [f[0], f[4]]), [['Uno', 2], ['Uno', 3], ['Dos', 4]]);
  assert.equal(p.dato('Uno', 'Productos'), 1);
  assert.equal(p.dato('Uno', 'Productos en más de una fila'), 1);
  assert.equal(p.dato('Uno', 'Estado'), 'Leída');
  assert.equal(p.dato('Sin acceso', 'Estado'), 'Error');
  assert.match(p.dato('Sin acceso', 'Detalle'), /no tiene acceso/);
  assert.match(p.dato('Dos', 'Detalle'), /también podría ser C \(Cantidad\)/);

  for (const cantidad of ['C', 'cantidad']) {
    p.lista([{ tienda: 'Dos', enlace: enlace('b', 55), columnas: { cantidad } }]);
    p.actualizar();
    assert.deepEqual(p.filas('Inventario').map(f => [f[0], f[4]]), [['Dos', 10]]);
    assert.equal(p.filas('Resumen').length, 1);
  }
});

test('si una tienda falla después, conserva sus datos anteriores con su fecha', () => {
  const p = preparar({ a: [simple(['007', '=SUMA(1)', 2])], b: [simple(['1', 'B', 5])] },
    [{ tienda: 'Uno', enlace: enlace('a') }, { tienda: 'Dos', enlace: enlace('b') }]);
  p.actualizar();
  const fecha = p.dato('Uno', 'Datos del');
  p.libros.get(idDe('a')).hojas[0].celdas.length = 1;   // la vaciaron
  p.libros.get(idDe('b')).hojas[0].celdas[1][2] = num(9);
  p.reloj.ahora += 3600000;
  p.actualizar();
  assert.deepEqual(p.filas('Inventario').map(f => f.slice(0, 5)), [['Uno', 2, '007', '=SUMA(1)', 2], ['Dos', 2, '1', 'B', 9]]);
  assert.equal(p.dato('Uno', 'Estado'), 'Error, con datos anteriores');
  assert.equal(p.dato('Uno', 'Datos del'), fecha);
  assert.notEqual(p.dato('Dos', 'Datos del'), fecha);
});

test('si no alcanza el tiempo, la siguiente ejecución sigue con las que faltaron', () => {
  const claves = ['a', 'b', 'c'];
  const p = preparar(Object.fromEntries(claves.map(k => [k, [simple(['1', k, 1])]])),
    claves.map(k => ({ tienda: k, enlace: enlace(k) })));
  p.reloj.porHoja = 3 * 60000;
  p.actualizar();
  assert.deepEqual(p.abiertas, [idDe('a'), idDe('b')]);
  assert.equal(p.dato('c', 'Estado'), 'Pendiente');
  assert.match(p.registro.join('\n'), /Faltaron 1 tienda/);
  p.actualizar();
  assert.deepEqual(p.abiertas, [idDe('c'), idDe('a')]);
  assert.deepEqual(p.filas('Inventario').map(f => f[0]), claves);
});

test('más de 1000 filas caben, y al bajar no quedan filas viejas', () => {
  const muchas = Array.from({ length: 2500 }, (_, i) => [String(i + 1), 'P', 1]);
  const p = preparar({ a: [simple(...muchas)] }, [{ tienda: 'Uno', enlace: enlace('a') }]);
  p.actualizar();
  assert.equal(p.filas('Inventario').length, 2500);
  p.libros.get(idDe('a')).hojas[0].celdas.length = 3;
  p.actualizar();
  assert.equal(p.filas('Inventario').length, 2);
});

test('compara los ID con el sistema en una sola consulta, sin contar los ceros a la izquierda', () => {
  const sistema = [{ nombre: 'TIENDA UNO', inventario: [{ id: '7', producto: 'Crema' }, { id: '8', producto: 'Gel' }] }];
  const p = preparar({ a: [simple(['007', 'Crema', 1], ['99', 'X', 2])], b: [simple(['1', 'B', 3])] },
    [{ tienda: 'Tienda Uno', enlace: enlace('a') }, { tienda: 'Tienda U', enlace: enlace('b') }],
    { url: 'https://ejemplo.test/#/panel', sistema });
  p.actualizar();
  assert.deepEqual(p.pedidos, ['https://ejemplo.test/api/tiendas']);
  assert.equal(p.dato('Tienda Uno', 'ID en la hoja y el sistema'), 1);
  assert.equal(p.dato('Tienda Uno', 'ID solo en la hoja'), 1);
  assert.deepEqual(p.filas('Solo en el sistema'), [['Tienda Uno', '8', 'Gel']]);
  assert.match(p.dato('Tienda U', 'Detalle'), /Parecidas: TIENDA UNO/);
  assert.equal(p.dato('Tienda U', 'Unidades'), 3);
});

test('manda las existencias al panel solo después de configurar, y también los errores', () => {
  const vence = { v: new Date('2027-05-10T12:00:00Z'), t: '5/10/27' };
  const p = preparar({
    a: [hoja([['ID', 'Producto', 'Stock', 'Cantidad', 'Vence'], ['007', 'Crema', num(4), num(9), vence], ['8', 'Gel', num(1), num(1), 'mayo'], ['9', 'X', '?', num(1), '']])],
    b: [simple(['1', 'B', 3])]
  }, [{ tienda: 'Uno', enlace: enlace('a') }, { tienda: 'Otra', enlace: enlace('b') }, { tienda: 'Rota', enlace: enlace('z') }], {
    url: 'https://ejemplo.test/', sistema: [],
    recibir: d => d.tienda === 'Otra' ? [404, { error: 'No hay una tienda llamada "Otra" en el sistema' }] : [200, { ok: true }]
  });
  p.actualizar();
  assert.equal(p.enviados.length, 0);
  assert.match(p.registro.join('\n'), /falta ejecutar "configurar"/);

  p.configurar();
  const clave = /INVENTARIO_SECRET\): (\w{64})$/.exec(p.registro.at(-1))[1];
  p.configurar();
  assert.ok(p.registro.at(-1).endsWith(clave));
  p.actualizar();
  const uno = p.enviados.find(e => e.tienda === 'Uno');
  assert.equal(uno.url, 'https://ejemplo.test/api/tiendas?accion=inventario');
  assert.equal(uno.clave, clave);
  assert.deepEqual(uno.filas, [
    { codigo: '007', nombre: 'Crema', cantidad: 4, lote: '', vencimiento: '2027-05-10', ubicacion: '' },
    { codigo: '8', nombre: 'Gel', cantidad: 1, lote: '', vencimiento: 'mayo', ubicacion: '' }
  ]);
  assert.equal(uno.filas_fuera, 1);
  assert.match(uno.aviso, /se usó la columna C \(Stock\).*D \(Cantidad\)/);
  assert.match(p.enviados.find(e => e.tienda === 'Rota').error, /no tiene acceso/);
  assert.equal(p.dato('Uno', 'Enviado al panel'), 'Sí');
  assert.equal(p.dato('Rota', 'Enviado al panel'), 'Sí, el error');
  assert.match(p.dato('Otra', 'Enviado al panel'), /^No: No hay una tienda/);
  assert.match(p.registro.join('\n'), /Otra: .*NO SE ENVIÓ AL PANEL. No hay una tienda/);
});

test('Comparar ahora: solo responde con la clave, y lee sin guardar nada', () => {
  const p = preparar({ a: [simple(['007', 'Crema', 4])] }, [{ tienda: 'Uno', enlace: enlace('a') }, { tienda: 'Rota', enlace: enlace('z') }]);
  assert.match(p.pedir({ accion: 'tiendas' }).error, /clave/);      // sin "configurar" tampoco entra una clave vacía
  p.configurar();
  const clave = p.registro.at(-1).slice(-64);
  assert.equal(p.pedir({ clave: 'otra', accion: 'tiendas' }).ok, false);
  assert.deepEqual(p.pedir({ clave, accion: 'tiendas' }), { ok: true, tiendas: ['Uno', 'Rota'] });
  const { lectura } = p.pedir({ clave, accion: 'leer', tienda: 'UNO' });
  assert.deepEqual([lectura.tienda, lectura.filas[0].codigo, lectura.filas[0].cantidad, lectura.filas_fuera], ['Uno', '007', 4, 0]);
  assert.match(p.pedir({ clave, accion: 'leer', tienda: 'Rota' }).lectura.error, /no tiene acceso/);
  assert.match(p.pedir({ clave, accion: 'leer', tienda: 'Nadie' }).error, /no está en la lista/);
  assert.equal(p.pedir({ clave, accion: 'borrar' }).ok, false);
  assert.equal(p.libros.has('resultado'), false);
  assert.equal(p.enviados.length, 0);
});

test('programar: deja un solo activador de "actualizar", a las 5 p. m. de Costa Rica', () => {
  const p = preparar({}, []);
  p.programar();
  const { activadores, horario } = p.programar();
  assert.deepEqual(activadores, ['otra', 'actualizar']);
  assert.deepEqual(horario.at(-1).slice(1), [['everyDays', 1], ['atHour', 17], ['nearMinute', 0], ['inTimezone', 'America/Costa_Rica']]);
});

test('explica los errores de la lista', () => {
  assert.throws(() => preparar({}, [{ tienda: '', enlace: '' }]).actualizar(), /Llena la lista TIENDAS/);
  assert.throws(() => preparar({}, [{ tienda: '', enlace: enlace('a') }]).actualizar(), /línea 1 .*nombre/);
  assert.throws(() => preparar({}, [{ tienda: 'Uno' }, { tienda: 'UNO' }]).actualizar(), /dos veces/);

  const p = preparar({ a: [simple(['1', 'A', 1])], b: [hoja([['uno', 'dos'], ['a', 'b']])] }, [
    { tienda: 'Bien', enlace: enlace('a') },
    { tienda: 'Repetida', enlace: enlace('a') },
    { tienda: 'Sin enlace' },
    { tienda: 'Ajuste', enlace: enlace('c'), columnas: { Cantidad: 'F' } },
    { tienda: 'Rara', enlace: enlace('b') },
    { tienda: 'Pestaña borrada', enlace: enlace('b', 99) }
  ]);
  p.actualizar();
  assert.equal(p.dato('Bien', 'Unidades'), 1);
  assert.match(p.dato('Repetida', 'Detalle'), /mismo enlace que "Bien"/);
  assert.match(p.dato('Sin enlace', 'Detalle'), /Falta el enlace/);
  assert.match(p.dato('Ajuste', 'Detalle'), /Ajuste desconocido: Cantidad/);
  assert.match(p.dato('Rara', 'Detalle'), /No encontré las columnas/);
  assert.match(p.dato('Pestaña borrada', 'Detalle'), /ya no existe/);
  assert.match(p.registro.join('\n'), /A=uno \| B=dos/);
});
