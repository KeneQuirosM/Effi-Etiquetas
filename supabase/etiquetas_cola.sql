-- =============================================
-- ADVERTENCIA: antes de ejecutar cualquier .sql en producción:
-- respaldo + supabase/remediacion/etapa1/06_VERIFICACION.sql antes y
-- después (todo OK). Estado aplicado: supabase/ESTADO_PRODUCCION.md.
-- Este archivo deja la tabla cerrada (RLS sin políticas y sin ningún
-- privilegio para anon/authenticated): volver a ejecutarlo no abre nada.
-- =============================================

-- =============================================
-- ETIQUETAS_COLA — cola de etiquetas por imprimir (la "campanita")
-- Ejecutar manualmente en Supabase SQL Editor (no hay migraciones).
--
-- En el pasillo alguien ve cajas sin etiqueta: desde Impresión masiva elige
-- los productos y las copias y los envía a la cola. Si hay una estación de
-- impresión activa los imprime sola; si no, quedan pendientes en la
-- campanita y cualquiera los imprime desde ahí. Lo impreso sale de la cola.
-- Las filas duran 1 hora: la API no muestra las más viejas y las borra al
-- recibir un envío nuevo. Escribe y lee solo la API (service role).
-- =============================================

CREATE TABLE IF NOT EXISTS etiquetas_cola (
  id               BIGSERIAL PRIMARY KEY,
  tienda_id        INTEGER REFERENCES tiendas(id) ON DELETE SET NULL,
  tienda_nombre    TEXT NOT NULL,            -- copia: sobrevive si se borra la tienda
  producto_codigo  TEXT NOT NULL,
  producto_nombre  TEXT NOT NULL,
  copias           INTEGER NOT NULL CHECK (copias BETWEEN 1 AND 99),
  pedido_por       TEXT NOT NULL,            -- persona de bodega (conteos_personas) o usuario con sesión
  pedido_en        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  impreso_en       TIMESTAMPTZ,              -- NULL = pendiente; se marca solo si sigue en NULL
  impreso_por      TEXT
);

-- Tipo de etiqueta: la estándar o la hoja de corte con el ID repetido
ALTER TABLE etiquetas_cola ADD COLUMN IF NOT EXISTS formato TEXT NOT NULL DEFAULT 'estandar'
  CHECK (formato IN ('estandar', 'numeracion'));

CREATE INDEX IF NOT EXISTS idx_etiquetas_cola_pendientes ON etiquetas_cola(pedido_en) WHERE impreso_en IS NULL;
CREATE INDEX IF NOT EXISTS idx_etiquetas_cola_pedido ON etiquetas_cola(pedido_en);

ALTER TABLE etiquetas_cola ENABLE ROW LEVEL SECURITY;

-- RLS sin políticas y sin privilegios públicos (mismo patrón que mercado_*):
-- la anon key es pública, solo la API con service role toca esta tabla.
REVOKE ALL ON etiquetas_cola FROM anon, authenticated;
REVOKE ALL ON SEQUENCE etiquetas_cola_id_seq FROM anon, authenticated;
