// Módulos que se abren dentro del shell. Cada uno sigue existiendo como
// página propia (mismas URL, ?vincular=, ?corte=) para los celulares
// vinculados y los marcadores.
export const MODULOS = {
  alistamiento: { titulo: 'Alistamiento', sub: 'Filtra el PDF de guías con el Excel del alistamiento e imprime por guía o por producto.', url: '/alistamiento/alistamiento.html' },
  recepcion: { titulo: 'Recepción de Mercancía', sub: 'Registra cada ingreso de mercancía con su foto y avisa por WhatsApp.', url: '/recepcion/recepcion.html', movil: 'Recepción' },
  conteos: { titulo: 'Conteos', sub: 'Registra el conteo de cada producto con medidas, lote, vencimiento y foto.', url: '/conteos/conteos.html' },
  mercado: { titulo: 'Mercado y Alistamiento', sub: 'Calcula el mercado del corte, repártelo por persona y marca lo alistado.', url: '/mercado/mercado.html', movil: 'Mercado' },
  almacen: { titulo: 'Gestión de Almacén', sub: 'Mapa de ubicaciones, existencias y traslados entre celdas.', url: '/stockforge/almacen4.html', movil: 'Almacén', iframe: true },
  manifiestos: { titulo: 'Gestión de Manifiestos', sub: 'Compara el manifiesto de la transportadora con las guías escaneadas.', url: '/manifiesto/manifiesto.html', movil: 'Manifiestos' },
  devoluciones: { titulo: 'Gestión de Devoluciones', sub: 'Marca con la pistola las guías devueltas y exporta el registro.', url: '/devoluciones/devoluciones.html', movil: 'Devoluciones' },
  cierre: { titulo: 'Cierre de Bodega', sub: 'Lista de verificación diaria del cierre, con firma del responsable.', url: '/cierre/cierre.html', movil: 'Cierre de bodega' },
  trazabilidad: { titulo: 'Trazabilidad', sub: 'Cruza Base, Movimientos y Devoluciones para encontrar diferencias.', url: '/trazabilidad.html', iframe: true },
  reporte: { titulo: 'Reporte Distribuidor', sub: 'Salidas por tienda y proveedor cruzadas con el catálogo de productos.', url: '/reporte/reporte_distribuidor_proveedor.html', movil: 'Reporte' },
};

// Vista genérica de un módulo. Mientras un módulo no tenga vista nativa,
// se muestra su página en un iframe del mismo origen que se conserva viva
// (no pierde lo que estaba haciendo al cambiar de pantalla).
export function vistaModulo(id) {
  const m = MODULOS[id];
  let iframe = null;
  return {
    id,
    montar(raiz, ctx, destino) {
      const url = new URL(m.url, location.origin);
      url.searchParams.set('embebido', '1');
      if (id === 'mercado' && destino?.params?.corte) url.searchParams.set('corte', destino.params.corte);
      iframe = document.createElement('iframe');
      iframe.className = 'vista-modulo-iframe';
      iframe.title = m.titulo;
      iframe.src = url.pathname + url.search;
      raiz.appendChild(iframe);
    },
    sucio() { return null; },
  };
}
