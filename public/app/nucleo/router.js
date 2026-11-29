// Router por hash (#/ruta/sub?param=valor): funciona sin cambiar vercel.json,
// sobrevive a la recarga y usa los botones Atrás / Adelante del navegador.
// Las rutas se resuelven contra un registro cerrado; nada del hash se pinta
// en el DOM sin pasar por ese registro.

export function leerHash(hash = location.hash) {
  const limpio = String(hash || '').replace(/^#\/?/, '');
  const [camino, query = ''] = limpio.split('?');
  const partes = camino.split('/').filter(Boolean).map(p => decodeURIComponent(p));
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
  let ignorarSiguiente = false;

  async function procesar() {
    if (ignorarSiguiente) { ignorarSiguiente = false; return; }
    const pedido = leerHash();
    const destino = resolver(pedido.ruta ? pedido : { ruta: inicial, sub: '', params: {} });
    if (!destino) { reemplazar({ ruta: inicial }); return; }
    if (actual && !(await antesDeSalir(destino))) {
      // Cancelado: volver a dejar el hash anterior sin agregar historial
      ignorarSiguiente = true;
      history.replaceState(history.state, '', armarHash(actual));
      ignorarSiguiente = false;
      return;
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
