/**
 * #1269: el estado de resultados mensual. Sale de la RPC `estado_resultados(sucursal, mes)`, que
 * devuelve el mes y el anterior con sus aperturas y el aviso «Antes de confiar en el número».
 * `sucursalId` null = la Red. Sólo admin (lo hace cumplir la RPC).
 */
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import type { EstadoResultados } from '../../utils/estadoResultados'

export const estadoResultadosKeys = {
  all: ['estado-resultados'] as const,
  mes: (sucursalId: number | null, mes: string) => ['estado-resultados', sucursalId ?? 'red', mes] as const,
}

export function useEstadoResultadosQuery(sucursalId: number | null, mes: string, enabled = true) {
  return useQuery({
    queryKey: estadoResultadosKeys.mes(sucursalId, mes),
    queryFn: async (): Promise<EstadoResultados> => {
      const { data, error } = await supabase.rpc('estado_resultados', {
        p_sucursal_id: sucursalId,
        p_mes: mes,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el estado de resultados. Revisá tu conexión e intentá de nuevo.')
      return data as EstadoResultados
    },
    enabled,
    staleTime: 5 * 60 * 1000,
  })
}
