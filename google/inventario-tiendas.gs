/**
 * EFFICOMMERCE — Inventario de las tiendas desde Drive
 *
 * Lee la hoja de inventario que cada tienda compartió por Drive y junta todo
 * en una sola hoja de tu propia cuenta ("Inventario de tiendas"), para revisar
 * si los datos sirven, y opcionalmente lo manda al sistema, que lo compara con
 * el inventario de la plataforma (pestaña "Existencias" del panel).
 *
 *  - Las hojas de las tiendas solo se leen: este script nunca escribe en ellas.
 *  - Si una tienda falla, sigue con las demás y conserva lo último que se leyó
 *    de ella, con su fecha.
 *  - Con URL_SISTEMA compara los ID con los productos del sistema. Si además se
 *    ejecutó "configurar", cada ejecución es una comparación: el sistema anota
 *    los descuadres y la plataforma queda igual a la hoja de la tienda. Sin eso,
 *    todo queda solo en tu hoja.
 *  - "programar" deja la comparación automática de las 5 p. m.
 *  - Publicado como aplicación web, atiende el botón "Comparar ahora" del panel.
 *
 * Uso (detalle en google/README.md):
 *   1. script.google.com → Nuevo proyecto → pegar este archivo completo.
 *   2. Llenar la lista TIENDAS aquí abajo y guardar.
 *   3. Elegir la función "actualizar" → Ejecutar → aceptar los permisos.
 *   4. Abrir el enlace que aparece en el registro de ejecución.
 */

// Una línea por tienda, con la coma al final. El enlace se copia de la barra
// del navegador con la pestaña del inventario abierta.
const TIENDAS = [
  { tienda: '', enlace: '' },
  { tienda: '', enlace: '' },
  { tienda: '', enlace: '' },

  // Solo si la detección se equivoca con una tienda se agregan ajustes:
  // { tienda: 'Tienda X', enlace: 'https://docs.google.com/...', columnas: { cantidad: 'F' } },
  // { tienda: 'Tienda Y', enlace: 'https://docs.google.com/...', pestana: 'Bodega', filaTitulos: 3 },
  //
  // columnas admite: id, nombre, cantidad, lote, vencimiento, ubicacion
  // (con la letra de la columna o su título exacto)
];

// Opcional: dirección del sistema (https://...) para comparar los ID y, si ya
// ejecutaste "configurar", comparar las existencias con las de la plataforma
const URL_SISTEMA = '';

// Google corta cada ejecución a los 6 minutos: pasado este tiempo no se
// empieza otra tienda y la siguiente ejecución sigue con las que faltaron.
const LIMITE_MS = 4 * 60 * 1000;

// Hora de la comparación automática, en Costa Rica (17 = 5 p. m.)
const HORA_COMPARACION = 17;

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
      vencimiento: esFecha ? formatoFecha(cruda, 'dd/MM/yyyy') : texto(i, 'vencimiento'),
      venceISO: esFecha ? formatoFecha(cruda, 'yyyy-MM-dd') : '',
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

function baseSistema_() { return (/^https:\/\/[^\/\s]+/.exec(URL_SISTEMA.trim()) || [])[0] || ''; }

