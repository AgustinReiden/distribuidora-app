/**
 * El historial de cambios («quién hizo qué»), de a páginas. Sólo lectura y sólo admin: la RPC
 * `historial_cambios` decide qué ve cada uno (sus sucursales; sueldos y personal, sólo el admin de
 * todas) y devuelve cada guardado ya en palabras.
 */
import { useInfiniteQuery } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { useSucursal } from '../../contexts/SucursalContext'
import { errorDeSupabase } from '../../utils/errorDeSupabase'

export const TIPOS_HISTORIAL = [
  { valor: 'cobros', etiqueta: 'Cobros borrados o corregidos' },
  { valor: 'precios', etiqueta: 'Precios y descuentos' },
  { valor: 'permisos', etiqueta: 'Usuarios y permisos' },
  { valor: 'configuracion', etiqueta: 'Configuración' },
  { valor: 'descargas', etiqueta: 'Descargas' },
  { valor: 'zonas_y_proveedores', etiqueta: 'Zonas y proveedores' },
  { valor: 'personal_y_gastos', etiqueta: 'Personal y gastos' },
] as const

export type TipoHistorial = (typeof TIPOS_HISTORIAL)[number]['valor']

export interface CambioHistorial {
  dato: string
  antes: string | null
  despues: string | null
}

export interface FilaHistorial {
  id: string
  cuando: string
  /** null: no lo hizo nadie desde la app (el panel de la base, un proceso). */
  quien: string | null
  usuario_id: string | null
  sucursal_id: number | null
  sucursal: string | null
  tipo: TipoHistorial
  que: string
  /** De un guardado masivo, sólo una parte: ver `recortado`. */
  cambios: CambioHistorial[]
  /** De cuántas cosas era: productos, clientes, condiciones. */
  cantidad: number
  /** Se borró la cosa entera: los datos son los que tenía. */
  es_baja?: boolean
  /** Cuántos cambios tuvo el guardado; con `recortado`, `cambios` no los trae todos. */
  renglones?: number
  recortado?: boolean
}

export interface FiltrosHistorial {
  /** Días argentinos, 'YYYY-MM-DD'. */
  desde: string
  hasta: string
  tipo: TipoHistorial | null
  usuarioId: string | null
  sucursalId: number | null
}

export const FILAS_POR_PAGINA = 50

export const historialKeys = {
  lista: (sucursalActiva: number | null, filtros: FiltrosHistorial) => ['historial', sucursalActiva, filtros] as const,
}

export function useHistorialQuery(filtros: FiltrosHistorial, enabled = true) {
  const { currentSucursalId } = useSucursal()
  return useInfiniteQuery({
    queryKey: historialKeys.lista(currentSucursalId, filtros),
    enabled: enabled && currentSucursalId != null,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }): Promise<FilaHistorial[]> => {
      const { data, error } = await supabase.rpc('historial_cambios', {
        p_desde: filtros.desde,
        p_hasta: filtros.hasta,
        p_tipo: filtros.tipo,
        p_usuario: filtros.usuarioId,
        p_sucursal: filtros.sucursalId,
        p_antes_de: pageParam,
        p_limite: FILAS_POR_PAGINA,
      })
      if (error) throw errorDeSupabase(error, 'No se pudo leer el historial')
      return (data ?? []) as FilaHistorial[]
    },
    // La página que sigue empieza donde terminó ésta. Puede traer más de 50: los guardados de la
    // misma hora exacta vienen juntos, así ninguno queda partido entre dos páginas.
    getNextPageParam: ultima => (ultima.length < FILAS_POR_PAGINA ? undefined : ultima[ultima.length - 1].cuando),
    // Es para ver lo que acaba de pasar.
    staleTime: 0,
  })
}
