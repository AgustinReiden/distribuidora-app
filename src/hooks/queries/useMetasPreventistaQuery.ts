/**
 * Objetivos por preventista (migs 159-161).
 *
 * El avance sale del RPC `avance_metas_preventista`, no de un cálculo en el
 * front: el prorrateo y el semáforo se resuelven en SQL para que el número que
 * ve el preventista en su dashboard y el que ve el gerente en /metas sean
 * literalmente el mismo. `metas_gerenciales` prorratea en el front y por eso
 * sus semáforos pueden discrepar.
 *
 * BASE: pedidos entregados, canal app, sin bonificaciones — la misma de
 * `reporte_gerencial`. NO coincide con "Mis métricas" del dashboard
 * (`useMetricasQuery`, que cuenta todo lo no cancelado), por eso el panel se
 * rotula explícitamente.
 */
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { hoyArgentinaLocal } from '../../utils/fechaLocal'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { useSucursal } from '../../contexts/SucursalContext'

// =============================================================================
// TYPES
// =============================================================================

export type TipoMeta = 'facturacion' | 'unidades' | 'cobertura' | 'clientes_nuevos'
export type EstadoMeta = 'cumplida' | 'adelantado' | 'en_curso' | 'en_riesgo'
export type TipoAlcance = 'marca' | 'categoria' | 'productos' | 'global'

export interface AlcanceMeta {
  tipo: TipoAlcance
  id: string | number | null
  /** Nombre del alcance. Para varios productos: "N productos". */
  nombre: string | null
  /** Sólo cuando tipo === 'productos': el detalle de cuáles. */
  productos?: Array<{ id: number; nombre: string }>
}

export interface AvanceMeta {
  id: number
  tipo_meta: TipoMeta
  /** '$' | 'u' | 'clientes' — derivada de tipo_meta en el RPC. */
  unidad: string
  alcance: AlcanceMeta
  /** Inicio del período de ESTA meta (puede no ser un mes; mig 164). */
  desde: string
  /** Fin del período de esta meta, inclusive. */
  hasta: string
  dias_periodo: number
  dias_transcurridos: number
  /** true si el período no es un mes calendario completo. */
  periodo_personalizado: boolean
  objetivo: number
  logrado: number
  pct: number
  /** objetivo × días transcurridos / días del período. Calculado en SQL. */
  objetivo_prorrateado: number
  estado: EstadoMeta
  // Alcance en crudo, para poder cargar la meta en el formulario y editarla.
  marca_id: string | null
  categoria_id: string | null
  producto_ids: number[] | null
}

export interface AvanceMetasResultado {
  preventista_id: string
  nombre: string | null
  periodo: string
  dias_transcurridos: number
  dias_periodo: number
  metas: AvanceMeta[]
  resumen: { total: number; cumplidas: number; en_riesgo: number }
  /** Productos sin marca en la sucursal. Solo > 0 si hay metas por marca. */
  productos_sin_marca: number
  /**
   * #1727: la venta del mes, a clientes y a empleados (como la cuenta Rendimiento), y si la venta a
   * empleados cuenta para las metas (la configuración de la sucursal). Falta en una respuesta de antes.
   */
  venta_mes?: { clientes: number; empleados: number; empleados_cuenta_metas: boolean | null }
}

export interface MetaPreventista {
  id: number
  sucursal_id: number
  preventista_id: string
  /** Inicio del período. */
  periodo: string
  /** Fin del período, inclusive (mig 164). */
  periodo_fin: string
  tipo_meta: TipoMeta
  marca_id: string | null
  categoria_id: string | null
  /** Productos incluidos. null = no acota por producto (mig 162). */
  producto_ids: number[] | null
  valor_objetivo: number
  activo: boolean
  created_at: string
}

export interface GuardarMetaInput {
  id?: number | null
  sucursalId: number
  preventistaId: string
  /** Inicio del período. Si no se manda `periodoHasta`, el RPC lo lleva al mes entero. */
  periodo: string
  /**
   * Fin del período. Omitirlo = objetivo mensual (el caso normal). Mandarlo
   * respeta las dos fechas tal cual, para quincenas o campañas (mig 164).
   */
  periodoHasta?: string | null
  tipoMeta: TipoMeta
  valorObjetivo: number
  marcaId?: string | null
  categoriaId?: string | null
  productoIds?: number[] | null
}

export interface RendimientoPorMarca {
  marca: string
  venta: number
  unidades: number
}

export interface RendimientoPorCategoria {
  categoria: string
  venta: number
  unidades: number
}

export interface RendimientoPreventista {
  /** `null` en la fila "(sin vendedor)", que nunca tiene metas (#1297). */
  preventista_id: string | null
  nombre: string
  rol: string | null
  pedidos: number
  venta: number
  unidades: number
  margen_comercial: number
  /** Venta de líneas sin costo, que `margen_comercial` deja fuera (mig 410). */
  venta_sin_costo?: number
  /** #1727: la venta a empleados, DENTRO de `venta`. */
  venta_empleados?: number
  cobertura: number
  clientes_nuevos: number
  ticket: number | null
  metas_cargadas: number
  /**
   * Avance de cada objetivo, embebido por el RPC (mig 164). Sale del MISMO
   * cálculo que ve el preventista en su dashboard, así que no puede discrepar.
   */
  metas: AvanceMeta[]
  resumen_metas: { total: number; cumplidas: number; en_riesgo: number }
  por_marca: RendimientoPorMarca[]
  por_categoria: RendimientoPorCategoria[]
}

