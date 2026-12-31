// ====== ESTADO GLOBAL ======
let manifiesto = [];
let faltantesSet = new Set();
let correctasSet = new Set();
let noManifestadasSet = new Set();
let guiasEscaneadas = new Map();

window.nombreRuta = "-";
window.piloto = "-";
window.bodeguero = "-";
window.horaLlegada = null;

const OBSERVACION_ESTADOS = [
  { value: 'Alterado', clase: 'obs-alterado' },
  { value: 'Buen estado', clase: 'obs-buen-estado' },
  { value: 'Incompleto', clase: 'obs-incompleto' },
  { value: 'Mal estado', clase: 'obs-mal-estado' },
];
function claseObservacion(estado) {
  const found = OBSERVACION_ESTADOS.find(o => o.value === estado);
  return found ? found.clase : '';
}

const guiaRegex = /^(CR\d{7,}$|(?:CR)?(BC|1W|2W|3W|4W)[A-Z0-9\-]+$|^\d{10}$)/i;
const rxRuta = /ruta\s*[:\-]\s*(.+)$/i;
const rxPiloto = /piloto\s*[:\-]\s*(.+)$/i;
const rxBodeguero = /bodeguero\s*[:\-]\s*(.+)$/i;

// Mismos formatos que guiaRegex, pero dentro de un texto corrido (PDF u OCR):
// 10 dígitos, CR + 7 o más dígitos, y BC/1W/2W/3W/4W con o sin CR delante.
// Un teléfono o cédula de 10 dígitos con su rótulo al lado no es una guía.
const rxNumeroRotulado = /(?<![a-záéíóúñ])(?:tel[eé]fono|tel|cel(?:ular)?|whatsapp|c[eé]dula|ced|jur[ií]dica|nit|pedido|orden)\b[^\d\n]{0,12}(?!1000)\d{10}\b/gi;
function extraerGuiasDeTexto(texto) {
  const limpio = String(texto || '').replace(rxNumeroRotulado, ' ');
  return [...new Set([
    ...(limpio.match(/\b\d{10}\b/g) || []),
    ...(limpio.match(/\bCR\d{7,}\b/gi) || []),
    ...(limpio.match(/\b(?:CR)?(?:BC|1W|2W|3W|4W)[A-Z0-9\-]{4,}\b/gi) || []),
  ])];
}

// cambio (opcional): { guia, norm } de la lectura recién hecha; con él se
// actualizan solo sus filas y no la tabla completa
function updateStats(cambio) {
  const dashTotal = document.getElementById('dashTotal');
  const dashCorrectas = document.getElementById('dashCorrectas');
  const dashFaltantes = document.getElementById('dashFaltantes');
  const dashNoManif = document.getElementById('dashNoManif');
  const dashRepetidas = document.getElementById('dashRepetidas');
  if (dashTotal) dashTotal.textContent = manifiesto.length;
  if (dashCorrectas) dashCorrectas.textContent = correctasSet.size;
  if (dashFaltantes) dashFaltantes.textContent = faltantesSet.size;
  if (dashNoManif) dashNoManif.textContent = noManifestadasSet.size;
  const repetidasCount = Array.from(guiasEscaneadas.values()).filter(d => d.veces > 1).length;
  if (dashRepetidas) dashRepetidas.textContent = repetidasCount;
  updateProgressBar();
  if (!cambio || !actualizarFilasEscaneo(cambio)) renderTablaGuias();
}

// Guía del manifiesto por su forma normalizada. El índice se arma una vez por
// manifiesto (cada carga o restauración crea un arreglo nuevo).
let indiceManifiesto = { de: null, guias: new Map() };
function buscarEnManifiesto(norm) {
  if (indiceManifiesto.de !== manifiesto) {
    const guias = new Map();
    manifiesto.forEach(g => { const n = normalizarGuia(g); if (!guias.has(n)) guias.set(n, g); });
    indiceManifiesto = { de: manifiesto, guias };
  }
  return indiceManifiesto.guias.get(norm);
}

function updateProgressBar() {
  const total = manifiesto.length;
  const escaneadas = correctasSet.size;
  const porcentaje = total > 0 ? Math.floor((escaneadas / total) * 100) : 0;
  const progressPercentage = document.getElementById('progressPercentage');
  const progressFill = document.getElementById('progressFill');
  const progressScanned = document.getElementById('progressScanned');
  const progressTotal = document.getElementById('progressTotal');
  if (progressPercentage) progressPercentage.textContent = `${porcentaje}%`;
  if (progressFill) progressFill.style.width = `${porcentaje}%`;
  if (progressScanned) progressScanned.textContent = `${escaneadas} escaneadas`;
  if (progressTotal) progressTotal.textContent = `de ${total} totales`;
  // Visual: azul por debajo de 100%, verde y título "completo" al terminar.
  const progressContainer = progressFill ? progressFill.closest('.progress-container') : null;
  if (progressContainer) {
    const completo = total > 0 && escaneadas >= total;
    progressContainer.classList.toggle('is-complete', completo);
    const title = progressContainer.querySelector('.progress-title');
    if (title) title.innerHTML = completo ? '<svg class="progress-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>Manifiesto completo' : 'Progreso de escaneo';
  }
}

function normalizarGuia(guia) {
  if (!guia) return guia;
  guia = guia.toUpperCase().trim();
  if (guia.startsWith('CR') && /^CR\d+$/.test(guia)) return guia;
  if (/^\d{10}$/.test(guia)) return guia;
  const regexPrefijo = /^CR?(BC|1W|2W|3W|4W)([A-Z0-9]+)/i;
  const matchPrefijo = guia.match(regexPrefijo);
  if (matchPrefijo) return (matchPrefijo[1] + matchPrefijo[2]).replace(/([A-Z]{2}\d{3})$/, "");
  const regexNormal = /^(BC|1W|2W|3W|4W)[A-Z0-9\-]+$/i;
  if (regexNormal.test(guia)) return guia;
  const regexOriginal = /(?:CR)?(BC|1W|2W|3W|4W)([A-Z0-9\-]+)/i;
  const matchOriginal = guia.match(regexOriginal);
  if (matchOriginal) return matchOriginal[1] + matchOriginal[2];
  return guia;
}

