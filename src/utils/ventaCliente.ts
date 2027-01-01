/**
 * "Total comprado" de la ficha de cliente, con la definición de venta del
 * proyecto (mig 241, #980): `estado = 'entregado'`, `canal <> 'cambio'`
 * y `tipo_factura <> 'VB'`. Un pedido tomado y no entregado no es
 * venta todavía. Un vale blanco (VB: consumo interno a costo hacia una empresa propia)
 * tampoco es venta: va aparte, en `consumoInterno`.
 *
 * Es una suma sobre toda la historia del cliente, así que el día no mueve el total. Si algún día se filtra
 * por período, va por `dia_venta` (#1891); `fecha` es para cada cuánto compra.
 *
 * «Total comprado» es NETO de las notas de crédito de venta vigentes del cliente (REP-1, tanda 6;
 * decisión del dueño): con 1.050 vendidos y 350 en notas son 700, como en Ventas por cliente. La
 * cantidad de compras no cambia: una nota resta plata, no pedidos.
 *
 * Lo pendiente de entrega reusa `agregarMetricasPeriodo`, la misma cuenta del
 * Dashboard ("+$X en curso (N)"): todo lo no entregado y no cancelado, sin canjes.
 *
 * "Días sin comprar" y "frecuencia de compra" son métricas de COMPRA: salen sólo de
 * las ventas (`calcularRitmoCompra`), no de cualquier pedido activo.
 */
import { agregarMetricasPeriodo, diffDiasISO } from './metricasDashboard'
import { fechaLocalISO } from './formatters'
import { esTipoVB } from './valeBlanco'
import { ventaDePedido } from './montoMinimo'
import { totalNotasQueRestan, type NotaCreditoVentaMetricaRow } from './notasCreditoVentaMetrica'

export interface PedidoVentaCliente {
  id: string
  cliente_id: string
  estado: string
  estado_pago?: string | null
  canal?: string | null
  /** 'VB' = vale blanco (consumo interno): no es venta, se informa aparte. */
  tipo_factura?: string | null
  total: number | null
  cargo_envio?: number | null
  fecha?: string | null
  created_at?: string | null
  /** Quién vendió la boleta (`pedidos.usuario_id`). */
  usuario_id?: string | null
}

/**
 * El vendedor al que se corta la ficha, o null si se ve entera. Es la regla de la RPC
 * `notas_credito_venta_del_vendedor`, que es la que le da las notas a quien queda cortado: actúa
 * como preventista (por su rol o por un rol extra, #1773) y no es admin ni encargado, que leen las
 * notas por REST.
 */
export function vendedorDeLaFicha(
  usuarioId: string | null | undefined,
  rolesEfectivos: readonly string[] | undefined,
): string | null {
  if (!usuarioId || !rolesEfectivos?.includes('preventista')) return null
  if (rolesEfectivos.includes('admin') || rolesEfectivos.includes('encargado')) return null
  return usuarioId
}

/**
 * Las boletas de un vendedor (tanda 6 bis, H-4 de la lente de H). La ficha de un preventista
 * cuenta sólo lo que ÉL le vendió al cliente, en todas sus cifras de compra (total, ticket,
 * cantidad, días sin comprar, frecuencia y «Pagado»): es lo que le resta la RPC
 * `notas_credito_venta_del_vendedor`. La RLS de `pedidos` le muestra además las boletas que
 * reparte con el extra de chofer, que no vendió: sin este corte, ese pedazo quedaba bruto (sus
 * notas no le llegan). Sin vendedor (admin y encargado), todas.
 */
export function pedidosDelVendedor<T extends { usuario_id?: string | null }>(
  pedidos: readonly T[],
  vendedorId: string | null | undefined,
): T[] {
  if (!vendedorId) return [...pedidos]
  return pedidos.filter(p => p.usuario_id === vendedorId)
}

