// Router por hash (#/ruta/sub?param=valor): funciona sin cambiar vercel.json,
// sobrevive a la recarga y usa los botones Atrás / Adelante del navegador.
// Las rutas se resuelven contra un registro cerrado; nada del hash se pinta
// en el DOM sin pasar por ese registro.

export function leerHash(hash = location.hash) {
  const limpio = String(hash || '').replace(/^#\/?/, '');
  const [camino, query = ''] = limpio.split('?');
  let partes;
  try { partes = camino.split('/').filter(Boolean).map(decodeURIComponent); } catch { return null; }
  if (partes.length > 2) return null;
  const params = Object.fromEntries(new URLSearchParams(query));
  return { ruta: partes[0] || '', sub: partes[1] || '', params };
}

export function armarHash({ ruta, sub = '', params = {} }) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== '')).toString();
  return `#/${encodeURIComponent(ruta)}${sub ? '/' + encodeURIComponent(sub) : ''}${q ? '?' + q : ''}`;
}

/**
 * crearRouter({ resolver, antesDeSalir, alCambiar })
 *  - resolver(destino) -> destino normalizado o null (ruta desconocida)
 *  - antesDeSalir(destino) -> Promise<boolean> (false cancela: cambios sin guardar)
 *  - alCambiar(destino) -> monta/activa la vista
 */
export function crearRouter({ resolver, antesDeSalir, alCambiar, inicial = 'generador' }) {
  let actual = null;
  let solicitud = 0;
  let salida;

  async function procesar() {
    const turno = ++solicitud;
    const hash = location.hash;
    const pedido = leerHash(hash);
    const porDefecto = { ruta: inicial, sub: '', params: {} };
    const destino = (pedido?.ruta && resolver(pedido)) || porDefecto;
    if (actual && actual.ruta !== destino.ruta) {
      salida ||= Promise.resolve(antesDeSalir(destino)).finally(() => { salida = null; });
      const permitido = await salida;
      if (turno !== solicitud || hash !== location.hash) return;
      if (!permitido) {
        history.replaceState(history.state, '', armarHash(actual));
        return;
      }
    }
    actual = destino;
    const esperado = armarHash(destino);
    if (location.hash !== esperado) history.replaceState(history.state, '', esperado);
    await alCambiar(destino);
  }

  function ir(destino) {
    const h = armarHash(destino);
    if (location.hash === h) procesar(); else location.hash = h;
  }
  function reemplazar(destino) {
    history.replaceState(history.state, '', armarHash(destino));
    procesar();
  }
  /** Actualiza parámetros o subruta de la ruta actual sin volver a navegar. */
  function sincronizar(parcial) {
    if (!actual) return;
    actual = { ...actual, ...parcial };
    history.replaceState(history.state, '', armarHash(actual));
  }

  window.addEventListener('hashchange', procesar);
  return { iniciar: procesar, ir, reemplazar, sincronizar, get actual() { return actual; } };
}