function onScanEnter(e) {
  if (e.key !== "Enter") return;
  let guia = e.target.value.trim();
  if (!guia) return;
  e.target.value = "";
  const guiaNormalizada = normalizarGuia(guia);
  const ahora = new Date();
  const hora = ahora.toLocaleTimeString();
  if (!window.horaLlegada) window.horaLlegada = ahora;
  if (!guiasEscaneadas.has(guiaNormalizada)) {
    const empleadoSel = document.getElementById('empleadoSelect');
    const transportadoraSel = document.getElementById('transportadoraSelect');
    const mensajeroInput = document.getElementById('mensajeroInput');
    guiasEscaneadas.set(guiaNormalizada, {
      veces: 1,
      timestamps: [hora],
      primeraVez: hora,
      ultimaVez: hora,
      empleado: empleadoSel ? empleadoSel.value : '',
      transportadora: transportadoraSel ? transportadoraSel.value : '',
      mensajero: mensajeroInput ? mensajeroInput.value.trim() : '',
    });
  } else {
    const datos = guiasEscaneadas.get(guiaNormalizada);
    datos.veces++;
    datos.timestamps.push(hora);
    datos.ultimaVez = hora;
  }
  const guiaEnManifiesto = buscarEnManifiesto(guiaNormalizada);
  if (guiaEnManifiesto) {
    if (faltantesSet.has(guiaEnManifiesto)) {
      correctasSet.add(guiaEnManifiesto);
      faltantesSet.delete(guiaEnManifiesto);
    }
  } else {
    noManifestadasSet.add(guia);
  }
  updateStats({ guia: guiaEnManifiesto || guia, norm: guiaNormalizada });
}

// Extrae guías y metadatos de ruta desde un Excel de manifiesto ya parseado
function processExcelManifest(rows) {
  const infoRuta = document.getElementById("infoRuta");
  const infoPiloto = document.getElementById("infoPiloto");
  const infoBodeguero = document.getElementById("infoBodeguero");

  const cells = rows.flat().map(x => (x ? String(x).trim() : "")).filter(Boolean);

  // Extraer metadatos
  for (const c of cells) {
    if (rxRuta.test(c) && window.nombreRuta === "-") {
      window.nombreRuta = c.match(rxRuta)[1].trim();
    }
    if (rxPiloto.test(c) && window.piloto === "-") {
      window.piloto = c.match(rxPiloto)[1].trim();
    }
    if (rxBodeguero.test(c) && window.bodeguero === "-") {
      window.bodeguero = c.match(rxBodeguero)[1].trim();
    }
  }

  if (infoRuta) infoRuta.textContent = window.nombreRuta;
  if (infoPiloto) infoPiloto.textContent = window.piloto;
  if (infoBodeguero) infoBodeguero.textContent = window.bodeguero;

  // Extraer guías
  const guias = cells.filter(val => guiaRegex.test(val)).map(guia => normalizarGuia(guia));

  if (guias.length > 0) notify(`Excel: ${guias.length} guías encontradas`, 'success');
  else notify('No se encontraron guías en el Excel. Revisa que sea el archivo correcto.', 'error', 8000);

  return guias;
}

// Renderiza una página de PDF a canvas, con rotación opcional (usado por el OCR)
async function renderPdfPageToCanvas(page, rotation = 0) {
  const viewport = page.getViewport({ scale: 2.0, rotation });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return canvas;
}

// Extrae el texto de una página de PDF: primero texto nativo, si no alcanza usa OCR (con reintento rotado 180°)
async function extractPdfPageText(page, pageIndex) {
  const textContent = await page.getTextContent();
  let pageText = textContent.items.map(item => item.str).join(' ').trim();

  if (pageText.length >= 30) return { pageText, usedOCR: false };

  notify(`Página ${pageIndex}: usando OCR...`, 'info');

  if (typeof Tesseract === 'undefined') {
    console.warn("Tesseract no disponible");
    return { pageText, usedOCR: true };
  }

  try {
    let canvas = await renderPdfPageToCanvas(page, 0);
    let result = await Tesseract.recognize(canvas, 'spa');
    pageText = result.data.text;

    // Si no encontró guías, intentar rotado 180°
    const guiasEnPagina = extraerGuiasDeTexto(pageText);
    if (guiasEnPagina.length === 0) {
      notify(`Página ${pageIndex}: reintentando rotada 180°...`, 'info');
      canvas = await renderPdfPageToCanvas(page, 180);
      result = await Tesseract.recognize(canvas, 'spa');
      const pageText180 = result.data.text;
      const guias180 = extraerGuiasDeTexto(pageText180);
      if (guias180.length > guiasEnPagina.length) {
        pageText = pageText180;
      }
    }
  } catch (ocrErr) {
    console.warn(`OCR falló en página ${pageIndex}:`, ocrErr);
    pageText = '';
  }

  return { pageText, usedOCR: true };
}

// Procesa un PDF de manifiesto: extrae texto (nativo u OCR) de cada página y busca guías por patrones.
// esVigente() pasa a false si se eligió otro archivo: se deja de procesar y de avisar.
async function processPdfManifest(pdfData, esVigente = () => true) {
  notify('Cargando PDF...', 'info');

  // Asegurar PDF.js cargado con worker correcto
  if (typeof pdfjsLib === 'undefined') {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.min.js';
      script.onload = resolve;
      script.onerror = () => reject(new Error('No se pudo cargar PDF.js'));
      document.head.appendChild(script);
    });
  }
  // Siempre asignar el worker (puede no estar seteado)
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';

  let guias = [];
  try {
    const pdf = await pdfjsLib.getDocument({ data: pdfData, isEvalSupported: false }).promise;
    const totalPaginas = pdf.numPages;

    let textoCompleto = '';
    let usandoOCR = false;

    for (let i = 1; i <= totalPaginas; i++) {
      if (!esVigente()) return [];
      notify(`Procesando página ${i} de ${totalPaginas}...`, 'info');
      const page = await pdf.getPage(i);
      const { pageText, usedOCR } = await extractPdfPageText(page, i);
      if (usedOCR) usandoOCR = true;
      textoCompleto += pageText + '\n';
    }

    if (!esVigente()) return [];
    guias = extraerGuiasDeTexto(textoCompleto);

    if (guias.length === 0) {
      const detalle = usandoOCR
        ? 'El OCR no reconoció guías. El PDF puede estar muy borroso o inclinado.'
        : 'No se encontraron guías con los patrones conocidos (10 dígitos, CR..., BC..., etc).';
      notify(`${detalle}`, 'warning', 8000);
    } else {
      notify(`PDF: ${guias.length} guías encontradas${usandoOCR ? ' (vía OCR)' : ''}`, 'success');
    }

  } catch (pdfError) {
    if (!esVigente()) return [];
    console.error("Error al procesar PDF:", pdfError);
    notify(`Error al leer el PDF: ${pdfError.message}`, 'error', 8000);
    guias = [];
  }

  return guias;
}

