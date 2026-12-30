/**
 * Lo vencido, para quien vende y para quien arma la ruta. Son avisos: si no llegan, la pantalla se ve como
 * siempre y no molestan con un error.
 */
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'
import type { VencidasDePedido, VencidasDeProducto } from '../../utils/vencidas'

export const vencidasKeys = {
  paraVender: (sucursalId: number | null) => ['vencidas', sucursalId, 'para-vender'] as const,
  dePedidos: (sucursalId: number | null, ids: string[], fecha: string | null) => ['vencidas', sucursalId, 'de-pedidos', fecha, ids] as const,
}

export function useVencidasParaVenderQuery(enabled: boolean) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: vencidasKeys.paraVender(currentSucursalId),
    enabled: enabled && currentSucursalId != null,
    staleTime: 60 * 1000,
    meta: { silentError: true },
    queryFn: async (): Promise<VencidasDeProducto[]> => {
      const { data, error } = await supabase.rpc('vencidos_para_vender')
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo ver qué hay vencido.')
      return (data as VencidasDeProducto[] | null) ?? []
    },
  })
}

/** `fecha`: el día de la ruta. Lo que vence hoy y sale pasado mañana, sale vencido. */
export function useVencidasDePedidosQuery(ids: string[], fecha: string | null) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: vencidasKeys.dePedidos(currentSucursalId, ids, fecha),
    enabled: ids.length > 0 && currentSucursalId != null,
    staleTime: 60 * 1000,
    meta: { silentError: true },
    queryFn: async (): Promise<VencidasDePedido[]> => {
      const { data, error } = await supabase.rpc('vencidos_de_pedidos', { p_pedido_ids: ids.map(Number), p_fecha: fecha })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo ver qué pedidos llevan mercadería vencida.')
      return (data as VencidasDePedido[] | null) ?? []
    },
  })
}