/**
 * Los pagos de las boletas que vendió `vendedorId` (#1773). Un pago suelto a cuenta (sin boleta)
 * no es de ninguna venta suya: queda afuera. Sin vendedor, todos.
 */
export function pagosDeLasBoletasDelVendedor<T extends { pedido_id?: number | string | null }>(
  pagos: readonly T[],
  pedidos: readonly { id: string | number; usuario_id?: string | null }[],
  vendedorId: string | null | undefined,
): T[] {
  if (!vendedorId) return [...pagos]
  const suyas = new Set(pedidosDelVendedor(pedidos, vendedorId).map(p => String(p.id)))
  return pagos.filter(p => p.pedido_id != null && suyas.has(String(p.pedido_id)))
}

export interface VentaCliente {
  totalComprado: number
  cantidadCompras: number
  /** Ventas (la misma base que `cantidadCompras`) con `estado_pago = 'pagado'`. */
  pedidosPagados: number
  pendienteEntrega: number
  pedidosPendientesEntrega: number
  /** Vales blancos entregados (a costo): línea propia, fuera de la venta. */
  consumoInterno: { monto: number; cantidad: number }
}

export const esValeBlanco = (p: { tipo_factura?: string | null }): boolean => esTipoVB(p.tipo_factura)

const esVenta = (p: PedidoVentaCliente): boolean =>
  p.estado === 'entregado' && p.canal !== 'cambio' && !esValeBlanco(p)

export function calcularVentaCliente(
  pedidos: PedidoVentaCliente[],
  notas: readonly NotaCreditoVentaMetricaRow[] = [],
): VentaCliente {
  const ventas = pedidos.filter(esVenta)
  const vales = pedidos.filter(p => p.estado === 'entregado' && p.canal !== 'cambio' && esValeBlanco(p))
  // Un VB nace entregado, así que no tiene "en curso"; igual se lo saca por si acaso.
  const { ventasEnCurso, pedidosEnCurso } = agregarMetricasPeriodo(pedidos.filter(p => !esValeBlanco(p)))
  return {
    consumoInterno: {
      // Un VB nunca lleva cargo (se suma `total` a propósito, sin ventaDePedido).
      monto: vales.reduce((s, p) => s + (p.total || 0), 0),
      cantidad: vales.length,
    },
    totalComprado: ventas.reduce((s, p) => s + ventaDePedido({ total: p.total || 0, cargo_envio: p.cargo_envio }), 0)
      - totalNotasQueRestan(notas),
    cantidadCompras: ventas.length,
    pedidosPagados: ventas.filter(p => p.estado_pago === 'pagado').length,
    pendienteEntrega: ventasEnCurso,
    pedidosPendientesEntrega: pedidosEnCurso,
  }
}

export interface RitmoCompra {
  /** Días entre la última venta y hoy; null si el cliente nunca compró. */
  diasDesdeUltimaCompra: number | null
  /** Ventas por mes entre la primera y la última venta; 0 con menos de 2 ventas. */
  frecuenciaCompra: number
}

/** El día en que compró: `pedidos.fecha` (día argentino), no el de la entrega (#1891: cada cuánto compra un cliente es cuándo pidió). Si falta, el día argentino de `created_at`, no su corte UTC. */
const diaDeCompra = (p: PedidoVentaCliente): string | null => {
  if (p.fecha) return p.fecha
  return p.created_at ? fechaLocalISO(new Date(p.created_at)) : null
}

/**
 * "Días sin comprar" y "frecuencia de compra" de la ficha, con la definición de
 * venta de la mig 241 (entregado, canal <> 'cambio', no VB) y fechadas por
 * `pedidos.fecha`. Un pendiente, un canje, un VB o un cancelado no son una compra:
 * no resetean los días ni suman a la frecuencia. `hoyISO` es la fecha local
 * argentina ('YYYY-MM-DD'). La frecuencia es ventas / meses entre la primera y la
 * última (mes de 30 días, piso de 1 mes).
 */
