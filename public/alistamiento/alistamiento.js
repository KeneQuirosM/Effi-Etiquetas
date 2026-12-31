/* Vista "alistamiento": el código del módulo corre dentro de montar(entorno) para
 * poder abrirse en el shell de la SPA (con document, window y temporizadores
 * acotados a su vista) y también como página independiente, igual que antes.
 * El cuerpo de la función es el código original del módulo. */
(function () {
function montar(entorno) {
const { document, window, setInterval, clearInterval, setTimeout, clearTimeout, location, history } = entorno;
// ───────────────────────────── código del módulo ─────────────────────────────
/* ══ MÓDULO ALISTAMIENTO ══
 * Compara un Excel (fuente de verdad de qué guías se despachan) contra uno
 * o varios PDF con las etiquetas de guías (la plataforma no deja descargar
 * todas en un solo archivo), y genera un único PDF filtrado que solo
 * contiene las páginas de las guías presentes en el Excel. Todo corre en
 * el navegador (sin backend): SheetJS lee el Excel, PDF.js extrae texto
 * por página para identificar guías, y pdf-lib copia las páginas
 * originales byte a byte (sin regenerarlas) al PDF filtrado.
 */

pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const LOG_KEY = 'effi_alistamiento_log';

let excelFile = null;
let excelHeaders = [];
let excelRows = [];
let excelGuideColumn = null;
let excelGuideSet = new Set();
let excelProductColumn = null;
let excelGuideProductMap = new Map();
// guía -> tienda (INVENTARIO), calculada igual que en Mercado y Alistamiento
let excelGuideStoreMap = new Map();

// PDFs cargados, en el orden en que se procesan: [{ file, numPages }].
// Se tratan como un solo PDF continuo (el primero, luego el segundo...).
let pdfFiles = [];
// Total de páginas a partir del cual se avisa que puede ir lento
// (sobre todo en celulares). No bloquea.
const PDF_PAGINAS_AVISO = 1500;

let filteredPdfBlobUrl = null;
let auditLog = [];

// guiaId -> [índices de página 0-based en srcPdfLibDoc], en orden ascendente.
// srcPdfLibDoc reúne solo las páginas encontradas de todos los PDF, en el
// mismo orden en que venían en ellos.
// Se construye una sola vez por comparación y se reutiliza tanto para la
// impresión individual por guía como para reordenar el PDF por producto,
// sin volver a extraer texto del PDF.
let guidePagesMap = new Map();
let srcPdfLibDoc = null;
let sortMode = 'original';
// Selección para imprimir y marcas de "ya impresa" (por número de guía).
// Se reinician en cada comparación; las marcas solo viven en esta pantalla.
let guiasSel = new Set();
let guiasImpresas = new Set();

/* ── AUDITORÍA ────────────────────────────────────────── */
function saveLogs() { localStorage.setItem(LOG_KEY, JSON.stringify(auditLog.slice(-200))); }
function loadLogs() {
    try {
        const s = localStorage.getItem(LOG_KEY);
        if (s) { auditLog = JSON.parse(s); renderLogs(); }
    } catch (e) {}
}
function addLog(action, detail) {
    auditLog.unshift({ ts: new Date().toLocaleString('es-CR'), action, detail: detail || '' });
    if (auditLog.length > 300) auditLog.pop();
    renderLogs(); saveLogs();
}
function renderLogs() {
    const logEntriesDiv = document.getElementById('logEntries');
    if (!auditLog.length) { logEntriesDiv.innerHTML = '<span style="color:var(--ds-on-surface-variant, #444653)">Sin registros</span>'; return; }
    logEntriesDiv.innerHTML = auditLog.slice(0, 60).map(l => {
        const cls = /error|no encontrada/i.test(l.action) ? 'log-er' : 'log-ok';
        return `<div class="log-row"><span class="log-ts">[${esc(l.ts)}]</span> <span class="${cls}">${esc(l.action)}</span>${l.detail ? ` — <span class="log-gu">${esc(l.detail)}</span>` : ''}</div>`;
    }).join('');
}

/* ── DETECCIÓN DE COLUMNA DE GUÍA ────────────────────────
 * Busca por nombre de columna primero; si no hay coincidencia clara,
 * cae a heurística (valores numéricos/alfanuméricos largos), y si sigue
 * siendo ambiguo, deja que el usuario elija manualmente.
 */
const GUIDE_COLUMN_NAME_CANDIDATES = [
    'guía', 'guia', 'número de guía', 'numero de guia', 'no. guía', 'no. guia',
    'no guía', 'no guia', 'guía transportadora', 'guia transportadora',
    'tracking', 'tracking number', 'número', 'numero', 'id guía', 'id guia'
];

function detectGuideColumn(headers, rows) {
    const lowerMap = headers.map(h => String(h).toLowerCase().trim());

    let idx = lowerMap.findIndex(h => GUIDE_COLUMN_NAME_CANDIDATES.includes(h));
    if (idx === -1) idx = lowerMap.findIndex(h => GUIDE_COLUMN_NAME_CANDIDATES.some(c => h.includes(c)));
    if (idx !== -1) return headers[idx];

    // Heurística: columna cuyos valores parecen guías (numéricos 10+ dígitos
    // o alfanuméricos 8+ caracteres) en más de la mitad de las filas.
    let best = null, bestScore = 0;
    headers.forEach(h => {
        let score = 0;
        rows.forEach(r => {
            const v = String(r[h] ?? '').trim();
            if (/^\d{10,}$/.test(v) || /^[a-zA-Z0-9-]{8,}$/.test(v)) score++;
        });
        if (score > bestScore) { bestScore = score; best = h; }
    });
    if (best && rows.length && bestScore > rows.length * 0.5) return best;

    return null;
}

function extractGuideSet(rows, column) {
    const set = new Set();
    rows.forEach(r => {
        const v = String(r[column] ?? '').trim();
        if (v) set.add(v);
    });
    return set;
}

/* ── DETECCIÓN DE COLUMNA DE PRODUCTO ────────────────────
 * Solo se usa para el modo "Agrupar por producto" al ordenar la
 * impresión — si no se detecta, esa opción queda deshabilitada.
 */
const PRODUCT_COLUMN_NAME_CANDIDATES = [
    'descripción en la venta', 'descripcion en la venta',
    'descripción de venta', 'descripcion de venta',
    'descripción original artículo', 'descripcion original articulo',
    'descripción artículo', 'descripcion articulo',
    'nombre artículo', 'nombre articulo', 'producto',
    'nombre producto', 'nombre del producto'
];

function detectProductColumn(headers) {
    const lowerMap = headers.map(h => String(h).toLowerCase().trim());
    let idx = lowerMap.findIndex(h => PRODUCT_COLUMN_NAME_CANDIDATES.includes(h));
    if (idx === -1) idx = lowerMap.findIndex(h => PRODUCT_COLUMN_NAME_CANDIDATES.some(c => h.includes(c)));
    return idx !== -1 ? headers[idx] : null;
}

// Guarda el nombre de producto de la PRIMERA fila en que aparece cada
// guía (una guía puede tener varios artículos/filas en el Excel).
function buildGuideProductMap(rows, guideColumn, productColumn) {
    const map = new Map();
    if (!productColumn) return map;
    rows.forEach(r => {
        const gid = String(r[guideColumn] ?? '').trim();
        if (!gid || map.has(gid)) return;
        const prod = String(r[productColumn] ?? '').trim();
        if (prod) map.set(gid, prod);
    });
    return map;
}

/* ── TIENDA DE CADA GUÍA ─────────────────────────────────
 * Misma regla que Mercado y Alistamiento (MercadoCore.inventarioDe):
 * "Proveedor Dropshipping" + " DS" si trae proveedor; si no, "Distribuidor".
 * Las columnas se buscan por nombre sin importar tildes ni mayúsculas. Si
 * el Excel no trae ninguna de las dos, los grupos se muestran sin tienda.
 */
function buildGuideStoreMap(rows, headers, guideColumn) {
    const map = new Map();
    const core = globalThis.MercadoCore;
    if (!core) return map;
    const buscar = (nombre) => headers.find(h => core.clave(h) === core.clave(nombre));
    const colDist = buscar(core.COLUMNAS.distribuidor);
    const colProv = buscar(core.COLUMNAS.proveedor);
    if (!colDist && !colProv) return map;
    rows.forEach(r => {
        const gid = String(r[guideColumn] ?? '').trim();
        if (!gid || map.has(gid)) return;
        const tienda = core.inventarioDe(colDist ? r[colDist] : '', colProv ? r[colProv] : '');
        if (tienda) map.set(gid, tienda);
    });
    return map;
}

/* ── DROPZONE GENÉRICA ───────────────────────────────────
 * Cablea drag&drop + click + input[type=file] para una dropzone,
 * delegando la lectura del archivo al callback onFile(file).
 */
function wireDropzone(zoneId, inputId, browseBtnId, accept, onFile, multiple) {
    const zone = document.getElementById(zoneId);
    const input = document.getElementById(inputId);
    const browseBtn = document.getElementById(browseBtnId);

    function pick() { input.click(); }
    zone.addEventListener('click', (e) => { if (!zone.classList.contains('has-file')) pick(); });
    browseBtn.addEventListener('click', (e) => { e.stopPropagation(); pick(); });

    const exts = accept.split(',').map(s => s.trim());
    const valido = (f) => exts.includes('.' + f.name.split('.').pop().toLowerCase());

    input.addEventListener('change', () => {
        const files = [...input.files];
        input.value = '';
        if (!files.length) return;
        if (multiple) onFile(files); else onFile(files[0]);
    });

    ['dragenter', 'dragover'].forEach(evt => zone.addEventListener(evt, (e) => {
        e.preventDefault(); e.stopPropagation(); zone.classList.add('dragover');
    }));
    ['dragleave', 'drop'].forEach(evt => zone.addEventListener(evt, (e) => {
        e.preventDefault(); e.stopPropagation(); zone.classList.remove('dragover');
    }));
    zone.addEventListener('drop', (e) => {
        const files = [...e.dataTransfer.files];
        if (!files.length) return;
        const buenos = files.filter(valido);
        if (buenos.length < files.length) notify(`Formato inválido, se esperaba ${accept}`, 'err');
        if (!buenos.length) return;
        if (multiple) onFile(buenos); else onFile(buenos[0]);
    });
}

/* ── RESET DE RESULTADOS ─────────────────────────────────
 * Al cargar un archivo nuevo se invalida cualquier comparación previa,
 * para no permitir imprimir un PDF filtrado que ya no corresponde a los
 * archivos actualmente cargados.
 */
function resetResults() {
    document.getElementById('resultsPanel').classList.remove('show');
    document.getElementById('printBtn').disabled = true;
    if (filteredPdfBlobUrl) { URL.revokeObjectURL(filteredPdfBlobUrl); filteredPdfBlobUrl = null; }
    guidePagesMap = new Map();
    srcPdfLibDoc = null;

    sortMode = 'original';
    const sortSelect = document.getElementById('sortModeSelect');
    sortSelect.value = 'original';
    const byProductOption = sortSelect.querySelector('option[value="byProduct"]');
    byProductOption.disabled = false;
    byProductOption.textContent = 'Agrupar por producto';
    document.getElementById('sortOrderHint').textContent = 'Misma secuencia que en los PDF originales';
    document.getElementById('productGroupsSummary').innerHTML = '';
}

/* ── EXCEL ────────────────────────────────────────────── */
function setExcelLoading() {
    const zone = document.getElementById('excelDropzone');
    zone.classList.remove('has-file', 'is-error');
    zone.classList.add('is-loading');
    document.getElementById('excelDropzoneContent').innerHTML = `
        <div class="spinner"></div>
        <div class="dropzone-title">Leyendo Excel...</div>`;
}
function setExcelLoaded(file, guideCount, column) {
    const zone = document.getElementById('excelDropzone');
    zone.classList.remove('is-loading', 'is-error');
    zone.classList.add('has-file');
    document.getElementById('excelDropzoneContent').innerHTML = `
        <div class="dropzone-icon"><i class="fas fa-check-circle"></i></div>
        <div class="dropzone-filename">${esc(file.name)}</div>
        <div class="dropzone-meta">${guideCount} guías detectadas · columna "${esc(column)}"</div>
        <button type="button" class="dropzone-browse-btn" id="excelBrowseBtn"><i class="fas fa-rotate"></i> Cambiar archivo</button>`;
    document.getElementById('excelBrowseBtn').addEventListener('click', (e) => { e.stopPropagation(); document.getElementById('excelInput').click(); });
}
function setExcelError(msg) {
    const zone = document.getElementById('excelDropzone');
    zone.classList.remove('has-file', 'is-loading');
    zone.classList.add('is-error');
    document.getElementById('excelDropzoneContent').innerHTML = `
        <div class="dropzone-icon"><i class="fas fa-triangle-exclamation"></i></div>
        <div class="dropzone-title">${esc(msg)}</div>
        <button type="button" class="dropzone-browse-btn" id="excelBrowseBtn"><i class="fas fa-upload"></i> Intentar de nuevo</button>`;
    document.getElementById('excelBrowseBtn').addEventListener('click', (e) => { e.stopPropagation(); document.getElementById('excelInput').click(); });
}

// El selector de columna queda visible mientras haya un Excel cargado —
// no solo como resguardo cuando falla la detección automática — para
// poder cambiarla en cualquier momento sin recargar el archivo.
function showColumnSelect(headers, selectedColumn, autoDetectFailed) {
    const row = document.getElementById('columnSelectRow');
    const select = document.getElementById('columnSelect');
    select.innerHTML = headers.map(h => `<option value="${esc(h)}">${esc(h || '(columna sin nombre)')}</option>`).join('');
    select.value = selectedColumn;
    row.classList.add('show');
    row.classList.toggle('auto-detect-failed', !!autoDetectFailed);
}
function hideColumnSelect() {
    const row = document.getElementById('columnSelectRow');
    row.classList.remove('show');
    row.classList.remove('auto-detect-failed');
}

function finalizeExcel(column) {
    resetResults();
    excelGuideColumn = column;
    excelGuideSet = extractGuideSet(excelRows, column);
    if (!excelGuideSet.size) {
        setExcelError('La columna seleccionada no tiene valores de guía');
        addLog('EXCEL: ERROR', 'columna sin valores');
        updateCompareButton();
        return;
    }

    excelProductColumn = detectProductColumn(excelHeaders);
    excelGuideProductMap = buildGuideProductMap(excelRows, column, excelProductColumn);
    excelGuideStoreMap = buildGuideStoreMap(excelRows, excelHeaders, column);
    const byProductOption = document.querySelector('#sortModeSelect option[value="byProduct"]');
    if (excelProductColumn) {
        byProductOption.disabled = false;
        byProductOption.textContent = 'Agrupar por producto';
    } else {
        byProductOption.disabled = true;
        byProductOption.textContent = 'Agrupar por producto (no disponible: sin columna de producto)';
        sortMode = 'original';
        document.getElementById('sortModeSelect').value = 'original';
    }

    setExcelLoaded(excelFile, excelGuideSet.size, column);
    addLog('EXCEL CARGADO', `${excelFile.name} · ${excelGuideSet.size} guías · columna "${column}"`);
    notify(`${excelGuideSet.size} guías detectadas en el Excel`, 'ok');
    updateCompareButton();
}

function handleExcelFile(file) {
    resetResults();
    excelFile = file;
    excelGuideSet = new Set();
    hideColumnSelect();
    setExcelLoading();
    const reader = new FileReader();
    reader.onload = (evt) => {
        try {
            const wb = XLSX.read(new Uint8Array(evt.target.result), { type: 'array' });
            const sheetName = wb.SheetNames[0];
            const ws = wb.Sheets[sheetName];
            const json = XLSX.utils.sheet_to_json(ws, { defval: '' });
            if (!json.length) { setExcelError('Excel sin datos'); addLog('EXCEL: ERROR', 'sin datos'); updateCompareButton(); return; }
            const headerRow = XLSX.utils.sheet_to_json(ws, { header: 1 })[0];
            excelHeaders = headerRow ? [...headerRow].map(h => String(h)) : Object.keys(json[0]);
            excelRows = json;

            const detected = detectGuideColumn(excelHeaders, excelRows);
            const initialColumn = detected || excelHeaders[0];
            showColumnSelect(excelHeaders, initialColumn, !detected);
            if (!detected) {
                addLog('EXCEL: SELECCIÓN MANUAL REQUERIDA', file.name);
                notify('No se pudo detectar la columna de guía automáticamente, verifica la selección', 'warn');
            }
            finalizeExcel(initialColumn);
        } catch (err) {
            setExcelError('Archivo corrupto o formato inválido');
            addLog('EXCEL: ERROR', err.message);
            notify(`Error leyendo Excel: ${err.message}`, 'err');
        }
        updateCompareButton();
    };
    reader.onerror = () => { setExcelError('Error leyendo el archivo'); notify('Error leyendo el archivo', 'err'); };
    reader.readAsArrayBuffer(file);
}

/* ── PDF (uno o varios) ───────────────────────────────────
 * Cada archivo que se elige o se arrastra se AGREGA a la lista (no
 * reemplaza): así se pueden cargar las guías descargadas en partes.
 * Al comparar se leen en el orden de la lista como si fueran un solo PDF.
 */
function totalPdfPages() {
    return pdfFiles.reduce((n, p) => n + p.numPages, 0);
}
function setPdfLoading(msg) {
    const zone = document.getElementById('pdfDropzone');
    zone.classList.remove('has-file', 'is-error');
    zone.classList.add('is-loading');
    document.getElementById('pdfDropzoneContent').innerHTML = `
        <div class="spinner"></div>
        <div class="dropzone-title">${esc(msg || 'Leyendo PDF...')}</div>`;
}
function bindPdfBrowse() {
    document.getElementById('pdfBrowseBtn').addEventListener('click', (e) => { e.stopPropagation(); document.getElementById('pdfInput').click(); });
}
function renderPdfList() {
    const zone = document.getElementById('pdfDropzone');
    zone.classList.remove('is-loading', 'is-error');
    const content = document.getElementById('pdfDropzoneContent');
    if (!pdfFiles.length) {
        zone.classList.remove('has-file');
        content.innerHTML = `
            <div class="dropzone-icon"><i class="fas fa-file-pdf"></i></div>
            <div class="dropzone-title">Elige los PDF</div>
            <div class="dropzone-hint"><span class="solo-mouse">Arrastra uno o varios .pdf o haz clic para elegirlos</span><span class="solo-tactil">Toca para elegir uno o varios .pdf</span></div>
            <button type="button" class="dropzone-browse-btn" id="pdfBrowseBtn"><i class="fas fa-upload"></i> Examinar archivos</button>`;
        bindPdfBrowse();
        return;
    }
    zone.classList.add('has-file');
    const total = totalPdfPages();
    const filas = pdfFiles.map((p, i) => `
        <li class="pdf-list-item">
            <span class="pdf-list-n">${i + 1}</span>
            <span class="pdf-list-name">${esc(p.file.name)}</span>
            <span class="pdf-list-pages">${p.numPages} pág.</span>
            <button type="button" class="pdf-list-quitar" data-quitar-pdf="${i}" aria-label="Quitar ${esc(p.file.name)}" title="Quitar">✕</button>
        </li>`).join('');
    content.innerHTML = `
        <div class="dropzone-icon"><i class="fas fa-check-circle"></i></div>
        <ol class="pdf-list">${filas}</ol>
        <div class="dropzone-meta">${pdfFiles.length} ${pdfFiles.length === 1 ? 'archivo' : 'archivos'} · ${total} páginas en total${pdfFiles.length > 1 ? ' · se unen en este orden' : ''}</div>
        ${total > PDF_PAGINAS_AVISO ? `<div class="pdf-list-aviso">Son muchas páginas: puede tardar, sobre todo en un celular.</div>` : ''}
        <div class="pdf-list-acciones">
            <button type="button" class="dropzone-browse-btn" id="pdfBrowseBtn"><i class="fas fa-upload"></i> Agregar PDF</button>
            <button type="button" class="dropzone-browse-btn" id="pdfClearBtn"><i class="fas fa-trash"></i> Quitar todos</button>
        </div>`;
    bindPdfBrowse();
    document.getElementById('pdfClearBtn').addEventListener('click', (e) => {
        e.stopPropagation();
        resetResults();
        pdfFiles = [];
        addLog('PDF: LISTA VACIADA', '');
        renderPdfList();
        updateCompareButton();
    });
}

async function handlePdfFiles(files) {
    resetResults();
    // Dentro de una misma selección se ordenan por nombre ("guias (2)" antes
    // que "guias (10)"); lo que se agrega después va al final de la lista.
    const nuevos = [...files].sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' }));
    let agregados = 0;
    for (let k = 0; k < nuevos.length; k++) {
        const file = nuevos[k];
        if (pdfFiles.some(p => p.file.name === file.name && p.file.size === file.size)) {
            notify(`${file.name} ya está en la lista`, 'warn');
            continue;
        }
        setPdfLoading(nuevos.length > 1 ? `Leyendo PDF ${k + 1} de ${nuevos.length}...` : 'Leyendo PDF...');
        try {
            const buf = await file.arrayBuffer();
            const doc = await pdfjsLib.getDocument({ data: buf, isEvalSupported: false }).promise;
            const numPages = doc.numPages;
            await doc.destroy();
            pdfFiles.push({ file, numPages });
            agregados++;
            addLog('PDF CARGADO', `${file.name} · ${numPages} páginas`);
        } catch (err) {
            addLog('PDF: ERROR', `${file.name}: ${err.message}`);
            notify(`No se pudo leer ${file.name}: archivo corrupto o formato inválido`, 'err');
        }
    }
    renderPdfList();
    if (agregados) {
        notify(pdfFiles.length > 1
            ? `${pdfFiles.length} PDF cargados: ${totalPdfPages()} páginas en total`
            : `PDF cargado: ${totalPdfPages()} páginas`, 'ok');
    }
    updateCompareButton();
}

function quitarPdf(idx) {
    const p = pdfFiles[idx];
    if (!p) return;
    resetResults();
    pdfFiles.splice(idx, 1);
    addLog('PDF QUITADO', p.file.name);
    renderPdfList();
    updateCompareButton();
}

/* ── HABILITAR BOTÓN COMPARAR ───────────────────────────── */

function updateCompareButton() {
    const btn = document.getElementById('compareBtn');
    btn.disabled = !(excelGuideSet.size && pdfFiles.length && totalPdfPages());
}

/* ── COMPARACIÓN + FILTRADO ─────────────────────────────── */
function normalizeStripped(s) { return String(s).replace(/\s+/g, ''); }

function findMatchingGuide(pageTextRaw, pageTextStripped, guideList) {
    let best = null;
    for (const g of guideList) {
        const gStripped = normalizeStripped(g);
        if (pageTextRaw.includes(g) || pageTextStripped.includes(gStripped)) {
            if (!best || g.length > best.length) best = g;
        }
    }
    return best;
}

// Números de 10+ dígitos en el texto de una página — no necesariamente
// una guía del Excel, pero indican que la página trae SU PROPIO número
// de guía (de cualquier transportadora). Se usa para distinguir una
// página de continuación real (sin número propio) de la primera página
// de una guía distinta que el PDF trae pero que no está en el Excel.
// Los teléfonos y cédulas no cuentan. Los números se leen del texto con sus
// espacios (sin unir números vecinos); uno partido por espacios solo cuenta
// si, ya unido, tiene el largo y el inicio de alguna guía del Excel.
const LABELED_NUMBER = /(?<![a-záéíóúñ])(?:tel[eé]fonos?|tel|cel(?:ular)?|whatsapp|c[eé]dula|ced|jur[ií]dica|nit)\b[^\d]{0,12}(?:(?:506\)?[\s-]*)?\d{4}[\s-]?\d{4}(?!\d)|\d{9,12}(?!\d))/gi;
const CR_PHONE = /(?<!\d)(?:00)?506[\s)-]*[2-8]\d{3}[\s-]?\d{4}(?!\d)/g;
function extractCandidateGuideNumbers(rawText, guideList) {
    const text = String(rawText).replace(LABELED_NUMBER, ' ').replace(CR_PHONE, ' ');
    const whole = text.match(/\d{10,}/g) || [];
    const shapes = new Set(guideList.map(normalizeStripped).filter(g => /^\d{10,}$/.test(g)).map(g => `${g.length}|${g.slice(0, 4)}`));
    const split = (text.match(/\d+(?:\s+\d+)+/g) || []).map(normalizeStripped).filter(n => shapes.has(`${n.length}|${n.slice(0, 4)}`));
    return [...whole, ...split];
}

async function getPageText(pdfDoc, pageNum) {
    const page = await pdfDoc.getPage(pageNum);
    const content = await page.getTextContent();
    return content.items.map(it => it.str).join(' ');
}

async function runCompareAndFilter() {
    const btn = document.getElementById('compareBtn');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    const spinner = '<div class="spinner" style="width:14px;height:14px;margin:0;border-width:2px;"></div>';
    btn.innerHTML = `${spinner} Comparando...`;

    try {
        const guideList = [...excelGuideSet];

        // Todos los PDF se recorren en orden como si fueran uno solo: la
        // guía en curso (currentGuide) pasa de un archivo al siguiente, así
        // una guía cortada entre dos PDF sigue siendo la misma guía.
        // Solo las páginas encontradas se copian (sin regenerarlas) a
        // srcPdfLibDoc; guidePagesMap apunta a índices de ese documento.
        guidePagesMap = new Map();
        srcPdfLibDoc = await PDFLib.PDFDocument.create();
        const archivoDeGuia = new Map();   // guía -> índice del PDF donde apareció primero
        const repetidas = new Map();       // guía -> nombre del PDF donde volvió a aparecer
        let currentGuide = null;

        for (let k = 0; k < pdfFiles.length; k++) {
            const { file } = pdfFiles[k];
            if (pdfFiles.length > 1) btn.innerHTML = `${spinner} Comparando PDF ${k + 1} de ${pdfFiles.length}...`;

            // pdf.js se queda con el buffer que recibe, por eso se lee aparte
            // para pdf-lib más abajo.
            const pdfDoc = await pdfjsLib.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
            const numPages = pdfDoc.numPages;
            // Guía que viene arrastrada del PDF anterior: las primeras páginas
            // sin número de este archivo son su continuación.
            let arrastre = currentGuide;
            const paginas = []; // [índice 0-based en este PDF, guía]

            for (let i = 1; i <= numPages; i++) {
                const raw = await getPageText(pdfDoc, i);
                const stripped = normalizeStripped(raw);
                const matched = findMatchingGuide(raw, stripped, guideList);
                if (matched) {
                    currentGuide = matched;
                } else if (currentGuide) {
                    // Solo es continuación real de currentGuide si la página NO
                    // trae un número de guía propio distinto. Si trae uno, es la
                    // primera página de OTRA guía (probablemente una que el PDF
                    // incluye pero que no está en el Excel) y no debe arrastrarse
                    // — si no, sus páginas terminan impresas como si fueran de la
                    // guía anterior, inflando el conteo de páginas filtradas.
                    const candidates = extractCandidateGuideNumbers(raw, guideList);
                    const currentStripped = normalizeStripped(currentGuide);
                    const belongsToOtherGuide = candidates.some(c => c !== currentStripped);
                    if (belongsToOtherGuide) currentGuide = null;
                }
                const g = matched || currentGuide;
                // Solo las páginas SIN número propio continúan la guía del PDF
                // anterior; si la página trae el número de una guía que ya
                // venía en otro PDF, es una repetición (descargas solapadas).
                if (matched || g !== arrastre) arrastre = null;
                if (g && excelGuideSet.has(g)) {
                    const previo = archivoDeGuia.get(g);
                    if (previo === undefined) {
                        archivoDeGuia.set(g, k);
                        paginas.push([i - 1, g]);
                    } else if (previo === k || g === arrastre) {
                        paginas.push([i - 1, g]);
                    } else {
                        // Ya venía en un PDF anterior (descargas que se
                        // solapan): se usa la primera y esta no se imprime.
                        repetidas.set(g, file.name);
                    }
                }
                if (i % 15 === 0) await new Promise(r => setTimeout(r, 0)); // deja respirar la UI
            }
            await pdfDoc.destroy();

            if (paginas.length) {
                const libDoc = await PDFLib.PDFDocument.load(await file.arrayBuffer());
                const copiadas = await srcPdfLibDoc.copyPages(libDoc, paginas.map(([idx]) => idx));
                copiadas.forEach((pag, j) => {
                    const destino = srcPdfLibDoc.getPageCount();
                    srcPdfLibDoc.addPage(pag);
                    const g = paginas[j][1];
                    if (!guidePagesMap.has(g)) guidePagesMap.set(g, []);
                    guidePagesMap.get(g).push(destino);
                });
            }
        }

        guiasSel.clear();
        guiasImpresas.clear();
        const foundGuides = [...guidePagesMap.keys()];
        const notFoundGuides = guideList.filter(g => !guidePagesMap.has(g));

        renderGuidesTable(guideList, notFoundGuides);
        renderResultsSummary(guideList.length, foundGuides.length, notFoundGuides.length);
        document.getElementById('resultsPanel').classList.add('show');

        if (!foundGuides.length) {
            srcPdfLibDoc = null;
            notify(pdfFiles.length > 1 ? 'No se encontró ninguna guía del Excel en los PDF' : 'No se encontró ninguna guía del Excel en el PDF', 'err');
            addLog('COMPARACIÓN: SIN COINCIDENCIAS', `${guideList.length} guías en Excel, 0 encontradas`);
            return;
        }

        await rebuildFilteredPdf();
        renderProductGroupsSummary();

        const enPdfs = pdfFiles.length > 1 ? ` · ${pdfFiles.length} PDF` : '';
        addLog('COMPARACIÓN EJECUTADA', `${guideList.length} en Excel · ${foundGuides.length} encontradas · ${notFoundGuides.length} no encontradas${enPdfs}`);
        if (repetidas.size) {
            const muestra = [...repetidas].slice(0, 5).map(([g, f]) => `${g} (${f})`).join(', ');
            addLog('GUÍAS REPETIDAS ENTRE PDF', `${repetidas.size}: ${muestra}${repetidas.size > 5 ? '...' : ''}`);
            notify(`${repetidas.size} ${repetidas.size === 1 ? 'guía venía repetida' : 'guías venían repetidas'} en más de un PDF; se imprimen una sola vez`, 'warn', 7000);
        }
        notify(`Comparación completa: ${foundGuides.length} de ${guideList.length} guías encontradas`, foundGuides.length === guideList.length ? 'ok' : 'warn');
    } catch (err) {
        srcPdfLibDoc = null;
        guidePagesMap = new Map();
        notify(`Error al comparar/filtrar: ${err.message}`, 'err');
        addLog('COMPARACIÓN: ERROR', err.message);
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
    }
}

function renderResultsSummary(total, foundCount, notFoundCount) {
    document.getElementById('totalExcelCount').innerText = total;
    document.getElementById('foundCount').innerText = foundCount;
    document.getElementById('notFoundCount').innerText = notFoundCount;
}

// Tabla unificada Guía/Estado/Acción — cada guía encontrada tiene un
// botón de impresión individual; las no encontradas muestran un guión,
// ya que no hay páginas del PDF que les correspondan.
function renderGuidesTable(guideList, notFoundGuides) {
    const tbody = document.getElementById('guidesTableBody');
    document.getElementById('guidesTableCount').textContent = `${guideList.length} guías`;

    if (!guideList.length) {
        tbody.innerHTML = `<tr><td colspan="3" style="padding:0;border:none;">${estadoVacio({icono:'busqueda',titulo:'Sin resultados',texto:'Carga el Excel y los PDF y pulsa "Comparar y filtrar".'})}</td></tr>`;
        return;
    }

    const notFoundSet = new Set(notFoundGuides);
    tbody.innerHTML = guideList.map(gid => {
        const found = !notFoundSet.has(gid);
        const estado = found
            ? '<span class="badge badge-ok"><i class="fas fa-check-circle"></i> Encontrada</span>'
            : '<span class="badge badge-err"><i class="fas fa-times-circle"></i> No encontrada</span>';
        const accion = found
            ? `<button type="button" class="print-guide-btn" data-guia="${esc(gid)}"><i class="fas fa-print"></i> Imprimir</button>`
            : '<span class="action-none">—</span>';
        const check = found
            ? `<input type="checkbox" class="guia-chk" data-sel-guia="${esc(gid)}" aria-label="Seleccionar guía ${esc(gid)}"> `
            : '';
        const impresa = found ? ' <span class="badge-printed" hidden><i class="fas fa-check"></i> Impresa</span>' : '';
        return `<tr data-guia-row="${esc(gid)}"><td>${check}<span class="guide-id-pill">${esc(gid)}</span></td><td>${estado}${impresa}</td><td style="text-align:center;">${accion}</td></tr>`;
    }).join('');
    refreshMarks();
}

/* ── SELECCIÓN Y MARCAS DE IMPRESIÓN ───────────────────────────────────
 * guiasSel: guías con el check puesto (de la tabla o de un grupo).
 * guiasImpresas: guías ya enviadas a imprimir (individual, grupo o
 * selección). Solo actualiza lo que ya está en pantalla.
 */
function refreshMarks() {
    document.querySelectorAll('[data-guia-row]').forEach(tr => {
        const g = tr.getAttribute('data-guia-row');
        const imp = guiasImpresas.has(g);
        tr.classList.toggle('is-printed', imp);
        const chk = tr.querySelector('.guia-chk');
        if (chk) chk.checked = guiasSel.has(g);
        const badge = tr.querySelector('.badge-printed');
        if (badge) badge.hidden = !imp;
    });
    document.querySelectorAll('.product-group-row').forEach(row => {
        const g = productGroups[Number(row.getAttribute('data-group-row'))];
        if (!g) return;
        const sel = g.guias.filter(x => guiasSel.has(x)).length;
        const chk = row.querySelector('.grp-chk');
        chk.checked = sel === g.guias.length;
        chk.indeterminate = sel > 0 && sel < g.guias.length;
        row.classList.toggle('is-printed', g.guias.every(x => guiasImpresas.has(x)));
        row.querySelector('.badge-printed').hidden = !g.guias.every(x => guiasImpresas.has(x));
    });
    const n = guiasSel.size;
    const total = guidePagesMap.size;
    document.querySelectorAll('.sel-all').forEach(c => {
        c.checked = total > 0 && n === total;
        c.indeterminate = n > 0 && n < total;
        c.disabled = !total;
    });
    document.querySelectorAll('.sel-print-btn').forEach(b => {
        b.disabled = !n;
        b.querySelector('.sel-n').textContent = n ? ` (${n})` : '';
    });
    document.querySelectorAll('.sel-reset-btn').forEach(b => { b.disabled = !guiasImpresas.size; });
}

function marcarImpresas(guias) {
    guias.forEach(g => guiasImpresas.add(g));
    refreshMarks();
}

// Guías seleccionadas en el orden de impresión vigente.
function guiasSeleccionadasOrdenadas() {
    const lista = sortMode === 'byProduct'
        ? getProductGroups().flatMap(g => g.guias)
        : [...guidePagesMap.keys()].sort((a, b) => guidePagesMap.get(a)[0] - guidePagesMap.get(b)[0]);
    return lista.filter(g => guiasSel.has(g));
}

async function printSelected() {
    const guias = guiasSeleccionadasOrdenadas();
    if (!guias.length || !srcPdfLibDoc) { notify('Selecciona al menos una guía', 'warn'); return; }
    try {
        const pages = guias.flatMap(g => guidePagesMap.get(g));
        const blob = await buildOutputPdf(pages);
        window.open(URL.createObjectURL(blob), '_blank');
        addLog('IMPRESIÓN SELECCIONADAS', `${guias.length} guía(s) · ${pages.length} página(s)`);
        marcarImpresas(guias);
        guiasSel.clear();
        refreshMarks();
    } catch (err) {
        notify(`Error al preparar la impresión: ${err.message}`, 'err');
    }
}

/* ── ORDEN DE IMPRESIÓN (original / agrupado por producto) ─────────────
 * Ambos modos solo cambian el ORDEN en que pdf-lib copia las páginas
 * del PDF original — ninguna página se modifica, regenera ni se
 * reescribe su contenido, fuentes o imágenes.
 */
// Agrupa las guías encontradas por producto y tienda:
// [{ name, tienda, guias: [guiaId, ...] }]. El mismo producto de dos tiendas
// queda en dos grupos. Grupos en orden alfabético (producto y luego tienda)
// y guías de cada grupo en su orden del PDF original. Lo usan el PDF
// completo agrupado y la impresión por grupo.
function getProductGroups() {
    const groups = new Map(); // producto + tienda -> { name, tienda, guias }
    [...guidePagesMap.keys()].forEach(gid => {
        const name = excelGuideProductMap.get(gid) || 'Sin producto identificado';
        const tienda = excelGuideStoreMap.get(gid) || '';
        const k = name + '\u0001' + tienda;
        if (!groups.has(k)) groups.set(k, { name, tienda, guias: [] });
        groups.get(k).guias.push(gid);
    });
    groups.forEach(g => g.guias.sort((a, b) => guidePagesMap.get(a)[0] - guidePagesMap.get(b)[0]));
    return [...groups.values()].sort((a, b) =>
        a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) ||
        a.tienda.localeCompare(b.tienda, 'es', { sensitivity: 'base' }));
}

