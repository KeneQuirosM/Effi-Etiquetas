import { createClient } from '@supabase/supabase-js';
import { setCors } from './_cors.js';
import { rateLimit } from './_rateLimit.js';
import { respuestaErrorLogin } from './_auth.js';
import { registrar } from './_bitacora.js';

// Cliente público para login, uno por petición y sin renovación automática:
// con uno global, la instancia guardaba la última sesión y la renovaba por su
// cuenta, gastando el refresh_token que tenía el navegador.
const clienteLogin = () => createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY,
  { auth: { autoRefreshToken: false, persistSession: false } }
);

export default async function handler(req, res) {
  setCors(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  if (!rateLimit(req, res, { max: 10, windowMs: 60000, clave: 'auth' })) return;

  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        error: 'Email y contraseña requeridos'
      });
    }

    const { data, error } = await clienteLogin().auth.signInWithPassword({
      email,
      password
    });

    if (error) {
      console.error('Login error:', error);
      const [status, mensaje] = respuestaErrorLogin(error);
      return res.status(status).json({ error: mensaje });
    }

    await registrar(data.user, 'sesion_iniciar', 'Inició sesión');

    return res.status(200).json({
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
      user: { email: data.user.email }
    });

  } catch (err) {
    console.error('ERROR GENERAL auth:', err);

    return res.status(500).json({
      error: 'Error interno del servidor'
    });
  }
}
