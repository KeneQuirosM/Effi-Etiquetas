import { supabaseAdmin } from './_supabase.js';

/**
 * Valida el Bearer token de la petición contra Supabase Auth.
 * Si falta o es inválido, ya envía la respuesta 401 y devuelve null —
 * el caller debe hacer `return` de inmediato sin escribir más en `res`.
 * Si es válido, devuelve el objeto `user`.
 */
export async function requireUser(req, res) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) {
    res.status(401).json({ error: 'No autorizado' });
    return null;
  }

  const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
  // Auth caído o limitando no dice nada del token: con 401 el navegador
  // cerraría una sesión que sigue siendo válida.
  if (fallaTemporalAuth(error)) {
    console.error('Auth no disponible:', error);
    const [status, mensaje] = respuestaAuthNoDisponible(error);
    res.status(status).json({ error: mensaje, codigo: 'auth_no_disponible' });
    return null;
  }
  if (error || !user) {
    res.status(401).json({ error: 'Token inválido' });
    return null;
  }

  return user;
}

// ¿El error es de Supabase Auth (caído, sin red, limitando) y no del token?
export function fallaTemporalAuth(error) {
  if (!error) return false;
  const status = Number(error.status) || 0;
  return status === 408 || status === 429 || status >= 500
    || error.code === 'over_request_rate_limit'
    || error.name === 'AuthRetryableFetchError' || error.name === 'AuthUnknownError';
}

export function respuestaAuthNoDisponible(error) {
  return Number(error?.status) === 429 || error?.code === 'over_request_rate_limit'
    ? [429, 'Demasiadas solicitudes. Intenta de nuevo en un momento.']
    : [503, 'El servicio de sesiones no está disponible. Intenta de nuevo en un momento.'];
}

/**
 * Sesión opcional, para lecturas públicas que muestran más datos con sesión
 * (GET /api/stockforge devuelve costos solo con sesión). Nunca responde: sin
 * token, con token inválido o vencido, o si Auth falla, devuelve null.
 */
export async function usuarioOpcional(req) {
  const token = req.headers?.authorization?.replace('Bearer ', '');
  if (!token) return null;
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    return error ? null : (data?.user || null);
  } catch {
    return null;
  }
}

// Traduce el error de Supabase Auth a [status HTTP, mensaje]. Antes todo
// error salía como 401 "Credenciales incorrectas", también con Supabase
// caído o limitando intentos, y el usuario creía que la clave estaba mal.
export function respuestaErrorLogin(error) {
  const status = Number(error?.status) || 0;
  if (status === 429 || error?.code === 'over_request_rate_limit') {
    return [429, 'Demasiados intentos. Intenta de nuevo en unos minutos.'];
  }
  // status 0 = Supabase no respondió (AuthRetryableFetchError)
  if (status === 0 || status >= 500 || error?.name === 'AuthRetryableFetchError') {
    return [503, 'El servicio de inicio de sesión no está disponible. Intenta de nuevo en un momento.'];
  }
  return [401, 'Credenciales incorrectas'];
}