function computePageOrder() {
    if (sortMode === 'byProduct') {
        return getProductGroups().flatMap(g => g.guias).flatMap(gid => guidePagesMap.get(gid));
    }
    // Orden original: unión de todas las páginas encontradas, ascendente.
    return [...guidePagesMap.keys()].flatMap(gid => guidePagesMap.get(gid)).sort((a, b) => a - b);
}

async function buildOutputPdf(pageOrder) {
    const outDoc = await PDFLib.PDFDocument.create();
    const copiedPages = await outDoc.copyPages(srcPdfLibDoc, pageOrder);
    copiedPages.forEach(p => outDoc.addPage(p));
    const bytes = await outDoc.save();
    return new Blob([bytes], { type: 'application/pdf' });
}

async function rebuildFilteredPdf() {
    if (!srcPdfLibDoc || !guidePagesMap.size) return;
    const order = computePageOrder();
    const blob = await buildOutputPdf(order);
    if (filteredPdfBlobUrl) URL.revokeObjectURL(filteredPdfBlobUrl);
    filteredPdfBlobUrl = URL.createObjectURL(blob);
    document.getElementById('printBtn').disabled = false;
}

// Grupos mostrados en pantalla — el botón de cada fila guarda su índice
// acá (data-group), así no hace falta meter el nombre del producto en un
// atributo y volver a buscarlo.
let productGroups = [];