// Cada archivo elegido toma un número: si se elige otro antes de que el primero
// termine (PDF largo u OCR), el primero se descarta aunque termine después.
let cargaVigente = 0;

async function handleFile(event) {
  const file = event.target.files[0];
  if (!file) return;

  const fileExtension = file.name.split('.').pop().toLowerCase();
  const isPDF = fileExtension === 'pdf';
  const isExcel = ['xls', 'xlsx'].includes(fileExtension);

  if (!isPDF && !isExcel) {
    notify('Formato no soportado. Usa .xls, .xlsx o .pdf', 'error');
    return;
  }

  const carga = ++cargaVigente;
  const esVigente = () => carga === cargaVigente;

  // El estado no se toca hasta tener un manifiesto con guías: un archivo
  // dañado, vacío o equivocado deja el anterior y su avance como estaban.
  const pintarRuta = datos => {
    window.nombreRuta = datos.ruta;
    window.piloto = datos.piloto;
    window.bodeguero = datos.bodeguero;
    [["infoRuta", datos.ruta], ["infoPiloto", datos.piloto], ["infoBodeguero", datos.bodeguero]].forEach(([id, v]) => {
      const el = document.getElementById(id);
      if (el) el.textContent = v;
    });
  };
  const cargaFallida = () => {
    if (manifiesto.length > 0) notify('Se mantiene el manifiesto anterior', 'info');
    if (typeof window.alFallarCargaManifiesto === 'function') window.alFallarCargaManifiesto();
  };

  const reader = new FileReader();

  reader.onload = async function(e) {
    if (!esVigente()) return;
    const rutaAnterior = { ruta: window.nombreRuta, piloto: window.piloto, bodeguero: window.bodeguero };
    try {
      let guias = [];
      let rutaNueva = { ruta: '-', piloto: '-', bodeguero: '-' };

      if (isExcel) {
        // ====== PROCESAR EXCEL (todas las hojas del libro) ======
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: "array" });
        const rows = workbook.SheetNames.flatMap(nombreHoja =>
          XLSX.utils.sheet_to_json(workbook.Sheets[nombreHoja], { header: 1 })
        );
        pintarRuta(rutaNueva);
        guias = processExcelManifest(rows);
        rutaNueva = { ruta: window.nombreRuta, piloto: window.piloto, bodeguero: window.bodeguero };
        pintarRuta(rutaAnterior);
      } else if (isPDF) {
        // ====== PROCESAR PDF CON OCR (VERSIÓN ROBUSTA) ======
        const pdfData = new Uint8Array(e.target.result);
        guias = await processPdfManifest(pdfData, esVigente);
        if (!esVigente()) return;
      }

      if (guias.length === 0) {
        cargaFallida();
        return;
      }

      // manifiesto-sesion.js guarda aquí el estado anterior ("Mantener el anterior")
      if (typeof window.antesDeReemplazarManifiesto === 'function') window.antesDeReemplazarManifiesto();
      pintarRuta(rutaNueva);
      window.horaLlegada = null;
      guiasEscaneadas.clear();
      Object.keys(observacionesGuias).forEach(k => delete observacionesGuias[k]);

      // Actualizar estado global
      manifiesto = [...new Set(guias.map(g => normalizarGuia(g)))];
      faltantesSet = new Set(manifiesto);
      correctasSet.clear();
      noManifestadasSet.clear();

      updateStats();

      if (manifiesto.length > 0) {
        notify(`Manifiesto cargado con ${manifiesto.length} guías.`, 'success');
      }

      const scanInputField = document.getElementById("scanInput");
      if (scanInputField) scanInputField.focus();

    } catch (error) {
      console.error("Error general:", error);
      if (!esVigente()) return;
      notify('Error al procesar el archivo.', 'error');
      cargaFallida();
    }
  };

  reader.onerror = function() {
    if (!esVigente()) return;
    notify("Error al leer el archivo.", 'error');
    cargaFallida();
  };

  reader.readAsArrayBuffer(file);
}

// ====== MODALES Y TOAST ======

function abrirModalFaltantes() {
  const modal = document.getElementById('faltantesModal');
  const lista = document.getElementById('faltantesList');
  const total = document.getElementById('modalTotal');
  if (!modal) return;
  if (total) total.textContent = faltantesSet.size;
  if (lista) {
    lista.innerHTML = faltantesSet.size === 0 ? '<div><p>No hay guías faltantes</p></div>' : 
      Array.from(faltantesSet).map(g => `<div class="faltante-item"><span class="faltante-number">${esc(g)}</span><button class="btn-action btn-marcar" onclick="marcarComoEscaneada('${esc(g.replace(/'/g,"\\'"))}')"><i class="fas fa-check"></i> Marcar</button></div>`).join('');
  }
  modal.style.display = 'block';
}

