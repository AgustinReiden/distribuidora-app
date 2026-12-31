/** Lo que el reparto dejó para que decida la oficina, y decidirlo. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'
import type { VueltaDelReparto } from '../../utils/vueltaDelReparto'
import { invalidarMora } from './invalidacionesDeuda'
import { transferenciasKeys } from './useTransferenciasAVerificarQuery'

export const vueltaDelRepartoKeys = { all: (sucursalId: number | null) => ['vuelta-del-reparto', sucursalId] as const }

export function useVueltaDelRepartoQuery() {
  const { currentSucursalId } = useSucursal()
  return useQuery<VueltaDelReparto | null>({
    queryKey: vueltaDelRepartoKeys.all(currentSucursalId),
    enabled: currentSucursalId != null,
    // Los choferes van mandando durante el día.
    refetchInterval: 2 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('vuelta_del_reparto_pendientes', { p_fecha: null })
      // La app puede llegar antes que el servidor: Rendiciones anda igual.
      if (error?.code === 'PGRST202') return null
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo ver lo que el reparto dejó para revisar.')
      const v = data as VueltaDelReparto | null
      return v?.telefonos && v.cobros_para_revisar && v.correcciones && v.entregas_sin_aplicar && v.cobros_en_hoja ? v : null
    },
  })
}

export interface DecisionDelReparto {
  rpc: 'resolver_cobro_para_revisar' | 'resolver_correccion_parada' | 'resolver_parada_pendiente' | 'resolver_parada_rechazada'
  args: Record<string, unknown>
}
export function useDecidirDelRepartoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  return useMutation({
    mutationFn: async ({ rpc, args }: DecisionDelReparto) => {
      const { error } = await supabase.rpc(rpc, args)
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que haya quedado. Fijate en la lista antes de repetirlo.')
    },
    // También si falló: pudo haber entrado, o cambió lo que se miraba.
    onSettled: () => {
      for (const queryKey of [vueltaDelRepartoKeys.all(currentSucursalId), transferenciasKeys.all(currentSucursalId), ['pedidos'], ['clientes'], ['pagos'], ['recorridos'], ['productos']]) void queryClient.invalidateQueries({ queryKey })
      invalidarMora(queryClient)
    },
  })
}