function renderProductGroupsSummary() {
    const container = document.getElementById('productGroupsSummary');
    if (sortMode !== 'byProduct' || !guidePagesMap.size) { productGroups = []; container.innerHTML = ''; return; }

    productGroups = getProductGroups();
    container.innerHTML = productGroups.map((g, i) => `
        <div class="product-group-row" data-group-row="${i}">
            <input type="checkbox" class="grp-chk" data-sel-grupo="${i}" aria-label="Seleccionar ${esc(g.name)}">
            <i class="fas fa-box"></i>
            <span class="product-group-name">${esc(g.name)}</span>
            ${g.tienda ? `<span class="product-group-store" title="Tienda">${esc(g.tienda)}</span>` : ''}
            <span class="badge-printed" hidden><i class="fas fa-check"></i> Impreso</span>
            <span class="product-group-count">${g.guias.length} ${g.guias.length === 1 ? 'guía' : 'guías'}</span>
            <button type="button" class="print-guide-btn print-group-btn" data-group="${i}"><i class="fas fa-print"></i> Imprimir</button>
        </div>`).join('');
    updateGroupPrintAccess();
    refreshMarks();
}

// La impresión por grupo se habilita o deshabilita desde el panel de
// coordinador (Configuración en index.html), guardado en la tabla
// `configuracion` bajo GROUP_PRINT_KEY. Si la clave no existe queda
// habilitada. Se vuelve a leer al volver a la pestaña para que el cambio
// aplique sin recargar.
const GROUP_PRINT_KEY = 'alistamiento_imprimir_grupo';
let groupPrintEnabled = true;

