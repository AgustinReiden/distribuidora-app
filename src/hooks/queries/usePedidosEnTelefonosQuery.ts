/** Los teléfonos de la sucursal activa con pedidos sin cargar (admin y encargado). */
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { useSucursal } from '../../contexts/SucursalContext'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import type { TelefonoSinEnviar } from '../../utils/telefonosSinEnviar'
import { pedidosKeys } from './usePedidosQuery'

export function usePedidosEnTelefonosQuery(enabled: boolean) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: [...pedidosKeys.all(currentSucursalId), 'en-telefonos'] as const,
    queryFn: async (): Promise<TelefonoSinEnviar[]> => {
      const { data, error } = await supabase.rpc('pedidos_en_telefonos')
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo revisar si algún teléfono tiene pedidos sin cargar.')
      return (data ?? []) as TelefonoSinEnviar[]
    },
    enabled: enabled && currentSucursalId != null,
    refetchInterval: 5 * 60 * 1000,
    refetchOnWindowFocus: 'always',
  })
}