function cerrarModalFaltantes() { document.getElementById('faltantesModal') && (document.getElementById('faltantesModal').style.display = 'none'); }
function marcarComoEscaneada(guia) {
  if (faltantesSet.has(guia)) { correctasSet.add(guia); faltantesSet.delete(guia); updateStats(); abrirModalFaltantes(); notify(`${guia} marcada`, 'success'); }
}
function abrirModalNoManifestadas() {
  const modal = document.getElementById('noManifestadasModal');
  const lista = document.getElementById('noManifestadasList');
  const total = document.getElementById('modalTotalNoManif');
  if (!modal) return;
  if (total) total.textContent = noManifestadasSet.size;
  if (lista) lista.innerHTML = noManifestadasSet.size === 0 ? '<div><p>No hay guías no manifestadas</p></div>' : Array.from(noManifestadasSet).map(g => `<div>${esc(g)}</div>`).join('');
  modal.style.display = 'block';
}
function cerrarModalNoManifestadas() { document.getElementById('noManifestadasModal') && (document.getElementById('noManifestadasModal').style.display = 'none'); }
function abrirModalRepetidas() {
  const modal = document.getElementById('repetidasModal');
  const lista = document.getElementById('repetidasList');
  const total = document.getElementById('modalTotalRepetidas');
  if (!modal) return;
  const repetidas = Array.from(guiasEscaneadas.entries()).filter(([_, d]) => d.veces > 1);
  if (total) total.textContent = repetidas.length;
  if (lista) lista.innerHTML = repetidas.length === 0 ? '<div><p>No hay guías repetidas</p></div>' : repetidas.map(([g, d]) => `<div><strong>${esc(g)}</strong> - ${d.veces} veces</div>`).join('');
  modal.style.display = 'block';
}
function cerrarModalRepetidas() { document.getElementById('repetidasModal') && (document.getElementById('repetidasModal').style.display = 'none'); }
function copiarFaltantes() { navigator.clipboard.writeText(Array.from(faltantesSet).join('\n')); notify('Lista copiada', 'success'); }
function copiarNoManifestadas() { navigator.clipboard.writeText(Array.from(noManifestadasSet).join('\n')); notify('Lista copiada', 'success'); }
function copiarRepetidas() { navigator.clipboard.writeText(Array.from(guiasEscaneadas.entries()).filter(([_, d]) => d.veces > 1).map(([g, d]) => `${g} (${d.veces})`).join('\n')); notify('Lista copiada', 'success'); }

// ====== HISTORIAL ======
const HISTORIAL_KEY = STORAGE_KEYS.MANIFIESTO_HISTORIAL;
function guardarEnHistorial(tipo, datos) {
  if (!['comparativo', 'guia'].includes(tipo)) return;
  const historial = JSON.parse(localStorage.getItem(HISTORIAL_KEY) || '[]');
  historial.unshift({ id: Date.now(), tipo, fecha: new Date().toLocaleString(), datos });
  if (historial.length > 50) historial.pop();
  localStorage.setItem(HISTORIAL_KEY, JSON.stringify(historial));
}
function obtenerHistorial() { return JSON.parse(localStorage.getItem(HISTORIAL_KEY) || '[]'); }
function abrirModalHistorial() {
  const historial = obtenerHistorial();
  const lista = document.getElementById('historialList');
  if (lista) lista.innerHTML = historial.length === 0 ? '<p>No hay historial</p>' : historial.map(h => `<div><strong>${h.tipo.toUpperCase()}</strong> - ${h.fecha}<br>${JSON.stringify(h.datos)}</div>`).join('');
  const modal = document.getElementById('historialModal');
  if (modal) modal.style.display = 'block';
}
function cerrarModalHistorial() { const m = document.getElementById('historialModal'); if (m) m.style.display = 'none'; }
/* Antes: usaba el confirm() nativo del navegador, ignorando el modal
   custom #confirmModal que ya existía en el HTML pero nunca se abría.
   Ahora: un solo mecanismo de confirmación, el modal custom. */
function limpiarHistorialConfirm() {
  const cnt = document.getElementById('confirmCount');
  if (cnt) cnt.textContent = obtenerHistorial().length;
  const m = document.getElementById('confirmModal');
  if (m) m.style.display = 'block';
}
function limpiarHistorial() { localStorage.removeItem(HISTORIAL_KEY); notify('Historial eliminado', 'success'); cerrarConfirmModal(); cerrarModalHistorial(); }
function cerrarConfirmModal() { const m = document.getElementById('confirmModal'); if (m) m.style.display = 'none'; }

