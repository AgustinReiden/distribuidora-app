/**
 * TanStack Query hooks para Métricas del Dashboard
 * Calcula métricas de ventas, productos y clientes con cache optimizado
 */
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { useSucursal } from '../../contexts/SucursalContext'
import { fechaLocalISO } from '../../utils/formatters'
import {
  addDiasISO,
  agregarMetricasPeriodo,
  resumenPeriodoAnterior,
  serieVentas7Dias,
  ventanaAnterior,
  ventanaPeriodoDashboard,
  type PedidoMetricaRow,
} from '../../utils/metricasDashboard'
import {
  NOTAS_VENTA_DEL_PERIODO_SELECT,
  RPC_NOTAS_DEL_VENDEDOR,
  notaDelVendedorComoMetrica,
  notasDelVendedor,
  notasEnVentana,
  type NotaCreditoVentaMetricaRow,
  type NotaDelVendedorRow,
} from '../../utils/notasCreditoVentaMetrica'
import { contarRechazosTotales, type PedidoCanceladoRow } from '../../utils/tasaEntrega'
import type {
  DashboardMetricasExtended,
  ReportePreventista,
  PedidoDB
} from '../../types'
import { traerTodo } from '../../utils/paginacion'
import { PRODUCTO_COLUMNAS } from '../../lib/productoColumnas'
import { PEDIDO_ITEM_COLUMNAS } from '../../lib/pedidoItemColumnas'

/**
 * Filtro "no es un vale blanco". Un VB (tipo_factura = 'VB') es consumo interno a costo:
 * no es venta, no entra en los KPIs, en el ticket ni en los rankings del Dashboard (N11).
 * `tipo_factura` es nullable (default 'ZZ'), así que el `neq` pelado descartaría los NULL:
 * el `or` los conserva. Mismo criterio que construirFiltrosPedidos.
 */
const SIN_VALE_BLANCO = 'tipo_factura.is.null,tipo_factura.neq.VB'

/**
 * Filtro "no es un canje": `canal <> 'cambio'`, la definición de venta de la mig 241.
 * Un canje es la comanda de un cambio de mercadería (total 0 por CAMBIO-01) y no cuenta
 * en ningún contador del Dashboard (#1059). `pedidos.canal` es NOT NULL (default 'app',
 * dominio app|cambio|bot), así que el `neq` pelado alcanza: no hace falta el `or` de arriba.
 */
const CANAL_CANJE = 'cambio'

// Query keys
export const metricasKeys = {
  all: (sucursalId: number | null) => ['metricas', sucursalId] as const,
  dashboard: (
    sucursalId: number | null,
    periodo: string,
    usuarioId?: string | null,
    fechaDesde?: string | null,
    fechaHasta?: string | null
  ) =>
    [...metricasKeys.all(sucursalId), 'dashboard', periodo, usuarioId, fechaDesde, fechaHasta] as const,
  reportePreventistas: (sucursalId: number | null, fechaDesde?: string | null, fechaHasta?: string | null) =>
    [...metricasKeys.all(sucursalId), 'reporte-preventistas', fechaDesde, fechaHasta] as const,
}

type FiltroPeriodo = 'hoy' | 'semana' | 'mes' | 'anio' | 'historico' | 'personalizado'

interface MetricasParams {
  periodo: FiltroPeriodo | string
  fechaDesde?: string | null
  fechaHasta?: string | null
  usuarioId?: string | null
}

