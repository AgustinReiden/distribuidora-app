/**
 * Venta de a N (#1774): un producto con `productos.venta_de_a = N` se vende en múltiplos de N. El +
 * y el − del carrito van de a N, y lo tipeado que no es múltiplo va en rojo con su motivo, sin
 * redondear (lo que se ve es lo que se guarda). La regla de un pedido entero es
 * `validarPasoPedido` (`precioMayorista.ts`, con espejo en el bot); el server la hace cumplir al
 * confirmar (`validar_venta_de_a_item`, mig 588). El vale blanco y el admin están exentos (D2).
 *
 * No es el mínimo de venta (un piso) ni la escala mayorista (que cambia el precio).
 */
import type { PasosProducto } from './precioMayorista'

/** El techo de la columna (CHECK productos_venta_de_a_check), el mismo que el del mínimo. */
export const VENTA_DE_A_MAXIMA = 99_999_999

const conPaso = (paso: number | null | undefined): paso is number =>
  typeof paso === 'number' && Number.isInteger(paso) && paso > 1

/** El motivo del rojo de una cantidad que no es múltiplo del paso. */
export function motivoVentaDeA(paso: number): string {
  return `Se vende de a ${paso}`
}

/** El + del carrito: el múltiplo del paso que sigue (de a 1 sin paso). */
export function sumarDeA(cantidad: number, paso: number | null | undefined): number {
  if (!conPaso(paso)) return cantidad + 1
  return Math.floor(cantidad / paso) * paso + paso
}

/**
 * El − del carrito: el múltiplo del paso anterior, sin bajar del piso (de a 1 sin paso). Con paso,
 * el piso es el primer múltiplo que lo alcanza: de a 3 sin mínimo, el − no baja de 3.
 */
export function restarDeA(cantidad: number, paso: number | null | undefined, piso: number): number {
  if (!conPaso(paso)) return Math.max(cantidad - 1, piso)
  return Math.max(Math.ceil(cantidad / paso) * paso - paso, cantidadInicialDeA(piso, paso))
}

/**
 * Con cuánto entra el producto al carrito: su mínimo de venta o un paso, lo que sea más, llevado al
 * múltiplo del paso (D1 hace que el mínimo ya lo sea).
 */
export function cantidadInicialDeA(minimo: number | null | undefined, paso: number | null | undefined): number {
  const piso = Math.max(1, Number(minimo) || 1)
  if (!conPaso(paso)) return piso
  return Math.ceil(Math.max(piso, paso) / paso) * paso
}

/** Error de la venta de a N tipeada en la ficha, o null. Vacío, 0 y 1 son «de a 1» (se guarda vacío). */
export function errorDeVentaDeA(paso: number | null | undefined): string | null {
  if (paso == null || paso === 0) return null
  if (!Number.isFinite(paso) || !Number.isInteger(paso)) return 'La venta de a N es un número entero'
  if (paso < 0) return 'La venta de a N no puede ser negativa'
  if (paso > VENTA_DE_A_MAXIMA) return 'La venta de a N va hasta 99.999.999'
  return null
}

/**
 * D1 (decisión del dueño, 08/12): el mínimo de venta es múltiplo del paso. Error para el campo del
 * mínimo, o null. Es el CHECK productos_minimo_multiplo_del_paso de la base.
 */
export function errorMinimoNoMultiplo(minimo: number | null | undefined, paso: number | null | undefined): string | null {
  if (!conPaso(paso) || !minimo || minimo <= 0 || minimo % paso === 0) return null
  return `Se vende de a ${paso}: el mínimo tiene que ser múltiplo de ${paso} (${paso}, ${paso * 2}, ${paso * 3}…)`
}

/** El paso de cada producto que va de a más de 1, para `validarPasoPedido`. */
export function pasosDeProductos(
  productos: ReadonlyArray<{ id: string | number; venta_de_a?: number | null }>,
): PasosProducto {
  const m: PasosProducto = new Map()
  for (const p of productos) {
    if (conPaso(p.venta_de_a)) m.set(String(p.id), p.venta_de_a)
  }
  return m
}

interface ProductoConPasoYMinimo {
  id: string | number
  nombre: string
  venta_de_a?: number | null
  cantidad_minima_venta?: number | null
}

/**
 * Carga masiva del paso (D3): los productos cuyo mínimo no sería múltiplo del paso nuevo (D1). Con
 * alguno, la base no aplica nada (`actualizar_venta_de_a_masivo`): la pantalla los nombra antes.
 */
export function chocanConPaso<T extends ProductoConPasoYMinimo>(productos: readonly T[], paso: number | null | undefined): T[] {
  if (!conPaso(paso)) return []
  return productos.filter(p => errorMinimoNoMultiplo(p.cantidad_minima_venta, paso) !== null)
}

/**
 * Carga masiva del mínimo: los productos cuyo paso no divide el mínimo nuevo (D1). Es lo que rechaza
 * `actualizar_minimo_venta_masivo` desde la 589.
 */
export function chocanConMinimo<T extends ProductoConPasoYMinimo>(productos: readonly T[], minimo: number | null | undefined): T[] {
  if (!minimo || minimo <= 0) return []
  return productos.filter(p => errorMinimoNoMultiplo(minimo, p.venta_de_a) !== null)
}
