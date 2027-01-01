# Efficommerce — Sistema de Logística Interna

Suite web para gestión de inventario, etiquetas de bodega, almacén físico, manifiestos, alistamiento, devoluciones, conteos de mercancía y trazabilidad. Todo centralizado en una sola base de datos de tiendas y productos.

**Frontend**: HTML/CSS/JS vanilla (sin frameworks, sin build ni bundler)
**Backend**: Vercel Serverless Functions (Node.js ESM)
**Base de datos**: Supabase PostgreSQL (31 tablas) + Supabase Storage (fotos de conteos y recepciones)
**Deploy**: Vercel (producción automática desde `main`)

---

## Módulos

La aplicación es una SPA: `index.html` tiene el menú lateral persistente y cada módulo se abre dentro de ella sin recargar la página (rutas `#/generador`, `#/conteos`, `#/panel/configuracion`…; Atrás, Adelante y recargar funcionan). Cada módulo sigue siendo además una página independiente (HTML + JS + CSS propios) en su misma URL, para los celulares vinculados y los marcadores. Solo comparten el código de `public/shared/` y el shell de `public/app/`. El diseño sigue el Design System de los mockups (cobalto, Afacad Flux / Instrument Sans / Spline Sans Mono); lo impreso no cambió.

### 1. Generador de Etiquetas y Panel de Coordinador (`/`)
- Selección de tienda y producto con búsqueda en tiempo real
- Vista previa en formato 4×6" con actualización en vivo
- Cuatro formatos: Estándar, Solo Observaciones, Frágil y Numeración (hoja de corte)
- QR de ubicación física (activable/desactivable por el coordinador)
- Impresión individual y masiva por tienda; en la masiva se elige el tipo de etiqueta: estándar o Numeración (cada copia es una hoja de corte con el ID repetido)
- **Cola de etiquetas (campanita)**: desde Impresión masiva, "Enviar a la cola" deja los productos y las copias pendientes (por ejemplo, desde el celular en el pasillo). Una estación de impresión activa los imprime sola; si no hay, quedan en la campanita de la barra superior, que todos ven, para imprimirlos o quitarlos. Las etiquetas de Conteos que nadie imprimió también aparecen ahí. Todo dura 1 hora
- Rótulo A4 horizontal para identificación de estanterías
- Logo de etiqueta y logo de rótulo personalizables (guardados en Supabase)
- **Panel de Coordinador** (requiere login), con pestañas:
  - *Agregar Producto*, *Nueva Tienda*, *Gestionar Inventario* — CRUD de tiendas y productos
  - *Configuración* — logos, QR de ubicación, "Imprimir por grupo" de Alistamiento, mostrar/ocultar los botones Gestión de Devoluciones y Trazabilidad del menú, decoración de temporada, cambio de contraseña, importar JSON
  - *Usuarios* — listar, crear y eliminar coordinadores
  - *Devoluciones* — guías devueltas por día, semana y mes
  - *Conteos* — consulta, traslado, exportación y sincronización con Google Sheets de los conteos
  - *Impresión* — estación de impresión automática de etiquetas de conteos y de la cola de etiquetas
- Decoración de temporada (solo en pantalla, nunca se imprime): `auto` (Halloween del 1 de oct al 2 de nov, Navidad del 3 de nov al 6 de ene), `halloween`, `navidad` o `ninguna`

### 2. STOCKFORGE — Gestión de Almacén (`/stockforge/almacen4.html`)
- Mapa visual del almacén con racks, zonas y celdas
- Asignación de SKUs desde el catálogo real de productos por tienda
- Al escribir el código del producto, autocompleta el nombre desde la BD
- Al guardar, actualiza automáticamente `productos.ubicacion` → el QR de la etiqueta se actualiza solo
- Traslados de SKU entre celdas con registro de movimientos
- Reportes por SKU, celda, zona, responsable, vencimiento y movimientos
- Snapshots del inventario (hasta 7 rotantes)
- Modo Coordinador con login por email/contraseña (mismo usuario que el generador de etiquetas, pero sesión independiente). **Editar y guardar** exige el permiso "Editar y guardar el almacén" más "Nueva Tienda" y "Gestionar Inventario" (por defecto: administrador y coordinador sí, bodeguero no); sin ellos el mapa se ve en solo lectura. Cada guardado queda en la bitácora
- Sin sesión, el mapa se muestra sin los costos de los SKUs
- **Defectos conocidos, pendientes de rework** antes de un uso intensivo: el historial guarda solo los últimos 500 movimientos, el último guardado borra los cambios de otros usuarios, una tienda creada desde StockForge y asignada antes de recargar bloquea los guardados, y dos guardados seguidos desde el mismo navegador pueden aplicarse en orden inverso
- Botón **Limpiar Cantidades** para resetear stock sin borrar productos
- Soporte bilingüe (ES / EN) y tres temas visuales (Oscuro, Claro, Daltónico)
- Importación masiva desde Excel/CSV