// Fetch functions
async function calcularMetricas(params: MetricasParams): Promise<DashboardMetricasExtended> {
  const { periodo, fechaDesde, fechaHasta, usuarioId } = params

  const hoyISO = fechaLocalISO()
  // Primer día de los 7 del gráfico (hoy incluido).
  const serieDesde = addDiasISO(hoyISO, -6)
  // Ventana [desde, hasta] sobre `dia_venta` (#1891): lo entregado, el día en que se entregó; lo que
  // falta entregar, la fecha del pedido. Lo calcula la base (columna computada `dia_venta(pedidos)`), con la
  // misma regla que los reportes: no se copia acá, y `*` no la trae, hay que pedirla.
  const ventana = ventanaPeriodoDashboard(periodo, hoyISO, fechaDesde, fechaHasta)

  // -- Query principal del período (para 'historico' baja todo: intencional) --
  // Paginado: un mes típico ya son ~1.064 pedidos, así que sin esto los KPIs
  // del dashboard se calculaban sobre un subconjunto arbitrario. El desempate
  // por `id` hace falta para que la paginación sea estable: `created_at` solo
  // no es único.
  const principalPromise = traerTodo<PedidoMetricaRow>(
    () => {
      let query = supabase
        .from('pedidos')
        .select(`*, dia_venta, cliente:clientes(*), items:pedido_items(${PEDIDO_ITEM_COLUMNAS}, producto:productos(${PRODUCTO_COLUMNAS}))`)
        .neq('estado', 'cancelado')
        .neq('canal', CANAL_CANJE)
        .or(SIN_VALE_BLANCO)
      if (usuarioId) query = query.eq('usuario_id', usuarioId)
      if (ventana.desde) query = query.gte('dia_venta', ventana.desde)
      if (ventana.hasta) query = query.lte('dia_venta', ventana.hasta)
      return query.order('created_at', { ascending: false }).order('id')
    },
    { etiqueta: 'pedidos del dashboard' },
  )

  // -- La tasa de entrega (#1197): de los pedidos TOMADOS en el período, cuántos se entregaron y cuántos
  //    se rechazaron. Va entera por la fecha del pedido, como Rechazos: un rechazo no tiene entrega, y con
  //    los entregados por su día de entrega (#1891) la cuenta mezclaba pedidos distintos. Mismo universo
  //    que la principal (sin canjes ni VB, mismo vendedor).
  const desenlacePromise = traerTodo<PedidoCanceladoRow>(
    () => {
      let query = supabase
        .from('pedidos')
        .select('estado, canal, motivo_cancelacion_tipo')
        .in('estado', ['cancelado', 'entregado'])
        .neq('canal', CANAL_CANJE)
        .or(SIN_VALE_BLANCO)
      if (usuarioId) query = query.eq('usuario_id', usuarioId)
      if (ventana.desde) query = query.gte('fecha', ventana.desde)
      if (ventana.hasta) query = query.lte('fecha', ventana.hasta)
      return query.order('id')
    },
    { etiqueta: 'desenlace de los pedidos del dashboard' },
  )

  // -- Período anterior de igual duración terminando el día antes (misma
  //    convención que el comparativo del RPC reporte_gerencial). Sin `desde`
  //    (historico) no hay comparación posible.
  const prev = ventana.desde ? ventanaAnterior(ventana.desde, ventana.hasta ?? hoyISO) : null
  //
  //    Paginado por lo mismo que la query principal: el período anterior tiene
  //    la misma duración que el elegido, así que un mes son ~1.064 pedidos y ya
  //    pasaba el tope. La comparación "vs período anterior" salía calculada
  //    sobre 1.000 pedidos contra el total real del período actual: dos
  //    universos de distinto tamaño, o sea una variación inventada.
  const anteriorPromise = (async () => {
    if (!prev) return null
    return traerTodo<{ total: number | null; cargo_envio: number | null; estado: string; canal: string | null }>(
      () => {
        let query = supabase
          .from('pedidos')
          .select('total, cargo_envio, estado, canal')
          .neq('estado', 'cancelado')
          .neq('canal', CANAL_CANJE)
          .or(SIN_VALE_BLANCO)
          .gte('dia_venta', prev.desde)
          .lte('dia_venta', prev.hasta)
        if (usuarioId) query = query.eq('usuario_id', usuarioId)
        return query.order('id')
      },
      { etiqueta: 'pedidos del período anterior' },
    )
  })()

  // -- Últimos 7 días para el gráfico, SIEMPRE (ventana propia, independiente
  //    del período elegido). Mantiene "no cancelados": con entregado-only los
  //    días recientes se verían vacíos hasta cerrar el reparto.
  //    Paginado aunque hoy 7 días sean ~213 pedidos: es la misma consulta con
  //    otra ventana, y lo que la salva es el volumen, no el código.
  const seriePromise = traerTodo<{ total: number | null; cargo_envio: number | null; dia_venta: string | null; canal: string | null }>(
    () => {
      let query = supabase
        .from('pedidos')
        .select('total, cargo_envio, dia_venta, canal')
        .neq('estado', 'cancelado')
        .neq('canal', CANAL_CANJE)
        .or(SIN_VALE_BLANCO)
        .gte('dia_venta', serieDesde)
        .lte('dia_venta', hoyISO)
      if (usuarioId) query = query.eq('usuario_id', usuarioId)
      return query.order('id')
    },
    { etiqueta: 'pedidos del gráfico' },
  )

  // -- Notas de crédito de venta vigentes (REP-1, tanda 6): la venta del Dashboard es neta de
  //    ellas, como la de los reportes. Una sola consulta para las tres ventanas (período,
  //    período anterior y los 7 días del gráfico): desde la más vieja, sin tope arriba (la
  //    nota va en el día de venta de su boleta: se filtra por la boleta embebida). Son
  //    pocas, y se recortan por ventana acá. La RLS las deja ver a admin y encargado; para un
  //    preventista vuelve vacía (sin error), y las suyas llegan por la RPC de abajo.
  const notasDesde = ventana.desde ? [ventana.desde, prev?.desde ?? ventana.desde, serieDesde].sort()[0] : null
  const notasPromise = traerTodo<NotaCreditoVentaMetricaRow>(
    () => {
      let query = supabase
        .from('notas_credito_venta')
        .select(NOTAS_VENTA_DEL_PERIODO_SELECT)
        .eq('anulada', false)
      if (notasDesde) query = query.gte('pedido.dia_venta', notasDesde)
      // El tipo inferido del embed es un arreglo; PostgREST devuelve la boleta como objeto (FK a uno).
      return query.order('id') as never
    },
    { etiqueta: 'notas de crédito del dashboard' },
  )

  // -- El Dashboard de un preventista (`usuarioId`) es neto de las notas de SUS boletas (tanda 6
  //    bis; decisión del dueño del 24/11: «que vea $ 700, neto»). La RLS no le deja leerlas por
  //    REST: la RPC le da el día de venta, el cliente y el total de cada una, desde la misma fecha. A
  //    admin y encargado la RPC no les da nada (las leen arriba), así que no se repite ninguna.
  const notasDelVendedorPromise = (async () => {
    if (!usuarioId) return [] as NotaCreditoVentaMetricaRow[]
    const filas = await traerTodo<NotaDelVendedorRow>(
      () => supabase.rpc(RPC_NOTAS_DEL_VENDEDOR, { p_desde: notasDesde, p_hasta: null, p_cliente_id: null }),
      { etiqueta: 'notas de crédito del vendedor' },
    )
    return filas.map(n => notaDelVendedorComoMetrica(n, usuarioId))
  })()

  const [pedidos, pedidosAnterior, filasSerie, desenlace, notasRest, notasPropias] = await Promise.all([
    principalPromise,
    anteriorPromise,
    seriePromise,
    desenlacePromise,
    notasPromise,
    notasDelVendedorPromise,
  ])
  const notas = [...notasRest, ...notasPropias]

  // El filtro por vendedor del Dashboard (el preventista ve lo suyo) es el de la boleta de la nota.
  const notasVisibles = usuarioId ? notasDelVendedor(notas, usuarioId) : notas
  const notasPeriodo = notasEnVentana(notasVisibles, ventana.desde, ventana.hasta)
  const notasAnterior = prev ? notasEnVentana(notasVisibles, prev.desde, prev.hasta) : []
  const notasSerie = notasEnVentana(notasVisibles, serieDesde, hoyISO)

  const resumenAnterior = pedidosAnterior ? resumenPeriodoAnterior(pedidosAnterior, notasAnterior) : null

  return {
    ...agregarMetricasPeriodo(pedidos, notasPeriodo),
    pedidosRechazados: contarRechazosTotales(desenlace),
    tomadosEntregados: desenlace.filter(p => p.estado === 'entregado').length,
    ventasPeriodoAnterior: resumenAnterior ? resumenAnterior.ventas : null,
    pedidosPeriodoAnterior: resumenAnterior ? resumenAnterior.pedidos : null,
    ventasPorDia: serieVentas7Dias(filasSerie, hoyISO, notasSerie),
  }
}

