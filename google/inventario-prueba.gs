/**
 * EFFICOMMERCE — Prueba de lectura del inventario de una tienda
 *
 * Lee la hoja de inventario que una tienda compartió por Drive y deja el
 * resultado en una hoja NUEVA de tu propia cuenta, para revisar si los datos
 * sirven antes de conectarlos al sistema.
 *
 *  - La hoja de la tienda solo se lee: este script nunca escribe en ella.
 *  - No guarda nada en el sistema de Efficommerce. Si pones URL_SISTEMA, solo
 *    consulta su lista de productos para comparar los ID.
 *
 * Uso (detalle en google/README.md):
 *   1. script.google.com → Nuevo proyecto → pegar este archivo completo.
 *   2. Llenar ENLACE y TIENDA aquí abajo y guardar.
 *   3. Elegir la función "probar" → Ejecutar → aceptar los permisos.
 *   4. Abrir el enlace que aparece en el registro de ejecución.
 */

const CONFIG = {
  // Enlace de la hoja de la tienda, copiado de la barra del navegador
  // con la pestaña del inventario abierta
  ENLACE: '',

  // Nombre de la tienda, igual que en el sistema
  TIENDA: '',

  // Opcional: dirección del sistema (https://...) para comparar los ID
  URL_SISTEMA: '',

  // Lo siguiente se deja vacío: solo se llena si la detección se equivoca
  PESTANA: '',           // nombre de la pestaña
  FILA_ENCABEZADOS: 0,   // número de la fila con los títulos de las columnas
  COLUMNAS: {            // letra de la columna ('C') o su título exacto
    id: '',
    nombre: '',
    cantidad: '',
    lote: '',
    vencimiento: '',
    ubicacion: ''
  }
};

/* ── DETECCIÓN DE COLUMNAS ───────────────────────────── */

const FILAS_BUSQUEDA = 20;

// En orden: primero se asignan los campos que más se confunden con otros.
// "exactos" va por prioridad; "palabras" se usa si ningún título es exacto.
const CAMPOS = [
  {
    clave: 'cantidad', titulo: 'Cantidad',
    exactos: ['existencias', 'existencia', 'stock actual', 'stock', 'saldo actual', 'saldo final', 'saldo',
      'inventario actual', 'inventario final', 'cantidad actual', 'cantidad disponible', 'disponible',
      'disponibles', 'inventario', 'cantidad', 'unidades', 'cant'],
    palabras: ['existencias', 'existencia', 'stock', 'saldo', 'disponible', 'disponibles', 'inventario', 'cantidad', 'unidades'],
    excluir: ['minimo', 'minima', 'min', 'maximo', 'maxima', 'max', 'precio', 'costo', 'valor', 'entrada', 'entradas',
      'salida', 'salidas', 'vendida', 'vendidas', 'vendido', 'ventas', 'inicial', 'ingreso', 'ingresos', 'ingresada',
      'pedido', 'pedida', 'devolucion', 'devoluciones', 'fecha', 'id', 'codigo']
  },
  {
    clave: 'id', titulo: 'ID',
    exactos: ['id articulo', 'id de articulo', 'id producto', 'id de producto', 'id effi', 'id', 'codigo articulo',
      'codigo producto', 'codigo de producto', 'codigo', 'cod', 'sku', 'referencia', 'ref'],
    palabras: ['id', 'codigo', 'sku', 'referencia'],
    excluir: ['barras', 'barra', 'proveedor', 'tienda', 'cliente', 'guia', 'bodega']
  },
  {
    clave: 'vencimiento', titulo: 'Vencimiento',
    exactos: ['vencimiento', 'fecha vencimiento', 'fecha de vencimiento', 'vence', 'caducidad', 'fecha de caducidad', 'expiracion'],
    palabras: ['vencimiento', 'vence', 'caducidad', 'expiracion'],
    excluir: ['dias']
  },
  { clave: 'lote', titulo: 'Lote', exactos: ['lote', 'numero de lote', 'no lote'], palabras: ['lote'], excluir: [] },
  {
    clave: 'ubicacion', titulo: 'Ubicación',
    exactos: ['ubicacion', 'localizacion', 'estante'], palabras: ['ubicacion'], excluir: []
  },
  {
    clave: 'nombre', titulo: 'Producto',
    exactos: ['producto', 'nombre producto', 'nombre del producto', 'nombre de producto', 'articulo', 'nombre articulo',
      'nombre del articulo', 'descripcion', 'nombre', 'productos', 'articulos', 'item', 'detalle'],
    palabras: ['producto', 'articulo', 'descripcion', 'nombre'],
    excluir: ['id', 'codigo', 'cod', 'sku', 'tipo', 'categoria', 'precio', 'costo', 'valor', 'proveedor', 'tienda', 'cliente', 'fecha']
  }
];

