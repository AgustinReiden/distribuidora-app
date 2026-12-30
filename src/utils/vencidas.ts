/**
 * La mercadería vencida, dicha donde se vende y donde se reparte. Avisa y nada más: no frena la venta ni
 * cambia qué lote sale primero. El aviso no dice que lo vencido «sale»: la mercadería sin vencimiento
 * cargado sale antes, así que un pedido puede no llevar ninguna. Lo que vence hoy no está vencido.
 */
import { formatDate } from './formatters'

/** De `vencidos_para_vender`: lo vencido que hay de un producto. */
export interface VencidasDeProducto {
  producto_id: number | string
  vencidas: number
  /** El vencimiento más viejo, 'YYYY-MM-DD'. */
  desde: string
}

/** De `vencidos_de_pedidos`: lo que lleva un pedido y va a estar vencido el día de la ruta. */
export interface VencidasDePedido {
  pedido_id: number | string
  producto_id: number | string
  producto: string
  vencidas: number
}

export const textoVencidas = (n: number): string => `${n.toLocaleString('es-AR')} ${n === 1 ? 'vencida' : 'vencidas'}`

export const vencidasPorProducto = (lista: readonly VencidasDeProducto[] | undefined): Map<string, VencidasDeProducto> =>
  new Map((lista ?? []).filter(v => v.vencidas > 0).map(v => [String(v.producto_id), v]))

/** El stock del buscador: lo bueno primero y lo vencido aparte. Sin vencidas, lo de siempre. */
export function textoStock(stock: number, v: VencidasDeProducto | undefined): string {
  if (!v || !(stock > 0)) return `Stock: ${stock}`
  const buenas = Math.max(stock - v.vencidas, 0)
  return buenas > 0 ? `Stock: ${buenas} y ${textoVencidas(v.vencidas)}` : `Stock: sólo ${textoVencidas(v.vencidas)}`
}

/** El aviso del renglón que ya está en el pedido. */
export const avisoVencidas = (v: VencidasDeProducto): string =>
  `Hay ${textoVencidas(v.vencidas)} en el depósito (desde el ${formatDate(v.desde)})`

/** «Yogur: 10 vencidas · Leche: 2 vencidas», por pedido. */
export function vencidasPorPedido(lista: readonly VencidasDePedido[] | undefined): Map<string, string> {
  const porPedido = new Map<string, string>()
  for (const v of lista ?? []) {
    const id = String(v.pedido_id)
    const antes = porPedido.get(id)
    porPedido.set(id, `${antes ? `${antes} · ` : ''}${v.producto}: ${textoVencidas(v.vencidas)}`)
  }
  return porPedido
}
