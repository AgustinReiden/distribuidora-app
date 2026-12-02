/**
 * Nombre con el que se muestra una línea de pedido, en la pantalla y en los
 * impresos (hoja de ruta, comanda, manifiesto): una sola fuente para que no
 * puedan volver a divergir (#1716).
 */

export interface LineaConNombre {
  es_bonificacion?: boolean | null;
  /** Texto manual de la promo, ej "2 Botellas Manaos Pomelo 3L". */
  descripcion_regalo?: string | null;
  producto?: { nombre?: string | null } | null;
}

/**
 * `descripcion_regalo` sin su conteo inicial: "2 Botellas Manaos 3L" describe
 * UN bloque de la promo, y la cantidad de la línea es la del pedido entero. Si
 * el número se deja puesto sale "392x 2 Botellas…" y se carga el doble (o el
 * séxtuple). Una descripción sin número inicial se devuelve tal cual.
 */
export function nombreSinConteo(desc: string | null | undefined): string {
  const limpio = (desc || '').trim();
  if (!limpio) return '';
  const m = /^\d+\s+(.+)$/.exec(limpio);
  return m ? m[1] : limpio;
}

/**
 * Marca que deja la sustitución de un regalo en `descripcion_regalo`
 * (`sustituir_regalo_pedido`, el trigger pre-insert y el reparto en sabores de
 * #831): "2 Botellas Manaos Pomelo 3L [Sustituido por: Manaos Naranja 3L]".
 * Mismo criterio que la tarjeta del pedido (PedidoCard).
 */
export const MARCA_SUSTITUCION = '[Sustituido por:';

/** El regalo se cambió por otro producto: `item.producto` ya es el sustituto. */
export function esRegaloSustituido(item: LineaConNombre): boolean {
  return Boolean(item.es_bonificacion && item.descripcion_regalo?.includes(MARCA_SUSTITUCION));
}

/**
 * Unidad que nombra la descripción de la promo ("2 Botellas Manaos 3L" →
 * "Botellas"), sin la marca de sustitución. Mismo criterio que la fila de
 * sueltas del manifiesto: con dos palabras o más, la primera es la unidad. Con
 * una sola ("2 Granadina") no hay unidad.
 */
export function unidadDelRegalo(desc: string | null | undefined): string | null {
  const original = (desc || '').split(MARCA_SUSTITUCION)[0];
  const m = /^(\S+)\s+\S/.exec(nombreSinConteo(original));
  return m ? m[1] : null;
}

/**
 * Nombre a imprimir. Un regalo lleva el producto REAL de la línea
 * (`item.producto`, el que mueve el stock y el que se carga), con la unidad de
 * la promo: la descripción de la promo ("2 botellas Placer 1,5L") es genérica y
 * no dice el sabor que se entrega ("PLACER MULTIFRUTA 1,5 LT"); si el regalo se
 * sustituyó, además nombra el producto ORIGINAL. Sin producto cargado cae a la
 * descripción. Es la misma fuente que el manifiesto de carga (#1716).
 */
export function nombreDeLaLinea<T extends LineaConNombre>(item: T): string {
  const nombreProducto = item.producto?.nombre?.trim()
  const producto = nombreProducto || 'Producto'
  if (!item.es_bonificacion) return producto
  if (!nombreProducto) return nombreSinConteo(item.descripcion_regalo) || producto
  const unidad = unidadDelRegalo(item.descripcion_regalo);
  return unidad ? `${unidad} ${producto}` : producto;
}

