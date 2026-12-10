/**
 * Lo que el renglón de la compra necesita para elegir su unidad de la factura (#1775), sin pasarlo
 * de mano en mano por la sección de productos y la lista. Sin proveedor (el modo ver) no hay
 * contexto y el renglón muestra la unidad como texto.
 */
import { createContext, useContext } from 'react'
import type { RazonCompra } from '../../utils/renglonUnidadCompra'

export interface UnidadCompraContexto {
  /** Las razones con que este proveedor factura el producto (sus equivalencias; null = 1:1 dicho). */
  delProveedor: (productoId: string) => Array<RazonCompra | null>;
  /** La razón por defecto de la ficha del producto, o null. */
  delProducto: (productoId: string) => RazonCompra | null;
  onRazon: (index: number, razon: RazonCompra | null) => void;
  /** Decisión 3: sólo con un proveedor existente (uno tipeado no tiene a quién colgarlo). */
  onRecordar?: (index: number, recordar: boolean) => void;
}

export const UnidadCompraContext = createContext<UnidadCompraContexto | null>(null)

export const useUnidadCompra = (): UnidadCompraContexto | null => useContext(UnidadCompraContext)
