/**
 * Los regalos de un pedido y sus cambios, leídos juntos (30/12).
 *
 * La edición abierta los vuelve a pedir después de cambiar un regalo. Van de a dos porque se leen
 * uno contra el otro: con los cambios nuevos y la línea vieja, el producto del medio de la cadena
 * (A→P→Q) viaja como si fuera el de la promo, el server no reconoce la cadena y el guardado
 * deshace el último cambio. Si algo falla no hay medio resultado: se sigue con lo que había.
 */
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { conPlazoDeRed } from '../../utils/retryWithBackoff'
import { PEDIDO_ITEM_COLUMNAS, PEDIDO_PRODUCT_COLS } from '../../lib/pedidoItemColumnas'
import type { PedidoItemDB, PedidoItemSustitucionDB } from '../../types'

export interface RegalosDelPedido {
  /** Las líneas de regalo, con la misma forma que las trae la lista de pedidos. */
  lineas: PedidoItemDB[]
  /** Los cambios, del último al primero, como los da `usePedidoSustitucionesQuery`. */
  sustituciones: PedidoItemSustitucionDB[]
}

const SIN_CONEXION = 'Sin conexión: no se pudo volver a leer los regalos del pedido. Revisá la señal e intentá de nuevo.'

/** Mientras se leen no se puede guardar la edición: con la red colgada hay que soltarla. */
const PLAZO_MS = 15_000

export async function traerRegalosDelPedido(pedidoId: string | number): Promise<RegalosDelPedido> {
  const [lineas, sustituciones] = await conPlazoDeRed(signal => Promise.all([
    supabase
      .from('pedido_items')
      .select(`${PEDIDO_ITEM_COLUMNAS}, producto:productos(${PEDIDO_PRODUCT_COLS}), promocion:promociones(unidades_por_bloque, regalo_mueve_stock)`)
      .eq('pedido_id', Number(pedidoId))
      .eq('es_bonificacion', true)
      .order('id')
      .abortSignal(signal),
    supabase
      .from('pedido_item_sustituciones')
      .select('*')
      .eq('pedido_id', Number(pedidoId))
      .order('id', { ascending: false })
      .abortSignal(signal),
  ]), PLAZO_MS)
  if (lineas.error) throw errorDeSupabase(lineas.error, SIN_CONEXION)
  if (sustituciones.error) throw errorDeSupabase(sustituciones.error, SIN_CONEXION)
  return {
    lineas: (lineas.data ?? []) as unknown as PedidoItemDB[],
    sustituciones: (sustituciones.data ?? []) as unknown as PedidoItemSustitucionDB[],
  }
}
