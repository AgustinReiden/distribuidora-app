/**
 * Qué hay que reponer, y en qué orden (la lista de «Stock bajo» y sus contadores).
 *
 * La regla de `stockBajo` no cambia. Se le suma lo que se vende y está en cero aunque tenga la alerta
 * apagada (mínimo 0), que es lo primero que hay que comprar. Lo vendido, el proveedor y lo que hay en la
 * otra sucursal los da la RPC `productos_para_reponer`; sin ese dato, rige sólo `stockBajo`.
 */
import { stockBajo } from './stockMinimo'

/** Los días de venta que mira `productos_para_reponer`. */
export const DIAS_DE_VENTA = 30

export interface Reposicion {
  producto_id: number | string
  /** Unidades vendidas en los últimos `DIAS_DE_VENTA` días. */
  vendido: number
  proveedor: string | null
  otras: Array<{ sucursal_id: number; sucursal: string; stock: number }>
}

interface ConStock { id: number | string; stock: number; stock_minimo?: number | null }

export const reposicionPorProducto = (reposicion: readonly Reposicion[] | undefined): Map<string, Reposicion> =>
  new Map((reposicion ?? []).map(r => [String(r.producto_id), r]))

/** Para cuántos días alcanza lo que hay, al ritmo de los últimos 30; null si no se vende. */
export function diasQueAlcanza(stock: number, vendido: number): number | null {
  return vendido > 0 ? Math.floor((Math.max(stock, 0) * DIAS_DE_VENTA) / vendido) : null
}

/** Primero lo que se vende y no hay, de más a menos vendido; después, lo que se termina antes. */
export function productosParaReponer<P extends ConStock>(productos: readonly P[], reposicion?: readonly Reposicion[]): P[] {
  const datos = reposicionPorProducto(reposicion)
  const vendido = (p: P): number => datos.get(String(p.id))?.vendido ?? 0
  const seVendeYNoHay = (p: P): boolean => p.stock <= 0 && vendido(p) > 0
  const quedan = productos.filter(p => seVendeYNoHay(p) || stockBajo(p.stock, p.stock_minimo))
  if (!reposicion) return quedan
  const alcanza = (p: P): number => diasQueAlcanza(p.stock, vendido(p)) ?? Infinity
  return quedan.sort((a, b) => {
    const [x, y] = [seVendeYNoHay(a), seVendeYNoHay(b)]
    if (x !== y) return x ? -1 : 1
    if (x) return vendido(b) - vendido(a)
    const [da, db] = [alcanza(a), alcanza(b)]
    return da === db ? 0 : da - db
  })
}