### 3. Manifiestos (`/manifiesto/manifiesto.html`)
- Comparativo de manifiestos de envío contra las guías leídas con pistola
- Avance guardado en `localStorage` (hasta 24 h): si la pestaña se recarga o se cierra, se ofrece continuar donde se quedó
- Protecciones contra la pistola: el Enter del lector no confirma modales que cambian datos (marcar, borrar historial, exportar, reemplazar avance)
- Exportación a Excel

### 4. Alistamiento (`/alistamiento/alistamiento.html`)
- Cruza un Excel de alistamiento (guías que se despachan) con un PDF que contiene todas las etiquetas de guías
- Genera un PDF filtrado solo con las páginas de las guías presentes en el Excel (copia las páginas originales con `pdf-lib`, sin regenerarlas)
- Impresión por guía y orden "Agrupar por producto"; el botón Imprimir por grupo se habilita o deshabilita desde Configuración
- Todo corre en el navegador, sin backend

### 5. Devoluciones (`/devoluciones/devoluciones.html`)
- Gestión de devoluciones y generación de guías de courier
- Al pulsar "Exportar devueltas", las guías marcadas se registran en la tabla `devoluciones_registro` con la fecha del día. El conteo por día/semana/mes se consulta en el Panel de Coordinador, pestaña "Devoluciones"
- El botón del menú lateral está oculto por defecto; se activa en Configuración

### 6. Conteos (`/conteos/conteos.html`)
- Pantalla para celular, abierta para todos (sin login), para registrar cada conteo de mercancía: tienda, quién contó, mesa (1 a 4), hora de inicio y de cierre, ID, cantidad, cajas, medidas (ancho/largo/alto), lote, vencimiento y foto
- Si no se sabe el ID, se puede buscar el producto por nombre (sin distinguir mayúsculas ni tildes) dentro del catálogo de la tienda elegida
- Se guarda en la tabla `conteos`; la foto se comprime en el navegador y se sube al bucket privado `conteos` de Supabase Storage
- Tras guardar, "Compartir en WhatsApp" abre el menú de compartir del celular con la foto y el mensaje (se envía desde el WhatsApp de la persona, sin envío automático)
- Opcional: cada conteo se copia a una hoja de Google Sheets con una pestaña por tienda (Apps Script en `google/`, instalación en `google/README.md`). Los que fallen quedan pendientes y se reenvían con "Enviar pendientes"
- Casilla "Imprimir etiqueta": la PC de la impresora, con la pestaña "Impresión" del Panel de Coordinador activa, imprime sola la etiqueta 4x6 estándar (logo, nombre, ID, tienda, lote, vencimiento, QR) de cada conteo nuevo. Sin instalar nada: Chrome con `--kiosk-printing` imprime sin cuadro de diálogo (pasos en la propia pestaña)
- Dispositivos vinculados (Panel de Coordinador > Configuración): el panel muestra un QR de un solo uso que vence en 5 minutos; al escanearlo con el celular se abre Conteos (o Devoluciones) y ese equipo queda vinculado. Para una PC se copia el enlace. Con "Exigir dispositivo vinculado" activado, solo los equipos vinculados pueden guardar conteos o registrar devoluciones; desde la misma lista se desvincula un equipo perdido
- Traslado de conteos (Panel de Coordinador, pestaña Conteos): seleccionar uno o varios conteos, elegir la tienda destino y el ID de cada uno en esa tienda (p. ej. de una tienda transitoria a la real). Se puede trasladar solo parte de las unidades: el conteo se divide (el original se queda con el resto) con la función SQL `trasladar_parcial_conteo`. Queda historial en `conteos_traslados`, la fila de Google Sheets se mueve a la pestaña nueva y se genera el mensaje para WhatsApp. Si se pide imprimir al trasladar, la estación imprime la etiqueta nueva
- El coordinador consulta los conteos en el Panel de Coordinador, pestaña "Conteos" (filtros por fecha/tienda, fotos, exportar a Excel con las fotos incrustadas, eliminar)

