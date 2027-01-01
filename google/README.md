# Conteos a Google Sheets

Cada conteo que se guarda en `/conteos` se copia automáticamente como una fila en una hoja de Google Sheets, con **una pestaña por tienda** (se crea sola la primera vez que llega un conteo de esa tienda). Solo se copian los datos; las fotos siguen en Supabase.

Columnas: Registro, Fecha y hora, Contado por, ID artículo, Producto, Cantidad, Cajas, Ancho, Largo, Alto, Lote, Vencimiento, Hora inicio, Hora cierre, Duración (min), Mesa. (Mesa va al final para que las pestañas creadas antes no se desordenen; el script le agrega el encabezado sola.)

El conteo siempre se guarda primero en Supabase. Si Google no responde, queda marcado como pendiente y se reenvía desde el panel (pestaña Conteos → "Enviar pendientes"). Si un coordinador elimina un conteo en el panel, también se borra su fila de la hoja.

## Instalación (una sola vez, unos 10 minutos)

### 1. Base de datos
Volver a ejecutar completo `supabase/conteos.sql` en el SQL Editor de Supabase (agrega la columna `en_sheets`; no borra datos).

### 2. Crear la hoja y pegar el script
1. En Google Drive, crear una hoja de cálculo nueva, por ejemplo **"Conteos Efficommerce"**.
2. En la hoja: **Extensiones → Apps Script**.
3. Borrar el contenido de `Código.gs` y pegar todo el archivo `google/conteos-sheets.gs`.
4. Guardar (icono de disquete).

### 3. Generar la clave
1. Arriba, en el selector de funciones, elegir **`configurar`** y pulsar **Ejecutar**.
2. Google pide permisos: **Revisar permisos** → elegir la cuenta → si aparece "Google no verificó esta app", entrar en **Configuración avanzada → Ir a (nombre del proyecto)** → **Permitir**. Es normal: el script es suyo y solo accede a esta hoja.
3. Abajo, en el **Registro de ejecución**, aparece `Clave para Vercel (SHEETS_WEBHOOK_SECRET): ...`. Copiar esa clave.

### 4. Publicar como aplicación web
1. **Implementar → Nueva implementación**.
2. En el engranaje de "Seleccionar tipo", elegir **Aplicación web**.
3. **Ejecutar como: Yo** · **Quién tiene acceso: Cualquier usuario**.
4. **Implementar** y copiar la **URL de la aplicación web** (termina en `/exec`).

"Cualquier usuario" es necesario para que Vercel pueda llamarla; sin la clave del paso 3 el script rechaza cualquier petición.

Para comprobarla, abrir la URL en el navegador: debe mostrar `{"ok":true,"servicio":"conteos"}`.

### 5. Configurar Vercel
En el proyecto de Vercel: **Settings → Environment Variables**, agregar en Production:

| Nombre | Valor |
|---|---|
| `SHEETS_WEBHOOK_URL` | la URL del paso 4 |
| `SHEETS_WEBHOOK_SECRET` | la clave del paso 3 |

Después: **Deployments → (último) → Redeploy**, para que tome las variables.

### 6. Pasar los conteos que ya existen
En el panel de coordinador, pestaña **Conteos**: aparece "Google Sheets: N conteo(s) sin copiar a la hoja" → **Enviar pendientes**.

## Si se cambia el script
Después de editar el código en Apps Script: **Implementar → Gestionar implementaciones → editar (lápiz) → Versión: Nueva versión → Implementar**. Así la URL sigue siendo la misma y no hay que tocar Vercel.

## Notas
- La hoja debe quedarse en la cuenta de quien publicó el script (el script escribe como esa persona).
- Si se renombra una tienda, sus conteos nuevos van a una pestaña con el nombre nuevo; los anteriores quedan en la pestaña vieja.
- No editar a mano la columna **Registro**: es la que se usa para no duplicar filas y para borrar.

---

# Inventario de las tiendas desde Drive

`google/inventario-tiendas.gs` lee la hoja de inventario que cada tienda compartió por Drive y junta todo en una hoja nueva, **"Inventario de tiendas"**, en la cuenta de quien lo ejecuta. Sirve para una o varias tiendas y para ver si los datos se pueden usar antes de conectarlos al sistema.

- Las hojas de las tiendas **solo se leen**. Basta con poder verlas; no hay que instalar nada en ellas.
- Una misma cuenta de Google debe poder ver todas las hojas (mejor una cuenta de la empresa).
- Solo manda datos al sistema si se hace el paso "Mostrarlo en el panel" de más abajo.

