-- =============================================
-- ADVERTENCIA: antes de ejecutar cualquier .sql en producción:
-- respaldo + supabase/remediacion/etapa1/06_VERIFICACION.sql antes y
-- después (todo OK). Estado aplicado: supabase/ESTADO_PRODUCCION.md.
-- Este archivo deja las tablas cerradas (RLS sin políticas y sin ningún
-- privilegio para anon/authenticated) y la función sin EXECUTE público:
-- volver a ejecutarlo no abre nada ni borra datos.
-- =============================================

-- =============================================
-- EXISTENCIAS — inventario que cada tienda lleva en su Drive
-- Ejecutar manualmente en Supabase SQL Editor (no hay migraciones).
--
-- google/inventario-tiendas.gs lee las hojas y las manda a
-- POST /api/tiendas?accion=inventario; la pestaña "Existencias" del panel las
-- muestra. Es una copia de lo que dice la hoja: cada lectura reemplaza la
-- anterior de esa tienda. No cambia productos ni ubicaciones.
-- =============================================

-- Una fila por tienda. Un error de lectura solo toca intento_en y error: los
-- datos buenos anteriores se conservan con su leido_en.
CREATE TABLE IF NOT EXISTS inventario_tiendas (
  tienda_id     INTEGER PRIMARY KEY REFERENCES tiendas(id) ON DELETE CASCADE,
  leido_en      TIMESTAMPTZ,                         -- última lectura buena (NULL = ninguna)
  intento_en    TIMESTAMPTZ NOT NULL DEFAULT NOW(),  -- último intento, bueno o malo
  error         TEXT,                                -- NULL = el último intento salió bien
  aviso         TEXT,                                -- p. ej. columnas dudosas
  filas_fuera   INTEGER NOT NULL DEFAULT 0           -- filas de la hoja que no se pudieron usar
);

CREATE TABLE IF NOT EXISTS inventario_productos (
  tienda_id     INTEGER NOT NULL REFERENCES inventario_tiendas(tienda_id) ON DELETE CASCADE,
  linea         INTEGER NOT NULL,          -- posición en la lectura
  codigo        TEXT NOT NULL DEFAULT '',  -- vacío si la hoja no tiene columna de ID
  nombre        TEXT NOT NULL DEFAULT '',
  cantidad      NUMERIC NOT NULL,
  lote          TEXT NOT NULL DEFAULT '',
  vencimiento   TEXT NOT NULL DEFAULT '',  -- AAAA-MM-DD, o el texto de la hoja si no era una fecha
  ubicacion     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tienda_id, linea)
);

-- Reemplaza la lectura de una tienda en una sola transacción.
--   p_filas: [{ codigo, nombre, cantidad, lote, vencimiento, ubicacion }]
-- El INSERT inicial bloquea la fila de la tienda: dos envíos a la vez entran
-- uno después del otro.
CREATE OR REPLACE FUNCTION inventario_reemplazar(p_tienda_id int, p_filas jsonb, p_filas_fuera int, p_aviso text)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  n int;
BEGIN
  IF jsonb_typeof(p_filas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_filas) = 0 THEN
    RAISE EXCEPTION 'inventario_reemplazar: la lectura no trae filas';
  END IF;

  INSERT INTO inventario_tiendas AS t (tienda_id, leido_en, intento_en, error, aviso, filas_fuera)
  VALUES (p_tienda_id, now(), now(), NULL, nullif(p_aviso, ''), coalesce(p_filas_fuera, 0))
  ON CONFLICT (tienda_id) DO UPDATE
    SET leido_en = EXCLUDED.leido_en, intento_en = EXCLUDED.intento_en, error = NULL,
        aviso = EXCLUDED.aviso, filas_fuera = EXCLUDED.filas_fuera;

  DELETE FROM inventario_productos WHERE tienda_id = p_tienda_id;

  INSERT INTO inventario_productos (tienda_id, linea, codigo, nombre, cantidad, lote, vencimiento, ubicacion)
  SELECT p_tienda_id, x.linea, coalesce(f->>'codigo', ''), coalesce(f->>'nombre', ''), (f->>'cantidad')::numeric,
         coalesce(f->>'lote', ''), coalesce(f->>'vencimiento', ''), coalesce(f->>'ubicacion', '')
  FROM jsonb_array_elements(p_filas) WITH ORDINALITY AS x(f, linea);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

ALTER TABLE inventario_tiendas   ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventario_productos ENABLE ROW LEVEL SECURITY;

-- RLS sin políticas y sin privilegios públicos (mismo patrón que mercado_*):
-- la anon key es pública, solo la API con service role toca estas tablas.
REVOKE ALL ON inventario_tiendas   FROM anon, authenticated;
REVOKE ALL ON inventario_productos FROM anon, authenticated;
REVOKE ALL ON FUNCTION inventario_reemplazar(int, jsonb, int, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION inventario_reemplazar(int, jsonb, int, text) TO service_role;