### 6b. Recepción de Mercancía (`/recepcion/recepcion.html`)
- Pantalla para celular, abierta para todos (sin login), hermana de Conteos, para avisar cada llegada de mercadería: tienda, cantidad de cajas, recibido por (las personas de bodega de Configuración > Conteos) y foto obligatoria
- La fecha y la hora arrancan con la hora actual y se pueden cambiar (por ejemplo si la mercancía llegó antes); no pueden ser futuras ni de hace más de 30 días. El sistema guarda aparte cuándo se registró y el panel avisa si la hora se cambió
- Se guarda en la tabla `recepciones` (vía `POST /api/conteos?accion=recepcion`); la foto va al bucket `conteos`, carpeta `recepciones/`
- Tras guardar, "Compartir en WhatsApp" abre el menú de compartir con la foto y el mensaje "Ingresa mercancía" (Tienda, Cantidad cajas, Recibido por, Fecha y hora)
- Respeta "Exigir dispositivo vinculado"; se puede vincular un celular directo a esta pantalla desde Configuración > Dispositivos vinculados
- Panel de Coordinador, pestaña "Recepciones": un medidor por recepción con las horas laborables transcurridas. El coordinador registra cuándo llegó el ajuste de inventario y desde ahí corren **24 horas laborables** (lunes a viernes 7:30 a. m. a 5:00 p. m., sábado 7:30 a. m. a 1:00 p. m.; fuera de horario el reloj se pausa, y también en los feriados de Configuración > Feriados, que se pueden precargar con los de ley de Costa Rica). Muestra lo que queda y cuándo vence (en plazo, por vencer con menos de 8 h, vencida). "Dar por contado y finalizar" (con la hora actual o una elegida en "Hora de finalización", por si se da por terminada después) deja registrado cuántas horas laborables después del ajuste se terminó y si fue a tiempo; se puede reabrir. Cada recepción se puede eliminar (registro y foto) con el botón de basurero. Los cambios quedan en la Bitácora

### 7. Trazabilidad de Inventario (`/trazabilidad.html`)
- Carga los Excel de Base, Movimientos y Devoluciones, detecta sus columnas por nombre y cruza los datos
- Muestra los IDs con discrepancia de cantidades en Salidas y en Devoluciones, con filtros por tienda e ID de artículo y exportación de resultados
- Archivo único, sin backend (solo lee `/api/tiendas` para el filtro de tiendas)
- El botón del menú lateral está oculto por defecto; se activa en Configuración

### 8. Reporte Distribuidor / Proveedor (`/reporte/reporte_distribuidor_proveedor.html`)
- Reporte de salidas por tienda/distribuidor, cruzado contra el catálogo de productos
- Visible en el menú solo en modo coordinador

