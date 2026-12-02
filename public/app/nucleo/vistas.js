// Ciclo de vida de las vistas del shell.
//
// Una vista es un objeto { id, montar(raiz, ctx), activar(ctx, destino),
// desactivar(ctx), desmontar(ctx), sucio() }. Todo lo opcional puede faltar.
// ctx limpia solo lo que la vista registra con él:
//   ctx.signal              AbortSignal del montaje (addEventListener, fetch)
//   ctx.escuchar(t, ev, fn) listener que se quita al desmontar
//   ctx.intervalo(fn, ms, { fondo })  temporizador; sin `fondo` se pausa al
//                           salir de la vista y se reanuda al volver
//   ctx.espera(fn, ms)      setTimeout que se cancela al desmontar
// Las navegaciones rápidas se cancelan: si llega otra antes de terminar un
// montaje, el resultado del anterior se descarta (nunca hay dos activas).

const estado = new Map();   // id -> { vista, raiz, ctx, montada, activa }
let secuencia = 0;
let activaId = null;
export const contadores = { intervalos: 0, listeners: 0 };   // para las pruebas de fugas

function crearCtx(id) {
  const ac = new AbortController();
  const intervalos = new Set();
  const esperas = new Set();
  const ctx = {
    id,
    signal: ac.signal,
    escuchar(objetivo, evento, fn, opciones = {}) {
      objetivo.addEventListener(evento, fn, { ...opciones, signal: ac.signal });
      contadores.listeners++;
      ac.signal.addEventListener('abort', () => contadores.listeners--, { once: true });
    },
    intervalo(fn, ms, { fondo = false } = {}) {
      const t = { fn, ms, fondo, h: null };
      const arrancar = () => { if (t.h == null) { t.h = setInterval(fn, ms); contadores.intervalos++; } };
      const parar = () => { if (t.h != null) { clearInterval(t.h); t.h = null; contadores.intervalos--; } };
      t.arrancar = arrancar; t.parar = parar;
      intervalos.add(t);
      if (fondo || activaId === id) arrancar();
      return () => { parar(); intervalos.delete(t); };
    },
    espera(fn, ms) {
      const h = setTimeout(() => { esperas.delete(h); fn(); }, ms);
      esperas.add(h);
      return h;
    },
    _pausar() { intervalos.forEach(t => { if (!t.fondo) t.parar(); }); },
    _reanudar() { intervalos.forEach(t => t.arrancar()); },
    _abortar() {
      ac.abort();
      intervalos.forEach(t => t.parar()); intervalos.clear();
      esperas.forEach(h => clearTimeout(h)); esperas.clear();
    },
  };
  return ctx;
}

export function registrar(vista, raiz) {
  estado.set(vista.id, { vista, raiz, ctx: null, montada: false });
}

export function obtener(id) { return estado.get(id); }
export function idActiva() { return activaId; }

/** Activa la vista pedida. Un montaje en curso pertenece a un solo contexto. */
export async function activar(id, destino) {
  const mia = ++secuencia;
  const e = estado.get(id);
  if (!e) throw new Error(`Vista desconocida: ${id}`);

  if (activaId && activaId !== id) {
    const anterior = estado.get(activaId);
    anterior.raiz.hidden = true;
    if (anterior.montada) {
      anterior.ctx._pausar();
      anterior.vista.desactivar?.(anterior.ctx);
    } else {
      desmontar(activaId);
    }
  }
  activaId = id;

  if (!e.montada) {
    if (!e.montaje) {
      const ctx = crearCtx(id);
      e.ctx = ctx;
      e.montaje = Promise.resolve().then(async () => {
        ctx.signal.throwIfAborted();
        await e.vista.montar?.(e.raiz, ctx, destino);
        ctx.signal.throwIfAborted();
        e.montada = true;
      }).catch(err => {
        if (e.ctx === ctx) desmontar(id);
        if (!ctx.signal.aborted || err.name !== 'AbortError') throw err;
      }).finally(() => {
        if (e.ctx === ctx) e.montaje = null;
      });
    }
    await e.montaje;
  }
  if (mia !== secuencia || activaId !== id || !e.montada) return false;
  e.raiz.hidden = false;
  e.ctx._reanudar();
  await e.vista.activar?.(e.ctx, destino);
  return mia === secuencia;
}

/** Libera el montaje actual, incluidas sus peticiones y temporizadores. */
export function desmontar(id) {
  const e = estado.get(id);
  if (!e?.ctx) return;
  const ctx = e.ctx;
  e.ctx = null;
  e.montaje = null;
  e.montada = false;
  e.raiz.hidden = true;
  if (activaId === id) activaId = null;
  ctx._abortar();
  e.vista.desmontar?.(ctx);
}

/** ¿Alguna vista montada tiene cambios sin guardar? Devuelve el mensaje. */
export function cambiosSinGuardar(soloId) {
  for (const [id, e] of estado) {
    if (soloId && id !== soloId) continue;
    if (!e.montada) continue;
    const s = e.vista.sucio?.();
    if (s) return typeof s === 'string' ? s : (s.mensaje || 'Hay cambios sin guardar.');
  }
  return null;
}