/**
 * Ventas por vendedor. La agregación la hace la base (mig 208): devuelve una
 * fila por vendedor en vez de traer todos los pedidos del período con sus
 * items para sumarlos acá.
 *
 * OJO, cambia dos números respecto de la versión que corría en el navegador:
 * "Pagado" y "Pendiente" ahora salen de `monto_pagado` y no de baldes por
 * `estado_pago`. La versión vieja usaba el total ENTERO del pedido según su
 * estado, así que ignoraba los pagos parciales y dejaba afuera de los dos
 * baldes a los pedidos en cualquier otro estado. En agosto eso eran $250.050
 * que no aparecían en ninguna columna: pagado + pendiente no daba las ventas.
 *
 * OJO (REP-5): igual NO cierran contra "Total ventas". `totalVentas` es de
 * productos (sin el envío) y `totalPagado` / `totalPendiente` son plata a
 * cobrar (con el envío, que vive dentro de `pedidos.total`): su suma puede dar
 * más que las ventas. La pantalla y el Excel lo avisan.
 */
async function calcularReportePreventistas(
  sucursalId: number,
  fechaDesde?: string | null,
  fechaHasta?: string | null
): Promise<ReportePreventista[]> {
  const { data, error } = await supabase.rpc('reporte_ventas_por_preventista', {
    p_desde: fechaDesde ?? null,
    p_hasta: fechaHasta ?? null,
    // La sucursal activa, no null: en este RPC null es "toda la red" (#1052).
    p_sucursal_id: sucursalId,
  })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el reporte de preventistas. Revisá tu conexión e intentá de nuevo.')
  return (data ?? []) as ReportePreventista[]
}

