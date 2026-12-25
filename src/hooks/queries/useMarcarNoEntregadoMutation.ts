/**
 * «No se pudo entregar» desde la oficina: la misma RPC que usa el chofer (`marcar_no_entregado`).
 * El server pone la parada en «no entregado», devuelve el pedido a pendiente y decide la fecha.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import type { MotivoNoEntrega } from '../../constants/motivosNoEntrega'

export interface MarcarNoEntregadoInput {
  pedidoId: string | number
  motivo: MotivoNoEntrega
  nota: string
}

async function marcarNoEntregado({ pedidoId, motivo, nota }: MarcarNoEntregadoInput): Promise<void> {
  const { error } = await supabase.rpc('marcar_no_entregado', {
    p_pedido_id: Number(pedidoId),
    p_motivo: motivo,
    p_nota: nota.trim() || null,
  })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que quedó como no entregado. Revisá antes de reintentar.')
}

export function useMarcarNoEntregadoMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: marcarNoEntregado,
    // onSettled y no onSuccess: con la respuesta perdida puede haber quedado marcado.
    onSettled: () => {
      for (const clave of ['pedidos', 'recorrido-activo', 'recorridos-hoja-ruta', 'no-entregados']) {
        void queryClient.invalidateQueries({ queryKey: [clave] })
      }
    },
  })
}
