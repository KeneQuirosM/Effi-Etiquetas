-- =============================================
-- ADVERTENCIA: antes de ejecutar cualquier .sql en producción:
-- respaldo + supabase/remediacion/etapa1/06_VERIFICACION.sql antes y
-- después (todo OK). Estado aplicado: supabase/ESTADO_PRODUCCION.md.
-- Este archivo deja las tablas cerradas (RLS sin políticas y sin ningún
-- privilegio para anon/authenticated) y las funciones sin EXECUTE público:
-- volver a ejecutarlo no abre nada ni borra datos.
-- =============================================

-- =============================================
-- EXISTENCIAS — inventario de la plataforma, comparado con el Drive de cada tienda
-- Ejecutar manualmente en Supabase SQL Editor (no hay migraciones), DESPUÉS de
-- supabase/mercado.sql (usa sus tablas).
--
-- Cómo funciona:
--   existencia = lo que decía Drive en la última comparación
--                − lo que salió en los mercados guardados desde entonces
--   Las salidas no se guardan aparte: se calculan de mercado_guias. Por eso
--   borrar un corte devuelve sus unidades, y una guía que sale en varios
--   cortes descuenta una sola vez, en el primero que se guardó.
--   Nada la hace subir, salvo la comparación: anota los descuadres (Drive −
--   plataforma) y después la plataforma queda igual a Drive, que es el que
--   manda. Drive solo se lee (google/inventario-tiendas.gs).
-- No cambia productos ni ubicaciones del catálogo.
-- =============================================

-- Una fila por tienda. Un error de lectura solo toca intento_en y error: los
-- datos buenos anteriores se conservan con su leido_en.
CREATE TABLE IF NOT EXISTS inventario_tiendas (
  tienda_id     INTEGER PRIMARY KEY REFERENCES tiendas(id) ON DELETE CASCADE,
  leido_en      TIMESTAMPTZ,                         -- última comparación buena (NULL = ninguna)
  intento_en    TIMESTAMPTZ NOT NULL DEFAULT NOW(),  -- último intento, bueno o malo
  error         TEXT,                                -- NULL = el último intento salió bien
  aviso         TEXT,                                -- p. ej. columnas dudosas
  filas_fuera   INTEGER NOT NULL DEFAULT 0           -- filas de la hoja que no se pudieron usar
);

-- Lo que decía la hoja en la última comparación, fila por fila
CREATE TABLE IF NOT EXISTS inventario_productos (
  tienda_id     INTEGER NOT NULL REFERENCES inventario_tiendas(tienda_id) ON DELETE CASCADE,
  linea         INTEGER NOT NULL,          -- posición en la lectura
  codigo        TEXT NOT NULL DEFAULT '',  -- vacío si la fila no tiene ID: no se le descuentan salidas
  nombre        TEXT NOT NULL DEFAULT '',
  cantidad      NUMERIC NOT NULL,
  lote          TEXT NOT NULL DEFAULT '',
  vencimiento   TEXT NOT NULL DEFAULT '',  -- AAAA-MM-DD, o el texto de la hoja si no era una fecha
  ubicacion     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tienda_id, linea)
);

-- Historial: una fila por tienda y comparación, y sus descuadres
CREATE TABLE IF NOT EXISTS inventario_comparaciones (
  id             BIGSERIAL PRIMARY KEY,
  tienda_id      INTEGER REFERENCES tiendas(id) ON DELETE SET NULL,
  tienda_nombre  TEXT NOT NULL,            -- copia: sobrevive si se borra la tienda
  fecha          DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'America/Costa_Rica')::date),
  creado_en      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  origen         TEXT NOT NULL,            -- programada | manual
  por            TEXT,
  inicial        BOOLEAN NOT NULL,         -- primera vez: no había con qué comparar
  productos      INTEGER NOT NULL,
  salidas        NUMERIC NOT NULL,         -- unidades descontadas por mercados desde la anterior
  descuadres     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inventario_comparaciones_fecha ON inventario_comparaciones (fecha DESC, id DESC);

