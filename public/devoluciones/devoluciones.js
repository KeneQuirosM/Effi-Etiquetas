/* Vista "devoluciones": el código del módulo corre dentro de montar(entorno) para
 * poder abrirse en el shell de la SPA (con document, window y temporizadores
 * acotados a su vista) y también como página independiente, igual que antes.
 * El cuerpo de la función es el código original del módulo. */
(function () {
function montar(entorno) {
const { document, window, setInterval, clearInterval, setTimeout, clearTimeout, location, history } = entorno;
const apiRequestJSON = entorno.apiRequestJSON || globalThis.apiRequestJSON;
// ───────────────────────────── código del módulo ─────────────────────────────
    let workbookOriginal=null, sheetName="", worksheetOriginal=null;
    let originalRowsData=[], headers=[], devolutionSet=new Set(), auditLog=[];

    const guiaInput       = document.getElementById('guiaInput');
    const marcarBtn       = document.getElementById('marcarBtn');
    const limpiarBtn      = document.getElementById('limpiarBtn');
    const loadFileBtn     = document.getElementById('loadFileBtn');
    const exportBtn       = document.getElementById('exportBtn');
    const resetBtn        = document.getElementById('resetBtn');
    const tableHeader     = document.getElementById('tableHeader');
    const tableBody       = document.getElementById('tableBody');
    const lastScanCard    = document.getElementById('lastScanCard');
    const lastGuiaSpan    = document.getElementById('lastGuiaSpan');
    const lastDistribuidor= document.getElementById('lastDistribuidor');
    const lastProveedor   = document.getElementById('lastProveedor');
    const lastCliente     = document.getElementById('lastCliente');
    const lastArticulos   = document.getElementById('lastArticulos');
    const lastEstado      = document.getElementById('lastEstado');
    const totalCountSpan  = document.getElementById('totalCount');
    const devueltasCountSpan = document.getElementById('devueltasCount');
    const pendientesCountSpan= document.getElementById('pendientesCount');
    const progressBar     = document.getElementById('progressBar');
    const progressPct     = document.getElementById('progressPct');
    const logEntriesDiv   = document.getElementById('logEntries');
    const tblWrap         = document.querySelector('.tbl-wrap');

    /* ── ÍNDICES Y TABLA VIRTUAL ──
     * Con bases de 30-40 mil registros, poner todas las filas en el DOM (cientos
     * de miles de celdas) congelaba la página: cada escaneo reubicaba filas en
     * esa tabla gigante y el navegador recalculaba el layout completo. Ahora:
     *  - filasInfo/porGuia indexan la base una sola vez al cargarla, así buscar
     *    una guía o sus artículos es O(1) en vez de recorrer todo el arreglo.
     *  - vista es el orden visible (devueltas arriba, la más reciente primero;
     *    luego pendientes en el orden del Excel) ya filtrado por el buscador.
     *  - pintarFilas() solo pone en el DOM las filas que caben en el marco con
     *    scroll (más un colchón) y dos filas espaciadoras que conservan el alto
     *    total, así la barra de scroll se comporta como con la tabla completa.
     */
    let filasInfo=[], porGuia=new Map(), vista=[], filtro='';
    let marcaOrden=new Map(), seqMarca=0;
    let colId=null, colNombre=null, colCantidad=null;
    let altoFila=38, rangoPintado='';
    const COLCHON_FILAS=15;

    /* ── SONIDO DE LA PISTOLA (Web Audio, sin archivos) ──
     * En bodega el operario no mira la pantalla: cada lectura suena distinto.
     *   marcada: pitido agudo corto · ya estaba marcada: dos pitidos
     *   no encontrada: zumbido grave de tres pulsos (se oye entre el ruido)
     * Encendido por defecto; el interruptor "Sonido" lo apaga y se recuerda.
     * El navegador solo deja crear el audio tras una interacción, por eso se
     * prepara con el primer clic/tecla y se reanuda antes de sonar si hace falta.
     */
    const CLAVE_SONIDO = 'effi_devoluciones_sonido_v1';
    const sonidoToggle = document.getElementById('scanSoundToggle');
    let audioCtx = null;

    function sonidoActivo(){ return !sonidoToggle || sonidoToggle.checked; }
    function prepararAudio(){
        if(!sonidoActivo()) return;
        try{
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if(!Ctx) return;
            if(!audioCtx) audioCtx = new Ctx();
            if(audioCtx.state === 'suspended') audioCtx.resume().catch(()=>{});
        }catch(e){ audioCtx = null; }
    }
    function pitido(frecuencia, inicio, duracion, forma='sine', volumen=0.25){
        const osc = audioCtx.createOscillator(), gan = audioCtx.createGain();
        const t0 = audioCtx.currentTime + inicio;
        osc.type = forma; osc.frequency.value = frecuencia;
        gan.gain.setValueAtTime(0.0001, t0);
        gan.gain.exponentialRampToValueAtTime(volumen, t0 + 0.01);
        gan.gain.exponentialRampToValueAtTime(0.0001, t0 + duracion);
        osc.connect(gan).connect(audioCtx.destination);
        osc.start(t0); osc.stop(t0 + duracion + 0.02);
    }
    function sonar(tipo){
        if(!sonidoActivo()) return;
        prepararAudio();
        if(!audioCtx) return;
        const tocar = () => {
            try{
                if(tipo === 'ok') pitido(1320, 0, 0.09);
                else if(tipo === 'repetida'){ pitido(880, 0, 0.08); pitido(880, 0.14, 0.08); }
                else { [0, 0.18, 0.36].forEach(t => pitido(330, t, 0.13, 'square', 0.18)); }
            }catch(e){ /* el navegador lo bloqueó: silencio */ }
        };
        if(audioCtx.state === 'running') tocar();
        else audioCtx.resume().then(tocar).catch(()=>{});
    }
    // Destello del campo: verde si se marcó, rojo si no se encontró
    function destello(tipo){
        guiaInput.classList.remove('scan-flash-ok','scan-flash-error');
        void guiaInput.offsetWidth;   // reinicia si llegan dos lecturas seguidas
        guiaInput.classList.add(tipo === 'ok' ? 'scan-flash-ok' : 'scan-flash-error');
        clearTimeout(destello._t);
        destello._t = setTimeout(()=>guiaInput.classList.remove('scan-flash-ok','scan-flash-error'), tipo === 'ok' ? 600 : 1200);
    }
    if(sonidoToggle){
        try{ sonidoToggle.checked = localStorage.getItem(CLAVE_SONIDO) !== '0'; }catch(e){}
        sonidoToggle.addEventListener('change',()=>{
            try{ localStorage.setItem(CLAVE_SONIDO, sonidoToggle.checked ? '1' : '0'); }catch(e){}
            prepararAudio();
            guiaInput.focus();
        });
    }
    ['pointerdown','keydown'].forEach(ev => document.addEventListener(ev, prepararAudio, { once: true }));

    function saveLogs(){ localStorage.setItem(STORAGE_KEYS.DEV_LOG, JSON.stringify(auditLog.slice(-200))); }
    function loadLogs(){
        try{ const s=localStorage.getItem(STORAGE_KEYS.DEV_LOG); if(s){ auditLog=JSON.parse(s); renderLogs(); } }catch(e){}
    }
    function addLog(guia,dist,prov,cliente,prod,action){
        auditLog.unshift({ts:new Date().toLocaleString('es-CR'),guia,dist,prov,cliente,prod,action});
        if(auditLog.length>300) auditLog.pop();
        renderLogs(); saveLogs();
    }
    function renderLogs(){
        if(!auditLog.length){ logEntriesDiv.innerHTML='<span style="color:var(--ds-on-surface-variant, #444653)">Sin registros</span>'; return; }
        logEntriesDiv.innerHTML=auditLog.slice(0,60).map(l=>{
            const cls=l.action.includes('MARCADA')?'log-ok':'log-er';
            return `<div class="log-row"><span class="log-ts">[${esc(l.ts)}]</span> <span class="${cls}">${esc(l.action)}</span> — <span class="log-gu">Guía: ${esc(l.guia)}</span> | ${esc(l.cliente)}</div>`;
        }).join('');
    }

    function saveMarks(){ localStorage.setItem(STORAGE_KEYS.DEV_MARKS, JSON.stringify([...devolutionSet])); }
    function loadMarks(){
        try{ const s=localStorage.getItem(STORAGE_KEYS.DEV_MARKS); if(s){ devolutionSet.clear(); JSON.parse(s).forEach(m=>{ const g=normGuia(m); if(g) devolutionSet.add(g); }); } }catch(e){}
    }

    // Guías del archivo cargado que están marcadas. Las marcas de otros archivos
    // se conservan (por si se vuelve a abrir uno), pero no cuentan ni se exportan.
    function marcadasEnBase(){
        const out=[];
        for(const g of porGuia.keys()) if(g&&devolutionSet.has(g)) out.push(g);
        return out;
    }

    // Todo se cuenta en guías únicas: una guía con varios artículos ocupa varias
    // filas del Excel, pero se marca (y se devuelve) una sola vez.
    function updateStats(){
        const total=porGuia.size-(porGuia.has('')?1:0), dev=marcadasEnBase().length, pend=total-dev;
        const pct=total>0?Math.floor(dev/total*100):0;
        totalCountSpan.innerText=total;
        devueltasCountSpan.innerText=dev;
        pendientesCountSpan.innerText=pend;
        progressBar.style.width=pct+'%';
        progressPct.innerText=pct+'%';
        // Visual: azul por debajo de 100%, verde y título "completo" al terminar.
        const progressContainer=progressBar.closest('.progress-container');
        if(progressContainer){
            const completo=total>0&&dev>=total;
            progressContainer.classList.toggle('is-complete',completo);
            const title=progressContainer.querySelector('.progress-title');
            if(title) title.innerHTML=completo?'<svg class="progress-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>Devoluciones completas':'Progreso de devoluciones';
        }
        const pl=document.getElementById('progressLeft');
        const pr=document.getElementById('progressRight');
        if(pl) pl.innerText=`${dev} guías devueltas`;
        if(pr) pr.innerText=`de ${total} en el archivo`;
        actualizarContador();
    }

    function actualizarContador(){
        const cnt=document.getElementById('tablaContador');
        if(!cnt) return;
        const total=originalRowsData.length;
        cnt.textContent=filtro&&total?`${vista.length} de ${total}`:total;
    }

    function showLastScan(guia,dist,prov,cliente,marcada,articulos){
        lastGuiaSpan.innerText=guia;
        lastDistribuidor.innerText=dist||'—';
        lastProveedor.innerText=prov||'—';
        lastCliente.innerText=cliente||'—';
        // Renderizar pares ID + Nombre
        if(articulos && articulos.length){
            lastArticulos.innerHTML=articulos.map(a=>
                `<div class="articulo-row">
                    ${a.id?`<span class="articulo-id">${esc(a.id)}</span>`:''}
                    <span class="articulo-nombre">${esc(a.nombre)||'<em style="color:var(--neutral-400)">Sin descripción</em>'}</span>
                    <span class="articulo-cantidad">x${esc(String(a.cantidad))}</span>
                </div>`
            ).join('');
        } else {
            lastArticulos.innerHTML='<span style="color:var(--neutral-400)">—</span>';
        }
        lastEstado.innerHTML=marcada
            ?'<span class="badge badge-ok"><i class="fas fa-check-circle"></i> Devuelta</span>'
            :'<span class="badge badge-pend"><i class="fas fa-clock"></i> Pendiente</span>';
        lastScanCard.style.display='block';
    }

    function indexarFilas(){
        porGuia=new Map();
        filasInfo=originalRowsData.map((row,idx)=>{
            const guia=normGuia(row['Guía transportadora']);
            const texto=headers.map(h=>String(row[h]??'')).join(' ').toLowerCase();
            const info={row,idx,guia,texto};
            const lista=porGuia.get(guia);
            if(lista) lista.push(info); else porGuia.set(guia,[info]);
            return info;
        });
        colId=getIdColumnName();
        colNombre=['Descripción original artículo','Descripcion original articulo','Descripción artículo','Nombre artículo','Nombre','nombre'].find(c=>headers.includes(c))||null;
        colCantidad=getQtyColumnName();
    }
    function filaDeGuia(guia){ const l=porGuia.get(guia); return l?l[0].row:null; }

    function construirVista(){
        const dev=[], pend=[];
        for(const f of filasInfo){
            if(filtro&&!f.texto.includes(filtro)) continue;
            (devolutionSet.has(f.guia)?dev:pend).push(f);
        }
        dev.sort((a,b)=>((marcaOrden.get(b.guia)||0)-(marcaOrden.get(a.guia)||0))||(a.idx-b.idx));
        vista=dev.length?dev.concat(pend):pend;
    }

    function filaHTML(f,i){
        const isDev=devolutionSet.has(f.guia);
        const g=esc(f.guia);
        const cells=headers.map(h=>`<td>${esc(String(f.row[h]??''))}</td>`).join('');
        return `<tr class="${i%2?'par':''}${isDev?' row-dev':''}" aria-rowindex="${i+2}" data-guia="${g}"><td style="text-align:center"><input type="checkbox" class="chk" data-guia="${g}" aria-label="Marcar guía ${g} como devuelta" ${isDev?'checked':''}></td>${cells}</tr>`;
    }
    function espaciador(alto){
        return alto>0?`<tr class="tbl-espaciador" aria-hidden="true"><td colspan="${headers.length+1}" style="height:${alto}px"></td></tr>`:'';
    }

    // Pinta solo la ventana visible de "vista". forzar=true repinta aunque el
    // rango no haya cambiado (cambió una marca o el filtro).
    function pintarFilas(forzar){
        if(!filasInfo.length) return;
        if(!vista.length){
            rangoPintado='';
            tableBody.innerHTML=`<tr><td colspan="${headers.length+1}" class="tbl-sin-resultados">Ninguna guía coincide con la búsqueda</td></tr>`;
            return;
        }
        const altoVisible=tblWrap&&tblWrap.clientHeight||460;
        const scroll=tblWrap?tblWrap.scrollTop:0;
        const desde=Math.max(0,Math.floor(scroll/altoFila)-COLCHON_FILAS);
        const hasta=Math.min(vista.length,Math.ceil((scroll+altoVisible)/altoFila)+COLCHON_FILAS);
        const rango=desde+':'+hasta+':'+vista.length;
        if(!forzar&&rango===rangoPintado) return;
        rangoPintado=rango;
        let html=espaciador(desde*altoFila);
        for(let i=desde;i<hasta;i++) html+=filaHTML(vista[i],i);
        html+=espaciador((vista.length-hasta)*altoFila);
        tableBody.innerHTML=html;
        // El alto real de fila depende del CSS (en móvil la casilla es más
        // grande): se mide una vez pintado y, si difiere, se recalcula.
        const tr=tableBody.querySelector('tr[aria-rowindex]');
        const medido=tr?tr.getBoundingClientRect().height:0;
        if(medido>0&&Math.abs(medido-altoFila)>0.5){ altoFila=medido; pintarFilas(true); }
    }

    function renderTable(){
        if(!originalRowsData.length){
            rangoPintado='';
            tableBody.innerHTML=`<tr><td colspan="99" style="padding:0;border:none;">${estadoVacio({icono:'archivo',titulo:'Sin datos cargados',texto:'Carga un archivo Excel para comenzar'})}</td></tr>`;
            updateStats(); return;
        }
        construirVista();
        pintarFilas(true);
        updateStats();
    }

    // Marcar/desmarcar una guía: anota el orden de marcado (las devueltas más
    // recientes quedan arriba, como antes al moverlas al inicio del <tbody>) y
    // repinta solo la ventana visible.
    function updateRowStatus(guia,isDev){
        if(!porGuia.has(guia)) return false;
        if(isDev) marcaOrden.set(guia,++seqMarca); else marcaOrden.delete(guia);
        construirVista();
        pintarFilas(true);
        actualizarContador();
        return true;
    }

    // Un solo listener delegado para todas las casillas (antes uno por fila).
    tableBody.addEventListener('change',e=>{
        const cb=e.target;
        if(!cb.classList||!cb.classList.contains('chk')) return;
        const g=cb.getAttribute('data-guia'); if(!g) return;
        const r=filaDeGuia(g);
        const dist=r?.['Distribuidor']||'';
        const prov=r?.['Proveedor Dropshipping']||'';
        const cliente=r?.['Destinatario']||'Desconocido';
        const articulos=getProductArticulos(g);
        const prod=articulos.length?articulos.map(a=>a.nombre||a.id).join(', '):'Producto';
        if(cb.checked){
            devolutionSet.add(g); addLog(g,dist,prov,cliente,prod,'MARCADA');
            showLastScan(g,dist,prov,cliente,true,articulos);
            notify(`Guía ${g} marcada`,'ok');
        } else {
            devolutionSet.delete(g); addLog(g,dist,prov,cliente,prod,'DESMARCADA');
            showLastScan(g,dist,prov,cliente,false,articulos);
            notify(`Guía ${g} desmarcada`,'inf');
        }
        updateRowStatus(g,cb.checked);
        saveMarks(); updateStats();
    });

    if(tblWrap){
        let pendiente=false;
        const alDesplazar=()=>{
            if(pendiente) return; pendiente=true;
            requestAnimationFrame(()=>{ pendiente=false; pintarFilas(false); });
        };
        tblWrap.addEventListener('scroll',alDesplazar,{passive:true});
        window.addEventListener('resize',alDesplazar);
    }

    function initTable(){
        if(!originalRowsData.length) return;
        tableHeader.innerHTML=`<tr><th style="width:46px;text-align:center;"><span class="sr-only">Devuelta</span></th>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr>`;
        const tabla=document.getElementById('dataTable');
        if(tabla) tabla.setAttribute('aria-rowcount',String(originalRowsData.length+1));
        indexarFilas();
        if(tblWrap) tblWrap.scrollTop=0;
        renderTable();
    }

    const filtrarTablaDebounced = debounce(function(query){
        filtro=String(query||'').trim().toLowerCase();
        if(!filasInfo.length) return;
        if(tblWrap) tblWrap.scrollTop=0;
        construirVista();
        pintarFilas(true);
        actualizarContador();
    }, 200);
    function filtrarTabla(query) { filtrarTablaDebounced(query); }

    function getIdColumnName(){
        // Detecta dinámicamente el nombre de la columna de ID artículo
        const candidates=['ID artículo','ID Artículo','Id artículo','id artículo','ID articulo','ID Articulo','id articulo'];
        return candidates.find(c=>headers.includes(c))||null;
    }

    function getQtyColumnName(){
        // Detecta dinámicamente el nombre de la columna de cantidad
        const candidates=['Cantidad artículo','Cantidad articulo','Cantidad','cantidad','Cant','cant','Unidades','unidades','Qty','qty'];
        return candidates.find(c=>headers.includes(c))||null;
    }

    function getProductArticulos(guia){
        // Devuelve array de {id, nombre, cantidad} únicos para todas las filas de esa guía
        const rows=(porGuia.get(guia)||[]).map(f=>f.row);
        const seen=new Map();
        rows.forEach(r=>{
            const id=colId?String(r[colId]||'').trim():'';
            const nombre=colNombre?String(r[colNombre]||'').trim():'';
            if(!id&&!nombre) return;
            const key=id+'|'+nombre;
            const qty=colCantidad?(parseFloat(String(r[colCantidad]).replace(',','.'))||0):1;
            if(seen.has(key)){ seen.get(key).cantidad+=qty; }
            else{ seen.set(key,{id,nombre,cantidad:qty}); }
        });
        return [...seen.values()];
    }

    function marcarGuia(raw){
        const guia=normGuia(raw);
        if(!guia){ notify('Ingresa un número de guía','err'); guiaInput.focus(); return 'vacio'; }
        const r=filaDeGuia(guia);
        if(!r){ sonar('error'); destello('error'); notify(`Guía ${guia} no encontrada`,'err'); guiaInput.value=''; guiaInput.focus(); return 'error'; }
        const dist=r['Distribuidor']||'', prov=r['Proveedor Dropshipping']||'';
        const cliente=r['Destinatario']||'Desconocido';
        const articulos=getProductArticulos(guia);
        const prod=articulos.length?articulos.map(a=>a.nombre||a.id).join(', '):'Producto';
        if(!devolutionSet.has(guia)){
            sonar('ok'); destello('ok');
            devolutionSet.add(guia); addLog(guia,dist,prov,cliente,prod,'MARCADA (escáner)');
            showLastScan(guia,dist,prov,cliente,true,articulos);
            notify(`Guía ${guia} marcada`,'ok');
            updateRowStatus(guia,true); saveMarks(); updateStats();
            guiaInput.value=''; guiaInput.focus(); return 'ok';
        }
        sonar('repetida');
        showLastScan(guia,dist,prov,cliente,true,articulos);
        notify(`Guía ${guia} ya estaba marcada`,'inf');
        guiaInput.value=''; guiaInput.focus(); return 'repetida';
    }

    function loadExcelFile(){
        const inp=document.createElement('input');
        inp.type='file'; inp.accept='.xlsx,.xls';
        inp.onchange=e=>{
            const file=e.target.files[0]; if(!file) return;
            document.getElementById('fileLabel').textContent=file.name;
            const reader=new FileReader();
            reader.onload=evt=>{
                try{
                    const wb=XLSX.read(new Uint8Array(evt.target.result),{type:'array',cellStyles:true});
                    workbookOriginal=wb; sheetName=wb.SheetNames[0]; worksheetOriginal=wb.Sheets[sheetName];
                    const json=XLSX.utils.sheet_to_json(worksheetOriginal,{defval:""});
                    if(!json.length){ notify("Excel sin datos",'err'); return; }
                    // Solo la primera fila: convertir la hoja entera de nuevo duplicaba el trabajo.
                    const rango=XLSX.utils.decode_range(worksheetOriginal['!ref']);
                    rango.e.r=rango.s.r;
                    const sh=XLSX.utils.sheet_to_json(worksheetOriginal,{header:1,range:rango})[0];
                    headers=sh?[...sh]:Object.keys(json[0]);
                    originalRowsData=json.map(row=>{ const nr={}; headers.forEach(h=>nr[h]=row[h]??''); return nr; });
                    marcaOrden.clear(); seqMarca=0;
                    loadMarks(); initTable();
                    lastScanCard.style.display='none'; updateStats();
                    const previas=marcadasEnBase().length;
                    notify(`${originalRowsData.length} registros cargados`+(previas?` · ${previas} guía${previas===1?'':'s'} ya marcada${previas===1?'':'s'}`:''),'ok');
                }catch(err){
                    notify(`Archivo corrupto o formato inválido: ${err.message}`,'err');
                }
            };
            reader.onerror=()=>notify('Error leyendo el archivo','err');
            reader.readAsArrayBuffer(file);
        };
        inp.click();
    }

    // Normaliza una guía para compararla entre archivos: quita espacios, el
    // apóstrofo inicial que Excel usa para forzar texto y el ".0" que aparece
    // cuando la celda viene como número formateado.
    function normGuia(v){
        return String(v??'').trim().replace(/^'/,'').replace(/\.0+$/,'').replace(/\s+/g,'');
    }

    // Extrae las guías de un archivo de lista: usa la columna cuyo encabezado
    // contenga "guía"/"guia" (prioriza "Guía transportadora"); si no hay
    // encabezado reconocible, usa la primera columna e incluye la fila 1.
    function extraerGuiasDeHoja(ws){
        const rows=XLSX.utils.sheet_to_json(ws,{header:1,defval:''});
        if(!rows.length) return [];
        const hrow=rows[0].map(h=>String(h).trim().toLowerCase());
        let col=hrow.findIndex(h=>h==='guía transportadora'||h==='guia transportadora');
        if(col<0) col=hrow.findIndex(h=>/gu[ií]a/.test(h));
        let dataRows=rows.slice(1);
        if(col<0){ col=0; dataRows=rows; }
        const out=[];
        dataRows.forEach(r=>{ const g=normGuia(r[col]); if(g) out.push(g); });
        return out;
    }

    function renderBulkResult(nuevas,yaMarcadas,noEncontradas,nombre){
        const box=document.getElementById('bulkResult');
        const missing=noEncontradas.length
            ?`<details class="bulk-result-missing"><summary>Ver ${noEncontradas.length} guía(s) no encontradas en la base</summary><pre>${esc(noEncontradas.join('\n'))}</pre></details>`
            :'';
        box.innerHTML=`<div class="bulk-result-stats">
                <strong>${esc(nombre)}:</strong>
                <span class="badge badge-ok"><i class="fas fa-check-circle"></i> ${nuevas} marcadas</span>
                <span class="badge badge-pend"><i class="fas fa-clock"></i> ${yaMarcadas} ya estaban marcadas</span>
                <span class="badge badge-miss"><i class="fas fa-times-circle"></i> ${noEncontradas.length} no encontradas</span>
            </div>${missing}`;
        box.style.display='block';
    }

    function marcarListaGuias(guias,nombre){
        const unicas=[...new Set(guias)];
        const nuevas=[], noEncontradas=[]; let yaMarcadas=0;
        unicas.forEach(g=>{
            if(!porGuia.has(g)){ noEncontradas.push(g); return; }
            if(devolutionSet.has(g)){ yaMarcadas++; return; }
            devolutionSet.add(g); nuevas.push(g);
        });

        // Log en lote: un solo render/guardado en vez de uno por guía.
        const ts=new Date().toLocaleString('es-CR');
        nuevas.forEach(g=>{
            const r=filaDeGuia(g);
            auditLog.unshift({ts,guia:g,dist:r?.['Distribuidor']||'',prov:r?.['Proveedor Dropshipping']||'',
                cliente:r?.['Destinatario']||'Desconocido',prod:'',action:'MARCADA (lista Excel)'});
        });
        if(auditLog.length>300) auditLog.length=300;
        if(nuevas.length){ renderLogs(); saveLogs(); }

        // Todo el lote comparte un mismo orden de marcado (queda arriba, en el
        // orden del Excel) y se repinta una sola vez.
        const seq=++seqMarca;
        nuevas.forEach(g=>marcaOrden.set(g,seq));
        renderTable();
        saveMarks();

        renderBulkResult(nuevas.length,yaMarcadas,noEncontradas,nombre);
        if(nuevas.length) notify(`${nuevas.length} guía(s) marcadas desde la lista`,'ok');
        else if(!noEncontradas.length) notify('Todas las guías de la lista ya estaban marcadas','inf');
        if(noEncontradas.length) notify(`${noEncontradas.length} guía(s) de la lista no existen en la base`,'warn');
    }

    function loadGuiasFile(){
        if(!originalRowsData.length){ notify('Primero carga el archivo de devoluciones (la base)','err'); return; }
        const inp=document.createElement('input');
        inp.type='file'; inp.accept='.xlsx,.xls,.csv';
        inp.onchange=e=>{
            const file=e.target.files[0]; if(!file) return;
            document.getElementById('guiasFileLabel').textContent=file.name;
            const reader=new FileReader();
            reader.onload=evt=>{
                try{
                    const wb=XLSX.read(new Uint8Array(evt.target.result),{type:'array'});
                    const guias=extraerGuiasDeHoja(wb.Sheets[wb.SheetNames[0]]);
                    if(!guias.length){ notify('No se encontraron guías en el archivo','err'); return; }
                    marcarListaGuias(guias,file.name);
                }catch(err){
                    notify(`Archivo corrupto o formato inválido: ${err.message}`,'err');
                }
            };
            reader.onerror=()=>notify('Error leyendo el archivo','err');
            reader.readAsArrayBuffer(file);
        };
        inp.click();
    }

    async function exportDevueltas(){
        if(!workbookOriginal){ notify('Primero carga un archivo','err'); return; }
        const guias=marcadasEnBase(), marcadas=new Set(guias);
        if(!guias.length){ notify('No hay guías marcadas en este archivo','err'); return; }
        const texto=n=>`${n} guía${n===1?'':'s'} marcada${n===1?'':'s'}`;
        if(!(await confirmar({ titulo:'Exportar devueltas', mensaje:`¿Exportar ${texto(guias.length)}?`, aceptar:'Exportar' }))) return;
        const rows=XLSX.utils.sheet_to_json(worksheetOriginal,{header:1,defval:""});
        if(!rows.length) return;
        const hrow=rows[0];
        const gIdx=hrow.findIndex(h=>String(h).trim()==='Guía transportadora');
        if(gIdx<0){ notify("No se encontró la columna 'Guía transportadora' en el archivo", 'error'); return; }
        const out=[hrow,...rows.slice(1).filter(r=>marcadas.has(normGuia(r[gIdx])))];
        const ws=XLSX.utils.aoa_to_sheet(out);
        if(worksheetOriginal['!cols']) ws['!cols']=[...worksheetOriginal['!cols']];
        if(worksheetOriginal['!merges']) ws['!merges']=[...worksheetOriginal['!merges']];
        const wb2=XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb2,ws,sheetName);
        XLSX.writeFile(wb2,`devoluciones_${fechaLocalISO()}.xlsx`);
        const filas=out.length-1;
        notify(`${filas} fila${filas===1?'':'s'} exportada${filas===1?'':'s'} (${texto(guias.length)})`,'ok');
        registrarDevolucionesDelDia(guias);
    }

    // Guarda en BD las guías exportadas con la fecha de hoy, para el reporte
    // diario/semanal/mensual del panel de coordinador. Las que ya estaban
    // registradas de un día anterior conservan su fecha, así exportar varias
    // veces no duplica el conteo. El Excel se descarga igual aunque esto falle.
    async function registrarDevolucionesDelDia(guias){
        try{
            const r=await apiRequestJSON('/api/devoluciones',{method:'POST',body:{guias},headers:headersDispositivo()});
            notify(r.nuevas
                ?`${r.nuevas} devolución(es) registradas hoy en la base de datos`
                :'Todas las guías ya estaban registradas en la base de datos','ok');
        }catch(err){
            manejarNoVinculado(err);
            notify(`No se pudo registrar en la base de datos: ${err.message}. Vuelve a exportar para reintentar.`,'warn');
        }
    }

    async function resetAll(){
        if(!originalRowsData.length) return;
        if(!(await confirmar({ titulo:'Reiniciar marcas', mensaje:'¿Reiniciar todas las marcas? Se quitan todas las guías marcadas como devueltas, también las de otros archivos abiertos en este equipo.', aceptar:'Reiniciar', peligro:true }))) return;
        devolutionSet.clear(); marcaOrden.clear(); addLog('SISTEMA','','','Admin','Todas','REINICIO');
        // Un solo re-render en vez de updateRowStatus() por guía: desmarcar
        // una guía recorre toda la tabla para reubicar la fila, así que con
        // miles de marcas eso era O(n²) y congelaba la pestaña (30k+ filas).
        // Sin marcas, renderTable() deja las filas en su orden original.
        renderTable();
        lastScanCard.style.display='none';
        saveMarks(); updateStats(); guiaInput.focus();
        notify('Marcas reiniciadas','inf');
    }

    marcarBtn.addEventListener('click',()=>marcarGuia(guiaInput.value));
    guiaInput.addEventListener('keypress',e=>{ if(e.key==='Enter'){ e.preventDefault(); marcarGuia(guiaInput.value); } });
    limpiarBtn.addEventListener('click',()=>{ guiaInput.value=''; guiaInput.focus(); });
    loadFileBtn.addEventListener('click',loadExcelFile);
    document.getElementById('loadGuiasBtn').addEventListener('click',loadGuiasFile);
    exportBtn.addEventListener('click',exportDevueltas);
    resetBtn.addEventListener('click',resetAll);
    document.addEventListener('keydown',e=>{
        if(e.ctrlKey&&e.key==='k'){ e.preventDefault(); limpiarBtn.click(); }
        if(e.ctrlKey&&e.key==='e'){ e.preventDefault(); exportBtn.click(); }
    });

    loadLogs();
    revisarDispositivo();   // canjea el QR de vinculación si viene en la URL
    guiaInput.focus();

// ─────────────────────────────────────────────────────────────────────────────
return { filtrarTabla };   // funciones que usan los onclick del HTML
}
(globalThis.EffiVistas = globalThis.EffiVistas || {})['devoluciones'] = montar;
// Página independiente (/devoluciones/...): arranca sola con el documento real
if (!globalThis.__EFFI_SHELL__) {
  conectarAcciones(document, montar({ document, window, setInterval, clearInterval, setTimeout, clearTimeout, location, history }), goBackToApp);
}
})();