export interface RendimientoResultado {
  periodo: string
  /**
   * #1727: si la venta a empleados cuenta para las metas (la configuración de las sucursales); `null`
   * en la Red si las sucursales están configuradas distinto.
   */
  venta_empleados_cuenta_metas?: boolean | null
  preventistas: RendimientoPreventista[]
}

// =============================================================================
// QUERY KEYS
// =============================================================================

export const metasKeys = {
  all: (sucursalId: number | null) => ['metas-preventista', sucursalId] as const,
  avance: (sucursalId: number | null, preventistaId: string | null, periodo: string) =>
    [...metasKeys.all(sucursalId), 'avance', preventistaId ?? 'yo', periodo] as const,
  lista: (sucursalId: number | null, periodo: string) =>
    [...metasKeys.all(sucursalId), 'lista', periodo] as const,
  rendimiento: (sucursalId: number | null, periodo: string) =>
    [...metasKeys.all(sucursalId), 'rendimiento', periodo] as const,
}

/** Primer día del mes de una fecha, en formato ISO corto. */
export function periodoMensual(fecha: Date = hoyArgentinaLocal()): string {
  const y = fecha.getFullYear()
  const m = String(fecha.getMonth() + 1).padStart(2, '0')
  return `${y}-${m}-01`
}

// =============================================================================
// HOOKS
// =============================================================================

/**
 * Avance de un preventista. Sin `preventistaId` devuelve el del usuario
 * logueado (es lo que usa el dashboard). Pasar otro id requiere ser admin: el
 * RPC responde 42501 en caso contrario.
 */
export function useAvanceMetasQuery(
  preventistaId?: string | null,
  periodo: string = periodoMensual(),
  enabled = true,
) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: metasKeys.avance(currentSucursalId, preventistaId ?? null, periodo),
    queryFn: async (): Promise<AvanceMetasResultado> => {
      const { data, error } = await supabase.rpc('avance_metas_preventista', {
        p_preventista_id: preventistaId ?? null,
        p_periodo: periodo,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el avance de metas. Revisá la señal e intentá de nuevo.')
      return data as AvanceMetasResultado
    },
    // La sucursal la acota la RLS por el header X-Sucursal-ID; sin sucursal
    // resuelta el header no va y el server cae a la `es_default`, que puede no
    // ser la activa, y el resultado se cachea bajo la key `null` (#1082).
    enabled: enabled && currentSucursalId != null,
    // Alineado con useMetricasQuery, que es lo que se ve al lado en el dashboard.
    staleTime: 2 * 60 * 1000,
  })
}

/** Metas cargadas del período (la RLS ya filtra: el preventista ve las suyas). */
export function useMetasPreventistaQuery(periodo: string = periodoMensual(), enabled = true) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: metasKeys.lista(currentSucursalId, periodo),
    queryFn: async (): Promise<MetaPreventista[]> => {
      const { data, error } = await supabase
        .from('metas_preventista')
        .select('*')
        .eq('periodo', periodo)
        .eq('activo', true)
        .order('tipo_meta')
        .order('id')
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar las metas. Revisá la señal e intentá de nuevo.')
      return (data as MetaPreventista[]) || []
    },
    // Igual que el avance: sin sucursal resuelta la RLS cae a la `es_default` (#1082).
    enabled: enabled && currentSucursalId != null,
    staleTime: 5 * 60 * 1000,
  })
}

/** Rendimiento comparado del equipo. Admin-only (el RPC tira 42501 al resto). */
export function useRendimientoPreventistasQuery(
  periodo: string = periodoMensual(),
  enabled = true,
) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: metasKeys.rendimiento(currentSucursalId, periodo),
    queryFn: async (): Promise<RendimientoResultado> => {
      const { data, error } = await supabase.rpc('rendimiento_preventistas', {
        p_sucursal_id: currentSucursalId,
        p_periodo: periodo,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el rendimiento del equipo. Revisá la señal e intentá de nuevo.')
      return data as RendimientoResultado
    },
    // Sin sucursal resuelta no se consulta: null sería pedir la red (#1061).
    enabled: enabled && currentSucursalId != null,
    staleTime: 5 * 60 * 1000,
  })
}

export function useGuardarMetaPreventistaMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: async (input: GuardarMetaInput): Promise<number> => {
      const { data, error } = await supabase.rpc('guardar_meta_preventista', {
        p_id: input.id ?? null,
        p_sucursal_id: input.sucursalId,
        p_preventista_id: input.preventistaId,
        p_periodo: input.periodo,
        p_tipo_meta: input.tipoMeta,
        p_valor_objetivo: input.valorObjetivo,
        p_marca_id: input.marcaId ?? null,
        p_categoria_id: input.categoriaId ?? null,
        p_producto_ids: input.productoIds?.length ? input.productoIds : null,
        p_periodo_hasta: input.periodoHasta ?? null,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar la meta. Revisá la lista de metas antes de reintentar, puede haber quedado hecho.')
      return data as number
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: metasKeys.all(currentSucursalId) })
    },
  })
}

export function useDesactivarMetaPreventistaMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: async (id: number): Promise<void> => {
      const { error } = await supabase.rpc('desactivar_meta_preventista', { p_id: id })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar la baja de la meta. Revisá la lista de metas antes de reintentar, puede haber quedado hecho.')
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: metasKeys.all(currentSucursalId) })
    },
  })
}