CREATE TABLE IF NOT EXISTS inventario_descuadres (
  comparacion_id  BIGINT NOT NULL REFERENCES inventario_comparaciones(id) ON DELETE CASCADE,
  clave           TEXT NOT NULL,           -- ID sin ceros a la izquierda
  codigo          TEXT NOT NULL,
  nombre          TEXT NOT NULL DEFAULT '',
  tipo            TEXT NOT NULL,           -- diferencia | nuevo (no estaba en la hoja) | retirado (ya no está)
  antes           NUMERIC NOT NULL,        -- Drive en la comparación anterior
  salidas         NUMERIC NOT NULL,
  plataforma      NUMERIC NOT NULL,        -- antes − salidas
  drive           NUMERIC NOT NULL,        -- lo que dice la hoja ahora
  PRIMARY KEY (comparacion_id, clave)
);

-- De qué tienda sale cada inventario del mercado ("1131 - MIIA OUTERWEAR DS").
-- La API lo enlaza sola por ID o nombre igual; el resto se escoge en el panel.
ALTER TABLE mercado_inventarios ADD COLUMN IF NOT EXISTS tienda_id INTEGER REFERENCES tiendas(id) ON DELETE SET NULL;

-- "007" y "7" son el mismo artículo (Effi lo manda como número)
CREATE OR REPLACE FUNCTION inventario_clave(p text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$ SELECT regexp_replace(upper(trim(coalesce(p, ''))), '^0+(?=[0-9]+$)', '') $$;

-- Unidades que salieron por tienda y artículo desde su última comparación
CREATE OR REPLACE FUNCTION inventario_salidas()
RETURNS TABLE (tienda_id int, clave text, codigo text, nombre text, unidades numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT t.tienda_id, inventario_clave(g.id_articulo), min(g.id_articulo), min(g.descripcion), sum(g.cantidad)
  FROM inventario_tiendas t
  JOIN mercado_cortes c ON c.creado_en > t.leido_en
  JOIN mercado_guias g ON g.corte_id = c.id
  JOIN mercado_inventarios i ON i.nombre = g.inventario AND i.tienda_id = t.tienda_id
  WHERE trim(g.id_articulo) <> ''
    AND NOT EXISTS (SELECT 1 FROM mercado_guias previa WHERE previa.guia = g.guia AND previa.corte_id < g.corte_id)
  GROUP BY t.tienda_id, inventario_clave(g.id_articulo);
$$;

-- Lo mismo en JSON: así el límite de filas por respuesta de Supabase no corta
CREATE OR REPLACE FUNCTION inventario_leer_salidas()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_array(tienda_id, clave, codigo, nombre, unidades) ORDER BY tienda_id, clave), '[]'::jsonb)
  FROM inventario_salidas();
$$;

