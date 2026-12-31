import { randomUUID } from 'node:crypto';
import { CLAVE_PERSONAS, PERSONAS_DEFECTO, limpiarPersonas, leerPersonas } from './_personas.js';
import { supabaseAdmin } from './_supabase.js';
import { setCors } from './_cors.js';
import { requirePermiso, nombreDe, rolDe, permisosDe } from './_permisos.js';
import { usuarioOpcional } from './_auth.js';
import { registrar } from './_bitacora.js';
import { rateLimit } from './_rateLimit.js';
import { sheetsHabilitado, enviarConteoASheets, eliminarConteoDeSheets } from './_sheets.js';
import { exigirDispositivo } from './_dispositivo.js';
import { leerHoy, leerVencimientos, sumarDias, VENC_ADELANTE_DIAS, VENC_ATRAS_DIAS } from './_seguimiento.js';

const BUCKET = 'conteos';
const MAX_FOTO_BYTES = 3 * 1024 * 1024;   // ya llega comprimida desde el navegador
const FOTO_TIMEOUT_MS = 8000;              // si Storage no responde en este tiempo, se guarda sin foto
const MAX_RANGO_DIAS = 400;
const MAX_FILAS = 1000;
const URL_FIRMADA_SEG = 60 * 60;
const IMPRESION_LOTE = 10;          // conteos que la estación de impresión toma por consulta
const COLA_VIGENCIA_MS = 60 * 60 * 1000;   // una etiqueta en la cola dura 1 hora
const COLA_MAX_ITEMS = 100;                 // productos por envío a la cola
const COLA_MAX_COPIAS = 99;
const COLA_MAX_FILAS = 200;                 // filas que devuelve GET ?accion=cola
const SYNC_LOTE = 5;
const TRASLADO_LOTE = 5;             // conteos por llamada de "trasladar" (cada uno toca Sheets 2 veces)              // conteos enviados a Sheets por llamada de "Enviar pendientes"
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
const HORA_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const FOTO_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

// Mesas y personas de conteo: se editan en el panel de coordinador
// (Configuración > Conteos) y se guardan en "configuracion"; estos son los
// valores mientras nadie las cambie. conteos.html las pide con
// GET ?accion=opciones y el POST valida contra los mismos valores.
const CLAVE_MESAS = 'conteos_mesas';
const MESAS_DEFECTO = 4;
const MESAS_MAX = 50;
const VENC_ANIO_MIN = 2000, VENC_ANIO_MAX = 2100;
const RECEPCION_MAX_ATRAS_DIAS = 30;       // fecha de recepción editable: hasta 30 días atrás   // fuera de esto es un error de tipeo (p. ej. 0202)

// Checklist de cierre de bodega (cierre/cierre.html). Mismas claves y orden que
// public/shared/cierre-checklist.js (tests/cierre.test.js lo verifica).
export const CIERRE_ITEMS = [
  'electricos.tomas', 'electricos.ventiladores', 'electricos.extractores', 'electricos.aires',
  'electricos.luces', 'electricos.cargadores', 'electricos.televisores', 'electricos.microondas', 'electricos.otros',
  'hidricas.lavamanos', 'hidricas.grifos', 'hidricas.pocetas', 'hidricas.lavaplatos',
  'infra.puertas', 'infra.rejas', 'infra.ventanas', 'infra.portones', 'infra.vehiculos', 'infra.perimetro',
  'recorrido.areas', 'recorrido.personal', 'recorrido.equipos', 'recorrido.orden',
  'seguridad.alarma', 'seguridad.camaras', 'seguridad.fallas'
];
const CIERRE_MAX_ATRAS_DIAS = 60;          // se puede registrar un cierre olvidado hasta 60 días atrás
const CIERRE_FIRMA_MAX_BYTES = 300 * 1024;
const CIERRE_FIRMAR_MAX = 60;              // cierres por llamada de "cierre_firmar"
// Frase que deja de ser cierta al firmar: se quita de las observaciones
const CIERRE_PENDIENTE_FIRMA = 'Pendiente de que el responsable confirme los puntos y firme.';

// Checklist recibido → { items, cumplidos, total } o { error }.
// true = cumple, false = no cumple, null = no aplica (esa bodega no lo tiene)
function leerItemsCierre(entrada) {
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) return { error: 'Falta el checklist' };
  const items = {};
  for (const clave of CIERRE_ITEMS) {
    const v = entrada[clave];
    if (typeof v !== 'boolean' && v !== null) return { error: 'El checklist está incompleto; recarga la página' };
    items[clave] = v;
  }
  const valores = Object.values(items);
  const total = valores.filter(v => v !== null).length;
  if (!total) return { error: 'Todos los puntos están en "No aplica"' };
  return { items, total, cumplidos: valores.filter(v => v === true).length };
}

// Firma en data URL PNG → Buffer o null si no es válida
function leerFirmaCierre(firma) {
  const m = typeof firma === 'string' && firma.match(FOTO_RE);
  if (!m || m[1] !== 'image/png') return null;
  const buf = Buffer.from(m[2], 'base64');
  return buf.length && buf.length <= CIERRE_FIRMA_MAX_BYTES ? buf : null;
}

// Sube una firma y devuelve { path } o { error } (no espera más de FOTO_TIMEOUT_MS)
async function subirFirmaCierre(fecha, firma) {
  const path = `cierres/${fecha.slice(0, 7)}/${randomUUID()}.png`;
  let timer;
  const { error } = await Promise.race([
    supabaseAdmin.storage.from(BUCKET).upload(path, firma, { contentType: 'image/png', upsert: false }),
    new Promise(resolve => { timer = setTimeout(() => resolve({ error: { message: 'el almacenamiento no respondió a tiempo' } }), FOTO_TIMEOUT_MS); })
  ]).finally(() => clearTimeout(timer));
  return { path, error };
}

// AAAA-MM-DD del instante en Costa Rica
function fechaCR(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Costa_Rica' }).format(new Date(ms));
}

async function leerOpciones() {
  const opciones = { mesas: MESAS_DEFECTO, personas: PERSONAS_DEFECTO };
  const { data, error } = await supabaseAdmin
    .from('configuracion').select('clave, valor').in('clave', [CLAVE_MESAS, CLAVE_PERSONAS]);
  if (error) { console.error('Error leyendo opciones de conteos:', error); return opciones; }
  for (const { clave, valor } of data || []) {
    if (clave === CLAVE_MESAS) {
      const n = Number(valor);
      if (Number.isInteger(n) && n >= 1 && n <= MESAS_MAX) opciones.mesas = n;
    } else if (clave === CLAVE_PERSONAS) {
      const limpia = limpiarPersonas(valor);
      if (limpia) opciones.personas = limpia;
    }
  }
  return opciones;
}

// Para comparar nombres sin importar mayúsculas, tildes ni espacios de más
function normalizarNombre(s) {
  return String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function esFechaValida(s) {
  return typeof s === 'string' && FECHA_RE.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
}

function texto(v, max) {
  const s = String(v ?? '').trim();
  return s && s.length <= max ? s : null;
}

// Entero >= 0 o null si viene vacío; undefined si es inválido
function entero(v, max) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : undefined;
}

// Medida en cm (hasta 2 decimales) o null si viene vacía; undefined si es inválida
function medida(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100000 ? Math.round(n * 100) / 100 : undefined;
}

// Acceso a la cola de etiquetas: una sesión con la pestaña Impresión (la PC
// de la estación) entra sin más; el resto, como Conteos: dispositivo
// vinculado si el coordinador lo exige. Devuelve { user } o null (ya respondió).
async function accesoCola(req, res) {
  const user = await usuarioOpcional(req);
  if (user) {
    if (rolDe(user) === 'administrador') return { user };
    try { if ((await permisosDe(user))['tab-impresion']) return { user }; }
    catch (e) { console.error('Error leyendo permisos para la cola:', e); }
  }
  if (!(await exigirDispositivo(req, res))) return null;
  return { user: null };
}

// Pendientes e impresas de la última hora, o { error }. La leen la campanita y,
// junto con por_imprimir, la estación.
async function leerCola(limite) {
  const [pend, imp, cont] = await Promise.all([
    supabaseAdmin.from('etiquetas_cola').select('*')
      .is('impreso_en', null).gte('pedido_en', limite)
      .order('pedido_en', { ascending: true }).order('id', { ascending: true }).limit(COLA_MAX_FILAS),
    supabaseAdmin.from('etiquetas_cola').select('*')
      .not('impreso_en', 'is', null).gte('impreso_en', limite)
      .order('impreso_en', { ascending: false }).limit(20),
    supabaseAdmin.from('conteos')
      .select('id, tienda_id, tienda_nombre, producto_codigo, producto_nombre, lote, vencimiento, mesa, contado_por, imprimir_solicitado_en')
      .eq('imprimir', true).is('impreso_en', null).gte('imprimir_solicitado_en', limite)
      .order('imprimir_solicitado_en', { ascending: true }).limit(COLA_MAX_FILAS),
  ]);
  if (pend.error || imp.error) {
    const e = pend.error || imp.error;
    console.error('Error leyendo la cola de etiquetas:', e);
    const falta = /etiquetas_cola/.test(e.message || '') && /exist|schema cache/i.test(e.message || '');
    return { error: falta
      ? 'Falta crear la cola de etiquetas (ejecuta supabase/etiquetas_cola.sql)'
      : 'No se pudo leer la cola de etiquetas' };
  }
  // Sin la columna imprimir_solicitado_en (conteos.sql viejo) la cola
  // sigue funcionando, solo sin los conteos
  if (cont.error) console.error('Error leyendo conteos para la cola:', cont.error);
  const deCola = r => ({ tipo: 'cola', ...r });
  const conteosPend = (cont.data || []).map(({ imprimir_solicitado_en, contado_por, ...r }) => ({
    tipo: 'conteo', ...r, contado_por, copias: 1, pedido_por: contado_por, pedido_en: imprimir_solicitado_en,
  }));
  const pendientes = [...(pend.data || []).map(deCola), ...conteosPend]
    .sort((a, b) => Date.parse(a.pedido_en) - Date.parse(b.pedido_en));
  return { pendientes, impresas: (imp.data || []).map(deCola), ahora: new Date().toISOString() };
}

