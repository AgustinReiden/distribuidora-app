/**
 * Venta por vendedor con o sin lo pagado con adelanto de sueldo (#1727).
 *
 * Decisión del dueño (28/11): lo pagado con adelanto de sueldo ES venta para la empresa, así que
 * los reportes lo cuentan por defecto. El filtro «Sacarlo» muestra la venta comparable con la
 * comisión, que no lo cuenta.
 *
 * Qué se saca de una boleta lo decide el server (`_ventas_adelanto`, mig NNN_ola3_reportes_adelanto):
 * la parte de su venta pagada con adelanto, como la comisión. Una boleta de $ 1.000 con $ 400 de
 * adelanto: con el filtro, $ 600; pagada entera con adelanto, sale entera (venta y pedido).
 *
 * - «Por Preventista» y el gerencial traen esa parte aparte (`ventasAdelanto` / `venta_adelanto` y
 *   las boletas pagadas enteras así) y la resta este módulo.
 * - «Por Cliente» y «Por Zona» la piden al server (`p_sin_adelantos`), porque se reparte por cliente,
 *   zona y mes.
 */
import { redondear } from './calculations'

export type FiltroAdelantos = 'incluir' | 'sacar'

/** Por defecto la venta lo incluye (decisión del dueño 28/11). */
export const FILTRO_ADELANTOS_DEFAULT: FiltroAdelantos = 'incluir'

export const FILTROS_ADELANTOS: { id: FiltroAdelantos; label: string }[] = [
  { id: 'incluir', label: 'Incluirlo (es venta)' },
  { id: 'sacar', label: 'Sacarlo (como la comisión)' },
]

/** El texto que acompaña al filtro, igual en todos los reportes. */
export const AYUDA_FILTRO_ADELANTOS =
  'Lo que un empleado compró y pagó con adelanto de sueldo es venta. Sacarlo deja la venta comparable con la comisión, que no lo cuenta. De una boleta pagada en parte con adelanto sale sólo esa parte.'

export function sacaAdelantos(filtro: FiltroAdelantos): boolean {
  return filtro === 'sacar'
}

/** Lee el filtro de un texto (la URL, un select): cualquier otra cosa es el default. */
export function filtroAdelantosDe(valor: string | null | undefined): FiltroAdelantos {
  return valor === 'sacar' ? 'sacar' : FILTRO_ADELANTOS_DEFAULT
}

export interface VentaConAdelanto {
  venta: number
  pedidos: number
  /** La parte de la venta pagada con adelanto. Falta en una respuesta de antes de #1727: 0. */
  ventaAdelanto?: number | null
  /** Las boletas pagadas enteras con adelanto. Falta en una respuesta de antes de #1727: 0. */
  pedidosSoloAdelanto?: number | null
}

/** La venta y los pedidos de un vendedor según el filtro. */
export function ventaSegunAdelantos(
  v: VentaConAdelanto,
  filtro: FiltroAdelantos,
): { venta: number; pedidos: number } {
  if (!sacaAdelantos(filtro)) return { venta: v.venta, pedidos: v.pedidos }
  return {
    venta: redondear(v.venta - (Number(v.ventaAdelanto) || 0)),
    pedidos: v.pedidos - (Number(v.pedidosSoloAdelanto) || 0),
  }
}

/** ¿Alguna fila tiene algo pagado con adelanto? (para decir cuánto saca el filtro). */
export function totalAdelantos<T>(filas: T[], ventaAdelanto: (f: T) => number | null | undefined): number {
  return redondear(filas.reduce((s, f) => s + (Number(ventaAdelanto(f)) || 0), 0))
}

export interface FilaPreventistaConAdelanto {
  totalVentas: number
  cantidadPedidos: number
  ventasAdelanto?: number | null
  pedidosSoloAdelanto?: number | null
}

/**
 * Las filas de «Por Preventista» según el filtro. Sacándolo, quien sólo vendió con adelanto (venta 0 y
 * ningún pedido) no aparece, como en «Por Cliente». Pagado y Pendiente no cambian: el adelanto no es
 * plata cobrada ni deuda.
 */
export function filasPreventistasSegunAdelantos<T extends FilaPreventistaConAdelanto>(
  filas: T[],
  filtro: FiltroAdelantos,
): T[] {
  if (!sacaAdelantos(filtro)) return filas
  return filas
    .map((f) => {
      const { venta, pedidos } = ventaSegunAdelantos(
        { venta: f.totalVentas, pedidos: f.cantidadPedidos, ventaAdelanto: f.ventasAdelanto, pedidosSoloAdelanto: f.pedidosSoloAdelanto },
        filtro,
      )
      return { ...f, totalVentas: venta, cantidadPedidos: pedidos }
    })
    .filter((f) => f.totalVentas !== 0 || f.cantidadPedidos !== 0)
    .sort((a, b) => b.totalVentas - a.totalVentas)
}

export interface VendedorGerencialConAdelanto {
  venta: number
  pedidos: number
  venta_adelanto?: number | null
  pedidos_solo_adelanto?: number | null
}

/**
 * Los vendedores del gerencial según el filtro: cambia sólo la venta y los pedidos. El margen sigue
 * siendo el de toda la venta, y la comisión ya no cuenta lo pagado con adelanto.
 */
export function vendedoresGerencialSegunAdelantos<T extends VendedorGerencialConAdelanto>(
  filas: T[],
  filtro: FiltroAdelantos,
): T[] {
  if (!sacaAdelantos(filtro)) return filas
  return filas.map((f) => {
    const { venta, pedidos } = ventaSegunAdelantos(
      { venta: f.venta, pedidos: f.pedidos, ventaAdelanto: f.venta_adelanto, pedidosSoloAdelanto: f.pedidos_solo_adelanto },
      filtro,
    )
    return { ...f, venta, pedidos }
  })
}