// ====== COMPARATIVO ======
// CSS estático del reporte comparativo impreso (sin interpolación de variables)
function buildComparativoCss() {
  return `
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family: 'Segoe UI', sans-serif; background:#f0f2f5; color:#333; }

    .page { max-width:900px; margin:0 auto; background:white; }

    /* HEADER */
    .report-header {
      background: linear-gradient(135deg, #0e15d3, #7a9df3);
      color:white; padding:30px 40px;
      display:flex; justify-content:space-between; align-items:center;
    }
    .report-header h1 { font-size:22px; font-weight:700; margin-bottom:4px; }
    .report-header .sub { font-size:13px; opacity:0.85; }
    .report-header .fecha { font-size:12px; opacity:0.75; margin-top:6px; }
    .badge-ruta {
      background:rgba(255,255,255,0.2); border:1px solid rgba(255,255,255,0.4);
      padding:8px 16px; border-radius:20px; font-size:13px; font-weight:600;
    }

    /* INFO RUTA */
    .info-bar {
      background:#f8f9fa; border-bottom:1px solid #e9ecef;
      display:flex; gap:0; padding:0;
    }
    .info-bar-item {
      flex:1; padding:14px 20px; border-right:1px solid #e9ecef;
      display:flex; flex-direction:column; gap:2px;
    }
    .info-bar-item:last-child { border-right:none; }
    .info-bar-item .label { font-size:11px; color:#888; text-transform:uppercase; letter-spacing:.5px; }
    .info-bar-item .value { font-size:14px; font-weight:600; color:#333; }

    /* TARJETAS MÉTRICAS */
    .metrics { display:grid; grid-template-columns:repeat(4,1fr); gap:0; border-bottom:1px solid #e9ecef; }
    .metric {
      padding:24px 20px; text-align:center; border-right:1px solid #e9ecef;
    }
    .metric:last-child { border-right:none; }
    .metric .num { font-size:36px; font-weight:800; line-height:1; }
    .metric .lbl { font-size:12px; margin-top:6px; opacity:0.8; font-weight:500; text-transform:uppercase; letter-spacing:.5px; }
    .metric.total  { background:#eef2ff; color:#0e15d3; }
    .metric.ok     { background:#f0fdf4; color:#198754; }
    .metric.warn   { background:#fffbeb; color:#d97706; }
    .metric.danger { background:#fff1f2; color:#dc3545; }

    /* BARRA PROGRESO */
    .progress-section { padding:20px 40px; border-bottom:1px solid #e9ecef; }
    .progress-label { display:flex; justify-content:space-between; font-size:13px; margin-bottom:8px; font-weight:600; }
    .progress-track { height:12px; background:#e9ecef; border-radius:6px; overflow:hidden; }
    .progress-bar { height:100%; border-radius:6px; background:linear-gradient(90deg,#198754,#20c997); transition:width .5s; }

    /* SECCIONES DE TABLA */
    .section { padding:30px 40px; border-bottom:1px solid #e9ecef; }
    .section-title {
      font-size:15px; font-weight:700; margin-bottom:16px;
      display:flex; align-items:center; gap:8px;
    }
    .section-title .dot { width:10px; height:10px; border-radius:50%; display:inline-block; }

    table { width:100%; border-collapse:collapse; font-size:13px; }
    thead th {
      background:#f1f3f9; padding:10px 14px; text-align:left;
      font-size:11px; text-transform:uppercase; letter-spacing:.5px;
      color:#666; border-bottom:2px solid #e0e4ef;
    }
    tbody tr:nth-child(even) { background:#fafbfc; }
    tbody td { padding:9px 14px; border-bottom:1px solid #f0f0f0; }

    /* BOTÓN IMPRIMIR */
    .print-bar {
      position:sticky; top:0; z-index:100;
      background:white; border-bottom:2px solid #e9ecef;
      padding:12px 40px; display:flex; justify-content:flex-end; gap:10px;
      box-shadow:0 2px 8px rgba(0,0,0,0.08);
    }
    .btn-print {
      display:inline-flex; align-items:center; gap:8px;
      padding:10px 24px; border:none; border-radius:8px;
      font-size:14px; font-weight:600; cursor:pointer;
      background:linear-gradient(135deg,#0e15d3,#7a9df3); color:white;
      box-shadow:0 4px 12px rgba(14,21,211,0.3);
      transition:all .2s;
    }
    .btn-print:hover { transform:translateY(-2px); box-shadow:0 6px 16px rgba(14,21,211,0.4); }
    .btn-close {
      display:inline-flex; align-items:center; gap:8px;
      padding:10px 20px; border:2px solid #e9ecef; border-radius:8px;
      font-size:14px; font-weight:600; cursor:pointer;
      background:white; color:#666; transition:all .2s;
    }
    .btn-close:hover { background:#f8f9fa; }

    /* FOOTER */
    .report-footer {
      padding:20px 40px; text-align:center;
      font-size:11px; color:#aaa; background:#f8f9fa;
    }

    @media print {
      .print-bar { display:none !important; }
      body { background:white; }
      .page { max-width:100%; }
    }
  `;
}

// Arma las filas de las 3 tablas del reporte comparativo (manifestadas vs escaneadas, no manifestadas, faltantes)
function buildComparativoRows(manifestadas, pistoleadas, noManif, faltantes) {
  const maxLen = Math.max(manifestadas.length, pistoleadas.length);

  let filasComparativo = '';
  for (let i = 0; i < maxLen; i++) {
    const esCorrecta = pistoleadas[i] && correctasSet.has(pistoleadas[i]);
    filasComparativo += `<tr>
      <td>${manifestadas[i] ? esc(manifestadas[i]) : '<span style="color:#aaa">—</span>'}</td>
      <td style="color:${esCorrecta ? '#198754' : '#dc3545'}; font-weight:600">${pistoleadas[i] ? esc(pistoleadas[i]) : '<span style="color:#aaa">—</span>'}</td>
    </tr>`;
  }

  const filasNoManif = noManif.length === 0
    ? '<tr><td colspan="2" style="text-align:center;color:#aaa;padding:20px">Ninguna guía fuera de manifiesto</td></tr>'
    : noManif.map((g, i) => `<tr><td style="color:#666">${i+1}</td><td style="color:#dc3545;font-weight:600">${esc(g)}</td></tr>`).join('');

  const filasFaltantes = faltantes.length === 0
    ? '<tr><td colspan="2" style="text-align:center;color:#aaa;padding:20px">Todas las guías fueron escaneadas</td></tr>'
    : faltantes.map((g, i) => `<tr><td style="color:#666">${i+1}</td><td style="color:#e67e00;font-weight:600">${esc(g)}</td></tr>`).join('');

  return { filasComparativo, filasNoManif, filasFaltantes };
}