async function loadGroupPrintSetting() {
    try {
        const res = await fetch('/api/config?sin_logos=1');
        if (!res.ok) return;
        const config = await res.json();
        groupPrintEnabled = config[GROUP_PRINT_KEY] !== 'false';
    } catch (e) {
        // Sin conexión: se conserva el último valor conocido
    }
    updateGroupPrintAccess();
}

function updateGroupPrintAccess() {
    document.querySelectorAll('#productGroupsSummary .print-group-btn').forEach(btn => {
        btn.disabled = !groupPrintEnabled;
        btn.title = groupPrintEnabled ? '' : 'Impresión por grupo deshabilitada por el coordinador';
    });
}

/* ── IMPRESIÓN ────────────────────────────────────────── */
function printFiltered() {
    if (!filteredPdfBlobUrl) { notify('Primero ejecute la comparación', 'err'); return; }
    window.open(filteredPdfBlobUrl, '_blank');
    addLog('IMPRESIÓN', 'PDF filtrado abierto en nueva pestaña');
}

// Imprime únicamente las páginas de una guía puntual — reutiliza el mapa
// guiaId -> páginas ya construido durante la comparación, sin recalcular
// nada. No se ve afectado por el modo de ordenamiento (orderna solo
// aplica al PDF completo).
async function printSingleGuide(guideId) {
    const pages = guidePagesMap.get(guideId);
    if (!pages || !pages.length || !srcPdfLibDoc) { notify('No hay páginas para esa guía', 'err'); return; }
    try {
        const blob = await buildOutputPdf(pages);
        const url = URL.createObjectURL(blob);
        window.open(url, '_blank');
        addLog('IMPRESIÓN INDIVIDUAL', `Guía ${guideId} · ${pages.length} página(s)`);
        marcarImpresas([guideId]);
    } catch (err) {
        notify(`Error al preparar la impresión: ${err.message}`, 'err');
    }
}

