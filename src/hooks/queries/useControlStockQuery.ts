/**
 * TanStack Query hooks para Control de Stock (planilla → ajustes).
 *
 * - Sesiones: cabecera de cada carga de planilla (control_stock_sesiones).
 * - Detalle: filas de stock_historico con origen='control_stock' de una sesión.
 * - Planilla: RPC planilla_control_stock (admin y encargado): lo que hay ahora.
 * - Aplicar: RPC aplicar_control_stock (solo admin; revalida es_admin() en DB).
 * - Carga previa: la sesión que ya aplicó una planilla, si la hay (#1295).
 */
import { useCallback } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { useSucursal } from '../../contexts/SucursalContext'
import { productosKeys } from './useProductosQuery'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import type { PlanillaControlStock } from '../../utils/controlStockDeposito'

/**
 * Un renglón contado de la planilla. La RPC aplica `stock_real − tiene_que_haber`
 * sobre el stock de ahora (#1254), y no lo aplica si lo que tiene que haber cambió
 * desde la descarga: sin `tiene_que_haber` rechaza toda la planilla.
 */
export interface AjusteControlStock {
  producto_id: string
  stock_real: number
  stock_planilla: number
  tiene_que_haber: number
}

/**
 * Una planilla cargada. `planillaId` es el "ID de planilla" de la descarga: la
 * RPC no aplica dos veces el mismo (#1295) y sin él no aplica nada.
 */
export interface AplicarControlStockInput {
  planillaId: string
  ajustes: AjusteControlStock[]
  /** Lo que se contestó al bajarla: con `false`, lo de los camiones de hoy se contó. */
  camionesSalieron: boolean
}

/** La sesión que ya aplicó una planilla. */
export interface CargaPreviaPlanilla {
  id: number
  fecha: string
  total_items: number
}

export interface AplicarControlStockResult {
  sesion_id: number
  total_items: number
  total_altas: number
  total_bajas: number
  /** La plata que falta y la que sobra, al costo de hoy. Faltan con un servidor anterior. */
  faltante_costo?: number
  sobrante_costo?: number
  /** Productos con diferencia y sin costo cargado: no entran en la plata. */
  sin_costo?: number
  /** Ajustes aplicados sobre un stock que se movió desde la descarga. */
  movidos_desde_descarga: number
  aplicados: Array<{
    producto_id: number
    stock_planilla: number
    stock_contado: number
    stock_anterior: number
    stock_nuevo: number
    diferencia: number
    movido_desde_descarga: boolean
  }>
  no_encontrados: Array<{ producto_id: number }>
  /**
   * Conteos que no se aplicaron: falta más que el stock libre (`quedaria_negativo`), o
   * entró o salió mercadería desde la descarga (`se_movio`).
   */
  rechazados: Array<{
    producto_id: number
    stock_planilla: number
    stock_contado: number
    stock_actual: number
    motivo: 'quedaria_negativo' | 'se_movio'
  }>
}

export interface ControlStockSesion {
  id: number
  fecha: string
  usuario_id: string | null
  total_items: number
  total_altas: number
  total_bajas: number
  observaciones: string | null
  usuario?: { nombre: string } | null
}

/** La plata de una sesión. La que no viene es de antes de que se guardara. */
export interface ControlStockValor {
  sesion_id: number
  faltante: number
  sobrante: number
  sin_costo: number
}

export interface ControlStockDetalle {
  id: number
  producto_id: number
  stock_anterior: number
  stock_nuevo: number
  diferencia: number | null
  created_at: string
}

const controlStockKeys = {
  all: (sucursalId: number | null) => ['control_stock', sucursalId] as const,
  sesiones: (sucursalId: number | null, limite: number) => [...controlStockKeys.all(sucursalId), 'sesiones', limite] as const,
  valores: (sucursalId: number | null, sesionIds: number[]) => [...controlStockKeys.all(sucursalId), 'valores', sesionIds] as const,
  detalle: (sucursalId: number | null, sesionId: number) => [...controlStockKeys.all(sucursalId), 'detalle', sesionId] as const,
  planilla: (sucursalId: number | null, planillaId: string) => [...controlStockKeys.all(sucursalId), 'planilla', planillaId] as const,
}

/** Cuántas sesiones trae el historial de una vez; «Ver más antiguas» suma otro tanto. */
export const SESIONES_POR_PAGINA = 100

async function fetchSesiones(limite: number): Promise<ControlStockSesion[]> {
  const { data, error } = await supabase
    .from('control_stock_sesiones')
    .select('id, fecha, usuario_id, total_items, total_altas, total_bajas, observaciones, usuario:perfiles(nombre)')
    .order('fecha', { ascending: false })
    .limit(limite)
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar las sesiones de control de stock. Revisá la señal e intentá de nuevo.')
  return (data as unknown as ControlStockSesion[]) || []
}

