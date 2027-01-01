/**
 * Helpers puros para las métricas del Dashboard.
 *
 * Separados de useMetricasQuery para poder testearlos sin TanStack Query.
 * Todas las fechas son strings 'YYYY-MM-DD' en huso Argentina (fechaLocalISO).
 * OJO: nunca construir `new Date('YYYY-MM-DD')` — parsea a medianoche UTC y
 * en UTC-3 cae en el día anterior (así se perdía el último día del rango
 * personalizado). Acá las fechas se arman siempre por partes.
 */
import type {
  ClienteActivo,
  PedidosPorEstado,
  ProductoVendido,
  VentaPorDia,
} from '../types'
import { esPedidoDeBaja } from './pedidoDeBaja'
import { ventaDePedido } from './montoMinimo'
import { diaDeNota, montoDeNota, notasQueRestan, totalNotasQueRestan, type NotaCreditoVentaMetricaRow } from './notasCreditoVentaMetrica'

export interface VentanaPeriodo {
  desde: string | null
  hasta: string | null
}

/** Suma (o resta) días a una fecha 'YYYY-MM-DD' con aritmética de calendario. */
export function addDiasISO(fechaISO: string, dias: number): string {
  const [y, m, d] = fechaISO.split('-').map(Number)
  const fecha = new Date(y, m - 1, d + dias)
  const mm = String(fecha.getMonth() + 1).padStart(2, '0')
  const dd = String(fecha.getDate()).padStart(2, '0')
  return `${fecha.getFullYear()}-${mm}-${dd}`
}

/** Días entre dos fechas ISO (hasta − desde), sin efectos de huso/DST. */
export function diffDiasISO(desdeISO: string, hastaISO: string): number {
  const [y1, m1, d1] = desdeISO.split('-').map(Number)
  const [y2, m2, d2] = hastaISO.split('-').map(Number)
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000)
}

/**
 * Ventana [desde, hasta] inclusive del período elegido, para filtrar por
 * `dia_venta` en el server (la entrega; sin entregar, la fecha del pedido). hasta=null ⇒ sin tope superior (los períodos
 * relativos llegan hasta hoy e incluyen pedidos re-fechados a futuro dentro
 * del mes/año, como siempre). Solo 'hoy' y 'personalizado' acotan arriba.
 */
export function ventanaPeriodoDashboard(
  periodo: string,
  hoyISO: string,
  fechaDesde?: string | null,
  fechaHasta?: string | null,
): VentanaPeriodo {
  switch (periodo) {
    case 'hoy':
      return { desde: hoyISO, hasta: hoyISO }
    case 'semana':
      // #1472 (FRT-F-2): 7 días contando hoy, como el gráfico de la misma
      // pantalla. Con -7 eran 8, y la ventana anterior (que sale de ésta) también.
      return { desde: addDiasISO(hoyISO, -6), hasta: null }
    case 'mes':
      return { desde: `${hoyISO.slice(0, 7)}-01`, hasta: null }
    case 'anio':
      return { desde: `${hoyISO.slice(0, 4)}-01-01`, hasta: null }
    case 'personalizado':
      return { desde: fechaDesde || null, hasta: fechaHasta || null }
    case 'historico':
    default:
      return { desde: null, hasta: null }
  }
}

/**
 * Ventana anterior de igual duración que termina el día antes de `desde`
 * (misma convención que el comparativo del RPC reporte_gerencial).
 */
export function ventanaAnterior(desde: string, hasta: string): { desde: string; hasta: string } {
  const prevHasta = addDiasISO(desde, -1)
  const duracion = diffDiasISO(desde, hasta)
  return { desde: addDiasISO(prevHasta, -duracion), hasta: prevHasta }
}

export interface PedidoMetricaRow {
  cliente_id: string
  estado: string
  /** 'cambio' = comanda de un canje (total 0): nunca es venta ni venta en curso. */
  canal?: string | null
  total: number | null
  /** Envío cobrado: no es venta de productos (ventaDePedido). */
  cargo_envio?: number | null
  cliente?: { nombre_fantasia?: string } | null
  items?: Array<{
    producto_id: string
    cantidad: number
    es_bonificacion?: boolean | null
    producto?: { nombre?: string } | null
  }>
}

