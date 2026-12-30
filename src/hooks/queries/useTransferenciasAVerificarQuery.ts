/**
 * Transferencias a verificar (ola 3, #1730): la lista de la sucursal activa, para admin y encargado, y
 * marcar «Entró» / «No entró». Todo por RPC: las tablas son sólo de server.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'
import { leerListaTransferencias, type ListaTransferencias, type QuienDebe } from '../../utils/transferenciasAVerificar'
import { leerResultadoEnBloque } from '../../utils/transferenciasEnBloque'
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

/** Las recién marcadas pasan a «Entró» en el acto, sin esperar a que la lista vuelva a cargar: no se tocan dos veces. */
function darPorEntradas(queryClient: QueryClient, sucursalId: number | null, ids: number[]): void {
  queryClient.setQueriesData<ListaTransferencias>({ queryKey: transferenciasKeys.all(sucursalId) }, lista => lista && {
    ...lista,
    items: lista.items.map(t => (ids.includes(t.id) ? { ...t, estado: 'entro' as const } : t)),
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
      if (vars.resultado === 'entro') darPorEntradas(queryClient, currentSucursalId, [vars.id])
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

/** Marca «Entró» varias juntas, en una sola llamada. Las que no se pueden quedan como estaban, con su motivo. */
export function useMarcarTransferenciasEntroMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  return useMutation({
    mutationFn: async (ids: number[]) => {
      let { data, error } = await supabase.rpc('marcar_transferencias_entro', { p_ids: ids })
      // Toma las boletas de todos esos clientes: si se cruza con otra operación, Postgres corta una de las dos y no
      // marcó ninguna. Se repite sola.
      for (let i = 0; i < 2 && error?.code === '40P01'; i++) {
        ({ data, error } = await supabase.rpc('marcar_transferencias_entro', { p_ids: ids }))
      }
      // Reintentar no marca dos veces: las que ya entraron vuelven como «ya estaban».
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar si quedaron marcadas. Volvé a tocar el botón cuando tengas señal.')
      return leerResultadoEnBloque(data)
    },
    onSuccess: r => {
      darPorEntradas(queryClient, currentSucursalId, [...r.marcadas, ...r.yaEstaban])
      queryClient.invalidateQueries({ queryKey: transferenciasKeys.all(currentSucursalId) })
    },
  })
}

/** Decisión del dueño del 22/12: el admin deshace un «Entró», con motivo. No mueve plata: sólo vuelve a «a verificar». */
export function useDeshacerEntroMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  return useMutation({
    mutationFn: async ({ id, motivo }: { id: number; motivo: string }) => {
      const { data, error } = await supabase.rpc('deshacer_entro_transferencia', { p_id: id, p_motivo: motivo })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que se haya deshecho. Revisá antes de reintentar.')
      return data as Record<string, unknown> | null
    },
    // Se espera la lista nueva: la ventana se cierra con la transferencia ya de vuelta «a verificar».
    onSuccess: () => queryClient.invalidateQueries({ queryKey: transferenciasKeys.all(currentSucursalId) }),
  })
}