async function fetchDetalle(sesionId: number): Promise<ControlStockDetalle[]> {
  const { data, error } = await supabase
    .from('stock_historico')
    .select('id, producto_id, stock_anterior, stock_nuevo, diferencia, created_at')
    .eq('origen', 'control_stock')
    .eq('referencia_id', sesionId)
    .order('id', { ascending: true })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el detalle de la sesión. Revisá la señal e intentá de nuevo.')
  return (data as ControlStockDetalle[]) || []
}

async function fetchCargaPrevia(planillaId: string): Promise<CargaPreviaPlanilla | null> {
  const { data, error } = await supabase
    .from('control_stock_sesiones')
    .select('id, fecha, total_items')
    .eq('planilla_id', planillaId)
    .maybeSingle()
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo ver si la planilla ya se cargó.')
  return (data as CargaPreviaPlanilla | null) ?? null
}

/**
 * Lo que hay ahora en la sucursal activa, para armar la planilla y para saber qué se
 * movió al subirla. Va derecho al servidor, sin caché: una planilla con números viejos
 * inventa diferencias, y sin señal tiene que fallar (`fetchQuery` se queda esperando).
 */
export async function leerPlanillaControlStock(): Promise<PlanillaControlStock> {
  const { data, error } = await supabase.rpc('planilla_control_stock')
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se leyó el stock de ahora. Revisá la señal e intentá de nuevo.')
  return data as PlanillaControlStock
}

/**
 * Las sesiones más nuevas primero, hasta `limite`. El historial tenía un tope fijo
 * de 100 y las anteriores no se podían ver (#1599, 1599-b3): quien lo muestra pide
 * más subiendo `limite`, y sabe que hay más si recibe tantas como pidió.
 */
export function useControlStockSesionesQuery(enabled = true, limite = SESIONES_POR_PAGINA) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: controlStockKeys.sesiones(currentSucursalId, limite),
    queryFn: () => fetchSesiones(limite),
    enabled: enabled && !!currentSucursalId,
    staleTime: 60 * 1000,
    // Al pedir más, la lista de antes se queda en pantalla mientras llega; la de
    // otra sucursal, nunca.
    placeholderData: (anterior, consultaAnterior) =>
      consultaAnterior?.queryKey[1] === currentSucursalId ? anterior : undefined,
  })
}

/** Cuánta plata faltó y sobró en esas sesiones. Es costo: la da una RPC, sólo a admin y encargado. */
export function useControlStockValoresQuery(sesionIds: number[]) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: controlStockKeys.valores(currentSucursalId, sesionIds),
    enabled: currentSucursalId != null && sesionIds.length > 0,
    staleTime: 60 * 1000,
    // Las unidades se ven igual: sin la plata, el historial queda como antes.
    meta: { silentError: true },
    queryFn: async (): Promise<ControlStockValor[]> => {
      const { data, error } = await supabase.rpc('control_stock_valores', { p_sesion_ids: sesionIds })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar la plata de los conteos.')
      return (data as ControlStockValor[] | null) ?? []
    },
  })
}

export function useControlStockDetalleQuery(sesionId: number | null) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: controlStockKeys.detalle(currentSucursalId, sesionId ?? -1),
    queryFn: () => fetchDetalle(sesionId as number),
    enabled: sesionId != null,
    staleTime: 60 * 1000,
  })
}

/**
 * Busca si una planilla ya se aplicó, para avisarlo antes de que se intente
 * aplicar de nuevo (#1295). Siempre va al servidor (staleTime 0): un `null`
 * guardado de antes de aplicarla dejaría pasar la segunda carga. Ve las
 * sesiones de la sucursal activa; la RPC es la que decide.
 */
export function useBuscarCargaPreviaPlanilla() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  return useCallback(
    (planillaId: string) => queryClient.fetchQuery({
      queryKey: controlStockKeys.planilla(currentSucursalId, planillaId),
      queryFn: () => fetchCargaPrevia(planillaId),
      staleTime: 0,
    }),
    [queryClient, currentSucursalId],
  )
}

export function useAplicarControlStockMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  return useMutation({
    mutationFn: async ({ planillaId, ajustes, camionesSalieron }: AplicarControlStockInput): Promise<AplicarControlStockResult> => {
      const { data, error } = await supabase.rpc('aplicar_control_stock', {
        p_ajustes: ajustes,
        p_observaciones: null,
        p_planilla_id: planillaId,
        p_camiones_salieron: camionesSalieron,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el control de stock. Revisá si quedó hecho antes de reintentar.')
      return data as AplicarControlStockResult
    },
    onSuccess: () => {
      // El stock cambió: refrescar productos y el histórico de sesiones.
      queryClient.invalidateQueries({ queryKey: productosKeys.all(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: controlStockKeys.all(currentSucursalId) })
      // gestion-B7: el trigger de stock mueve también los contadores de los lotes (como en una
      // merma, STK-15). Literal, como allá: este módulo no depende del de lotes.
      queryClient.invalidateQueries({ queryKey: ['lotes', currentSucursalId] })
      // Lo que faltó resta del resultado del mes.
      queryClient.invalidateQueries({ queryKey: ['estado-resultados'] })
    },
  })
}
