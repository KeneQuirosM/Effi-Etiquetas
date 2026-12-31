import { createHash } from 'node:crypto';
import { setCors } from './_cors.js';
import { rateLimit } from './_rateLimit.js';
import { fallaTemporalAuth, respuestaAuthNoDisponible } from './_auth.js';

const ESPERA_AUTH_MS = 8000;

// Llama directo a Supabase Auth, sin el cliente de supabase-js: ese cliente
// comparte una renovación en curso entre todas las peticiones de la instancia
// y dos personas que renovaban a la vez recibían la misma sesión. Aquí no hay
// ningún estado compartido. Lanza un error con .status si Auth no la renueva.
async function renovar(refresh_token) {
  const r = await fetch(`${process.env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: process.env.SUPABASE_ANON_KEY },
    body: JSON.stringify({ refresh_token }),
    signal: AbortSignal.timeout(ESPERA_AUTH_MS)
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    throw Object.assign(new Error(`Auth respondió ${r.status}`), { status: r.status, code: data?.error_code });
  }
  if (!data?.access_token || !data.refresh_token) {
    throw Object.assign(new Error('Auth respondió sin sesión'), { status: 502 });
  }
  return data;
}

export default async function handler(req, res) {
  setCors(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });

  // Tope amplio por IP (toda la bodega comparte una) y uno bajo por sesión
  if (!rateLimit(req, res, { max: 120, windowMs: 60000, clave: 'refresh' })) return;

  let refresh_token;
  try { refresh_token = req.body?.refresh_token; } catch { /* JSON inválido */ }
  if (!refresh_token || typeof refresh_token !== 'string') {
    return res.status(400).json({ error: 'refresh_token requerido' });
  }
  const huella = createHash('sha256').update(refresh_token).digest('hex');
  if (!rateLimit(req, res, { max: 10, windowMs: 60000, clave: `refresh-${huella}` })) return;

  try {
    const data = await renovar(refresh_token);
    return res.status(200).json({
      token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: data.expires_at ?? Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600)
    });
  } catch (err) {
    // Sin .status = no hubo respuesta (sin red o tiempo agotado)
    if (!err.status || fallaTemporalAuth(err)) {
      console.error('Refresh: Auth no disponible:', err);
      const [status, mensaje] = respuestaAuthNoDisponible(err);
      return res.status(status).json({ error: mensaje, codigo: 'auth_no_disponible' });
    }
    return res.status(401).json({ error: 'Sesión expirada, inicia sesión nuevamente' });
  }
}