-- Existencia de cada artículo con ID. Un artículo que salió pero no está en la
-- hoja aparece con en_hoja = false y existencia negativa.
CREATE OR REPLACE FUNCTION inventario_actual()
RETURNS TABLE (tienda_id int, clave text, codigo text, nombre text, drive numeric, salidas numeric, existencia numeric, en_hoja boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH hoja AS (
    SELECT p.tienda_id, inventario_clave(p.codigo) AS clave, min(p.codigo) AS codigo, min(p.nombre) AS nombre, sum(p.cantidad) AS cantidad
    FROM inventario_productos p WHERE p.codigo <> '' GROUP BY 1, 2
  )
  SELECT coalesce(h.tienda_id, s.tienda_id), coalesce(h.clave, s.clave), coalesce(h.codigo, s.codigo),
         coalesce(nullif(h.nombre, ''), s.nombre, ''), coalesce(h.cantidad, 0), coalesce(s.unidades, 0),
         coalesce(h.cantidad, 0) - coalesce(s.unidades, 0), h.clave IS NOT NULL
  FROM hoja h FULL JOIN inventario_salidas() s ON s.tienda_id = h.tienda_id AND s.clave = h.clave;
$$;

-- Compara la lectura de una tienda con la plataforma, anota los descuadres y
-- deja la plataforma igual a la lectura. Todo en una transacción.
--   p_filas: [{ codigo, nombre, cantidad, lote, vencimiento, ubicacion }]
-- Devuelve { inicial, productos, salidas, descuadres }.
CREATE OR REPLACE FUNCTION inventario_comparar(p_tienda_id int, p_filas jsonb, p_filas_fuera int, p_aviso text, p_origen text, p_por text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inicial boolean;
  v_id bigint;
  v_salidas numeric;
  v_productos int;
  v_descuadres int;
BEGIN
  IF jsonb_typeof(p_filas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_filas) = 0 THEN
    RAISE EXCEPTION 'inventario_comparar: la lectura no trae filas';
  END IF;

  -- Bloquea la tienda: dos comparaciones a la vez entran una después de la otra
  INSERT INTO inventario_tiendas (tienda_id) VALUES (p_tienda_id) ON CONFLICT (tienda_id) DO NOTHING;
  SELECT leido_en IS NULL INTO v_inicial FROM inventario_tiendas WHERE tienda_id = p_tienda_id FOR UPDATE;

  SELECT coalesce(sum(s.unidades), 0) INTO v_salidas FROM inventario_salidas() s WHERE s.tienda_id = p_tienda_id;
  SELECT count(DISTINCT coalesce(nullif(inventario_clave(f->>'codigo'), ''), 'sin id ' || lower(f->>'nombre')))
    INTO v_productos FROM jsonb_array_elements(p_filas) f;

  INSERT INTO inventario_comparaciones (tienda_id, tienda_nombre, origen, por, inicial, productos, salidas, descuadres)
  SELECT p_tienda_id, t.nombre, p_origen, p_por, v_inicial, v_productos, v_salidas, 0 FROM tiendas t WHERE t.id = p_tienda_id
  RETURNING id INTO v_id;

  IF NOT v_inicial THEN
    INSERT INTO inventario_descuadres (comparacion_id, clave, codigo, nombre, tipo, antes, salidas, plataforma, drive)
    SELECT v_id, coalesce(d.clave, a.clave), coalesce(d.codigo, a.codigo), coalesce(nullif(d.nombre, ''), a.nombre, ''),
           CASE WHEN d.clave IS NULL THEN 'retirado' WHEN a.clave IS NULL OR NOT a.en_hoja THEN 'nuevo' ELSE 'diferencia' END,
           coalesce(a.drive, 0), coalesce(a.salidas, 0), coalesce(a.existencia, 0), coalesce(d.cantidad, 0)
    FROM (SELECT inventario_clave(f->>'codigo') AS clave, min(f->>'codigo') AS codigo, min(f->>'nombre') AS nombre,
                 sum((f->>'cantidad')::numeric) AS cantidad
          FROM jsonb_array_elements(p_filas) f WHERE coalesce(f->>'codigo', '') <> '' GROUP BY 1) d
    FULL JOIN (SELECT * FROM inventario_actual() x WHERE x.tienda_id = p_tienda_id) a ON a.clave = d.clave
    WHERE coalesce(a.existencia, 0) <> coalesce(d.cantidad, 0);
    GET DIAGNOSTICS v_descuadres = ROW_COUNT;
    UPDATE inventario_comparaciones SET descuadres = v_descuadres WHERE id = v_id;
  END IF;

  DELETE FROM inventario_productos WHERE tienda_id = p_tienda_id;
  INSERT INTO inventario_productos (tienda_id, linea, codigo, nombre, cantidad, lote, vencimiento, ubicacion)
  SELECT p_tienda_id, x.linea, coalesce(f->>'codigo', ''), coalesce(f->>'nombre', ''), (f->>'cantidad')::numeric,
         coalesce(f->>'lote', ''), coalesce(f->>'vencimiento', ''), coalesce(f->>'ubicacion', '')
  FROM jsonb_array_elements(p_filas) WITH ORDINALITY AS x(f, linea);

  UPDATE inventario_tiendas SET leido_en = now(), intento_en = now(), error = NULL,
         aviso = nullif(p_aviso, ''), filas_fuera = coalesce(p_filas_fuera, 0)
  WHERE tienda_id = p_tienda_id;

  RETURN jsonb_build_object('inicial', v_inicial, 'productos', v_productos, 'salidas', v_salidas, 'descuadres', coalesce(v_descuadres, 0));
END;
$$;

-- ¿Alcanza para este mercado? p_filas: [{ guia, tienda_id, id, cantidad }].
-- Una guía que ya está en un corte guardado ya se descontó: no vuelve a pedir.
-- Devuelve [[tienda_id, clave, codigo, nombre, pide, hay, en_hoja]] de las
-- tiendas que tienen inventario.
CREATE OR REPLACE FUNCTION inventario_revisar(p_filas jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH pedido AS (
    SELECT (f->>'tienda_id')::int AS tienda_id, inventario_clave(f->>'id') AS clave, min(f->>'id') AS codigo,
           coalesce(sum((f->>'cantidad')::numeric) FILTER (WHERE NOT EXISTS (SELECT 1 FROM mercado_guias g WHERE g.guia = f->>'guia')), 0) AS pide
    FROM jsonb_array_elements(p_filas) f
    WHERE inventario_clave(f->>'id') <> ''
    GROUP BY 1, 2
  )
  SELECT coalesce(jsonb_agg(jsonb_build_array(p.tienda_id, p.clave, coalesce(a.codigo, p.codigo), coalesce(a.nombre, ''), p.pide,
                                              coalesce(a.existencia, 0), coalesce(a.en_hoja, false)) ORDER BY p.tienda_id, p.clave), '[]'::jsonb)
  FROM pedido p
  JOIN inventario_tiendas t ON t.tienda_id = p.tienda_id AND t.leido_en IS NOT NULL
  LEFT JOIN inventario_actual() a ON a.tienda_id = p.tienda_id AND a.clave = p.clave;
$$;

-- Para la pestaña "Hoy": lo que se quedó sin existencias con los mercados
-- guardados desde la última comparación, y cómo salió la última comparación.
CREATE OR REPLACE FUNCTION inventario_resumen()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH agotados AS (
    SELECT t.nombre AS tienda, a.codigo, a.nombre, a.existencia
    FROM inventario_actual() a JOIN tiendas t ON t.id = a.tienda_id
    WHERE a.salidas > 0 AND a.existencia <= 0
  ), ultima AS (SELECT max(fecha) AS fecha FROM inventario_comparaciones)
  SELECT jsonb_build_object(
    'tiendas', (SELECT count(*) FROM inventario_tiendas),
    'con_error', (SELECT count(*) FROM inventario_tiendas WHERE error IS NOT NULL),
    'agotados_total', (SELECT count(*) FROM agotados),
    'agotados', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM (SELECT * FROM agotados ORDER BY existencia, tienda, codigo LIMIT 5) x),
    'fecha', (SELECT fecha FROM ultima),
    'descuadres', (SELECT coalesce(sum(u.descuadres), 0) FROM
                    (SELECT DISTINCT ON (c.tienda_id) c.descuadres FROM inventario_comparaciones c, ultima
                     WHERE c.fecha = ultima.fecha ORDER BY c.tienda_id, c.id DESC) u)
  );
$$;

-- Versión anterior de inventario_comparar (reemplazaba sin comparar)
DROP FUNCTION IF EXISTS inventario_reemplazar(int, jsonb, int, text);

ALTER TABLE inventario_tiendas       ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventario_productos     ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventario_comparaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventario_descuadres    ENABLE ROW LEVEL SECURITY;

-- RLS sin políticas y sin privilegios públicos (mismo patrón que mercado_*):
-- la anon key es pública, solo la API con service role toca estas tablas.
REVOKE ALL ON inventario_tiendas, inventario_productos, inventario_comparaciones, inventario_descuadres FROM anon, authenticated;
REVOKE ALL ON SEQUENCE inventario_comparaciones_id_seq FROM anon, authenticated;
REVOKE ALL ON FUNCTION inventario_clave(text), inventario_salidas(), inventario_leer_salidas(), inventario_actual(),
  inventario_comparar(int, jsonb, int, text, text, text), inventario_revisar(jsonb), inventario_resumen() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION inventario_clave(text), inventario_salidas(), inventario_leer_salidas(), inventario_actual(),
  inventario_comparar(int, jsonb, int, text, text, text), inventario_revisar(jsonb), inventario_resumen() TO service_role;