### 9. Mercado y Alistamiento (`/mercado/mercado.html`)
- Reemplaza la hoja de Google "PACKING / CORTE": se arrastra el Excel del corte (export A:AH) y se calcula al instante INVENTARIO, TRANSPORTADORA y UBICACIÓN (las columnas AJ, AK y AL de la hoja), el mercado (suma de Cantidad por transportadora, inventario, artículo, ID y ubicación; dentro de cada tienda ordenado por ubicación y luego por ID artículo numérico) y el resumen BASE (unidades, guías únicas y artículos por transportadora e inventario)
- La "Guía transportadora" se convierte siempre a número (viene como texto); los espacios dobles de los nombres se normalizan; las filas anuladas o con fecha de anulación quedan fuera
- Comprobación al procesar: unidades del Excel = unidades del mercado = unidades asignadas. Lo que no cuadre se lista en rojo fila por fila con su motivo (anulada, sin distribuidor, guía no numérica, cantidad no válida, sin asignar, transportadora desconocida, ubicación no encontrada, tabla de ubicaciones no cargada). También avisa si guías del Excel ya salieron en otro corte guardado (el mismo export subido dos veces)
- Al guardar, el servidor vuelve a comprobar que mercado, guías y total cuadren y no guarda un corte descuadrado; si la conexión falla y se reintenta, el corte no se duplica
- Asignación: las personas son las mismas de Conteos (Panel de Coordinador > Configuración > "Conteos: personas y mesas"); se escoge quién hace el mercado y la app sugiere un reparto equilibrado por unidades (respetando la persona habitual de cada tienda), editable tienda por tienda
- Vista por persona: su lista ordenada por ubicación, casilla de alistado por artículo y barra de avance (lo que marca un equipo lo ven los demás en unos 20 segundos)
- Al imprimir se abre una ventana para escoger qué mercados (tiendas) imprimir, agrupados por persona; vienen marcados solo los asignados (o, desde "Por persona", los de esa persona) y se puede marcar o desmarcar cada tienda o una persona completa. Por defecto sale una hoja por persona con todas sus tiendas juntas, en orden (cada tienda con su franja y subtotal en el MERCADO, y sus guías agrupadas en el ALISTAMIENTO); se puede cambiar a una hoja por tienda
- "Imprimir hoja" (o PDF) saca el mismo formato de la hoja de Google, una tienda por página en horizontal: MERCADO (artículo, ID, ubicación, cantidad), bloque para anotar quién hizo el mercado y el alistamiento con hora de inicio y fin, guías/horario/fecha, y ALISTAMIENTO con una fila por guía, destinatario y artículo. El Excel trae las pestañas MERCADO y ALISTAMIENTO
- Historial de cortes con responsables, asignaciones y avance
- Configuración: personas, tiendas (nombre corto y persona habitual), rangos de transportadora, qué inventario usa qué tabla de ubicaciones, y carga de las tablas (MIIA, DONNA, BOCALI, LANEA) subiendo la hoja como .xlsx
- Los cortes se guardan en la base (sin límite de historial), cada dato en su fila para poder auditar: el mercado, el alistamiento por guía (con destinatario), las asignaciones por persona y lo marcado como alistado. También tiendas, configuración y tablas de ubicaciones, así todo se comparte entre equipos
- Público, como Conteos (sin iniciar sesión): cualquiera sube el corte, asigna, guarda, marca alistados e imprime. Al entrar se escoge "¿Quién eres?" de la lista de personas de Conteos (se recuerda en el equipo) y ese nombre queda en cada corte y en cada artículo marcado; el responsable del corte es obligatorio para guardar. Borrar cortes y la Configuración (rangos, ubicaciones, tiendas) piden sesión de coordinador con el permiso "Subir cortes, asignar y configurar". Con "Exigir dispositivo vinculado" encendido, solo los equipos vinculados pueden usarlo (también para ver, porque tiene nombres de clientes). El botón del menú está visible para todos; se puede ocultar en Configuración > Botones del menú
- **Salidas por ID y tienda** (Panel de Coordinador > pestaña "Salidas", permiso "Salidas por ID (mercado)"): cuántas unidades salen de cada ID en cada tienda en un rango de fechas (de los cortes guardados, por la fecha del corte). Una guía que aparece en varios cortes cuenta **una sola vez**, en el primero donde salió (aunque ese corte quede antes del rango); las repeticiones se listan aparte. Trae franja de totales (unidades, guías, IDs, tiendas, cortes, promedio por día y por guía), barras por día con promedio, ranking de tiendas (tocar una filtra todo), tabla por tienda o ranking general con búsqueda, orden por columna, tendencia por ID y detalle por día al abrir una fila, y Excel (por ID y tienda con una columna por día, por tienda, por día y guías repetidas). Si el rango llega a hoy se refresca sola cada 2 minutos
- **Cierre de bodega, firma única**: si hay cierres guardados sin firma, la pantalla lo avisa arriba ("Cierres sin firmar"). Cada persona elige su nombre, marca solo los días en que hizo la revisión (ninguno viene marcado), corrige los puntos si algo no cumplió y firma una sola vez; esa firma queda en los días marcados, con la nota de la fecha en que se firmó. Solo se pueden firmar los propios y de los últimos 60 días
- **Hoy** (Panel de Coordinador > pestaña "Hoy", permiso "Hoy", es la pestaña inicial): lo que necesita atención en este momento, sin abrir pestaña por pestaña: recepciones vencidas, por vencer o sin ajuste, avance de los cortes de hoy, etiquetas por imprimir, conteos sin copiar a Google Sheets, cierres de bodega que faltan (el último día laboral y, después de la hora de salida, el de hoy) y vencimientos en 30 días. Cada perfil ve solo los bloques de las pestañas que tiene permitidas. Se refresca sola cada 2 minutos
- **Vencimientos** (Panel de Coordinador > pestaña "Vencimientos", con el permiso de Conteos): productos contados que ya vencieron (últimos 90 días) o vencen en 30, 60 o 90 días, por tienda y lote, con filtro por plazo, tienda y texto. Muestra lo contado, no lo que queda: las salidas no se descuentan
- **Existencias** (Panel de Coordinador > pestaña "Existencias", permiso "Existencias de las tiendas"): el inventario de la plataforma, por tienda e ID. Baja solo con cada mercado guardado (una guía repetida descuenta una vez; borrar el corte devuelve sus unidades) y no sube por nada más que la comparación con el Drive de cada tienda, a las 5 p. m. o con "Comparar ahora": anota los descuadres con su posible causa y deja la plataforma igual a Drive, que solo se lee. Tres vistas: Inventario (lista con orden, filtros y páginas), Comparación (descuadres por día) y Tiendas (cómo va cada lectura y de qué tienda se descuenta cada inventario del mercado). Mercado y Alistamiento avisa al subir o abrir un corte qué artículos están sin stock o no alcanzan, sin bloquear nada. Instalación en `google/README.md`