// Lista de tiendas del sistema, una sola consulta para todas: { tiendas } o { error }
function consultarSistema_() {
  const url = URL_SISTEMA.trim();
  if (!url) return null;
  const base = baseSistema_();
  if (!base) return { error: 'URL_SISTEMA debe empezar con https://' };
  try {
    const r = UrlFetchApp.fetch(base + '/api/tiendas', { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) return { error: 'El sistema respondió con el error ' + r.getResponseCode() + '.' };
    const tiendas = JSON.parse(r.getContentText()).tiendas;
    return Array.isArray(tiendas) ? { tiendas } : { error: 'El sistema no devolvió la lista de tiendas.' };
  } catch (err) {
    return { error: 'No se pudo consultar el sistema: ' + err.message };
  }
}

/* ── ENVÍO AL PANEL ──────────────────────────────────── */

// Ejecutar UNA vez a mano, cuando los números ya cuadren. Genera la clave
// compartida con Vercel (si ya existía, muestra la misma) y activa el envío.
function configurar() {
  const props = PropertiesService.getScriptProperties();
  let clave = props.getProperty('CLAVE');
  if (!clave) {
    clave = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('CLAVE', clave);
  }
  Logger.log('Clave para Vercel (INVENTARIO_SECRET): ' + clave);
}

// Ejecutar UNA vez a mano: deja "actualizar" corriendo todos los días a las
// 5 p. m. (Google puede adelantarse o atrasarse unos 15 minutos). Si ya había
// otro activador de "actualizar", lo reemplaza.
function programar() {
  ScriptApp.getProjectTriggers().filter(a => a.getHandlerFunction() === 'actualizar').forEach(a => ScriptApp.deleteTrigger(a));
  ScriptApp.newTrigger('actualizar').timeBased().everyDays(1).atHour(HORA_COMPARACION).nearMinute(0).inTimezone('America/Costa_Rica').create();
  Logger.log('Listo: la comparación corre sola todos los días cerca de las ' + HORA_COMPARACION + ':00.');
}

// Botón "Comparar ahora" del panel (publicado como aplicación web). Solo
// responde a quien trae la clave, y solo lee: la comparación la hace el sistema.
//   { clave, accion: 'tiendas' }        → { ok, tiendas: [nombre] }
//   { clave, accion: 'leer', tienda }   → { ok, lectura }
function doPost(e) {
  let salida;
  try {
    const pedido = JSON.parse(e.postData.contents);
    const clave = PropertiesService.getScriptProperties().getProperty('CLAVE');
    if (!clave || pedido.clave !== clave) throw new Error('La clave del script no coincide con INVENTARIO_SECRET de Vercel.');
    const lista = revisarLista_(TIENDAS);
    if (pedido.accion === 'tiendas') {
      salida = { ok: true, tiendas: lista.map(t => t.nombre) };
    } else if (pedido.accion === 'leer') {
      const t = lista.find(x => x.clave === normal_(pedido.tienda));
      if (!t) throw new Error('La tienda "' + pedido.tienda + '" no está en la lista TIENDAS del script.');
      salida = { ok: true, lectura: lectura_(t, leerTienda_(t, PropertiesService.getScriptProperties().getProperty('RESULTADO_TIENDAS'), null)) };
    } else {
      throw new Error('Acción desconocida.');
    }
  } catch (err) {
    salida = { ok: false, error: err.message };
  }
  return ContentService.createTextOutput(JSON.stringify(salida)).setMimeType(ContentService.MimeType.JSON);
}

// Una tienda como la espera el sistema; si no se pudo leer, va el error para
// que allá se vea que los datos son viejos.
function lectura_(t, res) {
  return !res.ok ? { tienda: t.nombre, error: res.error } : {
    tienda: t.nombre,
    filas: res.r.buenas.map(f => ({
      codigo: f.id, nombre: f.nombre, cantidad: f.cantidad, lote: f.lote, vencimiento: f.venceISO || f.vencimiento, ubicacion: f.ubicacion
    })),
    filas_fuera: res.r.fuera,
    aviso: dudas_(res)
  };
}

// Manda una tienda al sistema para compararla. Devuelve 'Sí', o por qué no se envió.
function enviar_(t, res, base, clave) {
  const datos = lectura_(t, res);
  try {
    const r = UrlFetchApp.fetch(base + '/api/tiendas?accion=inventario', {
      method: 'post', contentType: 'application/json', headers: { 'X-Inventario-Clave': clave },
      payload: JSON.stringify(datos), muteHttpExceptions: true
    });
    if (r.getResponseCode() === 200) return 'Sí';
    let error = '';
    try { error = JSON.parse(r.getContentText()).error; } catch (err) { /* no respondió la API */ }
    return 'No: ' + (error || 'el sistema respondió con el error ' + r.getResponseCode());
  } catch (err) {
    return 'No: ' + err.message;
  }
}

/* ── FUNCIÓN PRINCIPAL ───────────────────────────────── */

function actualizar() {
  const inicio = Date.now();
  const lista = revisarLista_(TIENDAS);

  // Dos ejecuciones a la vez se pisarían el resultado
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('Ya hay otra ejecución en curso. Espera a que termine.');
  try {
    const destino = abrirResultado_();
    const previo = leerPrevio_(destino, lista);
    const sistema = consultarSistema_();
    const base = baseSistema_(), clave = PropertiesService.getScriptProperties().getProperty('CLAVE');

    // Primero las que llevan más tiempo sin intentarse
    const turno = lista.slice().sort((a, b) => {
      const x = previo.intento(a), y = previo.intento(b);
      return x < y ? -1 : x > y ? 1 : 0;
    });
    const resultados = new Map();
    turno.forEach(t => {
      if (Date.now() - inicio > LIMITE_MS) return;
      const res = leerTienda_(t, destino.getId(), sistema);
      res.envio = base && clave ? enviar_(t, res, base, clave) : '';
      resultados.set(t.clave, res);
    });

    const estados = escribirTodo_(destino, lista, resultados, previo);
    estados.forEach(e => Logger.log(e));
    if (sistema && sistema.error) Logger.log('Comparación con el sistema: ' + sistema.error);
    if (!base || !clave) Logger.log('No se envió nada al panel: ' + (clave ? 'falta URL_SISTEMA.' : 'falta ejecutar "configurar" (ver google/README.md).'));
    if (resultados.size < lista.length) {
      Logger.log('Faltaron ' + (lista.length - resultados.size) + ' tienda(s) por tiempo: vuelve a ejecutar "actualizar" para seguir con ellas.');
    }
    Logger.log('Resultado completo: ' + destino.getUrl());
  } finally {
    lock.releaseLock();
  }
}

// Un error de una tienda queda en "problema" y no detiene a las demás; solo
// se detiene todo si no se sabe de qué tienda es una línea.
function revisarLista_(tiendas) {
  const lista = [], nombres = new Set(), hojas = new Map();
  tiendas.forEach((t, i) => {
    const nombre = String(t.tienda || '').trim(), enlace = String(t.enlace || '').trim();
    if (!nombre && !enlace) return;
    if (!nombre) throw new Error('La línea ' + (i + 1) + ' de TIENDAS no tiene el nombre de la tienda.');
    const clave = normal_(nombre);
    if (nombres.has(clave)) throw new Error('La tienda "' + nombre + '" está dos veces en TIENDAS.');
    nombres.add(clave);

    const pestana = String(t.pestana || '').trim(), columnas = t.columnas || {};
    const id = (/\/d\/([\w-]{20,})/.exec(enlace) || [])[1];
    const gid = (/[#?&]gid=(\d+)/.exec(enlace) || [])[1] || '';
    const hoja = id + '|' + (normal_(pestana) || gid);
    const ajustes = ['tienda', 'enlace', 'pestana', 'filaTitulos', 'columnas'];
    const raros = Object.keys(t).filter(k => !ajustes.includes(k))
      .concat(Object.keys(columnas).filter(k => !CAMPOS.some(c => c.clave === k)));

    let problema = '';
    if (!enlace) problema = 'Falta el enlace.';
    else if (!id) problema = 'El enlace no parece de una hoja de Google. Debe verse así: https://docs.google.com/spreadsheets/d/...';
    else if (raros.length) problema = 'Ajuste desconocido: ' + raros.join(', ') + '.';
    else if (hojas.has(hoja)) problema = 'Tiene el mismo enlace que "' + hojas.get(hoja) + '".';
    else hojas.set(hoja, nombre);
    lista.push({ nombre, clave, id, gid, pestana, problema, cfg: { FILA_ENCABEZADOS: t.filaTitulos, COLUMNAS: columnas } });
  });
  if (!lista.length) throw new Error('Llena la lista TIENDAS al inicio del script, guarda y vuelve a ejecutar.');
  return lista;
}

// { ok: true, ...datos } o { ok: false, error }
function leerTienda_(t, idResultado, sistema) {
  try {
    if (t.problema) throw new Error(t.problema);
    if (t.id === idResultado) throw new Error('El enlace es el de la hoja de resultados, no el de la tienda.');
    const origen = abrirOrigen_(t.id);
    const hoja = elegirPestana_(origen, t);
    const rango = hoja.getDataRange();
    const valores = rango.getValues(), textos = rango.getDisplayValues();

    const enc = encontrarEncabezados_(textos, t.cfg);
    if (!enc) {
      mostrarEstructura_(t, origen, hoja, textos);
      throw new Error('No encontré las columnas en la pestaña "' + hoja.getName() + '". ' +
        'Mira en el registro cómo se ve la hoja y agrega pestana, filaTitulos o columnas a su línea.');
    }
    const zona = origen.getSpreadsheetTimeZone();
    const r = leerFilas_(valores, textos, enc, (d, formato) => Utilities.formatDate(d, zona, formato));
    // Una hoja vaciada por error no debe borrar lo último que se leyó
    if (!r.buenas.length) {
      throw new Error('Ninguna fila de la pestaña "' + hoja.getName() + '" tiene producto y cantidad válidos.');
    }
    const cruce = !sistema || sistema.error ? null
      : enc.mapa.id === undefined ? { error: 'No tiene columna de ID: no se puede comparar con el sistema.' }
        : comparar_(r.buenas, sistema.tiendas, t.nombre);
    return { ok: true, pestana: hoja.getName(), titulos: textos[enc.fila], enc, r, cruce };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function abrirOrigen_(id) {
  try {
    return SpreadsheetApp.openById(id);
  } catch (err) {
    throw new Error('No se pudo abrir la hoja. Causas comunes: ' +
      '(1) esta cuenta de Google no tiene acceso: ábrela en el navegador con la misma cuenta; ' +
      '(2) es un Excel (.xlsx) y no una hoja de Google. Detalle: ' + err.message);
  }
}

function elegirPestana_(ss, t) {
  const hojas = ss.getSheets();
  if (t.pestana) {
    const h = hojas.find(s => normal_(s.getName()) === normal_(t.pestana));
    if (!h) throw new Error('No existe la pestaña "' + t.pestana + '". Hay: ' + hojas.map(s => s.getName()).join(', '));
    return h;
  }
  // La pestaña que estaba abierta al copiar el enlace. Si la borraron no se
  // adivina otra: podría ser la de otro mes o la de otra bodega.
  if (t.gid) {
    const h = hojas.find(s => String(s.getSheetId()) === t.gid);
    if (!h) throw new Error('La pestaña del enlace ya no existe. Hay: ' + hojas.map(s => s.getName()).join(', '));
    return h;
  }
  return hojas.find(s => !s.isSheetHidden()) || hojas[0];
}

function mostrarEstructura_(t, ss, hoja, textos) {
  Logger.log('"' + t.nombre + '" — pestañas: ' + ss.getSheets().map(s => s.getName()).join(', ') +
    '\nPrimeras filas de "' + hoja.getName() + '":\n' + textos.slice(0, 8).map((f, i) =>
    (i + 1) + ') ' + f.map((c, j) => c ? letra_(j) + '=' + c : '').filter(Boolean).join(' | ')).join('\n'));
}

/* ── RESULTADO (en tu cuenta) ────────────────────────── */

// "numericas": columnas (desde 1) que quedan como número. El resto va como
// texto para no perder los ceros de un ID ni ejecutar una fórmula copiada.
const TABLAS = {
  resumen: {
    nombre: 'Resumen', numericas: [5, 6, 7, 8, 9, 13, 14, 15],
    titulos: ['Tienda', 'Estado', 'Datos del', 'Último intento', 'Productos', 'Unidades', 'Filas usadas',
      'Filas que no se pudieron usar', 'Productos en más de una fila', 'Pestaña', 'Columna de cantidad', 'Columna de ID',
      'ID en la hoja y el sistema', 'ID solo en la hoja', 'ID solo en el sistema', 'Detalle', 'Enviado al panel']
  },
  inventario: {
    nombre: 'Inventario', numericas: [2, 5],
    titulos: ['Tienda', 'Fila', 'ID', 'Producto', 'Cantidad', 'Lote', 'Vencimiento', 'Ubicación', 'Está en el sistema']
  },
  revisar: {
    nombre: 'Revisar', numericas: [2],
    titulos: ['Tienda', 'Fila', 'ID', 'Producto', 'Cantidad en la hoja', 'Motivo', 'Se usó']
  },
  soloSistema: { nombre: 'Solo en el sistema', numericas: [], titulos: ['Tienda', 'ID', 'Producto'] }
};
const COL_ESTADO = 1, COL_DATOS = 2, COL_INTENTO = 3, COL_DETALLE = 15, COL_ENVIO = 16;

function abrirResultado_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('RESULTADO_TIENDAS');
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (err) { /* se borró: se crea otra */ }
  }
  const ss = SpreadsheetApp.create('Inventario de tiendas');
  props.setProperty('RESULTADO_TIENDAS', ss.getId());
  return ss;
}

// Lo que dejó la ejecución anterior, por tienda. Las que ya no están en la
// lista se descartan.
function leerPrevio_(ss, lista) {
  const enLista = new Set(lista.map(t => t.clave));
  const tablas = {};
  Object.keys(TABLAS).forEach(k => {
    const porTienda = new Map(), def = TABLAS[k], sh = ss.getSheetByName(def.nombre);
    const filas = sh && sh.getLastRow() > 1 ? sh.getRange(1, 1, sh.getLastRow(), def.titulos.length).getValues() : [];
    // Con otros títulos es de otra versión del script: no se reutiliza
    if (filas.length && filas[0].join('|') === def.titulos.join('|')) {
      filas.slice(1).forEach(f => {
        const clave = normal_(f[0]);
        if (!enLista.has(clave)) return;
        if (!porTienda.has(clave)) porTienda.set(clave, []);
        porTienda.get(clave).push(f);
      });
    }
    tablas[k] = porTienda;
  });
  return {
    filas: (tabla, t) => tablas[tabla].get(t.clave) || [],
    intento: t => String(((tablas.resumen.get(t.clave) || [])[0] || [])[COL_INTENTO] || '')
  };
}

// Escribe las cuatro pestañas y devuelve una línea por tienda para el registro
function escribirTodo_(ss, lista, resultados, previo) {
  const ahora = Utilities.formatDate(new Date(), 'America/Costa_Rica', 'yyyy-MM-dd HH:mm');
  const salida = { resumen: [], inventario: [], revisar: [], soloSistema: [] };

  lista.forEach(t => {
    const res = resultados.get(t.clave);
    if (res && res.ok) {
      const { r, cruce } = res, hayCruce = cruce && !cruce.error;
      salida.resumen.push(filaResumen_(t, res, ahora));
      r.buenas.forEach(f => salida.inventario.push([t.nombre, f.fila, f.id, f.nombre, f.cantidad, f.lote, f.vencimiento, f.ubicacion,
        hayCruce ? (cruce.sistema.has(sinCeros_(f.id)) ? 'Sí' : 'No') : '']));
      r.revisar.forEach(f => salida.revisar.push([t.nombre, f.fila, f.id, f.nombre, f.visto, f.motivo, f.usada ? 'Sí' : 'No']));
      if (hayCruce) cruce.soloSistema.forEach(p => salida.soloSistema.push([t.nombre, p.id, p.producto]));
      return;
    }
    // Con error o sin turno: se conserva lo último que se leyó
    ['inventario', 'revisar', 'soloSistema'].forEach(k => previo.filas(k, t).forEach(f => salida[k].push([t.nombre].concat(f.slice(1)))));
    const fila = (previo.filas('resumen', t)[0] || TABLAS.resumen.titulos.map(() => '')).slice();
    fila[0] = t.nombre;
    if (res) {
      fila[COL_ESTADO] = fila[COL_DATOS] ? 'Error, con datos anteriores' : 'Error';
      fila[COL_INTENTO] = ahora;
      fila[COL_DETALLE] = res.error;
      fila[COL_ENVIO] = res.envio === 'Sí' ? 'Sí, el error' : res.envio;
    } else if (!fila[COL_ESTADO]) {
      fila[COL_ESTADO] = 'Pendiente';
    }
    salida.resumen.push(fila);
  });

  Object.keys(TABLAS).forEach(k => escribirTabla_(ss, TABLAS[k], salida[k]));
  // La pestaña vacía que trae todo archivo nuevo
  ss.getSheets().filter(s => s.getLastRow() === 0).forEach(s => ss.deleteSheet(s));

  return lista.map((t, i) => {
    const f = salida.resumen[i], res = resultados.get(t.clave);
    return t.nombre + ': ' + (!res ? 'sin leer en esta ejecución'
      : res.ok ? f[4] + ' productos, ' + f[5] + ' unidades' + (f[COL_DETALLE] ? '. ' + f[COL_DETALLE] : '')
        : 'ERROR. ' + res.error) + (res && res.envio.startsWith('No') ? '. NO SE ENVIÓ AL PANEL. ' + res.envio.slice(4) : '');
  });
}

function tituloColumna_(res, i) { return letra_(i) + ' (' + (res.titulos[i].replace(/\s+/g, ' ').trim() || 'sin título') + ')'; }

function dudas_(res) {
  const { mapa, dudas } = res.enc;
  return CAMPOS.filter(c => dudas[c.clave]).map(c => c.titulo + ': se usó la columna ' + tituloColumna_(res, mapa[c.clave]) +
    ', pero también podría ser ' + dudas[c.clave].map(i => tituloColumna_(res, i)).join(', ') + '.').join(' ');
}

function filaResumen_(t, res, ahora) {
  const { enc, r, cruce } = res, hayCruce = cruce && !cruce.error;
  const columna = clave => enc.mapa[clave] === undefined ? 'No encontrada' : tituloColumna_(res, enc.mapa[clave]);
  const detalle = [dudas_(res), cruce && cruce.error].filter(Boolean);
  const revisar = r.fuera || detalle.length;
  return [t.nombre, revisar ? 'Leída, revisar' : 'Leída', ahora, ahora, r.productos, r.unidades, r.buenas.length, r.fuera, r.repetidos,
    res.pestana, columna('cantidad'), columna('id'),
    hayCruce ? cruce.coinciden : '', hayCruce ? cruce.soloHoja : '', hayCruce ? cruce.soloSistema.length : '', detalle.join(' '), res.envio];
}

// Escribe encima y después limpia lo que sobra: así un fallo a medias no deja
// la hoja vacía.
function escribirTabla_(ss, def, filas) {
  const sh = ss.getSheetByName(def.nombre) || ss.insertSheet(def.nombre);
  const cols = def.titulos.length, necesarias = filas.length + 1;
  // Una pestaña nueva trae 1000 filas; más allá Google rechaza el rango
  if (sh.getMaxRows() < necesarias) sh.insertRowsAfter(sh.getMaxRows(), necesarias - sh.getMaxRows());

  sh.getRange(1, 1, 1, cols).setValues([def.titulos])
    .setFontWeight('bold').setFontColor('#ffffff').setBackground('#0d1b6e');
  sh.setFrozenRows(1);
  if (filas.length) {
    def.titulos.forEach((_, i) => {
      if (!def.numericas.includes(i + 1)) sh.getRange(2, i + 1, filas.length, 1).setNumberFormat('@');
    });
    sh.getRange(2, 1, filas.length, cols).setValues(filas.map(f => f.map(v =>
      typeof v === 'string' && /^[=+']/.test(v) ? "'" + v : v)));
  }
  const sobran = sh.getLastRow() - necesarias;
  if (sobran > 0) sh.getRange(necesarias + 1, 1, sobran, cols).clearContent();
}
