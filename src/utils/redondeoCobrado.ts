/**
 * El redondeo del cobro (`pagos.redondeo`: + entró de más, − de menos) en las pantallas de lo
 * cobrado (#1747, #1769): se dice la plata que entró, `monto + redondeo`, y el redondeo aparte.
 */
import { esTipoVB } from './valeBlanco'

export interface PagoConRedondeo {
  forma_pago?: string | null
  monto?: number | string | null
  redondeo?: number | string | null
  de_saldo_a_favor?: boolean | null
  nota_credito_id?: number | string | null
}

export interface ParadaConPagos {
  estado_entrega?: string | null
  pedido?: { estado?: string | null; tipo_factura?: string | null; pagos?: PagoConRedondeo[] | null } | null
}

const alCentavo = (n: number): number => Math.round(n * 100) / 100

/** El saldo a favor y la nota de crédito aplicados no son plata que entró por la boleta. */
const dePlata = (pagos: readonly PagoConRedondeo[] | null | undefined): PagoConRedondeo[] =>
  (pagos ?? []).filter((p) => !p.de_saldo_a_favor && p.nota_credito_id == null)

export function redondeoDeBoleta(pagos: readonly PagoConRedondeo[] | null | undefined): number {
  return alCentavo(dePlata(pagos).reduce((s, p) => s + (Number(p.redondeo) || 0), 0))
}

/** La plata que entró en efectivo por la boleta. Sólo el efectivo lleva redondeo. */
export function efectivoDeBoleta(pagos: readonly PagoConRedondeo[] | null | undefined): number {
  return alCentavo(
    dePlata(pagos)
      .filter((p) => p.forma_pago === 'efectivo')
      .reduce((s, p) => s + (Number(p.monto) || 0) + (Number(p.redondeo) || 0), 0),
  )
}

/**
 * El redondeo de una ruta, con el mismo corte que `recorridos.total_cobrado`
 * (`_recorrido_contadores`): paradas vivas de pedidos entregados, sin vales blancos.
 */
export function redondeoDeRecorrido(paradas: readonly ParadaConPagos[] | null | undefined): number {
  let total = 0
  for (const p of paradas ?? []) {
    if (p.estado_entrega !== 'pendiente' && p.estado_entrega !== 'entregado') continue
    if (p.pedido?.estado !== 'entregado' || esTipoVB(p.pedido.tipo_factura)) continue
    total += redondeoDeBoleta(p.pedido.pagos)
  }
  return alCentavo(total)
}

/**
 * «+ Redondeo $ 21»: lo que se suma a la plata que entró para llegar a lo cancelado, como la fila
 * «Redondeo» de la cobranza del gerencial. Con redondeo −21 (entró de menos) suma; con +9, resta.
 */
export function textoRedondeo(redondeo: number, formatPrecio: (n: number) => string): string {
  return `${redondeo < 0 ? '+' : '−'} Redondeo ${formatPrecio(Math.abs(redondeo))}`
}