---

## Base de datos

La BD tiene 35 tablas en Supabase PostgreSQL. **Todas tienen RLS activado y ninguna política**: con la anon key o el JWT de un usuario no se puede leer ni escribir ninguna tabla ni ejecutar ninguna función directamente. Toda lectura y escritura pasa por la API (`api/*.js`), que usa la service role y aplica perfiles y permisos. Las tablas principales tampoco conceden INSERT/UPDATE/DELETE/TRUNCATE a `anon` ni `authenticated`, y las funciones solo las ejecuta `service_role` (con `search_path` fijo). El estado aplicado en producción y la regla para cambios están en [`supabase/ESTADO_PRODUCCION.md`](supabase/ESTADO_PRODUCCION.md).

**Core (etiquetas e inventario)** — `supabase-schema.sql`:
- `tiendas` — catálogo de tiendas
- `productos` — inventario por tienda (codigo, nombre, ubicacion)
- `configuracion` — logos y ajustes clave-valor (escritos con la función `upsert_config`)

**STOCKFORGE (almacén físico)** — `supabase-schema.sql`:
- `zonas`, `racks`, `celdas` — estructura física del almacén
- `skus` — productos en celdas (vinculados a `productos` vía `producto_id`)
- `responsables`, `rack_responsables`, `rack_tiendas` — asignaciones
- `celda_responsables`, `celda_tiendas` — asignaciones por celda
- `audits`, `changelog` — trazabilidad
- `movimientos` — historial de traslados
- `bodega_config` — configuración global del almacén

El guardado del almacén reemplaza el estado completo en una sola transacción con la función `replace_warehouse_state` (`supabase/replace_warehouse_state.sql`).

**Devoluciones** — `supabase/devoluciones_registro.sql`:
- `devoluciones_registro` — una fila por guía devuelta (guia, fecha). El mismo script define la función `devoluciones_por_dia`

**Conteos** — `supabase/conteos.sql`:
- `conteos` — un registro por conteo de mercancía. El script también crea el bucket privado `conteos` para las fotos y la función `trasladar_parcial_conteo`
- `conteos_traslados` — historial de traslados de conteos entre tiendas/IDs (quién, cuándo, de dónde a dónde)

**Cola de etiquetas** — `supabase/etiquetas_cola.sql`:
- `etiquetas_cola` — etiquetas enviadas desde Impresión masiva para imprimir después (la campanita): tienda, producto, copias, tipo de etiqueta (`formato`), quién la pidió y cuándo se imprimió. Duran 1 hora

**Recepciones** — `supabase/recepciones.sql`:
- `recepciones` — una fila por recepción de mercancía (tienda, cajas, recibido por, foto, fecha y hora del servidor) y su seguimiento: llegada del ajuste de inventario y cierre (quién y cuándo)

**Dispositivos vinculados** — `supabase/dispositivos.sql`:
- `dispositivos` — equipos autorizados a enviar Conteos y Devoluciones (nombre y hash de su credencial). Sin acceso público: solo la API la lee

**Existencias de las tiendas** — `supabase/inventario_tiendas.sql`:
- `inventario_tiendas` — una fila por tienda: última comparación con su hoja de Drive, último intento y su error
- `inventario_productos` — lo que decía la hoja en la última comparación. Lo que queda = esto menos las salidas de los mercados guardados después (`inventario_actual`)
- `inventario_comparaciones`, `inventario_descuadres` — historial de comparaciones y sus diferencias. La función `inventario_comparar` las anota y actualiza la plataforma en una sola transacción
- `mercado_inventarios.tienda_id` — de qué tienda se descuenta cada inventario del mercado

