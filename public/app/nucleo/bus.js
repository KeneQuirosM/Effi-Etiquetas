// Bus de eventos entre el shell, los servicios y las vistas. Las vistas no se
// importan entre sí: se avisan por aquí (sesion:cambio, perfil:cambio,
// inventario:actualizado, config:cambio, ruta:cambio).
const oyentes = new Map();

export function on(evento, fn, { signal } = {}) {
  if (!oyentes.has(evento)) oyentes.set(evento, new Set());
  oyentes.get(evento).add(fn);
  const quitar = () => oyentes.get(evento)?.delete(fn);
  signal?.addEventListener('abort', quitar, { once: true });
  return quitar;
}

export function emit(evento, datos) {
  for (const fn of [...(oyentes.get(evento) || [])]) {
    try { fn(datos); } catch (e) { console.error(`[bus] ${evento}`, e); }
  }
}