export default async function handler(req, res) {
  setCors(req, res, 'GET, POST, DELETE, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();

  try {

    // ── GET ?accion=opciones: mesas y personas del formulario (público) ──
    if (req.method === 'GET' && req.query?.accion === 'opciones') {
      return res.status(200).json(await leerOpciones());
    }

    // ── GET ?accion=vencimientos: conteos vencidos o por vencer (pestaña "Vencimientos") ──
    if (req.method === 'GET' && req.query?.accion === 'vencimientos') {
      const user = await requirePermiso(req, res, 'tab-conteos');
      if (!user) return;
      const hoy = fechaCR(Date.now());
      const { data, error } = await leerVencimientos(sumarDias(hoy, -VENC_ATRAS_DIAS), sumarDias(hoy, VENC_ADELANTE_DIAS));
      if (error) {
        console.error('Error consultando vencimientos:', error);
        return res.status(500).json({ error: 'No se pudieron cargar los vencimientos' });
      }
      return res.status(200).json({ hoy, conteos: data });
    }

    // ── GET ?accion=hoy: resumen del día (pestaña "Hoy") ──
    // Trae solo los bloques que el perfil puede ver en su propia pestaña.
    if (req.method === 'GET' && req.query?.accion === 'hoy') {
      const user = await requirePermiso(req, res, 'tab-hoy');
      if (!user) return;
      const ahora = Date.now();
      const hoy = fechaCR(ahora);
      const bloques = await leerHoy(await permisosDe(user), hoy, ahora);
      return res.status(200).json({ hoy, ahora: new Date(ahora).toISOString(), ...bloques });
    }

    // ── ESTACIÓN DE IMPRESIÓN (solo coordinador) ──
    // La pestaña "Impresión" de index.html, abierta en la PC de la impresora,
    // consulta cada pocos segundos los conteos que pidieron etiqueta.
    //   GET ?accion=por_imprimir              -> { ultimo_id, ahora } para arrancar
    //   GET ?accion=por_imprimir&desde=ISO    -> pendientes pedidos desde esa hora
    //     (incluye conteos viejos trasladados, que vuelven a pedir etiqueta)
    //   GET ?accion=por_imprimir&despues_de=N -> pendientes con id > N (respaldo
    //     si falta la columna imprimir_solicitado_en, y para páginas viejas)
    //     &con_cola=1                         -> además { cola }, igual a GET ?accion=cola
    //   POST ?accion=impreso {id}             -> marca impreso_en solo si nadie
    //     lo marcó antes; { reclamado } evita imprimir dos veces.
    if (req.method === 'GET' && req.query?.accion === 'por_imprimir') {
      const user = await requirePermiso(req, res, 'tab-impresion');
      if (!user) return;

      if (req.query.despues_de === undefined && req.query.desde === undefined) {
        const { data, error } = await supabaseAdmin
          .from('conteos').select('id').order('id', { ascending: false }).limit(1).maybeSingle();
        if (error) {
          console.error('Error leyendo último conteo:', error);
          return res.status(500).json({ error: 'No se pudo iniciar la estación' });
        }
        return res.status(200).json({ ultimo_id: data?.id ?? 0, ahora: new Date().toISOString() });
      }

      // con_cola: la estación recibe también la cola de etiquetas, para no hacer
      // dos peticiones por ciclo. Si la cola falla, los conteos salen igual.
      const cola = req.query.con_cola === undefined ? undefined
        : leerCola(new Date(Date.now() - COLA_VIGENCIA_MS).toISOString())
            .catch(e => { console.error('Error leyendo la cola para la estación:', e); return { error: 'No se pudo leer la cola de etiquetas' }; });

      if (req.query.desde !== undefined) {
        const desde = String(req.query.desde);
        if (isNaN(Date.parse(desde))) return res.status(400).json({ error: 'Parámetro inválido' });
        const { data, error } = await supabaseAdmin
          .from('conteos').select('*')
          .eq('imprimir', true).is('impreso_en', null).gte('imprimir_solicitado_en', desde)
          .order('imprimir_solicitado_en', { ascending: true }).order('id', { ascending: true })
          .limit(IMPRESION_LOTE);
        if (!error) return res.status(200).json({ conteos: data.map(({ foto_path, ...r }) => r), cola: await cola });
        if (!/imprimir_solicitado_en/.test(error.message || '') || req.query.despues_de === undefined) {
          console.error('Error leyendo conteos por imprimir:', error);
          return res.status(500).json({ error: 'No se pudieron leer los conteos por imprimir' });
        }
        // Falta re-ejecutar conteos.sql: seguir con el criterio por id
      }

      const despuesDe = Number(req.query.despues_de);
      if (!Number.isInteger(despuesDe) || despuesDe < 0) return res.status(400).json({ error: 'Parámetro inválido' });
      const { data, error } = await supabaseAdmin
        .from('conteos').select('*')
        .eq('imprimir', true).is('impreso_en', null).gt('id', despuesDe)
        .order('id', { ascending: true }).limit(IMPRESION_LOTE);
      if (error) {
        console.error('Error leyendo conteos por imprimir:', error);
        return res.status(500).json({ error: 'No se pudieron leer los conteos por imprimir' });
      }
      return res.status(200).json({ conteos: data.map(({ foto_path, ...r }) => r), cola: await cola });
    }

    if (req.method === 'POST' && req.query?.accion === 'impreso') {
      const user = await requirePermiso(req, res, 'tab-impresion');
      if (!user) return;

      const id = Number((req.body || {}).id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido' });
      const { data, error } = await supabaseAdmin
        .from('conteos').update({ impreso_en: new Date().toISOString() })
        .eq('id', id).is('impreso_en', null).select('id').maybeSingle();
      if (error) {
        console.error('Error marcando conteo impreso:', error);
        return res.status(500).json({ error: 'No se pudo marcar como impreso' });
      }
      return res.status(200).json({ reclamado: Boolean(data) });
    }

    // ── COLA DE ETIQUETAS (la "campanita") ──
    // Desde Impresión masiva se envían productos y copias a la cola; una
    // estación activa los imprime sola y, si no hay, quedan pendientes en la
    // campanita para que cualquiera los imprima. Las etiquetas pedidas desde
    // Conteos siguen su camino (la estación), pero si nadie las imprime
    // aparecen también en la campanita. Todo dura 1 hora.
    //   GET    ?accion=cola                         -> { pendientes, impresas, ahora }
    //   POST   ?accion=cola { quien, tienda_id, formato?: 'estandar'|'numeracion', items: [{ producto_codigo, copias }] }
    //   POST   ?accion=cola_impreso { tipo: 'cola'|'conteo', id, quien? } -> { reclamado }
    //   DELETE ?accion=cola { id }                   -> quita una etiqueta pendiente
    // Acceso: público como Conteos (dispositivo vinculado si se exige); una
    // sesión con la pestaña Impresión (la PC de la estación) no lo necesita.
    const accionCola = req.query?.accion;
    if ((accionCola === 'cola' && ['GET', 'POST', 'DELETE'].includes(req.method))
        || (accionCola === 'cola_impreso' && req.method === 'POST')) {
      // La lectura no pasa por rateLimit: toda la bodega sale por la misma IP y
      // la campanita consulta cada 30 s en cada equipo
      if (req.method !== 'GET' && !rateLimit(req, res, { max: 60, windowMs: 60000, clave: 'cola' })) return;
      const acceso = await accesoCola(req, res);
      if (!acceso) return;
      const limite = new Date(Date.now() - COLA_VIGENCIA_MS).toISOString();

      if (req.method === 'GET') {
        const cola = await leerCola(limite);
        return cola.error ? res.status(500).json(cola) : res.status(200).json(cola);
      }

      const b = req.body || {};

      if (req.method === 'POST' && accionCola === 'cola') {
        let quien;
        if (acceso.user) quien = nombreDe(acceso.user);
        else {
          const personas = await leerPersonas();
          quien = personas.find(p => normalizarNombre(p) === normalizarNombre(b.quien));
          if (!quien) return res.status(400).json({ error: 'Elige quién eres de la lista' });
        }
        const tiendaId = Number(b.tienda_id);
        if (!Number.isInteger(tiendaId) || tiendaId <= 0) return res.status(400).json({ error: 'Tienda inválida' });
        const formato = b.formato ?? 'estandar';
        if (formato !== 'estandar' && formato !== 'numeracion') return res.status(400).json({ error: 'Tipo de etiqueta inválido' });
        const items = Array.isArray(b.items) ? b.items : [];
        if (!items.length || items.length > COLA_MAX_ITEMS) {
          return res.status(400).json({ error: `Envía entre 1 y ${COLA_MAX_ITEMS} productos` });
        }
        const copiasPor = new Map();
        for (const it of items) {
          const codigo = texto(it?.producto_codigo, 100);
          const copias = Number(it?.copias);
          if (!codigo || !Number.isInteger(copias) || copias < 1 || copias > COLA_MAX_COPIAS) {
            return res.status(400).json({ error: 'Producto o cantidad de copias inválida' });
          }
          copiasPor.set(codigo, Math.min(COLA_MAX_COPIAS, (copiasPor.get(codigo) || 0) + copias));
        }

        const { data: tienda, error: tErr } = await supabaseAdmin
          .from('tiendas').select('id, nombre').eq('id', tiendaId).maybeSingle();
        if (tErr) throw tErr;
        if (!tienda) return res.status(400).json({ error: 'La tienda no existe' });
        const codigos = [...copiasPor.keys()];
        const { data: prods, error: pErr } = await supabaseAdmin
          .from('productos').select('codigo, nombre').eq('tienda_id', tiendaId).in('codigo', codigos);
        if (pErr) throw pErr;
        const nombres = new Map((prods || []).map(p => [String(p.codigo), p.nombre]));
        const faltan = codigos.filter(c => !nombres.has(c));
        if (faltan.length) return res.status(400).json({ error: `No existen en ${tienda.nombre}: ${faltan.slice(0, 5).join(', ')}` });

        // Lo vencido se borra aquí (impreso o no): la cola nunca crece
        const { error: lErr } = await supabaseAdmin.from('etiquetas_cola').delete().lt('pedido_en', limite);
        if (lErr) console.error('Error limpiando la cola de etiquetas:', lErr);

        // Si el producto ya está pendiente con el mismo tipo de etiqueta se suman
        // las copias (y se renueva la hora). select('*'): formato puede no existir
        // todavía (falta re-ejecutar etiquetas_cola.sql) y entonces todo es estándar
        const { data: previas, error: eErr } = await supabaseAdmin
          .from('etiquetas_cola').select('*')
          .eq('tienda_id', tiendaId).in('producto_codigo', codigos).is('impreso_en', null).gte('pedido_en', limite);
        if (eErr) throw eErr;
        const ahora = new Date().toISOString();
        const nuevas = [];
        let etiquetas = 0;
        for (const codigo of codigos) {
          const copias = copiasPor.get(codigo);
          etiquetas += copias;
          const previa = (previas || []).find(p => p.producto_codigo === codigo && (p.formato || 'estandar') === formato);
          if (previa) {
            const { error } = await supabaseAdmin.from('etiquetas_cola')
              .update({ copias: Math.min(COLA_MAX_COPIAS, previa.copias + copias), pedido_por: quien, pedido_en: ahora })
              .eq('id', previa.id).is('impreso_en', null);
            if (error) throw error;
          } else {
            nuevas.push({ tienda_id: tiendaId, tienda_nombre: tienda.nombre, producto_codigo: codigo,
              producto_nombre: nombres.get(codigo), copias, pedido_por: quien, pedido_en: ahora,
              ...(formato === 'estandar' ? {} : { formato }) });
          }
        }
        if (nuevas.length) {
          const { error } = await supabaseAdmin.from('etiquetas_cola').insert(nuevas);
          if (error && formato !== 'estandar' && /formato/.test(error.message || '')) {
            console.error('Falta la columna formato en etiquetas_cola:', error);
            return res.status(500).json({ error: 'La cola todavía no acepta Numeración (falta ejecutar supabase/etiquetas_cola.sql). Usa Imprimir.' });
          }
          if (error) throw error;
        }
        return res.status(201).json({ productos: codigos.length, etiquetas, sumadas: codigos.length - nuevas.length });
      }

      if (req.method === 'POST' && accionCola === 'cola_impreso') {
        const id = Number(b.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido' });
        if (b.tipo !== 'cola' && b.tipo !== 'conteo') return res.status(400).json({ error: 'Tipo inválido' });
        const ahora = new Date().toISOString();
        const { data, error } = b.tipo === 'conteo'
          ? await supabaseAdmin.from('conteos').update({ impreso_en: ahora })
            .eq('id', id).eq('imprimir', true).is('impreso_en', null).select('id').maybeSingle()
          : await supabaseAdmin.from('etiquetas_cola')
            .update({ impreso_en: ahora, impreso_por: acceso.user ? nombreDe(acceso.user) : (texto(b.quien, 80) || null) })
            .eq('id', id).is('impreso_en', null).select('id').maybeSingle();
        if (error) {
          console.error('Error marcando etiqueta impresa:', error);
          return res.status(500).json({ error: 'No se pudo marcar como impresa' });
        }
        return res.status(200).json({ reclamado: Boolean(data) });
      }

      // DELETE: solo etiquetas pendientes de la cola (un conteo sigue su camino)
      const id = Number(b.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido' });
      const { data, error } = await supabaseAdmin.from('etiquetas_cola')
        .delete().eq('id', id).is('impreso_en', null).select('id').maybeSingle();
      if (error) throw error;
      return res.status(200).json({ quitada: Boolean(data) });
    }

    // ── POST ?accion=trasladar (solo coordinador) ──
    // Mueve conteos a otra tienda y, por conteo, a otro ID de producto
    // (p. ej. de una tienda transitoria a la tienda real).
    // Body: { destino_tienda_id, items: [{ id, producto_codigo, cantidad?, cajas? }] }, máx.
    // TRASLADO_LOTE por llamada (el panel envía en tandas). Registra cada
    // movimiento en conteos_traslados y mueve la fila en Google Sheets.
    if (req.method === 'POST' && req.query?.accion === 'trasladar') {
      const user = await requirePermiso(req, res, 'tab-conteos');
      if (!user) return;

      const b = req.body || {};
      const destinoId = Number(b.destino_tienda_id);
      const items = Array.isArray(b.items) ? b.items : [];
      // Etiqueta nueva para lo trasladado: la estación de impresión la toma sola
      const pedirEtiqueta = b.imprimir === true
        ? () => ({ imprimir: true, impreso_en: null, imprimir_solicitado_en: new Date().toISOString() })
        : () => ({});
      if (!Number.isInteger(destinoId) || destinoId <= 0) return res.status(400).json({ error: 'Elige la tienda destino' });
      if (!items.length || items.length > TRASLADO_LOTE) {
        return res.status(400).json({ error: `Envía entre 1 y ${TRASLADO_LOTE} conteos por llamada` });
      }
      const pedidos = [];
      for (const it of items) {
        const id = Number(it?.id);
        const codigo = texto(it?.producto_codigo, 64);
        if (!Number.isInteger(id) || id <= 0 || !codigo) return res.status(400).json({ error: 'Cada conteo necesita un ID de producto válido' });
        // cantidad omitida = todo el conteo; menor al total = traslado parcial
        const cantidad = it.cantidad == null ? null : entero(it.cantidad, 10000000);
        const cajas = it.cajas == null ? null : entero(it.cajas, 100000);
        if (cantidad === undefined || cantidad === 0) return res.status(400).json({ error: 'La cantidad a trasladar debe ser al menos 1' });
        if (cajas === undefined) return res.status(400).json({ error: 'Cajas trasladadas inválidas' });
        pedidos.push({ id, codigo, cantidad, cajas });
      }

      const { data: destino, error: dErr } = await supabaseAdmin
        .from('tiendas').select('id, nombre').eq('id', destinoId).maybeSingle();
      if (dErr) {
        console.error('Error buscando tienda destino:', dErr);
        return res.status(500).json({ error: 'No se pudo validar la tienda destino' });
      }
      if (!destino) return res.status(400).json({ error: 'La tienda destino no existe' });

      const { data: actuales, error: cErr } = await supabaseAdmin
        .from('conteos').select('*').in('id', pedidos.map(p => p.id));
      if (cErr) {
        console.error('Error leyendo conteos a trasladar:', cErr);
        return res.status(500).json({ error: 'No se pudieron leer los conteos' });
      }
      const { data: prods } = await supabaseAdmin
        .from('productos').select('codigo, nombre')
        .eq('tienda_id', destinoId).in('codigo', [...new Set(pedidos.map(p => p.codigo))]);
      const nombrePorCodigo = new Map((prods || []).map(p => [p.codigo, p.nombre]));

      const resultados = [];
      for (const { id, codigo, cantidad, cajas } of pedidos) {
        const c = actuales.find(x => x.id === id);
        if (!c) { resultados.push({ id, ok: false, error: 'El conteo ya no existe' }); continue; }
        const de = { tienda: c.tienda_nombre, codigo: c.producto_codigo, nombre: c.producto_nombre };
        if (cantidad != null && cantidad > c.cantidad) {
          resultados.push({ id, ok: false, error: `Solo hay ${c.cantidad} u. en ese conteo` });
          continue;
        }

        // ── Parcial: dividir el conteo en una transacción (función SQL) ──
        if (cantidad != null && cantidad < c.cantidad) {
          const nombreP = nombrePorCodigo.get(codigo) ?? (codigo === c.producto_codigo ? c.producto_nombre : null);
          const cajasT = cajas || 1;
          const { data: nuevoId, error: pErr } = await supabaseAdmin.rpc('trasladar_parcial_conteo', {
            p_id: id, p_cantidad: cantidad, p_cajas: cajasT,
            p_tienda_id: destino.id, p_tienda_nombre: destino.nombre,
            p_codigo: codigo, p_nombre: nombreP, p_por: user.email || null
          });
          if (pErr) {
            console.error('Error en traslado parcial:', id, pErr);
            const falta = /trasladar_parcial_conteo|function/i.test(pErr.message || '') && !/inválid|existe|al menos/.test(pErr.message || '');
            resultados.push({ id, ok: false, error: falta ? 'Falta ejecutar supabase/conteos.sql' : (pErr.message || 'No se pudo trasladar') });
            continue;
          }
          if (b.imprimir === true) {
            const { error: iErr } = await supabaseAdmin.from('conteos').update(pedirEtiqueta()).eq('id', nuevoId);
            if (iErr) console.error('No se pudo pedir la etiqueta del traslado parcial:', nuevoId, iErr.message);
          }
          const { data: filas } = await supabaseAdmin.from('conteos').select('*').in('id', [id, nuevoId]);
          const original = (filas || []).find(x => x.id === id);
          const nuevo = (filas || []).find(x => x.id === nuevoId);
          // Sheets: actualizar la fila del original (borrar + agregar) y agregar la nueva
          if (sheetsHabilitado()) {
            if (original && await eliminarConteoDeSheets(id) && await enviarConteoASheets(original)) {
              await supabaseAdmin.from('conteos').update({ en_sheets: true }).eq('id', id);
            }
            if (nuevo && await enviarConteoASheets(nuevo)) {
              await supabaseAdmin.from('conteos').update({ en_sheets: true }).eq('id', nuevoId);
            }
          }
          resultados.push({
            id, ok: true, parcial: true, nuevo_id: nuevoId, de,
            a: { tienda: destino.nombre, codigo, nombre: nombreP },
            cantidad, total: c.cantidad, restante: original ? original.cantidad : c.cantidad - cantidad,
            cajas: cajasT, lote: c.lote
          });
          continue;
        }

        if (c.tienda_id === destinoId && c.producto_codigo === codigo) {
          resultados.push({ id, ok: true, sin_cambios: true, de, a: de });
          continue;
        }
        const nombre = nombrePorCodigo.get(codigo) ?? (codigo === c.producto_codigo ? c.producto_nombre : null);
        const ahora = new Date().toISOString();
        const cambios = {
          tienda_id: destino.id,
          tienda_nombre: destino.nombre,
          producto_codigo: codigo,
          producto_nombre: nombre,
          trasladado_de: `${c.tienda_nombre} · ID ${c.producto_codigo}`,
          trasladado_en: ahora,
          en_sheets: false
        };
        let { data: nuevo, error: uErr } = await supabaseAdmin
          .from('conteos').update({ ...cambios, ...pedirEtiqueta() }).eq('id', id).select('*').single();
        // Sin la columna imprimir_solicitado_en (falta re-ejecutar conteos.sql):
        // trasladar igual, sin pedir la etiqueta
        if (uErr && /imprimir_solicitado_en/.test(uErr.message || '')) {
          console.error('Traslado sin etiqueta; re-ejecutar supabase/conteos.sql:', uErr.message);
          ({ data: nuevo, error: uErr } = await supabaseAdmin
            .from('conteos').update(cambios).eq('id', id).select('*').single());
        }
        if (uErr) {
          console.error('Error trasladando conteo:', id, uErr);
          const falta = /trasladado_|imprimir_solicitado_en|column/.test(uErr.message || '');
          resultados.push({ id, ok: false, error: falta ? 'Falta ejecutar supabase/conteos.sql' : 'No se pudo trasladar' });
          continue;
        }

        const { error: hErr } = await supabaseAdmin.from('conteos_traslados').insert({
          conteo_id: id,
          de_tienda_nombre: c.tienda_nombre,
          de_producto_codigo: c.producto_codigo,
          a_tienda_nombre: destino.nombre,
          a_producto_codigo: codigo,
          cantidad: c.cantidad,
          trasladado_por: user.email || null
        });
        if (hErr) console.error('Error registrando historial de traslado:', id, hErr);

        // Google Sheets: sacar la fila de la pestaña vieja y ponerla en la nueva.
        // Si falla, queda en_sheets = false y "Enviar pendientes" lo termina.
        if (sheetsHabilitado() && await eliminarConteoDeSheets(id) && await enviarConteoASheets(nuevo)) {
          await supabaseAdmin.from('conteos').update({ en_sheets: true }).eq('id', id);
        }

        resultados.push({
          id, ok: true, de,
          a: { tienda: destino.nombre, codigo, nombre },
          cantidad: nuevo.cantidad, cajas: nuevo.cajas, lote: nuevo.lote
        });
      }

      // Bitácora: un registro por llamada con los conteos que sí se movieron
      const movidos = resultados.filter(r => r.ok && !r.sin_cambios);
      if (movidos.length) {
        const lista = movidos.map(r =>
          `#${r.id} ${r.de.tienda} ID ${r.de.codigo} → ID ${r.a.codigo}${r.parcial ? ` (${r.cantidad} de ${r.total} u.)` : ` (${r.cantidad} u.)`}`);
        await registrar(user, 'conteo_trasladar',
          `Trasladó ${movidos.length} conteo${movidos.length === 1 ? '' : 's'} a ${destino.nombre}: ${lista.join('; ')}`,
          { destino_tienda_id: destino.id, conteos: movidos.map(r => r.id) });
      }
      return res.status(200).json({ destino: destino.nombre, resultados });
    }

    // ── POST ?accion=sincronizar: reenviar a Google Sheets los conteos que
    // no llegaron (Google caído, o anteriores a configurar la hoja). Solo
    // coordinador; procesa un lote por llamada y el panel repite hasta 0.
    if (req.method === 'POST' && req.query?.accion === 'sincronizar') {
      const user = await requirePermiso(req, res, 'tab-conteos');
      if (!user) return;
      if (!sheetsHabilitado()) return res.status(400).json({ error: 'Google Sheets no está configurado' });

      const { data: lote, error } = await supabaseAdmin
        .from('conteos').select('*').eq('en_sheets', false)
        .order('id', { ascending: true }).limit(SYNC_LOTE);
      if (error) {
        console.error('Error leyendo conteos pendientes:', error);
        return res.status(500).json({ error: 'No se pudieron leer los pendientes' });
      }

      let enviados = 0;
      for (const c of lote) {
        // Borrar antes de agregar: un pendiente puede ser un conteo trasladado
        // (su fila sigue en la pestaña vieja) o el original de un traslado
        // parcial (fila con la cantidad vieja). Sin esto, "agregar" lo ve como
        // duplicado y no lo actualiza. Si no estaba, borrar no hace nada.
        if (!(await eliminarConteoDeSheets(c.id))) break;
        if (!(await enviarConteoASheets(c))) break;   // Google falla: no seguir insistiendo
        await supabaseAdmin.from('conteos').update({ en_sheets: true }).eq('id', c.id);
        enviados++;
      }

      const { count } = await supabaseAdmin
        .from('conteos').select('id', { count: 'exact', head: true }).eq('en_sheets', false);
      if (lote.length && !enviados) {
        return res.status(502).json({ error: 'Google Sheets no respondió. Intenta más tarde.', pendientes: count ?? null });
      }
      return res.status(200).json({ enviados, pendientes: count ?? 0 });
    }

    // ── CIERRE DE BODEGA (cierre/cierre.html, público como el conteo) ──
    //   GET  ?accion=cierres[&dias=N]  -> { hoy, cierres: [...] } de los últimos N días (sin la firma,
    //        solo "firmado": true|false)
    //   POST ?accion=cierre { fecha, bodega, responsable, items, observaciones?, firma, reemplazar? }
    // Un cierre por día y bodega: si ya existe responde 409 codigo 'cierre_existe'
    // y el celular pregunta antes de mandar reemplazar: true.
    if (req.method === 'GET' && req.query?.accion === 'cierres') {
      if (!rateLimit(req, res, { max: 60, windowMs: 60000, clave: 'cierres-leer' })) return;
      const dias = Math.min(CIERRE_MAX_ATRAS_DIAS, Math.max(1, Number(req.query.dias) || 21));
      const hoy = fechaCR(Date.now());
      const desde = fechaCR(Date.now() - dias * 86400000);
      const { data, error } = await supabaseAdmin
        .from('cierres_bodega')
        .select('id, fecha, bodega, responsable, items, cumplidos, total, observaciones, firma_path, creado_en, actualizado_en')
        .gte('fecha', desde).lte('fecha', hoy)
        .order('fecha', { ascending: false }).order('id', { ascending: false })
        .limit(MAX_FILAS);
      if (error) {
        console.error('Error consultando cierres de bodega:', error);
        const falta = /cierres_bodega/.test(error.message || '') && /exist|relation|schema/i.test(error.message || '');
        return res.status(500).json({ error: falta ? 'Falta ejecutar supabase/cierres_bodega.sql' : 'No se pudieron cargar los cierres' });
      }
      return res.status(200).json({ hoy, cierres: (data || []).map(({ firma_path, ...c }) => ({ ...c, firmado: !!firma_path })) });
    }

    if (req.method === 'POST' && req.query?.accion === 'cierre') {
      if (!rateLimit(req, res, { max: 20, windowMs: 60000, clave: 'cierre' })) return;
      if (!(await exigirDispositivo(req, res))) return;

      const b = req.body || {};
      const hoy = fechaCR(Date.now());
      const minimo = fechaCR(Date.now() - CIERRE_MAX_ATRAS_DIAS * 86400000);
      if (!esFechaValida(b.fecha)) return res.status(400).json({ error: 'Elige la fecha del cierre' });
      if (b.fecha > hoy) return res.status(400).json({ error: 'La fecha del cierre no puede ser en el futuro' });
      if (b.fecha < minimo) return res.status(400).json({ error: `La fecha del cierre no puede ser de hace más de ${CIERRE_MAX_ATRAS_DIAS} días` });

      const bodega = texto(String(b.bodega ?? '').replace(/\s+/g, ' '), 60);
      if (!bodega) return res.status(400).json({ error: 'Indica la bodega (máximo 60 caracteres)' });
      const personas = await leerPersonas();
      const responsable = personas.find(p => normalizarNombre(p) === normalizarNombre(b.responsable)) || null;
      if (!responsable) return res.status(400).json({ error: 'Elige el responsable de la lista' });

      const { items, cumplidos, total, error: errItems } = leerItemsCierre(b.items);
      if (errItems) return res.status(400).json({ error: errItems });
      const observaciones = String(b.observaciones ?? '').trim();
      if (observaciones.length > 1000) return res.status(400).json({ error: 'Las observaciones son muy largas (máximo 1000 caracteres)' });
      if (cumplidos < total && !observaciones) {
        return res.status(400).json({ error: 'Explica en observaciones lo que no se cumplió' });
      }

      const firma = leerFirmaCierre(b.firma);
      if (!firma) return res.status(400).json({ error: 'Falta la firma del responsable o no es válida' });

      const { data: previo, error: pErr } = await supabaseAdmin
        .from('cierres_bodega').select('id, responsable, firma_path, creado_en, actualizado_en')
        .eq('fecha', b.fecha).ilike('bodega', bodega.replace(/[\\%_]/g, c => '\\' + c)).maybeSingle();
      if (pErr) {
        console.error('Error buscando cierre previo:', pErr);
        const falta = /cierres_bodega/.test(pErr.message || '') && /exist|relation|schema/i.test(pErr.message || '');
        return res.status(500).json({ error: falta ? 'Falta ejecutar supabase/cierres_bodega.sql' : 'No se pudo revisar si ya había un cierre' });
      }
      if (previo && b.reemplazar !== true) {
        return res.status(409).json({
          error: `Ya hay un cierre de ese día, hecho por ${previo.responsable}`,
          codigo: 'cierre_existe',
          cierre: { id: previo.id, responsable: previo.responsable, creado_en: previo.actualizado_en || previo.creado_en }
        });
      }

      const { path, error: upErr } = await subirFirmaCierre(b.fecha, firma);
      let firmaPath = path;
      let avisoFirma = null;
      if (upErr) {
        console.error('Error subiendo firma de cierre:', upErr);
        avisoFirma = 'La firma no se pudo guardar; el cierre quedó registrado sin ella.';
        firmaPath = null;
      }

      const fila = { fecha: b.fecha, bodega, responsable, items, cumplidos, total, observaciones: observaciones || null, firma_path: firmaPath };
      const consulta = previo
        ? supabaseAdmin.from('cierres_bodega').update({ ...fila, actualizado_en: new Date().toISOString() }).eq('id', previo.id)
        : supabaseAdmin.from('cierres_bodega').insert(fila);
      const { data, error } = await consulta.select('id, fecha, bodega, responsable, cumplidos, total, creado_en, actualizado_en').single();
      if (error) {
        console.error('Error guardando cierre de bodega:', error);
        if (firmaPath) await supabaseAdmin.storage.from(BUCKET).remove([firmaPath]);
        if (error.code === '23505') {
          return res.status(409).json({ error: 'Alguien acaba de guardar el cierre de ese día', codigo: 'cierre_existe', cierre: null });
        }
        const falta = /cierres_bodega/.test(error.message || '') && /exist|relation|schema/i.test(error.message || '');
        return res.status(500).json({ error: falta ? 'Falta ejecutar supabase/cierres_bodega.sql' : 'No se pudo guardar el cierre' });
      }
      if (previo?.firma_path) await supabaseAdmin.storage.from(BUCKET).remove([previo.firma_path]);

      const hora = new Intl.DateTimeFormat('es-CR', {
        timeZone: 'America/Costa_Rica', hour: '2-digit', minute: '2-digit', hour12: true
      }).format(new Date(data.actualizado_en || data.creado_en));
      return res.status(previo ? 200 : 201).json({ cierre: { ...data, hora }, reemplazado: !!previo, aviso_firma: avisoFirma });
    }

    // ── FIRMA ÚNICA: el responsable confirma varios cierres suyos que quedaron
    // sin firma y los firma una sola vez en persona ──
    //   POST ?accion=cierre_firmar { responsable, firma, cierres: [{ id, items, nota? }] }
    // Solo cierres sin firma, de esa persona y de los últimos 60 días: nunca
    // cambia uno ya firmado ni reutiliza una firma guardada. Cada cierre recibe
    // su propio archivo (borrar o rehacer uno no toca la firma de los demás) y
    // sus observaciones dicen cuándo se firmó. Si algo no es válido no se guarda
    // ninguno; "omitidos" trae los que otro equipo firmó o cambió mientras tanto.
    if (req.method === 'POST' && req.query?.accion === 'cierre_firmar') {
      if (!rateLimit(req, res, { max: 20, windowMs: 60000, clave: 'cierre-firmar' })) return;
      if (!(await exigirDispositivo(req, res))) return;

      const b = req.body || {};
      const personas = await leerPersonas();
      const responsable = personas.find(p => normalizarNombre(p) === normalizarNombre(b.responsable)) || null;
      if (!responsable) return res.status(400).json({ error: 'Elige el responsable de la lista' });
      const firma = leerFirmaCierre(b.firma);
      if (!firma) return res.status(400).json({ error: 'Falta la firma del responsable o no es válida' });

      const pedidos = Array.isArray(b.cierres) ? b.cierres : [];
      const ids = pedidos.map(p => Number(p?.id));
      if (!ids.length) return res.status(400).json({ error: 'Marca al menos un día para firmar' });
      if (ids.length > CIERRE_FIRMAR_MAX) return res.status(400).json({ error: `Se pueden firmar hasta ${CIERRE_FIRMAR_MAX} cierres a la vez` });
      if (ids.some(id => !Number.isInteger(id) || id < 1) || new Set(ids).size !== ids.length) {
        return res.status(400).json({ error: 'La lista de cierres no es válida; recarga la página' });
      }

      const { data: filas, error: fErr } = await supabaseAdmin
        .from('cierres_bodega').select('id, fecha, bodega, responsable, observaciones, firma_path').in('id', ids);
      if (fErr) {
        console.error('Error consultando cierres por firmar:', fErr);
        return res.status(500).json({ error: 'No se pudieron revisar los cierres' });
      }
      const porId = new Map((filas || []).map(f => [Number(f.id), f]));
      const hoy = fechaCR(Date.now());
      const minimo = fechaCR(Date.now() - CIERRE_MAX_ATRAS_DIAS * 86400000);
      const [anio, mes, dia] = hoy.split('-');
      const cambios = [];
      for (const p of pedidos) {
        const f = porId.get(Number(p.id));
        if (!f || f.firma_path) return res.status(409).json({ error: 'Uno de los cierres ya se firmó o se borró; recarga la lista', codigo: 'cierre_cambio' });
        if (normalizarNombre(f.responsable) !== normalizarNombre(responsable)) {
          return res.status(403).json({ error: `El cierre del ${f.fecha} es de ${f.responsable}: solo esa persona lo puede firmar` });
        }
        if (f.fecha > hoy || f.fecha < minimo) {
          return res.status(400).json({ error: `El cierre del ${f.fecha} es de hace más de ${CIERRE_MAX_ATRAS_DIAS} días y ya no se puede firmar` });
        }
        const { items, cumplidos, total, error: errItems } = leerItemsCierre(p.items);
        if (errItems) return res.status(400).json({ error: `Cierre del ${f.fecha}: ${errItems}` });
        const nota = String(p.nota ?? '').trim();
        if (cumplidos < total && !nota) return res.status(400).json({ error: `Cierre del ${f.fecha}: explica lo que no se cumplió` });
        const observaciones = [
          String(f.observaciones || '').replace(CIERRE_PENDIENTE_FIRMA, '').trim(),
          nota,
          `Confirmado y firmado ${f.fecha === hoy ? '' : 'después, '}el ${dia}/${mes}/${anio}, por ${responsable}.`
        ].filter(Boolean).join(' ');
        if (observaciones.length > 1000) return res.status(400).json({ error: `Cierre del ${f.fecha}: la explicación es muy larga` });
        cambios.push({ id: Number(f.id), fecha: f.fecha, fila: { responsable, items, cumplidos, total, observaciones } });
      }

      // Primero todas las firmas: si una falla no se toca ningún cierre
      const subidas = await Promise.all(cambios.map(c => subirFirmaCierre(c.fecha, firma)));
      const fallo = subidas.find(s => s.error);
      if (fallo) {
        console.error('Error subiendo la firma de varios cierres:', fallo.error);
        await supabaseAdmin.storage.from(BUCKET).remove(subidas.map(s => s.path));
        return res.status(502).json({ error: 'No se pudo guardar la firma; intenta otra vez' });
      }

      const ahora = new Date().toISOString();
      const firmados = [], omitidos = [], sinUso = [];
      await Promise.all(cambios.map(async (c, i) => {
        // .is(firma_path, null): si otro equipo lo firmó entretanto no se pisa
        const { data, error } = await supabaseAdmin.from('cierres_bodega')
          .update({ ...c.fila, firma_path: subidas[i].path, actualizado_en: ahora })
          .eq('id', c.id).is('firma_path', null).select('id').maybeSingle();
        if (error) console.error(`Error firmando el cierre ${c.id}:`, error);
        if (error || !data) { omitidos.push({ id: c.id, fecha: c.fecha }); sinUso.push(subidas[i].path); }
        else firmados.push({ id: c.id, ...c.fila, actualizado_en: ahora, firmado: true });
      }));
      if (sinUso.length) await supabaseAdmin.storage.from(BUCKET).remove(sinUso);
      if (!firmados.length) return res.status(500).json({ error: 'No se pudo firmar ningún cierre; recarga la lista e intenta otra vez' });
      return res.status(200).json({ firmados, omitidos });
    }

    // ── CIERRES DE BODEGA: pestaña "Cierres" del panel (coordinador) ──
    //   GET    ?accion=cierres_panel&desde&hasta[&bodega]  -> con la firma (URL firmada 1 h)
    //   DELETE ?accion=cierre { id }                       -> borra el cierre y su firma
    if (req.method === 'GET' && req.query?.accion === 'cierres_panel') {
      const user = await requirePermiso(req, res, 'tab-cierres');
      if (!user) return;
      const { desde, hasta } = req.query;
      if (!esFechaValida(desde) || !esFechaValida(hasta) || desde > hasta) {
        return res.status(400).json({ error: 'Fechas inválidas (formato AAAA-MM-DD)' });
      }
      if ((Date.parse(hasta) - Date.parse(desde)) / 86400000 > MAX_RANGO_DIAS) {
        return res.status(400).json({ error: `El rango máximo es de ${MAX_RANGO_DIAS} días` });
      }
      const { data, error } = await supabaseAdmin
        .from('cierres_bodega').select('*')
        .gte('fecha', desde).lte('fecha', hasta)
        .order('fecha', { ascending: false }).order('id', { ascending: false })
        .limit(MAX_FILAS);
      if (error) {
        console.error('Error consultando cierres (panel):', error);
        const falta = /cierres_bodega/.test(error.message || '') && /exist|relation|schema/i.test(error.message || '');
        return res.status(500).json({ error: falta ? 'Falta ejecutar supabase/cierres_bodega.sql' : 'No se pudieron cargar los cierres' });
      }
      const paths = data.map(c => c.firma_path).filter(Boolean);
      const urls = new Map();
      if (paths.length) {
        const { data: firmadas, error: sErr } = await supabaseAdmin.storage.from(BUCKET).createSignedUrls(paths, URL_FIRMADA_SEG);
        if (sErr) console.error('Error firmando firmas de cierres:', sErr);
        (firmadas || []).forEach(f => { if (f.signedUrl) urls.set(f.path, f.signedUrl); });
      }
      return res.status(200).json({
        hoy: fechaCR(Date.now()),
        cierres: data.map(({ firma_path, ...c }) => ({ ...c, firma_url: urls.get(firma_path) || null })),
        truncado: data.length === MAX_FILAS
      });
    }

    if (req.method === 'DELETE' && req.query?.accion === 'cierre') {
      const user = await requirePermiso(req, res, 'tab-cierres');
      if (!user) return;
      const id = Number((req.body || {}).id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido' });
      const { data, error } = await supabaseAdmin
        .from('cierres_bodega').delete().eq('id', id)
        .select('*').maybeSingle();
      if (error) {
        console.error('Error borrando cierre de bodega:', error);
        return res.status(500).json({ error: 'No se pudo borrar el cierre' });
      }
      if (!data) return res.status(404).json({ error: 'El cierre ya no existe' });
      if (data.firma_path) {
        const { error: rmErr } = await supabaseAdmin.storage.from(BUCKET).remove([data.firma_path]);
        if (rmErr) console.error('Error borrando firma de cierre:', rmErr);
      }
      await registrar(user, 'cierre_borrar',
        `Borró el cierre de bodega #${id}: ${data.bodega}, ${data.fecha}, de ${data.responsable} (${data.cumplidos}/${data.total} cumplían)`,
        { cierre_id: id });
      return res.status(200).json({ ok: true });
    }

    // ── POST ?accion=recepcion: registrar una recepción de mercancía ──
    // Pública como el conteo (recepcion.html, desde el celular). Va en este
    // handler porque Vercel Hobby no admite más funciones (ver CLAUDE.md).
    // Body: { tienda_id, cajas, recibido_por, foto, recibido_en? }. La fecha y
    // hora se pueden corregir en el celular (recibido_en, ISO); sin ella vale la
    // del servidor. creado_en guarda siempre cuándo se registró de verdad.
    if (req.method === 'POST' && req.query?.accion === 'recepcion') {
      if (!rateLimit(req, res, { max: 20, windowMs: 60000, clave: 'recepcion' })) return;
      if (!(await exigirDispositivo(req, res))) return;

      const b = req.body || {};
      const tiendaId = Number(b.tienda_id);
      const cajas = entero(b.cajas, 100000);
      const personas = await leerPersonas();
      const recibidoPor = personas.find(p => normalizarNombre(p) === normalizarNombre(b.recibido_por)) || null;

      if (!Number.isInteger(tiendaId) || tiendaId <= 0) return res.status(400).json({ error: 'Selecciona la tienda' });
      if (!cajas) return res.status(400).json({ error: 'La cantidad de cajas debe ser un número entero de al menos 1' });
      if (!recibidoPor) return res.status(400).json({ error: 'Elige quién recibió de la lista' });
      let recibidoEn = null;
      if (b.recibido_en != null && b.recibido_en !== '') {
        const t = Date.parse(String(b.recibido_en));
        if (!Number.isFinite(t)) return res.status(400).json({ error: 'Fecha y hora de la recepción inválidas' });
        if (t > Date.now() + 5 * 60000) return res.status(400).json({ error: 'La fecha y hora de la recepción no pueden ser en el futuro' });
        if (t < Date.now() - RECEPCION_MAX_ATRAS_DIAS * 86400000) {
          return res.status(400).json({ error: `La fecha de la recepción no puede ser de hace más de ${RECEPCION_MAX_ATRAS_DIAS} días` });
        }
        recibidoEn = new Date(t).toISOString();
      }

      const m = typeof b.foto === 'string' && b.foto.match(FOTO_RE);
      if (!m) return res.status(400).json({ error: 'Toma la foto de la mercancía' });
      const buffer = Buffer.from(m[2], 'base64');
      if (!buffer.length || buffer.length > MAX_FOTO_BYTES) return res.status(400).json({ error: 'La foto es demasiado grande' });

      const { data: tienda, error: tErr } = await supabaseAdmin
        .from('tiendas').select('id, nombre').eq('id', tiendaId).maybeSingle();
      if (tErr) {
        console.error('Error buscando tienda (recepción):', tErr);
        return res.status(500).json({ error: 'No se pudo validar la tienda' });
      }
      if (!tienda) return res.status(400).json({ error: 'La tienda no existe' });

      // Misma lógica que la foto del conteo: si Storage falla, se guarda sin foto
      const mes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Costa_Rica', year: 'numeric', month: '2-digit' }).format(new Date());
      let fotoPath = `recepciones/${mes}/${randomUUID()}.${EXT[m[1]]}`;
      let avisoFoto = null;
      let timer;
      const { error: upErr } = await Promise.race([
        supabaseAdmin.storage.from(BUCKET).upload(fotoPath, buffer, { contentType: m[1], upsert: false }),
        new Promise(resolve => { timer = setTimeout(() => resolve({ error: { message: 'el almacenamiento de fotos no respondió a tiempo' } }), FOTO_TIMEOUT_MS); })
      ]).finally(() => clearTimeout(timer));
      if (upErr) {
        console.error('Error subiendo foto de recepción:', upErr);
        avisoFoto = `La foto no se pudo guardar (${upErr.message || upErr.error || 'error de almacenamiento'}); la recepción se guardó sin foto.`;
        fotoPath = null;
      }

      const fila = {
        tienda_id: tienda.id,
        tienda_nombre: tienda.nombre,
        cajas,
        recibido_por: recibidoPor,
        foto_path: fotoPath
      };
      if (recibidoEn) {
        fila.recibido_en = recibidoEn;
        // La columna fecha (filtros del panel) es el día de la recepción en Costa Rica
        fila.fecha = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Costa_Rica' }).format(new Date(recibidoEn));
      }
      let { data, error } = await supabaseAdmin.from('recepciones').insert(fila).select('id, creado_en').single();
      let avisoHora = null;
      // Falta re-ejecutar recepciones.sql (sin columna recibido_en): guardar con la hora del servidor
      if (error && recibidoEn && /recibido_en/.test(error.message || '')) {
        console.error('Columna recibido_en ausente; re-ejecutar supabase/recepciones.sql:', error.message);
        const { recibido_en, fecha, ...sinHora } = fila;
        ({ data, error } = await supabaseAdmin.from('recepciones').insert(sinHora).select('id, creado_en').single());
        recibidoEn = null;
        avisoHora = 'La hora que elegiste no se guardó (falta actualizar la base de datos); quedó la hora del sistema.';
      }
      if (error) {
        console.error('Error registrando recepción:', error);
        if (fotoPath) await supabaseAdmin.storage.from(BUCKET).remove([fotoPath]);
        const falta = /recepciones/.test(error.message || '') && /exist|relation|schema/i.test(error.message || '');
        return res.status(500).json({ error: falta ? 'Falta ejecutar supabase/recepciones.sql' : 'No se pudo registrar la recepción' });
      }

      // Fecha y hora de Costa Rica para el mensaje
      const fechaHora = new Intl.DateTimeFormat('es-CR', {
        timeZone: 'America/Costa_Rica', day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hour12: true
      }).format(new Date(recibidoEn || data.creado_en));
      return res.status(201).json({
        recepcion: { id: data.id, creado_en: data.creado_en, recibido_en: recibidoEn, fecha_hora: fechaHora, tienda_nombre: tienda.nombre, cajas, recibido_por: recibidoPor },
        aviso_foto: avisoFoto,
        aviso_hora: avisoHora
      });
    }

    // ── RECEPCIONES: seguimiento del coordinador (pestaña "Recepciones") ──
    //   GET  ?accion=recepciones&estado=abiertas            -> todas las no finalizadas
    //   GET  ?accion=recepciones&estado=finalizadas|todas&desde&hasta[&tienda_id]
    //   POST ?accion=recepcion_ajuste    { id, ajuste_en: ISO | null }
    //   POST ?accion=recepcion_finalizar { id, finalizar: true | false, finalizado_en?: ISO }
    //   POST ?accion=recepcion_tienda    { id, tienda_id }  -> corrige la tienda si se eligió mal
    // Las horas laborables (24 h desde el ajuste, con pausa fuera de horario)
    // las calcula el navegador con public/shared/horario-laboral.js; acá solo
    // se guardan los instantes. "ahora" permite corregir el reloj del navegador.
    if (req.method === 'GET' && req.query?.accion === 'recepciones') {
      const user = await requirePermiso(req, res, 'tab-recepciones');
      if (!user) return;

      const { estado = 'abiertas', desde, hasta, tienda_id } = req.query;
      let q = supabaseAdmin.from('recepciones').select('*');
      if (estado === 'abiertas') {
        q = q.is('finalizado_en', null).order('creado_en', { ascending: true });
      } else if (estado === 'finalizadas' || estado === 'todas') {
        if (!esFechaValida(desde) || !esFechaValida(hasta) || desde > hasta) {
          return res.status(400).json({ error: 'Fechas inválidas (formato AAAA-MM-DD)' });
        }
        if ((Date.parse(hasta) - Date.parse(desde)) / 86400000 > MAX_RANGO_DIAS) {
          return res.status(400).json({ error: `El rango máximo es de ${MAX_RANGO_DIAS} días` });
        }
        q = q.gte('fecha', desde).lte('fecha', hasta).order('creado_en', { ascending: false });
        if (estado === 'finalizadas') q = q.not('finalizado_en', 'is', null);
      } else {
        return res.status(400).json({ error: 'Estado inválido' });
      }
      if (tienda_id) {
        const tid = Number(tienda_id);
        if (!Number.isInteger(tid) || tid <= 0) return res.status(400).json({ error: 'Tienda inválida' });
        q = q.eq('tienda_id', tid);
      }
      const { data, error } = await q.limit(MAX_FILAS);
      if (error) {
        console.error('Error consultando recepciones:', error);
        const falta = /recepciones|ajuste_en|finalizado_en/.test(error.message || '');
        return res.status(500).json({ error: falta ? 'Falta ejecutar supabase/recepciones.sql' : 'No se pudieron cargar las recepciones' });
      }

      const paths = data.map(r => r.foto_path).filter(Boolean);
      const urls = new Map();
      if (paths.length) {
        const { data: firmadas, error: sErr } = await supabaseAdmin.storage.from(BUCKET).createSignedUrls(paths, URL_FIRMADA_SEG);
        if (sErr) console.error('Error firmando fotos de recepciones:', sErr);
        (firmadas || []).forEach(f => { if (f.signedUrl) urls.set(f.path, f.signedUrl); });
      }
      return res.status(200).json({
        recepciones: data.map(({ foto_path, ...r }) => ({ ...r, foto_url: urls.get(foto_path) || null })),
        truncado: data.length === MAX_FILAS,
        ahora: new Date().toISOString()
      });
    }

    // DELETE ?accion=recepcion { id }: borra la recepción y su foto
    if (req.method === 'DELETE' && req.query?.accion === 'recepcion') {
      const user = await requirePermiso(req, res, 'tab-recepciones');
      if (!user) return;

      const id = Number((req.body || {}).id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido' });
      const { data, error } = await supabaseAdmin
        .from('recepciones').delete().eq('id', id)
        .select('*').maybeSingle();
      if (error) {
        console.error('Error borrando recepción:', error);
        return res.status(500).json({ error: 'No se pudo borrar la recepción' });
      }
      if (!data) return res.status(404).json({ error: 'La recepción ya no existe' });
      if (data.foto_path) {
        const { error: rmErr } = await supabaseAdmin.storage.from(BUCKET).remove([data.foto_path]);
        if (rmErr) console.error('Error borrando foto de recepción:', rmErr);
      }
      const cuando = new Intl.DateTimeFormat('es-CR', {
        timeZone: 'America/Costa_Rica', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true
      }).format(new Date(data.recibido_en || data.creado_en));
      await registrar(user, 'recepcion_borrar',
        `Borró la recepción #${id}: ${data.tienda_nombre}, ${data.cajas} caja${data.cajas === 1 ? '' : 's'}, recibida por ${data.recibido_por} el ${cuando}${data.finalizado_en ? ' (estaba finalizada)' : ''}`,
        { recepcion_id: id });
      return res.status(200).json({ ok: true });
    }

    if (req.method === 'POST' && ['recepcion_ajuste', 'recepcion_finalizar', 'recepcion_tienda'].includes(req.query?.accion)) {
      const user = await requirePermiso(req, res, 'tab-recepciones');
      if (!user) return;

      const b = req.body || {};
      const id = Number(b.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido' });
      const { data: r, error: rErr } = await supabaseAdmin.from('recepciones').select('*').eq('id', id).maybeSingle();
      if (rErr) {
        console.error('Error leyendo recepción:', rErr);
        return res.status(500).json({ error: /ajuste_en|finalizado_en/.test(rErr.message || '') ? 'Falta ejecutar supabase/recepciones.sql' : 'No se pudo leer la recepción' });
      }
      if (!r) return res.status(404).json({ error: 'La recepción no existe' });
      const quien = nombreDe(user) || null;
      const desc = `#${id} ${r.tienda_nombre} (${r.cajas} caja${r.cajas === 1 ? '' : 's'})`;
      const fmt = iso => new Intl.DateTimeFormat('es-CR', {
        timeZone: 'America/Costa_Rica', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true
      }).format(new Date(iso));

      let cambios, accion, detalle;
      if (req.query.accion === 'recepcion_ajuste') {
        if (r.finalizado_en) return res.status(409).json({ error: 'La recepción ya está finalizada; reábrela para cambiar el ajuste' });
        if (b.ajuste_en === null) {
          cambios = { ajuste_en: null, ajuste_por: null };
          accion = 'recepcion_ajuste';
          detalle = `Quitó la hora del ajuste de inventario de la recepción ${desc}`;
        } else {
          const t = Date.parse(String(b.ajuste_en ?? ''));
          if (!Number.isFinite(t)) return res.status(400).json({ error: 'Fecha y hora del ajuste inválidas' });
          if (t > Date.now() + 5 * 60000) return res.status(400).json({ error: 'El ajuste no puede ser en el futuro' });
          if (t < Date.parse(r.recibido_en || r.creado_en) - 30 * 86400000) return res.status(400).json({ error: 'El ajuste es más de 30 días anterior a la recepción; revisa la fecha' });
          const ajusteEn = new Date(t).toISOString();
          cambios = { ajuste_en: ajusteEn, ajuste_por: quien };
          accion = 'recepcion_ajuste';
          detalle = `Registró el ajuste de inventario de la recepción ${desc}: ${fmt(ajusteEn)}`;
        }
      } else if (req.query.accion === 'recepcion_tienda') {
        // También en las finalizadas: no toca los plazos, solo de quién es la mercancía
        const tiendaId = Number(b.tienda_id);
        if (!Number.isInteger(tiendaId) || tiendaId <= 0) return res.status(400).json({ error: 'Selecciona la tienda' });
        if (tiendaId === r.tienda_id) return res.status(400).json({ error: 'La recepción ya está en esa tienda' });
        const { data: tienda, error: tErr } = await supabaseAdmin
          .from('tiendas').select('id, nombre').eq('id', tiendaId).maybeSingle();
        if (tErr) {
          console.error('Error buscando tienda (recepción):', tErr);
          return res.status(500).json({ error: 'No se pudo validar la tienda' });
        }
        if (!tienda) return res.status(400).json({ error: 'La tienda no existe' });
        cambios = { tienda_id: tienda.id, tienda_nombre: tienda.nombre };
        accion = 'recepcion_tienda';
        detalle = `Cambió la tienda de la recepción ${desc}: ahora es ${tienda.nombre}`;
      } else if (b.finalizar === true) {
        if (r.finalizado_en) return res.status(409).json({ error: 'La recepción ya estaba finalizada' });
        if (!r.ajuste_en) return res.status(400).json({ error: 'Registra primero la hora del ajuste de inventario' });
        // Hora de cierre: la elegida en el panel (a veces se da por terminada
        // después) o, si no se manda, la del servidor
        let finEn = new Date().toISOString();
        if (b.finalizado_en != null && b.finalizado_en !== '') {
          const t = Date.parse(String(b.finalizado_en));
          if (!Number.isFinite(t)) return res.status(400).json({ error: 'Fecha y hora de finalización inválidas' });
          if (t > Date.now() + 5 * 60000) return res.status(400).json({ error: 'La finalización no puede ser en el futuro' });
          if (t < Date.parse(r.ajuste_en)) return res.status(400).json({ error: 'La finalización no puede ser antes del ajuste de inventario' });
          finEn = new Date(t).toISOString();
        }
        cambios = { finalizado_en: finEn, finalizado_por: quien };
        accion = 'recepcion_finalizar';
        detalle = `Dio por contada y finalizó la recepción ${desc}` +
          (b.finalizado_en ? ` con hora de cierre ${fmt(finEn)}` : '');
      } else if (b.finalizar === false) {
        if (!r.finalizado_en) return res.status(409).json({ error: 'La recepción no está finalizada' });
        cambios = { finalizado_en: null, finalizado_por: null };
        accion = 'recepcion_reabrir';
        detalle = `Reabrió la recepción ${desc} (estaba finalizada desde ${fmt(r.finalizado_en)})`;
      } else {
        return res.status(400).json({ error: 'Indica si se finaliza o se reabre' });
      }

      const { data: nueva, error: uErr } = await supabaseAdmin
        .from('recepciones').update(cambios).eq('id', id).select('*').single();
      if (uErr) {
        console.error('Error actualizando recepción:', uErr);
        return res.status(500).json({ error: 'No se pudo guardar el cambio' });
      }
      await registrar(user, accion, detalle, { recepcion_id: id });
      const { foto_path, ...resto } = nueva;
      return res.status(200).json({ recepcion: resto, ahora: new Date().toISOString() });
    }

    // ── POST: registrar un conteo ──
    // Público (conteos.html se usa desde el celular sin sesión de
    // coordinador), por eso va con rate limit, igual que devoluciones.
    if (req.method === 'POST') {
      if (!rateLimit(req, res, { max: 20, windowMs: 60000, clave: 'conteo' })) return;
      // Con "Exigir dispositivo vinculado" encendido, solo celulares vinculados por QR
      if (!(await exigirDispositivo(req, res))) return;

      const b = req.body || {};
      const opciones = await leerOpciones();
      const tiendaId = Number(b.tienda_id);
      // Se guarda el nombre tal como está en la lista (sin variantes de escritura)
      const contadoPor = opciones.personas.find(p => normalizarNombre(p) === normalizarNombre(b.contado_por)) || null;
      const mesa = entero(b.mesa, opciones.mesas);
      const codigo = texto(b.producto_codigo, 64);
      const cantidad = entero(b.cantidad, 10000000);
      const cajas = entero(b.cajas, 100000);
      const ancho = medida(b.ancho_cm);
      const largo = medida(b.largo_cm);
      const alto = medida(b.alto_cm);
      const lote = b.lote ? texto(b.lote, 64) : null;
      const vencimiento = b.vencimiento ? b.vencimiento : null;
      const horaInicio = b.hora_inicio ? b.hora_inicio : null;
      const horaCierre = b.hora_cierre ? b.hora_cierre : null;

      if (!Number.isInteger(tiendaId) || tiendaId <= 0) return res.status(400).json({ error: 'Tienda requerida' });
      if (!contadoPor) return res.status(400).json({ error: 'Elige quién contó de la lista' });
      if (!mesa) return res.status(400).json({ error: `Selecciona la mesa (1 a ${opciones.mesas})` });
      if (!codigo) return res.status(400).json({ error: 'El ID del producto es requerido (máx. 64 caracteres)' });
      if (cantidad === null || cantidad === undefined) return res.status(400).json({ error: 'Cantidad inválida' });
      if (!cajas) return res.status(400).json({ error: 'Las cajas deben ser un número entero de al menos 1' });
      if (ancho === undefined || largo === undefined || alto === undefined) {
        return res.status(400).json({ error: 'Medidas inválidas' });
      }
      // Obligatorio salvo que se marque explícitamente "no tiene número de lote"
      if (b.sin_lote === true ? b.lote : !lote) {
        return res.status(400).json({ error: b.sin_lote === true ? 'Marcaste "sin lote" pero enviaste un lote' : 'Indica el número de lote (máx. 64 caracteres) o marca que no tiene' });
      }
      // Obligatoria salvo que se marque explícitamente "no tiene fecha de vencimiento"
      if (b.sin_vencimiento === true ? vencimiento !== null : !esFechaValida(vencimiento)) {
        return res.status(400).json({ error: 'Indica la fecha de vencimiento o marca que no tiene' });
      }
      if (vencimiento !== null) {
        const anio = Number(vencimiento.slice(0, 4));
        if (anio < VENC_ANIO_MIN || anio > VENC_ANIO_MAX) {
          return res.status(400).json({ error: `Fecha de vencimiento inválida (año ${vencimiento.slice(0, 4)})` });
        }
      }

      if ((horaInicio !== null && !HORA_RE.test(horaInicio)) || (horaCierre !== null && !HORA_RE.test(horaCierre))) {
        return res.status(400).json({ error: 'Hora inválida (formato HH:MM)' });
      }

      let foto = null;
      if (b.foto) {
        const m = typeof b.foto === 'string' && b.foto.match(FOTO_RE);
        if (!m) return res.status(400).json({ error: 'Formato de foto no soportado' });
        const buffer = Buffer.from(m[2], 'base64');
        if (!buffer.length || buffer.length > MAX_FOTO_BYTES) {
          return res.status(400).json({ error: 'La foto es demasiado grande' });
        }
        foto = { buffer, tipo: m[1] };
      }

      const { data: tienda, error: tErr } = await supabaseAdmin
        .from('tiendas').select('id, nombre').eq('id', tiendaId).maybeSingle();
      if (tErr) {
        console.error('Error buscando tienda:', tErr);
        return res.status(500).json({ error: 'No se pudo validar la tienda' });
      }
      if (!tienda) return res.status(400).json({ error: 'La tienda no existe' });

      const { data: prod } = await supabaseAdmin
        .from('productos').select('nombre')
        .eq('tienda_id', tiendaId).eq('codigo', codigo).maybeSingle();

      let fotoPath = null;
      let avisoFoto = null;
      if (foto) {
        // Mes de Costa Rica, como la columna fecha (en UTC, desde las 18:00 del último día ya sería el mes siguiente)
        const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Costa_Rica', year: 'numeric', month: '2-digit' }).format(new Date());
        fotoPath = `${hoy}/${randomUUID()}.${EXT[foto.tipo]}`;
        // Con Storage caído la respuesta (Gateway Timeout) tarda tanto que
        // Vercel cortaba la función antes de guardar el conteo: se limita la espera
        let timer;
        const { error: upErr } = await Promise.race([
          supabaseAdmin.storage.from(BUCKET).upload(fotoPath, foto.buffer, { contentType: foto.tipo, upsert: false }),
          new Promise(resolve => { timer = setTimeout(() => resolve({ error: { message: 'el almacenamiento de fotos no respondió a tiempo' } }), FOTO_TIMEOUT_MS); })
        ]).finally(() => clearTimeout(timer));
        // Si el almacenamiento falla (cuota llena, bucket, etc.) el conteo se
        // guarda igual sin foto: perder la foto es mejor que frenar el conteo.
        // El motivo vuelve al celular para poder diagnosticarlo.
        if (upErr) {
          console.error('Error subiendo foto de conteo:', upErr);
          avisoFoto = `La foto no se pudo guardar (${upErr.message || upErr.error || 'error de almacenamiento'}); el conteo se guardó sin foto.`;
          fotoPath = null;
        }
      }

      const fila = {
        tienda_id: tienda.id,
        tienda_nombre: tienda.nombre,
        contado_por: contadoPor,
        mesa,
        producto_codigo: codigo,
        producto_nombre: prod?.nombre || null,
        cantidad, cajas,
        ancho_cm: ancho, largo_cm: largo, alto_cm: alto,
        lote, vencimiento,
        hora_inicio: horaInicio, hora_cierre: horaCierre,
        foto_path: fotoPath,
        imprimir: b.imprimir === true,
        imprimir_solicitado_en: b.imprimir === true ? new Date().toISOString() : null
      };
      let { data, error } = await supabaseAdmin.from('conteos').insert(fila).select('*').single();
      // Si aún no se ejecutó la parte de conteos.sql que agrega "imprimir",
      // guardar igual sin ese dato en vez de perder el conteo
      if (error && /imprimir/.test(error.message || '')) {
        console.error('Columna imprimir ausente; re-ejecutar supabase/conteos.sql:', error.message);
        const { imprimir, imprimir_solicitado_en, ...sinImprimir } = fila;
        ({ data, error } = await supabaseAdmin.from('conteos').insert(sinImprimir).select('*').single());
      }

      if (error) {
        console.error('Error registrando conteo:', error);
        // La base todavía tiene el CHECK viejo (mesa 1 a 4): falta re-ejecutar conteos.sql
        if (error.code === '23514' && /mesa/.test(error.message || '')) {
          if (fotoPath) await supabaseAdmin.storage.from(BUCKET).remove([fotoPath]);
          return res.status(500).json({ error: `La base de datos aún no acepta la mesa ${mesa}: hay que volver a ejecutar supabase/conteos.sql` });
        }
        if (fotoPath) await supabaseAdmin.storage.from(BUCKET).remove([fotoPath]);
        return res.status(500).json({ error: 'No se pudo registrar el conteo' });
      }

      // Copia en Google Sheets; si falla queda pendiente para reintentar
      if (await enviarConteoASheets(data)) {
        await supabaseAdmin.from('conteos').update({ en_sheets: true }).eq('id', data.id);
      }

      const { id, fecha, creado_en, producto_nombre } = data;
      return res.status(201).json({ conteo: { id, fecha, creado_en, producto_nombre }, aviso_foto: avisoFoto });
    }

    // ── GET: conteos en un rango (solo coordinador) ──
    if (req.method === 'GET') {
      const user = await requirePermiso(req, res, 'tab-conteos');
      if (!user) return;

      const { desde, hasta, tienda_id } = req.query || {};
      if (!esFechaValida(desde) || !esFechaValida(hasta)) {
        return res.status(400).json({ error: 'Fechas inválidas (formato AAAA-MM-DD)' });
      }
      if (desde > hasta) {
        return res.status(400).json({ error: 'La fecha inicial es posterior a la final' });
      }
      if ((Date.parse(hasta) - Date.parse(desde)) / 86400000 > MAX_RANGO_DIAS) {
        return res.status(400).json({ error: `El rango máximo es de ${MAX_RANGO_DIAS} días` });
      }

      let q = supabaseAdmin
        .from('conteos')
        .select('*')
        .gte('fecha', desde).lte('fecha', hasta)
        .order('creado_en', { ascending: false })
        .limit(MAX_FILAS);
      if (tienda_id) {
        const tid = Number(tienda_id);
        if (!Number.isInteger(tid) || tid <= 0) return res.status(400).json({ error: 'Tienda inválida' });
        q = q.eq('tienda_id', tid);
      }

      const { data, error } = await q;
      if (error) {
        console.error('Error consultando conteos:', error);
        return res.status(500).json({ error: 'No se pudieron cargar los conteos' });
      }

      // URLs firmadas temporales: el bucket es privado
      const paths = data.map(r => r.foto_path).filter(Boolean);
      const urls = new Map();
      if (paths.length) {
        const { data: firmadas, error: sErr } = await supabaseAdmin.storage
          .from(BUCKET).createSignedUrls(paths, URL_FIRMADA_SEG);
        if (sErr) console.error('Error firmando fotos de conteos:', sErr);
        (firmadas || []).forEach(f => { if (f.signedUrl) urls.set(f.path, f.signedUrl); });
      }

      let sheets = { habilitado: sheetsHabilitado(), pendientes: 0 };
      if (sheets.habilitado) {
        const { count } = await supabaseAdmin
          .from('conteos').select('id', { count: 'exact', head: true }).eq('en_sheets', false);
        sheets.pendientes = count ?? 0;
      }

      return res.status(200).json({
        conteos: data.map(({ foto_path, ...r }) => ({ ...r, foto_url: urls.get(foto_path) || null })),
        truncado: data.length === MAX_FILAS,
        sheets
      });
    }

    // ── DELETE: borrar un conteo y su foto (solo coordinador) ──
    if (req.method === 'DELETE') {
      const user = await requirePermiso(req, res, 'tab-conteos');
      if (!user) return;

      const id = Number((req.body || {}).id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido' });

      const { data, error } = await supabaseAdmin
        .from('conteos').delete().eq('id', id)
        .select('foto_path, tienda_nombre, producto_codigo, producto_nombre, cantidad').maybeSingle();
      if (error) {
        console.error('Error borrando conteo:', error);
        return res.status(500).json({ error: 'No se pudo borrar el conteo' });
      }
      if (!data) return res.status(404).json({ error: 'El conteo no existe' });

      // La foto puede estar compartida con conteos salidos de un traslado parcial
      const { count: usos } = data.foto_path
        ? await supabaseAdmin.from('conteos').select('id', { count: 'exact', head: true }).eq('foto_path', data.foto_path)
        : { count: 0 };
      if (data.foto_path && !usos) {
        const { error: rmErr } = await supabaseAdmin.storage.from(BUCKET).remove([data.foto_path]);
        if (rmErr) console.error('Error borrando foto de conteo:', rmErr);
      }

      await eliminarConteoDeSheets(id);

      await registrar(user, 'conteo_borrar',
        `Borró el conteo #${id}: ${data.tienda_nombre} ID ${data.producto_codigo}${data.producto_nombre ? ` "${data.producto_nombre}"` : ''}, ${data.cantidad} u.`,
        { conteo_id: id });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Método no permitido' });

  } catch (err) {
    console.error('ERROR GENERAL conteos:', err);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
}