export function calcularRitmoCompra(pedidos: PedidoVentaCliente[], hoyISO: string): RitmoCompra {
  const dias = pedidos
    .filter(esVenta)
    .map(diaDeCompra)
    .filter((d): d is string => d !== null)
    .sort()
  if (dias.length === 0) return { diasDesdeUltimaCompra: null, frecuenciaCompra: 0 }

  const primera = dias[0]
  const ultima = dias[dias.length - 1]
  let frecuenciaCompra = 0
  if (dias.length > 1) {
    const meses = Math.max(1, diffDiasISO(primera, ultima) / 30)
    frecuenciaCompra = dias.length / meses
  }
  // `fecha` es editable: una venta re-fechada a futuro no deja los días en negativo.
  return { diasDesdeUltimaCompra: Math.max(0, diffDiasISO(ultima, hoyISO)), frecuenciaCompra }
}

/** Un pago del cliente, con lo que hace falta para decir qué es (frv-B3, tanda 6). */
export interface PagoFichaCliente {
  monto: number | string | null
  forma_pago?: string | null
  de_saldo_a_favor?: boolean | null
  pedido_id?: number | string | null
}

export interface PagosFicha {
  /** Plata cobrada: lo que el cliente pagó, también lo que después se aplicó desde saldo a favor. */
  cobrado: number
  /** Notas de crédito aplicadas a una boleta: no es plata, se muestra aparte («Nota de crédito aplicada»). */
  notaCreditoAplicada: number
  /** Adelantos de sueldo: no es plata cobrada, se muestra aparte («Adelanto de sueldo»). */
  adelantoSueldo: number
  /**
   * De lo cobrado, lo que llegó a una boleta desde saldo a favor. Es un dato informativo: YA está
   * dentro de `cobrado` (era plata que entró antes) y no se resta.
   */
  saldoAFavorAplicado: number
}

const aCentavos = (n: number): number => Math.round(n * 100) / 100

/**
 * El «Pagado» de la ficha cuenta SÓLO la plata cobrada (frv-B3, tanda 6; decisión del dueño del
 * 24/11). Con $ 10.000 en efectivo y una nota de crédito de $ 5.000 la ficha dice «Pagado:
 * $ 10.000». Lo único que va aparte es lo que NO es plata: la nota de crédito (`forma_pago =
 * 'nota_credito'`, también cuando llegó a una boleta como crédito; nunca se rotula «Saldo a favor
 * aplicado»: `saldoAFavor.ts`) y el adelanto de sueldo. Un pago con `de_saldo_a_favor` y una forma
 * de pago real SÍ es plata que entró (un pago a cuenta que después una boleta absorbió): cuenta en
 * «Pagado» y no se mueve cuando se aplica; `saldoAFavorAplicado` sólo informa cuánto de eso fue.
 * El crédito de una nota que quedó suelto (sin boleta) no se aplicó: no es cobro ni se muestra.
 */
export function separarPagosFicha(pagos: readonly PagoFichaCliente[]): PagosFicha {
  let cobrado = 0
  let notaCreditoAplicada = 0
  let adelantoSueldo = 0
  let saldoAFavorAplicado = 0
  for (const p of pagos) {
    const monto = Number(p.monto) || 0
    if (p.forma_pago === 'adelanto_sueldo') {
      adelantoSueldo += monto
      continue
    }
    if (p.forma_pago === 'nota_credito') {
      if (p.pedido_id != null) notaCreditoAplicada += monto
      continue
    }
    cobrado += monto
    if (p.de_saldo_a_favor) saldoAFavorAplicado += monto
  }
  return {
    cobrado: aCentavos(cobrado),
    notaCreditoAplicada: aCentavos(notaCreditoAplicada),
    adelantoSueldo: aCentavos(adelantoSueldo),
    saldoAFavorAplicado: aCentavos(saldoAFavorAplicado),
  }
}