function openComparativoWindow() {
  const ahora = new Date();
  const fecha = ahora.toLocaleDateString('es-CR', { weekday:'long', year:'numeric', month:'long', day:'numeric' });
  const hora = ahora.toLocaleTimeString();
  const manifestadas = manifiesto.slice();
  const pistoleadas = Array.from(correctasSet);
  const noManif = Array.from(noManifestadasSet);
  const faltantes = Array.from(faltantesSet);

  guardarEnHistorial('comparativo', { total: manifiesto.length, correctas: correctasSet.size, faltantes: faltantesSet.size, noManifestadas: noManifestadasSet.size, ruta: window.nombreRuta });

  const { filasComparativo, filasNoManif, filasFaltantes } = buildComparativoRows(manifestadas, pistoleadas, noManif, faltantes);

  const porcentaje = manifiesto.length > 0 ? Math.round((correctasSet.size / manifiesto.length) * 100) : 0;

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>Reporte Comparativo — ${esc(window.nombreRuta)}</title>
  <style>${buildComparativoCss()}</style>
</head>
<body>
<div class="page">

  <!-- Barra de imprimir -->
  <div class="print-bar">
    <button class="btn-close" onclick="window.close()">✕ Cerrar</button>
    <button class="btn-print" onclick="window.print()">Imprimir Reporte</button>
  </div>

  <!-- Encabezado -->
  <div class="report-header">
    <div>
      <h1>Reporte Comparativo de Manifiesto</h1>
      <div class="sub">Efficommerce — Transportadora</div>
      <div class="fecha">${fecha} &nbsp;|&nbsp; ${hora}</div>
    </div>
    <div class="badge-ruta">Ruta: ${esc(window.nombreRuta)}</div>
  </div>

  <!-- Info ruta -->
  <div class="info-bar">
    <div class="info-bar-item">
      <span class="label">Piloto</span>
      <span class="value">${esc(window.piloto)}</span>
    </div>
    <div class="info-bar-item">
      <span class="label">Bodeguero</span>
      <span class="value">${esc(window.bodeguero)}</span>
    </div>
    <div class="info-bar-item">
      <span class="label">Fecha generación</span>
      <span class="value">${ahora.toLocaleDateString()}</span>
    </div>
    <div class="info-bar-item">
      <span class="label">Hora</span>
      <span class="value">${hora}</span>
    </div>
  </div>

  <!-- Métricas -->
  <div class="metrics">
    <div class="metric total">
      <div class="num">${manifiesto.length}</div>
      <div class="lbl">Total Manifiesto</div>
    </div>
    <div class="metric ok">
      <div class="num">${correctasSet.size}</div>
      <div class="lbl">Correctas</div>
    </div>
    <div class="metric warn">
      <div class="num">${faltantesSet.size}</div>
      <div class="lbl">Faltantes</div>
    </div>
    <div class="metric danger">
      <div class="num">${noManifestadasSet.size}</div>
      <div class="lbl">No Manifestadas</div>
    </div>
  </div>

  <!-- Progreso -->
  <div class="progress-section">
    <div class="progress-label">
      <span>Progreso de entrega</span>
      <span>${porcentaje}% completado</span>
    </div>
    <div class="progress-track">
      <div class="progress-bar" style="width:${porcentaje}%"></div>
    </div>
  </div>

  <!-- Tabla comparativo -->
  <div class="section">
    <div class="section-title">
      <span class="dot" style="background:#0e15d3"></span>
      Guías Manifestadas vs Escaneadas
    </div>
    <table>
      <thead><tr><th>Manifestadas</th><th>Escaneadas</th></tr></thead>
      <tbody>${filasComparativo}</tbody>
    </table>
  </div>

  <!-- Guías No Manifestadas -->
  <div class="section">
    <div class="section-title">
      <span class="dot" style="background:#dc3545"></span>
      Guías No Manifestadas (${noManif.length})
      <span style="font-size:12px;color:#888;font-weight:400">— escaneadas pero no estaban en el manifiesto</span>
    </div>
    <table>
      <thead><tr><th>#</th><th>Número de Guía</th></tr></thead>
      <tbody>${filasNoManif}</tbody>
    </table>
  </div>

  <!-- Guías Faltantes -->
  <div class="section">
    <div class="section-title">
      <span class="dot" style="background:#d97706"></span>
      Guías Faltantes (${faltantes.length})
      <span style="font-size:12px;color:#888;font-weight:400">— en el manifiesto pero no escaneadas</span>
    </div>
    <table>
      <thead><tr><th>#</th><th>Número de Guía</th></tr></thead>
      <tbody>${filasFaltantes}</tbody>
    </table>
  </div>

  <div class="report-footer">
    Generado por Sistema de Gestión de Manifiestos — Efficommerce Transportadora
  </div>

</div>
</body></html>`;

  const win = window.open("", "_blank");
  win.document.write(html);
  win.document.close();
}

// ====== BUSCADOR DE TABLA ======

const filtrarTablaDebounced = debounce(function(query) {
  const btnLimpiar = document.getElementById('btnLimpiarBusqueda');
  if (btnLimpiar) btnLimpiar.style.display = query ? 'block' : 'none';

  const term = query.trim().toLowerCase();
  const filas = document.querySelectorAll('#guiasTableBody tr');

  let visibles = 0;
  filas.forEach(tr => {
    // Ignorar fila vacía
    if (tr.querySelector('.tabla-vacia')) { tr.style.display = ''; return; }

    const celdaGuia = tr.querySelector('td:nth-child(2)');
    if (!celdaGuia) return;

    const textoGuia = celdaGuia.textContent.trim().toLowerCase();
    const coincide = !term || textoGuia.includes(term);

    tr.style.display = coincide ? '' : 'none';
    if (coincide) {
      visibles++;
      // Resaltar si hay búsqueda activa
      if (term) tr.classList.add('fila-highlight');
      else tr.classList.remove('fila-highlight');
    } else {
      tr.classList.remove('fila-highlight');
    }
  });

  // Actualizar contador con resultados filtrados
  const contador = document.getElementById('tablaContador');
  if (contador) {
    const total = Array.from(filas).filter(tr => !tr.querySelector('.tabla-vacia')).length;
    contador.textContent = term ? `${visibles} de ${total}` : total;
  }
}, 200);
function filtrarTabla(query) { filtrarTablaDebounced(query); }

function limpiarBusqueda() {
  const input = document.getElementById('tablaBuscador');
  if (input) { input.value = ''; input.focus(); }
  filtrarTabla('');
}

// ====== TABLA DE GUÍAS ======

// Fila <tr> de cada guía en la tabla, para actualizarla sin repintar todas
const filasPorGuia = new Map();

// Estado de observaciones (condición del paquete): guia -> estado ('', 'Alterado', 'Buen estado', 'Incompleto', 'Mal estado')
const observacionesGuias = {};

// Íconos de las insignias de estado (solo presentación)
const ICONO_INSIGNIA = (() => {
  const svg = d => `<svg class="badge-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  return {
    correcta: svg('<path d="M20 6 9 17l-5-5"/>'),
    nomanif:  svg('<path d="M18 6 6 18M6 6l12 12"/>'),
    faltante: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    repetida: svg('<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>'),
  };
})();

// Insignia extra "Repetida ×N" para guías escaneadas más de una vez. Solo lee
// guiasEscaneadas (mismo criterio veces > 1 que la tarjeta de Repetidas).
function insigniaRepetidaHTML(guia) {
  const datos = guiasEscaneadas.get(guia) || guiasEscaneadas.get(normalizarGuia(guia));
  if (!datos || datos.veces <= 1) return '';
  return ` <span class="badge-estado badge-repetida">${ICONO_INSIGNIA.repetida}Repetida ×${datos.veces}</span>`;
}

