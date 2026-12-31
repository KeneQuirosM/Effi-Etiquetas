import { createHash } from 'node:crypto';
import { supabaseAdmin } from './_supabase.js';
import { setCors } from './_cors.js';
import { requirePermiso, PERMISOS_CLAVE, INACTIVIDAD_CLAVE } from './_permisos.js';
import { registrar } from './_bitacora.js';

// Permiso (sección de Configuración) que hace falta para guardar cada clave.
// Una clave que no está aquí la puede guardar solo el administrador.
const PERMISO_DE_CLAVE = {
  sf_logo:                     'cfg-logos',   // STORAGE_KEYS.LOGO
  effi_rotulo_logo_v1:         'cfg-logos',   // STORAGE_KEYS.ROTULO_LOGO
  effi_rotulo_logo2_v1:        'cfg-logos',   // STORAGE_KEYS.ROTULO_LOGO2
  mostrar_ubicacion:           'cfg-qr',
  alistamiento_imprimir_grupo: 'cfg-grupo',
  decoracion_tema:             'cfg-decoracion',
  conteos_personas:            'cfg-conteos',
  conteos_mesas:               'cfg-conteos',
  exigir_dispositivo:          'cfg-disp',
  feriados:                    'cfg-feriados'
};
// Imágenes en base64: pesan mucho más que el resto de la configuración junta
const CLAVES_LOGO = ['sf_logo', 'effi_rotulo_logo_v1', 'effi_rotulo_logo2_v1'];
// Cómo se ve cada clave en la bitácora (las demás, por su clave)
const NOMBRE_CLAVE = {
  sf_logo: 'el logo de la etiqueta',
  effi_rotulo_logo_v1: 'el logo del rótulo A4',
  effi_rotulo_logo2_v1: 'el logo 2 del rótulo',
  mostrar_ubicacion: 'QR de ubicación',
  alistamiento_imprimir_grupo: 'Imprimir por grupo (Alistamiento)',
  decoracion_tema: 'Decoración de temporada',
  conteos_personas: 'Conteos: personas',
  conteos_mesas: 'Conteos: mesas',
  exigir_dispositivo: 'Exigir dispositivo vinculado',
  feriados: 'Feriados'
};
function detalleConfig(clave, valor) {
  const v = String(valor);
  if (clave === 'sf_logo' || clave === 'effi_rotulo_logo_v1' || clave === 'effi_rotulo_logo2_v1') {
    return `${v ? 'Cambió' : 'Quitó'} ${NOMBRE_CLAVE[clave]}`;
  }
  if (clave === 'feriados') {
    try {
      const n = JSON.parse(v).length;
      return `Configuración: Feriados → ${n} fecha${n === 1 ? '' : 's'}`;
    } catch { /* cae al formato general */ }
  }
  const nombre = NOMBRE_CLAVE[clave] || (/^mostrar_btn_/.test(clave) ? `Botón del menú ${clave.slice(12)}` : clave);
  const legible = v === 'true' ? 'activado' : v === 'false' ? 'desactivado' : `"${v.slice(0, 200)}"`;
  return `Configuración: ${nombre} → ${legible}`;
}

// Feriados: JSON [{ fecha: 'AAAA-MM-DD', nombre }] ordenado y sin repetidos.
// Devuelve el texto limpio a guardar o null si no sirve.
const MAX_FERIADOS = 400;
function limpiarFeriados(valor) {
  let lista;
  try { lista = JSON.parse(String(valor)); } catch { return null; }
  if (!Array.isArray(lista) || lista.length > MAX_FERIADOS) return null;
  const vistos = new Map();
  for (const f of lista) {
    const fecha = String(f?.fecha ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || isNaN(Date.parse(fecha + 'T00:00:00Z'))) return null;
    if (new Date(fecha + 'T00:00:00Z').toISOString().slice(0, 10) !== fecha) return null;   // 2026-02-30
    vistos.set(fecha, { fecha, nombre: String(f?.nombre ?? '').trim().slice(0, 80) });
  }
  return JSON.stringify([...vistos.values()].sort((a, b) => a.fecha.localeCompare(b.fecha)));
}

function permisoDeClave(clave) {
  if (PERMISO_DE_CLAVE[clave]) return PERMISO_DE_CLAVE[clave];
  if (/^mostrar_btn_/.test(clave)) return 'cfg-nav';
  return null;
}

export default async function handler(req, res) {
  setCors(req, res, 'GET, POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();

  try {

    // ── GET: obtener configuración ──
    //   GET                -> todas las claves, logos incluidos (la usa StockForge)
    //   GET ?sin_logos=1   -> sin los logos: lo que necesita la app para arrancar
    //   GET ?accion=logos  -> solo los logos, con ETag: si no cambiaron, el
    //                         navegador recibe un 304 vacío y usa su copia
    if (req.method === 'GET') {
      const soloLogos = req.query?.accion === 'logos';
      const sinLogos = !soloLogos && req.query?.sin_logos !== undefined;
      let q = supabaseAdmin.from('configuracion').select('clave, valor');
      if (soloLogos) q = q.in('clave', CLAVES_LOGO);
      else if (sinLogos) q = q.not('clave', 'in', `(${CLAVES_LOGO.join(',')})`);
      const { data, error } = await q;

      if (error) {
        console.error('GET config error:', error);
        return res.status(500).json({ error: 'No se pudo cargar la configuración' });
      }

      const config = {};
      data.forEach(row => config[row.clave] = row.valor);

      if (soloLogos) {
        const etag = `"${createHash('sha256').update(JSON.stringify(CLAVES_LOGO.map(k => config[k] ?? null))).digest('hex').slice(0, 32)}"`;
        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        const previas = String(req.headers?.['if-none-match'] ?? '').split(',').map(t => t.trim().replace(/^W\//, ''));
        if (previas.includes(etag)) return res.status(304).end();
      }
      return res.status(200).json(config);
    }

    // ── POST: guardar configuración ──
    if (req.method === 'POST') {
      const { clave, valor } = req.body || {};

      if (!clave || valor === undefined) {
        return res.status(400).json({ error: 'clave y valor requeridos' });
      }
      // Los permisos se guardan validados por /api/users?accion=permisos
      if (clave === PERMISOS_CLAVE || clave === INACTIVIDAD_CLAVE) {
        return res.status(400).json({ error: 'Usa la pestaña Usuarios y permisos' });
      }

      const user = await requirePermiso(req, res, permisoDeClave(clave));
      if (!user) return;

      let valorFinal = valor;
      if (clave === 'feriados') {
        valorFinal = limpiarFeriados(valor);
        if (valorFinal === null) return res.status(400).json({ error: `Lista de feriados inválida (fechas AAAA-MM-DD, máx. ${MAX_FERIADOS})` });
      }

      const { error } = await supabaseAdmin.rpc('upsert_config', {
        p_clave: clave,
        p_valor: valorFinal
      });

      if (error) {
        console.error('POST config error:', error);
        return res.status(500).json({ error: 'No se pudo guardar la configuración' });
      }

      await registrar(user, 'config_cambiar', detalleConfig(clave, valorFinal), { clave });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Método no permitido' });

  } catch (err) {
    console.error('ERROR GENERAL:', err);

    return res.status(500).json({
      error: 'Error interno del servidor'
    });
  }
}
