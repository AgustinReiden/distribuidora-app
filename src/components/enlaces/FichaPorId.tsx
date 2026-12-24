/** La ficha de un cliente a partir de su id, o del id de un pedido suyo. */
import { Suspense } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useClienteQuery } from '../../hooks/queries/useClientesQuery'
import { supabase } from '../../hooks/supabase/base'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import Abriendo from './Abriendo'
import type { ClienteDB } from '../../types'

const ModalFichaCliente = lazyWithReload(() => import('../modals/ModalFichaCliente'))

interface FichaPorIdProps {
  clienteId?: string | number | null
  pedidoId?: string | number | null
  onClose: () => void
}

export default function FichaPorId({ clienteId, pedidoId, onClose }: FichaPorIdProps) {
  const delPedido = useQuery({
    queryKey: ['cliente-del-pedido', String(pedidoId)],
    enabled: clienteId == null && pedidoId != null,
    queryFn: async () => {
      const { data, error } = await supabase.from('pedidos').select('cliente_id').eq('id', pedidoId as number).single()
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo abrir la ficha')
      return String((data as { cliente_id: number }).cliente_id)
    },
  })
  const cliente = useClienteQuery(clienteId != null ? String(clienteId) : delPedido.data ?? '')

  if (delPedido.isError || cliente.isError) {
    return (
      <span role="alert" className="ml-1 text-xs font-normal text-red-600 dark:text-red-400">
        No se pudo abrir la ficha{' '}
        <button
          type="button"
          onClick={() => void (delPedido.isError ? delPedido : cliente).refetch()}
          className="inline-flex items-center min-h-11 sm:min-h-0 font-medium underline underline-offset-2"
        >
          Reintentar
        </button>
      </span>
    )
  }
  if (!cliente.data) return <Abriendo />
  return (
    <Suspense fallback={<Abriendo />}>
      <ModalFichaCliente cliente={cliente.data as ClienteDB} onClose={onClose} />
    </Suspense>
  )
}