export interface MetricasPeriodo {
  ventasPeriodo: number
  ventasEnCurso: number
  pedidosPeriodo: number
  pedidosEntregados: number
  pedidosEnCurso: number
  pedidosPorEstado: PedidosPorEstado
  productosMasVendidos: ProductoVendido[]
  clientesMasActivos: ClienteActivo[]
}

/**
 * Un canje es la comanda de un cambio de mercadería (canal 'cambio', total 0 por
 * CAMBIO-01): no es venta. Definición de venta de la mig 241: `canal <> 'cambio'`.
 * `canal` es nullable en el tipo de la fila, así que un null NO es canje.
 */
const esCanje = (p: { canal?: string | null }): boolean => p.canal === 'cambio'

/** Venta de productos de un pedido: el total sin el cargo de envío. */
const ventaDe = (p: { total: number | null; cargo_envio?: number | null }): number =>
  ventaDePedido({ total: p.total || 0, cargo_envio: p.cargo_envio })

/**
 * Agregación del dataset del período. Venta = SOLO entregados (convención de
 * negocio: igual que reporte_gerencial y el bot); pendiente+asignado se expone
 * aparte como "en curso". Top productos/clientes siguen contando toda la
 * actividad no cancelada del período.
 *
 * Los canjes (canal 'cambio') no cuentan en NINGÚN contador: ni pedidosPorEstado,
 * ni pedidosPeriodo/Entregados/EnCurso, ni ventas, ni los tops de clientes y
 * productos (mig 241, decisión del dueño en #1059: "sin canjes en todo").
 * Eso incluye las unidades del canje en el top de productos.
 *
 * La venta es NETA de notas de crédito de venta (REP-1, tanda 6): `notas` son las del período
 * (y del vendedor, si el Dashboard filtra por uno); cada una le resta su plata a `ventasPeriodo`
 * y al cliente de la nota. No resta pedidos ni clientes. Sin `notas`, da lo de siempre.
 */
export function agregarMetricasPeriodo(
  pedidos: PedidoMetricaRow[],
  notas: readonly NotaCreditoVentaMetricaRow[] = [],
): MetricasPeriodo {
  // La query ya excluye los cancelados y los canjes
  // server-side; los filtros quedan como defensa.
  const activos = pedidos.filter(p => !esPedidoDeBaja(p.estado) && !esCanje(p))

  let ventasPeriodo = 0
  let ventasEnCurso = 0
  let pedidosEntregados = 0
  let pedidosEnCurso = 0
  const pedidosPorEstado: PedidosPorEstado = { pendiente: 0, asignado: 0, entregado: 0 }
  const productosVendidos: Record<string, ProductoVendido> = {}
  const clientesActivos: Record<string, ClienteActivo> = {}

  for (const p of activos) {
    const total = ventaDe(p)
    if (p.estado === 'entregado') {
      ventasPeriodo += total
      pedidosEntregados += 1
      pedidosPorEstado.entregado += 1
    } else {
      // Todo lo no entregado (ni cancelado) es venta en curso: pendiente,
      // asignado y también en_preparacion (raro pero el flujo puede setearlo);
      // en las cards, en_preparacion se agrupa con pendientes (pre-reparto).
      // Los canjes ya quedaron afuera de `activos` (#1012, #1059): lo en curso
      // y pedidosPorEstado cuentan sólo ventas.
      ventasEnCurso += total
      pedidosEnCurso += 1
      if (p.estado === 'asignado') pedidosPorEstado.asignado += 1
      else pedidosPorEstado.pendiente += 1
    }

    p.items?.forEach(i => {
      // Los regalos de promoción NO son venta, y además vienen en otra unidad:
      // las líneas de venta cuentan fardos y las de regalo de una promo
      // Fracción cuentan botellas. Sumarlas daba números sin sentido — un
      // Lima Limón con 3 fardos vendidos figuraba con "99 vendidas" porque se
      // le sumaban 96 botellas regaladas.
      if (i.es_bonificacion) return
      const id = i.producto_id
      if (!productosVendidos[id]) {
        productosVendidos[id] = { id, nombre: i.producto?.nombre || 'N/A', cantidad: 0 }
      }
      productosVendidos[id].cantidad += i.cantidad
    })

    const clienteId = p.cliente_id
    if (!clientesActivos[clienteId]) {
      clientesActivos[clienteId] = {
        id: clienteId,
        nombre: p.cliente?.nombre_fantasia || 'N/A',
        total: 0,
        pedidos: 0,
      }
    }
    clientesActivos[clienteId].total += total
    clientesActivos[clienteId].pedidos += 1
  }

  // Las notas se restan antes de ordenar: el ranking de clientes sale de lo neto.
  const restan = notasQueRestan(notas)
  for (const n of restan) {
    const cliente = clientesActivos[String(n.cliente_id)]
    if (cliente) cliente.total -= montoDeNota(n)
  }

  return {
    ventasPeriodo: ventasPeriodo - totalNotasQueRestan(restan),
    ventasEnCurso,
    pedidosPeriodo: activos.length,
    pedidosEntregados,
    pedidosEnCurso,
    pedidosPorEstado,
    productosMasVendidos: Object.values(productosVendidos)
      .sort((a, b) => b.cantidad - a.cantidad)
      .slice(0, 5),
    clientesMasActivos: Object.values(clientesActivos)
      .sort((a, b) => b.total - a.total)
      .slice(0, 5),
  }
}