## Pasos
1. Con la cuenta que ve las hojas, entrar a `script.google.com` → **Nuevo proyecto**.
2. Borrar lo que trae `Código.gs` y pegar completo `google/inventario-tiendas.gs`.
3. Llenar la lista `TIENDAS`, una línea por tienda. El enlace se copia de la barra del navegador **con la pestaña del inventario abierta**:
   ```js
   { tienda: 'Tienda A', enlace: 'https://docs.google.com/spreadsheets/d/...' },
   { tienda: 'Tienda B', enlace: 'https://docs.google.com/spreadsheets/d/...', columnas: { cantidad: 'F' } },
   ```
   Opcional: `URL_SISTEMA`, la dirección del sistema, para comparar los ID con los productos registrados. El nombre de cada tienda debe ser igual al del sistema.
4. Guardar, elegir la función **`actualizar`** y pulsar **Ejecutar**.
5. Aceptar los permisos. Si aparece "Google no verificó esta app": **Configuración avanzada → Ir a (nombre del proyecto)**. Google pide permiso sobre todas las hojas de la cuenta porque no ofrece uno más limitado para abrir una hoja por su enlace; el script solo abre las de la lista y la de resultados.
6. Abrir el enlace que aparece al final del **Registro de ejecución**.

## Qué revisar en el resultado
- **Resumen**: una fila por tienda con su estado, la fecha de los datos, las unidades y qué columna se usó. Comparar las unidades con el total de la hoja de la tienda.
- **Inventario**: todos los productos de todas las tiendas.
- **Revisar**: filas sin ID, sin cantidad o con una cantidad dudosa (por ejemplo `1.250` escrito como texto). "Se usó: No" significa que no entraron en el total.
- **Solo en el sistema**: productos registrados que no están en la hoja de su tienda (solo con `URL_SISTEMA`).

Cada ejecución reemplaza el contenido de estas pestañas: no escribir nada a mano en ellas.

## Si una tienda falla
Las demás se leen igual. La que falló conserva lo último que se leyó: su estado dice "Error, con datos anteriores", la columna **Datos del** indica de cuándo son y **Detalle** explica la causa.

- **Usó la columna equivocada**: agregar `columnas: { cantidad: 'F' }` a su línea (la letra o el título exacto).
- **No encontró las columnas**: el registro muestra las primeras filas de la hoja; agregar `pestana: 'Nombre'` o `filaTitulos: 3`.
- **La pestaña del enlace ya no existe**: copiar el enlace de nuevo con la pestaña correcta abierta.
- **No se pudo abrir la hoja**: la cuenta no tiene acceso, o el archivo es un Excel. En ese caso, pedir a la tienda que lo guarde como hoja de cálculo de Google (una copia propia sirve para probar, pero no se actualiza).

## Mostrarlo en el panel (cuando los números cuadren)
Las existencias aparecen en Panel de coordinador → **Existencias**. Se hace una sola vez, con la versión del sistema que trae esa pestaña ya publicada:

1. **Base de datos**: respaldo, ejecutar `supabase/remediacion/etapa1/06_VERIFICACION.sql`, después `supabase/inventario_tiendas.sql` completo y otra vez la verificación (todo debe decir OK).
2. **Clave**: en Apps Script elegir la función **`configurar`** → **Ejecutar**. En el registro aparece `Clave para Vercel (INVENTARIO_SECRET): ...`.
3. **Vercel**: Settings → Environment Variables → agregar `INVENTARIO_SECRET` con esa clave en Production, y después **Deployments → (último) → Redeploy**.
4. **Script**: poner la dirección del sistema en `URL_SISTEMA` (por ejemplo `https://mi-sistema.vercel.app`), guardar y ejecutar **`actualizar`**. La columna **Enviado al panel** del Resumen debe decir "Sí".

La clave es secreta: quien la tenga puede cambiar las existencias. El nombre de cada tienda en `TIENDAS` debe ser igual al del sistema (no importan mayúsculas ni tildes); si no, esa tienda no se envía y el Resumen lo dice.

Para quitar una tienda del panel hay que sacarla de `TIENDAS` y borrar su fila en el SQL Editor: `DELETE FROM inventario_tiendas WHERE tienda_id = <id>;` (sus productos se borran con ella).

## Actualizar solo cada hora (cuando los números cuadren)
En el proyecto de Apps Script: **Activadores** (icono de reloj) → **Añadir activador** → función `actualizar`, fuente **Según tiempo**, **Temporizador por horas**, **Cada hora** → **Guardar**. Para detenerlo, borrar el activador. Si son muchas tiendas y una ejecución no alcanza, la siguiente empieza por las que faltaron.