function renderTablaGuias() {
  const tbody = document.getElementById('guiasTableBody');
  const contador = document.getElementById('tablaContador');
  if (!tbody) return;

  // Limpiar buscador al re-renderizar
  const buscador = document.getElementById('tablaBuscador');
  if (buscador && buscador.value) { buscador.value = ''; }
  const btnLimpiar = document.getElementById('btnLimpiarBusqueda');
  if (btnLimpiar) btnLimpiar.style.display = 'none';

  filasPorGuia.clear();

  // Construir lista unificada:
  // 1) Guías escaneadas (correctas + no manifestadas) — tienen hora de escaneo
  // 2) Faltantes — en manifiesto pero no escaneadas
  const filas = [];

  // Correctas
  for (const g of correctasSet) {
    const datos = guiasEscaneadas.get(g) || guiasEscaneadas.get(normalizarGuia(g));
    filas.push({
      guia: g,
      estado: 'correcta',
      hora: datos ? datos.primeraVez : '-'
    });
  }

  // No manifestadas
  for (const g of noManifestadasSet) {
    const datos = guiasEscaneadas.get(normalizarGuia(g));
    filas.push({
      guia: g,
      estado: 'nomanif',
      hora: datos ? datos.primeraVez : '-'
    });
  }

  // Faltantes
  for (const g of faltantesSet) {
    filas.push({
      guia: g,
      estado: 'faltante',
      hora: '-'
    });
  }

  if (contador) contador.textContent = filas.length;

  if (filas.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="tabla-vacia">${estadoVacio({ icono: 'escaner', titulo: 'Sin guías todavía', texto: 'Carga un manifiesto y escanea guías para verlas aquí' })}</td></tr>`;
    return;
  }

  tbody.innerHTML = filas.map(filaGuiaHTML).join('');
  [...tbody.rows].forEach((tr, i) => filasPorGuia.set(filas[i].guia, tr));
}

function filaGuiaHTML(f, i) {
    const badgeClass = f.estado === 'correcta' ? 'badge-correcta' :
                       f.estado === 'nomanif'  ? 'badge-nomanif'  : 'badge-faltante';
    const badgeText  = f.estado === 'correcta' ? `${ICONO_INSIGNIA.correcta}Correcta` :
                       f.estado === 'nomanif'  ? `${ICONO_INSIGNIA.nomanif}No manifestada` : `${ICONO_INSIGNIA.faltante}Faltante`;
    const obsActual = observacionesGuias[f.guia] || 'Buen estado';
    const opciones = OBSERVACION_ESTADOS.map(o =>
      `<option value="${o.value}" ${obsActual === o.value ? 'selected' : ''}>${o.value}</option>`
    ).join('');
    // data-label: en celular cada fila se muestra como tarjeta (ver manifiesto.css)
    return `<tr>
      <td class="col-num" data-label="#" style="color:#6b6b6b;font-size:12px;">${i + 1}</td>
      <td class="col-guia" data-label="Número de guía" style="font-family:monospace;font-weight:600;letter-spacing:.5px;">${esc(f.guia)}</td>
      <td class="col-estado" data-label="Estado"><span class="badge-estado ${badgeClass}">${badgeText}</span>${insigniaRepetidaHTML(f.guia)}</td>
      <td class="col-hora" data-label="Hora de escaneo" style="color:#6b6b6b;font-size:12px;">${esc(f.hora)}</td>
      <td class="col-obs" data-label="Observaciones" style="text-align:center;">
        <select class="obs-select ${claseObservacion(obsActual)}" aria-label="Observaciones de la guía ${esc(f.guia)}"
          onchange="setObservacion('${esc(f.guia.replace(/'/g,"\\'"))}', this.value, this)">
          ${opciones}
        </select>
      </td>
    </tr>`;
}

// Tras una lectura cambia una sola fila (o las de la misma guía leída en otro
// formato): se reemplaza y se mueve a su lugar, sin repintar la tabla. El
// orden es el de renderTablaGuias: correctas, no manifestadas y faltantes.
// Devuelve la fila leída, o null si hace falta el pintado completo.
function actualizarFilasEscaneo({ guia, norm }) {
  const tbody = document.getElementById('guiasTableBody');
  if (!tbody || document.getElementById('tablaBuscador')?.value) return null; // con búsqueda: el pintado completo la limpia
  const total = correctasSet.size + noManifestadasSet.size + faltantesSet.size;
  const esNueva = !filasPorGuia.has(guia);
  if (!filasPorGuia.size || filasPorGuia.size + (esNueva ? 1 : 0) !== total) return null;

  const correcta = correctasSet.has(guia);
  const estado = correcta ? 'correcta' : 'nomanif';
  const datos = guiasEscaneadas.get(norm);
  const crearFila = (g, i) => {
    const molde = document.createElement('template');
    molde.innerHTML = filaGuiaHTML({ guia: g, estado, hora: datos ? datos.primeraVez : '-' }, i);
    return molde.content.firstElementChild;
  };
  const reemplazar = g => {
    const vieja = filasPorGuia.get(g);
    const nueva = crearFila(g, vieja.sectionRowIndex);
    vieja.replaceWith(nueva);
    filasPorGuia.set(g, nueva);
    return nueva;
  };

  const anterior = filasPorGuia.get(guia);
  const cambiaDeGrupo = esNueva || (correcta && !!anterior.querySelector('.badge-faltante'));
  let fila;
  if (cambiaDeGrupo) {
    // Al final de su grupo, y se renumeran las filas que se corrieron
    const destino = correcta ? correctasSet.size - 1 : correctasSet.size + noManifestadasSet.size - 1;
    const hasta = anterior ? anterior.sectionRowIndex : total - 1;
    if (anterior) anterior.remove();
    fila = crearFila(guia, destino);
    tbody.insertBefore(fila, tbody.rows[destino] || null);
    filasPorGuia.set(guia, fila);
    for (let i = destino + 1, tr = fila.nextElementSibling; tr && i <= hasta; i++, tr = tr.nextElementSibling) {
      tr.cells[0].textContent = i + 1;
    }
  } else {
    fila = reemplazar(guia);
  }
  // La misma guía no manifestada leída antes con otro formato: su insignia también cambia
  if (!correcta) noManifestadasSet.forEach(g => { if (g !== guia && normalizarGuia(g) === norm) reemplazar(g); });

  const contador = document.getElementById('tablaContador');
  if (contador) contador.textContent = total;
  return fila;
}

function setObservacion(guia, valor, selectEl) {
  observacionesGuias[guia] = valor;
  if (selectEl) {
    selectEl.className = 'obs-select ' + claseObservacion(valor);
  }
}

// Construye la lista de guías escaneadas (recibidas) a exportar, con sus datos de escaneo
function construirFilasExportacion() {
  const filas = [];
  for (const g of correctasSet) {
    const datos = guiasEscaneadas.get(g) || guiasEscaneadas.get(normalizarGuia(g));
    filas.push({ guia: g, datos: datos || {} });
  }
  for (const g of noManifestadasSet) {
    const datos = guiasEscaneadas.get(normalizarGuia(g));
    filas.push({ guia: g, datos: datos || {} });
  }
  return filas;
}

let filasExportacionPendiente = null;

function exportarExcelDevoluciones() {
  const filas = construirFilasExportacion();
  if (filas.length === 0) {
    notify('No hay guías escaneadas para exportar.', 'warning');
    return;
  }
  filasExportacionPendiente = filas;
  const cnt = document.getElementById('confirmExportCount');
  if (cnt) cnt.textContent = filas.length;
  const modal = document.getElementById('confirmExportModal');
  if (modal) modal.style.display = 'block';
}

function cerrarConfirmExportModal() {
  const modal = document.getElementById('confirmExportModal');
  if (modal) modal.style.display = 'none';
  filasExportacionPendiente = null;
}

function confirmarGenerarReporte() {
  if (!filasExportacionPendiente || filasExportacionPendiente.length === 0) {
    cerrarConfirmExportModal();
    return;
  }
  const horaFinal = new Date();
  generarExcelDevoluciones(filasExportacionPendiente, horaFinal);
  cerrarConfirmExportModal();
}

// Serial de fecha (días desde 1899-12-30) para celdas de Excel
function fechaAFraccionExcel(fecha) {
  const utcEpoch = Date.UTC(1899, 11, 30);
  const utcFecha = Date.UTC(fecha.getFullYear(), fecha.getMonth(), fecha.getDate());
  return (utcFecha - utcEpoch) / 86400000;
}

// Fracción de día (0-1) para celdas de hora de Excel
function horaAFraccionExcel(fecha) {
  return (fecha.getHours() * 3600 + fecha.getMinutes() * 60 + fecha.getSeconds()) / 86400;
}

function generarExcelDevoluciones(filas, horaFinal) {
  const empleadoGlobal = document.getElementById('empleadoSelect')?.value || '';
  const transportadoraGlobal = document.getElementById('transportadoraSelect')?.value || '';
  const mensajeroGlobal = document.getElementById('mensajeroInput')?.value.trim() || '';
  const horaLlegada = window.horaLlegada || horaFinal;

  const wsData = [
    ['GUIA DEVOLUCION', 'TRANSPORTADORA', 'OBSERVACIONES', 'FECHA', 'HORA LLEGADA', 'HORA FINAL', 'TOMA DE', 'EMPLEADO', 'MENSAJERO']
  ];

  filas.forEach(({ guia, datos }) => {
    wsData.push([
      guia,
      datos.transportadora || transportadoraGlobal,
      observacionesGuias[guia] || 'Buen estado',
      null,
      null,
      null,
      null,
      datos.empleado || empleadoGlobal,
      datos.mensajero || mensajeroGlobal
    ]);
  });

  const ws = XLSX.utils.aoa_to_sheet(wsData);

  const fechaSerial = fechaAFraccionExcel(horaFinal);
  const horaLlegadaSerial = horaAFraccionExcel(horaLlegada);
  const horaFinalSerial = horaAFraccionExcel(horaFinal);

  for (let i = 0; i < filas.length; i++) {
    const fila = i + 2; // fila 1 = encabezados
    ws[`D${fila}`] = { t: 'n', v: fechaSerial, z: 'm/d/yyyy' };
    ws[`E${fila}`] = { t: 'n', v: horaLlegadaSerial, z: 'HH:mm:ss' };
    ws[`F${fila}`] = { t: 'n', v: horaFinalSerial, z: 'HH:mm:ss' };
    ws[`G${fila}`] = { t: 'n', f: `(F${fila}-E${fila})*1440` };
  }

  ws['!cols'] = [
    { wch: 20 }, { wch: 16 }, { wch: 14 }, { wch: 12 },
    { wch: 14 }, { wch: 14 }, { wch: 10 }, { wch: 18 }, { wch: 18 }
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Devoluciones');

  const fechaArchivo = fechaLocalISO(horaFinal);
  const nombreArchivo = `Recepcion Devoluciones ${fechaArchivo}.xlsx`;
  XLSX.writeFile(wb, nombreArchivo);
  notify(`Excel exportado: ${nombreArchivo}`, 'success');
}

// Inicialización
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.close').forEach(btn => {
    btn.onclick = function() { this.closest('.modal').style.display = 'none'; };
  });
  window.onclick = function(e) { if(e.target.classList.contains('modal')) e.target.style.display = 'none'; };
});


/* ── ACCESIBILIDAD: modales con foco gestionado (shared/a11y.js) ── */
document.addEventListener('DOMContentLoaded', () => {
  if (typeof registrarModal !== 'function') return;
  [['noManifestadasModal', cerrarModalNoManifestadas], ['historialModal', cerrarModalHistorial],
   ['confirmModal', cerrarConfirmModal], ['confirmExportModal', cerrarConfirmExportModal],
   ['repetidasModal', cerrarModalRepetidas], ['faltantesModal', cerrarModalFaltantes]].forEach(([id, cerrar]) => {
    const capa = document.getElementById(id);
    if (capa) registrarModal(capa, { caja: capa.querySelector('.modal-content') || capa, cerrar });
  });
});