/**
 * Resumen del período anterior para la comparación "vs período anterior":
 * ventas = suma de entregados, pedidos = cantidad no cancelada. Sin canjes
 * (mig 241, #1059), igual que el período actual: la comparación tiene que ser
 * entre universos iguales. La query ya excluye cancelados; no se refiltran acá
 * porque `estado` sólo hace falta para separar los entregados. Neto de las notas de crédito
 * de venta del período anterior, como el actual (REP-1): la comparación es entre universos iguales.
 */
export function resumenPeriodoAnterior(
  rows: Array<{ total: number | null; cargo_envio?: number | null; estado: string; canal?: string | null }>,
  notas: readonly NotaCreditoVentaMetricaRow[] = [],
): { ventas: number; pedidos: number } {
  const ventas = rows.filter(p => !esCanje(p))
  return {
    ventas: ventas.filter(p => p.estado === 'entregado').reduce((s, p) => s + ventaDe(p), 0) - totalNotasQueRestan(notas),
    pedidos: ventas.length,
  }
}

/**
 * Serie fija de los últimos 7 días calendario terminando en hoyISO, con los
 * días sin ventas en 0. Lo entregado va en el día de la entrega y lo que falta, en el del pedido. Independiente del período elegido en el filtro.
 * Los canjes (canal 'cambio') no cuentan como pedidos del día (mig 241, #1059).
 * Cada día resta las notas de crédito de venta imputadas a él (REP-1): sólo plata, no pedidos.
 */
export function serieVentas7Dias(
  rows: Array<{ dia_venta?: string | null; total: number | null; cargo_envio?: number | null; canal?: string | null }>,
  hoyISO: string,
  notas: readonly NotaCreditoVentaMetricaRow[] = [],
): VentaPorDia[] {
  const porFecha = new Map<string, { ventas: number; pedidos: number }>()
  for (const r of rows) {
    if (!r.dia_venta || esCanje(r)) continue
    const acc = porFecha.get(r.dia_venta) ?? { ventas: 0, pedidos: 0 }
    acc.ventas += ventaDe(r)
    acc.pedidos += 1
    porFecha.set(r.dia_venta, acc)
  }
  for (const n of notasQueRestan(notas)) {
    const dia = diaDeNota(n)
    if (!dia) continue
    const acc = porFecha.get(dia) ?? { ventas: 0, pedidos: 0 }
    acc.ventas -= montoDeNota(n)
    porFecha.set(dia, acc)
  }

  const serie: VentaPorDia[] = []
  for (let i = 6; i >= 0; i--) {
    const fechaISO = addDiasISO(hoyISO, -i)
    const [y, m, d] = fechaISO.split('-').map(Number)
    const acc = porFecha.get(fechaISO)
    serie.push({
      dia: new Date(y, m - 1, d).toLocaleDateString('es-AR', { weekday: 'short' }),
      ventas: acc?.ventas ?? 0,
      pedidos: acc?.pedidos ?? 0,
    })
  }
  return serie
}