**Mercado y Alistamiento** — `supabase/mercado.sql` (sin acceso público: solo la API, porque guarda nombres de clientes):
- `mercado_cortes` — encabezado de cada corte (fecha, horario, archivo, responsables, personas, totales, BASE, validación)
- `mercado_lineas` — el mercado: una fila por artículo y ubicación con su cantidad
- `mercado_guias` — el alistamiento: una fila por guía y artículo, con destinatario
- `mercado_asignaciones` — qué persona hizo cada tienda en cada corte
- `mercado_alistado` — artículos marcados como alistados (quién y cuándo)
- `mercado_inventarios`, `mercado_ubicaciones`, `mercado_ubicaciones_cargas` — tiendas (nombre corto, persona habitual) y tablas de ubicaciones
- Funciones `mercado_guardar_corte`, `mercado_asignar`, `mercado_historial`, `mercado_reemplazar_ubicaciones` y `mercado_salidas` (solo lectura: salidas por ID y tienda sin contar dos veces una guía repetida). Al final del archivo hay consultas de auditoría de ejemplo (unidades y guías por persona, por tienda y día, buscar una guía)

El campo `skus.producto_id` vincula STOCKFORGE con el catálogo de etiquetas. Cuando un SKU tiene `producto_id`, al guardar el almacén se actualiza automáticamente `productos.ubicacion` con la posición física.

No hay sistema de migraciones: todos los `.sql` se ejecutan a mano en el SQL Editor de Supabase. Si se modifica uno, hay que volver a ejecutarlo; todos se pueden ejecutar varias veces sin reabrir nada. **Antes de ejecutar cualquier `.sql` en producción: respaldo + `supabase/remediacion/etapa1/06_VERIFICACION.sql` antes y después.**

---

## Estructura

```
effi-etiquetas/
├── api/
│   ├── _supabase.js          # cliente Supabase admin compartido
│   ├── _cors.js              # CORS centralizado (env var ALLOWED_ORIGIN)
│   ├── _auth.js              # requireUser(): valida el token del coordinador
│   ├── _rateLimit.js         # rate limit en memoria por IP y acción, para endpoints públicos
│   ├── _seguimiento.js       # lecturas de las pestañas "Hoy" y "Vencimientos"
│   ├── _inventario.js        # existencias de las tiendas (ramas de tiendas.js)
│   ├── _sheets.js            # envío opcional de conteos a Google Sheets
│   ├── auth.js               # login con Supabase Auth
│   ├── refresh.js            # renovar token JWT (auto-refresh en frontend)
│   ├── change-password.js    # cambio de contraseña del coordinador
│   ├── users.js              # listar/crear/eliminar coordinadores
│   ├── config.js             # GET/POST logos y configuración
│   ├── tiendas.js            # CRUD tiendas + inventario completo
│   ├── productos.js          # CRUD productos
│   ├── stockforge.js         # estado completo del almacén (auth en POST)
│   ├── devoluciones.js       # registro y conteo diario de guías devueltas
│   ├── conteos.js            # conteos: alta, consulta, traslado, impresión, Sheets
│   └── mercado.js            # mercado y alistamiento: cortes, asignaciones, avance, ubicaciones
├── public/
│   ├── index.html/js/css     # generador de etiquetas + panel de coordinador ("/")
│   ├── panel-salidas.js/css  # pestaña "Salidas" del panel (salidas por ID y tienda; ?v= en index.html)
│   ├── panel-hoy.js, panel-vencimientos.js, panel-seguimiento.css  # pestañas "Hoy" y "Vencimientos" (?v= en index.html)
│   ├── panel-existencias.js  # pestaña "Existencias" (usa panel-seguimiento.css; ?v= en index.html)
│   ├── decoracion.js         # decoración de temporada
│   ├── navidad.css           # tema Navidad (solo pantalla)
│   ├── halloween.css         # tema Halloween (solo pantalla)
│   ├── trazabilidad.html     # trazabilidad de inventario (archivo único)
│   ├── shared/
│   │   ├── api.js            # capa HTTP compartida (fetch + JSON + errores)
│   │   ├── dom-utils.js      # esc(), notify(), STORAGE_KEYS, guard de sesión
│   │   └── tokens.css        # colores compartidos y foco accesible
│   ├── stockforge/
│   │   └── almacen4.html/js/css   # STOCKFORGE (mapa de almacén)
│   ├── manifiesto/
│   │   ├── manifiesto.html/js/css
│   │   ├── manifiesto-scan-ui.js  # capa visual del escaneo
│   │   ├── manifiesto-sesion.js   # avance guardado
│   │   └── manifiesto-guardas.js  # protección de modales contra la pistola
│   ├── alistamiento/
│   │   └── alistamiento.html/js/css
│   ├── devoluciones/
│   │   └── devoluciones.html/js/css
│   ├── conteos/
│   │   └── conteos.html/js/css    # pantalla móvil pública
│   └── reporte/
│       ├── reporte_distribuidor_proveedor.html
│       └── reporte.css/js
├── supabase/
│   ├── replace_warehouse_state.sql  # función de guardado completo de STOCKFORGE
│   ├── devoluciones_registro.sql    # tabla + función devoluciones_por_dia
│   ├── conteos.sql                  # tablas, bucket y trasladar_parcial_conteo
│   ├── dispositivos.sql             # dispositivos vinculados por QR
│   ├── inventario_tiendas.sql       # existencias leídas del Drive de las tiendas
│   ├── ESTADO_PRODUCCION.md         # estado de seguridad aplicado y regla para cambios
│   └── remediacion/etapa1/          # scripts de referencia, reversión y 06_VERIFICACION.sql
├── google/
│   ├── conteos-sheets.gs     # Apps Script receptor de conteos
│   ├── inventario-tiendas.gs # Apps Script: lee el inventario que las tiendas tienen en Drive y lo manda al panel
│   └── README.md             # instalación de los dos scripts
├── .env.example              # variables requeridas documentadas
├── package.json
├── supabase-schema.sql       # schema base (16 tablas + RLS + upsert_config)
└── vercel.json               # rewrites para servir /public como raíz + headers de seguridad (CSP)
```

