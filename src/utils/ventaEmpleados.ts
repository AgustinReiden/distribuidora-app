/**
 * Venta por vendedor con o sin la venta a empleados (#1727).
 *
 * Decisiones del dueño:
 * - 28/11: lo que compra un empleado ES venta, así que los reportes la cuentan por defecto.
 * - 02/12: el filtro separa la venta interna de la externa. Venta a empleados es toda boleta a un
 *   cliente vinculado a una ficha de empleado (`empleados.cliente_id`, también de baja), se haya pagado
 *   como se haya pagado. «Sacarla» quita la boleta ENTERA: su venta, su pedido y sus notas de crédito.
 *   En el gerencial bajan también el CMV y el margen, y cierran entre sí.
 * - La comisión y las metas no cambian: el filtro sólo separa la venta en los reportes.
 *
 * Qué boletas son lo decide el server (`_es_venta_a_empleado`, por la fecha de la boleta: migs NNN_a y NNN_b_ola3_venta_empleados):
 * - «Por Preventista» y el gerencial traen lo de empleados aparte y lo resta este módulo.
 * - «Por Cliente» y «Por Zona» lo piden al server (`p_sin_empleados`), porque se reparte por cliente,
 *   zona y mes.
 */
import { redondear } from './calculations'

export type FiltroEmpleados = 'incluir' | 'sacar'

/** Por defecto la venta a empleados se cuenta (decisión del dueño 28/11). */
export const FILTRO_EMPLEADOS_DEFAULT: FiltroEmpleados = 'incluir'

export const FILTROS_EMPLEADOS: { id: FiltroEmpleados; label: string }[] = [
  { id: 'incluir', label: 'Incluirla' },
  { id: 'sacar', label: 'Sacarla' },
]

/** El texto que acompaña al filtro, igual en todos los reportes. */
export const AYUDA_FILTRO_EMPLEADOS =
  'Venta a empleados = lo vendido a un cliente que es la ficha de un empleado, se haya pagado como se haya pagado. Es venta; sacarla muestra sólo la venta a clientes de afuera. La comisión no cambia.'

/**
 * Lo que dice la línea «Venta a empleados» del avance de metas y de Rendimiento: sale de la
 * configuración de la sucursal (`politicas_comerciales.venta_empleados_cuenta_metas`, decisión del
 * dueño 02/12). Lo pagado con adelanto de sueldo nunca cuenta para las metas. `null` es la Red con
 * sucursales configuradas distinto (M4 de la revisión): no se elige una.
 */
export function textoVentaEmpleadosMetas(cuentaMetas: boolean | null | undefined): string {
  if (cuentaMetas === null) return 'según la configuración de cada sucursal'
  return cuentaMetas ? 'cuenta para metas, salvo lo pagado con adelanto' : 'no cuenta para metas'
}

export function sacaEmpleados(filtro: FiltroEmpleados | null | undefined): boolean {
  return filtro === 'sacar'
}

/** Lee el filtro de un texto (la URL, un select): cualquier otra cosa es el default. */
export function filtroEmpleadosDe(valor: string | null | undefined): FiltroEmpleados {
  return valor === 'sacar' ? 'sacar' : FILTRO_EMPLEADOS_DEFAULT
}

const n = (x: number | null | undefined): number => Number(x) || 0

export interface FilaPreventistaConEmpleados {
  totalVentas: number
  cantidadPedidos: number
  /** Falta en una respuesta de antes de #1727: 0. */
  ventasEmpleados?: number | null
  pedidosEmpleados?: number | null
}

/**
 * Las filas de «Por Preventista» según el filtro. Sacándola, quien sólo le vendió a empleados no
 * aparece. Pagado y Pendiente no cambian: son lo que hay que cobrar, de toda la venta.
 */
export function filasPreventistasSegunEmpleados<T extends FilaPreventistaConEmpleados>(
  filas: T[],
  filtro: FiltroEmpleados,
): T[] {
  if (!sacaEmpleados(filtro)) return filas
  return filas
    .map((f) => ({
      ...f,
      totalVentas: redondear(f.totalVentas - n(f.ventasEmpleados)),
      cantidadPedidos: f.cantidadPedidos - n(f.pedidosEmpleados),
    }))
    .filter((f) => f.totalVentas !== 0 || f.cantidadPedidos !== 0)
    .sort((a, b) => b.totalVentas - a.totalVentas)
}

export interface VendedorGerencialConEmpleados {
  venta: number
  pedidos: number
  margen_comercial: number
  bonif: number
  venta_real?: number
  margen_real?: number
  venta_sin_costo?: number
  venta_empleados?: number | null
  pedidos_empleados?: number | null
  margen_comercial_empleados?: number | null
  margen_real_empleados?: number | null
  venta_real_empleados?: number | null
  bonif_empleados?: number | null
  venta_sin_costo_empleados?: number | null
}

/**
 * Los vendedores del gerencial según el filtro: sacándola, bajan juntos la venta, los pedidos, el
 * margen (y con él el CMV), la bonificación y la venta sin costo, así que siguen cerrando entre sí.
 * Ejemplo del dueño: $ 110.000 de venta con $ 10.000 a un empleado y $ 30.000 de margen, $ 2.000 de esa
 * venta: quedan $ 100.000 y $ 28.000. Devuelve una fila por vendedor, en el mismo orden (la comisión
 * de cada uno sigue saliendo de la fila de siempre): quien sólo le vendió a empleados queda en 0.
 */
export function vendedoresGerencialSegunEmpleados<T extends VendedorGerencialConEmpleados>(
  filas: T[],
  filtro: FiltroEmpleados,
): T[] {
  if (!sacaEmpleados(filtro)) return filas
  return filas
    .map((f) => ({
      ...f,
      venta: redondear(f.venta - n(f.venta_empleados)),
      pedidos: f.pedidos - n(f.pedidos_empleados),
      margen_comercial: redondear(f.margen_comercial - n(f.margen_comercial_empleados)),
      bonif: redondear(f.bonif - n(f.bonif_empleados)),
      ...(f.venta_real != null ? { venta_real: redondear(f.venta_real - n(f.venta_real_empleados)) } : {}),
      ...(f.margen_real != null ? { margen_real: redondear(f.margen_real - n(f.margen_real_empleados)) } : {}),
      ...(f.venta_sin_costo != null ? { venta_sin_costo: redondear(f.venta_sin_costo - n(f.venta_sin_costo_empleados)) } : {}),
    }))
}
