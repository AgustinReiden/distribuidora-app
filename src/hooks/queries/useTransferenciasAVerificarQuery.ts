/**
 * Transferencias a verificar (ola 3, #1730): la lista de la sucursal activa, para admin y encargado, y
 * marcar «Entró» / «No entró». Todo por RPC: las tablas son sólo de server.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'
import { leerListaTransferencias, type ListaTransferencias, type QuienDebe } from '../../utils/transferenciasAVerificar'
import { invalidarMora } from './invalidacionesDeuda'

export const transferenciasKeys = {
  all: (sucursalId: number | null) => ['transferencias-a-verificar', sucursalId] as const,
  lista: (sucursalId: number | null, todas: boolean) => [...transferenciasKeys.all(sucursalId), todas] as const,
}

export function useTransferenciasAVerificarQuery(todas: boolean, habilitada = true) {
  const { currentSucursalId } = useSucursal()
  return useQuery<ListaTransferencias>({
    queryKey: transferenciasKeys.lista(currentSucursalId, todas),
    enabled: habilitada && currentSucursalId != null,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('transferencias_a_verificar', { p_todas: todas })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar las transferencias a verificar.')
      return leerListaTransferencias(data)
    },
  })
}

/** R7 (decisión del dueño 01/12): apareció la plata; el admin deshace un «No entró» ya decidido, con motivo. */
export function useDeshacerNoEntroMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  return useMutation({
    mutationFn: async ({ id, motivo }: { id: number; motivo: string }) => {
      const { data, error } = await supabase.rpc('deshacer_no_entro_transferencia', { p_id: id, p_motivo: motivo })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que se haya deshecho. Revisá antes de reintentar.')
      return data as Record<string, unknown> | null
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: transferenciasKeys.all(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      queryClient.invalidateQueries({ queryKey: ['clientes'] })
      queryClient.invalidateQueries({ queryKey: ['personal'] })
      invalidarMora(queryClient)
    },
  })
}

export interface MarcarTransferenciaInput {
  id: number
  resultado: 'entro' | 'no_entro'
  /** Sólo el admin, y sólo con «No entró». */
  quienDebe?: QuienDebe | null
  observacion?: string | null
}

export function useMarcarTransferenciaMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  return useMutation({
    mutationFn: async ({ id, resultado, quienDebe = null, observacion = null }: MarcarTransferenciaInput) => {
      const { data, error } = await supabase.rpc('marcar_transferencia', {
        p_id: id,
        p_resultado: resultado,
        p_decision: quienDebe,
        p_observacion: observacion,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar la marca de la transferencia. Revisá antes de reintentar.')
      return data as Record<string, unknown> | null
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: transferenciasKeys.all(currentSucursalId) })
      if (vars.quienDebe === 'cliente') {
        // El cobro se anuló: la boleta vuelve a deber.
        queryClient.invalidateQueries({ queryKey: ['pedidos'] })
        queryClient.invalidateQueries({ queryKey: ['clientes'] })
        invalidarMora(queryClient)
      }
      if (vars.quienDebe === 'chofer') {
        queryClient.invalidateQueries({ queryKey: ['personal'] })
      }
    },
  })
}
