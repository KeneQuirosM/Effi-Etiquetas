import { supabaseAdmin, selectAll } from './_supabase.js';
import { sheetsHabilitado } from './_sheets.js';
import { faltaSQLInventario } from './_inventario.js';

/**
 * Lecturas de las pestañas "Vencimientos" y "Hoy" del panel de coordinador
 * (GET /api/conteos?accion=vencimientos y ?accion=hoy). Solo leen: no hay
 * tablas propias, todo sale de lo que ya registran los demás módulos.
 */
export const VENC_ADELANTE_DIAS = 90;   // hasta cuándo se avisa
export const VENC_ATRAS_DIAS = 90;      // vencidos: solo los recientes (no se sabe si ya salieron)
const HOY_VENC_DIAS = 30;
const HOY_CIERRES_DIAS = 30;            // de aquí salen las bodegas que hacen cierre
const HOY_CORTES = 50;                  // últimos cortes en los que se buscan los de hoy
const MAX_FILAS = 1000;

export function sumarDias(fecha, n) {
  return new Date(Date.parse(fecha + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}

// Conteos con fecha de vencimiento entre dos días. Es lo CONTADO, no lo que
// queda: el sistema no descuenta las salidas.
export function leerVencimientos(desde, hasta) {
  return selectAll(() => supabaseAdmin.from('conteos')
    .select('id, tienda_id, tienda_nombre, producto_codigo, producto_nombre, lote, vencimiento, cantidad, fecha')
    .gte('vencimiento', desde).lte('vencimiento', hasta).gt('cantidad', 0)
    .order('vencimiento', { ascending: true }).order('id', { ascending: true }));
}

function dato({ data, error }) {
  if (error) throw error;
  return data || [];
}

async function recepcionesAbiertas() {
  return dato(await selectAll(() => supabaseAdmin.from('recepciones').select('*')
    .is('finalizado_en', null).order('creado_en', { ascending: true }).order('id', { ascending: true })))
    .map(({ foto_path, ...r }) => r);
}

async function cortes(hoy) {
  const lista = dato(await supabaseAdmin.rpc('mercado_historial', { p_antes: null, p_limite: HOY_CORTES }))
    .map(c => ({ id: c.id, fecha: c.fecha, horario: c.horario, lineas: c.lineas, alistadas: c.alistadas,
      unidades: Number(c.unidades_mercado), guias: c.guias }));
  return {
    hoy: lista.filter(c => c.fecha === hoy).sort((a, b) => a.id - b.id),
    ultimo: lista.filter(c => c.fecha < hoy).sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id)[0] || null
  };
}

// Lo mismo que muestra la campanita: pedidas en la última hora y sin imprimir
async function etiquetas(limite) {
  const [cola, conteos] = await Promise.all([
    supabaseAdmin.from('etiquetas_cola').select('copias').is('impreso_en', null).gte('pedido_en', limite).limit(MAX_FILAS),
    supabaseAdmin.from('conteos').select('id', { count: 'exact', head: true })
      .eq('imprimir', true).is('impreso_en', null).gte('imprimir_solicitado_en', limite)
  ]);
  if (conteos.error) throw conteos.error;
  return { cola: dato(cola).reduce((n, r) => n + (Number(r.copias) || 1), 0), conteos: conteos.count ?? 0 };
}

async function sheets() {
  if (!sheetsHabilitado()) return { habilitado: false, pendientes: 0 };
  const { count, error } = await supabaseAdmin.from('conteos')
    .select('id', { count: 'exact', head: true }).eq('en_sheets', false);
  if (error) throw error;
  return { habilitado: true, pendientes: count ?? 0 };
}

async function cierres(hoy) {
  return dato(await supabaseAdmin.from('cierres_bodega').select('id, fecha, bodega, responsable, cumplidos, total')
    .gte('fecha', sumarDias(hoy, -HOY_CIERRES_DIAS)).lte('fecha', hoy)
    .order('fecha', { ascending: false }).order('id', { ascending: false }).limit(MAX_FILAS));
}

// Existencias: lo que se agotó con los mercados y la última comparación con
// Drive. null si no se usa (sin el SQL o sin ninguna tienda leída).
async function existencias() {
  const { data, error } = await supabaseAdmin.rpc('inventario_resumen');
  if (error) { if (faltaSQLInventario(error)) return null; throw error; }
  return data?.tiendas ? data : null;
}

/**
 * Bloques de la pestaña "Hoy". Cada uno pide el permiso de la pestaña de donde
 * salen sus datos (sin él ni se consulta ni aparece) y falla por separado: un
 * bloque que no se pudo leer vuelve como { error: true } y los demás siguen.
 */
export async function leerHoy(permisos, hoy, ahoraMs) {
  const limite = new Date(ahoraMs - 60 * 60 * 1000).toISOString();
  const fuentes = {
    recepciones: ['tab-recepciones', recepcionesAbiertas],
    // El mercado es público (su módulo no pide sesión): basta con ver "Hoy"
    cortes: [null, () => cortes(hoy)],
    etiquetas: ['tab-impresion', () => etiquetas(limite)],
    sheets: ['tab-conteos', sheets],
    cierres: ['tab-cierres', () => cierres(hoy)],
    existencias: ['tab-existencias', existencias],
    vencimientos: ['tab-conteos', async () => dato(await leerVencimientos(sumarDias(hoy, -VENC_ATRAS_DIAS), sumarDias(hoy, HOY_VENC_DIAS)))]
  };
  const bloques = await Promise.all(Object.entries(fuentes)
    .filter(([, [permiso]]) => !permiso || permisos[permiso])
    .map(async ([nombre, [, leer]]) => {
      try { return [nombre, await leer()]; }
      catch (e) { console.error(`Error leyendo "${nombre}" para Hoy:`, e); return [nombre, { error: true }]; }
    }));
  return Object.fromEntries(bloques);
}