// Imprime solo las guías de un grupo de producto, en el mismo orden que
// tienen dentro del PDF agrupado.
async function printProductGroup(idx) {
    if (!groupPrintEnabled) { notify('La impresión por grupo está deshabilitada por el coordinador', 'warn'); return; }
    const group = productGroups[idx];
    if (!group || !srcPdfLibDoc) { notify('No hay páginas para ese grupo', 'err'); return; }
    const pages = group.guias.flatMap(gid => guidePagesMap.get(gid) || []);
    if (!pages.length) { notify('No hay páginas para ese grupo', 'err'); return; }
    try {
        const blob = await buildOutputPdf(pages);
        window.open(URL.createObjectURL(blob), '_blank');
        addLog('IMPRESIÓN POR PRODUCTO', `${group.name}${group.tienda ? ` (${group.tienda})` : ''} · ${group.guias.length} guía(s) · ${pages.length} página(s)`);
        marcarImpresas(group.guias);
    } catch (err) {
        notify(`Error al preparar la impresión: ${err.message}`, 'err');
    }
}

/* ── INIT ─────────────────────────────────────────────── */
wireDropzone('excelDropzone', 'excelInput', 'excelBrowseBtn', '.xlsx', handleExcelFile);
wireDropzone('pdfDropzone', 'pdfInput', 'pdfBrowseBtn', '.pdf', handlePdfFiles, true);
document.getElementById('pdfDropzone').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-quitar-pdf]');
    if (!btn) return;
    e.stopPropagation();
    quitarPdf(Number(btn.getAttribute('data-quitar-pdf')));
});