---

## Roles de acceso

| Rol | Acceso | Puede |
|-----|--------|-------|
| **Usuario** | Sin login | Ver inventario, imprimir etiquetas, usar Manifiestos, Alistamiento, Devoluciones, Trazabilidad y registrar Conteos |
| **Coordinador** | Login email + contraseña | Todo lo anterior, más: crear/editar/eliminar tiendas y productos, subir logos, configuración, gestionar coordinadores, cambiar contraseña, ver devoluciones y conteos, trasladar conteos, estación de impresión, Reporte Distribuidor y editar STOCKFORGE, según los permisos de su perfil |

Cada cuenta del modo coordinador tiene un perfil: **administrador** (todo), **coordinador** o **bodeguero**. El administrador decide en "Usuarios y permisos" qué puede hacer cada perfil; la API lo comprueba en cada petición.

El coordinador usa el mismo usuario en el generador de etiquetas y en STOCKFORGE, pero cada uno mantiene su propia sesión: iniciar sesión en uno no inicia sesión en el otro. El generador guarda la sesión en `localStorage` (persiste entre pestañas); STOCKFORGE en `sessionStorage` (se borra al cerrar la pestaña). En ambos el token JWT se auto-renueva al expirar sin cerrar sesión.

---

## Setup desde cero

### 1. Supabase