// Hooks

/**
 * Hook para obtener métricas del dashboard
 */
export function useMetricasQuery(
  periodo: FiltroPeriodo | string = 'mes',
  usuarioId?: string | null,
  fechaDesde?: string | null,
  fechaHasta?: string | null,
  enabled = true
) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: metricasKeys.dashboard(currentSucursalId, periodo, usuarioId, fechaDesde, fechaHasta),
    queryFn: () => calcularMetricas({ periodo, fechaDesde, fechaHasta, usuarioId }),
    staleTime: 2 * 60 * 1000, // 2 minutos - métricas cambian frecuentemente
    gcTime: 10 * 60 * 1000,
    // La sucursal la acota la RLS por el header X-Sucursal-ID; sin sucursal
    // resuelta el header no va y el server cae a la `es_default`, que puede no
    // ser la activa (#1061).
    enabled: enabled && currentSucursalId != null,
  })
}

/**
 * Hook para obtener reporte de preventistas
 */
export function useReportePreventistasQuery(
  fechaDesde?: string | null,
  fechaHasta?: string | null,
  enabled = true
) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: metricasKeys.reportePreventistas(currentSucursalId, fechaDesde, fechaHasta),
    queryFn: () => calcularReportePreventistas(currentSucursalId as number, fechaDesde, fechaHasta),
    // Sin sucursal resuelta no se consulta: mandar null sería pedir la red.
    enabled: enabled && currentSucursalId != null,
    staleTime: 5 * 60 * 1000,
  })
}

/**
 * Hook para invalidar métricas manualmente
 */
export function useInvalidateMetricas() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return () => {
    queryClient.invalidateQueries({ queryKey: metricasKeys.all(currentSucursalId) })
  }
}