document.getElementById('compareBtn').addEventListener('click', runCompareAndFilter);
document.getElementById('printBtn').addEventListener('click', printFiltered);
document.getElementById('columnSelect').addEventListener('change', (e) => {
    document.getElementById('columnSelectRow').classList.remove('auto-detect-failed');
    finalizeExcel(e.target.value);
});

document.getElementById('guidesTableBody').addEventListener('click', (e) => {
    const btn = e.target.closest('.print-guide-btn');
    if (!btn) return;
    printSingleGuide(btn.getAttribute('data-guia'));
});

document.getElementById('productGroupsSummary').addEventListener('click', (e) => {
    const btn = e.target.closest('.print-group-btn');
    if (!btn) return;
    printProductGroup(Number(btn.getAttribute('data-group')));
});

// Checks de guías (tabla) y de grupos de producto
document.getElementById('guidesTableBody').addEventListener('change', (e) => {
    const chk = e.target.closest('.guia-chk');
    if (!chk) return;
    const g = chk.getAttribute('data-sel-guia');
    if (chk.checked) guiasSel.add(g); else guiasSel.delete(g);
    refreshMarks();
});
document.getElementById('productGroupsSummary').addEventListener('change', (e) => {
    const chk = e.target.closest('.grp-chk');
    if (!chk) return;
    const group = productGroups[Number(chk.getAttribute('data-sel-grupo'))];
    if (!group) return;
    group.guias.forEach(g => { if (chk.checked) guiasSel.add(g); else guiasSel.delete(g); });
    refreshMarks();
});
// Barras de selección (una sobre la tabla y otra sobre los grupos)
document.querySelectorAll('.sel-all').forEach(c => c.addEventListener('change', () => {
    if (c.checked) guidePagesMap.forEach((_, g) => guiasSel.add(g)); else guiasSel.clear();
    refreshMarks();
}));
document.querySelectorAll('.sel-print-btn').forEach(b => b.addEventListener('click', printSelected));
document.querySelectorAll('.sel-reset-btn').forEach(b => b.addEventListener('click', () => {
    guiasImpresas.clear();
    refreshMarks();
}));

document.getElementById('sortModeSelect').addEventListener('change', async (e) => {
    sortMode = e.target.value;
    document.getElementById('sortOrderHint').textContent = sortMode === 'byProduct'
        ? 'Las guías se agrupan por producto en el PDF de impresión'
        : 'Misma secuencia que en los PDF originales';
    renderProductGroupsSummary();
    if (guidePagesMap.size && srcPdfLibDoc) {
        await rebuildFilteredPdf();
        addLog('ORDEN DE IMPRESIÓN CAMBIADO', sortMode === 'byProduct' ? 'Agrupado por producto' : 'Orden original');
    }
});

document.addEventListener('visibilitychange', () => { if (!document.hidden) loadGroupPrintSetting(); });

loadGroupPrintSetting();

loadLogs();

// ─────────────────────────────────────────────────────────────────────────────
return {  };   // funciones que usan los onclick del HTML
}
(globalThis.EffiVistas = globalThis.EffiVistas || {})['alistamiento'] = montar;
// Página independiente (/alistamiento/...): arranca sola con el documento real
if (!globalThis.__EFFI_SHELL__) {
  conectarAcciones(document, montar({ document, window, setInterval, clearInterval, setTimeout, clearTimeout, location, history }), goBackToApp);
}
})();