function normal_(v) {
  return String(v === null || v === undefined ? '' : v)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function letra_(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s;
  return s;
}

// Posición de una columna indicada a mano; -1 si no está en esta fila
function columnaManual_(valor, titulos) {
  const porTitulo = titulos.indexOf(normal_(valor));
  if (porTitulo >= 0) return porTitulo;
  const texto = String(valor).trim().toUpperCase();
  if (!/^[A-Z]{1,2}$/.test(texto)) return -1;
  const i = texto.split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  return i < titulos.length ? i : -1;
}

// Columnas que podrían ser el campo, la mejor primero
function candidatas_(campo, titulos) {
  const exactas = [];
  campo.exactos.forEach(nombre => titulos.forEach((t, i) => { if (t === nombre) exactas.push(i); }));
  const parecidas = [];
  campo.palabras.forEach(palabra => titulos.forEach((t, i) => {
    const partes = t.split(' ');
    if (partes.length > 5 || !partes.includes(palabra)) return;
    if (campo.excluir.some(x => partes.includes(x))) return;
    if (!exactas.includes(i) && !parecidas.includes(i)) parecidas.push(i);
  }));
  return exactas.concat(parecidas);
}

function mapearFila_(fila, manuales) {
  const titulos = fila.map(normal_);
  const mapa = {}, dudas = {}, faltan = [];
  const usadas = new Set();
  let reconocidos = 0;

  // Lo indicado a mano manda y se aparta antes de detectar el resto
  CAMPOS.forEach(campo => {
    const valor = manuales[campo.clave];
    if (!valor) return;
    const i = columnaManual_(valor, titulos);
    if (i < 0) { faltan.push(campo.clave); return; }
    mapa[campo.clave] = i;
    usadas.add(i);
    if (titulos[i] === normal_(valor) || candidatas_(campo, titulos).includes(i)) reconocidos++;
  });
  CAMPOS.forEach(campo => {
    if (manuales[campo.clave]) return;
    const libres = candidatas_(campo, titulos).filter(i => !usadas.has(i));
    if (!libres.length) return;
    mapa[campo.clave] = libres[0];
    usadas.add(libres[0]);
    reconocidos++;
    if (libres.length > 1) dudas[campo.clave] = libres.slice(1);
  });
  const sirve = mapa.cantidad !== undefined && (mapa.id !== undefined || mapa.nombre !== undefined);
  return { mapa, dudas, faltan, reconocidos, sirve };
}

// Devuelve { fila, mapa, dudas } o null si no hay una fila de títulos clara
function encontrarEncabezados_(textos, cfg) {
  const manuales = cfg.COLUMNAS || {};
  if (cfg.FILA_ENCABEZADOS) {
    const fila = cfg.FILA_ENCABEZADOS - 1;
    if (!textos[fila]) return null;
    const r = mapearFila_(textos[fila], manuales);
    return r.sirve && !r.faltan.length ? { fila, mapa: r.mapa, dudas: r.dudas } : null;
  }
  let mejor = null;
  textos.slice(0, FILAS_BUSQUEDA).forEach((f, fila) => {
    const r = mapearFila_(f, manuales);
    if (!r.sirve || r.faltan.length || !r.reconocidos) return;
    if (!mejor || r.reconocidos > mejor.reconocidos) mejor = { fila, mapa: r.mapa, dudas: r.dudas, reconocidos: r.reconocidos };
  });
  return mejor;
}

/* ── LECTURA DE LAS FILAS ────────────────────────────── */

// Número, o null si no es seguro. Un texto como "1.250" no se adivina:
// podría ser mil doscientos cincuenta o uno y cuarto.
function cantidad_(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const t = String(v === null || v === undefined ? '' : v).trim();
  return /^-?\d+$/.test(t) ? Number(t) : null;
}

function sinCeros_(id) { return String(id).trim().toUpperCase().replace(/^0+(?=\d+$)/, ''); }

// "valores" trae números y fechas reales; "textos", lo que se ve en la celda
// (así un ID como 007 conserva los ceros).
function leerFilas_(valores, textos, enc, formatoFecha) {
  const m = enc.mapa;
  const texto = (i, clave) => m[clave] === undefined ? '' : String(textos[i][m[clave]]).trim();
  const buenas = [], revisar = [];
  let totales = 0, leidas = 0;

  for (let i = enc.fila + 1; i < textos.length; i++) {
    const id = texto(i, 'id'), nombre = texto(i, 'nombre'), visto = texto(i, 'cantidad');
    // Vacía, o una fórmula copiada hacia abajo que da 0 sin producto
    if (!id && !nombre && (!visto || cantidad_(valores[i][m.cantidad]) === 0)) continue;
    // Fila de suma al pie: no es un producto
    if (/^(sub ?)?total(es)?( |$)/.test(normal_(id) || normal_(nombre))) { totales++; continue; }
    leidas++;

    const cruda = m.vencimiento === undefined ? '' : valores[i][m.vencimiento];
    const esFecha = Object.prototype.toString.call(cruda) === '[object Date]';
    const fila = {
      fila: i + 1, id, nombre, visto,
      cantidad: cantidad_(valores[i][m.cantidad]),
      lote: texto(i, 'lote'),
      vencimiento: esFecha ? formatoFecha(cruda) : texto(i, 'vencimiento'),
      ubicacion: texto(i, 'ubicacion')
    };

    // Problemas que impiden usar la fila
    const motivos = [];
    if (m.id !== undefined && !id) motivos.push('Sin ID');
    if (m.id === undefined && !nombre) motivos.push('Sin nombre');
    if (!visto) motivos.push('Sin cantidad');
    else if (fila.cantidad === null) motivos.push('La cantidad no es un número claro');
    if (motivos.length) { revisar.push({ ...fila, usada: false, motivo: motivos.join('; ') }); continue; }

    buenas.push(fila);
    // Problemas que no impiden usarla, pero conviene mirar
    const avisos = [];
    if (fila.cantidad < 0) avisos.push('Cantidad negativa');
    if (fila.cantidad % 1 !== 0) avisos.push('Cantidad con decimales');
    if (fila.vencimiento && !esFecha) avisos.push('El vencimiento está como texto, no como fecha');
    if (avisos.length) revisar.push({ ...fila, usada: true, motivo: avisos.join('; ') });
  }

  const veces = {};
  buenas.forEach(f => { const k = '#' + (sinCeros_(f.id) || normal_(f.nombre)); veces[k] = (veces[k] || 0) + 1; });
  return {
    buenas, revisar, leidas, totales,
    unidades: buenas.reduce((n, f) => n + f.cantidad, 0),
    productos: Object.keys(veces).length,
    repetidos: Object.keys(veces).filter(k => veces[k] > 1).length,
    fuera: revisar.filter(f => !f.usada).length
  };
}

/* ── COMPARACIÓN CON EL SISTEMA ──────────────────────── */

function comparar_(buenas, tiendas, nombreTienda) {
  const buscada = normal_(nombreTienda);
  const iguales = tiendas.filter(t => normal_(t.nombre) === buscada);
  if (iguales.length !== 1) {
    const parecidas = tiendas.map(t => t.nombre)
      .filter(n => normal_(n).includes(buscada) || buscada.includes(normal_(n))).slice(0, 5);
    return {
      error: (iguales.length ? 'Hay más de una tienda llamada "' : 'No hay una tienda llamada "') + nombreTienda + '" en el sistema.' +
        (!iguales.length && parecidas.length ? ' Parecidas: ' + parecidas.join(', ') + '.' : '')
    };
  }
  const sistema = new Map(iguales[0].inventario.map(p => [sinCeros_(p.id), p]));
  const enHoja = new Set(buenas.map(f => sinCeros_(f.id)));
  return {
    sistema,
    coinciden: [...enHoja].filter(id => sistema.has(id)).length,
    soloHoja: [...enHoja].filter(id => !sistema.has(id)).length,
    soloSistema: iguales[0].inventario.filter(p => !enHoja.has(sinCeros_(p.id)))
  };
}

function consultarSistema_(buenas) {
  const base = (/^https:\/\/[^\/\s]+/.exec(CONFIG.URL_SISTEMA.trim()) || [])[0];
  if (!base) return { error: 'URL_SISTEMA debe empezar con https://' };
  try {
    const r = UrlFetchApp.fetch(base + '/api/tiendas', { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) return { error: 'El sistema respondió con el error ' + r.getResponseCode() + '.' };
    return comparar_(buenas, JSON.parse(r.getContentText()).tiendas, CONFIG.TIENDA);
  } catch (err) {
    return { error: 'No se pudo consultar el sistema: ' + err.message };
  }
}

/* ── FUNCIÓN PRINCIPAL ───────────────────────────────── */

function probar() {
  if (!CONFIG.ENLACE.trim() || !CONFIG.TIENDA.trim()) {
    throw new Error('Llena ENLACE y TIENDA al inicio del script, guarda y vuelve a ejecutar.');
  }
  const origen = abrirOrigen_();
  const hoja = elegirPestana_(origen);
  const rango = hoja.getDataRange();
  const valores = rango.getValues(), textos = rango.getDisplayValues();

  const enc = encontrarEncabezados_(textos, CONFIG);
  if (!enc) {
    mostrarEstructura_(origen, hoja, textos);
    throw new Error('No encontré las columnas del inventario en la pestaña "' + hoja.getName() + '". ' +
      'Mira en el registro cómo se ve la hoja y llena PESTANA, FILA_ENCABEZADOS o COLUMNAS.');
  }

  const zona = origen.getSpreadsheetTimeZone();
  const r = leerFilas_(valores, textos, enc, d => Utilities.formatDate(d, zona, 'dd/MM/yyyy'));
  const cruce = !CONFIG.URL_SISTEMA.trim() ? null
    : enc.mapa.id === undefined ? { error: 'La hoja no tiene columna de ID: no se puede comparar.' }
      : consultarSistema_(r.buenas);

  const resumen = armarResumen_(origen, hoja, textos, enc, r, cruce);
  const url = escribirResultado_(origen.getId(), resumen, r, cruce);
  Logger.log(resumen.map(f => f[0] + (f[1] === '' ? '' : ': ' + f[1])).join('\n'));
  Logger.log('Resultado completo: ' + url);
}

function abrirOrigen_() {
  const id = (/\/d\/([\w-]{20,})/.exec(CONFIG.ENLACE) || [])[1];
  if (!id) throw new Error('El ENLACE no parece de una hoja de Google. Debe verse así: https://docs.google.com/spreadsheets/d/...');
  try {
    return SpreadsheetApp.openById(id);
  } catch (err) {
    throw new Error('No se pudo abrir la hoja. Hay dos causas comunes: ' +
      '(1) esta cuenta de Google no tiene acceso: ábrela en el navegador con la misma cuenta; ' +
      '(2) es un Excel (.xlsx) y no una hoja de Google: ábrelo, usa Archivo > Guardar como hoja de cálculo de Google ' +
      'y pon aquí el enlace de esa copia. Detalle: ' + err.message);
  }
}

function elegirPestana_(ss) {
  const hojas = ss.getSheets();
  if (CONFIG.PESTANA.trim()) {
    const h = hojas.find(s => normal_(s.getName()) === normal_(CONFIG.PESTANA));
    if (!h) throw new Error('No existe la pestaña "' + CONFIG.PESTANA + '". Hay: ' + hojas.map(s => s.getName()).join(', '));
    return h;
  }
  // La pestaña que estaba abierta al copiar el enlace
  const gid = (/[#?&]gid=(\d+)/.exec(CONFIG.ENLACE) || [])[1];
  return (gid && hojas.find(s => String(s.getSheetId()) === gid)) || hojas.find(s => !s.isSheetHidden()) || hojas[0];
}

function mostrarEstructura_(ss, hoja, textos) {
  Logger.log('Pestañas: ' + ss.getSheets().map(s => s.getName()).join(', '));
  Logger.log('Primeras filas de "' + hoja.getName() + '":\n' + textos.slice(0, 8).map((f, i) =>
    (i + 1) + ') ' + f.map((c, j) => c ? letra_(j) + '=' + c : '').filter(Boolean).join(' | ')).join('\n'));
}

/* ── RESULTADO (en tu cuenta) ────────────────────────── */

function armarResumen_(origen, hoja, textos, enc, r, cruce) {
  const titulo = i => letra_(i) + ' (' + (textos[enc.fila][i].replace(/\s+/g, ' ').trim() || 'sin título') + ')';
  const filas = [
    ['Tienda', CONFIG.TIENDA],
    ['Archivo', origen.getName()],
    ['Pestaña', hoja.getName()],
    ['Leído', Utilities.formatDate(new Date(), 'America/Costa_Rica', 'dd/MM/yyyy HH:mm')],
    ['Fila de títulos', enc.fila + 1]
  ];
  CAMPOS.forEach(c => filas.push(['Columna de ' + c.titulo, enc.mapa[c.clave] === undefined ? 'No encontrada' : titulo(enc.mapa[c.clave])]));
  filas.push(
    ['Filas con datos', r.leidas],
    ['Filas usadas', r.buenas.length],
    ['Filas que no se pudieron usar', r.fuera],
    ['Filas de total ignoradas', r.totales],
    ['Productos distintos', r.productos],
    ['Productos en más de una fila', r.repetidos],
    ['Unidades en total', r.unidades]
  );
  CAMPOS.forEach(c => {
    if (enc.dudas[c.clave]) {
      filas.push(['Revisa la columna de ' + c.titulo, 'Usé ' + titulo(enc.mapa[c.clave]) + ', pero también podría ser ' + enc.dudas[c.clave].map(titulo).join(', ')]);
    }
  });
  if (cruce && cruce.error) filas.push(['Comparación con el sistema', cruce.error]);
  else if (cruce) {
    filas.push(
      ['ID en la hoja y en el sistema', cruce.coinciden],
      ['ID solo en la hoja', cruce.soloHoja],
      ['ID solo en el sistema', cruce.soloSistema.length]
    );
  }
  return filas;
}

function abrirResultado_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('RESULTADO');
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (err) { /* se borró: se crea otra */ }
  }
  const ss = SpreadsheetApp.create('Prueba de inventario');
  props.setProperty('RESULTADO', ss.getId());
  return ss;
}

function escribirResultado_(idOrigen, resumen, r, cruce) {
  const ss = abrirResultado_();
  // Seguro: el resultado nunca puede ser la hoja de la tienda
  if (ss.getId() === idOrigen) throw new Error('ENLACE apunta a la hoja de resultados, no a la de la tienda.');

  const enSistema = f => !cruce || cruce.error ? '' : cruce.sistema.has(sinCeros_(f.id)) ? 'Sí' : 'No';
  escribirTabla_(ss, 'Resumen', ['Dato', 'Valor'], resumen, []);
  escribirTabla_(ss, 'Inventario',
    ['Fila', 'ID', 'Producto', 'Cantidad', 'Lote', 'Vencimiento', 'Ubicación', 'Está en el sistema'],
    r.buenas.map(f => [f.fila, f.id, f.nombre, f.cantidad, f.lote, f.vencimiento, f.ubicacion, enSistema(f)]), [1, 4]);
  escribirTabla_(ss, 'Revisar',
    ['Fila', 'ID', 'Producto', 'Cantidad en la hoja', 'Motivo', 'Se usó'],
    r.revisar.map(f => [f.fila, f.id, f.nombre, f.visto, f.motivo, f.usada ? 'Sí' : 'No']), [1]);
  escribirTabla_(ss, 'Solo en el sistema', ['ID', 'Producto'],
    cruce && !cruce.error ? cruce.soloSistema.map(p => [p.id, p.producto]) : [], []);

  // La pestaña vacía que trae todo archivo nuevo
  ss.getSheets().filter(s => s.getLastRow() === 0).forEach(s => ss.deleteSheet(s));
  return ss.getUrl();
}

// "numericas": columnas (desde 1) que quedan como número. El resto va como
// texto para no perder los ceros de un ID ni ejecutar una fórmula copiada.
function escribirTabla_(ss, nombre, encabezados, filas, numericas) {
  const sh = ss.getSheetByName(nombre) || ss.insertSheet(nombre);
  sh.clear();
  sh.getRange(1, 1, 1, encabezados.length).setValues([encabezados])
    .setFontWeight('bold').setFontColor('#ffffff').setBackground('#0d1b6e');
  sh.setFrozenRows(1);
  if (filas.length) {
    encabezados.forEach((_, i) => {
      if (!numericas.includes(i + 1)) sh.getRange(2, i + 1, filas.length, 1).setNumberFormat('@');
    });
    sh.getRange(2, 1, filas.length, encabezados.length).setValues(filas.map(f => f.map(v =>
      typeof v === 'string' && /^[=+]/.test(v) ? "'" + v : v)));
  }
  sh.autoResizeColumns(1, encabezados.length);
}
