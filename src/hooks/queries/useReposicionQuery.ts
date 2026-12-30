/**
 * Lo vendido en 30 días, el proveedor y el stock en las otras sucursales de cada producto, para la lista
 * de «Stock bajo». La RPC la da sólo a admin y encargado.
 */
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'
import type { Reposicion } from '../../utils/paraReponer'

export const reposicionKeys = {
  all: (sucursalId: number | null) => ['productos-para-reponer', sucursalId] as const,
}

export function useReposicionQuery(enabled = true) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: reposicionKeys.all(currentSucursalId),
    enabled: enabled && currentSucursalId != null,
    staleTime: 5 * 60 * 1000,
    // Sin el dato la lista se ve como siempre, con la regla del mínimo.
    meta: { silentError: true },
    queryFn: async (): Promise<Reposicion[]> => {
      const { data, error } = await supabase.rpc('productos_para_reponer')
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo ver qué se vende y no hay.')
      return ((data as { productos?: Reposicion[] } | null)?.productos) ?? []
    },
  })
}