1. Crear proyecto en [supabase.com](https://supabase.com)
2. Ir a **SQL Editor** y ejecutar, en este orden:
   1. `supabase-schema.sql`
   2. `supabase/replace_warehouse_state.sql`
   3. `supabase/devoluciones_registro.sql`
   4. `supabase/conteos.sql`
   5. `supabase/dispositivos.sql`
   6. `supabase/mercado.sql`
   7. `supabase/recepciones.sql`, `supabase/cierres_bodega.sql`, `supabase/etiquetas_cola.sql`, `supabase/bitacora.sql` y `supabase/inventario_tiendas.sql`
3. Ir a **Authentication → Users → Invite User** → crear el coordinador (luego se pueden agregar más desde la pestaña Usuarios)
4. Copiar desde **Project Settings → API**:
   - Project URL → `SUPABASE_URL`
   - `anon public` key → `SUPABASE_ANON_KEY`
   - `service_role` key → `SUPABASE_SERVICE_ROLE_KEY`

### 2. Variables de entorno

Copiar `.env.example` a `.env`:

```env
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_ANON_KEY=eyJxxx...
SUPABASE_SERVICE_ROLE_KEY=eyJxxx...
ALLOWED_ORIGIN=https://tu-proyecto.vercel.app,https://tu-dominio-custom.com

# Opcionales (copia de conteos a Google Sheets, ver google/README.md)
SHEETS_WEBHOOK_URL=
SHEETS_WEBHOOK_SECRET=

# Opcionales (existencias de las tiendas y su comparación con Drive, ver google/README.md)
INVENTARIO_SECRET=
INVENTARIO_SCRIPT_URL=
```

> `ALLOWED_ORIGIN` acepta una lista separada por comas (útil para permitir a la vez el dominio de producción y los dominios de preview de Vercel). No hay wildcard: si el origen de la petición no está en la lista, el navegador bloquea la respuesta cross-origin. En desarrollo local (`vercel dev`, mismo origen para frontend y API) no hace falta configurarla.

### 3. Deploy en Vercel

1. Subir el proyecto a GitHub
2. [vercel.com](https://vercel.com) → New Project → importar repo
3. Agregar las variables de entorno (las 4 obligatorias y, si se usa Google Sheets, las 2 opcionales)
4. Deploy → listo

### 4. Migrar inventario existente

**Desde JSON exportado:**
Coordinador → Configuración → **Importar JSON** (procesa en lotes de 10, mucho más rápido que uno por uno)

---

## Desarrollo local

```bash
npm install -g vercel
vercel dev
```

Abre `http://localhost:3000`. No hay build ni linter: `vercel dev` sirve `/public` y `/api` en el mismo origen contra un proyecto real de Supabase.

Pruebas de la interfaz (Playwright, sin red ni Supabase: la API se simula con datos sintéticos y cualquier petición a un servidor externo hace fallar la prueba). Incluyen la regresión de la etiqueta 4×6, la impresión masiva y el rótulo contra la línea base de `tests/e2e/linea-base/`:

```bash
npx playwright test
```

Pruebas del cálculo de Mercado y Alistamiento (no necesitan Supabase):

```bash
npm install
npm test
```

Usan exports reales sin datos personales en `tests/fixtures/` y comparan contra las tablas dinámicas de la hoja original. Para agregar otro export como caso de prueba, quítale los datos personales con `node tests/anonimizar.mjs <entrada.xlsx> tests/fixtures/<nombre>.xlsx`. El caso obligatorio `CORTE031110.xlsx` (503 unidades en 320 filas; PRIVADO ALI CR, ID 29 = 176 unidades en 86 filas) se salta hasta que el archivo esté en `tests/fixtures/`.

---

## Notas técnicas

- El generador de etiquetas tiene caché offline en `localStorage`. Si no hay conexión, muestra el último inventario conocido.
- El QR de ubicación en etiquetas es generado offline (librería embebida en `index.js`, sin CDN).
- STOCKFORGE guarda el estado completo en Supabase y en `localStorage` como caché. Carga desde caché primero y luego sincroniza con el servidor en segundo plano.
- El POST de STOCKFORGE requiere sesión con los permisos "Editar y guardar el almacén", "Nueva Tienda" y "Gestionar Inventario" (el guardado crea tiendas y cambia `productos.ubicacion`). Valida el body antes de reemplazar el estado, lo hace en una sola transacción (`replace_warehouse_state`) y deja el guardado en la bitácora.
- Manifiestos, Alistamiento, Devoluciones y Trazabilidad procesan los Excel y PDF en el navegador (SheetJS, PDF.js, pdf-lib, Tesseract.js); no suben los archivos al servidor.
- Los endpoints públicos (`auth`, `refresh`, `devoluciones`, `conteos`) tienen rate limit en memoria por instancia: es una primera barrera, no un límite garantizado.
- Las fotos de conteos están en un bucket privado; el panel las muestra con URLs firmadas de 1 hora.
- Si falla la copia a Google Sheets, el conteo se guarda igual y queda pendiente para "Enviar pendientes".
- Vercel en el plan Hobby permite máximo 12 funciones (archivos de `api/` sin `_` al inicio) por despliegue; con una más el despliegue falla y producción se queda en la versión anterior. Hoy hay 12. Para agregar un endpoint, súmalo como `?accion=` a uno existente. (`reporte-tiendas.js`, que nadie usaba, se quitó por eso; está en el historial de git.)
- `public/shared/api.js` centraliza el fetch + parseo JSON + manejo de errores. Cada módulo conserva su propia lógica de autenticación/renovación de token.
- Todo el contenido insertado dinámicamente en el DOM (nombres de producto, rack, tienda, responsable, notas, etc.) pasa por una función `esc()` antes de ir a `innerHTML` para prevenir XSS almacenado.
- La CSP y los demás headers de seguridad están en `vercel.json`. Para agregar un script, hoja de estilos o fuente de otro CDN hay que añadir su origen a la directiva correspondiente o el navegador lo bloqueará en producción.
